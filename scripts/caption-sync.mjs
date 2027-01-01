// 자막 싱크: 클립 소리에서 말소리 구간을 찾아 대사 줄을 실제 발화 시각에 맞춘다.
// 대사 검수(review.mjs)가 받아쓴 단어 시각이 있으면 어느 말소리가 어느 대사인지 그것으로 정하고, 없으면 말 길이로 짝짓는다.
// 말소리를 믿을 만하게 찾지 못한 클립은 null을 돌려주고, 합본은 콘티 기준 추정 시각을 쓴다.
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
const PER_SYLLABLE = 0.15, TAIL = 0.15; // 드라마 대사 한 음절의 평균 길이와 말끝을 끄는 길이(초)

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
    const expected = weights.slice(i, j + 1).reduce((x, y) => x + y * PER_SYLLABLE + TAIL, 0);
    const ratio = Math.log(dur(a, b) / expected);
    // 짧은 대사는 평균보다 길게 끄는 일이 흔해서, 모자란 쪽보다 넘치는 쪽을 덜 따진다.
    let c = (ratio > 0 ? ratio * 1.5 : -ratio * 2) + (j - i) * 0.6;
    // 한 줄 안에 긴 쉼이 있으면 말하다 멈춘 것이 아니라 다른 소리가 섞인 것이다.
    // 쉼표·마침표가 있는 줄은 그 자리에서 쉴 수 있다.
    placeBlock(lines.slice(i, j + 1), spans.slice(a, b + 1)).forEach(([s, e], n, all) => {
      // 묶음 안에 쉼이 있는데 말하는 도중에 줄이 바뀌면 어색하다.
      if (n && b > a && s === all[n - 1][1]) c += 0.6;
      const w = windows[i + n];
      if (w) c += Math.max(0, w[0] - 1 - s, s - w[1] - 0.5);
      const rest = /[,.!?…]\s*\S/.test(lines[i + n]);
      for (let k = a + 1; k <= b; k++) if (spans[k - 1][1] >= s && spans[k][0] <= e) c += Math.max(0, spans[k][0] - spans[k - 1][1] - (rest ? 0.4 : 0.25)) * (rest ? 1 : 2);
    });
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

export const jamo = s => s.normalize('NFD').replace(/[^\p{L}\p{N}]+/gu, '');

// 두 글을 순서대로 맞춘 최장 공통 부분의 [a 위치, b 위치]. 우연히 맞은 낱자는 빼고 세 자모 이상 이어진 곳만 남긴다.
export function pairUp(a, b) {
  const w = b.length + 1, t = new Uint16Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const pairs = [], kept = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]); else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++; else j++;
  }
  for (let s = 0, e; s < pairs.length; s = e) {
    for (e = s + 1; e < pairs.length && pairs[e][0] === pairs[e - 1][0] + 1 && pairs[e][1] === pairs[e - 1][1] + 1; e++);
    if (e - s >= 3) kept.push(...pairs.slice(s, e));
  }
  return kept;
}

// 받아쓴 단어 [{시작, 끝, 글}]를 대사 줄에 짝짓는다. 줄마다 들린 [시작, 끝](못 들었으면 null)과,
// 대본에 없는 단어 묶음(여분)을 돌려준다. 여분의 빈곳은 그 자리에서 못 들은 대본 자모 수다.
export function align(lines, words) {
  const parts = lines.map(jamo), want = parts.join(''), sounds = words.map(w => jamo(w.글)), got = sounds.join('');
  const pairs = pairUp(want, got);
  const owner = parts.flatMap((p, i) => Array(p.length).fill(i)), word = sounds.flatMap((p, i) => Array(p.length).fill(i));
  const votes = words.map(() => new Map()), hits = lines.map(() => 0), count = words.map(() => 0);
  for (const [a, b] of pairs) { const v = votes[word[b]]; v.set(owner[a], (v.get(owner[a]) ?? 0) + 1); hits[owner[a]]++; count[word[b]]++; }
  const line = votes.map((v, i) => count[i] >= sounds[i].length / 3 && v.size ? [...v].sort((x, y) => y[1] - x[1])[0][0] : -1);
  const times = lines.map((_, i) => {
    const mine = words.filter((_, k) => line[k] === i);
    return mine.length && hits[i] >= parts[i].length * 0.5 ? [mine[0].시작, mine.at(-1).끝] : null;
  });
  const extras = [];
  for (let k = 0; k < words.length; k++) if (line[k] < 0 && sounds[k]) {
    let to = k;
    while (to + 1 < words.length && line[to + 1] < 0) to++;
    const first = sounds.slice(0, k).join('').length, last = first + sounds.slice(k, to + 1).join('').length;
    const before = pairs.filter(p => p[1] < first).at(-1)?.[0] ?? -1, after = pairs.find(p => p[1] >= last)?.[0] ?? want.length;
    extras.push({ 처음: k, 마지막: to, 시작: words[k].시작, 끝: words[to].끝, 글: words.slice(k, to + 1).map(w => w.글).join(' '), 빈곳: after - before - 1 });
    k = to;
  }
  return { 줄: times, 일치: hits.map((h, i) => parts[i].length ? h / parts[i].length : 1), 여분: extras };
}

const overlap = ([a, b], [c, d]) => Math.max(0, Math.min(b, d) - Math.max(a, c));

// 들린 시각으로 말소리 구간을 대사 줄에 나눈다. 단어의 시작 시각은 앞쪽 침묵까지 늘어지기 쉬워서, 경계는 실제 말소리 구간을 따른다.
// 대본에 없는 말의 구간은 어느 줄에도 주지 않는다. 한 줄이라도 못 들었거나 구간이 없으면 null.
export function placeHeard(lines, spans, words) {
  if (!words.length || !spans.length) return null;
  const { 줄, 여분 } = align(lines, words);
  if (줄.some(t => !t)) return null;
  const mine = lines.map(() => []);
  for (const span of spans) {
    const share = 줄.map(t => overlap(span, t)), best = share.indexOf(Math.max(...share));
    if (!share[best] || 여분.some(x => overlap(span, [x.시작, x.끝]) > share[best])) continue;
    // 쉬지 않고 이어 말한 두 줄은 들린 경계에서 나눈다.
    const next = share[best + 1] >= 0.4 ? best : share[best - 1] >= 0.4 ? best - 1 : -1, cut = next >= 0 ? 줄[next + 1][0] : 0;
    if (next >= 0 && cut - span[0] >= 0.4 && span[1] - cut >= 0.4) { mine[next].push([span[0], cut]); mine[next + 1].push([cut, span[1]]); }
    else mine[best].push(span);
  }
  if (mine.some(m => !m.length)) return null;
  // 늘어진 시각에 함께 걸린 효과음은 말 길이로 걸러 낸다.
  return mine.map((m, i) => placeLines([lines[i]], m)?.[0] ?? [m[0][0], m.at(-1)[1]]);
}

// 한 클립의 대사 줄 표시 시각과 믿을 만한지(확실). 말소리를 찾지 못하면 시각이 null.
export function syncDetail(clip, lines, duration, windows = [], words = []) {
  if (!lines.length) return { 시각: null, 확실: true };
  const spans = speechSpans(loudness(clip));
  const heard = placeHeard(lines, spans, words);
  if (heard) return { 시각: showTimes(skipBreath(lines, spans, heard), duration), 확실: true };
  const found = placeLines(lines, spans, windows), placed = found && skipBreath(lines, spans, found);
  return { 시각: placed && showTimes(placed, duration), 확실: Boolean(placed) && !doubtful(lines, spans, placed) };
}

// 대사 바로 앞의 짧은 숨소리·기척은 빼고 첫 말부터 띄운다. “네, …”처럼 짧게 끊어 시작하는 대사는 그대로 둔다.
export function skipBreath(lines, spans, placed) {
  return placed.map(([s, e], i) => {
    const inside = spans.filter(x => x[0] >= s - 1e-6 && x[0] < e), [a, b] = inside;
    const quick = /^\s*[^\s,.!?…]{1,2}[,.!?…]/.test(lines[i]);
    return !quick && b && Math.abs(a[0] - s) < 1e-6 && a[1] - a[0] <= 0.25 + 1e-6 && b[0] - a[1] >= 0.35 ? [b[0], e] : [s, e];
  });
}

// 말 길이로만 짝지은 결과가 의심스러운지: 말이 유난히 느리거나 빠른 줄, 한 줄 안의 긴 쉼, 어느 줄도 맡지 않은 긴 말소리.
export function doubtful(lines, spans, placed) {
  if (spans.some(s => s[1] - s[0] >= 0.6 && !placed.some(p => overlap(s, p) > 0))) return true;
  return placed.some((p, i) => {
    const inside = spans.filter(s => overlap(s, p) > 0), talk = inside.reduce((t, s) => t + overlap(s, p), 0), rate = talk / (syllables(lines[i]) * PER_SYLLABLE + TAIL);
    return rate > 2.2 || rate < 0.5 || inside.some((s, k) => k && s[0] - inside[k - 1][1] > (/[,.!?…]\s*\S/.test(lines[i]) ? 1.2 : 0.6));
  });
}

export const syncClip = (...args) => syncDetail(...args).시각;
