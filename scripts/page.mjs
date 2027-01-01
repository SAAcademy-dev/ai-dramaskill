// 검수 화면: 영상 초안·대본·콘티·기준 사진을 한 페이지로 모아 <작품 폴더>/검수화면/index.html을 만든다. 아티팩트로 게시해 사용자가 검수한다.
// 사용법: node page.mjs <작품 폴더> [--한파일] [--초안없음]   또는   node page.mjs <drama-script 대본.md>
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { dialogue, parseBoard } from './check.mjs';
import { currentDraft, describe, makeDraft } from './draft.mjs';
import { FILES, finalTitle, isMain, readJson, readText, sha256 } from './lib.mjs';
import { parseScripts } from './script-check.mjs';

export const PAGE_DIR = '검수화면';
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// 대본.md → { 머리: [글], 장면: [{ 이름, 줄: [{ 화자, 대사 } | { 지문 }] }] }. 알 수 없는 줄도 버리지 않고 지문으로 보여 준다.
export function scriptScenes(text) {
  const out = { 머리: [], 장면: [] };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || /^# /.test(line)) continue;
    if (/^## /.test(line)) { out.장면.push({ 이름: line.slice(3).trim(), 줄: [] }); continue; }
    const scene = out.장면.at(-1);
    if (!scene) { out.머리.push(line.replace(/^>\s*/, '')); continue; }
    const m = line.match(/^([^:：(\-#\s][^:：]{0,19})[:：]\s*(.+)$/);
    scene.줄.push(!m ? { 지문: line } : m[1] === '지문' ? { 지문: m[2] } : { 화자: m[1].trim(), 대사: m[2] });
  }
  return out;
}

// 메모 칸의 id에 내용 해시를 넣어, 내용이 바뀐 항목의 지난 메모는 다시 나타나지 않게 한다.
const memo = (label, content) => `<label class="memo"><span>고칠 점</span><textarea id="m-${sha256(label + JSON.stringify(content)).slice(0, 12)}" data-name="${esc(label)}" rows="1" placeholder="${esc(label)}에서 바꿀 점"></textarea></label>`;
const lineHtml = l => l.지문 ? `<p class="act">${esc(l.지문)}</p>` : `<p class="say"><b>${esc(l.화자)}</b><span>${esc(l.대사)}</span></p>`;

const changed = '<mark>이번에 고침</mark>';
function scriptHtml(script, before) {
  const old = before && new Set(before.장면.map(s => JSON.stringify(s)));
  const talk = script.장면.flatMap(s => s.줄).filter(l => l.대사).length;
  return `<section id="script"><h2>대본</h2><p class="sum">장면 ${script.장면.length}개, 대사 ${talk}줄</p>${script.머리.map(t => `<p class="lead">${esc(t)}</p>`).join('')}
${script.장면.map((s, i) => `<article><h3>${esc(/^장면/.test(s.이름) ? s.이름 : `장면 ${i + 1} · ${s.이름}`)}${old && !old.has(JSON.stringify(s)) ? ' ' + changed : ''}</h3>${s.줄.map(lineHtml).join('')}${memo(`대본 장면 ${i + 1}`, s)}</article>`).join('\n')}</section>`;
}

// 콘티.md의 `## 인물`·`## 장소`·`## 소품` 목록
const notes = (text, name) => (text.split(new RegExp(`^## ${name}.*$`, 'm'))[1] ?? '').split(/^## /m)[0].split('\n').filter(l => /^- /.test(l)).map(l => l.slice(2).trim());

function boardHtml(text, scenes, refs, pictures, before, draft) {
  const shotOf = (c, s) => draft?.숏.find(d => d.컷 === c.번호 && d.숏 === s.숏);
  const old = before && new Set((parseBoard(before) ?? []).map(c => JSON.stringify(c)));
  const cuts = parseBoard(text) ?? [];
  const total = cuts.reduce((s, c) => s + c.초, 0);
  const cast = ['인물', '장소', '소품'].map(k => [k, notes(text, k)]).filter(([, l]) => l.length);
  return `<section id="board"${draft ? ' class="with-draft"' : ''}>${draft ? `<div class="draft"><video id="draft" controls playsinline preload="metadata" src="${draft.주소}"></video><p class="sum">크레딧 없이 만든 영상 초안입니다. 흐름, 대사, 길이만 확인하세요. 목소리와 움직임은 임시입니다.</p></div>` : ''}<div><h2>${draft ? '영상 초안과 콘티' : '콘티'}</h2><p class="sum">컷 ${cuts.length}개, 총 ${total}초${draft ? '. 그림을 누르면 그 부분부터 재생합니다.' : ''}</p>
<nav class="reel" aria-label="컷 길이">${cuts.map(c => `<a href="#cut-${c.번호}" style="flex-grow:${c.초}"><b>${c.번호}</b><span>${c.초}초</span></a>`).join('')}</nav>
${cuts.map(c => {
    const photos = draft ? [] : (refs.get(c.번호) ?? []).filter(id => pictures.has(id));
    const scene = scenes[Number(c.장면) - 1]?.이름 ?? (c.장면 ? `장면 ${c.장면}` : '');
    return `<article id="cut-${c.번호}" class="cut"><h3>컷 ${c.번호} <small>${esc(scene)} · ${c.초}초${c.이어받기 ? ' · 앞 컷에서 이어짐' : ''}</small>${old && !old.has(JSON.stringify(c)) ? ' ' + changed : ''}</h3>
${photos.length ? `<div class="refs">${photos.map(id => `<img src="${pictures.get(id)}" alt="${esc(id)}">`).join('')}</div>` : ''}<ol>${c.숏.map(s => { const d = shotOf(c, s); return `<li>${d ? `<button type="button" class="shot" data-a="${d.시작}" data-b="${d.끝}" aria-label="컷 ${c.번호} 숏 ${s.숏}부터 재생"><img src="${d.주소}" alt=""><b>${esc(s.구도)}</b><span>${s.시작}–${s.끝}초</span></button>` : `<div class="frame"><b>${esc(s.구도)}</b><span>${s.시작}–${s.끝}초</span></div>`}<div><p class="act">${esc(s.동작)}</p>${dialogue(s).map(lineHtml).join('')}</div></li>`; }).join('')}</ol>${memo(`컷 ${c.번호}`, c)}</article>`;
  }).join('\n')}
${cast.length ? `<div class="cast">${cast.map(([k, l]) => `<div><h3>${k}</h3><ul>${l.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>`).join('')}</div>` : ''}</div></section>`;
}

const photoHtml = (photos, pictures) => `<section id="photos"><h2>기준 사진</h2><p class="sum">이 얼굴과 장소로 영상을 만듭니다.</p><div class="grid">${photos.filter(p => pictures.has(p.id)).map(p =>
  `<figure><img src="${pictures.get(p.id)}" alt="${esc(p.id)}"><figcaption>${esc(p.id)} <small>${esc(p.종류)}</small></figcaption>${memo(`사진 ${p.id}`, [p.프롬프트, p.표시])}</figure>`).join('')}</div></section>`;

const CSS = `:root{color-scheme:light dark;--bg:light-dark(#f2f4f6,#17171c);--card:light-dark(#fff,#212128);--ink:light-dark(#191f28,#f2f4f6);--body:light-dark(#4e5968,#c3c8d0);--dim:light-dark(#5c6672,#9ea6b2);--soft:light-dark(#f2f4f6,#2c2c35);--line:light-dark(#e5e8eb,#3a3a45);--blue:#0064ff;--link:light-dark(#0064ff,#6ea8ff);--tint:light-dark(#e5efff,#1d3358)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}html{scroll-padding-top:76px}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 Pretendard,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif;overflow-x:clip;padding-bottom:128px;word-break:keep-all;overflow-wrap:anywhere}
header,section{max-width:1160px;margin:auto;padding:0 20px}header{padding-top:56px;padding-bottom:20px}h1{font-size:clamp(32px,6vw,48px);font-weight:800;line-height:1.25;letter-spacing:-.03em;margin:0 0 10px;text-wrap:balance}header p{margin:0;max-width:60ch;color:var(--body);font-size:18px}
.jump{position:sticky;top:0;z-index:2;background:var(--bg);display:flex;gap:8px;padding:10px max(20px,calc((100vw - 1160px)/2 + 20px));overflow-x:auto}.jump a{flex:none;color:var(--body);background:var(--card);text-decoration:none;padding:9px 18px;min-height:44px;font-weight:700;border-radius:99px}.jump a:hover{background:var(--tint);color:var(--link)}
section{padding-top:36px;padding-bottom:28px}h2{font-size:28px;font-weight:800;line-height:1.3;letter-spacing:-.02em;margin:0}.sum{color:var(--dim);margin:6px 0 20px}.lead{max-width:68ch;font-weight:500}
h3{font-size:20px;font-weight:700;line-height:1.4;letter-spacing:-.01em;margin:0 0 16px}mark{background:var(--tint);color:var(--link);font-size:14px;font-weight:700;padding:3px 10px;border-radius:99px;white-space:nowrap}small{color:var(--dim);font-size:14px;font-weight:400;letter-spacing:0}
article,figure,.cast>div,#cast ul{background:var(--card);border-radius:20px;padding:24px;margin:0 0 16px}#cast ul{margin-top:20px;list-style:none}#cast li+li{margin-top:8px}
.act{color:var(--body);margin:0 0 12px;max-width:68ch}.say{display:grid;grid-template-columns:5.5em minmax(0,1fr);gap:12px;margin:0 0 10px;max-width:68ch}.say b{color:var(--link)}.say span{font-size:17px;font-weight:500}
.reel{display:flex;gap:4px;margin-bottom:24px}.reel a{flex-basis:0;background:var(--tint);color:var(--link);text-decoration:none;padding:10px 4px;min-height:44px;display:grid;align-content:center;text-align:center;line-height:1.3;font-size:13px;border-radius:12px}.reel a:hover{background:var(--blue);color:#fff}.reel b{font-size:18px}
ol{list-style:none;margin:0;padding:0}ol li{display:grid;grid-template-columns:150px minmax(0,1fr);gap:20px;margin-bottom:20px}.frame{background:var(--soft);border-radius:14px;padding:14px;display:flex;flex-direction:column;justify-content:space-between;min-height:80px;align-self:start}.frame span{color:var(--dim);font-size:14px}
.refs{display:flex;gap:8px;overflow-x:auto;margin-bottom:20px}.refs img{height:150px;width:auto;flex:none;border-radius:14px}img{max-width:100%;display:block}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(230px,45%),1fr));gap:12px}figure{margin:0;padding:12px}figure img{width:100%;border-radius:12px}figcaption{font-size:18px;font-weight:700;padding:14px 4px 0}figure .memo{padding:0 4px 4px}
.cast{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:16px}.cast>div{margin:0}.cast ul{margin:0;padding-left:18px;color:var(--body)}
.memo{display:grid;gap:6px;max-width:68ch;margin-top:14px}.memo span{font-size:14px;font-weight:700;color:var(--dim)}textarea{font:inherit;color:inherit;width:100%;background:var(--soft);border:1px solid transparent;border-radius:12px;padding:11px 14px;min-height:48px;resize:vertical;field-sizing:content}textarea::placeholder{color:var(--dim);opacity:1}textarea.on{background:var(--tint)}:focus-visible{outline:3px solid var(--link);outline-offset:2px}
.bar{position:fixed;z-index:3;inset:auto 0 0;background:var(--card);border-top:1px solid var(--line);display:flex;gap:16px;align-items:center;justify-content:space-between;padding:14px max(20px,calc((100vw - 1160px)/2 + 20px));padding-bottom:max(14px,env(safe-area-inset-bottom))}button{font:inherit;cursor:pointer}#copy{font-weight:700;background:var(--blue);color:#fff;border:0;border-radius:99px;min-height:52px;padding:10px 28px;flex:none}#copy:hover{background:#0052d1}#copy:disabled{background:var(--line);color:var(--dim);cursor:default}#out{position:fixed;z-index:3;inset:auto 20px 96px;width:auto;min-height:140px;background:var(--card);border-color:var(--line)}#out[hidden]{display:none}
.with-draft{display:grid;grid-template-columns:minmax(0,320px) minmax(0,1fr);gap:28px}.draft{position:sticky;top:76px;align-self:start}.draft video{display:block;width:100%;aspect-ratio:9/16;max-height:calc(100vh - 260px);background:#000;border-radius:20px}.draft .sum{font-size:14px;margin:12px 4px 0}
.shot{display:grid;grid-template-columns:1fr auto;gap:6px 8px;align-self:start;text-align:left;background:var(--soft);color:inherit;font-size:14px;padding:6px 6px 8px;border:2px solid transparent;border-radius:14px}.shot img{grid-column:1/-1;width:100%;border-radius:10px}.shot b{padding-left:4px}.shot span{color:var(--dim);padding-right:4px}.shot:hover{background:var(--tint)}.shot.on{border-color:var(--link);background:var(--tint)}
@media(max-width:800px){.with-draft{grid-template-columns:minmax(0,1fr);gap:16px}.draft{top:64px;z-index:1;background:var(--bg);padding-bottom:10px}.draft video{height:38vh;object-fit:contain}.draft .sum{display:none}.with-draft .cut{scroll-margin-top:calc(38vh + 84px)}}
@media(max-width:600px){header{padding-top:36px}header p{font-size:16px}article,.cast>div,#cast ul{padding:20px}ol li{grid-template-columns:minmax(0,1fr);gap:12px}.frame{min-height:0;flex-direction:row}.shot{width:150px}.say{grid-template-columns:4.2em minmax(0,1fr)}.reel span{display:none}.bar{font-size:14px;gap:12px}#copy{font-size:16px;padding:10px 20px}}`;

// 메모는 보는 사람의 브라우저에만 남는다. 모아서 복사한 글을 사용자가 채팅에 붙여 넣는다.
const JS = `{const all=[...document.querySelectorAll('.memo textarea')],KEY='drama-memo:'+document.title,info=document.getElementById('info'),copy=document.getElementById('copy'),out=document.getElementById('out');
let saved={};try{saved=JSON.parse(localStorage.getItem(KEY))||{}}catch{}
const filled=()=>all.filter(t=>t.value.trim());
const draw=()=>{const n=filled().length;all.forEach(t=>t.classList.toggle('on',!!t.value.trim()));info.textContent=n?'고칠 점 '+n+'개를 적었습니다.':'고칠 곳이 있으면 해당 칸에 적으세요.';copy.disabled=!n};
all.forEach(t=>{if(typeof saved[t.id]==='string')t.value=saved[t.id];t.addEventListener('input',()=>{out.hidden=true;try{localStorage.setItem(KEY,JSON.stringify(Object.fromEntries(filled().map(t=>[t.id,t.value]))))}catch{}draw()})});
copy.addEventListener('click',async()=>{const text='검수 의견입니다. 아래대로 고쳐 줘.\\n'+filled().map(t=>'- '+t.dataset.name+': '+t.value.trim()).join('\\n');
try{await navigator.clipboard.writeText(text);info.textContent='복사했습니다. Claude 채팅에 붙여 넣으세요.'}catch{out.value=text;out.hidden=false;out.focus();out.select();info.textContent='아래 글을 직접 복사해 채팅에 붙여 넣으세요.'}});draw();
const film=document.getElementById('draft'),shots=[...document.querySelectorAll('.shot')];
if(film){shots.forEach(s=>s.addEventListener('click',()=>{film.currentTime=+s.dataset.a+.02;film.play().catch(()=>{})}));
film.addEventListener('timeupdate',()=>shots.forEach(s=>s.classList.toggle('on',film.currentTime>=+s.dataset.a&&film.currentTime<+s.dataset.b)))}}`;

export function pageHtml(title, intro, sections) {
  const nav = sections.map(s => [s.match(/id="(\w+)"/)[1], s.match(/<h2>(.+?)<\/h2>/)[1]]);
  return `<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} 검수</title>
<meta name="claude:search" content="숏드라마 대본, 콘티, 기준 사진을 검수하는 페이지. 장면과 컷마다 고칠 점을 적고 한꺼번에 복사한다. 스토리보드, 촬영 대본.">
<style>${CSS}</style></head><body>
<header><h1>${esc(title)}</h1><p>${esc(intro)}</p></header>${nav.length > 1 ? `<nav class="jump" aria-label="바로 가기">${nav.map(([id, name]) => `<a href="#${id}">${name}</a>`).join('')}</nav>` : ''}
<main>${sections.join('\n')}</main>
<div class="bar"><span id="info" role="status">고칠 곳이 있으면 해당 칸에 적으세요.</span><button id="copy" type="button" disabled>고칠 점 복사</button></div><textarea id="out" aria-label="복사할 글" hidden readonly></textarea>
<script>${JS}</script></body></html>
`;
}

// 기준 사진을 600px JPEG로 줄여 화면 폴더에 둔다. 이름은 p1.jpg처럼 영문만 쓴다.
function shrink(dir, photos, inline) {
  const pictures = new Map();
  photos.forEach((p, i) => {
    const source = join(dir, `images/영상참조/${p.id}.png`), name = `p${i + 1}.jpg`, target = join(dir, PAGE_DIR, name);
    if (!existsSync(source)) return;
    p.표시 = statSync(source).mtimeMs;
    const run = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', source, '-vf', "scale='min(600,iw)':-2", '-frames:v', '1', '-q:v', '4', '-update', '1', target], { windowsHide: true });
    if (run.error || run.status !== 0) throw new Error(`사진 ${p.id}를 줄이지 못했습니다: ${run.error?.message ?? String(run.stderr).trim()}`);
    pictures.set(p.id, inline ? 'data:image/jpeg;base64,' + readFileSync(target).toString('base64') : name);
  });
  return pictures;
}

export function writePage(dir, { inline = false } = {}) {
  if (!existsSync(join(dir, FILES.대본))) throw new Error('대본.md가 없습니다.');
  mkdirSync(join(dir, PAGE_DIR), { recursive: true });
  const script = scriptScenes(readText(join(dir, FILES.대본)));
  const input = readJson(join(dir, FILES.컷입력), { 사진: [], 컷: [] });
  const pictures = shrink(dir, input.사진, inline);
  // 마지막 검수에서 고친 장면과 컷을 표시한다.
  const asked = readJson(join(dir, FILES.진행), {}).수정?.요청;
  const old = name => asked && existsSync(join(dir, '이전', name)) ? readText(join(dir, '이전', name)) : null;
  const oldScript = asked?.대본 && old(FILES.대본);
  const sections = [scriptHtml(script, oldScript && scriptScenes(oldScript))];
  // 콘티가 바뀐 뒤의 옛 초안은 보여 주지 않는다.
  const out = join(dir, PAGE_DIR), found = currentDraft(dir, out);
  const address = (name, type) => inline ? `data:${type};base64,` + readFileSync(join(out, name)).toString('base64') : name;
  const draft = found && { ...found, 주소: address('draft.mp4', 'video/mp4'), 숏: found.숏.map(s => ({ ...s, 주소: address(s.그림, 'image/jpeg') })) };
  // 지금 검수할 것을 맨 위에 둔다: 사진 → 콘티 → 대본.
  if (existsSync(join(dir, FILES.콘티))) sections.unshift(boardHtml(readText(join(dir, FILES.콘티)), script.장면, new Map(input.컷.map(c => [c.번호, c.참조 ?? []])), pictures, old(FILES.콘티), draft));
  if (pictures.size) sections.unshift(photoHtml(input.사진, pictures));
  const intro = pictures.size ? '사진이 마음에 들면 영상 제작을 승인해 주세요.' : sections.length > 1 ? '대본과 콘티가 괜찮으면 사진 제작을 승인해 주세요.' : '대본이 괜찮으면 채팅에서 알려 주세요. 이어서 콘티를 만듭니다.';
  const file = join(dir, PAGE_DIR, 'index.html');
  writeFileSync(file, pageHtml(finalTitle(dir), intro, sections));
  return { files: [file, ...(inline ? [] : [...pictures.values(), ...(found ? ['draft.mp4', ...found.숏.map(s => s.그림)] : [])].map(n => join(out, n)))], link: readJson(join(dir, FILES.진행), {}).화면 };
}

// drama-script가 쓴 대본(.md) 하나. 옆의 검수화면/<파일 이름>/index.html에 만든다.
export function writeScriptPage(file) {
  const [s, more] = parseScripts(readText(file));
  if (!s || more) throw new Error('대본 하나가 든 파일을 적으세요.');
  const script = { 머리: [], 장면: [] };
  for (const r of s.rows) {
    if (r.장면) { script.장면.push({ 이름: r.장면, 줄: [] }); continue; }
    if (!script.장면.length) script.장면.push({ 이름: '시작', 줄: [] });
    script.장면.at(-1).줄.push(r.대사 ? { 화자: r.화자, 대사: r.대사 } : { 지문: r.엔딩 ? `엔딩 자막: ${r.엔딩}` : r.지문 ?? r.모름 });
  }
  const people = String(s.people ?? '').split('\n').map(l => l.replace(/^-\s*/, '').trim()).filter(Boolean);
  const cast = people.length ? [`<section id="cast"><h2>등장인물</h2><ul>${people.map(t => `<li>${esc(t)}</li>`).join('')}</ul></section>`] : [];
  const out = join(dirname(file), PAGE_DIR, basename(file).replace(/\.[^.]+$/, ''), 'index.html');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, pageHtml(s.name, '대본이 괜찮으면 채팅에서 “이 대본으로 만들어 줘”라고 보내세요.', [scriptHtml(script), ...cast]));
  return { files: [out] };
}

if (isMain(import.meta.url)) try {
  const args = process.argv.slice(2), inline = args.includes('--한파일');
  const target = args.find(a => !a.startsWith('--'));
  if (!target) throw new Error('사용법: node page.mjs <작품 폴더 | 대본.md> [--한파일]');
  const path = resolve(target);
  // 초안은 도움 자료다. 만들지 못해도 검수 화면은 그대로 만든다.
  let note = '';
  if (!statSync(path).isFile() && !args.includes('--초안없음') && existsSync(join(path, FILES.콘티))) {
    try { note = describe(await makeDraft(path, join(path, PAGE_DIR))) + '\n'; } catch (e) { note = `영상 초안 건너뜀: ${e.message}\n`; }
  }
  const r = statSync(path).isFile() ? writeScriptPage(path) : writePage(path, { inline });
  console.log(`${note}검수 화면:\n${r.files.join('\n')}\n${r.link ? `게시한 아티팩트: ${r.link} (새로 만들지 말고 이 아티팩트를 갱신하세요)` : '아직 게시하지 않았습니다.'}`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
