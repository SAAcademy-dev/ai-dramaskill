import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { scriptScenes, writePage, writeScriptPage } from '../scripts/page.mjs';
import { solidPng } from '../scripts/png.mjs';
import { hasFfmpeg, sampleWork, tempDir } from './helpers.mjs';

test('검수 화면은 단계에 맞는 내용을 맨 위에 두고 대사를 빠뜨리지 않는다', { skip: !hasFfmpeg }, t => {
  const dir = sampleWork(t, ['대본.md']);
  let html = readFileSync(writePage(dir).files[0], 'utf8');
  assert.match(html, /<h2>대본<\/h2>/);
  assert.doesNotMatch(html, /https?:\/\//); // 글꼴까지 포함해 바깥 주소를 부르지 않는다.
  assert.doesNotMatch(html, /<h2>콘티<\/h2>/);
  for (const s of scriptScenes(readFileSync(join(dir, '대본.md'), 'utf8')).장면) for (const l of s.줄) assert.ok(html.includes(l.대사 ?? l.지문));
  const full = sampleWork(t, ['대본.md', '콘티.md', '컷입력.json']);
  html = readFileSync(writePage(full).files[0], 'utf8');
  assert.ok(html.indexOf('<h2>콘티') < html.indexOf('<h2>대본'));
  assert.equal(html.match(/class="cut"/g).length, 4);
  mkdirSync(join(full, 'images/영상참조'), { recursive: true });
  writeFileSync(join(full, 'images/영상참조/한서아.png'), solidPng(90, 160, [120, 100, 90]));
  const page = writePage(full);
  html = readFileSync(page.files[0], 'utf8');
  assert.ok(html.indexOf('<h2>기준 사진') < html.indexOf('<h2>콘티'));
  assert.ok(existsSync(join(full, '검수화면/p1.jpg')) && page.files.length === 2);
  assert.match(readFileSync(writePage(full, { inline: true }).files[0], 'utf8'), /src="data:image\/jpeg;base64,/);
});

test('검수 화면은 대본 속 태그를 실행하지 않는다', t => {
  const dir = sampleWork(t, ['대본.md']);
  writeFileSync(join(dir, '대본.md'), '# <script>x</script>\n\n## 장면 1 · 방\n\n민수: <img src=x onerror=alert(1)>\n');
  const html = readFileSync(writePage(dir).files[0], 'utf8');
  assert.doesNotMatch(html, /<img src=x|<script>x/);
});

test('drama-script 대본 하나로도 검수 화면을 만든다', t => {
  const file = join(tempDir(t), 'A-01.md');
  writeFileSync(file, '# 장르\n\n## A-01 연차 전쟁\n\n| 항목 | 내용 |\n|---|---|\n| 유튜브 제목 | 제목 |\n\n**등장인물**\n- 민수(30, 신입) — 외형: 안경\n\n**대본**\n\n[S#1. 사무실 · 낮]\n(화면: 민수가 앉아 있다)\n민수: 연차 쓰겠습니다.\n\n[엔딩 자막] 끝\n\n**정책 체크**: 없음\n');
  const html = readFileSync(writeScriptPage(file).files[0], 'utf8');
  for (const s of ['연차 쓰겠습니다.', '민수가 앉아 있다', '엔딩 자막: 끝', '안경', '사무실 · 낮']) assert.ok(html.includes(s), s);
});
