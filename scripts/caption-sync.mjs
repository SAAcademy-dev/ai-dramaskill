// 자막 싱크: 클립 소리에서 말소리 구간을 찾아 대사 줄을 실제 발화 시각에 맞춘다.
// ffmpeg만 쓴다. 말소리를 믿을 만하게 찾지 못한 클립은 null을 돌려주고, 합본은 콘티 기준 추정 시각을 쓴다.
import { spawnSync } from 'node:child_process';

export const FRAME = 0.05; // 음량을 재는 간격(초)
const LEAD = 0.05, HOLD = 0.25, MIN_SHOW = 0.7; // 자막을 말소리보다 살짝 먼저 띄우고, 말이 끝난 뒤 잠깐 남긴다.

// 말소리 대역(200~3500Hz)의 음량을 FRAME 간격 dB 배열로 돌려준다. 소리가 없으면 null.
export function loudness(clip) {
  const af = `aresample=16000,highpass=f=200,lowpass=f=3500,asetnsamples=n=${Math.round(16000 * FRAME)}:p=0,`
    + 'astats=metadata=1:reset=1,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=-';
  const run = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', clip, '-map', '0:a:0', '-af', af, '-f', 'null', '-'],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (run.error) throw run.error;
  if (run.status !== 0) return null;
  const levels = [...run.stdout.matchAll(/RMS_level=(\S+)/g)].map(m => Math.max(-120, Number(m[1]) || -120));
  return levels.length ? levels : null;
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

// 배경음보다 뚜렷하게 큰 구간을 말소리로 본다. 짧은 숨 간격은 잇고, 너무 짧은 소리는 버린다.
export function speechSpans(levels, { gap = 0.2, min = 0.15 } = {}) {
  if (!levels?.length) return [];
  const sorted = [...levels].sort((a, b) => a - b);
  const floor = pct(sorted, 0.2), peak = pct(sorted, 0.95);
  if (peak - floor < 10) return []; // 말소리와 배경을 구분할 수 없다.
  const threshold = floor + (peak - floor) * 0.4;
  const spans = [];
  levels.forEach((db, i) => {
    if (db < threshold) return;
    const s = i * FRAME, e = (i + 1) * FRAME, last = spans.at(-1);
    if (last && s - last[1] <= gap + 1e-9) last[1] = e; else spans.push([s, e]);
  });
  return spans.filter(([s, e]) => e - s >= min);
}

const syllables = text => [...text.replace(/[\s\p{P}\p{S}]/gu, '')].length || 1;
const PER_SYLLABLE = 0.15; // 드라마 대사 한 음절의 평균 길이(초)

// 대사 줄을 말소리 구간에 차례로 배치한다. 각 줄(또는 쉼 없이 이어 말한 몇 줄)은 연속한 구간 묶음을 맡고,
// 대사와 맞지 않는 짧은 소리(효과음·발소리)는 건너뛴다. windows는 줄마다 콘티상 [시작, 끝] 초(없으면 제한 없음).
// 대사 분량과 맞는 배치를 찾지 못하면 null을 돌려준다.
export function placeLines(lines, spans, windows = []) {
  const n = lines.length, m = spans.length;
  if (!n || !m) return null;
  const weights = lines.map(syllables);
  const dur = (a, b) => spans.slice(a, b + 1).reduce((t, [s, e]) => t + e - s, 0);
  const skip = k => 0.15 + (spans[k][1] - spans[k][0]) * 0.8;
  // 줄 i..j가 구간 a..b를 맡는 비용: 말소리 길이와 대사 분량의 차이, 한 줄 안의 긴 쉼, 콘티 위치에서 벗어난 정도.
  const cost = (i, j, a, b) => {
    const expected = weights.slice(i, j + 1).reduce((x, y) => x + y, 0) * PER_SYLLABLE;
    let c = Math.abs(Math.log(dur(a, b) / expected)) * 2 + (j - i) * 0.6;
    // 한 줄 안에 긴 쉼이 있으면 말하다 멈춘 것이 아니라 다른 소리가 섞인 것이다.
    for (const [s, e] of placeBlock(lines.slice(i, j + 1), spans.slice(a, b + 1)))
      for (let k = a + 1; k <= b; k++) if (spans[k - 1][1] >= s && spans[k][0] <= e) c += Math.max(0, spans[k][0] - spans[k - 1][1] - 0.4) * 1.5;
    const w = windows[i];
    if (w) c += Math.max(0, w[0] - 1 - spans[a][0], spans[a][0] - w[1] - 0.5);
    return c;
  };
  // best[i][k]: 앞의 i줄을 앞의 k구간 안에 배치한 최소 비용
  const best = Array.from({ length: n + 1 }, () => Array(m + 1).fill(Infinity)), from = best.map(r => r.map(() => null));
  best[0][0] = 0;
  for (let k = 1; k <= m; k++) best[0][k] = best[0][k - 1] + skip(k - 1);
  for (let i = 1; i <= n; i++) for (let k = 1; k <= m; k++) {
    if (best[i][k - 1] + skip(k - 1) < best[i][k]) { best[i][k] = best[i][k - 1] + skip(k - 1); from[i][k] = null; }
    for (let i0 = Math.max(0, i - 3); i0 < i; i0++) for (let a = 0; a < k; a++) {
      const v = best[i0][a] + cost(i0, i - 1, a, k - 1);
      if (v < best[i][k]) { best[i][k] = v; from[i][k] = [i0, a]; }
    }
  }
  if (!(best[n][m] < n * 1.6 + 0.5)) return null;
  const blocks = [];
  for (let i = n, k = m; i > 0;) {
    if (!from[i][k]) { k--; continue; }
    const [i0, a] = from[i][k];
    blocks.unshift({ i: i0, j: i - 1, a, b: k - 1 });
    i = i0; k = a;
  }
  return blocks.flatMap(({ i, j, a, b }) => placeBlock(lines.slice(i, j + 1), spans.slice(a, b + 1)));
}

// 한 묶음 안에서 줄을 글자 수 비율로 나누고, 줄 경계 근처에 쉼이 있으면 그 쉼에 맞춘다.
function placeBlock(lines, spans) {
  const weights = lines.map(syllables), total = weights.reduce((a, b) => a + b, 0);
  const speech = spans.reduce((t, [s, e]) => t + e - s, 0);
  // 말소리만 이어 붙인 시간축의 위치 x를 클립 시각으로 바꾼다.
  const at = x => {
    for (const [s, e] of spans) { if (x <= e - s) return s + x; x -= e - s; }
    return spans.at(-1)[1];
  };
  // 쉼(구간 경계)의 말소리 시간축 위치.
  const pauses = [];
  spans.reduce((x, [s, e], k) => { if (k) pauses.push({ x, k }); return x + e - s; }, 0);
  const cuts = [0];
  let acc = 0;
  for (let j = 0; j < lines.length - 1; j++) {
    acc += weights[j];
    const x = speech * acc / total, room = speech * Math.min(weights[j], weights[j + 1]) / total * 0.45;
    const near = pauses.filter(p => p.x > cuts.at(-1) && Math.abs(p.x - x) <= room).sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
    cuts.push(near ? near.x : x);
  }
  cuts.push(speech);
  // 경계가 쉼에 걸리면 앞 줄은 그 구간 끝, 다음 줄은 다음 구간 시작에 맞춘다.
  const startOf = x => { const p = pauses.find(q => Math.abs(q.x - x) < 1e-9); return p ? spans[p.k][0] : at(x); };
  const endOf = x => { const p = pauses.find(q => Math.abs(q.x - x) < 1e-9); return p ? spans[p.k - 1][1] : at(x); };
  return lines.map((_, j) => [startOf(cuts[j]), endOf(cuts[j + 1])]);
}

// 말소리 시각을 자막 표시 시각으로 바꾼다: 조금 먼저 띄우고, 말이 끝난 뒤 잠깐 남기되 다음 줄과 겹치지 않는다.
export function showTimes(spoken, duration) {
  return spoken.map(([s, e], j) => {
    const next = spoken[j + 1]?.[0] ?? duration;
    const from = Math.max(0, s - LEAD);
    const to = Math.min(Math.max(e + HOLD, from + MIN_SHOW), j + 1 < spoken.length ? next - LEAD - 0.05 : duration);
    return [from, Math.max(to, from + 0.3)];
  });
}

// 한 클립의 대사 줄 표시 시각. 말소리를 찾지 못하면 null.
export function syncClip(clip, lines, duration, windows = []) {
  if (!lines.length) return null;
  const spoken = placeLines(lines, speechSpans(loudness(clip)), windows);
  return spoken && showTimes(spoken, duration);
}
