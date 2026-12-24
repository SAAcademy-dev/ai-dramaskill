// drama-script 대본(.md)으로 작품을 시작한다. 대본.md까지 바로 만들어 작가 단계를 건너뛴다.
// 제목·썸네일·정책 메모는 영상에 섞이지 않게 빼고, 엔딩 자막은 엔딩자막.txt에 따로 둔다.
// 사용법: node script-start.mjs <대본.md> <작업 폴더> [--길이 90] [--id A-06]
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { speechSec } from './check.mjs';
import { FILES, isMain, readText } from './lib.mjs';
import { decide, format, newWork } from './next.mjs';
import { DEFAULTS, loadProgress, saveProgress } from './record.mjs';
import { parseScripts } from './script-check.mjs';

export function startScript(file, workDir, { target = DEFAULTS.길이, id } = {}) {
  const found = parseScripts(readText(file)).filter(s => !id || s.id === id);
  if (found.length !== 1) throw new Error('대본 하나를 --id로 고르세요: ' + found.map(s => s.id).join(', '));
  const [s] = found;
  const odd = s.rows.find(r => r.모름);
  if (odd) throw new Error('형식을 알 수 없는 줄입니다: ' + odd.모름);
  if (!s.rows.some(r => r.장면) || !s.lines.length) throw new Error('장면 표시([S#1. 장소 · 시간])와 대사가 필요합니다.');
  const need = speechSec(s.lines);
  if (need > target * 1.05) throw new Error(`대사가 ${need}초 분량이라 ${target}초에 들어가지 않습니다. 대사를 줄이거나 --길이 ${need}로 올리세요.`);
  let scene = 0;
  const body = s.rows.filter(r => !r.엔딩).map(r => r.장면 ? `## 장면 ${++scene} · ${r.장면}` : r.지문 ? `지문: ${r.지문}` : `${r.화자}: ${r.대사}`).join('\n\n');
  const temp = mkdtempSync(join(tmpdir(), 'drama-script-'));
  let dir;
  try {
    const source = join(temp, '대본.txt');
    writeFileSync(source, `# ${s.name}\n\n등장인물(외형은 사진용 메모)\n${s.people}\n\n${body}\n`);
    dir = newWork(workDir, source);
  } finally { rmSync(temp, { recursive: true, force: true }); }
  writeFileSync(join(dir, FILES.대본), `# ${s.name}\n\n${body}\n`);
  const card = s.rows.filter(r => r.엔딩).map(r => r.엔딩);
  if (card.length) writeFileSync(join(dir, '엔딩자막.txt'), card.join('\n') + '\n');
  const p = loadProgress(dir);
  saveProgress(dir, { ...p, 설정: { ...p.설정, 길이: target } });
  return { dir, need, lines: s.lines.length };
}

if (isMain(import.meta.url)) try {
  const args = process.argv.slice(2);
  const take = name => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const target = Number(take('--길이') ?? DEFAULTS.길이), id = take('--id');
  if (args.length !== 2 || !(target > 0)) throw new Error('사용법: node script-start.mjs <대본.md> <작업 폴더> [--길이 90] [--id A-06]');
  const r = startScript(resolve(args[0]), resolve(args[1]), { target, id });
  console.log(`작품 폴더: ${r.dir}\n대사 ${r.lines}줄 약 ${r.need}초, 영상 목표 ${target}초\n${format(decide(r.dir))}`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
