// 영상 초안: 콘티.md를 크레딧 없이 이 PC에서 소리 나는 영상으로 만든다. page.mjs가 검수 화면을 만들 때 함께 부른다.
// 기준 사진이 있으면 그 사진을 오려 장소 위에 세우고, 없으면 콘티의 옷·머리 색을 맞춘 그림 인물을 쓴다.
// 사용법: node draft.mjs <작품 폴더> [목소리 이름=M2 이름=F5 | 목소리]
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dialogue, parseBoard } from './check.mjs';
import { FILES, isMain, readJson, readText, saveJson, sha256 } from './lib.mjs';
import { cast, installed, speak, VOICES } from './voice.mjs';

export const DRAFT = '초안.json';
const VERSION = 1, W = 540, H = 960, FPS = 24;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
function run(cmd, args, opt = {}) {
  const r = spawnSync(cmd, args, { windowsHide: true, maxBuffer: 1 << 28, ...opt });
  if (r.error || r.status !== 0) throw new Error(`${basename(cmd)} 실행 실패: ${r.error?.message ?? String(r.stderr).trim().slice(-400)}`);
  return r.stdout;
}

// `## 인물` 같은 목록을 [{ 이름, 설명 }]으로 읽는다.
const section = (t, name) => (t.split(new RegExp(`^## ${name}.*$`, 'm'))[1] ?? '').split(/^## /m)[0]
  .split('\n').map(l => l.match(/^- ([^:：]+)[:：]?\s*(.*)$/)).filter(Boolean).map(m => ({ 이름: m[1].trim(), 설명: m[2] }));

// 숏을 한 줄로 펴고 대사마다 영상 전체 기준 [시작, 끝] 초를 붙인다. 한 숏의 대사는 글자 수 비율로 나눈다.
export function timeline(text) {
  let t = 0;
  return (parseBoard(text) ?? []).flatMap(c => c.숏).map(s => {
    const 줄 = dialogue(s).map(l => ({ ...l })), all = 줄.reduce((n, l) => n + l.대사.length, 0);
    const shot = { 컷: s.컷, 숏: s.숏, 장면: Number(s.장면) || 1, 초: s.초, 구도: s.구도, 동작: s.동작, 줄, 시작: t };
    let at = t;
    for (const l of 줄) { l.시작 = at; at += s.초 * l.대사.length / all; l.끝 = at; }
    t += s.초;
    return shot;
  });
}

const MOOD = [['눈물', /눈물|젖은 눈|울/], ['놀람', /놀란|놀라|눈을 크게|눈이 커|떨리는 눈/], ['찡그림', /찌푸리|흘겨|차갑|비웃|코웃음|단호|턱을 (들|든)/], ['굳음', /굳|웃음을 잃/], ['웃음', /웃|미소/]];
function moods(action, names) {
  const out = {}; let who = null;
  for (const part of action.split(/[,，.]/)) {
    const found = names.map(n => [part.search(new RegExp(`${n}(이|가|의|는|은)`)), n]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0]);
    who = found[0]?.[1] ?? who;
    const m = MOOD.find(([, re]) => re.test(part));
    if (who && m) out[who] = m[0];
  }
  return out;
}

// 숏 하나에 누가 어디에 서는지 콘티 글에서 읽는다.
export function stage(shot, names, props) {
  const a = shot.동작;
  const lastWord = p => p.이름.split(' ').at(-1);
  const seenProps = props.filter(p => a.includes(p.이름) || (props.filter(q => lastWord(q) === lastWord(p)).length === 1 && a.includes(lastWord(p))));
  const speakers = [...new Set(shot.줄.map(l => l.화자))].filter(n => names.includes(n));
  const order = names.map(n => [a.indexOf(n), n]).filter(([i]) => i >= 0).sort((x, y) => x[0] - y[0]).map(x => x[1])
    .filter(n => speakers.includes(n) || !seenProps.some(p => new RegExp(`${n}의 ${p.이름}`).test(a)));
  const people = [...new Set([...order, ...speakers])];
  if (/클로즈업/.test(shot.구도)) {
    if (!speakers.length && (!people.length || /(손|발|양말|발판)(이|에|은|을)?\s/.test(a))) return { 종류: '물건', 사람: [], 소품: seenProps };
    return { 종류: '클로즈업', 사람: [{ 이름: speakers[0] ?? people[0], x: .5 }], 소품: seenProps };
  }
  const over = names.find(n => new RegExp(`${n}(의)? 어깨 너머`).test(a));
  if (over) {
    const main = speakers.find(n => n !== over) ?? people.find(n => n !== over);
    return { 종류: '오버숄더', 앞: over, 사람: people.filter(n => n !== over).slice(0, 2).map((n, i, l) => ({ 이름: n, x: l.length > 1 ? [.4, .8][l.indexOf(main) === i ? 0 : 1] : .6 })), 소품: seenProps };
  }
  const side = n => a.match(new RegExp(`(왼쪽|오른쪽)(?:의|에서|에)?\\s(?:(?!왼쪽|오른쪽)\\S+\\s)??${n}`))?.[1];
  const rank = n => ({ 왼쪽: 0, 오른쪽: 2 })[side(n)] ?? 1;
  let list = people.slice(0, 3).map((n, i) => ({ n, r: rank(n), i }));
  if (list.length === 2 && list[0].r === list[1].r) list.forEach((p, i) => { p.r = i; });
  list.sort((p, q) => p.r - q.r || p.i - q.i);
  const xs = { 1: [.5], 2: [.27, .73], 3: [.2, .5, .8] }[list.length] ?? [];
  return { 종류: /와이드|전신|롱/.test(shot.구도) ? '와이드' : '미디엄', 사람: list.map((p, i) => ({ 이름: p.n, x: xs[i] })), 소품: seenProps };
}

// ── 사진에서 인물 오려 내기: 단색 배경을 가장자리부터 지운다 ──
function cutout(src, out) {
  const buf = Buffer.from(run('ffmpeg', ['-v', 'error', '-i', src, '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:(iw-${W})/2:0`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']));
  // 배경은 매끈하게 변하므로, 바로 옆 배경색을 이어 가며 비슷한 곳만 지운다. 옷·머리 경계에서는 멈춘다.
  const soft = Buffer.from(run('ffmpeg', ['-v', 'error', '-i', src, '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:(iw-${W})/2:0,gblur=sigma=1`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']));
  const gone = new Uint8Array(W * H), ref = new Float32Array(W * H * 3);
  let queue = [], wall = 0;
  for (let y = 5; y < 65; y++) for (let x = 0; x < W; x++) wall += (soft[(y * W + x) * 4] - soft[(y * W + x) * 4 + 2]) / (60 * W);
  const push = (i, from) => {
    if (gone[i]) return;
    const c = [soft[i * 4], soft[i * 4 + 1], soft[i * 4 + 2]], b = from < 0 ? c : [ref[from * 3], ref[from * 3 + 1], ref[from * 3 + 2]];
    const d = c.map((v, k) => v - b[k]), mean = (d[0] + d[1] + d[2]) / 3;
    // 처음 벽 색과 색조가 다르거나(상아색 옷) 결이 거친 곳(흰머리)은 인물로 본다.
    if (from >= 0 && ((c[0] - c[2]) - wall > 9 || Math.abs(c[1] - soft[from * 4 + 1]) > 3)) return;
    if (Math.abs(mean) > 9 || Math.abs(d[0] - d[2]) > 7 || Math.max(...c) - Math.min(...c) > 32) return;
    gone[i] = 1; c.forEach((v, k) => { ref[i * 3 + k] = b[k] * .93 + v * .07; }); queue.push(i);
  };
  for (let x = 0; x < W; x++) push(x, -1);
  while (queue.length) {
    const now = queue; queue = [];
    for (const i of now) { const x = i % W; if (x > 0) push(i - 1, i); if (x < W - 1) push(i + 1, i); if (i >= W) push(i - W, i); if (i < W * (H - 1)) push(i + W, i); }
  }
  let top = H;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let n = 0, all = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; all++; n += gone[Y * W + X]; }
    const alpha = gone[y * W + x] ? 0 : Math.round(255 * Math.max(0, 1 - 1.6 * n / all));
    buf[(y * W + x) * 4 + 3] = alpha;
  }
  for (let y = 0; y < H && top === H; y++) { let n = 0; for (let x = 0; x < W; x++) n += buf[(y * W + x) * 4 + 3] > 128; if (n > 25) top = y; }
  run('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', '-', '-frames:v', '1', out], { input: buf });
  return top;
}

// ── 그림 인물 ──
const COLORS = { 아이보리: '#efe6d2', 베이지: '#d3bd98', 에메랄드: '#1f8a66', 연분홍: '#f0b9c4', 분홍: '#e58fa5', 남색: '#2c3d66', 보라: '#7d5a9c', 갈색: '#7b5638', 회색: '#7d828a', 검은: '#2a2a2e', 검정: '#2a2a2e', 흰: '#f3f3f1', 하얀: '#f3f3f1', 빨간: '#bf3038', 붉은: '#bf3038', 파란: '#3667ab', 하늘: '#8dbbe0', 초록: '#3f8054', 노란: '#e5bf47', 주황: '#dd8040' };
const colorOf = (t, d) => { const k = Object.keys(COLORS).filter(c => t.includes(c)).sort((a, b) => t.lastIndexOf(b) - t.lastIndexOf(a) || b.length - a.length)[0]; return k ? COLORS[k] : d; };
function look(p) {
  const parts = p.설명.split(/[,，]/), hair = parts.find(t => /머리|은발|백발|단발/.test(t)) ?? '';
  const wear = parts.find(t => /원피스|재킷|투피스|양복|정장|카디건|가디건|스웨터|니트|셔츠|블라우스|코트|점퍼|조끼|앞치마|한복|유니폼|가운|티셔츠/.test(t)) ?? '';
  return { 여: /여성|여자/.test(p.설명), 나이: +(p.설명.match(/(\d+)\s*(세|대)/)?.[1] ?? 40), 머리: /은발|백발/.test(hair) ? '#c9ccd0' : /희끗/.test(hair) ? '#8d9096' : colorOf(hair, '#2b2523'), 옷: colorOf(wear, '#6d7a8c'), 안경: /안경/.test(p.설명) && !/안경 없/.test(p.설명), 올림: /올림|묶/.test(hair), 긴: /어깨|긴|단발/.test(hair) };
}
function figure(p, mood, talk) {
  const l = look(p), dark = '#33251f', skin = l.나이 >= 60 ? '#e9c3a1' : '#f3cfb0';
  const brow = { 찡그림: [12, -4], 놀람: [-12, -12], 눈물: [-4, 8], 굳음: [4, 0] }[mood] ?? [0, 0];
  const eye = mood === '웃음' ? x => `<path d="M${x - 16} 292q16-18 32 0" fill="none" stroke="${dark}" stroke-width="7" stroke-linecap="round"/>` : x => `<ellipse cx="${x}" cy="290" rx="9" ry="${mood === '놀람' ? 14 : 10}" fill="${dark}"/>`;
  const mouth = talk ? `<ellipse cx="270" cy="362" rx="22" ry="17" fill="#7a2f2c"/>` : { 웃음: `<path d="M242 352q28 30 56 0"/>`, 놀람: `<ellipse cx="270" cy="360" rx="11" ry="14"/>`, 찡그림: `<path d="M246 366q24-18 48 0"/>`, 눈물: `<path d="M248 366q22-16 44 0"/>` }[mood] ?? `<path d="M248 360h44"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="100%">
${l.여 && l.긴 ? `<path d="M140 270Q130 120 270 118T400 270V${l.나이 ? 440 : 400}Q270 480 140 440Z" fill="${l.머리}"/>` : ''}${l.여 && l.올림 ? `<circle cx="270" cy="118" r="46" fill="${l.머리}"/>` : ''}
<path d="M20 ${H}V640Q30 500 190 470H350Q510 500 520 640V${H}Z" fill="${l.옷}" stroke="#0003" stroke-width="4"/><path d="M225 380V480Q270 530 315 480V380Z" fill="${skin}"/><path d="M225 420q45 40 90 0v18q-45 40-90 0z" fill="#0002"/>
<ellipse cx="270" cy="290" rx="108" ry="130" fill="${skin}"/><path d="${l.여 ? 'M158 300Q140 140 270 136T382 300Q372 226 312 206Q230 236 158 300Z' : 'M160 270Q150 145 270 140T380 270Q368 210 270 206T160 270Z'}" fill="${l.머리}"/>
${[[222, 1], [318, -1]].map(([x, s]) => `<path d="M${x - 22} ${256 + (s > 0 ? brow[1] : brow[0])}L${x + 22} ${256 + (s > 0 ? brow[0] : brow[1])}" stroke="${l.머리 === '#c9ccd0' ? '#999' : l.머리}" stroke-width="9" stroke-linecap="round"/>${eye(x)}`).join('')}
${l.안경 ? `<g fill="none" stroke="#222" stroke-width="6"><rect x="190" y="268" width="64" height="46" rx="12"/><rect x="286" y="268" width="64" height="46" rx="12"/><path d="M254 288h32"/></g>` : ''}${l.나이 >= 60 ? `<path d="M206 330q-6 18 6 34M334 330q6 18-6 34" fill="none" stroke="#0003" stroke-width="5"/>` : ''}${mood === '눈물' ? '<path d="M222 306q-14 26 0 34q14-8 0-34zM318 306q-14 26 0 34q14-8 0-34z" fill="#6bb7ee"/>' : ''}
<g fill="${mood === '놀람' && !talk ? '#7a2f2c' : 'none'}" stroke="#7a2f2c" stroke-width="7" stroke-linecap="round">${mouth}</g></svg>`;
}

const CSS = `*{box-sizing:border-box}body{margin:0;background:#000;font-family:"Malgun Gothic","Apple SD Gothic Neo","Noto Sans CJK KR",sans-serif;word-break:keep-all}
.f{position:absolute;width:${W}px;height:${H}px;overflow:hidden;background:#cfc6bb}.bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.p{position:absolute;width:${W}px;height:${H}px;transform-origin:0 0}.p img{width:100%;height:100%;display:block}.back{filter:brightness(.18) blur(5px)}.quiet{filter:brightness(.86)}
.top{position:absolute;inset:0 0 auto;padding:14px 18px 15px;background:#000b;color:#fff;font-size:20px;line-height:1.4}.top b{color:#ffe45c;margin-right:8px}
.sub{position:absolute;left:22px;right:22px;bottom:92px;text-align:center;color:#fff;font-weight:700;font-size:35px;line-height:1.35;text-shadow:0 0 6px #000,0 0 6px #000,0 3px 8px #000}.sub i{display:block;font-style:normal;font-size:22px;color:#ffe45c}
.tag{position:absolute;transform:translateX(-50%);background:#fff;color:#222;font-size:19px;font-weight:700;border-radius:99px;padding:3px 13px;white-space:nowrap}
.prop{position:absolute;right:14px;top:122px;display:flex;gap:8px}.prop div{background:#fff;padding:5px;border-radius:8px;text-align:center;font-size:16px;font-weight:700;color:#222}.prop img{display:block;width:84px;height:88px;object-fit:cover;border-radius:5px;margin-bottom:3px}
.card{position:absolute;inset:300px 50px auto;background:#fff;color:#222;border-radius:18px;padding:36px 30px;font-size:31px;font-weight:700;line-height:1.5;text-align:center}`;

function frame(shot, st, line, talk, ctx) {
  const { photos, people, place, night } = ctx, mood = moods(shot.동작, people.map(p => p.이름));
  const scaleOf = { 클로즈업: 1.4, 미디엄: { 1: 1, 2: .74, 3: .6 }[st.사람.length] ?? .6, 와이드: { 1: .62, 2: .55, 3: .46 }[st.사람.length] ?? .5, 오버숄더: st.사람.length > 1 ? .7 : .88 }[st.종류] ?? 1;
  const draw = (n, x, k, cls = '', tag = true) => {
    const p = people.find(q => q.이름 === n); if (!p) return '';
    const head = (photos.get(n)?.top ?? 118) * k, want = st.종류 === '클로즈업' ? 190 : st.종류 === '오버숄더' && !tag ? 420 : 250;
    let y = Math.max(want - head, H - H * k); if (tag && talk && line?.화자 === n) y += 7;
    const m = mood[n];
    return `<div class="p ${cls}" style="left:${x * W - W * k / 2}px;top:${y}px;transform:scale(${k})">${photos.has(n) ? `<img src="${photos.get(n).url}">` : figure(p, m, talk && line?.화자 === n)}</div>` + (tag ? `<div class="tag" style="left:${Math.min(.84, Math.max(.16, x)) * W}px;top:${Math.min(690, y + (st.종류 === '클로즈업' ? 700 : 560 * k))}px">${esc(n)}${m ? ` · ${m}` : ''}</div>` : '');
  };
  const bg = place.url ? `<img class="bg" src="${place.url}" style="filter:${st.종류 === '클로즈업' ? 'blur(7px) ' : ''}brightness(${night ? .6 : .9})">`
    : `<svg class="bg" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${night ? '#4c536b' : '#e6dccd'}"/><path d="M0 720L120 600H420L540 720V${H}H0Z" fill="${night ? '#393b4a' : '#c4ae93'}"/><path d="M120 0V600M420 0V600M120 600H420M0 720L120 600M540 720L420 600" stroke="#0003" stroke-width="3" fill="none"/><text x="270" y="190" text-anchor="middle" font-size="24" fill="${night ? '#fff9' : '#0007'}">${esc(place.이름)}</text></svg>`;
  const speaking = line && st.사람.some(p => p.이름 === line.화자);
  const sorted = [...st.사람].sort((a, b) => (a.이름 === line?.화자) - (b.이름 === line?.화자));
  let body = sorted.map(p => draw(p.이름, p.x, scaleOf, speaking && p.이름 !== line.화자 ? 'quiet' : '')).join('');
  if (st.앞) body += draw(st.앞, .02, 1.05, 'back', false);
  const props = st.소품.map(p => ({ ...p, url: photos.get(p.이름.replace(/\s/g, ''))?.url }));
  if (st.종류 === '물건') { const p = props.find(q => q.url); body = p ? `<img class="bg" src="${p.url}">` : `<div class="card">${esc(shot.동작)}</div>`; }
  const inset = st.종류 === '물건' ? '' : `<div class="prop">${props.map(p => `<div>${p.url ? `<img src="${p.url}">` : ''}${esc(p.이름)}</div>`).join('')}</div>`;
  return `${bg}${body}${inset}<div class="top"><b>컷 ${shot.컷}-${shot.숏} ${esc(shot.구도)}</b>${esc(shot.동작)}</div>${line ? `<div class="sub">${speaking ? '' : `<i>${esc(line.화자)}</i>`}${esc(line.대사)}</div>` : ''}`;
}

// 대사 소리를 만들고 자리에 맞춘다. 앞뒤 무음을 자르고, 그래도 길면 조금 빠르게 한다.
async function sound(lines, people, voices, tmp) {
  const who = n => { const p = people.find(q => q.이름 === n); return p ? look(p) : { 여: true, 나이: 40 }; };
  const jobs = lines.map((l, i) => ({ 대사: l.대사, 목소리: voices[l.화자] ?? 'F1', 자리: l.끝 - l.시작 - .1, 느림: who(l.화자).나이 >= 65, 파일: join(tmp, `v${i}.wav`) }));
  const kind = await speak(jobs, tmp);
  if (kind === '없음') { for (const l of lines) l.길이 = (l.끝 - l.시작) * .8; return kind; }
  const seconds = f => +run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]);
  const side = 'silenceremove=start_periods=1:start_threshold=-45dB,areverse';
  lines.forEach((l, i) => {
    const w = who(l.화자), mid = join(tmp, `w${i}.wav`);
    const pitch = kind !== '기본 음성' ? 1 : w.여 ? (w.나이 >= 75 ? .86 : w.나이 >= 50 ? .93 : 1.06) : (w.나이 >= 60 ? .68 : w.나이 >= 45 ? .72 : .77);
    run('ffmpeg', ['-v', 'error', '-y', '-i', jobs[i].파일, '-af', `${side},${side},aresample=48000${pitch === 1 ? '' : `,asetrate=${Math.round(48000 * pitch)},aresample=48000,atempo=${(1 / pitch).toFixed(4)}`}`, '-ac', '1', mid]);
    const speed = Math.min(2, Math.max(1, seconds(mid) / (l.끝 - l.시작 - .15)));
    l.소리 = mid;
    if (speed > 1) { l.소리 = join(tmp, `x${i}.wav`); run('ffmpeg', ['-v', 'error', '-y', '-i', mid, '-af', `atempo=${speed.toFixed(4)}`, l.소리]); }
    l.길이 = seconds(l.소리);
  });
  return kind;
}

const browser = () => [process.env.DRAMA_BROWSER, ...['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'].flatMap(k => process.env[k] ? ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].map(f => join(process.env[k], f)) : []),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(f => f && existsSync(f));

const photoFile = (dir, name) => join(dir, `images/영상참조/${name.replace(/\s/g, '')}.png`);
const parts = text => ['인물', '장소', '소품'].map(k => section(text, k));
// 콘티·대본·사진·목소리가 그대로면 다시 만들지 않는다.
export function signature(dir, text, voices) {
  const photos = parts(text).flat().map(x => photoFile(dir, x.이름)).filter(existsSync).map(f => [basename(f), statSync(f).size, statSync(f).mtimeMs]);
  const script = existsSync(join(dir, FILES.대본)) ? readText(join(dir, FILES.대본)) : '';
  return sha256(JSON.stringify([VERSION, text, script, photos, voices, installed()]));
}
export const castOf = (dir, text) => cast(parts(text)[0].map(p => ({ 이름: p.이름, ...look(p) })), readJson(join(dir, DRAFT), {}).정한목소리);

// 지금 콘티에 맞는 초안이 있으면 그 정보를 돌려준다. 콘티가 바뀐 뒤의 옛 초안은 쓰지 않는다.
export function currentDraft(dir, out) {
  const d = readJson(join(dir, DRAFT), {});
  if (!d.서명 || !existsSync(join(dir, FILES.콘티)) || !existsSync(join(out, 'draft.mp4'))) return null;
  const text = readText(join(dir, FILES.콘티));
  return d.서명 === signature(dir, text, castOf(dir, text)) && d.숏.every(s => existsSync(join(out, s.그림))) ? d : null;
}

export async function makeDraft(dir, out) {
  const ready = currentDraft(dir, out);
  if (ready) return ready;
  const ratio = readJson(join(dir, FILES.진행), {}).설정?.비율;
  if (ratio && ratio !== '9:16') throw new Error('영상 초안은 세로 9:16만 만듭니다.');
  const text = readText(join(dir, FILES.콘티)), shots = timeline(text), [people, places, props] = parts(text);
  if (!shots.length) throw new Error('콘티에 숏이 없습니다.');
  const app = browser();
  if (!app) throw new Error('화면을 그릴 Edge나 Chrome이 없습니다.');
  const heads = existsSync(join(dir, FILES.대본)) ? [...readText(join(dir, FILES.대본)).matchAll(/^## (.+)$/gm)].map(m => m[1]) : [];
  const voices = castOf(dir, text), lines = shots.flatMap(s => s.줄), total = shots.at(-1).시작 + shots.at(-1).초;
  mkdirSync(out, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'drama-draft-'));
  try {
    const photos = new Map(), key = n => n.replace(/\s/g, '');
    [...people, ...places, ...props].forEach((x, i) => {
      const file = photoFile(dir, x.이름), isPerson = people.includes(x), img = join(tmp, `p${i}.${isPerson ? 'png' : 'jpg'}`);
      if (!existsSync(file)) return;
      const top = isPerson ? cutout(file, img) : (run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', `scale=${W}:-2`, '-frames:v', '1', img]), 0);
      photos.set(isPerson ? x.이름 : key(x.이름), { url: pathToFileURL(img).href, top });
    });
    let place = places[0]?.이름 ?? '', night = false;
    const scenes = heads.map(h => {
      place = places.find(q => h.includes(q.이름))?.이름 ?? place;
      if (/밤|새벽/.test(h)) night = true; else if (/낮|아침|오전|오후|저녁/.test(h) && !/이어서/.test(h)) night = false;
      return { 이름: place, night };
    });
    const kind = await sound(lines, people, voices, tmp);

    // 숏·대사마다 가만히 있는 그림과 말하는 그림 두 장을 만들어 번갈아 보여 준다.
    const frames = [], play = [];
    for (const s of shots) {
      const st = stage(s, people.map(p => p.이름), props), sc = scenes[s.장면 - 1] ?? { 이름: place, night: false };
      const ctx = { photos, people, place: { 이름: sc.이름, url: photos.get(key(sc.이름))?.url }, night: sc.night };
      s.첫그림 = frames.length;
      for (const l of s.줄.length ? s.줄 : [null]) {
        const rest = frames.push(frame(s, st, l, false, ctx)) - 1;
        const from = Math.round((l?.시작 ?? s.시작) * FPS), to = Math.round((l?.끝 ?? s.시작 + s.초) * FPS);
        if (!l) { play.push([rest, to - from]); continue; }
        const talk = frames.push(frame(s, st, l, true, ctx)) - 1, spoken = Math.min(to - from, Math.round((l.길이 + .12) * FPS));
        for (let f = 0; f < spoken; f += 4) play.push([(f / 4) % 2 ? talk : rest, Math.min(4, spoken - f)]);
        if (to - from > spoken) play.push([rest, to - from - spoken]);
      }
    }
    const COL = 5, ROW = 4, PER = COL * ROW;
    for (let k = 0; k * PER < frames.length; k++) {
      const html = join(tmp, `s${k}.html`), png = join(tmp, `s${k}.png`), part = frames.slice(k * PER, (k + 1) * PER);
      writeFileSync(html, `<!DOCTYPE html><meta charset="utf-8"><style>${CSS}</style>${part.map((f, i) => `<div class="f" style="left:${i % COL * W}px;top:${Math.floor(i / COL) * H}px">${f}</div>`).join('')}`);
      run(app, ['--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=1', '--allow-file-access-from-files', `--user-data-dir=${join(tmp, 'browser')}`, `--window-size=${COL * W},${ROW * H}`, `--screenshot=${png}`, pathToFileURL(html).href], { timeout: 90000 });
      if (!existsSync(png)) throw new Error('초안 그림을 그리지 못했습니다.');
      run('ffmpeg', ['-v', 'error', '-y', '-i', png, '-filter_complex', `[0]split=${part.length}${part.map((_, i) => `[a${i}]`).join('')};` + part.map((_, i) => `[a${i}]crop=${W}:${H}:${i % COL * W}:${Math.floor(i / COL) * H}[b${i}]`).join(';'), ...part.flatMap((_, i) => ['-map', `[b${i}]`, '-frames:v', '1', join(tmp, `f${k * PER + i}.png`)])]);
    }
    writeFileSync(join(tmp, 'list.txt'), 'ffconcat version 1.0\n' + play.map(([f, n]) => `file f${f}.png\nduration ${(n / FPS).toFixed(6)}`).join('\n') + `\nfile f${play.at(-1)[0]}.png\n`);
    const heard = lines.filter(l => l.소리);
    const audio = heard.length ? heard.map((l, i) => `[${i + 1}]adelay=${Math.round(l.시작 * 1000 + 60)}[d${i}]`).join(';') + `;${heard.map((_, i) => `[d${i}]`).join('')}amix=inputs=${heard.length}:normalize=0,apad,atrim=0:${total},loudnorm=I=-16:TP=-1.5,aresample=48000[a]` : `anullsrc=r=48000:cl=mono,atrim=0:${total}[a]`;
    run('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(tmp, 'list.txt'), ...heard.flatMap(l => ['-i', l.소리]), '-filter_complex', audio, '-map', '0:v', '-map', '[a]', '-r', String(FPS), '-t', String(total), '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-crf', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', join(tmp, 'draft.mp4')]);
    for (const f of readdirSync(out)) if (/^(draft\.mp4|s\d+\.jpg)$/.test(f)) rmSync(join(out, f));
    shots.forEach((s, i) => { s.그림 = `s${i + 1}.jpg`; });
    run('ffmpeg', ['-v', 'error', '-y', ...shots.flatMap(s => ['-i', join(tmp, `f${s.첫그림}.png`)]), ...shots.flatMap((s, i) => ['-map', `${i}:v`, '-vf', 'scale=300:-2', '-q:v', '5', '-frames:v', '1', '-update', '1', join(out, s.그림)])]);
    copyFileSync(join(tmp, 'draft.mp4'), join(out, 'draft.mp4'));
    const info = { ...(readJson(join(dir, DRAFT), {}).정한목소리 ? { 정한목소리: readJson(join(dir, DRAFT)).정한목소리 } : {}), 서명: signature(dir, text, voices), 초: total, 인물: people.some(p => photos.has(p.이름)) ? '기준 사진' : '그림', 소리: kind,
      목소리: voices, 숏: shots.map(s => ({ 컷: s.컷, 숏: s.숏, 시작: s.시작, 끝: s.시작 + s.초, 그림: s.그림 })) };
    saveJson(join(dir, DRAFT), info);
    return info;
  } finally { try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 브라우저가 잠시 잡고 있으면 임시 폴더만 남는다. */ } }
}

export function setVoices(dir, pairs) {
  const names = parts(readText(join(dir, FILES.콘티)))[0].map(p => p.이름), d = readJson(join(dir, DRAFT), {});
  const picked = { ...d.정한목소리 };
  for (const pair of pairs) {
    const [name, voice] = pair.split('=');
    if (!names.includes(name)) throw new Error(`콘티에 없는 인물입니다: ${name} (${names.join(', ')})`);
    if (!VOICES.includes(voice)) throw new Error(`목소리는 ${VOICES.join(', ')} 중에서 고르세요.`);
    picked[name] = voice;
  }
  saveJson(join(dir, DRAFT), { ...d, 정한목소리: picked });
}

export const describe = d => `영상 초안 ${d.초}초 (${d.인물 === '그림' ? '그림 인물' : '기준 사진'}, ${d.소리 === 'Supertonic 3' ? '목소리 ' + Object.entries(d.목소리).map(e => e.join('=')).join(' ') : d.소리 === '없음' ? '소리 없음' : '운영체제 기본 음성'}). 크레딧 0`
  + (d.소리 === 'Supertonic 3' ? '' : '\n더 자연스러운 목소리는 사용자가 원하면 `voice.mjs --받기`(약 400MB, 처음 한 번)로 받습니다.');

if (isMain(import.meta.url)) try {
  const [target, what, ...pairs] = process.argv.slice(2);
  if (!target || (what && what !== '목소리')) throw new Error('사용법: node draft.mjs <작품 폴더> [목소리 <이름>=<목소리> …]');
  const dir = resolve(target);
  if (!existsSync(join(dir, FILES.콘티))) throw new Error('콘티.md가 없습니다.');
  if (what) setVoices(dir, pairs);
  console.log(describe(await makeDraft(dir, join(dir, '검수화면'))) + '\n' + join(dir, '검수화면', 'draft.mp4'));
} catch (error) { console.error(error.message); process.exitCode = 1; }
