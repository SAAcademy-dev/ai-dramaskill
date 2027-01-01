import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkBoard, checkCutInput, checkFile, checkScript, cutLimit, exaggerated, FACE_EACH_OTHER, KEEP_LOOK, NO_INSERT, NO_SPEECH, ONLY_LINES, PROMPT_LIMIT, promptBody } from '../scripts/check.mjs';
import { fixture, tempDir } from './helpers.mjs';

const board = checkBoard(readFileSync(join(fixture, '콘티.md'), 'utf8'));
const base = () => JSON.parse(readFileSync(join(fixture, '컷입력.json'), 'utf8'));

test('샘플 대본·콘티·컷입력은 통과한다', () => {
  assert.deepEqual(checkScript(readFileSync(join(fixture, '대본.md'), 'utf8')).errors, []);
  assert.deepEqual(board.errors, []);
  assert.equal(board.cuts.length, 4);
  assert.deepEqual(board.cuts.map(c => c.숏.length), [3, 3, 2, 4]);
  assert.deepEqual(board.cuts.map(c => c.초), [14, 15, 12, 24]);
  const r = checkCutInput(base(), board.cuts);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.fixes, []);
});

test('대본 검사에서 대사와 지문을 별도 문단으로 저장한다', t => {
  const dir = tempDir(t);
  const file = join(dir, '대본.md');
  const original = join(dir, '원문.txt');
  const lines = ['# 식당', '## 장면 1 · 홀 · 점심', '지문: 직원이 고개를 든다.',
    '손님: 계산해 주세요.', '손님: 카드로 할게요.', '직원：네.', '지문: 직원이 카드를 받는다.'];
  const text = lines.join('\n') + '\n';
  writeFileSync(original, text);
  writeFileSync(file, text);

  const checked = checkFile(dir, '대본');
  assert.equal(checked.summary, '장면 1개, 대사 3줄');
  assert.deepEqual(checked.fixes, ['대사와 지문 사이에 빈 줄 추가']);
  assert.equal(readFileSync(file, 'utf8'), lines.slice(0, 2).join('\n') + '\n\n' + lines.slice(2).join('\n\n') + '\n');
  assert.equal(readFileSync(original, 'utf8'), text);
  assert.deepEqual(checkFile(dir, '대본').fixes, []);
});

test('대본·콘티 형식 오류를 알려 준다', () => {
  assert.equal(checkScript('본문만 있음').errors.length, 2);
  const bad = checkBoard('## 인물\n## 장소\n## 컷\n| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|\n| 2 | 1 | 30 | 와이드 |  | - | 안녕 | 아니오 |');
  assert.ok(bad.errors.some(e => /컷 번호/.test(e)));
  assert.ok(checkBoard('## 인물\n## 장소\n## 컷\n| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|\n| 1 | 1 | 0 | 와이드 | 걷는다 | - | - | 아니오 |').errors.some(e => /4~30/.test(e)));
  assert.ok(bad.errors.some(e => /화자/.test(e)));
});

test('기계적으로 고칠 수 있는 것은 고친다: 콘티 값, 대사 줄, 숏 시각, 고정 문구, 순서, 첫 컷 이어받기', () => {
  const data = base();
  data.컷.reverse();
  const c2 = data.컷.find(c => c.번호 === 2);
  c2.초 = 9; delete c2.대사; delete c2.대사시각;
  c2.프롬프트 = '미디엄 투샷.\n숏 1 (0~3초): 서아가 일어선다.\n숏 2 (3~6초): 팀장이 부탁한다.\n숏 3(6-9초): 서아가 나간다.';
  data.컷.find(c => c.번호 === 1).이어받기 = true;
  data.컷.find(c => c.번호 === 3).참조 = [' 사장', '사장', '회의실'];
  const r = checkCutInput(data, board.cuts);
  assert.deepEqual(r.errors, []);
  assert.equal(r.data.컷[0].번호, 1);
  assert.equal(r.data.컷[0].이어받기, false);
  assert.deepEqual(r.data.컷[2].참조, ['사장', '회의실']);
  const fixed = r.data.컷[1];
  assert.equal(fixed.초, 15);
  assert.match(fixed.프롬프트, /숏 1 \(0~5초\): 서아가 일어선다\.\n숏 2 \(5~10초\): 팀장이 부탁한다\.\n숏 3 \(10~15초\): 서아가 나간다/);
  assert.ok(fixed.프롬프트.includes('한서아: “퇴근은 제 권리예요.”'));
  assert.deepEqual(fixed.대사시각, [[0, 5], [5, 10], [10, 15]]);
  assert.ok(fixed.프롬프트.endsWith(NO_INSERT));
});

test('숏이 여럿인 컷은 숏마다 시간 구간 머리말이 있어야 한다', () => {
  const data = base();
  data.컷[3].프롬프트 = data.컷[3].프롬프트.replace(/숏 4 \(21~24초\):/, '마지막에');
  assert.match(checkCutInput(data, board.cuts).errors.join(), /컷 4: `숏 4 \(21~24초\):` 줄이 없습니다/);
});

test('컷 길이는 영상 모델 범위 4~30초로 맞춘다', () => {
  const cuts = board.cuts.map(c => ({ ...c }));
  cuts[0].초 = 3; cuts[1].초 = 40;
  const r = checkCutInput(base(), cuts);
  assert.equal(r.data.컷[0].초, 4);
  assert.equal(r.data.컷[1].초, 30);
  assert.ok(r.fixes.some(f => /3초를 4초로/.test(f)));
});

test('프롬프트 길이는 대사·고정 문구를 빼고 900자까지', () => {
  const data = base();
  const c = data.컷[2];
  const long = '숏 1 (0~3초): 사장이 천천히 회의실 앞으로 걸어와 선다. 숏 2 (3~12초): 사장이 발표한다. ' + '사장이 천천히 회의실 앞으로 걸어와 직원들을 둘러본다. '.repeat(30);
  c.프롬프트 = long + `\n${c.화자}: “${c.대사}”\n${NO_INSERT}`;
  const r = checkCutInput(data, board.cuts);
  assert.match(r.errors[0], /컷 3: 프롬프트 본문이 \d+자/);
  assert.ok([...promptBody(c.프롬프트, c.대사)].length > PROMPT_LIMIT);
  // 기본 샘플 컷은 모두 상한 안이다(경고가 기본으로 뜨지 않는다).
  for (const cut of base().컷) assert.ok([...promptBody(cut.프롬프트, cut.대사)].length <= PROMPT_LIMIT);
});

test('외형 특징 과장과 잘못된 참조를 막는다', () => {
  assert.match(exaggerated('서아의 왼쪽 볼에 있는 점이 크게 보이도록 강조한다.'), /점이 크게/);
  assert.ok(exaggerated('A large mole is clearly visible on her cheek.'));
  assert.equal(exaggerated('점점 큰 소리로 외친다. 짙은 안개 속 지점에 선다.'), null);
  const data = base();
  data.컷[0].프롬프트 = data.컷[0].프롬프트.replace('긴 생머리 여직원만', '얼굴의 점이 눈에 띄게 선명한 여직원만');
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
  assert.ok(checkCutInput(data, board.cuts).errors.some(e => /콘티는 4컷/.test(e)));
});

test('사진 프롬프트의 외형 과장도 막는다', () => {
  const data = base();
  data.사진[0].프롬프트 = '20대 여성 정면 상반신, 왼쪽 뺨에 큰 점 하나가 눈에 띄게, 글자 없음';
  assert.ok(checkCutInput(data, board.cuts).errors.some(e => /사진 한서아: 외형 특징은 원문 크기/.test(e)));
  data.사진[0].프롬프트 = '20대 여성 정면 상반신, 왼쪽 뺨에 큰 점 하나, 글자 없음';
  assert.deepEqual(checkCutInput(data, board.cuts).errors, []);
  data.컷[0].프롬프트 = data.컷[0].프롬프트.replace('긴 생머리 여직원만', '뺨에 큰 점이 있는 여직원만');
  assert.ok(checkCutInput(data, board.cuts).errors.some(e => /컷 1: 외형 특징/.test(e)));
});

test('총 길이가 목표의 1.5배를 넘으면 줄이라고 한다', () => {
  const text = readFileSync(join(fixture, '콘티.md'), 'utf8');
  assert.equal(checkBoard(text, 0, 60).errors.length, 0);
  assert.ok(checkBoard(text, 0, 30).errors.some(e => /목표 30초/.test(e)));
});

test('검사를 통과한 콘티는 컷과 숏으로 나누고 대사는 화자별 문단으로 보여 준다', t => {
  const dir = tempDir(t);
  const original = readFileSync(join(fixture, '콘티.md'), 'utf8');
  const file = join(dir, '콘티.md');
  const view = join(dir, '콘티-보기.md');
  writeFileSync(file, original);
  writeFileSync(join(dir, '대본.md'), readFileSync(join(fixture, '대본.md')));

  assert.deepEqual(checkFile(dir, '콘티').errors, []);
  const text = readFileSync(view, 'utf8');
  assert.match(text, /## 컷 4 · 장면 4 · 사무실 팀장 자리 · 낮 · 24초\n\n### 숏 1 · 0–8초/);
  assert.match(text, /### 숏 2 · 8–16초 · 오버숄더 투샷\n\n팀장이 서류를 보며[^\n]+\n\n\*\*박팀장\*\* · 서아 씨는 절대 안 될 거니까 신경 끄세요\.\n\n\*\*한서아\*\* · 도대체 왜 안 되는데요!/);
  assert.equal(readFileSync(file, 'utf8'), original);

  writeFileSync(file, original.replace('도대체 왜 안 되는데요!', '왜 안 돼요?'));
  assert.deepEqual(checkFile(dir, '콘티').errors, []);
  assert.match(readFileSync(view, 'utf8'), /\*\*한서아\*\* · 왜 안 돼요\?/);
});

test('요약은 장면별 컷 범위·배역·사진 예시를 보여 준다', async () => {
  const { summarize } = await import('../scripts/check.mjs');
  const out = summarize(fixture);
  assert.match(out, /컷 4개\(숏 12개\) · 총 65초 · 기준 사진 6장/);
  assert.match(out, /장면 2 · 사무실 · 밤 \| 2 \| 3 \| 15 \| 3 \|/);
  assert.match(out, /배역: 한서아, 박팀장, 사장/);
  assert.match(out, /사진 프롬프트 예시\(한서아\)/);
  assert.ok(out.length < 1500);
});

test('긴 클립: 숏 수·장면·길이·대사 속도와 컷 수 상한(15초에 하나 안팎)', () => {
  const head = '## 인물\n## 장소\n## 컷\n| 컷 | 숏 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|---|\n';
  const row = (c, n, 장면, 초, 화자 = '-', 대사 = '-') => `| ${c} | ${n} | ${장면} | ${초} | 투샷 | 말한다 | ${화자} | ${대사} | 아니오 |`;
  const doc = rows => head + rows.join('\n');
  assert.deepEqual(checkBoard(doc([row(1, 1, 1, 4), row(1, 2, 1, 8, '팀장 / 서아', '오늘 남아요. / 싫어요, 갈게요.')]), 0, 60).errors, []);
  const e = checkBoard(doc([row(1, 1, 1, 3, '팀장 / 서아 / 사장', '가 / 나'), row(1, 2, 1, 4, '팀장', '가 / 나 / 다 / 라'), row(1, 3, 1, 3, '서아', '아주 긴 대사를 짧은 숏에 다 넣으려고 합니다'),
    row(1, 4, 1, 4), row(1, 5, 1, 4), row(2, 1, 1, 20), row(2, 2, 2, 12)]), 0, 60).errors.join('\n');
  assert.match(e, /컷 1 숏 1: 대사 2줄에 화자 3명/);
  assert.match(e, /컷 1 숏 2: 한 숏 대사는 3줄까지/);
  assert.match(e, /컷 1 숏 3: 대사 18자에 3초는 짧습니다/);
  assert.match(e, /컷 1: 숏이 5개입니다/);
  assert.match(e, /컷 2: 장면 1·2이 섞였습니다/);
  assert.match(e, /컷 2: 숏 합계 32초가 30초를 넘습니다/);
  assert.equal(cutLimit(60), 6);
  const many = Array.from({ length: 7 }, (_, i) => row(i + 1, 1, i + 1, 8));
  assert.match(checkBoard(doc(many), 0, 60).errors.join('\n'), /컷이 7개입니다. 60초면 4개 안팎\(6개 이하\)/);
  assert.equal(checkBoard(doc(many), 7, 60).errors.filter(x => /컷이 7개/.test(x)).length, 0);
  // 숏 칸이 없는 표(얼굴만 교체)는 한 줄이 한 컷이다.
  const plain = '## 인물\n## 장소\n## 컷\n| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|\n| 1 | 1 | 5 | 와이드 | 걷는다 | - | - | 아니오 |\n| 2 | 1 | 5 | 미디엄 | 앉는다 | - | - | 아니오 |';
  assert.deepEqual(checkBoard(plain).cuts.map(c => c.숏.length), [1, 1]);
});

test('숏이 여럿인 컷의 자막은 숏 구간에 맞춰 나온다', async () => {
  const { subtitles } = await import('../scripts/join-clips.mjs');
  const srt = subtitles([{ 화자: '-', 대사: '' }, { 초: 10, 화자: '팀장 / 서아', 대사: '오늘 남아요. / 싫어요.', 대사시각: [[4, 7], [7, 10]] }], [2, 10]);
  assert.match(srt, /^1\n00:00:06,200 --> 00:00:08,950\n오늘 남아요\.\n\n2\n00:00:09,200 --> 00:00:11,950\n싫어요\.\n$/);
});

test('대사 묶음 컷의 자막은 줄마다 나뉜다', async () => {
  const { subtitles } = await import('../scripts/join-clips.mjs');
  const srt = subtitles([{ 화자: '팀장 / 서아', 대사: '오늘 남아요. / 싫어요.' }], [6]);
  assert.match(srt, /^1\n[\d:,]+ --> [\d:,]+\n오늘 남아요\.\n\n2\n[\d:,]+ --> 00:00:05,750\n싫어요\.\n$/);
});

test('동작이 많은 컷과 목표보다 1.25배 긴 콘티는 되돌린다', () => {
  const doc = (초, 동작) => `## 인물\n## 장소\n## 컷\n| 컷 | 숏 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 1 | 1 | ${초} | 와이드 | ${동작} | - | - | 아니오 |`;
  assert.deepEqual(checkBoard(doc(5, '밤 사무실, 서아가 일어서고, 팀장이 다가선다'), 0, 60).errors, []);
  assert.match(checkBoard(doc(5, '밤 사무실, 팀원들이 정리하고, 서아가 일어서고, 팀장이 다가서고, 서아가 나간다'), 0, 60).errors.join(), /동작이 5가지/);
  assert.match(checkBoard(doc(20, '걷는다'), 0, 15).errors.join(), /목표 15초보다 깁니다\(18초까지\)/);
});

test('컷마다 입·군말·시선·외형 고정 문구를 한 번만 채우고 글자 수에는 세지 않는다', () => {
  const data = base(), guards = [KEEP_LOOK, ONLY_LINES, NO_SPEECH, FACE_EACH_OTHER];
  for (const c of data.컷) for (const g of guards) c.프롬프트 = c.프롬프트.replace(g + '\n', '');
  const before = data.컷.map(c => c.프롬프트);
  const r = checkCutInput(data, board.cuts);
  assert.deepEqual(r.errors, []);
  r.data.컷.forEach((c, i) => {
    assert.ok(c.프롬프트.includes(KEEP_LOOK) && c.프롬프트.includes(ONLY_LINES) && !c.프롬프트.includes(NO_SPEECH));
    assert.ok(c.프롬프트.endsWith(NO_INSERT));
    assert.equal(guards.reduce((t, g) => t.replace(g + '\n', ''), c.프롬프트), before[i]); // 담당이 쓴 글은 그대로다.
    assert.equal(promptBody(c.프롬프트), promptBody(before[i]));
  });
  assert.deepEqual(checkCutInput(r.data, board.cuts).fixes, []);
});

test('시선 문구는 한 숏에서 둘이 주고받을 때만, 일부러 안 보는 연출이면 넣지 않는다', () => {
  const r = checkCutInput(base(), board.cuts);
  assert.ok(r.data.컷.every(c => !c.프롬프트.includes(FACE_EACH_OTHER))); // 컷 4의 둘은 “서류를 보며” 말한다.
  const data = base();
  data.컷[3].프롬프트 = data.컷[3].프롬프트.replace('서류를 보며 무심하게', '무심하게');
  assert.ok(checkCutInput(data, board.cuts).data.컷[3].프롬프트.includes(FACE_EACH_OTHER));
});

test('대사가 생기거나 없어지면 맞지 않는 고정 문구를 바꾸고, 얼굴만 교체에는 넣지 않는다', () => {
  const one = () => ({ 사진: [{ id: '방', 종류: '장소', 프롬프트: '방' }], 컷: [{ 번호: 1, 초: 5, 참조: ['방'], 프롬프트: '빈 방에 바람이 분다.', 화자: '', 대사: '' }] });
  const data = checkCutInput(one()).data, c = data.컷[0];
  assert.ok(c.프롬프트.includes(NO_SPEECH) && !c.프롬프트.includes(KEEP_LOOK)); // 인물 사진이 없는 컷
  Object.assign(c, { 화자: '서아', 대사: '누구세요?' });
  checkCutInput(data);
  assert.ok(c.프롬프트.includes(ONLY_LINES) && !c.프롬프트.includes(NO_SPEECH));
  const face = checkCutInput(one(), null, { 얼굴만: true }).data.컷[0].프롬프트;
  assert.ok([KEEP_LOOK, ONLY_LINES, NO_SPEECH, FACE_EACH_OTHER].every(g => !face.includes(g)));
});
