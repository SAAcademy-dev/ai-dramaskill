// 쇼츠 대본 검사: 원본 쇼츠·기존 대본과의 중복, 정책 단어, 대사 분량.
// 사용법: node script-check.mjs <대본.md> [--길이 90] [--등록] | --목록 | --장르뽑기
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { speechSec } from './check.mjs';
import { isMain, pluginRoot, readJson, readText, saveJson } from './lib.mjs';
import { DEFAULTS } from './record.mjs';

const DATA = join(pluginRoot, 'skills', 'drama-script', 'data');
export const HOME = process.env.DRAMA_KIT_HOME || join(homedir(), '.ai-drama-kit');

// 사용자 기록(대본 목록·직전 장르)은 플러그인을 업데이트해도 남도록 홈 폴더에 둔다.
function state(name) {
  const file = join(HOME, name);
  if (!existsSync(file)) { mkdirSync(dirname(file), { recursive: true }); copyFileSync(join(DATA, name), file); }
  return file;
}

const POLICY = {
  '욕설·비속어': ['새끼', '씨발', '시발', '개새', '병신', '지랄', '미친년', '미친놈', '썅', 'ㅅㅂ', '닥쳐', '꺼져'],
  폭력: ['뺨', '멱살', '때려', '때리', '주먹', '발로 차', '밀쳐', '밀치', '피가', '칼로', '죽여', '죽일'],
  '자해·위험': ['자살', '극단적 선택', '뛰어내', '목을 매', '수면제', '마약', '도박'],
  '실화 표기': ['실화', '실제 사건', '실제 이야기'],
  '성적 표현': ['키스', '잠자리', '모텔', '알몸', '야한'],
  '실존 브랜드': ['스타벅스', '이디야', '삼성', '현대', '엘지', 'LG', '롯데', '신세계', '쿠팡', '배민', '배달의민족', '카카오', '네이버', '토스',
    '국민은행', '신한', '우리은행', '하나은행', '농협', '맥도날드', '버거킹', '롯데리아', '맘스터치', '파리바게뜨', '뚜레쥬르', '이마트', '홈플러스',
    '벤츠', 'BMW', '페라리', '롤스로이스', '샤넬', '에르메스', '루이비통', '구찌', '프라다', '디올', 'KTX', 'SRT', '서울대', '연세대', '고려대',
    '세브란스', '아산병원', '지리산', '설악산', '북한산', '한라산', '유튜브 프리미엄'],
};
const HEAD = /^## ([A-Z]-\d{2,3}) (.+)$/gm;
const LINE = /^([^[(*|#\-\s>][^:：\n]{0,14})[:：]\s*(.+)$/u;

const ngrams = (text, n) => {
  const c = [...text.replace(/\s+/g, '')];
  return new Set(c.slice(0, Math.max(0, c.length - n + 1)).map((_, i) => c.slice(i, i + n).join('')));
};
// 6글자 조각의 지문. 원본 자막은 원문 없이 지문만 담아 겹침을 비교한다.
export const prints = text => new Set([...ngrams(text, 6)].map(g => createHash('sha256').update(g).digest().readUIntBE(0, 5)));
const shared = (a, b) => [...a].filter(x => b.has(x)).length;
const jaccard = (a, b) => { const n = shared(a, b); return a.size && b.size ? n / (a.size + b.size - n) : 0; };

// 글자 수가 같고 한 글자만 다른 이름(이미소·이미애, 미경·미숙). 호칭(점장·원장)은 구별되므로 뺀다.
const ROLE = /(장|님|사|원|생|니)$/;
export const alike = (a, b) => a !== b && a.length === b.length && !(ROLE.test(a) && ROLE.test(b)) && [...a].filter((c, i) => c !== b[i]).length === 1;

// template.md 형식의 대본을 읽는다. 줄은 { 화자, 대사 }, { 장면 }, { 지문 }, { 엔딩 }.
export function parseScripts(text) {
  const heads = [...text.matchAll(HEAD)];
  return heads.map((h, i) => {
    const body = text.slice(h.index + h[0].length, heads[i + 1]?.index ?? text.length);
    const field = name => body.match(new RegExp(`\\|\\s*${name}\\s*\\|\\s*(.+?)\\s*\\|`))?.[1] ?? '';
    const people = (body.split('**등장인물**')[1] ?? '').split('**대본**')[0].trim();
    const rows = (body.split('**대본**')[1] ?? '').split('**정책 체크**')[0].split('\n').map(s => s.trim()).filter(s => s && !/^-{3,}$/.test(s)).map(s => {
      let m;
      if ((m = s.match(/^\[S#\d+\.?\s*(.+)\]$/))) return { 장면: m[1] };
      if ((m = s.match(/^\[엔딩 자막\]\s*(.+)$/))) return { 엔딩: m[1] };
      if ((m = s.match(/^\((?:화면\s*[:：]\s*)?(.+)\)$/))) return { 지문: m[1] };
      if ((m = s.match(LINE))) return { 화자: m[1].trim(), 대사: m[2].trim() };
      return { 모름: s };
    });
    return { id: h[1], name: h[2].trim(), title: field('유튜브 제목'), thumb: field('썸네일 문구'), twist: field('반전 장치'), people, rows,
      characters: [...people.matchAll(/^-\s*([가-힣]{2,4})\s*\(/gm)].map(m => m[1]), lines: rows.filter(r => r.대사), full: body.split('**정책 체크**')[0] };
  });
}

export function checkScript(s, { target = DEFAULTS.길이, registry = [] } = {}) {
  const titles = readJson(join(DATA, 'original_titles.json'), []);
  const raw = readFileSync(join(DATA, 'transcripts.fp'));
  const known = new Set();
  for (let i = 0; i < raw.length; i += 5) known.add(raw.readUIntBE(i, 5));
  const others = registry.filter(r => r.id !== s.id);
  const errors = s.rows.filter(r => r.모름).map(r => `형식을 알 수 없는 줄: ${r.모름}`);
  const need = speechSec(s.lines);
  if (need < target * 0.6 || need > target * 1.05) errors.push(`대사 분량 ${need}초 (목표 ${target}초면 ${Math.round(target * 0.6)}~${Math.floor(target * 1.05)}초)`);
  const name = ngrams((s.title || s.name).replace(/#\S+/g, ''), 2);
  const [sim, match] = titles.map(t => [jaccard(name, ngrams(t, 2)), t]).reduce((a, b) => b[0] > a[0] ? b : a, [0, '']);
  if (sim >= 0.45) errors.push(`제목이 원본 쇼츠와 비슷함 (${sim.toFixed(2)}): ${match.slice(0, 50)}`);
  const mine = prints(s.lines.map(l => l.대사).join(' '));
  const overlap = mine.size ? shared(mine, known) / mine.size : 0;
  if (overlap >= 0.1) errors.push(`원본 자막과 ${Math.round(overlap * 100)}% 겹침`);
  const words = Object.entries(POLICY).flatMap(([kind, list]) => list.filter(w => s.full.includes(w)).map(w => `${kind}:${w}`));
  if (words.length) errors.push(`정책 단어 확인: ${words.join(', ')}`);
  const names = s.characters.filter(n => others.some(r => r.characters?.includes(n)));
  if (names.length) errors.push(`이미 쓴 인물 이름: ${names.join(', ')}`);
  for (const [i, a] of s.characters.entries()) for (const b of s.characters.slice(i + 1)) if (alike(a, b)) errors.push(`인물 이름이 비슷해 헷갈림: ${a}, ${b}`);
  const plot = ngrams(s.name + s.title + s.twist, 2);
  for (const r of others) if (jaccard(plot, ngrams(r.name + r.title + (r.twist ?? ''), 2)) >= 0.35) errors.push(`기존 대본 ${r.id} ${r.name}과 비슷함`);
  return { errors, need, sim, overlap };
}

// 직전에 등록한 장르만 빼고 무작위로 고른다.
export function pickGenre({ 장르, 마지막 }) {
  const list = 장르.filter(g => g !== 마지막);
  return list[Math.floor(Math.random() * list.length)];
}

export function register(s) {
  const file = state('registry.json'), registry = readJson(file, []);
  const row = { id: s.id, name: s.name, title: s.title, thumb: s.thumb, twist: s.twist, characters: s.characters, lines: s.lines.length };
  const picks = readJson(state('genre_pick.json'), null);
  if (!registry.some(r => r.id === s.id) && picks.장르.includes(s.id[0])) saveJson(state('genre_pick.json'), { ...picks, 마지막: s.id[0] });
  saveJson(file, [...registry.filter(r => r.id !== s.id), row].sort((a, b) => a.id < b.id ? -1 : 1));
}

if (isMain(import.meta.url)) try {
  const args = process.argv.slice(2);
  if (args.includes('--장르뽑기')) console.log(pickGenre(readJson(state('genre_pick.json'), null)));
  else if (args.includes('--목록')) for (const r of readJson(state('registry.json'), [])) console.log(`${r.id} | ${r.name} | ${(r.characters ?? []).join(', ')} | ${r.twist ?? ''}`);
  else {
    const at = args.indexOf('--길이');
    const target = at < 0 ? DEFAULTS.길이 : Number(args.splice(at, 2)[1]);
    const file = args.find(a => !a.startsWith('--'));
    if (!file || !(target > 0)) throw new Error('사용법: node script-check.mjs <대본.md> [--길이 90] [--등록] | --목록 | --장르뽑기');
    const scripts = parseScripts(readText(file));
    if (!scripts.length) throw new Error(`${basename(file)}에서 \`## A-06 제목\` 형식의 대본을 찾지 못했습니다.`);
    const registry = readJson(state('registry.json'), []);
    for (const s of scripts) {
      const r = checkScript(s, { target, registry });
      console.log(`${s.id} ${s.name}: ${r.errors.length ? '확인 필요' : '통과'} · 대사 ${s.lines.length}줄 약 ${r.need}초 · 원본 제목 유사도 ${r.sim.toFixed(2)} · 원본 자막 겹침 ${(r.overlap * 100).toFixed(1)}%`);
      for (const e of r.errors) console.log('- ' + e);
      if (args.includes('--등록')) { register(s); console.log(`대본 목록에 등록했습니다: ${s.id}`); }
    }
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
