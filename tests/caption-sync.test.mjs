import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { FRAME, loudness, placeLines, showTimes, speechSpans, syncClip } from '../scripts/caption-sync.mjs';
import { hasFfmpeg, tempDir } from './helpers.mjs';

// [시작, 끝, dB] 구간으로 FRAME 간격 음량 배열을 만든다. 나머지는 배경 -55dB.
const levels = (seconds, loud) => Array.from({ length: Math.round(seconds / FRAME) }, (_, i) =>
  loud.find(([s, e]) => i * FRAME >= s - 1e-9 && i * FRAME < e - 1e-9)?.[2] ?? -55);
const near = (actual, expected, tolerance = 0.06) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≠ ${expected}`);

test('배경보다 뚜렷하게 큰 소리만 말소리 구간으로 잡고 짧은 숨 간격은 잇는다', () => {
  const spans = speechSpans(levels(6, [[1, 2, -18], [2.1, 3, -20], [4, 4.05, -15], [4.5, 5.5, -22]]));
  assert.deepEqual(spans.map(([s, e]) => [+s.toFixed(2), +e.toFixed(2)]), [[1, 3], [4.5, 5.5]]);
  assert.deepEqual(speechSpans(levels(4, [[0, 4, -30]])), []); // 처음부터 끝까지 같은 소리(배경음악)면 찾지 않는다.
});

test('대사 줄은 말소리 구간을 차례로 맡고, 앞뒤 효과음은 건너뛴다', () => {
  const lines = ['저 피곤해서 먼저 갈게요.', '다들 고생하고 있으니까, 조금만 함께해 주시면 안 될까요?', '퇴근은 제 권리잖아요.'];
  const spans = [[0.35, 0.55], [1.25, 1.4], [1.7, 2], [2.35, 3.6], [3.85, 5.1], [5.45, 6.8], [7.75, 8.9], [11.4, 12.05]];
  const placed = placeLines(lines, spans, [[0, 3], [3, 7], [7, 10]]);
  [[1.25, 3.6], [3.85, 6.8], [7.75, 8.9]].forEach(([s, e], j) => { near(placed[j][0], s); near(placed[j][1], e); });
});

test('쉬지 않고 이어 말한 두 줄은 한 구간을 글자 수로 나눈다', () => {
  const placed = placeLines(['제가 도대체 왜 안 되는데요?', '우수사원 뽑는 건 제 권리거든요.'], [[0.2, 4.6]]);
  near(placed[0][0], 0.2);
  assert.ok(placed[0][1] > 2 && placed[0][1] < 2.5 && placed[1][0] === placed[0][1], JSON.stringify(placed));
  near(placed[1][1], 4.6);
});

test('말소리 길이가 대사 분량과 맞지 않으면 배치하지 않는다', () => {
  assert.equal(placeLines(['이번 우수사원에게는 포상금 100만 원을 지급하겠습니다.'], [[1, 1.2]]), null);
  assert.equal(placeLines(['네.'], []), null);
});

test('자막은 말소리보다 살짝 먼저 뜨고, 다음 줄과 겹치지 않게 잠깐 남는다', () => {
  const shown = showTimes([[1, 2], [2.1, 3]], 4);
  near(shown[0][0], 0.95, 0.001);
  assert.ok(shown[0][1] < shown[1][0], JSON.stringify(shown));
  near(shown[1][1], 3.25, 0.001);
});

test('실제 클립 소리에서 대사 시각을 찾는다', { skip: !hasFfmpeg && 'ffmpeg 없음' }, t => {
  const clip = join(tempDir(t), 'clip.mp4');
  // 옅은 배경 소음 위에 1.0~2.6초, 3.4~4.6초에 말소리 대역의 소리를 얹는다.
  const run = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=108x192:rate=24:duration=6',
    '-f', 'lavfi', '-i', 'anoisesrc=d=6:c=pink:a=0.005', '-f', 'lavfi', '-i', 'sine=f=600:d=6',
    '-filter_complex', "[2]volume='between(t,1,2.6)+between(t,3.4,4.6)':eval=frame[s];[1][s]amix=inputs=2:normalize=0[a]",
    '-map', '0:v', '-map', '[a]', '-shortest', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', clip], { windowsHide: true });
  assert.equal(run.status, 0, String(run.stderr));
  assert.ok(loudness(clip).length > 100);
  const shown = syncClip(clip, ['이유가 어디 있어요?', '제 권리잖아요.'], 6);
  near(shown[0][0], 0.95, 0.12);
  near(shown[1][0], 3.35, 0.12);
});
