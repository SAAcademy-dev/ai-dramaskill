// 대사 검수: 받은 컷의 말을 FFmpeg의 whisper로 받아써 대본과 비교한다. 컷을 다시 만들지는 않는다.
// 대본에 없는 말(군말)이 앞뒤 대사와 떨어져 있으면 그 부분만 잘라 낸다. 크레딧은 들지 않고, 자르기 전 컷은 clips/원본/에 둔다.
// 사용법: node review.mjs <작품 폴더> [--괜찮음 3,5] [--되돌리기 2] | node review.mjs --모델받기
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, utimesSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { align, jamo, loudness, pairUp, speechSpans } from './caption-sync.mjs';
import { dialogue } from './check.mjs';
import { probe } from './join-clips.mjs';
import { clipFile, FILES, fileHash, isMain, readJson, saveJson } from './lib.mjs';
import { HOME } from './script-check.mjs';

export const REVIEW = '검수.json';
const NAME = 'ggml-large-v3-turbo-q5_0.bin';
// 서로 불러오는 파일이라 경로는 쓸 때 정한다.
const model = () => process.env.DRAMA_WHISPER_MODEL || join(HOME, 'models', NAME);
const URL_ = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' + NAME;
const SHA = '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2';
const LINE_OK = 0.65, CUT_OK = 0.75; // 자모 단위. 사투리·연음 받아쓰기 차이는 넘기고 빠지거나 바뀐 대사를 잡는다.

export function compare(lines, heard) {
  const parts = lines.map(jamo), want = parts.join(''), got = jamo(heard);
  const hit = new Array(want.length).fill(false);
  for (const [i] of pairUp(want, got)) hit[i] = true;
  let at = 0;
  const weak = lines.filter((_, i) => { const n = parts[i].length, ok = hit.slice(at, at += n).filter(Boolean).length; return n && ok / n < LINE_OK; });
  const rate = want.length + got.length ? 2 * hit.filter(Boolean).length / (want.length + got.length) : 1;
  return { rate, weak, ok: rate >= CUT_OK && !weak.length };
}

// 검수할 수 없는 이유. 있으면 건너뛰고 합본은 계속한다.
export function unavailable() {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8', windowsHide: true });
  if (run.error || !/\bwhisper\b/.test(run.stdout)) return '이 FFmpeg에는 받아쓰기 기능(whisper)이 없습니다. FFmpeg 8 이상 full 버전이 필요합니다.';
  if (!existsSync(model())) return '음성 인식 모델이 없습니다. 사용자가 원하면 `review.mjs --모델받기`(약 574MB)로 한 번만 받습니다.';
  return '';
}

// 단어 단위로 시각을 받을 수 있는지(FFmpeg whisper의 max_len). 없으면 문장 시각을 글자 수로 나눠 쓴다.
let fine;
const canSplit = () => fine ??= /\bmax_len\b/.test(spawnSync('ffmpeg', ['-hide_banner', '-h', 'filter=whisper'], { encoding: 'utf8', windowsHide: true }).stdout ?? '');

// 받아쓰기 조각을 단어 [{시작, 끝, 글}]로 바꾼다. 나눠 어림한 단어에는 문장 번호를 적어 둔다.
export function toWords(segments, exact) {
  return segments.flatMap(({ start, end, text }, n) => {
    const words = text.trim().split(/\s+/).filter(w => jamo(w)), from = start / 1000, sec = (end - start) / 1000;
    if (words.length < 2) return words.map(글 => ({ 시작: from, 끝: end / 1000, 글 }));
    const total = words.reduce((t, w) => t + jamo(w).length, 0);
    let at = 0;
    return words.map(글 => { const a = at; at += jamo(글).length; return { 시작: from + sec * a / total, 끝: from + sec * at / total, 글, ...(exact ? {} : { 문장: n }) }; });
  });
}

// FFmpeg는 들린 말 속의 따옴표를 그대로 내보내 JSON이 깨지므로 직접 읽는다.
export const segmentsOf = out => [...out.matchAll(/^\{"start":(-?\d+),"end":(-?\d+),"text":"(.*)"\}\s*$/gm)]
  .map(m => ({ start: Number(m[1]), end: Number(m[2]), text: m[3] })).filter(x => x.text.trim());

function transcribe(file) {
  if (!probe(file).audio) return { 글: '', 단어: [] };
  // 모델 경로의 드라이브 콜론을 피하려고 모델 폴더에서 실행한다. 컷은 30초 이하라 한 번에 듣는다.
  const run = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-vn', '-af',
    `aresample=16000,aformat=channel_layouts=mono,whisper=model=${basename(model())}:language=ko:queue=30:format=json${canSplit() ? ':max_len=1' : ''}:destination=-`, '-f', 'null', '-'],
  { cwd: dirname(model()), encoding: 'utf8', windowsHide: true });
  if (run.status !== 0) throw new Error(`${basename(file)} 받아쓰기 실패: ${run.stderr.trim().split(/\r?\n/).at(-1)}`);
  const segments = segmentsOf(run.stdout);
  return { 글: segments.map(x => x.text.trim()).join(' '), 단어: toWords(segments, canSplit()) };
}

// ---------- 군말 ----------
const MIN_EXTRA = 0.6, MIN_SYLLABLES = 4, PAD = 0.12, MAX_SHARE = 0.4;
// 소리만 있는 곳에서 음성 인식이 지어내는 말. 실제로 들린 말이 아닐 수 있어 자르지 않는다.
const PHANTOM = /시청|구독|좋아요|알림\s*설정|자막|감사합니다|다음\s*(영상|시간)|뉴스|MBC|KBS|SBS/i;
const SOUND = /^(?:[하아어음으흠흑헉허흐후휴에이오우야네예응저그뭐참자헤히호엉]|[^가-힣])+$/;
const round = n => Math.round(n * 100) / 100;

// 대본에 없는 말을 찾는다. 안전하게 자를 수 있으면 자를 [시작, 끝], 아니면 이유를 적는다. 감탄사와 짧은 소리는 무시한다.
export function findExtras(lines, words, spans, duration) {
  const { 줄, 일치, 여분 } = align(lines, words), script = lines.map(jamo);
  return 여분.flatMap(x => {
    const text = x.글.replace(/[^가-힣a-z0-9]/gi, ''), sound = jamo(x.글);
    if (text.length < MIN_SYLLABLES || SOUND.test(text)) return [];
    // 끝에 붙은 한 글자는 잘못 들린 대사의 일부일 때가 많아 안내에서 뺀다.
    const row = { 말: x.빈곳 ? x.글.replace(/^\S\s+|\s+\S$/g, '') : x.글, 시작: round(x.시작), 끝: round(x.끝) }, no = 이유 => [{ ...row, 이유 }];
    if (PHANTOM.test(x.글)) return no('효과음을 말로 잘못 들었을 수 있음');
    if (일치.some(r => r < LINE_OK)) return no('잘못 들린 대사가 있어 대사일 수 있음');
    if (x.빈곳 > Math.max(3, sound.length * 0.25)) return no('대사를 다르게 받아쓴 것일 수 있음');
    if (script.some(s => pairUp(s, sound).length >= sound.length * 0.6)) return no('대사를 되풀이한 말');
    const run = words.slice(x.처음, x.마지막 + 1), ids = new Set(run.map(w => w.문장));
    if (!ids.has(undefined) && words.some((w, k) => ids.has(w.문장) && (k < x.처음 || k > x.마지막))) return no('말의 앞뒤 시각이 정확하지 않음');
    const over = (s, t) => Math.max(0, Math.min(s[1], t[1]) - Math.max(s[0], t[0]));
    const mine = spans.map((s, k) => over(s, [x.시작, x.끝]) > Math.max(0, ...줄.map(t => t ? over(s, t) : 0)) ? k : -1).filter(k => k >= 0);
    if (!mine.length) return no('말소리 구간을 찾지 못함');
    const from = spans[mine[0]], to = spans[mine.at(-1)];
    // 군말 구간에 대사가 걸쳐 있으면 말을 이어서 한 것이다.
    if (mine.at(-1) - mine[0] + 1 !== mine.length || mine.some(k => 줄.some(t => t && over(spans[k], t) > 0.25))) return no('대사와 이어져 있음');
    const talk = mine.reduce((t, k) => t + spans[k][1] - spans[k][0], 0);
    if (talk < MIN_EXTRA) return no('너무 짧음');
    const before = spans[mine[0] - 1]?.[1] ?? 0, after = spans[mine.at(-1) + 1]?.[0] ?? duration;
    return [{ ...row, 자를곳: [Math.max(from[0] - PAD, (before + from[0]) / 2), Math.min(to[1] + PAD, (after + to[1]) / 2)] }];
  });
}

const cutSum = cuts => cuts.reduce((t, [a, b]) => t + b - a, 0);
// 자르기 전 시각을 자른 뒤 시각으로 옮긴다.
const shift = (t, cuts) => t - cuts.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(t, b) - a), 0);

// 컷에서 [시작, 끝] 구간들을 들어낸다. 프레임 경계에 맞추고 화면과 소리를 같은 시각에서 자른다.
export function cutOut(input, output, cuts) {
  const { video, audio, duration } = probe(input), [n, d] = video.r_frame_rate.split('/').map(Number), fps = n / (d || 1);
  const edges = cuts.map(c => c.map(t => Math.round(t * fps) / fps)), keep = [];
  let at = 0;
  for (const [a, b] of edges) { if (a - at > 1 / fps) keep.push([at, a]); at = b; }
  if (duration - at > 1 / fps) keep.push([at, duration]);
  const near = 0.5 / fps, graph = keep.flatMap(([a, b], i) => {
    const sec = b - a, v = `[0:${video.index}]trim=start=${Math.max(0, a - near)}:end=${b - near},setpts=PTS-STARTPTS[v${i}]`;
    return [v, `[0:${audio.index}]atrim=start=${a}:end=${b},asetpts=PTS-STARTPTS,afade=t=in:d=0.01,afade=t=out:st=${Math.max(0, sec - 0.01)}:d=0.01[a${i}]`];
  });
  graph.push(keep.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${keep.length}:v=1:a=1[v][a]`);
  const run = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-i', input, '-filter_complex', graph.join(';'), '-map', '[v]', '-map', '[a]',
    '-r', video.r_frame_rate, '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output], { encoding: 'utf8', windowsHide: true });
  if (run.status !== 0) throw new Error('자르기 실패: ' + String(run.stderr).trim().split(/\r?\n/).at(-1));
  if (Math.abs(probe(output).duration - (duration - cutSum(edges))) > 0.15) throw new Error('자른 결과의 길이가 맞지 않습니다.');
  return edges;
}

// 자르기 전 컷을 clips/원본/에 둔다. 다른 파일이 이미 있으면 이름을 달리해 덮어쓰지 않는다.
function keepOriginal(dir, n, hash) {
  const name = basename(clipFile(n));
  mkdirSync(join(dir, 'clips/원본'), { recursive: true });
  for (const rel of [`clips/원본/${name}`, `clips/원본/${name.replace('.mp4', '')}-${hash.slice(0, 8)}.mp4`]) {
    const old = fileHash(join(dir, rel));
    if (!old) copyFileSync(join(dir, clipFile(n)), join(dir, rel));
    if (!old || old === hash) return rel;
  }
  throw new Error(`컷 ${n}의 원본을 보관할 수 없습니다.`);
}

function trim(dir, n, hash, extras, words, duration) {
  const cuts = extras.filter(x => x.자를곳).map(x => x.자를곳);
  if (cutSum(cuts) > duration * MAX_SHARE) throw new Error('잘라 낼 부분이 너무 김');
  const file = join(dir, clipFile(n)), temp = join(dir, 'clips', `.자르기-${process.pid}.mp4`);
  try {
    const edges = cutOut(file, temp, cuts), 원본 = keepOriginal(dir, n, hash);
    renameSync(temp, file);
    const left = words.filter(w => !edges.some(([a, b]) => (w.시작 + w.끝) / 2 > a && (w.시작 + w.끝) / 2 < b));
    return { 단어: left.map(w => ({ ...w, 시작: round(shift(w.시작, edges)), 끝: round(shift(w.끝, edges)) })),
      자름: { 원본, 원본길이: duration, 구간: edges.map(e => e.map(round)), 말: extras.filter(x => x.자를곳).map(x => x.말) } };
  } finally { rmSync(temp, { force: true }); }
}

export function review(dir, { okay = [], listen = transcribe } = {}) {
  const all = readJson(join(dir, FILES.컷입력)).컷, cuts = all.filter(c => dialogue(c).length);
  const wrong = okay.filter(n => !cuts.some(c => c.번호 === n));
  if (wrong.length) throw new Error(`대사 컷 번호가 아닙니다: ${wrong.join(', ')}`);
  const old = rowsOf(dir), rows = [];
  const save = () => saveJson(join(dir, REVIEW), { 컷: [...rows, ...cuts.slice(rows.length).map(c => old.get(c.번호)).filter(Boolean)] });
  for (const c of cuts) {
    const file = join(dir, clipFile(c.번호)), lines = dialogue(c).map(l => l.대사);
    let hash = fileHash(file);
    if (!hash) throw new Error(`컷 ${c.번호}의 MP4가 없습니다.`);
    const prev = old.get(c.번호), unchanged = prev?.파일해시 === hash, same = unchanged && Array.isArray(prev.단어);
    const raw = same ? null : listen(file);
    let words = same ? prev.단어 : raw.단어 ?? [], text = same ? prev.들린말 : raw.글 ?? raw, cut = same ? prev.자름 : undefined;
    const keep = (unchanged && prev.자르지않음) || okay.includes(c.번호);
    let extras = [];
    if (words.length) {
      const { duration } = probe(file);
      extras = findExtras(lines, words, speechSpans(loudness(file)), duration);
      // 이어받기 컷은 앞 컷의 마지막 화면에서 시작하므로 앞 컷의 끝은 건드리지 않는다.
      const next = all.find(x => x.번호 === c.번호 + 1);
      if (next?.이어받기) extras = extras.map(({ 자를곳, ...x }) => 자를곳 && 자를곳[1] > duration - 0.5 ? { ...x, 이유: '다음 컷이 이 장면에서 이어짐' } : { ...x, ...(자를곳 && { 자를곳 }) });
      if (keep) extras = extras.map(({ 자를곳, ...x }) => ({ ...x, 이유: x.이유 ?? '자르지 않기로 한 컷' }));
      else if (!cut && extras.some(x => x.자를곳)) try {
        const done = trim(dir, c.번호, hash, extras, words, duration);
        [words, cut, hash] = [done.단어, done.자름, fileHash(file)];
        text = words.map(w => w.글).join(' ');
        extras = extras.filter(x => !x.자를곳);
      } catch (error) { extras = extras.map(({ 자를곳, ...x }) => ({ ...x, 이유: x.이유 ?? error.message })); }
      extras = extras.map(({ 자를곳, ...x }) => ({ ...x, 이유: x.이유 ?? '한 번 자른 컷' }));
    }
    const r = compare(lines, text);
    const kept = unchanged && prev.판정 === '사용자 확인' && prev.대사.join() === lines.join();
    rows.push({ 컷: c.번호, 판정: okay.includes(c.번호) || kept ? '사용자 확인' : r.ok && !extras.length ? '통과' : '확인 필요', 일치율: round(r.rate),
      대사: lines, 들린말: text, 의심대사: r.weak, ...(extras.length && { 군말: extras }), ...(cut && { 자름: cut }), ...(keep && { 자르지않음: true }),
      단어: words.map(w => ({ ...w, 시작: round(w.시작), 끝: round(w.끝) })), 파일해시: hash });
    if (cut && !same) save(); // 뒤 컷에서 멈춰도 자른 기록은 남긴다.
  }
  saveJson(join(dir, REVIEW), { 컷: rows });
  return rows;
}

const rowsOf = dir => new Map(readJson(join(dir, REVIEW), { 컷: [] }).컷.map(r => [r.컷, r]));
const current = (dir, n) => { const r = rowsOf(dir).get(n); return r && r.파일해시 === fileHash(join(dir, clipFile(n))) ? r : null; };

// 자른 컷을 자르기 전으로 되돌린다. 그 컷은 다시 자르지 않는다. 이어서 다시 합본해야 한다.
export function undo(dir, n) {
  const row = current(dir, n);
  if (!row?.자름) throw new Error(`컷 ${n}은 군말을 자른 컷이 아닙니다.`);
  const from = join(dir, row.자름.원본), file = join(dir, clipFile(n));
  if (!existsSync(from)) throw new Error(`자르기 전 컷이 없습니다: ${row.자름.원본}`);
  copyFileSync(from, file);
  utimesSync(file, new Date(), new Date()); // 완성본보다 새 파일이어야 다시 합본한다.
  const { 자름, 단어, 군말, ...rest } = row;
  saveJson(join(dir, REVIEW), { 컷: [...rowsOf(dir).values()].map(r => r.컷 === n ? { ...rest, 자르지않음: true, 파일해시: fileHash(file) } : r) });
  return `컷 ${n}을 자르기 전으로 되돌렸습니다. next.mjs를 실행해 다시 합본하세요.`;
}

// 합본이 쓰는 값: 지금 컷 파일에서 들린 단어 시각, 콘티 시각(초)을 지금 클립 시각으로 바꾸는 함수, 군말을 자른 컷.
export const heardWords = (dir, n) => current(dir, n)?.단어 ?? [];
export function trimmedTime(dir, n, duration, planned) {
  const cut = current(dir, n)?.자름, k = planned > 0 ? (cut?.원본길이 ?? duration) / planned : 1;
  return t => cut ? shift(t * k, cut.구간) : t * k;
}
export const trims = dir => [...rowsOf(dir).keys()].map(n => current(dir, n)).filter(r => r?.자름).map(r => ({ 컷: r.컷, 말: r.자름.말, 초: round(cutSum(r.자름.구간)) }));

// 지금 컷 파일에 해당하는 검수 결과 중 들어 볼 컷 번호
export const suspects = dir => readJson(join(dir, REVIEW), { 컷: [] }).컷
  .filter(r => r.판정 === '확인 필요' && r.파일해시 === fileHash(join(dir, clipFile(r.컷)))).map(r => r.컷);

async function download() {
  if (existsSync(model())) return '음성 인식 모델이 이미 있습니다.';
  mkdirSync(dirname(model()), { recursive: true });
  const res = await fetch(URL_);
  if (!res.ok) throw new Error(`모델을 받지 못했습니다(${res.status}). 잠시 뒤 다시 시도하세요.`);
  const part = model() + '.part', hash = createHash('sha256');
  try {
    await pipeline(Readable.fromWeb(res.body), new Transform({ transform(b, _, done) { hash.update(b); done(null, b); } }), createWriteStream(part));
    if (hash.digest('hex') !== SHA) throw new Error('받은 모델 파일이 올바르지 않습니다. 다시 받으세요.');
    renameSync(part, model());
  } finally { rmSync(part, { force: true }); }
  return '음성 인식 모델을 받았습니다.';
}

if (isMain(import.meta.url)) try {
  const args = process.argv.slice(2);
  if (args.includes('--모델받기')) console.log(await download());
  else {
    const at = args.indexOf('--괜찮음');
    const okay = at < 0 ? [] : args.splice(at, 2)[1].split(',').map(Number);
    if (!args[0]) throw new Error('사용법: node review.mjs <작품 폴더> [--괜찮음 3,5] [--되돌리기 2] | --모델받기');
    const back = args.indexOf('--되돌리기');
    const why = back < 0 && unavailable();
    if (back >= 0) { const n = Number(args[back + 1]); if (!n) throw new Error('되돌릴 컷 번호를 적으세요: --되돌리기 2'); console.log(undo(resolve(args[0]), n)); }
    else if (why) console.log('대사 검수 건너뜀: ' + why);
    else {
      const rows = review(resolve(args[0]), { okay }), need = rows.filter(r => r.판정 === '확인 필요');
      for (const r of need) console.log(`컷 ${r.컷} 확인 필요 (일치율 ${Math.round(r.일치율 * 100)}%)\n  대본: ${r.대사.join(' / ')}\n  들린 말: ${r.들린말 || '(말소리 없음)'}${r.의심대사.length ? `\n  의심 대사: ${r.의심대사.join(' / ')}` : ''}${(r.군말 ?? []).map(x => `\n  대본에 없는 말: ${x.시작}~${x.끝}초 “${x.말}” (자르지 않음: ${x.이유})`).join('')}`);
      for (const x of trims(resolve(args[0]))) console.log(`컷 ${x.컷}: 대본에 없는 말 “${x.말.join('” “')}” ${x.초}초를 잘라 냈습니다(0크레딧). 되돌리기: review.mjs <작품 폴더> --되돌리기 ${x.컷}`);
      console.log(`대사 컷 ${rows.length}개 중 ${rows.length - need.length}개 통과${need.length ? `, 들어 볼 컷 ${need.map(r => r.컷).join(', ')}` : ''}`);
    }
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
