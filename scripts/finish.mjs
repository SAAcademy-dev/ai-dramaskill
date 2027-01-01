// 마무리: 완성본의 컷별 대사 크기를 고르게 하고 전체를 -14 LUFS로 맞춘다. 자막과 화면은 그대로 둔다.
// 사용법: node finish.mjs <작품 폴더> [--페이드 2-3,4-5] [--카드 ["첫 줄|둘째 줄"]]
// 고치기 전 영상은 마무리전/에 보관하고, 다시 실행하면 그 원본에서 새로 만든다(효과가 겹치지 않는다).
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dialogue } from './check.mjs';
import { FONT } from './edit-final.mjs';
import { probe } from './join-clips.mjs';
import { clipFile, FILES, fileHash, finalTitle, isMain, readJson, readText, saveJson } from './lib.mjs';

const TARGET = -14, PEAK = -1.5, FADE = 0.3, CARD = 2.2, RATE = 48000;

function ffmpeg(args, cwd) {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-nostats', ...args], { cwd, windowsHide: true, maxBuffer: 1 << 30 });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error('마무리 실패: ' + String(run.stderr).trim().split(/\r?\n/).at(-1));
  return run;
}

function loudness(file) {
  const log = String(ffmpeg(['-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-']).stderr);
  const end = log.slice(log.lastIndexOf('Summary'));
  return { lufs: Number(end.match(/I:\s+(-?[\d.]+) LUFS/)?.[1] ?? -99), peak: Number(end.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1] ?? -99) };
}

// 컷별 보정 dB: 큰 소리 40% 구간의 평균을 말소리 크기로 보고 중앙값 쪽으로 80%, 최대 6dB만 옮긴다.
export function gains(levels) {
  const known = levels.filter(v => v > -60).sort((a, b) => a - b);
  if (!known.length) return levels.map(() => 0);
  const mid = (known[Math.floor((known.length - 1) / 2)] + known[Math.ceil((known.length - 1) / 2)]) / 2;
  return levels.map(v => v > -60 ? Math.max(-6, Math.min(6, -0.8 * (v - mid))) : 0);
}

function speechLevels(file, edges, talking) {
  const raw = ffmpeg(['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-']).stdout;
  const pcm = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2), win = RATE / 10;
  return talking.map((on, i) => {
    if (!on) return -Infinity;
    const power = [];
    for (let k = Math.floor(edges[i] * RATE); k + win <= Math.min(pcm.length, edges[i + 1] * RATE); k += win) {
      let sum = 0;
      for (let j = k; j < k + win; j++) sum += pcm[j] * pcm[j];
      power.push(sum / win);
    }
    const loud = power.sort((a, b) => b - a).slice(0, Math.max(3, Math.floor(power.length * 0.4)));
    return loud.length ? 10 * Math.log10(loud.reduce((a, b) => a + b, 0) / loud.length + 1e-12) : -Infinity;
  });
}

// (시각, 배율) 점을 잇는 ffmpeg 식
const ramp = ([[x0, y0], ...rest]) => rest.length
  ? `if(lt(t,${rest[0][0].toFixed(4)}),${y0.toFixed(5)}+(${(rest[0][1] - y0).toFixed(5)})*(t-${x0.toFixed(4)})/${Math.max(rest[0][0] - x0, 1e-4).toFixed(4)},${ramp(rest)})` : y0.toFixed(5);

function cardAss(text, w, h, font) {
  const body = text.split(/[|\n]/).map(s => s.trim().replace(/[{}\\]/g, '')).filter(Boolean).join('\\N');
  const side = Math.round(w * 0.08);
  return ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${w}`, `PlayResY: ${h}`, 'WrapStyle: 0', '', '[V4+ Styles]',
    'Format: Name,Fontname,Fontsize,PrimaryColour,Bold,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
    `Style: Card,${font || FONT},${Math.round(w * 0.075)},&H00FFFFFF,1,1,0,0,5,${side},${side},0,1`, '',
    '[Events]', 'Format: Layer,Start,End,Style,Text', `Dialogue: 0,0:00:00.00,0:01:00.00,Card,${body}`, ''].join('\n');
}

export function finish(dir, { fades = [], card } = {}) {
  const suffix = '_' + finalTitle(dir) + '.mp4', time = f => statSync(f).mtimeMs;
  const finals = readdirSync(dir).filter(f => /^\d{6}_/.test(f) && f.slice(6) === suffix).map(f => join(dir, f)).sort((a, b) => time(b) - time(a));
  if (!finals.length) throw new Error('완성본이 없습니다. 먼저 합본하세요.');
  const final = finals[0], cuts = readJson(join(dir, FILES.컷입력)).컷, clips = cuts.map(c => join(dir, clipFile(c.번호)));
  if (clips.some(c => time(c) > time(final))) throw new Error('완성본보다 새로 받은 컷이 있습니다. 먼저 다시 합본하세요.');
  const keep = join(dir, '마무리전'), log = join(dir, '마무리.json'), prev = readJson(log, {}), hash = fileHash(final);
  let source = prev.원본 && join(keep, prev.원본);
  if (prev.결과해시 !== hash || !existsSync(source)) {
    mkdirSync(keep, { recursive: true });
    source = join(keep, hash.slice(0, 8) + '.mp4');
    if (!existsSync(source)) copyFileSync(final, source);
  }
  const info = probe(source);
  if (!info.audio) throw new Error('완성본에 소리가 없습니다.');
  const edges = [0];
  for (const c of clips) edges.push(edges.at(-1) + probe(c).duration);
  if (Math.abs(edges.at(-1) - info.duration) > 0.6) throw new Error('컷 길이 합과 완성본 길이가 다릅니다. 다시 합본하세요.');

  const gain = gains(speechLevels(source, edges, cuts.map(c => dialogue(c).length > 0)));
  const points = gain.flatMap((g, i) => [[edges[i] + (i ? 0.02 : 0), 10 ** (g / 20)], [edges[i + 1] - 0.02, 10 ** (g / 20)]]);
  let af = `aresample=${RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,asetnsamples=n=240,volume='${ramp(points)}':eval=frame`;
  const vf = [];
  for (const [a, b] of fades) {
    const i = cuts.findIndex(c => c.번호 === b);
    if (i < 1 || cuts[i - 1].번호 !== a) throw new Error('--페이드는 이어지는 두 컷으로 적으세요(예: 2-3).');
    const at = edges[i], s = at.toFixed(4), from = (at - FADE).toFixed(4);
    vf.push(`fade=t=out:st=${from}:d=${FADE}:enable='lt(t,${s})'`, `fade=t=in:st=${s}:d=${FADE}:enable='gte(t,${s})'`);
    af += `,volume='if(between(t,${from},${s}),(${s}-t)/${FADE},if(between(t,${s},${(at + 0.08).toFixed(4)}),(t-${s})/0.08,1))':eval=frame`;
  }
  let total = info.duration;
  const temp = mkdtempSync(join(dir, '.finish-'));
  try {
    const inputs = ['-i', source];
    let graph = '';
    if (card !== undefined) {
      const saved = join(dir, '엔딩자막.txt'), text = card || (existsSync(saved) ? readText(saved).trim() : '');
      if (!text) throw new Error('엔딩 카드에 넣을 글이 없습니다. --카드 "첫 줄|둘째 줄"로 적으세요.');
      const { width: w, height: h, r_frame_rate: fps } = info.video;
      writeFileSync(join(temp, 'card.ass'), cardAss(text, w, h, readJson(join(dir, FILES.진행), {}).설정?.자막글꼴));
      inputs.push('-f', 'lavfi', '-i', `color=black:size=${w}x${h}:rate=${fps}:duration=${CARD}`);
      graph = `[0:v]${[...vf, 'format=yuv420p', 'setsar=1'].join(',')}[m];[1:v]subtitles=card.ass,format=yuv420p,setsar=1[c];[m][c]concat=n=2:v=1:a=0[v]`;
      af += `,afade=t=out:st=${(total - 0.25).toFixed(4)}:d=0.25,apad`;
      total += CARD;
    } else if (vf.length) graph = `[0:v]${[...vf, 'format=yuv420p'].join(',')}[v]`;

    const wav = join(temp, 'a.wav');
    for (let i = 0, up = 0; i < 4; i++) { // 피크를 누르면 음량이 조금 내려가서 목표에 닿을 때까지 맞춘다.
      ffmpeg(['-v', 'error', '-y', '-i', source, '-map', '0:a:0', '-af',
        `${af},volume=${up.toFixed(2)}dB,alimiter=limit=${(10 ** (PEAK / 20)).toFixed(4)}:level=false:attack=3:release=60:latency=1,atrim=0:${total.toFixed(4)}`, wav]);
      const { lufs } = loudness(wav);
      if (lufs < -60) throw new Error('완성본이 거의 무음이라 음량을 맞출 수 없습니다.');
      if (Math.abs(TARGET - lufs) < 0.3 || up + TARGET - lufs > 20) break;
      up += TARGET - lufs;
    }
    const out = join(temp, 'done.mp4'), n = inputs.filter(x => x === '-i').length;
    ffmpeg(['-v', 'error', ...inputs, '-i', wav, ...(graph ? ['-filter_complex', graph, '-map', '[v]', '-c:v', 'libx264', '-crf', '18'] : ['-map', `0:${info.video.index}`, '-c:v', 'copy']),
      '-map', `${n}:a:0`, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out], temp);
    if (Math.abs(probe(out).duration - total) > 0.3) throw new Error('결과 길이가 맞지 않아 완성본을 바꾸지 않았습니다.');
    const before = loudness(source).lufs, after = loudness(out);
    saveJson(log, { 결과해시: fileHash(out), 원본: source.slice(keep.length + 1), 음량: after.lufs, 피크: after.peak,
      컷별보정dB: Object.fromEntries(cuts.map((c, i) => [c.번호, Math.round(gain[i] * 10) / 10])), 페이드: fades.map(f => f.join('-')), 카드: card !== undefined });
    renameSync(out, final);
    return `마무리 완료(${total.toFixed(1)}초, 음량 ${before.toFixed(1)} → ${after.lufs.toFixed(1)} LUFS, 컷별 보정 ${cuts.map((c, i) => `${c.번호}:${gain[i] >= 0 ? '+' : ''}${gain[i].toFixed(1)}`).join(' ')}dB). 고치기 전 영상: 마무리전/`;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

if (isMain(import.meta.url)) try {
  const args = process.argv.slice(2), options = {};
  const dir = args.shift();
  if (!dir) throw new Error('사용법: node finish.mjs <작품 폴더> [--페이드 2-3,4-5] [--카드 ["첫 줄|둘째 줄"]]');
  while (args.length) {
    const flag = args.shift();
    if (flag === '--페이드') options.fades = (args.shift() ?? '').split(',').map(p => p.trim().split('-').map(Number));
    else if (flag === '--카드') options.card = args[0] && !args[0].startsWith('--') ? args.shift() : '';
    else throw new Error('알 수 없는 옵션: ' + flag);
  }
  console.log(finish(resolve(dir), options));
} catch (error) { console.error(error.message); process.exitCode = 1; }
