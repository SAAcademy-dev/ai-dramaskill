import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { joinProject, probe, subtitles } from '../scripts/join-clips.mjs';
import { finalName } from '../scripts/lib.mjs';
import { hasFfmpeg, makeClip, sampleWork, tempDir } from './helpers.mjs';

test('자막 SRT는 실제 클립 길이로 대사 컷에만 만든다', () => {
  const srt = subtitles([{ 대사: '' }, { 대사: '안녕하세요' }], [2, 3]);
  assert.equal(srt, '1\n00:00:02,300 --> 00:00:04,850\n안녕하세요\n');
});

test('실제 말소리 시각이 있는 컷은 그 시각으로, 없는 컷은 추정 시각으로 자막을 만든다', () => {
  const srt = subtitles([{ 대사: '네' }, { 대사: '안녕하세요' }], [2, 3], [[[1.2, 1.8]], null]);
  assert.equal(srt, '1\n00:00:01,200 --> 00:00:01,800\n네\n\n2\n00:00:02,300 --> 00:00:04,850\n안녕하세요\n');
});

test('완성본 이름에는 한국 날짜와 대본 첫 제목을 쓴다', t => {
  const dir = tempDir(t);
  writeFileSync(join(dir, '대본.md'), '# 팀장: 이게 제 권리예요?\n\n## 장면 1\n');
  assert.equal(finalName(dir, new Date('2026-12-20T14:59:59Z')), '261220_팀장 이게 제 권리예요.mp4');
  assert.equal(finalName(dir, new Date('2026-12-20T15:00:00Z')), '261221_팀장 이게 제 권리예요.mp4');
});

test('작품 폴더 합본: 콘티 순서, 66% 높이 자막, 자막 전 합본 보관', { skip: !hasFfmpeg && 'ffmpeg 없음' }, t => {
  const dir = sampleWork(t, ['컷입력.json', '대본.md']);
  writeFileSync(join(dir, '대본.md'), '# 내일은 휴가입니다\n');
  const data = JSON.parse(readFileSync(join(dir, '컷입력.json'), 'utf8'));
  data.컷 = data.컷.slice(0, 3);
  data.컷[2].대사 = '테스트 대사';
  writeFileSync(join(dir, '컷입력.json'), JSON.stringify(data));
  mkdirSync(join(dir, 'clips'));
  makeClip(join(dir, 'clips/01.mp4'), 1);
  makeClip(join(dir, 'clips/02.mp4'), 2);
  makeClip(join(dir, 'clips/03.mp4'), 1, '216x384');
  const out = joinProject(dir);
  assert.match(out, /^\d{6}_내일은 휴가입니다\.mp4 저장\(3컷/);
  const file = out.split(' 저장(')[0];
  const final = probe(join(dir, file));
  assert.ok(Math.abs(final.duration - 4) < 0.2, String(final.duration));
  assert.deepEqual([final.video.width, final.video.height], [108, 192]);
  assert.ok(final.audio);
  assert.ok(existsSync(join(dir, '합본-자막전.mp4')));
  assert.match(readFileSync(join(dir, '자막.srt'), 'utf8'), /테스트 대사/);
  // 다시 합치면 이전 final은 보관한다.
  joinProject(dir, { captions: false });
  assert.ok(existsSync(join(dir, file)));
  assert.ok(readdirSync(dir).some(name => /^final-이전-.*\.mp4$/.test(name)));
});
