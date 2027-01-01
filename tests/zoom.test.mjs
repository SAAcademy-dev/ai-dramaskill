import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { joinProject, probe } from '../scripts/join-clips.mjs';
import { FPS, again, apply, keyframes, parseFaces, remove, segments, sheet, view, zoomFilter } from '../scripts/zoom.mjs';
import { findFont, FONT, srtToAss } from '../scripts/edit-final.mjs';
import { hasFfmpeg, makeClip, sampleWork } from './helpers.mjs';

const line = (화자, 시작, 끝) => ({ 화자, 대사: '대사', 시작, 끝 });

test('구간은 화면 전환을 넘지 않고, 8초를 넘지 않으며, 말하는 사람이 바뀌면 나뉜다', () => {
  const list = segments([10 * FPS], [line('가', 0, 3), line('나', 3.5, 6), line('가', 11, 19)], 20 * FPS);
  assert.equal(list[0].시작, 0);
  assert.equal(list.at(-1).끝, 20 * FPS);
  list.slice(1).forEach((s, i) => assert.equal(s.시작, list[i].끝));
  assert.ok(list.every(s => s.끝 - s.시작 <= 8 * FPS));
  assert.ok(list.some(s => s.시작 === 10 * FPS && s.새화면));
  assert.deepEqual(list.slice(0, 2).map(s => [s.화자, s.확대]), [['가', true], ['나', true]]);
  // 같은 화면에서 같은 사람이 이어 말하면 확대와 전체 화면을 번갈아 쓴다.
  assert.deepEqual(list.filter(s => s.시작 >= 10 * FPS).map(s => s.확대), [true, false]);
});

test('짧게 주고받는 대사에서는 화면을 옮기지 않고, 확대는 1.15배를 넘지 않는다', () => {
  const list = segments([], [line('가', 0, 1.2), line('나', 1.3, 2.4), line('가', 2.6, 3.8), line('나', 4, 6)], 7 * FPS).map(s => s.확대 ? { ...s, 얼굴: [0.3, 0.3] } : s);
  assert.ok(list.every(s => s.끝 - s.시작 >= 2.5 * FPS));
  assert.ok(keyframes(list).every(([, [l, , r]]) => r - l >= 1 / 1.15));
});

test('보일 영역은 화면을 벗어나지 않고 얼굴을 담는다', () => {
  for (const face of [[0, 0], [1, 1], [0.2, 0.3], [0.8, 0.35]]) {
    const [l, t, r, b] = view(1.25, face);
    assert.ok(l >= 0 && t >= 0 && r <= 1 + 1e-9 && b <= 1 + 1e-9);
    assert.ok(l <= face[0] && face[0] <= r + 1e-9 && t <= face[1] && face[1] <= b + 1e-9);
  }
});

test('화면이 바뀌면 첫 프레임부터 전체 화면이고, 확대식은 점 순서대로다', () => {
  const list = segments([4 * FPS], [line('가', 0, 3.5), line('나', 4.2, 8)], 8 * FPS).map(s => s.확대 ? { ...s, 얼굴: [0.2, 0.3] } : s);
  const keys = keyframes(list);
  keys.slice(1).forEach((k, i) => assert.ok(k[0] >= keys[i][0]));
  assert.deepEqual(keys.find(k => k[0] === 4 * FPS)[1], view(1));
  assert.match(zoomFilter(list), new RegExp(`gte\\(on,${4 * FPS + 1}\\)`));
});

test('얼굴 위치 입력을 검사한다', () => {
  assert.deepEqual(parseFaces(['1=0.35,0.3', '2=없음', '3=.5,0.4,약하게'], 3).get(3), { 얼굴: [0.5, 0.4], 약하게: true });
  assert.throws(() => parseFaces(['1=0.3,0.3'], 2), /빠진 칸: 2/);
  assert.throws(() => parseFaces(['1=1.3,0.3'], 1), /0~1/);
  assert.throws(() => parseFaces(['2=없음'], 1), /얼굴 위치/);
});

test('합본에 확대를 넣고 빼도 길이·크기·소리가 그대로다', { skip: !hasFfmpeg && 'ffmpeg 없음' }, t => {
  const dir = sampleWork(t, ['컷입력.json', '대본.md']);
  const data = JSON.parse(readFileSync(join(dir, '컷입력.json'), 'utf8'));
  data.컷 = data.컷.slice(0, 2);
  writeFileSync(join(dir, '컷입력.json'), JSON.stringify(data));
  mkdirSync(join(dir, 'clips'));
  makeClip(join(dir, 'clips/01.mp4'), 8);
  makeClip(join(dir, 'clips/02.mp4'), 7);
  const file = join(dir, joinProject(dir).split(' 저장(')[0]);
  const state = () => JSON.parse(readFileSync(join(dir, '확대.json'), 'utf8'));
  assert.equal(state().상태, '대기');
  assert.match(sheet(dir), /1\. 박팀장 “/);
  assert.ok(existsSync(join(dir, 'images/확대/모음-1.jpg')));
  const cells = state().구간.filter(s => s.칸).length, before = probe(file);
  assert.match(apply(dir, Array.from({ length: cells }, (_, i) => `${i + 1}=0.2,0.3`)), /화면 확대를 넣었습니다/);
  assert.equal(state().상태, '완료');
  const after = probe(file);
  assert.ok(after.audio && Math.abs(after.duration - before.duration) < 0.1);
  assert.deepEqual([after.video.width, after.video.height], [before.video.width, before.video.height]);
  // 자막 글자만 고친 뒤 다시 입혀도 확대는 그대로다.
  const zoomed = JSON.stringify(state());
  assert.match(again(dir), /자막을 다시 입혔습니다/);
  assert.equal(JSON.stringify(state()), zoomed);
  assert.ok(Math.abs(probe(file).duration - before.duration) < 0.1);
  remove(dir);
  assert.equal(state().상태, '건너뜀');
  assert.ok(!readdirSync(dir).some(f => f.startsWith('.zoom-')));
});

test('화면이 바뀌는 프레임에서 앞 구간의 확대가 남지 않는다', { skip: !hasFfmpeg && 'ffmpeg 없음' }, t => {
  const dir = sampleWork(t, []);
  makeClip(join(dir, 'a.mp4'), 4, '216x384');
  const list = [{ 시작: 0, 끝: 48, 새화면: true, 화자: '가', 확대: true, 얼굴: [0.1, 0.1] }, { 시작: 48, 끝: 96, 새화면: true, 화자: null, 확대: false }];
  const run = spawnSync('ffmpeg', ['-hide_banner', '-i', join(dir, 'a.mp4'), '-filter_complex', `[0:v]split[a][b];[b]${zoomFilter(list)}[c];[a][c]psnr=stats_file=-`, '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true });
  const psnr = [...run.stdout.matchAll(/psnr_avg:(\S+)/g)].map(m => m[1] === 'inf' ? 99 : Number(m[1]));
  assert.equal(psnr.length, 96, run.stderr);
  assert.ok(psnr[47] < 25, `확대된 마지막 프레임 ${psnr[47]}`);
  assert.ok(psnr[48] > 35, `새 화면 첫 프레임 ${psnr[48]}`);
});

test('자막 폰트는 고른 이름으로 들어가고, 없는 폰트는 알려 준다', { skip: !hasFfmpeg && 'ffmpeg 없음' }, () => {
  const srt = '1\n00:00:00,000 --> 00:00:01,000\n안녕\n';
  assert.ok(srtToAss(srt, 720, 1280).includes(`Style: Default,${FONT},`));
  assert.ok(srtToAss(srt, 720, 1280, 'G마켓 산스 Bold').includes('Style: Default,G마켓 산스 Bold,'));
  assert.throws(() => findFont('세상에 없는 폰트 1234'), /찾지 못했습니다/);
  assert.throws(() => findFont('이름,{틀림}'), /폰트 이름을 확인/);
});
