// 현재 단계와 다음 행동 한 가지를 300자 이내로 알려 준다. 상태는 작품 폴더의 진행.json 하나.
// 사용법: node next.mjs <작품 폴더> [원문 파일 또는 참고 영상]   (파일을 주면 작품 폴더를 새로 만든다)
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { checkFile, checkPlan } from './check.mjs';
import { clipFile, FILES, finalName, finalTitle, isMain, pad, readJson, readText } from './lib.mjs';
import { current, kindOf, loadProgress, loadReceipts, newProgress, saveProgress, spent, stateOf } from './record.mjs';
import { analyzed, isDirectVideo, referenceUrl, REFERENCE_MODES, VIDEO_EXT } from './reference.mjs';
import { suspects, trims } from './review.mjs';
import { readSource } from './source-input.mjs';

export const LIMIT = 300;
const mtime = f => statSync(f).mtimeMs;

export function init(dir, source) {
  mkdirSync(dir, { recursive: true });
  const url = referenceUrl(source);
  if (url) {
    const p = loadProgress(dir) ?? newProgress(basename(dir));
    p.참고 ??= {};
    if ((p.참고.영상 || p.참고.링크) && p.참고.링크 !== url.href) throw new Error('이 작품에 참고 영상이 있습니다. 다른 링크는 새 작품에서 시작하세요.');
    p.참고.링크 = url.href;
    saveProgress(dir, p);
    return;
  }
  if (source && VIDEO_EXT.test(source)) {
    // 참고 영상은 원래 이름 그대로 작품 폴더에 복사한다.
    const name = basename(source);
    if (resolve(source) !== resolve(dir, name)) copyFileSync(source, join(dir, name));
    const p = loadProgress(dir) ?? newProgress(basename(dir));
    p.참고 ??= {};
    p.참고.영상 ??= name;
    saveProgress(dir, p);
    return;
  }
  if (source) {
    const text = readSource(source);
    if (existsSync(join(dir, FILES.원문)) && readText(join(dir, FILES.원문)) !== text) throw new Error('이 작품 폴더에 다른 원문이 있습니다. 새 작품 폴더 이름을 쓰세요.');
    mkdirSync(join(dir, '원본'), { recursive: true });
    copyFileSync(source, join(dir, '원본', basename(source)));
    writeFileSync(join(dir, FILES.원문), text);
  }
  if (!existsSync(join(dir, FILES.진행))) saveProgress(dir, newProgress(basename(dir)));
}

// 작품 제목: 원문 첫 "# 제목" 줄, 없으면 파일 이름에서 "_시연대본"·"(최종)" 같은 꼬리를 뗀 것.
export function workTitle(source, text = '') {
  const head = text.match(/^#\s+(.+)$/m)?.[1];
  const stem = basename(source).replace(/\.[^.]+$/, '');
  const title = head ?? stem.replace(/[_\s-]*[(\[]?(?:시연|최종|수정|초안|원고|대본|스크립트|script|final|v\d+).*$/i, '').replace(/[_\s-]*$/, '');
  return (title || stem).replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 40);
}

// 새 작품 폴더: <작업 폴더>/output/<제목>, 같은 이름이 있으면 "제목 2", "제목 3".
export function newWork(workDir, source) {
  const url = referenceUrl(source);
  const title = url ? workTitle(basename(url.pathname) || '참고 영상') : workTitle(source, VIDEO_EXT.test(source) ? '' : readSource(source));
  let dir = join(workDir, 'output', title);
  for (let n = 2; existsSync(dir); n++) dir = join(workDir, 'output', `${title} ${n}`);
  init(dir, source);
  return dir;
}

const agent = (name, extra = '') => `${name} 에이전트를 한 번 호출하세요. 프롬프트: "작품 폴더: <절대 경로>, 플러그인 폴더: <절대 경로>${extra}"`;
const PAGE = '`page.mjs <작품 폴더>`를 실행해 SKILL.md 「검수 화면」대로 아티팩트로 보여 주세요.';
// 새로 쓰거나 고친 대본은 콘티 전에 사용자가 본다. 받은 확정 대본과 이미 끝까지 승인한 작품은 멈추지 않는다.
function needsScriptReview(dir, p) {
  if (p.영상승인 || p.검수?.대본 || existsSync(join(dir, FILES.콘티))) return false;
  return !!p.참고 || p.수정?.요청?.대본 || readJson(join(dir, FILES.기획), {}).원문종류 === '소재';
}
const say = (단계, 수업, 할일, 사용자) => ({ 단계, 수업, 할일, 사용자 });

// 단계 판단. 파일과 진행.json만 보고 결정하므로 같은 상태에서는 항상 같은 답을 낸다.
export function decide(dir) {
  if (!existsSync(join(dir, FILES.진행))) {
    const videos = existsSync(dir) ? readdirSync(dir).filter(f => VIDEO_EXT.test(f)) : [];
    if (videos.length === 1 && !existsSync(join(dir, FILES.원문))) init(dir, join(dir, videos[0]));
    else if (!existsSync(join(dir, FILES.원문))) return say('원문 접수', 1, '대본 파일 경로로 `next.mjs <작품 폴더> <원문 파일>`을 실행하거나 붙여넣은 본문을 <작품 폴더>/원문.txt로 저장하고 다시 실행하세요.', '첨부한 대본으로 숏드라마 만들어 줘');
    else init(dir);
  }
  const p = loadProgress(dir);
  if (p.참고 && !existsSync(join(dir, FILES.대본))) {
    const { 방식, 영상, 링크, 링크확인 } = p.참고;
    const needsFile = !영상 && 링크 && (!isDirectVideo(링크) || 링크확인 === '파일 필요');
    const ref = readJson(join(dir, FILES.레퍼런스), null);
    if (!방식 && (ref || needsFile)) {
      const details = ref ? `실측 ${ref.길이}초·컷 ${ref.컷.length}개·모음 ${ref.모음}을 보여 주세요. ` : '';
      return say('제작 방식 선택', 1, details + '1. 원본 유지(말투·이름만) 2. 최소 변경(소품·장소·상황만) 3. 편집문법만 참고해 새 이야기. 번호와 원하는 변경을 받으면 record.mjs 변경 <번호> [바꿀 점]으로 저장하세요.', '1·2·3 중 선택');
    }
    if (needsFile) {
      return say('참고 영상 파일 확보', 1, '링크를 열어 접근 가능한 영상 파일을 확보하고 next.mjs <작품 폴더> <영상 파일>로 같은 작품에 연결하세요. 파일을 확보할 수 없으면 사용자에게 MP4 첨부를 요청하세요.');
    }
    if (!ref) return say('참고 영상 분석', 1, '`reference.mjs <작품 폴더>`로 실측 길이·컷·대표 프레임 모음을 만드세요.');
    if (방식 === REFERENCE_MODES[2]) {
      const grammar = join(dir, FILES.편집문법);
      if (!existsSync(grammar) || !readText(grammar).trim()) return say('편집문법 분석', 1, agent('drama-director', ', 할 일: 편집문법 분석'));
      return say('참고 영상 대본 작성', 1, agent('drama-writer', ', 할 일: 편집문법으로 새 이야기'));
    }
    if (!analyzed(ref)) return say('참고 영상 컷 분석', 1, agent('drama-director', ', 할 일: 참고 영상 분석'));
    if (ref.대사상태 === '미확인' && !existsSync(join(dir, FILES.대사))) return say('대사 요청', 1, '받아쓰기 도구가 없어 대사는 미확인입니다. 사용자에게 영상 대사만 붙여 달라고 하고 받은 그대로 <작품 폴더>/대사.txt로 저장(대사가 없으면 "대사 없음"). 들리지 않는 대사는 지어내지 않습니다.', '대사: (영상 속 대사를 순서대로 붙여넣기)');
    return say('참고 영상 대본 작성', 1, agent('drama-writer', `, 할 일: ${방식 === '얼굴만' ? '얼굴만 교체 대본' : `참고 영상 ${방식} 대본`}`));
  }
  if (!existsSync(join(dir, FILES.대본))) {
    const plan = readJson(join(dir, FILES.기획), null);
    if (!plan) return say('대본 작성', 1, agent('drama-writer'));
    const errors = checkPlan(plan);
    if (errors.length) {
      writeFileSync(join(dir, FILES.검사), `기획.json 검사 오류 ${errors.length}건\n` + errors.map(e => '- ' + e).join('\n') + '\n');
      return say('기획 검사', 1, `기획.json 오류 ${errors.length}건(검사결과.txt). drama-writer를 한 번 더 호출해 검사결과.txt의 항목만 고치게 하세요.`);
    }
    if (plan.원문종류 === '소재') {
      if (plan.선택 == null) return say('기획안 선택', 1, '기획.json의 기획안 3개(인물·갈등·결말형·보여주기)를 보여 주고 하나를 고르게 한 뒤 `record.mjs 기획 선택 <번호>`.', '2번 기획안으로 해 줘');
      if (!plan.이야기판) return say('이야기판 작성', 1, agent('drama-writer', ', 할 일: 이야기판'));
      if (!plan.승인) return say('이야기판 승인', 1, '기·승·전·결 이야기판을 보여 주고 승인받아 `record.mjs 기획 승인`. 고칠 점을 말하면 `record.mjs 기획 수정 "<요청>"`.', '이야기판 좋아, 대본 써 줘');
    }
    return say('대본 작성', 1, agent('drama-writer', ', 할 일: 대본'));
  }
  const crew = [['대본', 'drama-writer'], ['콘티', 'drama-director'], ['컷입력', 'drama-builder']];
  for (const [kind, name] of crew) {
    if (!existsSync(join(dir, FILES[kind]))) return say(`${kind} 작성`, 1, agent(name, kind === '콘티' && p.수정?.요청?.콘티 ? ', 할 일: 콘티 작성(진행.json의 수정.요청.콘티도 반영)' : ''));
    if (p.수정?.남은?.[0] === kind) return say(`${kind} 수정`, 1, agent(name, `, 할 일: ${kind} 수정`) + ` 끝나면 \`record.mjs 수정완료 ${kind}\`.`);
    const r = checkFile(dir, kind);
    if (r.errors.length) return say(`${kind} 검사`, 1, `${FILES[kind]} 오류 ${r.errors.length}건(검사결과.txt). ${name}를 한 번 더 호출해 검사결과.txt의 항목만 고치게 하세요.`);
    if (kind === '대본' && needsScriptReview(dir, p)) return say('대본 검수', 1, `${PAGE} 승인하면 \`record.mjs 검수 대본\`, 고칠 점을 말하면 \`record.mjs 수정 '대본=<요청>'\`.`, '대본 좋아, 콘티 만들어 줘');
  }
  const input = readJson(join(dir, FILES.컷입력));
  const receipts = loadReceipts(dir);
  const now = current(receipts);
  const cuts = input.컷;
  const st = key => stateOf(now.get(key));
  const left = p.생성한도 - spent(receipts);

  // 준비가 끝나면 사진만 먼저 승인받는다. 영상은 사진을 본 뒤 따로 승인받는다.
  const seconds = cuts.reduce((s, c) => s + c.초, 0);
  if (!p.생성한도) return say('사진 승인', 1, `${PAGE} check.mjs 요약과 references/higgsfield.md 「승인에 표시할 비용」대로 사진 ${input.사진.length}장 비용, 영상 ${cuts.length}컷(${seconds}초) 예상 비용, 잔액을 보여 주고 사진만 승인받아 \`record.mjs 사진승인 <크레딧>\`.`, '<사진 금액>크레딧 사진 승인');
  const unclear = [...now.values()].find(r => stateOf(r) === '접수');
  if (unclear) return say('접수 확인', kindOf(unclear.키) === '사진' ? 2 : 3, `${unclear.키}는 접수 후 작업 ID가 없습니다. 생성 이력에서 실제 제출을 확인해 \`record.mjs 작업 ${unclear.키}=<id>\` 또는 \`record.mjs 실패 ${unclear.키}\`. 확인 전에는 다시 제출하지 마세요.`);
  const more = (what, n) => say('생성 한도 추가', what === '사진' ? 2 : 3, `생성 한도 ${p.생성한도}크레딧 중 ${spent(receipts)}크레딧을 썼고 ${what} ${n}개가 남았습니다. 남은 견적과 balance를 보여 주고 한도를 늘릴지 물어 \`record.mjs ${what === '사진' ? '사진' : '영상'}승인 <추가 크레딧>\`.`, `<금액>크레딧 ${what === '사진' ? '사진' : '영상'} 추가 승인`);

  // 2단계 · 기준 사진 → 영상 승인
  const missing = input.사진.filter(s => !existsSync(join(dir, `images/영상참조/${s.id}.png`))).map(s => s.id);
  if (missing.length) {
    const busy = missing.some(id => st('사진:' + id) === '제출');
    if (!busy && left <= 0) return more('사진', missing.length);
    return say('기준 사진', 2, agent('drama-image', `, 할 일: 기준 사진 ${missing.join(',')}`));
  }
  if (!p.영상승인) return say('영상 승인', 2, `${PAGE} 영상 ${cuts.length}컷(${seconds}초) 비용을 다시 견적해 잔액과 함께 보여 주고 승인받아 \`record.mjs 영상승인 <크레딧>\`. 고칠 점은 \`record.mjs 수정 '사진:<id>=<요청>'\`.`, '<영상 금액>크레딧 영상 승인');

  // 3단계 · 컷 생성 → 합본
  const has = n => existsSync(join(dir, clipFile(n)));
  const todo = cuts.filter(c => !has(c.번호));
  if (todo.length) {
    const ready = c => !c.이어받기 || (has(c.번호 - 1) && existsSync(join(dir, `images/이어받기/${pad(c.번호)}.png`)));
    const frame = todo.find(c => c.이어받기 && has(c.번호 - 1) && !ready(c) && st('컷:' + c.번호) !== '제출');
    if (frame) return say('이어받기 프레임', 3, `\`reference-image.mjs <작품 폴더> lastframe ${clipFile(frame.번호 - 1)} ${pad(frame.번호)}\`로 컷 ${frame.번호}의 시작 프레임을 만드세요.`);
    const submit = todo.filter(c => st('컷:' + c.번호) !== '제출' && ready(c)).map(c => c.번호);
    if (submit.length && left <= 0) return more('컷', submit.length);
    if (submit.length) return say('컷 생성', 3, `제출할 컷 ${submit.join(',')}. 한꺼번에 제출합니다: references/higgsfield.md 「컷 제출」대로 참조 업로드 → \`record.mjs 접수 컷:1=<견적> 컷:2=<견적>\` 한 번 → generate_video_batch → 작업 ID를 바로 \`record.mjs 작업 컷:1=<id> 컷:2=<id>\`. 묻지 말고 진행하세요.`);
    const waiting = todo.filter(c => st('컷:' + c.번호) === '제출').map(c => c.번호);
    if (waiting.length) return say('컷 수신', 3, `jobs_wait로 컷 ${waiting.join(',')} 결과를 함께 기다리고 완료된 컷마다 \`record.mjs 완료 컷:N <결과 URL>\`. 실패 컷은 \`record.mjs 실패 컷:N <상태>\` 뒤 다시 제출합니다.`);
    return say('컷 대기', 3, `컷 ${todo.map(c => c.번호).join(',')}는 앞 컷 결과를 기다립니다. 앞 컷 수신을 먼저 처리하세요.`);
  }

  const suffix = '_' + finalTitle(dir) + '.mp4';
  const newestClip = Math.max(...cuts.map(c => mtime(join(dir, clipFile(c.번호)))));
  const finals = readdirSync(dir, { withFileTypes: true })
    .filter(file => file.isFile() && /^\d{6}_/.test(file.name) && file.name.slice(6) === suffix)
    .map(file => ({ name: file.name, time: mtime(join(dir, file.name)) }))
    .sort((a, b) => b.time - a.time);
  const legacy = join(dir, FILES.최종);
  const legacyTime = existsSync(legacy) ? mtime(legacy) : 0;
  let ready = finals[0]?.time >= newestClip ? finals[0].name : '';
  if (!ready && legacyTime >= newestClip) {
    const name = finalName(dir, new Date(legacyTime));
    if (!existsSync(join(dir, name))) {
      linkSync(legacy, join(dir, name));
      ready = name;
    }
  }
  const card = existsSync(join(dir, '엔딩자막.txt')) ? ' --카드' : ''; // 대본에 엔딩 자막이 있으면 마지막에 카드로 넣는다
  if (!ready) return say('합본', 3, `멈추지 말고 \`review.mjs <작품 폴더>\`(대사 검수) → \`join-clips.mjs <작품 폴더>${p.설정.자막 ? '' : ' --자막없음'}\`(합본) → \`finish.mjs <작품 폴더>${card}\`(음량)를 차례로 실행하세요. 검수나 음량이 건너뛰거나 실패해도 합본은 계속합니다.`);
  if (readJson(join(dir, '확대.json'), {}).상태 === '대기') return say('화면 확대', 3, `\`zoom.mjs <작품 폴더> 시트\`를 실행하고 나온 모음을 한 번 보세요. 칸마다 말하는 사람 얼굴 위치를 \`zoom.mjs <작품 폴더> 얼굴 1=0.35,0.30 2=없음\`처럼 적은 뒤 \`finish.mjs <작품 폴더>${card}\`(음량)를 실행하세요. 묻지 말고 진행하세요.`);
  const odd = suspects(dir), cut = trims(dir);
  return say('완료', 3, `작품 폴더의 ${ready}를 전달하고 사용 크레딧(\`record.mjs 사용\`)을 보고하세요.${odd.length ? ` 들어 볼 컷 ${odd.join(',')}의 대본과 들린 말(검수.json)도 보여 주세요.` : ''}${cut.length ? ` 컷 ${cut.map(c => c.컷).join(',')}에서 대본에 없는 말을 잘랐다고 알리세요(되돌리기: \`review.mjs --되돌리기\`).` : ''} 바꾸고 싶은 컷이 있으면 \`record.mjs 재생성 <컷>\` 뒤 다시 실행합니다.`);
}

export function format(step) {
  const head = `[${step.수업}단계 · ${step.단계}] `;
  const user = step.사용자 ? `\n사용자 다음 문장: 「${step.사용자}」` : '';
  let text = head + step.할일 + user;
  if ([...text].length > LIMIT) text = [...(head + step.할일)].slice(0, LIMIT - [...user].length - 1).join('') + '…' + user;
  return text;
}

if (isMain(import.meta.url)) {
  try {
    let [dirArg, source, extra] = process.argv.slice(2);
    if (!dirArg) throw new Error('사용법: node next.mjs <작품 폴더> [원문 파일] | node next.mjs 새작품 <작업 폴더> <원문 파일>');
    let dir;
    if (dirArg === '새작품') {
      dir = newWork(resolve(source), referenceUrl(extra) ? extra : resolve(extra));
      console.log(`작품 폴더: ${dir}`);
    } else {
      dir = resolve(dirArg);
      if (source) init(dir, referenceUrl(source) ? source : resolve(source));
    }
    const step = decide(dir);
    if (existsSync(join(dir, FILES.진행))) {
      const p = loadProgress(dir);
      saveProgress(dir, { ...p, 단계: step.단계, 수업단계: step.수업, 다음: step.할일 });
    }
    console.log(format(step));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
