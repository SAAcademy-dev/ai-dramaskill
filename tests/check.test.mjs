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
  assert.equal(board.cuts.length, 15);
  const r = checkCutInput(base(), board.cuts);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.fixes, []);
});

test('대본·콘티 형식 오류를 알려 준다', () => {
  assert.equal(checkScript('본문만 있음').errors.length, 2);
  const bad = checkBoard('## 인물\n## 장소\n## 컷\n| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|\n| 2 | 1 | 30 | 와이드 |  | - | 안녕 | 아니오 |');
  assert.ok(bad.errors.some(e => /컷 번호/.test(e)));
  assert.ok(bad.errors.some(e => /3~20/.test(e)));
  assert.ok(bad.errors.some(e => /화자/.test(e)));
});

test('기계적으로 고칠 수 있는 것은 고친다: 콘티 값, 대사 줄, 고정 문구, 순서, 첫 컷 이어받기', () => {
  const data = base();
  data.컷.reverse();
  const c4 = data.컷.find(c => c.번호 === 4);
  c4.초 = 9; c4.프롬프트 = '오버숄더. 팀장이 묻는다.'; delete c4.대사;
  data.컷.find(c => c.번호 === 1).이어받기 = true;
  data.컷.find(c => c.번호 === 2).참조 = [' 한서아', '한서아', '사무실'];
  const r = checkCutInput(data, board.cuts);
  assert.deepEqual(r.errors, []);
  assert.equal(r.data.컷[0].번호, 1);
  assert.equal(r.data.컷[0].이어받기, false);
  assert.deepEqual(r.data.컷[1].참조, ['한서아', '사무실']);
  const fixed = r.data.컷[3];
  assert.equal(fixed.초, 5);
  assert.ok(fixed.프롬프트.includes('박팀장: “서아 씨, 또 연휴에 붙여서 연차네요. 혹시 이유가 있어요?”'));
  assert.ok(fixed.프롬프트.endsWith(NO_INSERT));
});

test('프롬프트 길이는 대사·고정 문구를 빼고 400자까지', () => {
  const data = base();
  const c = data.컷[10];
  const long = '서아가 천천히 팀장 책상으로 걸어와 기댄다. '.repeat(20);
  c.프롬프트 = long + `\n${c.화자}: “${c.대사}”\n${NO_INSERT}`;
  const r = checkCutInput(data, board.cuts);
  assert.match(r.errors[0], /컷 11: 프롬프트 본문이 \d+자/);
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
  assert.ok(checkCutInput(data, board.cuts).errors.some(e => /콘티는 15컷/.test(e)));
});

test('사진 프롬프트의 외형 과장도 막는다', () => {
  const data = base();
  data.사진[0].프롬프트 = '20대 여성 정면 상반신, 왼쪽 뺨에 큰 점 하나가 눈에 띄게, 글자 없음';
  assert.ok(checkCutInput(data, board.cuts).errors.some(e => /사진.*크기·강조/.test(e)));
});

test('총 길이가 목표의 1.5배를 넘으면 줄이라고 한다', () => {
  const text = readFileSync(join(fixture, '콘티.md'), 'utf8');
  assert.equal(checkBoard(text, 0, 60).errors.length, 0);
  assert.ok(checkBoard(text, 0, 30).errors.some(e => /목표 30초/.test(e)));
});

test('요약은 장면별 컷 범위·배역·사진 예시를 보여 준다', async () => {
  const { summarize } = await import('../scripts/check.mjs');
  const out = summarize(fixture);
  assert.match(out, /컷 15개 · 총 61초 · 기준 사진 6장/);
  assert.match(out, /\| 1–2 \| 8 \|/);
  assert.match(out, /배역: 한서아, 박팀장/);
  assert.match(out, /사진 프롬프트 예시\(한서아\)/);
  assert.ok(out.length < 1500);
});
