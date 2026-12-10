import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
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
    assert.ok([...text].length <= LIMIT && !text.includes('…'), `${s.단계}: ${[...text].length}자`);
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
  assert.match(step('사진 생성 한도 추가').할일, /명품가방/);
  writeFileSync(join(dir, 'images/영상참조/명품가방.png'), 'x');
  assert.equal(step('영상 견적').사용자, '영상 견적 보여 줘');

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
  approve(dir, '영상', 60, '2-9');
  const s = step('컷 생성');
  assert.match(s.할일, /컷 2,3,5,6,7,8 제출/);
  for (const n of [2, 3, 5, 6, 7, 8]) { claim(dir, `컷:${n}`, 4); await run(dir, '작업', [`컷:${n}`, `job-${n}`]); }
  assert.match(step('컷 수신').할일, /컷 2,3,5/);
  await complete(dir, '컷:3', join(dir, 'clip.mp4'));
  assert.match(step('이어받기 프레임').할일, /lastframe clips\/03\.mp4 04/);
  mkdirSync(join(dir, 'images/이어받기'), { recursive: true });
  writeFileSync(join(dir, 'images/이어받기/04.png'), 'x');
  assert.match(step('컷 생성').할일, /컷 4 제출/);
  claim(dir, '컷:4', 4); await run(dir, '작업', ['컷:4', 'job-4']);
  for (const n of [2, 4, 5, 6, 7, 8]) await complete(dir, `컷:${n}`, join(dir, 'clip.mp4'));
  writeFileSync(join(dir, 'images/이어받기/09.png'), 'x');
  claim(dir, '컷:9', 4); await run(dir, '작업', ['컷:9', 'job-9']);
  for (const n of [9]) await complete(dir, `컷:${n}`, join(dir, 'clip.mp4'));
  assert.match(step('컷 검수').할일, /컷 검수 2,3,4/);
  writeFileSync(join(dir, '검수.md'), '| 컷 | 판정 | 이유 |\n|---|---|---|\n' + Array.from({ length: 9 }, (_, i) => `| ${i + 1} | 통과 | - |`).join('\n'));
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

test('소재 입력은 기획안 선택 → 이야기판 승인 → 대본 순서로 간다', async t => {
  const dir = join(tempDir(t), '새 작품');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '원문.txt'), '회사에서 연차 쓰는 걸로 팀장과 신입이 부딪히는 이야기');
  const step = expect => { const s = decide(dir); assert.equal(s.단계, expect, format(s)); assert.ok([...format(s)].length <= LIMIT); return s; };
  assert.doesNotMatch(step('대본 작성').할일, /할 일/);
  const idea = n => ({ 번호: n, 인물: '팀장과 신입', 갈등: '연차 독점', 결말형: '참교육', 보여주기: '달력 클로즈업' });
  writeFileSync(join(dir, '기획.json'), JSON.stringify({ 원문종류: '소재', 기획안: [idea(1), idea(2)], 선택: null, 이야기판: null, 승인: false }));
  step('기획 검사');
  writeFileSync(join(dir, '기획.json'), JSON.stringify({ 원문종류: '소재', 기획안: [idea(1), idea(2), idea(3)], 선택: null, 이야기판: null, 승인: false }));
  assert.equal(step('기획안 선택').사용자, '2번 기획안으로 해 줘');
  await run(dir, '기획', ['선택', '2']);
  assert.match(step('이야기판 작성').할일, /할 일: 이야기판/);
  const saved = JSON.parse(readFileSync(join(dir, '기획.json'), 'utf8'));
  saved.이야기판 = { 기: '신입이 연휴마다 연차', 승: '팀장 부탁 거절', 전: '포상 규칙', 결: '팀장이 규칙 실행' };
  writeFileSync(join(dir, '기획.json'), JSON.stringify(saved));
  step('이야기판 승인');
  await run(dir, '기획', ['수정', '결말을', '더', '통쾌하게']);
  assert.match(step('이야기판 작성').할일, /이야기판/);
  saved.수정요청 = ''; writeFileSync(join(dir, '기획.json'), JSON.stringify(saved));
  await run(dir, '기획', ['승인']);
  assert.match(step('대본 작성').할일, /할 일: 대본/);
  cpSync(join(fixture, '대본.md'), join(dir, '대본.md'));
  step('콘티 작성');
});

test('확정 대본 흐름에는 기획 확인이 나타나지 않는다', t => {
  const dir = join(tempDir(t), '확정');
  init(dir, join(fixture, '대본.md'));
  writeFileSync(join(dir, '기획.json'), JSON.stringify({ 원문종류: '확정 대본' }));
  assert.equal(decide(dir).단계, '대본 작성');
});

test('새작품: 파일 이름 꼬리를 떼어 output/<제목> 폴더를 만들고 겹치면 번호를 붙인다', async () => {
  const { newWork, workTitle } = await import('../scripts/next.mjs');
  const { mkdtempSync, writeFileSync: write } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  assert.equal(workTitle('제 권리거든요_시연대본.txt'), '제 권리거든요');
  assert.equal(workTitle('x.txt', '# 연차 전쟁\n본문'), '연차 전쟁');
  const work = mkdtempSync(join(tmpdir(), 'lite-'));
  const src = join(work, '제 권리거든요_시연대본.txt');
  write(src, '팀장: 안녕\n');
  assert.equal(newWork(work, src), join(work, 'output', '제 권리거든요'));
  assert.equal(newWork(work, src), join(work, 'output', '제 권리거든요 2'));
});
