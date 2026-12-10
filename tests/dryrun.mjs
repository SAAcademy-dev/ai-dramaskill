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
console.log(node('record.mjs', dir, '생성한도', '사진', '12'));
next('사진 승인 후');
// 이미지 담당 대신: 3칸 시트 1장 + 단일 사진 5장, 영상 참조 만들기
mkdirSync(join(dir, 'images/기준'), { recursive: true });
const sheet = solidPng(300, 200, undefined, (x, y) => x === 200 || x === 201 || (x > 201 && y === 100) ? [255, 255, 255] : [(x * 7) % 255, (y * 5) % 255, 90]);
for (const id of ['한서아', '박팀장', '사장', '사무실', '회의실', '명품가방']) {
  claim(dir, `사진:${id}`, 2); await run(dir, '작업', [`사진:${id}`, 'img-' + id]);
  writeFileSync(join(dir, 'x.png'), id === '한서아' ? sheet : solidPng(90, 160, [120, 100, 90]));
  await complete(dir, `사진:${id}`, join(dir, 'x.png'));
  console.log(node('reference-image.mjs', dir, 'panel', `images/기준/${id}.png`));
}
next('기준 사진 후(2단계 멈춤)');
console.log(node('reference-image.mjs', dir, 'preview', 'images/영상참조'));
approve(dir, '영상', 10, '1');
next('1번 컷만 승인 후');
claim(dir, '컷:1', 6); await run(dir, '작업', ['컷:1', 'job-1']);
next('컷 1 제출 후');
makeClip(join(dir, 'c.mp4'), 1);
await complete(dir, '컷:1', join(dir, 'c.mp4'));
next('컷 1 수신 후');
console.log(node('reference-image.mjs', dir, 'tile', 'clips/01.mp4'));
writeFileSync(join(dir, '검수.md'), '| 컷 | 판정 | 이유 |\n|---|---|---|\n| 1 | 통과 | - |\n');
next('컷 1 검수 후(남은 컷 견적)');
approve(dir, '영상', 70, '2-15');
next('나머지 승인 후');
const first = [2, 3, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
for (const n of first) { claim(dir, `컷:${n}`, 4); await run(dir, '작업', [`컷:${n}`, 'job-' + n]); }
next('독립 컷 제출 후');
for (const n of first) await complete(dir, `컷:${n}`, join(dir, 'c.mp4'));
next('독립 컷 수신 후');
console.log(node('reference-image.mjs', dir, 'lastframe', 'clips/03.mp4', '4'));
console.log(node('reference-image.mjs', dir, 'lastframe', 'clips/08.mp4', '9'));
next('이어받기 프레임 후');
for (const n of [4, 9]) { claim(dir, `컷:${n}`, 4); await run(dir, '작업', [`컷:${n}`, 'job-' + n]); await complete(dir, `컷:${n}`, join(dir, 'c.mp4')); }
next('전체 수신 후');
writeFileSync(join(dir, '검수.md'), '| 컷 | 판정 | 이유 |\n|---|---|---|\n' + Array.from({ length: 15 }, (_, i) => `| ${i + 1} | 통과 | - |`).join('\n') + '\n');
next('검수 후(4단계 멈춤)');
console.log(node('join-clips.mjs', dir));
next('합본 후');
console.log(node('record.mjs', dir, '확인'));
next('완료');
console.log(node('record.mjs', dir, '사용'));

for (const { label, chars, out } of log) console.log(`\n## ${label} (${chars}자)\n${out}`);
const docs = ['skills/drama-lite/SKILL.md', 'skills/drama-lite/references/higgsfield.md'];
const docBytes = docs.reduce((s, f) => s + statSync(join(root, f)).size, 0);
const outBytes = log.reduce((s, l) => s + Buffer.byteLength(l.out), 0);
console.log(`\n최대 출력 ${Math.max(...log.map(l => l.chars))}자 · next 출력 합계 ${outBytes}바이트 · 메인이 읽는 문서 ${docs.join(' + ')} = ${docBytes}바이트`);
