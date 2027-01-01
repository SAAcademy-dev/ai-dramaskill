import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileHash } from '../scripts/lib.mjs';
import { finish, gains } from '../scripts/finish.mjs';
import { joinProject, probe } from '../scripts/join-clips.mjs';
import { decide } from '../scripts/next.mjs';
import { compare, findExtras, heardWords, review, segmentsOf, suspects, toWords, trimmedTime, trims, undo } from '../scripts/review.mjs';
import { alike, checkScript, parseScripts, pickGenre } from '../scripts/script-check.mjs';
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

test('한 편 안에서 헷갈리는 이름을 알린다', () => {
  assert.ok(alike('이미소', '이미애'));
  assert.ok(!alike('제갈봉숙', '남궁새벽') && !alike('점장', '원장') && !alike('봉숙', '제갈봉숙'));
  const [s] = parseScripts(script(Array.from({ length: 14 }, () => line('홍시험', 20))));
  assert.match(checkScript({ ...s, characters: ['이미소', '이미애'] }, { target: 90 }).errors.join(), /헷갈림: 이미소, 이미애/);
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

const word = (시작, 끝, 글, 문장) => ({ 시작, 끝, 글, ...(문장 !== undefined && { 문장 }) });

test('군말: 떨어져 있는 말만 자르고, 애매하면 이유와 함께 알리기만 한다', () => {
  const lines = ['몇 번인데요?', '제 생일이에요.'], first = word(1, 2, '몇 번인데요'), last = word(5, 6, '제 생일이에요');
  const spans = [[1, 2], [2.8, 4.2], [5, 6]];
  const find = (extra, s = spans, ends = [first, last]) => findExtras(lines, [ends[0], extra, ends[1]], s, 7);
  const [ok] = find(word(2.8, 4.2, '연선님의 있을 뻔한'));
  assert.ok(ok.자를곳[0] > 2 && ok.자를곳[0] < 2.8 && ok.자를곳[1] > 4.2 && ok.자를곳[1] < 5, JSON.stringify(ok));
  assert.deepEqual(find(word(2.8, 4.2, '하아… 흑흑')), []);
  const why = (...a) => { const [x] = find(...a); assert.equal(x.자를곳, undefined); return x.이유; };
  assert.match(why(word(2.8, 4.2, '시청해 주셔서 감사합니다')), /효과음/);
  assert.match(why(word(2.8, 4.2, '몇 번인데요')), /되풀이/);
  assert.match(why(word(2.8, 4.2, '연선님의 있을 뻔한'), [[1, 4.2], [5, 6]]), /이어져|찾지 못함/);
  assert.match(why(word(2.8, 4.2, '연선님의 있을 뻔한'), spans, [first, word(5, 6, '그래')]), /잘못 들린 대사/);
  assert.match(findExtras(lines, [word(1, 2, '몇 번인데요', 0), word(2.8, 4.2, '연선님의 있을 뻔한', 1), word(5, 6, '제 생일이에요', 1)], spans, 7)[0].이유, /정확하지/);
  assert.deepEqual(segmentsOf('{"start":0,"end":2770,"text":""근무"}\r\n{"start":2770,"end":3000,"text":" "}\n'), [{ start: 0, end: 2770, text: '"근무' }]);
  assert.deepEqual(toWords([{ start: 0, end: 2000, text: ' 가나 다라' }], false).map(w => [w.시작, w.끝, w.문장]), [[0, 1, 0], [1, 2, 0]]);
});

test('군말 자르기: 원본을 남기고 한 번만 자르며, 되돌리면 다시 자르지 않는다', { skip: !hasFfmpeg && 'ffmpeg 없음' }, t => {
  const dir = sampleWork(t, ['대본.md']), file = join(dir, 'clips/01.mp4');
  writeFileSync(join(dir, '진행.json'), JSON.stringify({ 설정: { 자막: false } }));
  writeFileSync(join(dir, '컷입력.json'), JSON.stringify({ 사진: [], 컷: [{ 번호: 1, 초: 7, 화자: '갑 / 을', 대사: '몇 번인데요? / 제 생일이에요.', 대사시각: [[0, 3], [4, 7]] }] }));
  mkdirSync(join(dir, 'clips'));
  const made = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=108x192:rate=24:duration=7', '-f', 'lavfi', '-i', 'anoisesrc=d=7:c=pink:a=0.003', '-f', 'lavfi', '-i', 'sine=f=600:d=7',
    '-filter_complex', "[2]volume='between(t,1,2)+between(t,2.8,4.2)+between(t,5,6)':eval=frame[s];[1][s]amix=inputs=2:normalize=0[a]", '-map', '0:v', '-map', '[a]', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', file], { windowsHide: true });
  assert.equal(made.status, 0, String(made.stderr));
  const before = fileHash(file);
  let heard = 0;
  const listen = () => { heard++; return { 글: '몇 번인데요 연선님의 있을 뻔한 제 생일이에요', 단어: [word(1, 2, '몇 번인데요'), word(2.8, 4.2, '연선님의 있을 뻔한'), word(5, 6, '제 생일이에요')] }; };
  const [row] = review(dir, { listen });
  const cut = probe(file), [[a, b]] = row.자름.구간;
  assert.equal(row.판정, '통과');
  assert.ok(Math.abs(cut.duration - (7 - (b - a))) < 0.06 && b - a > 1.4 && b - a < 1.8, String(cut.duration));
  assert.equal(cut.video.r_frame_rate, '24/1');
  assert.ok(Math.abs(Number(cut.video.duration) - Number(cut.audio.duration)) < 0.06);
  assert.equal(fileHash(join(dir, 'clips/원본/01.mp4')), before);
  assert.ok(Math.abs(trimmedTime(dir, 1, cut.duration, 7)(5) - (5 - (b - a))) < 0.02); // 콘티 시각도 잘린 만큼 당긴다.
  assert.ok(Math.abs(heardWords(dir, 1).at(-1).시작 - (5 - (b - a))) < 0.02);
  const hash = fileHash(file);
  review(dir, { listen });
  assert.deepEqual([fileHash(file), heard, trims(dir).length], [hash, 1, 1]);
  assert.match(joinProject(dir), /모두 실제 말소리 기준/);
  const old = new Date(Date.now() - 60000);
  utimesSync(file, old, old);
  undo(dir, 1);
  assert.equal(fileHash(file), before);
  assert.ok(statSync(file).mtimeMs > old.getTime() + 30000);
  const [again] = review(dir, { listen });
  assert.equal(fileHash(file), before);
  assert.match(again.군말[0].이유, /자르지 않기로/);
  assert.deepEqual(suspects(dir), [1]);
  review(dir, { listen, okay: [1] });
  assert.deepEqual(suspects(dir), []);
  assert.throws(() => undo(dir, 1), /자른 컷이 아닙니다/);
});
