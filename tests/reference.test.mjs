import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkBoard, checkCutInput, KEEP_ORIGINAL, NO_INSERT } from '../scripts/check.mjs';
import { readJson, saveJson } from '../scripts/lib.mjs';
import { decide, format, init, LIMIT } from '../scripts/next.mjs';
import { pngInfo } from '../scripts/png.mjs';
import { run } from '../scripts/record.mjs';
import { analyze, cutsFromTimes } from '../scripts/reference.mjs';
import { fixture, hasFfmpeg, tempDir } from './helpers.mjs';

// 색이 바뀌는 3구간(빨강 2초·파랑 2초·초록 2초) + 소리
function colorVideo(file) {
  const src = c => ['-f', 'lavfi', '-i', `color=c=${c}:s=180x320:r=24:d=2`];
  const run = spawnSync('ffmpeg', ['-v', 'error', '-y', ...src('red'), ...src('blue'), ...src('green'), '-f', 'lavfi', '-i', 'sine=frequency=300:duration=6',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-map', '3:a', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', file], { windowsHide: true });
  if (run.status !== 0) throw new Error(String(run.stderr));
}

test('짧은 조각은 앞 컷에 붙인다', () => {
  assert.deepEqual(cutsFromTimes([0.3, 2, 2.2, 4], 6).map(c => [c.시작, c.끝]), [[0, 2.2], [2.2, 4], [4, 6]]);
});

test('참고 영상은 세 방식을 안내하고 선택에 필요한 자료만 요청한다', { skip: !hasFfmpeg && 'ffmpeg 없음' }, async t => {
  const work = tempDir(t);
  const video = join(work, '원본 영상.mp4');
  colorVideo(video);
  const dir = join(work, 'output', '참고작');
  const step = expect => { const s = decide(dir); const text = format(s); assert.equal(s.단계, expect, text); assert.ok([...text].length <= LIMIT && !text.includes('…'), text); return s; };

  init(dir, video);
  assert.ok(existsSync(join(dir, '원본 영상.mp4')));
  step('참고 영상 분석');
  const ref = analyze(dir, '원본 영상.mp4');
  assert.equal(ref.컷.length, 3);
  assert.ok(Math.abs(ref.길이 - 6) < 0.2);
  assert.deepEqual(ref.컷.map(c => Math.round(c.시작)), [0, 2, 4]);
  assert.ok(ref.컷.every(c => existsSync(join(dir, c.프레임))));
  const montage = pngInfo(readFileSync(join(dir, ref.모음)));
  assert.ok(Math.max(montage.width, montage.height) <= 768);
  assert.ok(existsSync(join(dir, ref.오디오)));
  assert.equal(ref.대사상태, '미확인');

  const selection = step('제작 방식 선택');
  assert.match(selection.할일, /실측 6초·컷 3개.*1\. 원본 유지.*2\. 최소 변경.*3\. 편집문법/);
  await run(dir, '변경', ['3', '공항에서 벌어지는 새 이야기']);
  assert.match(step('편집문법 분석').할일, /drama-director.*편집문법 분석/);
  assert.ok(!existsSync(join(dir, '대사.txt')));
  writeFileSync(join(dir, '편집문법.md'), '결정적인 대사 직후 상대의 반응으로 전환한다.\n');
  assert.match(step('참고 영상 대본 작성').할일, /drama-writer.*편집문법으로 새 이야기/);

  await run(dir, '변경', ['1', '이름을 민지로']);
  assert.match(step('참고 영상 컷 분석').할일, /drama-director.*참고 영상 분석/);
  const saved = readJson(join(dir, '레퍼런스.json'));
  saved.컷.forEach(c => Object.assign(c, { 행동: '인물이 걷는다', 카메라: '고정 미디엄', 인물배치: '가운데', 대사: '대사 미확인' }));
  saveJson(join(dir, '레퍼런스.json'), saved);
  step('대사 요청');
  writeFileSync(join(dir, '대사.txt'), '대사 없음\n');
  assert.match(step('참고 영상 대본 작성').할일, /drama-writer.*참고 영상 원본 유지 대본/);
  await run(dir, '변경', ['2', '장소를', '호텔', '레스토랑으로']);
  assert.equal(readJson(join(dir, '진행.json')).참고.변경, '장소를 호텔 레스토랑으로');
  assert.match(step('참고 영상 대본 작성').할일, /drama-writer.*참고 영상 최소 변경 대본/);
  await run(dir, '변경', ['각색', '장소 변경']);
  assert.match(step('참고 영상 대본 작성').할일, /drama-writer.*참고 영상 각색 대본/);
  cpSync(join(fixture, '대본.md'), join(dir, '대본.md'));
  step('대본 검수');
  await run(dir, '검수', ['대본']);
  step('콘티 작성');
  cpSync(join(fixture, '콘티.md'), join(dir, '콘티.md'));
  // 각색은 원본 컷 번호·컷 수에 묶이지 않는다.
  step('컷입력 작성');
  await run(dir, '변경', ['얼굴만', '서아']);
  step('콘티 검사');
  assert.match(readFileSync(join(dir, '검사결과.txt'), 'utf8'), /원본컷 칸에 참고 영상 컷 번호\(1~3\)/);
});

test('링크는 직접 영상과 게시 페이지를 같은 방식 선택으로 연결한다', { skip: !hasFfmpeg && 'ffmpeg 없음' }, async t => {
  const work = tempDir(t);
  const file = join(work, '원본.mp4');
  colorVideo(file);
  const server = createServer((request, response) => {
    if (request.url === '/blocked.mp4') response.writeHead(403).end();
    else response.writeHead(200, { 'Content-Type': 'video/mp4' }).end(readFileSync(file));
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const exec = promisify(execFile);
  const nextCli = fileURLToPath(new URL('../scripts/next.mjs', import.meta.url));
  const referenceCli = fileURLToPath(new URL('../scripts/reference.mjs', import.meta.url));
  const base = 'http://127.0.0.1:' + server.address().port;
  const direct = join(work, 'output', 'clip');
  const received = await exec(process.execPath, [nextCli, '새작품', work, base + '/clip.mp4?token=abc']);
  assert.match(received.stdout, /참고 영상 분석/);
  await exec(process.execPath, [referenceCli, direct]);
  assert.equal(readJson(join(direct, '레퍼런스.json')).컷.length, 3);
  assert.equal(decide(direct).단계, '제작 방식 선택');

  const blocked = join(work, '접근 제한 링크');
  init(blocked, base + '/blocked.mp4');
  await run(blocked, '변경', ['2']);
  await exec(process.execPath, [referenceCli, blocked]);
  assert.equal(decide(blocked).단계, '참고 영상 파일 확보');
  assert.ok(!existsSync(join(blocked, '참고영상.mp4')));

  const page = join(work, '게시 링크');
  init(page, base + '/watch?v=example');
  assert.equal(decide(page).단계, '제작 방식 선택');
  await run(page, '변경', ['3']);
  assert.equal(decide(page).단계, '참고 영상 파일 확보');
  init(page, file);
  assert.equal(decide(page).단계, '참고 영상 분석');
  analyze(page, '원본.mp4');
  assert.equal(decide(page).단계, '편집문법 분석');
});

test('콘티 원본컷 검사와 화풍·얼굴만 교체 문구 자동 추가', () => {
  const board = '## 인물\n## 장소\n## 컷\n| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 | 원본컷 |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 1 | 4 | 와이드 | 걷는다 | - | - | 아니오 | 2 |';
  assert.deepEqual(checkBoard(board, 3).errors, []);
  assert.equal(checkBoard(board, 3).cuts[0].원본컷, 2);
  assert.match(checkBoard(board, 1).errors[0], /원본컷/);
  const data = { 사진: [{ id: '서아', 종류: '인물', 프롬프트: '정면 상반신' }], 컷: [{ 번호: 1, 참조: ['서아'], 프롬프트: '와이드. 걷는다.' }] };
  const r = checkCutInput(data, checkBoard(board, 3).cuts, { 화풍: '애니메이션풍', 얼굴만: true });
  assert.deepEqual(r.errors, []);
  assert.match(r.data.사진[0].프롬프트, /애니메이션풍 화면\./);
  for (const s of ['애니메이션풍 화면.', KEEP_ORIGINAL, NO_INSERT]) assert.ok(r.data.컷[0].프롬프트.includes(s), s);
  const real = checkCutInput({ 사진: [{ id: '서아', 종류: '인물', 프롬프트: '정면' }], 컷: [{ 번호: 1, 참조: ['서아'], 프롬프트: '와이드.' }] }, null, { 화풍: '실사풍' });
  assert.doesNotMatch(real.data.컷[0].프롬프트, /실사풍/);
});
