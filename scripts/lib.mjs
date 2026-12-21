// 작품 폴더 공통 도구: 경로, JSON 읽기·쓰기, 해시.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FILES = { 진행: '진행.json', 원문: '원문.txt', 대본: '대본.md', 콘티: '콘티.md', 콘티보기: '콘티-보기.md', 컷입력: '컷입력.json',
  접수: '접수.json', 기획: '기획.json', 레퍼런스: '레퍼런스.json', 편집문법: '편집문법.md', 대사: '대사.txt', 검사: '검사결과.txt', 최종: 'final.mp4' };

const completionDate = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Seoul', year: '2-digit', month: '2-digit', day: '2-digit',
});

export function finalTitle(dir) {
  const file = join(dir, FILES.대본);
  const heading = existsSync(file) ? readText(file).match(/^# +([^\n]+)$/m)?.[1] : '';
  const title = (heading || basename(dir)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...title].slice(0, 80).join('').trimEnd() || '숏드라마';
}

export function finalName(dir, date = new Date()) {
  const parts = Object.fromEntries(completionDate.formatToParts(date).map(({ type, value }) => [type, value]));
  return parts.year + parts.month + parts.day + '_' + finalTitle(dir) + '.mp4';
}

export const sha256 = data => createHash('sha256').update(data).digest('hex');
export const fileHash = file => existsSync(file) && statSync(file).isFile() ? sha256(readFileSync(file)) : null;

// 작품 안의 상대 경로만 허용한다.
export function projectFile(project, name) {
  const rel = normalize(String(name));
  if (!name || isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) throw new Error('작품 안의 상대 경로를 쓰세요: ' + name);
  return join(project, rel);
}

export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''); }
  catch { return new TextDecoder('euc-kr').decode(bytes); } // 한글 Windows 메모장(CP949) 저장본
}

export const readText = file => decodeText(readFileSync(file)).replace(/\r\n?/g, "\n");
export function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(readText(file)); }
  catch { throw new Error(`${file}의 JSON 형식을 확인하세요.`); }
}
export function saveJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, file);
}

export const pad = n => String(n).padStart(2, '0');
export const clipFile = n => `clips/${pad(n)}.mp4`;
// 출력용 짧은 경로: 현재 폴더 기준 상대 경로가 더 짧으면 그것을 쓴다.
export function short(path) {
  const rel = relative(process.cwd(), path);
  return rel && !rel.startsWith('..') && rel.length < path.length ? rel : path;
}
export const isMain = url => process.argv[1] && fileURLToPath(url).toLowerCase() === resolve(process.argv[1]).toLowerCase();
