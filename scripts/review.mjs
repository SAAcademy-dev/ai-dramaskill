// 대사 검수: 받은 컷의 말을 FFmpeg의 whisper로 받아써 대본과 비교한다. 컷을 다시 만들지는 않는다.
// 사용법: node review.mjs <작품 폴더> [--괜찮음 3,5] | node review.mjs --모델받기
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dialogue } from './check.mjs';
import { probe } from './join-clips.mjs';
import { clipFile, FILES, fileHash, isMain, readJson, saveJson } from './lib.mjs';
import { HOME } from './script-check.mjs';

export const REVIEW = '검수.json';
const NAME = 'ggml-large-v3-turbo-q5_0.bin';
const MODEL = process.env.DRAMA_WHISPER_MODEL || join(HOME, 'models', NAME);
const URL_ = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' + NAME;
const SHA = '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2';
const LINE_OK = 0.65, CUT_OK = 0.75; // 자모 단위. 사투리·연음 받아쓰기 차이는 넘기고 빠지거나 바뀐 대사를 잡는다.

const jamo = s => s.normalize('NFD').replace(/[^\p{L}\p{N}]+/gu, '');

// 두 글을 순서대로 맞춘 최장 공통 부분. 대본 쪽 글자마다 맞았는지 돌려준다.
function matched(a, b) {
  const w = b.length + 1, t = new Uint16Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const hit = new Array(a.length).fill(false), pairs = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]); else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++; else j++;
  }
  // 우연히 맞은 낱자는 빼고 세 자모 이상 이어진 곳만 센다.
  for (let s = 0, e; s < pairs.length; s = e) {
    for (e = s + 1; e < pairs.length && pairs[e][0] === pairs[e - 1][0] + 1 && pairs[e][1] === pairs[e - 1][1] + 1; e++);
    if (e - s >= 3) for (let k = s; k < e; k++) hit[pairs[k][0]] = true;
  }
  return hit;
}

export function compare(lines, heard) {
  const parts = lines.map(jamo), want = parts.join(''), got = jamo(heard);
  const hit = matched(want, got);
  let at = 0;
  const weak = lines.filter((_, i) => { const n = parts[i].length, ok = hit.slice(at, at += n).filter(Boolean).length; return n && ok / n < LINE_OK; });
  const rate = want.length + got.length ? 2 * hit.filter(Boolean).length / (want.length + got.length) : 1;
  return { rate, weak, ok: rate >= CUT_OK && !weak.length };
}

// 검수할 수 없는 이유. 있으면 건너뛰고 합본은 계속한다.
export function unavailable() {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8', windowsHide: true });
  if (run.error || !/\bwhisper\b/.test(run.stdout)) return '이 FFmpeg에는 받아쓰기 기능(whisper)이 없습니다. FFmpeg 8 이상 full 버전이 필요합니다.';
  if (!existsSync(MODEL)) return '음성 인식 모델이 없습니다. 사용자가 원하면 `review.mjs --모델받기`(약 574MB)로 한 번만 받습니다.';
  return '';
}

function transcribe(file) {
  if (!probe(file).audio) return '';
  // 모델 경로의 드라이브 콜론을 피하려고 모델 폴더에서 실행한다. 컷은 30초 이하라 한 번에 듣는다.
  const run = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-vn', '-af',
    `aresample=16000,aformat=channel_layouts=mono,whisper=model=${basename(MODEL)}:language=ko:queue=30:format=json:destination=-`, '-f', 'null', '-'],
  { cwd: dirname(MODEL), encoding: 'utf8', windowsHide: true });
  if (run.status !== 0) throw new Error(`${basename(file)} 받아쓰기 실패: ${run.stderr.trim().split(/\r?\n/).at(-1)}`);
  return run.stdout.split(/\r?\n/).filter(l => l.startsWith('{')).map(l => JSON.parse(l).text.trim()).join(' ').trim();
}

export function review(dir, { okay = [], listen = transcribe } = {}) {
  const cuts = readJson(join(dir, FILES.컷입력)).컷.filter(c => dialogue(c).length);
  const wrong = okay.filter(n => !cuts.some(c => c.번호 === n));
  if (wrong.length) throw new Error(`대사 컷 번호가 아닙니다: ${wrong.join(', ')}`);
  const old = new Map((readJson(join(dir, REVIEW), { 컷: [] }).컷).map(r => [r.컷, r]));
  const rows = cuts.map(c => {
    const file = join(dir, clipFile(c.번호)), hash = fileHash(file), lines = dialogue(c).map(l => l.대사);
    if (!hash) throw new Error(`컷 ${c.번호}의 MP4가 없습니다.`);
    const prev = old.get(c.번호), same = prev?.파일해시 === hash;
    const heard = same ? prev.들린말 : listen(file);
    const r = compare(lines, heard);
    const kept = same && prev.판정 === '사용자 확인' && prev.대사.join() === lines.join();
    return { 컷: c.번호, 판정: okay.includes(c.번호) || kept ? '사용자 확인' : r.ok ? '통과' : '확인 필요', 일치율: Math.round(r.rate * 100) / 100,
      대사: lines, 들린말: heard, 의심대사: r.weak, 파일해시: hash };
  });
  saveJson(join(dir, REVIEW), { 컷: rows });
  return rows;
}

// 지금 컷 파일에 해당하는 검수 결과 중 들어 볼 컷 번호
export const suspects = dir => readJson(join(dir, REVIEW), { 컷: [] }).컷
  .filter(r => r.판정 === '확인 필요' && r.파일해시 === fileHash(join(dir, clipFile(r.컷)))).map(r => r.컷);

async function download() {
  if (existsSync(MODEL)) return '음성 인식 모델이 이미 있습니다.';
  mkdirSync(dirname(MODEL), { recursive: true });
  const res = await fetch(URL_);
  if (!res.ok) throw new Error(`모델을 받지 못했습니다(${res.status}). 잠시 뒤 다시 시도하세요.`);
  const part = MODEL + '.part', hash = createHash('sha256');
  try {
    await pipeline(Readable.fromWeb(res.body), new Transform({ transform(b, _, done) { hash.update(b); done(null, b); } }), createWriteStream(part));
    if (hash.digest('hex') !== SHA) throw new Error('받은 모델 파일이 올바르지 않습니다. 다시 받으세요.');
    renameSync(part, MODEL);
  } finally { rmSync(part, { force: true }); }
  return '음성 인식 모델을 받았습니다.';
}

if (isMain(import.meta.url)) try {
  const args = process.argv.slice(2);
  if (args.includes('--모델받기')) console.log(await download());
  else {
    const at = args.indexOf('--괜찮음');
    const okay = at < 0 ? [] : args.splice(at, 2)[1].split(',').map(Number);
    if (!args[0]) throw new Error('사용법: node review.mjs <작품 폴더> [--괜찮음 3,5] | --모델받기');
    const why = unavailable();
    if (why) console.log('대사 검수 건너뜀: ' + why);
    else {
      const rows = review(resolve(args[0]), { okay }), need = rows.filter(r => r.판정 === '확인 필요');
      for (const r of need) console.log(`컷 ${r.컷} 확인 필요 (일치율 ${Math.round(r.일치율 * 100)}%)\n  대본: ${r.대사.join(' / ')}\n  들린 말: ${r.들린말 || '(말소리 없음)'}${r.의심대사.length ? `\n  의심 대사: ${r.의심대사.join(' / ')}` : ''}`);
      console.log(`대사 컷 ${rows.length}개 중 ${rows.length - need.length}개 통과${need.length ? `, 들어 볼 컷 ${need.map(r => r.컷).join(', ')}` : ''}`);
    }
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
