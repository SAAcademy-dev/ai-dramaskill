// 참고 영상 분석: 실측 길이, 장면 전환으로 컷 나누기, 컷별 대표 프레임과 모음 한 장, 오디오 wav. 결과는 레퍼런스.json 하나.
// 사용법: node reference.mjs <작품 폴더> [영상 파일(작품 안)]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FILES, isMain, pad, projectFile, readJson, saveJson } from './lib.mjs';
import { previewImage } from './reference-image.mjs';

export const VIDEO_EXT = /\.(mp4|mov|webm|m4v)$/i;
export const MIN_CUT = 0.6;
const r2 = n => Math.round(n * 100) / 100;

export function probeMedia(video) {
  const run = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', video], { encoding: 'utf8', windowsHide: true });
  if (run.error) throw run.error;
  const info = run.status === 0 ? JSON.parse(run.stdout) : null;
  const seconds = Number(info?.format?.duration);
  if (!info?.streams?.some(s => s.codec_type === 'video') || !(seconds > 0)) throw new Error('참고 영상의 화면이나 길이를 읽을 수 없습니다. 재생되는 영상 파일을 다시 첨부해 주세요.');
  return { seconds, audio: info.streams.some(s => s.codec_type === 'audio') };
}

// FFmpeg 장면 전환 감지 → 컷 시작 시각 목록.
export function detectCutTimes(video, threshold = 0.3) {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', video, '-filter:v', `select='gt(scene,${threshold})',showinfo`, '-an', '-f', 'null', '-'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error('컷 감지에 실패했습니다: ' + (run.stderr || '').trim().split('\n').at(-1));
  return [...run.stderr.matchAll(/pts_time:([\d.]+)/g)].map(m => Number(m[1])).filter(t => t > 0);
}

// 컷 시작 시각 → 컷 목록. MIN_CUT보다 짧은 조각은 앞 컷(첫 조각은 다음 컷)에 붙인다.
export function cutsFromTimes(times, total, minCut = MIN_CUT) {
  const bounds = [0, ...[...new Set(times)].sort((a, b) => a - b).filter(t => t > 0 && t < total), total];
  const cuts = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    if (cuts.length && bounds[i + 1] - bounds[i] < minCut) cuts.at(-1).end = bounds[i + 1];
    else cuts.push({ start: bounds[i], end: bounds[i + 1] });
  }
  if (cuts.length > 1 && cuts[0].end - cuts[0].start < minCut) { cuts[1].start = 0; cuts.shift(); }
  return cuts.map((c, i) => ({ 번호: i + 1, 시작: r2(c.start), 끝: r2(c.end), 초: r2(c.end - c.start) }));
}

export function analyze(dir, name) {
  const video = projectFile(dir, name);
  const { seconds, audio } = probeMedia(video);
  const cuts = cutsFromTimes(detectCutTimes(video), seconds);
  mkdirSync(join(dir, 'images/참고영상'), { recursive: true });
  for (const c of cuts) {
    c.프레임 = `images/참고영상/${pad(c.번호)}.jpg`;
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String((c.시작 + c.끝) / 2), '-i', video, '-frames:v', '1', '-vf', 'scale=480:-2', '-update', '1', join(dir, c.프레임)], { windowsHide: true });
  }
  const 모음 = previewImage(dir, cuts.map(c => c.프레임)).file;
  let 오디오 = null;
  if (audio) {
    오디오 = '참고영상-오디오.wav';
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', video, '-vn', '-ac', '1', '-ar', '16000', join(dir, 오디오)], { windowsHide: true });
  }
  // 받아쓰기 도구가 없으므로 대사는 미확인으로 둔다. 사용자가 붙여 준 대사만 쓴다(지어내지 않음).
  const ref = { 영상: name, 길이: r2(seconds), 모음, 오디오, 대사상태: audio ? '미확인' : '없음', 컷: cuts };
  saveJson(join(dir, FILES.레퍼런스), ref);
  return ref;
}

// 감독 분석이 끝났는지: 모든 컷에 행동·카메라가 있어야 한다.
export const analyzed = ref => ref.컷.length > 0 && ref.컷.every(c => String(c.행동 ?? '').trim() && String(c.카메라 ?? '').trim());

if (isMain(import.meta.url)) try {
  const [dirArg, name] = process.argv.slice(2);
  const dir = resolve(dirArg);
  const p = readJson(join(dir, FILES.진행), {});
  const file = name ?? p.참고?.영상;
  if (!file || !existsSync(projectFile(dir, file))) throw new Error('사용법: node reference.mjs <작품 폴더> [작품 안 영상 파일]');
  const ref = analyze(dir, file);
  console.log(`실측 ${ref.길이}초 · 컷 ${ref.컷.length}개 · 대표 프레임 모음 ${ref.모음}${ref.오디오 ? ` · 오디오 ${ref.오디오}(대사 미확인)` : ' · 오디오 없음'}`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
