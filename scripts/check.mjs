// 담당 결과 파일 검사: 대본.md, 콘티.md, 컷입력.json. 기계적으로 고칠 수 있는 것은 고쳐서 저장한다.
// 사용법: node check.mjs <작품 폴더> [대본|콘티|컷입력|요약]
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FILES, isMain, readJson, readText, saveJson } from './lib.mjs';

export const NO_INSERT = '화면 안에 글자·자막·로고·삽입 이미지 없음.';
export const PROMPT_LIMIT = 400;
export const KEEP_ORIGINAL = '몸동작·표정·입 모양·대사·소리·구도·카메라·편집 타이밍은 원본 영상대로 유지.';
export const styleLine = style => style && style !== '실사풍' ? `${style} 화면.` : '';
export const KINDS = ['인물', '장소', '소품'];
const ID = /^[^\\/:*?"<>|\s.][^\\/:*?"<>|\s]{0,39}$/;

// 인물 외형 특징(점·흉터 등)에 크기·강조를 덧붙인 문장. 외형은 기준 사진에 맡긴다. (gen-input 8f42aa7에서 가져옴)
const feature = /흉터|주근깨|모반|반점|문신|(?:^|[\s(,])점(?=[이을은과도,.\s]|$)|\b(?:moles?|scars?|freckles?|birthmarks?|tattoos?)\b/i;
const size = /크게|큰|커다란|\b(?:large|big)\b/i;
const emphasis = /뚜렷|선명|강조|눈에 띄|도드라|두드러|진하게|짙게|확대|\b(?:prominent|visible|noticeable|clearly|emphasi[sz]ed?|bold)\b/i;
// 컷 프롬프트는 외형 특징을 아예 꾸미지 않는다. 사진 프롬프트는 원문 크기(“큰 점 하나”)는 두고 강조 말만 막는다.
export function exaggerated(text, { sizeOk = false } = {}) {
  return text.split(/(?<=[.!?。])\s+|\n/).find(s => feature.test(s) && (emphasis.test(s) || (!sizeOk && size.test(s))))?.trim() ?? null;
}

// 한 컷에 대사 여러 줄: 대사 칸은 " / "로 나누고, 화자 칸은 줄마다 또는 한 명.
export const SEP = /\s+\/\s+/;
export function dialogue(c) {
  if (!c?.대사) return [];
  const lines = c.대사.split(SEP), who = (c.화자 ?? '').split(SEP);
  return lines.map((대사, i) => ({ 화자: who.length === lines.length ? who[i] : who[0], 대사 }));
}
// 영상 모델(Seedance 2.5 Flash) 길이 범위. 벗어난 컷은 컷입력에서 이 범위로 맞춘다.
export const MIN_SEC = 4, MAX_SEC = 30;
export const clampSec = n => Math.min(MAX_SEC, Math.max(MIN_SEC, n));
export const cutLimit = target => Math.max(3, Math.round(target / 6));

const chars = s => [...s].length;
// 연출 본문 길이: 대사 줄과 고정 문구는 세지 않는다.
export function promptBody(prompt, line = '', extra = []) {
  let body = prompt.replace(NO_INSERT, '');
  for (const e of extra) if (e) body = body.replace(e, '');
  if (line) body = body.split(line).join('');
  return body.split('\n').map(s => s.trim()).filter(s => s && !/^[^:：\n]{1,20}[:：]\s*[“"]?\s*[”"]?$/.test(s)).join('\n');
}

// ---------- 기획.json (소재일 때만) ----------
export const ENDINGS = ['사이다', '참교육', '갈등'];
export function checkPlan(plan) {
  const errors = [];
  const filled = v => typeof v === 'string' && v.trim();
  if (!['소재', '확정 대본'].includes(plan?.원문종류)) return ['원문종류는 "소재" 또는 "확정 대본"입니다.'];
  if (plan.원문종류 !== '소재') return errors;
  if (!Array.isArray(plan.기획안) || plan.기획안.length !== 3) errors.push('기획안은 3개입니다.');
  (plan.기획안 ?? []).forEach((a, i) => {
    for (const k of ['인물', '갈등', '보여주기']) if (!filled(a?.[k])) errors.push(`기획안 ${i + 1}: ${k}가 비었습니다.`);
    if (!ENDINGS.includes(a?.결말형)) errors.push(`기획안 ${i + 1}: 결말형은 ${ENDINGS.join('·')} 중 하나입니다.`);
  });
  if (plan.선택 != null && ![1, 2, 3].includes(plan.선택)) errors.push('선택은 1~3입니다.');
  if (plan.이야기판 != null) for (const k of ['기', '승', '전', '결']) if (!filled(plan.이야기판[k])) errors.push(`이야기판의 ${k}가 비었습니다.`);
  return errors;
}

// ---------- 대본.md ----------
export function checkScript(text) {
  const errors = [];
  if (!/^# \S/m.test(text)) errors.push('첫 줄에 `# 제목`이 필요합니다.');
  const scenes = text.split(/^## /m).slice(1);
  if (!scenes.length) errors.push('`## 장면 1 · 장소 · 시간` 형식의 장면 제목이 하나 이상 필요합니다.');
  let lines = 0;
  scenes.forEach((scene, i) => {
    const body = scene.split('\n').slice(1).filter(s => s.trim());
    if (!body.length) errors.push(`장면 ${i + 1}에 지문이나 대사가 없습니다.`);
    lines += body.filter(s => /^[^:：(\-#\s][^:：]{0,19}[:：]\s*\S/.test(s) && !/^지문[:：]/.test(s)).length;
  });
  return { errors, summary: `장면 ${scenes.length}개, 대사 ${lines}줄` };
}

// ---------- 콘티.md ----------
const yes = v => /^(예|네|o|y|yes|true|이어받기)$/i.test(String(v).trim());
export function parseBoard(text) {
  const rows = text.split('\n').filter(s => /^\s*\|/.test(s)).map(s => s.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
  const head = rows.findIndex(r => r[0] === '컷');
  if (head < 0) return null;
  const cols = rows[head];
  const at = name => cols.indexOf(name);
  return rows.slice(head + 1).filter(r => !/^:?-+:?$/.test(r[0])).map(r => ({
    번호: Number(r[at('컷')]), 장면: r[at('장면')] ?? '', 초: Number(r[at('초')]), 구도: r[at('구도')] ?? '', 동작: r[at('동작')] ?? '',
    화자: clean(r[at('화자')]), 원본컷: at('원본컷') >= 0 ? Number(r[at('원본컷')]) : undefined, 대사: clean(r[at('대사')]), 이어받기: at('이어받기') >= 0 && yes(r[at('이어받기')]),
  }));
}
const clean = v => (v ?? '').replace(/^[-–—]$/, '').replace(/^["“](.*)["”]$/, '$1').trim();

export function checkBoard(text, refCuts = 0, target = 0) {
  const errors = [];
  for (const section of ['인물', '장소', '컷']) if (!new RegExp(`^## ${section}`, 'm').test(text)) errors.push(`\`## ${section}\` 절이 필요합니다.`);
  const cuts = parseBoard(text);
  if (!cuts?.length) return { errors: [...errors, '`| 컷 | 장면 | 초 | 구도 | 동작 | 화자 | 대사 | 이어받기 |` 표에 컷이 한 줄 이상 필요합니다.'], cuts: [] };
  cuts.forEach((c, i) => {
    if (c.번호 !== i + 1) errors.push(`${i + 1}번째 줄의 컷 번호가 ${c.번호}입니다. 1부터 차례로 적으세요.`);
    if (!Number.isInteger(c.초) || c.초 < 1) errors.push(`컷 ${c.번호}: 초는 ${MIN_SEC}~${MAX_SEC} 정수로 적으세요(영상 모델 범위).`);
    if (!c.동작) errors.push(`컷 ${c.번호}: 동작이 비었습니다.`);
    if (c.대사 && !c.화자) errors.push(`컷 ${c.번호}: 대사의 화자가 없습니다.`);
    const lines = dialogue(c), who = c.화자.split(SEP);
    if (who.length > 1 && who.length !== lines.length) errors.push(`컷 ${c.번호}: 대사 ${lines.length}줄에 화자 ${who.length}명입니다. 화자를 줄마다 " / "로 적거나 한 명만 적으세요.`);
    const acts = c.동작.split(/[,，.;]|\s(?:그리고|하고|하자|하며|한 뒤)\s/).filter(s => s.trim()).length;
    if (acts > 3) errors.push(`컷 ${c.번호}: 동작이 ${acts}가지입니다. 한 컷은 배경 한 마디+행동 두 가지까지, 나머지는 다음 컷으로 나누세요.`);
    if (lines.length > 3) errors.push(`컷 ${c.번호}: 한 컷 대사는 3줄까지입니다.`);
    if (new Set(who).size > 2) errors.push(`컷 ${c.번호}: 한 컷에서 말하는 사람은 2명까지입니다.`);
    const talk = lines.reduce((s, l) => s + [...l.대사.replace(/\s/g, '')].length, 0);
    if (talk && c.초 < Math.ceil(talk / 5) + lines.length) errors.push(`컷 ${c.번호}: 대사 ${talk}자에 ${c.초}초는 짧습니다(${Math.ceil(talk / 5) + lines.length}초 이상).`);
    if (refCuts && !(Number.isInteger(c.원본컷) && c.원본컷 >= 1 && c.원본컷 <= refCuts)) errors.push(`컷 ${c.번호}: 원본컷 칸에 참고 영상 컷 번호(1~${refCuts})를 적으세요.`);
  });
  const total = cuts.reduce((s, c) => s + (c.초 || 0), 0);
  if (target && total > target * 1.25) errors.push(`총 ${total}초가 목표 ${target}초보다 깁니다(${Math.floor(target * 1.25)}초까지). 같은 감정의 반응·이동 컷을 빼거나 합쳐 ${target}초 안팎으로 줄이세요(대사는 유지).`);
  if (target && !refCuts && cuts.length > cutLimit(target)) errors.push(`컷이 ${cuts.length}개입니다. ${target}초면 ${cutLimit(target)}개 이하로, 같은 사람의 이어지는 대사나 짧게 주고받는 대사를 한 컷에 " / "로 묶으세요.`);
  return { errors, cuts, summary: `컷 ${cuts.length}개, 합계 ${total}초` };
}

// ---------- 컷입력.json ----------
export function checkCutInput(data, boardCuts, { 화풍 = '', 얼굴만 = false } = {}) {
  const style = styleLine(화풍);
  const errors = [], fixes = [];
  if (!data || typeof data !== 'object') return { errors: ['컷입력.json은 { "사진": [...], "컷": [...] } 객체여야 합니다.'], fixes, data };
  const photos = Array.isArray(data.사진) ? data.사진 : (errors.push('"사진" 배열이 필요합니다.'), []);
  const cuts = Array.isArray(data.컷) ? data.컷 : (errors.push('"컷" 배열이 필요합니다.'), []);
  const ids = new Set();
  photos.forEach((p, i) => {
    const where = `사진 ${p?.id ?? i + 1}`;
    if (typeof p?.id !== 'string' || !ID.test(p.id.trim())) return errors.push(`${where}: id는 공백·특수문자 없는 짧은 이름으로 적으세요.`);
    if (p.id !== p.id.trim()) { p.id = p.id.trim(); fixes.push(`${where}: id 공백 제거`); }
    if (ids.has(p.id)) errors.push(`${where}: id가 겹칩니다.`);
    ids.add(p.id);
    if (!KINDS.includes(p.종류)) errors.push(`${where}: 종류는 ${KINDS.join('·')} 중 하나입니다.`);
    if (typeof p.프롬프트 !== 'string' || !p.프롬프트.trim()) errors.push(`${where}: 프롬프트가 비었습니다.`);
    else if (style && !p.프롬프트.includes(화풍)) { p.프롬프트 = p.프롬프트.trim() + ' ' + style; fixes.push(`${where}: 화풍 문구 추가`); }
    const loud = typeof p.프롬프트 === 'string' && exaggerated(p.프롬프트, { sizeOk: true });
    if (loud) errors.push(`${where}: 외형 특징은 원문 크기 그대로(“큰 점 하나”) 쓰고 “눈에 띄게·강조·선명” 같은 말은 빼세요: “${loud}”`);
    if (typeof p.프롬프트 === 'string' && chars(p.프롬프트) > 600) errors.push(`${where}: 사진 프롬프트가 ${chars(p.프롬프트)}자입니다. 600자 이내로 줄이세요.`);
  });
  if (boardCuts && cuts.length !== boardCuts.length) errors.push(`콘티는 ${boardCuts.length}컷, 컷입력은 ${cuts.length}컷입니다. 콘티의 컷마다 하나씩 쓰세요.`);
  const sorted = [...cuts].sort((a, b) => a?.번호 - b?.번호);
  if (sorted.some((c, i) => c !== cuts[i])) { data.컷 = sorted; fixes.push('컷 번호 순으로 정렬'); }
  sorted.forEach((c, i) => {
    const where = `컷 ${c?.번호 ?? i + 1}`;
    if (c?.번호 !== i + 1) return errors.push(`${where}: 번호는 1부터 차례로 적으세요.`);
    const board = boardCuts?.[i];
    // 콘티가 기준이다: 길이·화자·대사·이어받기는 콘티 값으로 맞춘다.
    for (const key of ['초', '화자', '대사', '이어받기']) {
      const want = board ? board[key] : c[key] ?? (key === '이어받기' ? false : key === '초' ? undefined : '');
      if (want !== undefined && c[key] !== want) { c[key] = want; fixes.push(`${where}: ${key}를 콘티 값으로 맞춤`); }
    }
    if (Number.isInteger(c.초) && clampSec(c.초) !== c.초) { fixes.push(`${where}: ${c.초}초를 ${clampSec(c.초)}초로 맞춤(${MIN_SEC}~${MAX_SEC}초)`); c.초 = clampSec(c.초); }
    if (c.번호 === 1 && c.이어받기) { c.이어받기 = false; fixes.push('컷 1: 첫 컷은 이어받기 없음'); }
    if (!Array.isArray(c.참조)) { c.참조 = []; fixes.push(`${where}: 참조를 빈 목록으로`); }
    const refs = [...new Set(c.참조.map(r => String(r).trim()))];
    if (refs.length !== c.참조.length || refs.some((r, k) => r !== c.참조[k])) { c.참조 = refs; fixes.push(`${where}: 참조 중복·공백 정리`); }
    for (const r of refs) if (!ids.has(r)) errors.push(`${where}: 참조 "${r}"가 사진 목록에 없습니다.`);
    if (!refs.length && !c.이어받기) errors.push(`${where}: 참조 사진이 하나 이상 필요합니다.`);
    if (refs.length > 4) errors.push(`${where}: 참조 사진은 4장 이하로 고르세요.`);
    if (typeof c.프롬프트 !== 'string' || !c.프롬프트.trim()) return errors.push(`${where}: 프롬프트가 비었습니다.`);
    let prompt = c.프롬프트.trim();
    const lines = dialogue(c);
    for (const l of lines) if (!prompt.includes(l.대사)) { prompt += `\n${l.화자}: “${l.대사}”`; fixes.push(`${where}: 대사 줄 추가`); }
    if (style && !prompt.includes(화풍)) { prompt += '\n' + style; fixes.push(`${where}: 화풍 문구 추가`); }
    if (얼굴만 && !prompt.includes(KEEP_ORIGINAL)) { prompt += '\n' + KEEP_ORIGINAL; fixes.push(`${where}: 원본 유지 문구 추가`); }
    if (!prompt.includes(NO_INSERT)) { prompt += '\n' + NO_INSERT; fixes.push(`${where}: 삽입 이미지 금지 문구 추가`); }
    if (prompt !== c.프롬프트) c.프롬프트 = prompt;
    const body = lines.reduce((s, l) => promptBody(s, l.대사), promptBody(prompt, '', [style, KEEP_ORIGINAL]));
    const length = chars(body);
    if (length > PROMPT_LIMIT) errors.push(`${where}: 프롬프트 본문이 ${length}자입니다(대사·고정 문구 제외 ${PROMPT_LIMIT}자 이내). 행동 하나·카메라·첫 화면만 남기세요.`);
    const bad = exaggerated(body);
    if (bad) errors.push(`${where}: 외형 특징은 기준 사진에 맡기고 글로 강조하지 마세요: “${bad}”`);
  });
  return { errors, fixes, data, summary: `사진 ${photos.length}장, 컷 ${cuts.length}개` };
}

// 작품 폴더의 한 파일을 검사한다. 고친 내용은 저장하고, 오류는 검사결과.txt에 남긴다.
export function checkFile(dir, kind) {
  const file = join(dir, FILES[kind]);
  if (!existsSync(file)) return { errors: [`${FILES[kind]}이 없습니다.`], fixes: [] };
  let result;
  if (kind === '대본') result = checkScript(readText(file));
  const progress = readJson(join(dir, FILES.진행), {});
  // 원본 컷 구조는 얼굴만 교체일 때만 따른다. 각색은 일반 대본과 같은 기준으로 검사한다.
  const face = progress.참고?.방식 === '얼굴만';
  const refCuts = face ? readJson(join(dir, FILES.레퍼런스), { 컷: [] }).컷.length : 0;
  const target = face ? Math.round(readJson(join(dir, FILES.레퍼런스), { 길이: 0 }).길이) : progress.설정?.길이 ?? 60;
  if (kind === '콘티') result = checkBoard(readText(file), refCuts, target);
  if (kind === '컷입력') {
    const board = checkBoard(existsSync(join(dir, FILES.콘티)) ? readText(join(dir, FILES.콘티)) : '');
    let data;
    try { data = readJson(file); } catch (e) { return report(dir, kind, { errors: [e.message], fixes: [] }); }
    result = checkCutInput(data, board.cuts.length ? board.cuts : null, { 화풍: progress.설정?.화풍, 얼굴만: progress.참고?.방식 === '얼굴만' });
    if (result.fixes.length) saveJson(file, result.data);
  }
  return report(dir, kind, { fixes: [], ...result });
}

function report(dir, kind, result) {
  if (result.errors.length) writeFileSync(join(dir, FILES.검사), `${FILES[kind]} 검사 오류 ${result.errors.length}건\n` + result.errors.map(e => '- ' + e).join('\n') + '\n');
  return result;
}

// 1단계 결과 요약: 메인이 파일을 직접 읽지 않고 이 출력만 사용자에게 보여 준다.
export function summarize(dir) {
  const board = checkBoard(readText(join(dir, FILES.콘티)));
  const input = readJson(join(dir, FILES.컷입력), { 사진: [] });
  const text = readText(join(dir, FILES.콘티));
  const names = section => (text.split(new RegExp(`^## ${section}`, 'm'))[1] ?? '').split(/^## /m)[0]
    .split('\n').filter(l => /^- /.test(l)).map(l => l.slice(2).split(/[:：]/)[0].trim());
  const scenes = new Map();
  for (const c of board.cuts) {
    const s = scenes.get(c.장면) ?? { from: c.번호, to: c.번호, 초: 0, 대사: 0 };
    Object.assign(s, { to: c.번호, 초: s.초 + c.초, 대사: s.대사 + dialogue(c).length });
    scenes.set(c.장면, s);
  }
  const scriptScenes = readText(join(dir, FILES.대본)).split('\n').filter(l => /^## /.test(l)).map(l => l.slice(3).trim());
  const total = board.cuts.reduce((s, c) => s + c.초, 0);
  const person = input.사진.find(p => p.종류 === '인물');
  return [`컷 ${board.cuts.length}개 · 총 ${total}초 · 기준 사진 ${input.사진.length}장`, '', '| 장면 | 컷 | 초 | 대사 |', '|---|---|---|---|',
    ...[...scenes].map(([n, s], i) => `| ${scriptScenes[i] ?? n} | ${s.from}–${s.to} | ${s.초} | ${s.대사} |`), '',
    `배역: ${names('인물').join(', ')}`, `장소: ${names('장소').join(', ')}`, `소품: ${names('소품').join(', ') || '없음'}`,
    person ? `사진 프롬프트 예시(${person.id}): ${person.프롬프트}` : ''].join('\n').trim();
}

if (isMain(import.meta.url)) {
  const [dir, kind] = process.argv.slice(2);
  if (kind === '요약') { console.log(summarize(resolve(dir))); process.exit(0); }
  if (!dir) { console.error('사용법: node check.mjs <작품 폴더> [대본|콘티|컷입력|요약]'); process.exit(1); }
  let failed = false;
  for (const k of kind ? [kind] : ['대본', '콘티', '컷입력']) {
    const r = checkFile(resolve(dir), k);
    failed ||= r.errors.length > 0;
    console.log(`${FILES[k]}: ${r.errors.length ? `오류 ${r.errors.length}건` : '통과'}${r.summary ? ' · ' + r.summary : ''}${r.fixes.length ? ` · 자동 수정 ${r.fixes.length}건` : ''}`);
    for (const e of r.errors) console.log('  - ' + e);
  }
  process.exitCode = failed ? 1 : 0;
}
