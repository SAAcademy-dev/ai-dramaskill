import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { init } from '../scripts/next.mjs';
import { approve, claim, complete, loadProgress, loadReceipts, media, parseRange, regenerate, run, spent, usage } from '../scripts/record.mjs';
import { sampleWork } from './helpers.mjs';

function work(t) {
  const dir = sampleWork(t, ['컷입력.json']);
  init(dir);
  return dir;
}

test('같은 키는 한 번만 접수되고 작업 ID 없는 접수는 확인을 요구한다', async t => {
  const dir = work(t);
  approve(dir, '영상', '40크레딧', '1-2');
  assert.match(claim(dir, '컷:1', 10), /접수/);
  assert.throws(() => claim(dir, '컷:1', 10), /작업 ID가 없습니다/);
  await run(dir, '작업', ['컷:1', 'job-1']);
  assert.throws(() => claim(dir, '컷:1', 10), /이미 접수 상태.*job-1/);
  writeFileSync(join(dir, 'a.mp4'), 'x');
  await complete(dir, '컷:1', join(dir, 'a.mp4'));
  assert.ok(existsSync(join(dir, 'clips/01.mp4')));
  assert.throws(() => claim(dir, '컷:1', 10), /이미 완료/);
});

test('승인 범위와 한도를 넘으면 접수하지 않는다', async t => {
  const dir = work(t);
  assert.throws(() => claim(dir, '컷:3', 5), /승인되지 않은 컷/);
  approve(dir, '영상', 15, '3');
  assert.throws(() => claim(dir, '컷:3', 20), /한도 15크레딧을 넘습니다/);
  claim(dir, '컷:3', 10);
  // 제출 전 실패는 크레딧을 세지 않고 다시 접수할 수 있다.
  await run(dir, '실패', ['컷:3', '요청 거부']);
  assert.equal(spent(loadReceipts(dir), '영상'), 0);
  claim(dir, '컷:3', 10);
  await run(dir, '작업', ['컷:3', 'job-3']);
  await run(dir, '실패', ['컷:3', 'nsfw']);
  assert.equal(spent(loadReceipts(dir), '영상'), 10);
  assert.throws(() => claim(dir, '컷:3', 10), /남은 영상 한도 5/);
  assert.match(usage(dir), /영상 10\/15/);
});

test('사진 접수도 같은 규칙을 쓴다', t => {
  const dir = work(t);
  assert.throws(() => claim(dir, '사진:한서아', 2), /한도 0/);
  approve(dir, '사진', 6);
  claim(dir, '사진:한서아', 2);
  assert.throws(() => claim(dir, '사진:한서아', 2), /작업 ID가 없습니다/);
});

test('재생성은 이전 영상을 보관하고 승인을 다시 받게 한다', async t => {
  const dir = work(t);
  approve(dir, '영상', 20, '전체');
  claim(dir, '컷:2', 5);
  await run(dir, '작업', ['컷:2', 'job-2']);
  writeFileSync(join(dir, 'b.mp4'), 'x');
  await complete(dir, '컷:2', join(dir, 'b.mp4'));
  regenerate(dir, 2, '얼굴 다름');
  assert.ok(!existsSync(join(dir, 'clips/02.mp4')));
  assert.ok(!loadProgress(dir).승인.영상.컷.includes(2));
  approve(dir, '영상', 5, '2');
  assert.match(claim(dir, '컷:2', 5), /접수/);
});

test('컷 범위와 미디어 기록', t => {
  const all = Array.from({ length: 15 }, (_, i) => i + 1);
  assert.deepEqual(parseRange('1', all), [1]);
  assert.deepEqual(parseRange('1-3,7', all), [1, 2, 3, 7]);
  assert.equal(parseRange('전체', all).length, 15);
  assert.throws(() => parseRange('20', all), /해당하는 컷이 없습니다/);
  const dir = work(t);
  writeFileSync(join(dir, 'p.png'), 'png');
  assert.match(media(dir, 'p.png'), /없음/);
  media(dir, 'p.png', 'media-1');
  assert.equal(media(dir, 'p.png'), 'media-1');
  assert.ok(readFileSync(join(dir, '접수.json'), 'utf8').includes('media-1'));
});
