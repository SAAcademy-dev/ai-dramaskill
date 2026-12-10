// 진행.json·접수.json 기록. 유료 제출의 중복을 막고 승인 한도를 지킨다.
// 사용법: node record.mjs <작품 폴더> <명령> [값...]  (명령 목록은 아래 HELP)
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fetchTo } from './higgsfield-media.mjs';
import { clipFile, FILES, fileHash, isMain, pad, readJson, readText, saveJson } from './lib.mjs';

export const DEFAULTS = { 화질: '720p', 비율: '9:16', 영상모델: 'kling_4_0_flash', 자막: true, 화풍: '실사풍', 길이: 60, 자동: false };
const HELP = `명령: 설정 키=값… | 생성한도 사진 <크레딧> | 생성한도 영상 <크레딧> [전체|1|1-3|1,4] | 접수 <컷:N|사진:id> <견적> |
작업 <키> <job_id> | 완료 <키> <결과 URL|파일> | 실패 <키> [사유] | 재생성 <컷번호> [사유] | 통과 <컷번호> |
미디어 <파일> [media_id] | 기획 선택 <번호> | 기획 승인 | 기획 수정 <요청> | 변경 <각색|얼굴만> <바꿀 점> | 확인 | 사용`;

export const loadProgress = dir => readJson(join(dir, FILES.진행), null);
export const saveProgress = (dir, p) => saveJson(join(dir, FILES.진행), p);
export const loadReceipts = dir => readJson(join(dir, FILES.접수), { 기록: [], 미디어: {} });
const saveReceipts = (dir, r) => saveJson(join(dir, FILES.접수), r);

export function newProgress(title) {
  return { 제목: title, 설정: { ...DEFAULTS }, 생성한도: { 사진: 0, 영상: 0 }, 승인컷: [], 결과확인: false };
}

// 키마다 마지막 기록이 현재 상태다.
export function current(receipts) {
  const map = new Map();
  for (const row of receipts.기록) map.set(row.키, row);
  return map;
}
export const kindOf = key => key.startsWith('사진:') ? '사진' : '영상';
export function spent(receipts, kind) {
  // 제출한 작업은 실패해도 보수적으로 사용으로 센다(환불이 확인되면 사용자가 한도를 늘린다).
  return receipts.기록.filter(r => !r.미제출 && kindOf(r.키) === kind).reduce((s, r) => s + r.크레딧, 0);
}

export function targetOf(key) {
  const m = key.match(/^(컷):(\d+)$|^(사진):(.+)$/);
  if (!m) throw new Error('키는 컷:<번호> 또는 사진:<id>로 적으세요: ' + key);
  return m[1] ? clipFile(Number(m[2])) : `images/기준/${m[4]}.png`;
}

export function parseRange(text, all) {
  if (!text || text === '전체') return all;
  const out = new Set();
  for (const part of text.split(',')) {
    const [a, b = a] = part.split('-').map(Number);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a > b) throw new Error('컷 범위는 1, 1-3, 1,4 처럼 적으세요.');
    for (let n = a; n <= b; n++) if (all.includes(n)) out.add(n);
  }
  if (!out.size) throw new Error('컷 범위에 해당하는 컷이 없습니다.');
  return [...out].sort((x, y) => x - y);
}

const allCuts = dir => (readJson(join(dir, FILES.컷입력), { 컷: [] }).컷 ?? []).map(c => c.번호);

export function approve(dir, kind, credits, range) {
  const p = loadProgress(dir);
  const n = Number(String(credits).replace(/[,\s]|크레딧/g, ''));
  if (!(n > 0)) throw new Error('승인한 크레딧을 숫자로 적으세요.');
  if (!(kind in p.생성한도)) throw new Error('생성한도 사진 또는 생성한도 영상으로 적으세요.');
  p.생성한도[kind] += n;
  if (kind === '영상') {
    p.승인컷 = [...new Set([...p.승인컷, ...parseRange(range, allCuts(dir))])].sort((a, b) => a - b);
  }
  saveProgress(dir, p);
  return `${kind} 생성 한도 ${p.생성한도[kind]}크레딧${kind === '영상' ? `, 승인 컷 ${p.승인컷.join(',')}` : ''}`;
}

// 유료 제출 직전 선점. 같은 키가 접수·제출·완료 상태면 거부한다.
export function claim(dir, key, credits) {
  targetOf(key);
  const n = Number(credits);
  if (!(n >= 0)) throw new Error('견적 크레딧을 숫자로 적으세요.');
  const p = loadProgress(dir);
  const r = loadReceipts(dir);
  const now = current(r).get(key);
  if (now?.상태 === '접수' && !now.작업) throw new Error(`${key}는 접수 후 작업 ID가 없습니다. 생성 이력에서 실제 제출 여부를 확인하고 \`작업 ${key} <id>\` 또는 \`실패 ${key}\`로 기록하세요.`);
  if (['접수', '제출', '완료'].includes(now?.상태)) throw new Error(`${key}는 이미 ${now.상태} 상태입니다(작업 ${now.작업 ?? '-'}). 다시 제출하지 마세요.`);
  const kind = kindOf(key);
  if (kind === '영상' && !p.승인컷.includes(Number(key.slice(2)))) throw new Error(`${key}는 승인되지 않은 컷입니다. 영상 견적 승인을 먼저 받으세요.`);
  const left = p.생성한도[kind] - spent(r, kind);
  if (n > left) throw new Error(`${key} 견적 ${n}크레딧이 남은 ${kind} 생성 한도 ${left}크레딧을 넘습니다. 제출하지 말고 사용자에게 생성 한도를 늘릴지 물으세요.`);
  r.기록.push({ 키: key, 상태: '접수', 크레딧: n, 시각: new Date().toISOString() });
  saveReceipts(dir, r);
  return `${key} 접수(${n}크레딧, 남은 ${kind} 생성 한도 ${left - n}). 이제 generate_video/generate_image를 한 번만 호출하세요.`;
}

// 제출: 작업 ID만 붙인다(상태는 접수 유지). 그 밖에는 상태를 바꾼다.
function mark(dir, key, state, extra = {}) {
  const r = loadReceipts(dir);
  const row = [...r.기록].reverse().find(x => x.키 === key);
  if (!row) throw new Error(`${key}의 접수 기록이 없습니다.`);
  if (state === '실패' && !row.작업) row.미제출 = true; // 제출 전 실패는 크레딧을 세지 않는다.
  Object.assign(row, extra, { 갱신: new Date().toISOString() });
  if (state !== '제출') row.상태 = state;
  saveReceipts(dir, r);
  return row;
}

// 상태 이름: 접수(선점, 작업 없음) → 접수+작업(제출됨) → 완료 / 실패 / 폐기
export const stateOf = row => !row ? '없음' : row.상태 === '접수' ? (row.작업 ? '제출' : '접수') : row.상태;

export async function complete(dir, key, source) {
  const target = targetOf(key);
  await fetchTo(source, join(dir, target));
  mark(dir, key, '완료', { 파일: target });
  return `${key} 저장: ${target}`;
}

export function regenerate(dir, cut, reason = '') {
  const key = `컷:${Number(cut)}`;
  const file = join(dir, clipFile(Number(cut)));
  if (existsSync(file)) {
    mkdirSync(join(dir, 'clips/폐기'), { recursive: true });
    renameSync(file, join(dir, `clips/폐기/${pad(cut)}-${Date.now()}.mp4`));
  }
  const r = loadReceipts(dir);
  if (current(r).get(key)) mark(dir, key, '폐기', { 사유: reason });
  const p = loadProgress(dir);
  p.승인컷 = p.승인컷.filter(n => n !== Number(cut));
  saveProgress(dir, p);
  return `컷 ${cut} 재생성 대기(이전 영상은 clips/폐기/에 보관). 영상 견적 승인을 다시 받으세요.`;
}

// 검수.md 표에서 해당 컷 판정을 통과(사용자)로 바꾼다.
export function pass(dir, cut) {
  const file = join(dir, FILES.검수);
  const text = existsSync(file) ? readText(file) : '| 컷 | 판정 | 이유 |\n|---|---|---|\n';
  const row = new RegExp(`^\\|\\s*${Number(cut)}\\s*\\|.*$`, 'm');
  const line = `| ${Number(cut)} | 통과 | 사용자 확인 |`;
  writeFileSync(file, row.test(text) ? text.replace(row, line) : text.trimEnd() + '\n' + line + '\n');
  return `컷 ${cut} 통과로 기록`;
}

// 같은 바이트의 파일은 이미 올린 media_id를 다시 쓴다.
export function media(dir, file, id) {
  const r = loadReceipts(dir);
  r.미디어 ??= {};
  const hash = fileHash(resolve(dir, file));
  if (!hash) throw new Error('파일이 없습니다: ' + file);
  if (!id) return r.미디어[hash]?.media_id ?? '없음(media_upload로 올리세요)';
  r.미디어[hash] = { media_id: id, 파일: file };
  saveReceipts(dir, r);
  return `${file} → ${id}`;
}

// 소재 기획: 기획안 선택, 이야기판 승인·수정 요청을 기획.json에 적는다.
export function plan(dir, action, value) {
  const file = join(dir, FILES.기획);
  const p = readJson(file, null);
  if (!p?.기획안) throw new Error('기획.json의 기획안이 없습니다.');
  if (action === '선택') {
    const n = Number(value);
    if (![1, 2, 3].includes(n)) throw new Error('기획안 번호 1~3을 적으세요.');
    Object.assign(p, { 선택: n, 이야기판: null, 승인: false, 수정요청: '' });
  } else if (action === '승인') {
    if (!p.이야기판) throw new Error('승인할 이야기판이 없습니다.');
    p.승인 = true;
  } else if (action === '수정') {
    Object.assign(p, { 이야기판: null, 승인: false, 수정요청: value ?? '' });
  } else throw new Error('기획 선택 <번호> | 기획 승인 | 기획 수정 <요청>');
  saveJson(file, p);
  return `기획 ${action} 기록`;
}

export function usage(dir) {
  const p = loadProgress(dir), r = loadReceipts(dir);
  return ['사진', '영상'].map(k => `${k} ${spent(r, k)}/${p.생성한도[k]}크레딧`).join(', ');
}

export async function run(dir, command, args) {
  if (!loadProgress(dir)) throw new Error('진행.json이 없습니다. 먼저 next.mjs로 작품 폴더를 만드세요.');
  switch (command) {
    case '설정': {
      const p = loadProgress(dir);
      for (const pair of args) {
        const [k, v] = pair.split('=');
        if (!(k in DEFAULTS) || v === undefined) throw new Error('설정 키: ' + Object.keys(DEFAULTS).join(', '));
        p.설정[k] = ['자막', '자동'].includes(k) ? /^(예|켜기|on|true|1)$/i.test(v) : k === '길이' ? Number(v) : v;
      }
      saveProgress(dir, p);
      return JSON.stringify(p.설정);
    }
    case '생성한도': case '승인': return approve(dir, args[0], args[1], args[2]);
    case '접수': return claim(dir, args[0], args[1]);
    case '작업': if (!args[1]) throw new Error('작업 ID를 적으세요.'); mark(dir, args[0], '제출', { 작업: args[1] }); return `${args[0]} 제출 기록(작업 ${args[1]})`;
    case '완료': return complete(dir, args[0], args[1]);
    case '실패': mark(dir, args[0], '실패', { 사유: args.slice(1).join(' ') }); return `${args[0]} 실패 기록. 다시 제출할 수 있습니다.`;
    case '재생성': return regenerate(dir, args[0], args.slice(1).join(' '));
    case '통과': return pass(dir, args[0]);
    case '미디어': return media(dir, args[0], args[1]);
    case '기획': return plan(dir, args[0], args.slice(1).join(' '));
    case '변경': {
      const p = loadProgress(dir);
      if (!p.참고) throw new Error('참고 영상 작품이 아닙니다.');
      if (!['각색', '얼굴만'].includes(args[0])) throw new Error('변경 각색 <바꿀 점> 또는 변경 얼굴만 <바꿀 얼굴>로 적으세요.');
      p.참고.방식 = args[0];
      p.참고.변경 = args.slice(1).join(' ');
      saveProgress(dir, p);
      return `참고 영상 ${args[0]}: ${p.참고.변경}`;
    }
    case '확인': { const p = loadProgress(dir); p.결과확인 = true; saveProgress(dir, p); return '결과 확인 기록'; }
    case '사용': return usage(dir);
    default: throw new Error(HELP);
  }
}

if (isMain(import.meta.url)) {
  const [dir, command, ...args] = process.argv.slice(2);
  Promise.resolve().then(() => run(resolve(dir ?? '.'), command, args))
    .then(out => console.log(out), e => { console.error(e.message); process.exitCode = 1; });
}
