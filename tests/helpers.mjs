import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const hasFfmpeg = !spawnSync('ffmpeg', ['-version'], { windowsHide: true }).error;
export const fixture = join(import.meta.dirname, 'fixtures', 'sample');

export function tempDir(t, prefix = 'lite-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// 샘플 작품: 원문 + (선택) 대본·콘티·컷입력
export function sampleWork(t, files = []) {
  const dir = join(tempDir(t), '제 권리거든요');
  cpSync(fixture, dir, { recursive: true, filter: src => src === fixture || files.some(f => src.endsWith(f)) });
  return dir;
}

export function makeClip(file, seconds = 1, size = '108x192') {
  const run = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=24:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-shortest', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', file], { windowsHide: true });
  if (run.status !== 0) throw new Error(String(run.stderr));
}
