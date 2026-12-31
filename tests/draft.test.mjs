import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { castOf, currentDraft, setVoices, stage, timeline } from '../scripts/draft.mjs';
import { writePage } from '../scripts/page.mjs';
import { cast, clean } from '../scripts/voice.mjs';
import { sampleWork } from './helpers.mjs';

const files = ['대본.md', '콘티.md', '컷입력.json'];
const board = dir => readFileSync(join(dir, '콘티.md'), 'utf8');

test('숏과 대사 시각이 콘티 순서대로 빈틈없이 이어진다', t => {
  const shots = timeline(board(sampleWork(t, files)));
  let at = 0;
  for (const s of shots) {
    assert.equal(s.시작, at);
    at += s.초;
    if (s.줄.length) { assert.equal(s.줄[0].시작, s.시작); assert.ok(Math.abs(s.줄.at(-1).끝 - at) < 1e-9); }
  }
  assert.ok(shots.length > 4);
});

test('콘티 글에서 화면에 설 사람과 좌우를 읽는다', () => {
  const names = ['유정', '만호', '혜란'], at = (구도, 동작, 화자 = []) => stage({ 구도, 동작, 줄: 화자.map(n => ({ 화자: n, 대사: '네' })) }, names, [{ 이름: '구두 상자' }]);
  const who = s => s.사람.map(p => p.이름);
  assert.deepEqual(who(at('미디엄', '오른쪽 만호가 손을 감춤, 왼쪽 혜란이 만호를 흘겨봄', ['혜란'])), ['혜란', '만호']);
  assert.deepEqual(who(at('미디엄', '혜란이 왼쪽 유정과 오른쪽 만호 사이로 들어옴', ['혜란'])), ['유정', '혜란', '만호']);
  assert.deepEqual(who(at('클로즈업', '유정이 혜란 쪽으로 고개를 돌림', ['유정'])), ['유정']);
  const over = at('오버숄더', '만호 어깨 너머로 혜란 얼굴이 보임', ['혜란']);
  assert.equal(over.앞, '만호');
  assert.deepEqual(who(over), ['혜란']);
  const thing = at('클로즈업', '만호의 손이 구두 상자를 연다');
  assert.equal(thing.종류, '물건');
  assert.equal(thing.소품[0].이름, '구두 상자');
});

test('인물마다 다른 목소리를 맡기고 사용자가 정한 목소리를 지킨다', t => {
  const people = [{ 이름: '가', 여: false, 나이: 66 }, { 이름: '나', 여: false, 나이: 64 }, { 이름: '다', 여: true, 나이: 25 }];
  const v = cast(people);
  assert.equal(new Set(Object.values(v)).size, 3);
  assert.deepEqual([v.가, v.나], ['M2', 'M3']);
  assert.equal(cast(people, { 나: 'M2' }).나, 'M2');
  const dir = sampleWork(t, files), name = Object.keys(castOf(dir, board(dir)))[0];
  setVoices(dir, [`${name}=F5`]);
  assert.equal(castOf(dir, board(dir))[name], 'F5');
  assert.throws(() => setVoices(dir, ['없는사람=F5']), /콘티에 없는/);
  assert.throws(() => setVoices(dir, [`${name}=Z9`]), /중에서/);
});

test('읽을 글에서 표시용 기호를 정리한다', () => {
  assert.equal(clean('“왜 말 안 했어요?”').normalize('NFC'), '<ko>"왜 말 안 했어요?"</ko>');
  assert.equal(clean('<x>네 ♥').normalize('NFC'), '<ko>x 네.</ko>');
});

test('검수 화면은 지금 콘티와 맞는 초안만 보여 준다', async t => {
  const dir = sampleWork(t, files), out = join(dir, '검수화면');
  assert.equal(currentDraft(dir, out), null);
  assert.doesNotMatch(readFileSync(writePage(dir).files[0], 'utf8'), /<video/);
  // 브라우저 없이 확인하려고 초안 결과만 흉내 낸다.
  const { signature } = await import('../scripts/draft.mjs');
  mkdirSync(out, { recursive: true });
  const 숏 = timeline(board(dir)).map((s, i) => ({ 컷: s.컷, 숏: s.숏, 시작: s.시작, 끝: s.시작 + s.초, 그림: `s${i + 1}.jpg` }));
  for (const f of ['draft.mp4', ...숏.map(s => s.그림)]) writeFileSync(join(out, f), 'x');
  writeFileSync(join(dir, '초안.json'), JSON.stringify({ 서명: signature(dir, board(dir), castOf(dir, board(dir))), 숏 }));
  const page = writePage(dir), html = readFileSync(page.files[0], 'utf8');
  assert.match(html, /<video id="draft"[^>]+src="draft.mp4"/);
  assert.equal(html.match(/class="shot"/g).length, 숏.length);
  assert.ok(page.files.every(existsSync) && page.files.some(f => f.endsWith('draft.mp4')));
  assert.match(readFileSync(writePage(dir, { inline: true }).files[0], 'utf8'), /src="data:video\/mp4;base64,/);
  writeFileSync(join(dir, '콘티.md'), board(dir).replace('사무실', '옥상'));
  assert.doesNotMatch(readFileSync(writePage(dir).files[0], 'utf8'), /<video/);
});
