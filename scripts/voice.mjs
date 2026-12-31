// 영상 초안의 임시 목소리. Supertonic 3를 이 PC에서 돌리고, 없으면 운영체제 기본 한국어 음성을 쓴다. 크레딧은 들지 않는다.
// 사용법: node voice.mjs --받기   (약 400MB, 처음 한 번) | node voice.mjs --견본 <폴더>
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isMain } from './lib.mjs';
import { HOME } from './script-check.mjs';

const RUNTIME = join(HOME, 'voice'), PACKAGE = 'onnxruntime-node@1.31.1';
const MODEL = join(HOME, 'models', 'supertonic-3');
const BASE = 'https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/';
const SUMS = {
  'onnx/duration_predictor.onnx': 'c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db',
  'onnx/text_encoder.onnx': 'c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff',
  'onnx/unicode_indexer.json': '9bf7346e43883a81f8645c81224f786d43c5b57f3641f6e7671a7d6c493cb24f',
  'onnx/vector_estimator.onnx': '883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c',
  'onnx/vocoder.onnx': '085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba',
  'voice_styles/F1.json': 'bbdec6ee00231c2c742ad05483df5334cab3b52fda3ba38e6a07059c4563dbc2',
  'voice_styles/F2.json': '7c722c6a72707b1a77f035d67f0d1351ba187738e06f7683e8c72b1df3477fc6',
  'voice_styles/F3.json': '12f6ef2573baa2defa1128069cb59f203e3ab67c92af77b42df8a0e3a2f7c6ab',
  'voice_styles/F4.json': 'c2fa764c1225a76dfc3e2c73e8aa4f70d9ee48793860eb34c295fff01c2e032b',
  'voice_styles/F5.json': '45966e73316415626cf41a7d1c6f3b4c70dbc1ba2bee5c1978ef0ce33244fc8d',
  'voice_styles/M1.json': 'e35604687f5d23694b8e91593a93eec0e4eca6c0b02bb8ed69139ab2ea6b0a5b',
  'voice_styles/M2.json': 'b76cbf62bac707c710cf0ae5aba5e31eea1a6339a9734bfae33ab98499534a50',
  'voice_styles/M3.json': 'ea1ac35ccb91b0d7ecad533a2fbd0eec10c91513d8951e3b25fbba99954e159b',
  'voice_styles/M4.json': 'ca8eefad4fcd989c9379032ff3e50738adc547eeb5e221b82593a6d7b3bac303',
  'voice_styles/M5.json': 'dd22b92740314321f8ae11c5e87f8dd60d060f15dd3a632b5adf77f471f77af2',
};
// 목소리를 잰 높이 순서(높음 → 낮음). 나이가 많을수록 낮은 목소리를 맡긴다.
const ORDER = { 여: ['F2', 'F4', 'F1', 'F3', 'F5'], 남: ['M1', 'M4', 'M3', 'M5', 'M2'] };
const TWIN = { M2: 'M5', M5: 'M2' }; // 높이가 거의 같아 함께 쓰면 구분하기 어렵다.
export const VOICES = [...ORDER.여, ...ORDER.남];
export const installed = () => existsSync(join(RUNTIME, 'node_modules/onnxruntime-node')) && Object.keys(SUMS).every(f => existsSync(join(MODEL, f)));

// 인물마다 다른 목소리를 맡긴다. people: [{ 이름, 여, 나이 }], fixed: 사용자가 정한 { 이름: 목소리 }
export function cast(people, fixed = {}) {
  const out = {};
  for (const p of people) if (VOICES.includes(fixed[p.이름])) out[p.이름] = fixed[p.이름];
  for (const p of people) {
    if (out[p.이름]) continue;
    const list = ORDER[p.여 ? '여' : '남'], want = p.나이 >= 60 ? 4 : p.나이 >= 50 ? 3 : p.나이 >= 40 ? 2 : p.나이 >= 30 ? 1 : 0;
    const far = i => Math.abs(i - want) + (Object.values(out).includes(TWIN[list[i]]) ? 1.5 : 0);
    const near = [...list.keys()].sort((a, b) => far(a) - far(b));
    out[p.이름] = list[near.find(i => !Object.values(out).includes(list[i])) ?? want];
  }
  return out;
}

async function fetchFile(name) {
  const file = join(MODEL, name), part = file + '.part', hash = createHash('sha256');
  if (existsSync(file)) return;
  mkdirSync(dirname(file), { recursive: true });
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`목소리 파일을 받지 못했습니다(${res.status}). 잠시 뒤 다시 시도하세요.`);
  try {
    await pipeline(Readable.fromWeb(res.body), new Transform({ transform(b, _, done) { hash.update(b); done(null, b); } }), createWriteStream(part));
    if (hash.digest('hex') !== SUMS[name]) throw new Error(`받은 파일이 올바르지 않습니다(${name}). 다시 받으세요.`);
    renameSync(part, file);
  } finally { rmSync(part, { force: true }); }
}

export async function download() {
  if (installed()) return '초안 목소리가 이미 있습니다.';
  if (!existsSync(join(RUNTIME, 'node_modules/onnxruntime-node'))) {
    mkdirSync(RUNTIME, { recursive: true });
    // 윈도우의 npm은 .cmd라 셸로 실행한다. 인자는 모두 고정 값이고 경로는 cwd로만 넘긴다.
    const run = spawnSync(`npm install --prefix . --ignore-scripts --no-audit --no-fund --no-package-lock ${PACKAGE}`, { cwd: RUNTIME, shell: true, encoding: 'utf8', windowsHide: true });
    if (run.status !== 0) throw new Error('목소리 실행 파일을 설치하지 못했습니다: ' + String(run.stderr).trim().split(/\r?\n/).at(-1));
  }
  await Promise.all(Object.keys(SUMS).map(fetchFile));
  return '초안 목소리(Supertonic 3)를 받았습니다.';
}

export function clean(text) {
  const t = text.normalize('NFKD').replace(/\p{Extended_Pictographic}/gu, '').replace(/[–‑—]/g, '-').replace(/[“”]/g, '"').replace(/[‘’´`]/g, "'").replace(/[_[\]|/#→←<>]/g, ' ').replace(/[♥☆♡©\\]/g, '')
    .replace(/ ([,.!?;:'])/g, '$1').replace(/\s+/g, ' ').trim();
  return `<ko>${/[.!?;:,'")}…]$/.test(t) ? t : t + '.'}</ko>`;
}

function wavFile(samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  return b;
}

// 같은 대본은 늘 같은 소리가 나도록 정해진 씨앗으로 잡음을 만든다.
function noise(n, seed) {
  let s = seed >>> 0;
  const rnd = () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  return Float32Array.from({ length: n }, () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd()));
}

// jobs: [{ 대사, 목소리, 자리(초), 느림, 파일 }]
async function supertonic(jobs) {
  const ort = createRequire(join(RUNTIME, 'x.js'))('onnxruntime-node');
  const json = f => JSON.parse(readFileSync(join(MODEL, f), 'utf8'));
  const open = n => ort.InferenceSession.create(join(MODEL, `onnx/${n}.onnx`), { logSeverityLevel: 3 });
  const [durOrt, textOrt, stepOrt, wavOrt] = await Promise.all(['duration_predictor', 'text_encoder', 'vector_estimator', 'vocoder'].map(open));
  const index = json('onnx/unicode_indexer.json'), styles = new Map();
  const F = (d, dims) => new ort.Tensor('float32', d instanceof Float32Array ? d : Float32Array.from(d), dims);
  const first = (session, r) => r[session.outputNames[0]];
  const RATE = 44100, CHUNK = 512 * 6, DIM = 24 * 6, STEPS = 8;
  for (const [i, job] of jobs.entries()) {
    if (!styles.has(job.목소리)) {
      const s = json(`voice_styles/${job.목소리}.json`), t = k => F(s[k].data.flat(Infinity), s[k].dims);
      styles.set(job.목소리, { ttl: t('style_ttl'), dp: t('style_dp') });
    }
    const style = styles.get(job.목소리);
    const ids = Array.from(clean(job.대사)).map(c => index[c.codePointAt(0)] ?? -1).filter(v => v >= 0), n = ids.length;
    const text_ids = new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, n]), text_mask = F(new Float32Array(n).fill(1), [1, 1, n]);
    const natural = first(durOrt, await durOrt.run({ text_ids, style_dp: style.dp, text_mask })).data[0];
    const seconds = natural / Math.min(2, Math.max(job.느림 ? .92 : 1.02, natural / job.자리));
    const text_emb = first(textOrt, await textOrt.run({ text_ids, style_ttl: style.ttl, text_mask }));
    const len = Math.ceil(seconds * RATE / CHUNK), latent_mask = F(new Float32Array(len).fill(1), [1, 1, len]);
    let x = F(noise(DIM * len, 20260 + i), [1, DIM, len]);
    for (let k = 0; k < STEPS; k++) x = first(stepOrt, await stepOrt.run({ noisy_latent: x, text_emb, style_ttl: style.ttl, text_mask, latent_mask, current_step: F([k], [1]), total_step: F([STEPS], [1]) }));
    const wav = first(wavOrt, await wavOrt.run({ latent: x })).data;
    writeFileSync(job.파일, wavFile(wav.subarray(0, Math.floor(seconds * RATE)), RATE));
  }
}

// 운영체제 음성은 하나뿐이라 draft.mjs가 높낮이를 바꿔 인물을 구분한다.
function system(jobs, tmp) {
  const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
  if (process.platform === 'darwin') {
    for (const j of jobs) if (run('say', ['-v', 'Yuna', '-o', j.파일, '--data-format=LEI16@22050', '--', j.대사]).status !== 0) return false;
    return true;
  }
  if (process.platform !== 'win32') return false;
  writeFileSync(join(tmp, 'say.json'), JSON.stringify(jobs.map(j => ({ t: j.대사, f: j.파일 }))));
  writeFileSync(join(tmp, 'say.ps1'), `\uFEFF$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$s=New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoiceByHints('NotSet','NotSet',0,[Globalization.CultureInfo]'ko-KR')
if($s.Voice.Culture.Name -ne 'ko-KR'){exit 3}
foreach($i in (Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot 'say.json')|ConvertFrom-Json)){$s.SetOutputToWaveFile($i.f);$s.Speak($i.t)}
$s.Dispose()`);
  return run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(tmp, 'say.ps1')]).status === 0;
}

// 어떤 목소리로 만들었는지 돌려준다. 모두 안 되면 '없음'(소리 없이 초안을 만든다).
export async function speak(jobs, tmp) {
  if (!jobs.length) return '없음';
  if (installed()) try { await supertonic(jobs); return 'Supertonic 3'; } catch (e) { console.error('Supertonic을 쓰지 못해 기본 음성으로 대신합니다: ' + e.message); }
  return system(jobs, tmp) ? '기본 음성' : '없음';
}

if (isMain(import.meta.url)) try {
  const [what, folder] = process.argv.slice(2);
  if (what === '--받기') console.log(await download());
  else if (what === '--견본' && folder) {
    if (!installed()) throw new Error('먼저 `voice.mjs --받기`로 목소리를 받으세요.');
    mkdirSync(folder, { recursive: true });
    await supertonic(VOICES.map(v => ({ 대사: '아버지, 내일 저랑 같이 걸어요. 구두도 사람도, 한 짝으론 못 걷습니다.', 목소리: v, 자리: 60, 파일: join(resolve(folder), v + '.wav') })));
    console.log(`목소리 견본 ${VOICES.length}개: ${resolve(folder)}`);
  } else throw new Error('사용법: node voice.mjs --받기 | --견본 <폴더>');
} catch (error) { console.error(error.message); process.exitCode = 1; }
