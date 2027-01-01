import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { writePage } from '../scripts/page.mjs';
import { decide, format, init, LIMIT } from '../scripts/next.mjs';
import { claim, complete, run } from '../scripts/record.mjs';
import { fixture, tempDir } from './helpers.mjs';

const later = (file, seconds) => { const t = new Date(Date.now() + seconds * 1000); utimesSync(file, t, t); };

test('next.mjs는 단계마다 올바른 다음 행동 하나를 300자 이내로 낸다', async t => {
  const dir = join(tempDir(t), '제 권리거든요');
  const seen = [];
  const step = expect => {
    const s = decide(dir);
    const text = format(s);
    assert.ok([...text].length <= LIMIT && !text.includes('…'), `${s.단계}: ${[...text].length}자`);
    seen.push(s.단계);
    assert.equal(s.단계, expect, text);
    return s;
  };
  step('원문 접수');
  mkdirSync(dir, { recursive: true });
  init(dir, join(fixture, '대본.md'));
  assert.match(step('대본 작성').할일, /drama-writer/);
  writeFileSync(join(dir, '대본.md'), '제목 없음');
  assert.match(step('대본 검사').할일, /검사결과\.txt/);
  cpSync(join(fixture, '대본.md'), join(dir, '대본.md'));
  assert.match(step('콘티 작성').할일, /drama-director/);
  // 긴 클립 4개. 마지막 컷만 앞 컷 마지막 프레임에서 이어받게 바꿔 본다.
  writeFileSync(join(dir, '콘티.md'), readFileSync(join(fixture, '콘티.md'), 'utf8').replace(/(\| 4 \| 1 \| 4 \| 8 \|.*)아니오 \|/, '$1예 |'));
  assert.match(step('컷입력 작성').할일, /drama-builder/);
  cpSync(join(fixture, '컷입력.json'), join(dir, '컷입력.json'));
  const approval = step('사진 승인');
  assert.equal(approval.수업, 1);
  assert.equal(approval.사용자, '<사진 금액>크레딧 사진 승인');
  assert.match(approval.할일, /page\.mjs.*사진 6장 비용, 영상 4컷\(65초\).*사진승인/);
  assert.doesNotMatch(format(approval), /비용 견적 보여 줘/);
  assert.equal(decide(dir).단계, '사진 승인');
  assert.throws(() => claim(dir, '사진:한서아', 2), /남은 생성 한도 0/);
  await run(dir, '사진승인', ['15']);
  const pictures = step('기준 사진');
  assert.equal(pictures.수업, 2);
  assert.equal(pictures.사용자, undefined);
  assert.match(pictures.할일, /drama-image.*한서아,박팀장,사장,사무실,회의실,명품가방/);
  mkdirSync(join(dir, 'images/영상참조'), { recursive: true });
  claim(dir, [['사진:한서아', 2]]);
  assert.match(step('접수 확인').할일, /사진:한서아.*작업 ID가 없습니다/);
  await run(dir, '작업', ['사진:한서아=img']);
  claim(dir, ['박팀장', '사장', '사무실', '회의실'].map(id => [`사진:${id}`, 2]));
  await run(dir, '작업', ['박팀장', '사장', '사무실', '회의실'].map(id => `사진:${id}=img`));
  for (const id of ['한서아', '박팀장', '사장', '사무실', '회의실']) writeFileSync(join(dir, `images/영상참조/${id}.png`), 'x');
  assert.match(step('기준 사진').할일, /명품가방/);
  writeFileSync(join(dir, 'images/영상참조/명품가방.png'), 'x');

  // 사진 승인만으로는 영상을 제출할 수 없다. 남은 사진 한도는 영상으로 넘어가지 않는다.
  const video = step('영상 승인');
  assert.equal(video.수업, 2);
  assert.equal(video.사용자, '<영상 금액>크레딧 영상 승인');
  assert.throws(() => claim(dir, '컷:1', 1), /영상은 아직 승인받지 않았습니다/);
  await run(dir, '영상승인', ['20']);

  // 영상 승인 한 번으로 독립 컷을 모두 한꺼번에 제출한다. 이어받기 컷(4)은 앞 컷 결과를 기다린다.
  assert.match(step('컷 생성').할일, /제출할 컷 1,2,3\. 한꺼번에/);
  assert.throws(() => claim(dir, [1, 2, 3].map(n => [`컷:${n}`, 10])), /남은 생성 한도 20/);
  assert.match(step('컷 생성').할일, /제출할 컷 1,2,3/);
  claim(dir, [[`컷:1`, 7], [`컷:2`, 7], [`컷:3`, 6]]);
  await run(dir, '작업', [1, 2, 3].map(n => `컷:${n}=job-${n}`));
  assert.match(step('컷 수신').할일, /jobs_wait로 컷 1,2,3/);
  writeFileSync(join(dir, 'clip.mp4'), 'x');
  for (const n of [1, 2]) await complete(dir, `컷:${n}`, join(dir, 'clip.mp4'));
  assert.match(step('컷 수신').할일, /jobs_wait로 컷 3/);
  await complete(dir, '컷:3', join(dir, 'clip.mp4'));
  assert.match(step('이어받기 프레임').할일, /lastframe clips\/03\.mp4 04/);
  mkdirSync(join(dir, 'images/이어받기'), { recursive: true });
  writeFileSync(join(dir, 'images/이어받기/04.png'), 'x');
  step('생성 한도 추가');
  await run(dir, '영상승인', ['10']);
  assert.match(step('컷 생성').할일, /제출할 컷 4\./);
  claim(dir, '컷:4', 10); await run(dir, '작업', ['컷:4', 'job-4']);
  await complete(dir, '컷:4', join(dir, 'clip.mp4'));
  const join_ = step('합본');
  assert.equal(join_.사용자, undefined);
  assert.doesNotMatch(join_.할일, /자막없음/);
  writeFileSync(join(dir, 'final.mp4'), 'x');
  later(join(dir, 'final.mp4'), 5);
  const completed = step('완료');
  assert.match(completed.할일, /\d{6}_제 권리거든요\.mp4/);
  const delivery = completed.할일.match(/\d{6}_제 권리거든요\.mp4/)[0];
  assert.equal(readFileSync(join(dir, delivery), 'utf8'), 'x');
  assert.equal(decide(dir).할일, completed.할일);
  // 합본이 화면 확대를 대기로 남기면 완료 전에 한 번 거친다.
  writeFileSync(join(dir, '확대.json'), JSON.stringify({ 상태: '대기' }));
  assert.match(step('화면 확대').할일, /zoom\.mjs.*시트.*얼굴.*finish\.mjs/);
  // 대본에 엔딩 자막이 있으면 카드까지 넣게 안내한다.
  writeFileSync(join(dir, '엔딩자막.txt'), '끝\n');
  assert.match(step('화면 확대').할일, /finish\.mjs <작품 폴더> --카드/);
  rmSync(join(dir, '엔딩자막.txt'));
  writeFileSync(join(dir, '확대.json'), JSON.stringify({ 상태: '완료' }));
  step('완료');
  assert.equal(new Set(seen).size, 16);
});

test('소재 입력은 기획안 선택 → 이야기판 승인 → 대본 순서로 간다', async t => {
  const dir = join(tempDir(t), '새 작품');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '원문.txt'), '회사에서 연차 쓰는 걸로 팀장과 신입이 부딪히는 이야기');
  const step = expect => { const s = decide(dir); assert.equal(s.단계, expect, format(s)); assert.ok([...format(s)].length <= LIMIT); return s; };
  assert.doesNotMatch(step('대본 작성').할일, /할 일/);
  const idea = n => ({ 번호: n, 인물: '팀장과 신입', 갈등: '연차 독점', 결말형: '참교육', 보여주기: '달력 클로즈업' });
  writeFileSync(join(dir, '기획.json'), JSON.stringify({ 원문종류: '소재', 기획안: [idea(1), idea(2)], 선택: null, 이야기판: null, 승인: false }));
  step('기획 검사');
  writeFileSync(join(dir, '기획.json'), JSON.stringify({ 원문종류: '소재', 기획안: [idea(1), idea(2), idea(3)], 선택: null, 이야기판: null, 승인: false }));
  assert.equal(step('기획안 선택').사용자, '2번 기획안으로 해 줘');
  await run(dir, '기획', ['선택', '2']);
  assert.match(step('이야기판 작성').할일, /할 일: 이야기판/);
  const saved = JSON.parse(readFileSync(join(dir, '기획.json'), 'utf8'));
  saved.이야기판 = { 기: '신입이 연휴마다 연차', 승: '팀장 부탁 거절', 전: '포상 규칙', 결: '팀장이 규칙 실행' };
  writeFileSync(join(dir, '기획.json'), JSON.stringify(saved));
  step('이야기판 승인');
  await run(dir, '기획', ['수정', '결말을', '더', '통쾌하게']);
  assert.match(step('이야기판 작성').할일, /이야기판/);
  saved.수정요청 = ''; writeFileSync(join(dir, '기획.json'), JSON.stringify(saved));
  await run(dir, '기획', ['승인']);
  assert.match(step('대본 작성').할일, /할 일: 대본/);
  cpSync(join(fixture, '대본.md'), join(dir, '대본.md'));
  // 새로 쓴 대본은 콘티 전에 검수한다. 고치면 바뀐 대본을 다시 보여 준다.
  assert.equal(step('대본 검수').사용자, '대본 좋아, 콘티 만들어 줘');
  await run(dir, '수정', ['대본=마지막 대사를 세게', '콘티=컷 4: 뒷모습으로']);
  assert.match(step('대본 수정').할일, /drama-writer.*할 일: 대본 수정.*수정완료 대본/);
  await assert.rejects(run(dir, '수정완료', ['대본']), /바뀌지 않았습니다/);
  writeFileSync(join(dir, '대본.md'), readFileSync(join(dir, '대본.md'), 'utf8').replace('제 권리거든요.', '제 권리입니다.'));
  await run(dir, '수정완료', ['대본']);
  step('대본 검수');
  await run(dir, '검수', ['대본']);
  // 콘티가 없을 때 받은 컷 요청도 잃지 않는다.
  assert.match(step('콘티 작성').할일, /수정\.요청\.콘티도 반영/);
  cpSync(join(fixture, '콘티.md'), join(dir, '콘티.md'));
  cpSync(join(fixture, '컷입력.json'), join(dir, '컷입력.json'));
  step('사진 승인');
  // 여러 고칠 점은 대본 → 콘티 → 컷입력 차례로 한 번에 처리하고, 대본 검수에서 다시 멈추지 않는다.
  const edit = (f, a, b) => { const t = readFileSync(join(dir, f), 'utf8'); assert.ok(t.includes(a)); writeFileSync(join(dir, f), t.replaceAll(a, b)); };
  await assert.rejects(run(dir, '수정', ['사진:없음=남색으로']), /있는 사진: 한서아/);
  await run(dir, '수정', ['대본=장면 2: 말투', '콘티=컷 2: 돌아보며', '사진:한서아=남색 옷']);
  step('대본 수정');
  edit('대본.md', '저 피곤해서 먼저 갈게요.', '저 먼저 갈게요.');
  await run(dir, '수정완료', ['대본']);
  assert.match(step('콘티 수정').할일, /drama-director/);
  await assert.rejects(run(dir, '수정완료', ['컷입력']), /지금 고칠 파일은 콘티/);
  edit('콘티.md', '저 피곤해서 먼저 갈게요.', '저 먼저 갈게요.');
  edit('콘티.md', '| 3 | 1 | 3 | 3 |', '| 3 | 1 | 3 | 15 |');
  const p = JSON.parse(readFileSync(join(dir, '진행.json'), 'utf8'));
  writeFileSync(join(dir, '진행.json'), JSON.stringify({ ...p, 설정: { ...p.설정, 길이: 60 } })); // 77초 > 75초
  await run(dir, '수정완료', ['콘티']);
  assert.match(step('컷입력 수정').할일, /drama-builder/);
  assert.match(readFileSync(join(dir, '이전/콘티.md'), 'utf8'), /저 피곤해서/);
  await assert.rejects(run(dir, '수정완료', ['컷입력']), /프롬프트가 바뀌지|바뀌지 않았습니다/);
  edit('컷입력.json', '베이지 니트 원피스', '남색 니트 원피스');
  await assert.rejects(run(dir, '수정완료', ['컷입력']), /컷 2 프롬프트에 예전 대사가 남았습니다/);
  edit('컷입력.json', '저 피곤해서 먼저 갈게요.', '저 먼저 갈게요.');
  assert.equal(readFileSync(writePage(dir).files[0], 'utf8').match(/이번에 고침/g).length, 3); // 장면 2, 컷 2, 컷 3
  mkdirSync(join(dir, 'images/기준'), { recursive: true });
  mkdirSync(join(dir, 'images/영상참조'), { recursive: true });
  for (const id of ['한서아', '박팀장', '사장', '사무실', '회의실', '명품가방']) for (const f of ['기준', '영상참조']) writeFileSync(join(dir, `images/${f}/${id}.png`), 'x');
  await run(dir, '사진승인', ['10']);
  assert.match(await run(dir, '수정완료', ['컷입력']), /사진:한서아 재생성 대기[\s\S]*바뀐 컷: 2\./);
  assert.match(step('기준 사진').할일, /기준 사진 한서아"/);
});

test('끝까지 한 번에 승인하거나 예전에 승인한 작품은 영상 승인에서 멈추지 않는다', async t => {
  for (const old of [false, true]) {
    const dir = join(tempDir(t), '한번에');
    init(dir, join(fixture, '대본.md'));
    for (const f of ['대본.md', '콘티.md', '컷입력.json']) cpSync(join(fixture, f), join(dir, f));
    await run(dir, '생성한도', ['150']);
    if (old) {
      const p = JSON.parse(readFileSync(join(dir, '진행.json'), 'utf8'));
      delete p.영상승인;
      writeFileSync(join(dir, '진행.json'), JSON.stringify(p));
    }
    mkdirSync(join(dir, 'images/영상참조'), { recursive: true });
    for (const id of ['한서아', '박팀장', '사장', '사무실', '회의실', '명품가방']) writeFileSync(join(dir, `images/영상참조/${id}.png`), 'x');
    assert.equal(decide(dir).단계, '컷 생성');
    claim(dir, '컷:1', 10);
    await run(dir, '작업', ['컷:1=job-1']);
    await assert.rejects(run(dir, '수정', ['콘티=짧게']), /이미 영상을 제출/);
  }
});

test('확정 대본 흐름에는 기획 확인이 나타나지 않는다', t => {
  const dir = join(tempDir(t), '확정');
  init(dir, join(fixture, '대본.md'));
  writeFileSync(join(dir, '기획.json'), JSON.stringify({ 원문종류: '확정 대본' }));
  assert.equal(decide(dir).단계, '대본 작성');
});

test('새작품: 파일 이름 꼬리를 떼어 output/<제목> 폴더를 만들고 겹치면 번호를 붙인다', async () => {
  const { newWork, workTitle } = await import('../scripts/next.mjs');
  const { mkdtempSync, writeFileSync: write } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  assert.equal(workTitle('제 권리거든요_시연대본.txt'), '제 권리거든요');
  assert.equal(workTitle('x.txt', '# 연차 전쟁\n본문'), '연차 전쟁');
  const work = mkdtempSync(join(tmpdir(), 'lite-'));
  const src = join(work, '제 권리거든요_시연대본.txt');
  write(src, '팀장: 안녕\n');
  assert.equal(newWork(work, src), join(work, 'output', '제 권리거든요'));
  assert.equal(newWork(work, src), join(work, 'output', '제 권리거든요 2'));
});
