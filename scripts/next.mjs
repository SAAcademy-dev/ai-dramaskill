// 현재 단계와 다음 행동 한 가지를 300자 이내로 알려 준다. 상태는 작품 폴더의 진행.json 하나.
// 사용법: node next.mjs <작품 폴더> [원문 파일 또는 참고 영상]   (파일을 주면 작품 폴더를 새로 만든다)
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { checkFile, checkPlan, parseReview } from './check.mjs';
import { clipFile, FILES, isMain, pad, readJson, readText } from './lib.mjs';
import { current, loadProgress, loadReceipts, newProgress, saveProgress, spent, stateOf } from './record.mjs';
import { analyzed, VIDEO_EXT } from './reference.mjs';
import { readSource } from './source-input.mjs';

export const LIMIT = 300;
const mtime = f => statSync(f).mtimeMs;

export function init(dir, source) {
  mkdirSync(dir, { recursive: true });
  if (source && VIDEO_EXT.test(source)) {
    // 참고 영상은 원래 이름 그대로 작품 폴더에 복사한다.
    const name = basename(source);
    if (resolve(source) !== resolve(dir, name)) copyFileSync(source, join(dir, name));
    const p = loadProgress(dir) ?? newProgress(basename(dir));
    p.참고 ??= { 영상: name };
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
  const title = workTitle(source, VIDEO_EXT.test(source) ? '' : readSource(source));
  let dir = join(workDir, 'output', title);
  for (let n = 2; existsSync(dir); n++) dir = join(workDir, 'output', `${title} ${n}`);
  init(dir, source);
  return dir;
}

const agent = (name, extra = '') => `${name} 에이전트를 한 번 호출하세요. 프롬프트: "작품 폴더: <절대 경로>, 플러그인 폴더: <절대 경로>${extra}"`;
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
    const ref = readJson(join(dir, FILES.레퍼런스), null);
    if (!ref) return say('참고 영상 분석', 1, '`reference.mjs <작품 폴더>`로 실측 길이·컷·대표 프레임 모음을 만드세요.');
    if (!analyzed(ref)) return say('참고 영상 컷 분석', 1, `첫 답변에 실측 ${ref.길이}초·컷 ${ref.컷.length}개·모음 ${ref.모음}과 Higgsfield(higgsfield.ai › Create Video에서 컷별 생성) 안내. 이어서 ${agent('drama-director', ', 할 일: 참고 영상 분석')}`);
    if (ref.대사상태 === '미확인' && !existsSync(join(dir, FILES.대사))) return say('대사 요청', 1, '받아쓰기 도구가 없어 대사는 미확인입니다. 사용자에게 영상 대사만 붙여 달라고 하고 받은 그대로 <작품 폴더>/대사.txt로 저장(대사가 없으면 "대사 없음"). 들리지 않는 대사는 지어내지 않습니다.', '대사: (영상 속 대사를 순서대로 붙여넣기)');
    if (!p.참고.방식) return say('변경 지시', 1, '컷 분석을 보여 주고 바꿀 점(화풍·장소·인물 직업·반전 등)을 받아 `record.mjs 변경 각색 "<바꿀 점>"`(얼굴만이면 `변경 얼굴만 "<바꿀 얼굴>"`). 화풍은 `record.mjs 설정 화풍=애니메이션풍`.', '애니메이션풍으로, 장소는 호텔 레스토랑 상견례로 바꿔서 만들어 줘');
    return say('각색', 1, agent('drama-writer', `, 할 일: ${p.참고.방식 === '얼굴만' ? '얼굴만 교체 대본' : '참고 영상 각색'}`));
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
    if (!existsSync(join(dir, FILES[kind]))) return say(`${kind} 작성`, 1, agent(name));
    const r = checkFile(dir, kind);
    if (r.errors.length) return say(`${kind} 검사`, 1, `${FILES[kind]} 오류 ${r.errors.length}건(검사결과.txt). ${name}를 한 번 더 호출해 검사결과.txt의 항목만 고치게 하세요.`);
  }
  const input = readJson(join(dir, FILES.컷입력));
  const receipts = loadReceipts(dir);
  const now = current(receipts);

  // 2단계 · 기준 사진
  const missing = input.사진.filter(s => !existsSync(join(dir, `images/영상참조/${s.id}.png`))).map(s => s.id);
  if (missing.length) {
    const limit = p.생성한도.사진;
    const busy = missing.some(id => ['접수', '제출'].includes(stateOf(now.get('사진:' + id))));
    if (!limit) return say('사진 견적', 2, `1단계 결과는 \`check.mjs <작품 폴더> 요약\` 출력 그대로 보여 주세요. 사진 요청을 받으면 사진 ${input.사진.length}장 estimate_image_cost 합계·balance와 승인 문장 「사진 <합계>크레딧 승인, 사진 만들어 줘」를 보여 주고, 승인받으면 \`record.mjs 생성한도 사진 <크레딧>\`.`, '기준 사진 만들어 줘. 비용 견적 먼저 보여 줘');
    if (!busy && spent(receipts, '사진') >= limit) return say('사진 생성 한도 추가', 2, `사진 생성 한도 ${limit}크레딧을 다 썼고 ${missing.length}장(${missing.join(',')})이 남았습니다. 남은 사진 견적과 balance를 보여 주고 생성 한도를 늘릴지 물으세요.`, '사진 생성 한도 추가');
    return say('기준 사진', 2, agent('drama-image', `, 할 일: 기준 사진 ${missing.join(',')}`));
  }

  // 3~4단계 · 영상
  const cuts = input.컷;
  const reviewFile = join(dir, FILES.검수);
  const review = existsSync(reviewFile) ? parseReview(readText(reviewFile)) : new Map();
  const has = n => existsSync(join(dir, clipFile(n)));
  const reviewed = n => review.has(n) && mtime(join(dir, clipFile(n))) <= mtime(reviewFile);
  const bad = cuts.filter(c => has(c.번호) && reviewed(c.번호) && !review.get(c.번호).통과);
  if (bad.length) {
    const c = bad[0];
    return say('재생성 결정', 4, `컷 ${bad.map(x => x.번호).join(',')} 재생성 필요(컷 ${c.번호}: ${review.get(c.번호).이유}). 사용자에게 물어 재생성은 \`record.mjs 재생성 ${c.번호}\`, 그대로 쓰면 \`record.mjs 통과 ${c.번호}\`.`);
  }
  const approved = new Set(p.승인컷);
  const todo = cuts.filter(c => approved.has(c.번호) && !has(c.번호));
  if (todo.length) {
    const st = c => stateOf(now.get('컷:' + c.번호));
    const unclear = todo.find(c => st(c) === '접수');
    if (unclear) return say('접수 확인', 4, `컷 ${unclear.번호}는 접수 후 작업 ID가 없습니다. 생성 이력에서 실제 제출을 확인해 \`record.mjs 작업 컷:${unclear.번호} <id>\` 또는 \`record.mjs 실패 컷:${unclear.번호}\`.`);
    const ready = c => !c.이어받기 || (has(c.번호 - 1) && existsSync(join(dir, `images/이어받기/${pad(c.번호)}.png`)));
    const frame = todo.find(c => c.이어받기 && has(c.번호 - 1) && !ready(c) && !['제출', '완료'].includes(st(c)));
    if (frame) return say('이어받기 프레임', 4, `\`reference-image.mjs <작품 폴더> lastframe ${clipFile(frame.번호 - 1)} ${pad(frame.번호)}\`로 컷 ${frame.번호}의 시작 프레임을 만드세요.`);
    const submit = todo.filter(c => !['제출', '완료'].includes(st(c)) && ready(c)).map(c => c.번호);
    if (submit.length) return say('컷 생성', 4, `컷 ${submit.join(',')} 제출: references/higgsfield.md 「컷 제출」대로 업로드→견적→\`record.mjs 접수\`→generate_video→\`record.mjs 작업\`. 독립 컷은 한꺼번에 제출하세요.`);
    const waiting = todo.filter(c => st(c) === '제출').map(c => c.번호);
    if (waiting.length) return say('컷 수신', 4, `jobs_wait로 컷 ${waiting.join(',')} 결과를 받고 완료된 컷마다 \`record.mjs 완료 컷:N <결과 URL>\`.`);
    const blocked = todo.map(c => c.번호);
    return say('컷 대기', 4, `컷 ${blocked.join(',')}는 앞 컷 결과를 기다립니다. 앞 컷 수신을 먼저 처리하세요.`);
  }
  const unreviewed = cuts.filter(c => has(c.번호) && !reviewed(c.번호)).map(c => c.번호);
  if (unreviewed.length) return say('컷 검수', 4, agent('drama-image', `, 할 일: 컷 검수 ${unreviewed.join(',')}`));
  const rest = cuts.filter(c => !approved.has(c.번호));
  if (rest.length) {
    const done = cuts.filter(c => has(c.번호)).map(c => c.번호);
    const seconds = rest.reduce((s, c) => s + c.초, 0);
    return say('영상 견적', 3, `${done.length ? `완료 컷 ${done.join(',')}과 검수.md를 보여 주세요. ` : '사진 모음(`reference-image.mjs <작품 폴더> preview images/영상참조`)을 보여 주세요. '}영상 요청을 받으면 컷 ${rest.map(c => c.번호).join(',')}(${seconds}초) 컷별 estimate_video_cost·합계·balance와 승인 문장을 보여 주고 승인받아 \`record.mjs 생성한도 영상 <크레딧> [컷 범위]\`.`,
      done.length ? 'Kling 4.0 Flash [금액]크레딧 승인, 남은 컷 영상 만들어 줘' : '영상 견적 보여 줘');
  }

  // 5~6단계 · 합본과 결과 확인
  const final = join(dir, FILES.최종);
  const newest = Math.max(...cuts.map(c => mtime(join(dir, clipFile(c.번호)))));
  const joinCmd = `\`join-clips.mjs <작품 폴더>${p.설정.자막 ? '' : ' --자막없음'}\``;
  if (!existsSync(final) || mtime(final) < newest) return p.설정.자동
    ? say('합본', 5, `자동 모드: 멈추지 말고 ${joinCmd}를 실행하세요.`)
    : say('합본', 5, `4단계 결과(컷별 MP4·검수.md)를 보여 주고, 합본 요청을 받으면 ${joinCmd}.`, '합본 만들어 줘');
  if (!p.결과확인) return say('결과 확인', 6, 'final.mp4를 보여 주고 사용자 검수 결과를 받으세요. 문제 컷은 `record.mjs 재생성 <컷>`, 이상 없으면 `record.mjs 확인`.', '검수 결과: 3번 컷 발음 정상, 화면 이상 없음');
  return say('완료', 6, `완성: final.mp4. 사용 크레딧은 \`record.mjs 사용\`으로 보고하세요.`);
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
      dir = newWork(resolve(source), resolve(extra));
      console.log(`작품 폴더: ${dir}`);
    } else {
      dir = resolve(dirArg);
      if (source) init(dir, resolve(source));
    }
    const step = decide(dir);
    if (existsSync(join(dir, FILES.진행))) {
      const p = loadProgress(dir);
      saveProgress(dir, { ...p, 단계: step.단계, 수업단계: step.수업, 다음: step.할일 });
    }
    console.log(format(step));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
