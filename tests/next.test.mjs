import assert from 'node:assert/strict';
import { cpSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { decide, format, init, LIMIT } from '../scripts/next.mjs';
import { approve, claim, complete, pass, run } from '../scripts/record.mjs';
import { fixture, tempDir } from './helpers.mjs';

const later = (file, seconds) => { const t = new Date(Date.now() + seconds * 1000); utimesSync(file, t, t); };

test('next.mjs는 단계마다 올바른 다음 행동 하나를 300자 이내로 낸다', async t => {
  const dir = join(tempDir(t), '제 권리거든요');
  const seen = [];
  const step = expect => {
    const s = decide(dir);
    const text = format(s);
    assert.ok([...text].length <= LIMIT, `${s.단계}: ${[...text].length}자`);
    seen.push(s.단계);
    assert.equal(s.단계, expect, text);
    return s;
  };
  step('원문 접수');
  mkdirSync(dir, { recursive: true });
  init(dir, join(fixture, '대본.md'));
  assert.match(step('대본 작성').할일, /drama-writer/);
  writeFileSync(join(dir, '대본.md'), '제목 없음');
  assert.match(step('대본 검사').할일, /검사결과\.txt/);
  cpSync(join(fixture, '대본.md'), join(dir, '대본.md'));
  assert.match(step('콘티 작성').할일, /drama-director/);
  cpSync(join(fixture, '콘티.md'), join(dir, '콘티.md'));
  assert.match(step('컷입력 작성').할일, /drama-builder/);
  cpSync(join(fixture, '컷입력.json'), join(dir, '컷입력.json'));
  assert.equal(step('사진 견적').사용자, '기준 사진 만들어 줘. 비용 견적 먼저 보여 줘');
  approve(dir, '사진', 10);
  assert.match(step('기준 사진').할일, /drama-image.*한서아,박팀장,사장,사무실,회의실,명품가방/);
  mkdirSync(join(dir, 'images/영상참조'), { recursive: true });
  for (const id of ['한서아', '박팀장', '사장', '사무실', '회의실']) writeFileSync(join(dir, `images/영상참조/${id}.png`), 'x');
  for (const id of ['한서아', '박팀장', '사장', '사무실', '회의실']) { claim(dir, `사진:${id}`, 2); await run(dir, '작업', [`사진:${id}`, 'img']); }
  assert.match(step('사진 추가 승인').할일, /명품가방/);
  writeFileSync(join(dir, 'images/영상참조/명품가방.png'), 'x');
  assert.equal(step('영상 견적').사용자, '콘티 만들고 영상 견적 보여 줘');

  // 1번 컷만 승인
  approve(dir, '영상', 10, '1');
  assert.match(step('컷 생성').할일, /컷 1 제출/);
  claim(dir, '컷:1', 6);
  assert.match(step('접수 확인').할일, /작업 ID가 없습니다/);
  await run(dir, '작업', ['컷:1', 'job-1']);
  assert.match(step('컷 수신').할일, /jobs_wait로 컷 1/);
  writeFileSync(join(dir, 'clip.mp4'), 'x');
  await complete(dir, '컷:1', join(dir, 'clip.mp4'));
  assert.match(step('컷 검수').할일, /drama-image.*컷 검수 1/);
  writeFileSync(join(dir, '검수.md'), '| 컷 | 판정 | 이유 |\n|---|---|---|\n| 1 | 재생성 필요 | 가방 색이 다름 |\n');
  later(join(dir, '검수.md'), 5);
  assert.match(step('재생성 결정').할일, /가방 색이 다름/);
  pass(dir, 1);
  later(join(dir, '검수.md'), 5);
  assert.match(step('영상 견적').할일, /완료 컷 1/);

  // 나머지 승인: 이어받기 컷(4, 9)은 앞 컷 결과를 기다린다.
  approve(dir, '영상', 60, '2-15');
  const s = step('컷 생성');
  assert.match(s.할일, /컷 2,3,5,6,7,8,10,11,12,13,14,15 제출/);
  for (const n of [2, 3, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15]) { claim(dir, `컷:${n}`, 4); await run(dir, '작업', [`컷:${n}`, `job-${n}`]); }
  assert.match(step('컷 수신').할일, /컷 2,3,5/);
  await complete(dir, '컷:3', join(dir, 'clip.mp4'));
  assert.match(step('이어받기 프레임').할일, /lastframe .* clips\/03\.mp4 04/);
  mkdirSync(join(dir, 'images/이어받기'), { recursive: true });
  writeFileSync(join(dir, 'images/이어받기/04.png'), 'x');
  assert.match(step('컷 생성').할일, /컷 4 제출/);
  claim(dir, '컷:4', 4); await run(dir, '작업', ['컷:4', 'job-4']);
  for (const n of [2, 4, 5, 6, 7, 8]) await complete(dir, `컷:${n}`, join(dir, 'clip.mp4'));
  writeFileSync(join(dir, 'images/이어받기/09.png'), 'x');
  claim(dir, '컷:9', 4); await run(dir, '작업', ['컷:9', 'job-9']);
  for (const n of [9, 10, 11, 12, 13, 14, 15]) await complete(dir, `컷:${n}`, join(dir, 'clip.mp4'));
  assert.match(step('컷 검수').할일, /컷 검수 2,3,4/);
  writeFileSync(join(dir, '검수.md'), '| 컷 | 판정 | 이유 |\n|---|---|---|\n' + Array.from({ length: 15 }, (_, i) => `| ${i + 1} | 통과 | - |`).join('\n'));
  later(join(dir, '검수.md'), 5);
  const join_ = step('합본');
  assert.equal(join_.사용자, '합본 만들어 줘');
  assert.doesNotMatch(join_.할일, /자막없음/);
  writeFileSync(join(dir, 'final.mp4'), 'x');
  later(join(dir, 'final.mp4'), 5);
  step('결과 확인');
  await run(dir, '확인', []);
  step('완료');
  assert.equal(new Set(seen).size, 18);
});
