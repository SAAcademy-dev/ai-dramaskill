import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { finish, gains } from '../scripts/finish.mjs';
import { joinProject, probe } from '../scripts/join-clips.mjs';
import { decide } from '../scripts/next.mjs';
import { compare, review, suspects } from '../scripts/review.mjs';
import { checkScript, parseScripts, pickGenre } from '../scripts/script-check.mjs';
import { startScript } from '../scripts/script-start.mjs';
import { hasFfmpeg, makeClip, sampleWork, tempDir } from './helpers.mjs';

const line = (who, n) => `${who}: ${'가나다라마바사아자차카타파하거너더러머버'.slice(0, n)}`;
const script = lines => `## Z-01 시험 대본

| 항목 | 내용 |
|---|---|
| 유튜브 제목 | 시험용 제목입니다 |
| 반전 장치 | 시험 장치 |

**등장인물**
- 홍시험 (30대): 회색 셔츠

**대본**

[S#1. 사무실 · 낮]

(화면: 문이 열린다)

${lines.join('\n\n')}

[엔딩 자막] 끝난 뒤의 한 줄

**정책 체크**
- 없음
`;

test('쇼츠 대본: 형식을 읽고 분량·정책 단어·이름 중복을 알린다', () => {
  const [s] = parseScripts(script(Array.from({ length: 14 }, () => line('홍시험', 20))));
  assert.deepEqual([s.id, s.lines.length, s.characters], ['Z-01', 14, ['홍시험']]);
  assert.deepEqual(checkScript(s, { target: 90 }).errors, []);
  assert.match(checkScript(s, { target: 200 }).errors.join(), /대사 분량/);
  assert.match(checkScript(s, { target: 90, registry: [{ id: 'A-01', name: '다른 글', title: '다름', characters: ['홍시험'] }] }).errors.join(), /이미 쓴 인물 이름: 홍시험/);
  assert.match(checkScript({ ...s, full: s.full + '멱살' }, { target: 90 }).errors.join(), /폭력:멱살/);
});

test('장르는 직전 장르만 빼고 뽑는다', () => {
  for (let i = 0; i < 200; i++) assert.notEqual(pickGenre({ 장르: ['A', 'B', 'C'], 마지막: 'B' }), 'B');
});

test('쇼츠 대본으로 시작하면 작가 단계를 건너뛰고 엔딩 자막을 따로 둔다', t => {
  const root = tempDir(t), file = join(root, '대본.md');
  writeFileSync(file, script(Array.from({ length: 14 }, () => line('홍시험', 20))));
  assert.throws(() => startScript(file, root, { target: 30 }), /들어가지 않습니다/);
  const { dir } = startScript(file, root, { target: 90 });
  assert.equal(decide(dir).단계, '콘티 작성');
  assert.doesNotMatch(readFileSync(join(dir, '대본.md'), 'utf8'), /엔딩|정책|제목입니다/);
  assert.equal(readFileSync(join(dir, '엔딩자막.txt'), 'utf8'), '끝난 뒤의 한 줄\n');
});

test('대사 비교: 받아쓰기 차이는 넘기고 빠지거나 바뀐 대사를 잡는다', () => {
  const lines = ['연차는 제 권리거든요', '내일부터 나오지 마세요'];
  assert.ok(compare(lines, '연차는 제 권리거든요. 내일부터 나오지 마세요.').ok);
  assert.ok(compare(lines, '연차는 제 권리거든여 내일부터 나오지 마새요').ok);
  assert.deepEqual(compare(lines, '연차는 제 권리거든요').weak, [lines[1]]);
  assert.ok(!compare(lines, '').ok);
});

test('검수: 같은 컷은 다시 듣지 않고, 바뀐 컷은 사용자 확인을 지운다', t => {
  const dir = sampleWork(t, ['컷입력.json']);
  mkdirSync(join(dir, 'clips'));
  const cuts = JSON.parse(readFileSync(join(dir, '컷입력.json'), 'utf8')).컷;
  for (const c of cuts) writeFileSync(join(dir, `clips/${String(c.번호).padStart(2, '0')}.mp4`), 'a' + c.번호);
  let heard = 0;
  const listen = () => { heard++; return ''; };
  const rows = review(dir, { listen }), n = rows[0].컷;
  assert.equal(heard, rows.length);
  assert.ok(suspects(dir).includes(n));
  review(dir, { listen, okay: [n] });
  assert.equal(heard, rows.length);
  assert.ok(!suspects(dir).includes(n));
  writeFileSync(join(dir, `clips/${String(n).padStart(2, '0')}.mp4`), 'new');
  assert.ok(!suspects(dir).includes(n));
  assert.equal(review(dir, { listen })[0].판정, '확인 필요');
});

test('컷별 음량 보정은 중앙값 쪽으로 6dB까지만', () => {
  assert.deepEqual(gains([-20, -20, -40, -Infinity]).map(g => Math.round(g) + 0), [0, 0, 6, 0]);
});

test('마무리: -14 LUFS, 다시 실행해도 원본에서 만들고 카드·페이드를 넣는다', { skip: !hasFfmpeg && 'ffmpeg 없음' }, t => {
  const dir = sampleWork(t, ['컷입력.json', '대본.md']), file = join(dir, '컷입력.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.컷 = data.컷.slice(0, 2);
  writeFileSync(file, JSON.stringify(data));
  mkdirSync(join(dir, 'clips'));
  for (const n of [1, 2]) makeClip(join(dir, `clips/0${n}.mp4`), 3);
  const final = join(dir, joinProject(dir, { captions: false }).split(' 저장(')[0]);
  const read = () => JSON.parse(readFileSync(join(dir, '마무리.json'), 'utf8'));
  finish(dir);
  assert.ok(Math.abs(read().음량 + 14) < 0.7, String(read().음량));
  assert.ok(Math.abs(probe(final).duration - 6) < 0.3);
  const source = read().원본;
  finish(dir, { fades: [[1, 2]], card: '끝|두 번째 줄' });
  assert.equal(read().원본, source);
  assert.ok(existsSync(join(dir, '마무리전', source)));
  assert.ok(Math.abs(probe(final).duration - 8.2) < 0.4);
  finish(dir);
  assert.ok(Math.abs(probe(final).duration - 6) < 0.3);
  assert.throws(() => finish(dir, { fades: [[2, 1]] }), /이어지는 두 컷/);
});
