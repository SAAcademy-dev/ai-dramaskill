// 유료 호출 없는 드라이런: 원문으로 작품 폴더를 만들고 단계마다 next.mjs CLI 출력을 확인한다.
// 담당 결과는 tests/fixtures/sample로, 사진·영상은 합성 파일로 대신한다(영상은 ffmpeg로 만든 1초 클립).
// 사용법: node tests/dryrun.mjs <원문 파일> <빈 작업 폴더>
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { solidPng } from '../scripts/png.mjs';
import { approve, claim, complete, run } from '../scripts/record.mjs';
import { fixture, makeClip } from './helpers.mjs';

const root = resolve(import.meta.dirname, '..');
const [source, workArg] = process.argv.slice(2);
const work = resolve(workArg);
const dir = join(work, 'output', '제 권리거든요');
const log = [];
const node = (script, ...args) => execFileSync(process.execPath, [join(root, 'scripts', script), ...args], { cwd: work, encoding: 'utf8' }).trim();
function next(label, ...extra) {
  const out = node('next.mjs', dir, ...extra);
  log.push({ label, chars: [...out].length, out });
  return out;
}

mkdirSync(work, { recursive: true });
next('원문 접수 전');
next('원문 접수', source);
cpSync(join(fixture, '대본.md'), join(dir, '대본.md'));
next('대본 후');
cpSync(join(fixture, '콘티.md'), join(dir, '콘티.md'));
next('콘티 후');
cpSync(join(fixture, '컷입력.json'), join(dir, '컷입력.json'));
next('컷입력 후(1단계 멈춤)');
console.log(node('record.mjs', dir, '생성한도', '45'));
next('총 견적 승인 후');
// 이미지 담당 대신: 3칸 시트 1장 + 단일 사진 5장, 영상 참조 만들기
mkdirSync(join(dir, 'images/기준'), { recursive: true });
const sheet = solidPng(300, 200, undefined, (x, y) => x === 200 || x === 201 || (x > 201 && y === 100) ? [255, 255, 255] : [(x * 7) % 255, (y * 5) % 255, 90]);
const ids = ['한서아', '박팀장', '사장', '사무실', '회의실', '명품가방'];
claim(dir, ids.map(id => [`사진:${id}`, 1]));
await run(dir, '작업', ids.map(id => `사진:${id}=img-${id}`));
for (const id of ids) {
  writeFileSync(join(dir, 'x.png'), id === '한서아' ? sheet : solidPng(90, 160, [120, 100, 90]));
  await complete(dir, `사진:${id}`, join(dir, 'x.png'));
  console.log(node('reference-image.mjs', dir, 'panel', `images/기준/${id}.png`));
}
next('기준 사진 후');
const first = [1, 2, 3, 5, 6, 7, 8];
claim(dir, first.map(n => [`컷:${n}`, 4]));
await run(dir, '작업', first.map(n => `컷:${n}=job-${n}`));
next('독립 컷 한꺼번에 제출 후');
makeClip(join(dir, 'c.mp4'), 1);
for (const n of first) await complete(dir, `컷:${n}`, join(dir, 'c.mp4'));
next('독립 컷 수신 후');
console.log(node('reference-image.mjs', dir, 'lastframe', 'clips/03.mp4', '4'));
console.log(node('reference-image.mjs', dir, 'lastframe', 'clips/08.mp4', '9'));
next('이어받기 프레임 후');
claim(dir, [4, 9].map(n => [`컷:${n}`, 4]));
for (const n of [4, 9]) { await run(dir, '작업', [`컷:${n}`, 'job-' + n]); await complete(dir, `컷:${n}`, join(dir, 'c.mp4')); }
next('전체 수신 후');
console.log(node('join-clips.mjs', dir));
next('완료');
console.log(node('record.mjs', dir, '사용'));

for (const { label, chars, out } of log) console.log(`\n## ${label} (${chars}자)\n${out}`);
const docs = ['skills/drama-lite/SKILL.md', 'skills/drama-lite/references/higgsfield.md'];
const docBytes = docs.reduce((s, f) => s + statSync(join(root, f)).size, 0);
const outBytes = log.reduce((s, l) => s + Buffer.byteLength(l.out), 0);
console.log(`\n최대 출력 ${Math.max(...log.map(l => l.chars))}자 · next 출력 합계 ${outBytes}바이트 · 메인이 읽는 문서 ${docs.join(' + ')} = ${docBytes}바이트`);
