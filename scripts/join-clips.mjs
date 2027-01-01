// 컷 MP4를 콘티 순서대로 합본한다. 작품 폴더를 주면 컷입력.json 순서로 clips/NN.mp4를 합치고
// 화면 높이 66%에 고정한 대화 자막을 넣어 YYMMDD_제목.mp4를 만든다(자막 전 합본은 합본-자막전.mp4로 보관).
// 자막 시각은 클립마다 실제 말소리 구간에 맞추고, 말소리를 찾지 못한 클립만 콘티 기준으로 추정한다.
// 사용법: node join-clips.mjs <작품 폴더> [--자막없음]
//        node join-clips.mjs <결과.mp4> <01.mp4> [02.mp4 ...]
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { editFinal } from './edit-final.mjs';
import { clipFile, FILES, finalName, isMain, readJson, saveJson } from './lib.mjs';
import { dialogue } from './check.mjs';
import { syncDetail } from './caption-sync.mjs';
import { heardWords, trimmedTime } from './review.mjs';

export function probe(path) {
  const run = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], { encoding: 'utf8', windowsHide: true });
  if (run.error) throw run.error;
  const recover = `${basename(path)}의 영상을 읽을 수 없습니다. 이 파일만 다시 받으세요.`;
  if (run.status !== 0) throw new Error(recover);
  const info = JSON.parse(run.stdout);
  const video = info.streams?.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = info.streams?.find(s => s.codec_type === 'audio');
  if (!video?.width || !video.height) throw new Error(recover);
  const duration = Number(video.duration) || Number(info.format?.duration);
  if (!(duration > 0)) throw new Error(recover);
  return { path, video, audio, duration };
}

// 첫 클립 크기에 맞춰 24fps·48kHz 스테레오로 다시 인코딩해 잇는다. 오디오가 없는 클립은 무음으로 채운다.
export function joinClips(output, inputs) {
  if (!output || extname(output).toLowerCase() !== '.mp4' || !inputs.length) throw new Error('사용법: node join-clips.mjs <결과.mp4> <01.mp4> [02.mp4 ...]');
  if (existsSync(output)) throw new Error(`이미 결과 파일이 있습니다: ${output}`);
  const clips = inputs.map(probe);
  const first = clips[0].video;
  const rotation = first.side_data_list?.find(d => Number.isFinite(d.rotation))?.rotation ?? 0;
  const [w0, h0] = Math.abs(rotation) % 180 === 90 ? [first.height, first.width] : [first.width, first.height];
  const width = Math.ceil(w0 / 2) * 2, height = Math.ceil(h0 / 2) * 2;
  const filters = [], streams = [];
  clips.forEach(({ video, audio, duration }, i) => {
    filters.push(`[${i}:${video.index}]setpts=PTS-STARTPTS,fps=24,scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,`
      + `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${i}]`);
    filters.push(`${audio ? `[${i}:${audio.index}]asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,apad` : 'anullsrc=r=48000:cl=stereo'},atrim=duration=${duration}[a${i}]`);
    streams.push(`[v${i}][a${i}]`);
  });
  filters.push(`${streams.join('')}concat=n=${clips.length}:v=1:a=1[v][a]`);
  mkdirSync(dirname(output), { recursive: true });
  const tmpDir = mkdtempSync(join(dirname(output), '.join-'));
  try {
    const tmp = join(tmpDir, 'joined.mp4');
    const run = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', ...clips.flatMap(c => ['-i', c.path]),
      '-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+faststart', tmp],
    { encoding: 'utf8', windowsHide: true });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error(`합본을 저장할 수 없습니다: ${run.stderr.trim().split(/\r?\n/).at(-1)}`);
    probe(tmp);
    linkSync(tmp, output);
  } finally { rmSync(tmpDir, { recursive: true, force: true }); }
  return clips.map(c => c.duration);
}

const stamp = s => {
  const ms = Math.max(0, Math.round(s * 1000));
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

// 컷 대사를 SRT로 만든다. spoken[i]가 있으면 그 클립의 실제 말소리 시각을 쓰고,
// 없으면 실제 클립 길이에 맞춘 근사 시각(대사 글자 수 비율)을 쓴다.
export function subtitles(cuts, durations, spoken = []) {
  let at = 0, n = 0;
  const out = [];
  cuts.forEach((c, i) => {
    const d = durations[i];
    if (spoken[i]) {
      dialogue(c).forEach((l, j) => out.push(`${++n}\n${stamp(at + spoken[i][j][0])} --> ${stamp(at + spoken[i][j][1])}\n${l.대사}\n`));
      at += d;
      return;
    }
    // 대사가 여러 줄이면 글자 수 비율로 클립 길이를 나눈다.
    const lines = dialogue(c), start = at + Math.min(0.3, d * 0.1), span = d - Math.min(0.3, d * 0.1) - Math.min(0.2, d * 0.05);
    const total = lines.reduce((t, l) => t + l.대사.length, 0);
    // 숏이 여럿인 컷은 컷입력의 대사시각(콘티 숏 구간)을 실제 클립 길이에 맞춰 쓴다.
    const times = Array.isArray(c.대사시각) && c.대사시각.length === lines.length && c.초 > 0 ? c.대사시각 : null;
    if (times) {
      const k = d / c.초;
      lines.forEach((l, j) => out.push(`${++n}\n${stamp(at + Math.min(times[j][0] * k + 0.2, d))} --> ${stamp(at + Math.min(times[j][1] * k - 0.05, d))}\n${l.대사}\n`));
      at += d;
      return;
    }
    let from = start;
    for (const l of lines) {
      const to = from + span * l.대사.length / total;
      out.push(`${++n}\n${stamp(from)} --> ${stamp(to - (lines.length > 1 ? 0.05 : 0))}\n${l.대사}\n`);
      from = to;
    }
    at += d;
  });
  return out.join('\n');
}

export function joinProject(dir, { captions = true } = {}) {
  const cuts = readJson(join(dir, FILES.컷입력)).컷;
  const inputs = cuts.map(c => join(dir, clipFile(c.번호)));
  const lacking = cuts.filter((c, i) => !existsSync(inputs[i])).map(c => c.번호);
  if (lacking.length) throw new Error(`컷 ${lacking.join(',')}의 MP4가 없습니다.`);
  const plain = join(dir, '합본-자막전.mp4');
  rmSync(plain, { force: true });
  const durations = joinClips(plain, inputs);
  const p = readJson(join(dir, FILES.진행), {});
  const synced = cuts.map((c, i) => speechTimes(dir, c, inputs[i], durations[i])), spoken = synced.map(s => s.시각);
  const srt = subtitles(cuts, durations, spoken);
  const temp = mkdtempSync(join(dir, '.final-'));
  let name;
  try {
    const rendered = join(temp, '완성본.mp4');
    writeFileSync(join(dir, '자막.srt'), srt); // 자막을 끈 작품도 화면 확대가 대사 시각을 쓴다.
    if (captions && srt) {
      editFinal(plain, rendered, { subtitles: join(dir, '자막.srt'), font: p.설정?.자막글꼴 });
    } else linkSync(plain, rendered);
    name = finalName(dir);
    const final = join(dir, name);
    if (existsSync(final)) linkSync(final, join(dir, `final-이전-${basename(temp).slice('.final-'.length)}.mp4`));
    renameSync(rendered, final);
  } finally { rmSync(temp, { recursive: true, force: true }); }
  // 다음 단계(zoom.mjs)에서 화면 확대를 넣는다. 원본 유지 작품은 원본 편집을 지킨다.
  const zoom = p.설정?.확대 !== false && !['원본 유지', '얼굴만'].includes(p.참고?.방식);
  saveJson(join(dir, '확대.json'), { 상태: zoom ? '대기' : '건너뜀' });
  const total = durations.reduce((a, b) => a + b, 0);
  return `${name} 저장(${cuts.length}컷, ${total.toFixed(1)}초${captions && srt ? ', 자막 높이 66%' : ''}). 자막 전 합본: 합본-자막전.mp4`
    + (captions && srt ? syncNote(cuts, synced) : '');
}

// 한 컷의 대사 줄을 클립의 실제 말소리 시각에 맞춘다. 콘티 숏 구간(대사시각)은 줄을 찾을 범위로만 쓴다.
// 군말을 잘라 짧아진 클립은 자르기 전 길이로 맞춘 뒤 잘린 만큼 당긴다.
function speechTimes(dir, cut, clip, duration) {
  const lines = dialogue(cut).map(l => l.대사);
  if (!lines.length) return { 시각: null, 확실: true };
  const windows = Array.isArray(cut.대사시각) && cut.대사시각.length === lines.length
    ? cut.대사시각.map(w => w.map(trimmedTime(dir, cut.번호, duration, cut.초))) : [];
  try { return syncDetail(clip, lines, duration, windows, heardWords(dir, cut.번호)); } catch { return { 시각: null, 확실: false }; }
}

function syncNote(cuts, synced) {
  const talking = cuts.map((c, i) => dialogue(c).length ? i : -1).filter(i => i >= 0);
  const guessed = talking.filter(i => !synced[i].시각).map(i => cuts[i].번호);
  const unsure = talking.filter(i => synced[i].시각 && !synced[i].확실).map(i => cuts[i].번호);
  const check = unsure.length ? ` 컷 ${unsure.join(',')}은 말소리와 대사 짝이 확실하지 않습니다. 이 컷의 자막이 밀리지 않았는지 재생해 확인하세요.` : '';
  if (!guessed.length) return (unsure.length ? ' 자막 싱크: 실제 말소리 기준.' : ' 자막 싱크: 대사 컷 모두 실제 말소리 기준.') + check;
  return ` 자막 싱크: 대사 컷 ${talking.length}개 중 ${talking.length - guessed.length}개는 실제 말소리 기준, `
    + `컷 ${guessed.join(',')}은 말소리를 찾지 못해 콘티 기준 추정 시각입니다. 이 컷의 자막 시각을 재생해 확인하세요.` + check;
}

if (isMain(import.meta.url)) try {
  const args = process.argv.slice(2);
  const target = args[0] && resolve(args[0]);
  if (target && existsSync(target) && statSync(target).isDirectory()) console.log(joinProject(target, { captions: !args.includes('--자막없음') }));
  else { joinClips(target, args.slice(1).map(p => resolve(p))); console.log(`합본 저장: ${target}`); }
} catch (error) {
  console.error(error.code === 'ENOENT' && ['ffmpeg', 'ffprobe'].includes(error.path)
    ? `${error.path}를 찾을 수 없습니다. 설치한 뒤 ${error.path} -version으로 확인하세요.` : error.message);
  process.exitCode = 1;
}
