import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CAPTION_Y, editFinal, srtToAss } from '../scripts/edit-final.mjs';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

test('SRT를 영상 크기 기준 ASS로 바꾸고 모든 줄을 화면 높이 66%에 고정한다', () => {
  const ass = srtToAss('1\n00:00:01,200 --> 00:00:02,850\n안녕하세요\n\n2\n00:01:02,000 --> 00:01:03,500\n첫 줄\n둘째 줄\n', 1080, 1920);
  assert.equal(CAPTION_Y, 0.66);
  assert.match(ass, /PlayResX: 1080\nPlayResY: 1920/);
  const events = ass.split('\n').filter(l => l.startsWith('Dialogue:'));
  assert.deepEqual(events, [
    'Dialogue: 0,0:00:01.20,0:00:02.85,Default,,0,0,0,,{\\an5\\pos(540,1267)}안녕하세요',
    'Dialogue: 0,0:01:02.00,0:01:03.50,Default,,0,0,0,,{\\an5\\pos(540,1267)}첫 줄\\N둘째 줄',
  ]);
});

test('렌더한 자막의 세로 중심이 화면 높이 66% 근처에 놓인다', { skip: !hasFfmpeg && 'ffmpeg 없음' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'caption-pos-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const src = join(dir, 'black.mp4'), out = join(dir, 'out.mp4'), srt = join(dir, '자막.srt');
  spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=360x640:d=2', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
  writeFileSync(srt, '1\n00:00:00,000 --> 00:00:02,000\n자막 위치 확인\n');
  editFinal(src, out, { subtitles: srt });
  const gray = spawnSync('ffmpeg', ['-v', 'error', '-ss', '1', '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 24 }).stdout;
  const rows = [];
  for (let y = 0; y < 640; y++) if (gray.subarray(y * 360, (y + 1) * 360).some(v => v > 200)) rows.push(y);
  assert.ok(rows.length, '자막이 그려지지 않았습니다');
  const center = (rows[0] + rows.at(-1)) / 2 / 640;
  assert.ok(Math.abs(center - 0.66) < 0.02, `자막 중심 ${center.toFixed(3)}`);
});
