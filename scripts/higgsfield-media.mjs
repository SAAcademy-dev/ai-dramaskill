// Higgsfield MCP 보조: 참조 사진 업로드(PUT)와 결과 파일 내려받기.
// 사용법: node higgsfield-media.mjs put <파일> <upload_url>
//        node higgsfield-media.mjs get <결과 URL> <저장 파일>
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { isPng } from './png.mjs';
import { isMain } from './lib.mjs';

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4' };

// media_upload가 돌려준 upload_url에 파일 바이트를 올린다. 성공하면 media_confirm을 부른다.
export async function put(file, url) {
  const response = await fetch(url, { method: 'PUT', body: readFileSync(file),
    headers: { 'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream' }, signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`업로드 실패 HTTP ${response.status}. media_upload로 새 주소를 받아 다시 올리세요.`);
  return response.status;
}

// URL이나 로컬 파일을 받아 target에 저장한다. 사진(.png 대상)은 PNG가 아니면 ffmpeg로 PNG로 바꾼다.
export async function fetchTo(source, target) {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.part`;
  try {
    if (/^https?:\/\//i.test(source)) {
      const response = await fetch(source, { signal: AbortSignal.timeout(300000) });
      if (!response.ok) throw new Error(`내려받기 실패 HTTP ${response.status}: ${source}`);
      writeFileSync(tmp, Buffer.from(await response.arrayBuffer()));
    } else {
      if (!existsSync(source)) throw new Error('파일이 없습니다: ' + source);
      copyFileSync(source, tmp);
    }
    if (extname(target).toLowerCase() === '.png' && !isPng(readFileSync(tmp))) {
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', tmp, '-frames:v', '1', '-f', 'image2', '-c:v', 'png', tmp + '.png'], { windowsHide: true });
      renameSync(tmp + '.png', tmp);
    }
    renameSync(tmp, target);
  } finally { rmSync(tmp, { force: true }); rmSync(tmp + '.png', { force: true }); }
  return target;
}

if (isMain(import.meta.url)) {
  const [command, a, b] = process.argv.slice(2);
  const run = command === 'put' && a && b ? put(resolve(a), b).then(s => `업로드 완료(HTTP ${s}). media_confirm을 호출하세요.`)
    : command === 'get' && a && b ? fetchTo(a, resolve(b)).then(f => '저장: ' + f)
    : Promise.reject(new Error('사용법: node higgsfield-media.mjs put <파일> <upload_url> | get <URL> <저장 파일>'));
  run.then(console.log, e => { console.error(e.message); process.exitCode = 1; });
}
