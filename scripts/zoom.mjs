// 화면 확대: 합본을 5~8초 구간으로 나누고, 말하는 사람 얼굴 쪽으로 살짝 확대해 덜 지루하게 한다. 크레딧은 들지 않는다.
// 사용법: node zoom.mjs <작품 폴더> 시트                      얼굴 위치를 찍을 장면 모음과 칸 목록을 만든다
//        node zoom.mjs <작품 폴더> 얼굴 1=0.35,0.30 2=없음 3=0.5,0.4,약하게   확대를 넣어 완성본을 바꾼다
//        node zoom.mjs <작품 폴더> 다시                      자막.srt·자막글꼴을 바꾼 뒤 지금 확대 그대로 완성본을 다시 만든다
//        node zoom.mjs <작품 폴더> 빼기                      확대 없는 완성본으로 되돌린다
// 확대는 자막 전 합본에 넣고 자막은 그 뒤에 입힌다. 자막 크기와 높이는 그대로다.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dialogue } from './check.mjs';
import { editFinal } from './edit-final.mjs';
import { probe } from './join-clips.mjs';
import { clipFile, FILES, finalName, finalTitle, isMain, readJson, saveJson } from './lib.mjs';

export const FPS = 24;
const MIN = 5 * FPS, MAX = 8 * FPS, TURN = Math.round(2.5 * FPS); // 구간 5~8초. 말하는 사람이 바뀌면 2.5초부터 새 구간(짧게 주고받을 때는 화면을 옮기지 않는다).
const STRONG = 1.12, SOFT = 1.04, IDLE = 1.02, PUSH = 1.01; // 화자 확대, 이미 가까운 얼굴, 대사 없는 구간, 확대 뒤 천천히 더 다가가는 정도
const GLIDE = 20, HOLD = 8; // 확대되는 데 걸리는 프레임, 장면이 바뀐 뒤 전체 화면을 보여 주는 프레임
const CELLS = 8; // 모음 한 장의 칸 수
const PLAIN = '합본-자막전.mp4', STATE = '확대.json';

// 장면이 바뀌는 프레임 번호(새 화면의 첫 프레임)
function sceneFrames(file) {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-i', file, '-map', '0:v:0', '-vf', "select='gt(scene,0.25)',showinfo", '-an', '-f', 'null', '-'],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error('합본의 장면 전환을 읽을 수 없습니다.');
  return [...run.stderr.matchAll(/pts_time:([\d.]+)/g)].map(m => Math.round(Number(m[1]) * FPS));
}

export function srtTimes(srt) {
  const sec = s => { const [h, m, r] = s.trim().split(':'); return h * 3600 + m * 60 + Number(r.replace(',', '.')); };
  return srt.split(/\r?\n/).filter(l => l.includes('-->')).map(l => l.split('-->').map(sec));
}

// 화면 전환 프레임(shots)과 대사 [{화자, 시작, 끝}](초)로 편집 구간을 나눈다. 한 구간은 화면 전환을 넘지 않는다.
export function segments(shots, lines, total) {
  const edges = [...new Set([0, ...shots.filter(f => f > 0 && f < total), total])].sort((a, b) => a - b);
  const talk = lines.map(l => ({ ...l, a: Math.round(l.시작 * FPS), b: Math.round(l.끝 * FPS) }));
  const out = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const from = edges[i], to = edges[i + 1], cuts = [from];
    let who = null;
    for (const l of talk) {
      if (l.b <= from || l.a >= to) continue;
      const need = who !== null && l.화자 !== who ? TURN : MIN;
      if (l.a - cuts.at(-1) >= need && to - l.a >= TURN) cuts.push(l.a);
      who = l.화자;
    }
    cuts.push(to);
    for (let k = 0; k + 1 < cuts.length; k++) {
      const len = cuts[k + 1] - cuts[k], parts = Math.ceil(len / MAX);
      for (let j = 0; j < parts; j++) {
        const a = cuts[k] + Math.round(len * j / parts), b = cuts[k] + Math.round(len * (j + 1) / parts);
        const best = talk.map(l => ({ l, o: Math.min(b, l.b) - Math.max(a, l.a) })).sort((x, y) => y.o - x.o)[0];
        const line = best?.o >= FPS / 2 ? best.l : null;
        out.push({ 시작: a, 끝: b, 새화면: a === from, 화자: line?.화자 ?? null, 대사: line?.대사 ?? '' });
      }
    }
  }
  // 같은 화면에서 같은 사람이 이어 말하면 확대와 전체 화면을 번갈아 쓴다. 2.5초보다 짧은 구간은 확대하지 않는다.
  let prev = null;
  return out.map(s => {
    const again = !s.새화면 && prev?.화자 === s.화자 && prev?.확대;
    prev = { ...s, 확대: s.화자 !== null && s.끝 - s.시작 >= TURN && !again };
    return prev;
  });
}

// 확대 배율 z와 얼굴 중심(0~1)으로 보일 영역 [왼쪽, 위, 오른쪽, 아래](0~1)을 정한다. 얼굴은 화면 위쪽 40% 높이에 둔다.
export function view(z, [x, y] = [0.5, 0.4]) {
  const size = 1 / z, clamp = v => Math.min(1 - size, Math.max(0, v));
  const l = clamp(x - size / 2), t = clamp(y - size * 0.4);
  return [l, t, l + size, t + size];
}

// 구간을 [프레임, 보일 영역, 바로 바뀜] 점으로 펼친다.
export function keyframes(list) {
  const keys = [];
  let last = view(1);
  for (const s of list) {
    const len = s.끝 - s.시작, face = s.확대 && s.얼굴 ? s.얼굴 : undefined;
    const zoom = face ? (s.약하게 ? SOFT : STRONG) : 1;
    const slow = len < TURN ? 1 : face ? PUSH : IDLE;
    let at = s.시작;
    if (s.새화면) {
      last = view(1);
      keys.push([at, last, true]);
      if (face) at += Math.min(HOLD, len >> 2);
    }
    const start = view(zoom, face);
    if (start.some((v, i) => Math.abs(v - last[i]) > 1e-6)) {
      keys.push([at, last]);
      at += Math.min(GLIDE, len >> 1);
      keys.push([at, start]);
    }
    last = view(zoom * slow, face);
    keys.push([s.끝 - 1, last]);
  }
  return keys;
}

// 점을 잇는 ffmpeg perspective 필터. on은 1부터 세므로 프레임 번호에 1을 더해 맞춘다.
export function zoomFilter(list) {
  const keys = keyframes(list), num = v => String(Math.round(v * 1e5) / 1e5);
  const curve = (i, size) => {
    let text = num(keys[0][1][i]);
    for (let k = 1; k < keys.length; k++) {
      const [f0, a] = keys[k - 1], [f1, b, jump] = keys[k], d = b[i] - a[i];
      if (Math.abs(d) < 1e-5) continue;
      text += `${d < 0 ? '-' : '+'}${num(Math.abs(d))}*` + (jump || f1 <= f0 ? `gte(on,${f1 + 1})` : `clip((on-${f0 + 1})/${f1 - f0},0,1)`);
    }
    return `'${size}*(${text})'`;
  };
  const l = curve(0, 'W'), t = curve(1, 'H'), r = curve(2, 'W'), b = curve(3, 'H');
  return `perspective=x0=${l}:y0=${t}:x1=${r}:y1=${t}:x2=${l}:y2=${b}:x3=${r}:y3=${b}:sense=source:eval=frame:interpolation=cubic`;
}

function load(dir) {
  const plain = join(dir, PLAIN);
  if (!existsSync(plain)) throw new Error('자막 전 합본이 없습니다. 먼저 합본하세요.');
  const input = readJson(join(dir, FILES.컷입력));
  return { plain, input, cuts: input.컷 };
}

export function sheet(dir) {
  const { plain, input, cuts } = load(dir);
  const total = Math.round(probe(plain).duration * FPS);
  const srt = join(dir, '자막.srt'), times = existsSync(srt) ? srtTimes(readFileSync(srt, 'utf8')) : [];
  const said = cuts.flatMap(c => dialogue(c));
  if (times.length !== said.length) throw new Error('자막.srt의 줄 수가 컷입력.json의 대사와 다릅니다. 다시 합본하세요.');
  const lines = said.map((l, i) => ({ ...l, 시작: times[i][0], 끝: times[i][1] }));
  // 비슷한 화면이 이어져 전환이 잡히지 않은 컷 경계도 화면 전환으로 넣는다.
  const shots = sceneFrames(plain);
  let at = 0;
  for (const c of cuts.slice(0, -1)) {
    at += probe(join(dir, clipFile(c.번호))).duration;
    const f = Math.round(at * FPS);
    if (!shots.some(s => Math.abs(s - f) <= 3)) shots.push(f);
  }
  const list = segments(shots, lines, total), cells = list.filter(s => s.확대);
  cells.forEach((s, i) => { s.칸 = i + 1; });
  const out = join(dir, 'images', '확대'), files = [];
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (let i = 0; i < cells.length; i += CELLS) {
    const part = cells.slice(i, i + CELLS), name = `모음-${i / CELLS + 1}.jpg`;
    const pick = part.map(s => `eq(n,${Math.floor((s.시작 + s.끝) / 2)})`).join('+');
    const run = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-i', plain, '-map', '0:v:0', '-vf',
      `select='${pick}',scale=190:380:force_original_aspect_ratio=decrease:force_divisible_by=2,drawgrid=w=iw/4:h=ih/4:t=1:c=white@0.5,`
      + `tile=4x${Math.ceil(part.length / 4)}:padding=4:color=white`, '-frames:v', '1', '-q:v', '3', join(out, name)], { encoding: 'utf8', windowsHide: true });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error('장면 모음을 만들 수 없습니다: ' + run.stderr.trim().split(/\r?\n/).at(-1));
    files.push('images/확대/' + name);
  }
  saveJson(join(dir, STATE), { 상태: cells.length ? '대기' : '건너뜀', 구간: list });
  if (!cells.length) return '확대할 대사 구간이 없습니다. 완성본은 그대로입니다.';
  const people = [...new Set(cells.map(s => s.화자))]
    .map(w => `- ${w}: ${(input.사진?.find(p => p.id === w)?.프롬프트 ?? '컷입력.json 참고').slice(0, 60)}`);
  return [`장면 모음: ${files.join(', ')} (한 장에 ${CELLS}칸, 왼쪽부터 오른쪽으로, 위에서 아래로)`, '화자', ...people, '칸',
    ...cells.map(s => `${s.칸}. ${s.화자} “${s.대사}”`),
    '모음을 한 번 보고 칸마다 말하는 사람의 얼굴 중심을 그 칸의 가로,세로 비율(0~1, 격자 한 칸 0.25)로 적으세요. 얼굴이 이미 화면을 채우면 뒤에 ,약하게. 그 사람이 안 보이면 없음.',
    '예: zoom.mjs <작품 폴더> 얼굴 1=0.35,0.30 2=0.5,0.4,약하게 3=없음'].join('\n');
}

export function parseFaces(args, count) {
  const faces = new Map();
  for (const arg of args) {
    const m = arg.match(/^(\d+)=(?:없음|(\d*\.?\d+),(\d*\.?\d+)(,약하게)?)$/);
    if (!m || +m[1] < 1 || +m[1] > count || +(m[2] ?? 0) > 1 || +(m[3] ?? 0) > 1) throw new Error(`얼굴 위치를 확인하세요: ${arg} (예: 1=0.35,0.30 또는 2=없음, 값은 0~1)`);
    faces.set(+m[1], m[2] === undefined ? null : { 얼굴: [+m[2], +m[3]], 약하게: Boolean(m[4]) });
  }
  const lacking = Array.from({ length: count }, (_, i) => i + 1).filter(k => !faces.has(k));
  if (lacking.length) throw new Error('빠진 칸: ' + lacking.join(','));
  return faces;
}

// 자막 전 합본에서 완성본을 다시 만든다. 이름은 이미 있는 완성본을 따른다.
function render(dir, zoom) {
  const { plain } = load(dir);
  const suffix = '_' + finalTitle(dir) + '.mp4', time = f => statSync(join(dir, f)).mtimeMs;
  const name = readdirSync(dir).filter(f => /^\d{6}_/.test(f) && f.slice(6) === suffix).sort((a, b) => time(b) - time(a))[0] ?? finalName(dir);
  const srt = join(dir, '자막.srt'), setting = readJson(join(dir, FILES.진행), {}).설정, captions = setting?.자막 !== false;
  const temp = mkdtempSync(join(dir, '.zoom-'));
  try {
    const out = join(temp, '완성본.mp4');
    editFinal(plain, out, { zoom, font: setting?.자막글꼴, subtitles: captions && existsSync(srt) && readFileSync(srt, 'utf8').trim() ? srt : undefined });
    renameSync(out, join(dir, name));
  } finally { rmSync(temp, { recursive: true, force: true }); }
  return name;
}

export function apply(dir, args) {
  const file = join(dir, STATE), state = readJson(file, null);
  if (!state?.구간) throw new Error('먼저 zoom.mjs <작품 폴더> 시트를 실행하세요.');
  const faces = parseFaces(args, state.구간.filter(s => s.칸).length);
  const list = state.구간.map(({ 얼굴, 약하게, ...s }) => ({ ...s, ...faces.get(s.칸) }));
  const name = render(dir, zoomFilter(list));
  saveJson(file, { 상태: '완료', 구간: list });
  return `${name}에 화면 확대를 넣었습니다(구간 ${list.length}개, 화자 확대 ${list.filter(s => s.얼굴).length}개). 이어서 finish.mjs로 음량을 맞추세요.`;
}

// 자막 글자나 폰트만 바꿀 때: 확대는 그대로 두고 자막을 다시 입힌다.
export function again(dir) {
  const state = readJson(join(dir, STATE), {});
  if (state.상태 === '대기') throw new Error('화면 확대가 아직 끝나지 않았습니다. next.mjs를 따르면 바뀐 자막이 함께 들어갑니다.');
  const name = render(dir, state.상태 === '완료' ? zoomFilter(state.구간) : undefined);
  return `${name}의 자막을 다시 입혔습니다. 이어서 finish.mjs를 쓰던 옵션 그대로 실행하세요.`;
}

export function remove(dir) {
  const name = render(dir);
  saveJson(join(dir, STATE), { ...readJson(join(dir, STATE), {}), 상태: '건너뜀' });
  return `${name}에서 화면 확대를 뺐습니다. 이어서 finish.mjs로 음량을 맞추세요.`;
}

if (isMain(import.meta.url)) {
  const [target, command, ...rest] = process.argv.slice(2), dir = target && resolve(target);
  try {
    if (!dir || !['시트', '얼굴', '다시', '빼기'].includes(command)) throw new Error('사용법: node zoom.mjs <작품 폴더> 시트 | 얼굴 1=0.35,0.30 2=없음 … | 다시 | 빼기');
    console.log(command === '시트' ? sheet(dir) : command === '얼굴' ? apply(dir, rest) : command === '다시' ? again(dir) : remove(dir));
  } catch (error) {
    // 장면 모음을 못 만들면 확대 없이 완성으로 넘어간다.
    if (command === '시트' && existsSync(join(dir, STATE))) {
      saveJson(join(dir, STATE), { 상태: '건너뜀', 이유: error.message });
      console.error('화면 확대를 건너뜁니다. 완성본은 그대로입니다.');
    }
    console.error(error.message);
    process.exitCode = 1;
  }
}
