import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { solidPng } from '../scripts/png.mjs';
import test from 'node:test';
import { init } from '../scripts/next.mjs';
import { approve, claim, complete, loadProgress, loadReceipts, media, regenerate, run, spent, usage } from '../scripts/record.mjs';
import { sampleWork } from './helpers.mjs';

function work(t) {
  const dir = sampleWork(t, ['컷입력.json']);
  init(dir);
  return dir;
}

test('같은 키는 한 번만 접수되고 작업 ID 없는 접수는 확인을 요구한다', async t => {
  const dir = work(t);
  approve(dir, '40크레딧');
  assert.match(claim(dir, '컷:1', 10), /접수/);
  assert.throws(() => claim(dir, '컷:1', 10), /작업 ID가 없습니다/);
  await run(dir, '작업', ['컷:1', 'job-1']);
  assert.throws(() => claim(dir, '컷:1', 10), /이미 제출 상태.*job-1/);
  writeFileSync(join(dir, 'a.mp4'), 'x');
  await complete(dir, '컷:1', join(dir, 'a.mp4'));
  assert.ok(existsSync(join(dir, 'clips/01.mp4')));
  assert.throws(() => claim(dir, '컷:1', 10), /이미 완료/);
});

test('한 번에 승인하면 사진과 영상이 한도 하나를 함께 쓰고, 넘으면 하나도 접수하지 않는다', async t => {
  const dir = work(t);
  assert.throws(() => claim(dir, '사진:한서아', 2), /한도 0/);
  approve(dir, 15);
  claim(dir, [['사진:한서아', 2], ['사진:사무실', 3]]);
  await run(dir, '작업', ['사진:한서아=img-1', '사진:사무실=img-2']);
  assert.throws(() => claim(dir, [['컷:2', 5], ['컷:3', 6]]), /합계 11크레딧이 남은 생성 한도 10/);
  assert.equal(loadReceipts(dir).기록.length, 2);
  await run(dir, '접수', ['컷:3=10']);
  // 제출 전 실패는 크레딧을 세지 않고 다시 접수할 수 있다.
  await run(dir, '실패', ['컷:3', '요청 거부']);
  assert.equal(spent(loadReceipts(dir)), 5);
  claim(dir, '컷:3', 10);
  await run(dir, '작업', ['컷:3=job-3']);
  await run(dir, '실패', ['컷:3', 'nsfw']);
  assert.equal(spent(loadReceipts(dir)), 15);
  assert.throws(() => claim(dir, '컷:3', 1), /남은 생성 한도 0/);
  assert.match(usage(dir), /사용 15\/15크레딧\(사진 5, 영상 10\)/);
});

test('예전 진행.json의 사진·영상 한도는 합쳐 읽는다', t => {
  const dir = work(t);
  const p = loadProgress(dir);
  writeFileSync(join(dir, '진행.json'), JSON.stringify({ ...p, 생성한도: { 사진: 5, 영상: 20 } }));
  assert.equal(loadProgress(dir).생성한도, 25);
});

test('재생성은 이전 영상을 보관하고 같은 한도에서 다시 접수한다', async t => {
  const dir = work(t);
  approve(dir, 20);
  claim(dir, '컷:2', 5);
  await run(dir, '작업', ['컷:2', 'job-2']);
  writeFileSync(join(dir, 'b.mp4'), 'x');
  await complete(dir, '컷:2', join(dir, 'b.mp4'));
  regenerate(dir, 2, '얼굴 다름');
  assert.ok(!existsSync(join(dir, 'clips/02.mp4')));
  assert.match(claim(dir, '컷:2', 5), /남은 생성 한도 10/);
});

test('미디어 기록', t => {
  const dir = work(t);
  writeFileSync(join(dir, 'p.png'), 'png');
  assert.match(media(dir, 'p.png'), /없음/);
  media(dir, 'p.png', 'media-1');
  assert.equal(media(dir, 'p.png'), 'media-1');
  assert.ok(readFileSync(join(dir, '접수.json'), 'utf8').includes('media-1'));
});

test('사진은 다시 만들 수 있고, 이전 사진은 보관한다', async t => {
  const dir = work(t);
  approve(dir, '사진', 5);
  claim(dir, '사진:한서아', 2);
  await run(dir, '작업', ['사진:한서아=img-1']);
  writeFileSync(join(dir, 'a.png'), solidPng(90, 160, [120, 100, 90]));
  await complete(dir, '사진:한서아', join(dir, 'a.png'));
  assert.throws(() => claim(dir, '사진:한서아', 2), /이미 완료/);
  await run(dir, '재생성', ['사진:한서아', '머리를', '짧게']);
  assert.ok(!existsSync(join(dir, 'images/기준/한서아.png')));
  claim(dir, '사진:한서아', 2);
  await assert.rejects(run(dir, '재생성', ['사진:../../x']), /사진 이름/);
});
