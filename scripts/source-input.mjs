// 원문 읽기: txt(UTF-8·UTF-16·CP949)와 docx 본문만 지원한다.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { decodeText } from './lib.mjs';

function docxText(file) {
  // Windows 10+의 tar(bsdtar)와 macOS/Linux의 unzip으로 본문 XML만 꺼낸다.
  const xml = process.platform === 'win32'
    ? execFileSync('tar', ['-xOf', file, 'word/document.xml'], { maxBuffer: 32 * 1024 * 1024, windowsHide: true })
    : execFileSync('unzip', ['-p', file, 'word/document.xml'], { maxBuffer: 32 * 1024 * 1024 });
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const parts = [];
  for (const token of decodeText(xml).matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<\/w:p>|<w:(tab|br|cr)\b[^>]*\/>/g)) {
    if (token[1] == null) parts.push(token[2] === 'tab' ? '\t' : '\n');
    else parts.push(token[1].replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, e) =>
      entities[e] ?? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))));
  }
  return parts.join('');
}

export function readSource(file) {
  const ext = extname(file).toLowerCase();
  let text;
  if (ext === '.docx') {
    try { text = docxText(file); } catch { throw new Error('docx 본문을 읽을 수 없습니다. 본문을 txt로 저장하거나 채팅에 붙여 주세요.'); }
  } else if (['.txt', '.md', ''].includes(ext)) text = decodeText(readFileSync(file));
  else throw new Error(`${ext} 형식은 읽지 않습니다. txt나 docx로 주세요.`);
  text = text.replace(/\r\n?/g, '\n').trim();
  if (!text || text.includes('\0')) throw new Error('읽을 수 있는 대본 본문이 없습니다.');
  return text + '\n';
}
