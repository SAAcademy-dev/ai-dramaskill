import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkBoard, checkCutInput, checkScript, exaggerated, NO_INSERT, PROMPT_LIMIT, promptBody } from '../scripts/check.mjs';
import { fixture } from './helpers.mjs';

const board = checkBoard(readFileSync(join(fixture, '콘티.md'), 'utf8'));
const base = () => JSON.parse(readFileSync(join(fixture, '컷입력.json'), 'utf8'));

test('샘플 대본·콘티·컷입력은 통과한다', () => {
  assert.deepEqual(checkScript(readFileSync(join(fixture, '대본.md'), 'utf8')).errors, []);
  assert.deepEqual(board.errors, []);
  assert.equal(board.cuts.length, 9);
  const r = checkCutInput(base(), board.cuts);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.fixes, []);
});

test('대본·콘티 형식 오류를 알려 준다', () => {
  assert.equal(checkScript('본문만 있음').errors.length, 2);
  const bad = checkBoard('## 인물\n## 장소\n## 컷\n| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|\n| 2 | 1 | 30 | 와이드 |  | - | 안녕 | 아니오 |');
  assert.ok(bad.errors.some(e => /컷 번호/.test(e)));
  assert.ok(checkBoard('## 인물\n## 장소\n## 컷\n| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|\n| 1 | 1 | 0 | 와이드 | 걷는다 | - | - | 아니오 |').errors.some(e => /4~30/.test(e)));
  assert.ok(bad.errors.some(e => /화자/.test(e)));
});

test('기계적으로 고칠 수 있는 것은 고친다: 콘티 값, 대사 줄, 고정 문구, 순서, 첫 컷 이어받기', () => {
  const data = base();
  data.컷.reverse();
  const c4 = data.컷.find(c => c.번호 === 4);
  c4.초 = 9; c4.프롬프트 = '미디엄. 서아가 돌아선다.'; delete c4.대사;
  data.컷.find(c => c.번호 === 1).이어받기 = true;
  data.컷.find(c => c.번호 === 2).참조 = [' 한서아', '한서아', '사무실'];
  const r = checkCutInput(data, board.cuts);
  assert.deepEqual(r.errors, []);
  assert.equal(r.data.컷[0].번호, 1);
  assert.equal(r.data.컷[0].이어받기, false);
  assert.deepEqual(r.data.컷[1].참조, ['한서아', '사무실']);
  const fixed = r.data.컷[3];
  assert.equal(fixed.초, 5);
  assert.ok(fixed.프롬프트.includes('한서아: “퇴근은 제 권리예요.”'));
  assert.ok(r.data.컷[1].프롬프트.includes('박팀장: “서아 씨, 또 연휴에 붙여서 연차네요. 혹시 이유가 있어요?”\n한서아: “이유가 어딨어요? 당연한 권리죠.”'));
  assert.ok(fixed.프롬프트.endsWith(NO_INSERT));
});

test('컷 길이는 영상 모델 범위 4~30초로 맞춘다', () => {
  const cuts = board.cuts.map(c => ({ ...c }));
  cuts[0].초 = 3; cuts[1].초 = 40;
  const r = checkCutInput(base(), cuts);
  assert.equal(r.data.컷[0].초, 4);
  assert.equal(r.data.컷[1].초, 30);
  assert.ok(r.fixes.some(f => /3초를 4초로/.test(f)));
});

test('프롬프트 길이는 대사·고정 문구를 빼고 400자까지', () => {
  const data = base();
  const c = data.컷[5];
  const long = '서아가 천천히 팀장 책상으로 걸어와 기댄다. '.repeat(20);
  c.프롬프트 = long + `\n${c.화자}: “${c.대사}”\n${NO_INSERT}`;
  const r = checkCutInput(data, board.cuts);
  assert.match(r.errors[0], /컷 6: 프롬프트 본문이 \d+자/);
  assert.ok([...promptBody(c.프롬프트, c.대사)].length > PROMPT_LIMIT);
  // 기본 샘플 컷은 모두 상한 안이다(경고가 기본으로 뜨지 않는다).
  for (const cut of base().컷) assert.ok([...promptBody(cut.프롬프트, cut.대사)].length <= PROMPT_LIMIT);
});

test('외형 특징 과장과 잘못된 참조를 막는다', () => {
  assert.match(exaggerated('서아의 왼쪽 볼에 있는 점이 크게 보이도록 강조한다.'), /점이 크게/);
  assert.ok(exaggerated('A large mole is clearly visible on her cheek.'));
  assert.equal(exaggerated('점점 큰 소리로 외친다. 짙은 안개 속 지점에 선다.'), null);
  const data = base();
  data.컷[0].프롬프트 = '와이드. 얼굴의 점이 눈에 띄게 선명한 여직원이 가방을 닦는다.\n' + NO_INSERT;
  data.컷[1].참조 = ['없는사진'];
  data.사진.push({ id: '한서아', 종류: '인물', 프롬프트: '중복' });
  const r = checkCutInput(data, board.cuts);
  assert.ok(r.errors.some(e => /컷 1: 외형 특징/.test(e)));
  assert.ok(r.errors.some(e => /없는사진/.test(e)));
  assert.ok(r.errors.some(e => /id가 겹칩니다/.test(e)));
});

test('콘티와 컷 수가 다르면 오류', () => {
  const data = base();
  data.컷.pop();
  assert.ok(checkCutInput(data, board.cuts).errors.some(e => /콘티는 9컷/.test(e)));
});

test('사진 프롬프트의 외형 과장도 막는다', () => {
  const data = base();
  data.사진[0].프롬프트 = '20대 여성 정면 상반신, 왼쪽 뺨에 큰 점 하나가 눈에 띄게, 글자 없음';
  assert.ok(checkCutInput(data, board.cuts).errors.some(e => /사진 한서아: 외형 특징은 원문 크기/.test(e)));
  data.사진[0].프롬프트 = '20대 여성 정면 상반신, 왼쪽 뺨에 큰 점 하나, 글자 없음';
  assert.deepEqual(checkCutInput(data, board.cuts).errors, []);
  data.컷[0].프롬프트 = '와이드. 뺨에 큰 점이 있는 여직원이 가방을 닦는다.';
  assert.ok(checkCutInput(data, board.cuts).errors.some(e => /컷 1: 외형 특징/.test(e)));
});

test('총 길이가 목표의 1.5배를 넘으면 줄이라고 한다', () => {
  const text = readFileSync(join(fixture, '콘티.md'), 'utf8');
  assert.equal(checkBoard(text, 0, 60).errors.length, 0);
  assert.ok(checkBoard(text, 0, 30).errors.some(e => /목표 30초/.test(e)));
});

test('요약은 장면별 컷 범위·배역·사진 예시를 보여 준다', async () => {
  const { summarize } = await import('../scripts/check.mjs');
  const out = summarize(fixture);
  assert.match(out, /컷 9개 · 총 64초 · 기준 사진 6장/);
  assert.match(out, /\| 3–4 \| 13 \| 3 \|/);
  assert.match(out, /배역: 한서아, 박팀장, 사장/);
  assert.match(out, /사진 프롬프트 예시\(한서아\)/);
  assert.ok(out.length < 1500);
});

test('대사 묶음 컷: 화자 수·줄 수·길이와 컷 수 상한', () => {
  const row = (n, 초, 화자, 대사) => `| ${n} | 1 | ${초} | 투샷 | 말한다 | ${화자} | ${대사} | 아니오 |`;
  const doc = rows => '## 인물\n## 장소\n## 컷\n| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|\n' + rows.join('\n');
  assert.deepEqual(checkBoard(doc([row(1, 8, '팀장 / 서아', '오늘 남아요. / 싫어요, 갈게요.')]), 0, 60).errors, []);
  const e = checkBoard(doc([row(1, 3, '팀장 / 서아 / 사장', '가 / 나'), row(2, 4, '팀장', '가 / 나 / 다 / 라'), row(3, 3, '서아', '아주 긴 대사를 짧은 컷에 다 넣으려고 합니다')]), 0, 60).errors.join('\n');
  assert.match(e, /컷 1: 대사 2줄에 화자 3명/);
  assert.match(e, /컷 2: 한 컷 대사는 3줄까지/);
  assert.match(e, /컷 3: 대사 18자에 3초는 짧습니다/);
  const many = Array.from({ length: 11 }, (_, i) => row(i + 1, 4, '-', '-'));
  assert.match(checkBoard(doc(many), 0, 60).errors.join('\n'), /컷이 11개입니다. 60초면 10개 이하/);
  assert.equal(checkBoard(doc(many), 11, 60).errors.filter(x => /컷이 11개/.test(x)).length, 0);
});

test('대사 묶음 컷의 자막은 줄마다 나뉜다', async () => {
  const { subtitles } = await import('../scripts/join-clips.mjs');
  const srt = subtitles([{ 화자: '팀장 / 서아', 대사: '오늘 남아요. / 싫어요.' }], [6]);
  assert.match(srt, /^1\n[\d:,]+ --> [\d:,]+\n오늘 남아요\.\n\n2\n[\d:,]+ --> 00:00:05,750\n싫어요\.\n$/);
});

test('동작이 많은 컷과 목표보다 1.25배 긴 콘티는 되돌린다', () => {
  const doc = (초, 동작) => `## 인물\n## 장소\n## 컷\n| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|\n| 1 | 1 | ${초} | 와이드 | ${동작} | - | - | 아니오 |`;
  assert.deepEqual(checkBoard(doc(5, '밤 사무실, 서아가 일어서고, 팀장이 다가선다'), 0, 60).errors, []);
  assert.match(checkBoard(doc(5, '밤 사무실, 팀원들이 정리하고, 서아가 일어서고, 팀장이 다가서고, 서아가 나간다'), 0, 60).errors.join(), /동작이 5가지/);
  assert.match(checkBoard(doc(20, '걷는다'), 0, 15).errors.join(), /목표 15초보다 깁니다\(18초까지\)/);
});
