// gen-input(8f42aa7)의 reference-image 테스트를 새 경로 규칙에 맞춘 것.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pngInfo, solidPng } from '../scripts/png.mjs';
import { clipTile, lastFrame, mainPanel, previewImage, readPixels, videoReference } from '../scripts/reference-image.mjs';
import { hasFfmpeg, makeClip, tempDir } from './helpers.mjs';

function folder(t) {
  const dir = tempDir(t, 'ref-image-');
  mkdirSync(join(dir, 'images/기준'), { recursive: true });
  return dir;
}

// 설정 시트(메인 뷰 + 오른쪽 열·아래 줄의 L자 디테일 칸)를 흉내 낸 작은 합성 이미지.
function lSheet(width = 120, height = 80, vx = 86, hy = 56) {
  return solidPng(width, height, undefined, (x, y) => {
    const line = x === vx || x === vx + 1 || (y === hy || y === hy + 1) && x < vx
      || x > vx + 1 && y === 30 || y > hy + 1 && (x === 30 || x === 58);
    if (line) return [255, 255, 255];
    const v = ((x * 7 + y * 13) % 50) * 4;
    return x < vx && y < hy ? [v, 40, 90] : [30, v, 60];
  });
}

test('여러 칸 시트에서 대표 큰 칸만 잘라 영상 참조로 쓰고 원본은 보존한다', t => {
  const dir = folder(t);
  const sheet = lSheet();
  writeFileSync(join(dir, 'images/기준/한서아.png'), sheet);
  assert.deepEqual(mainPanel(readPixels(sheet)), { x: 0, y: 0, width: 86, height: 56 });
  const chosen = videoReference(dir, 'images/기준/한서아.png');
  assert.equal(chosen.file, 'images/영상참조/한서아.png');
  const info = pngInfo(readFileSync(join(dir, chosen.file)));
  assert.deepEqual([info.width, info.height], [86, 56]);
  assert.ok(readFileSync(join(dir, 'images/기준/한서아.png')).equals(sheet));
});

test('한 장짜리 사진은 그대로 복사하고 칸 지정이 있으면 그 칸을 쓴다', t => {
  const dir = folder(t);
  writeFileSync(join(dir, 'images/기준/단색.png'), solidPng(64, 48, [200, 180, 160]));
  const one = videoReference(dir, 'images/기준/단색.png');
  assert.deepEqual(one, { file: 'images/영상참조/단색.png', source: 'images/기준/단색.png' });
  assert.deepEqual([pngInfo(readFileSync(join(dir, one.file))).width], [64]);
  writeFileSync(join(dir, 'images/기준/시트.png'), lSheet());
  assert.equal(videoReference(dir, 'images/기준/시트.png', false).panel, undefined);
  assert.deepEqual(videoReference(dir, 'images/기준/시트.png', { x: 0, y: 0, width: 0.5, height: 0.5 }).panel, { x: 0, y: 0, width: 60, height: 40 });
  assert.throws(() => videoReference(dir, 'images/기준/시트.png', { width: 2, height: 1 }), /0~1 비율/);
});

test('확인용 사본과 모음은 긴 변 768px 이하', t => {
  const dir = folder(t);
  writeFileSync(join(dir, 'images/큰.png'), solidPng(2000, 1000, undefined, (x, y) => [x % 256, y % 256, 0]));
  writeFileSync(join(dir, 'images/세로.png'), solidPng(300, 900, [10, 20, 30]));
  const one = previewImage(dir, ['images/큰.png']);
  assert.deepEqual([one.width, one.height], [768, 384]);
  const many = previewImage(dir, ['images/큰.png', 'images/세로.png', 'images/큰.png']);
  assert.match(many.file, /^images\/확인용\/모음-3장-/);
  const info = pngInfo(readFileSync(join(dir, many.file)));
  assert.ok(Math.max(info.width, info.height) <= 768);
});

test('컷 검수 타일 한 장과 이어받기 마지막 프레임', { skip: !hasFfmpeg && 'ffmpeg 없음' }, t => {
  const dir = folder(t);
  mkdirSync(join(dir, 'clips'));
  makeClip(join(dir, 'clips/01.mp4'), 2, '1080x1920');
  const tile = clipTile(dir, 'clips/01.mp4', 6);
  const size = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', join(dir, tile.file)], { encoding: 'utf8' })
    .trim().split(',').map(Number);
  assert.ok(Math.max(...size) <= 768, size.join('x'));
  const frame = lastFrame(dir, 'clips/01.mp4', 2);
  assert.equal(frame.file, 'images/이어받기/02.png');
  assert.equal(pngInfo(readFileSync(join(dir, frame.file))).height, 1920);
});
