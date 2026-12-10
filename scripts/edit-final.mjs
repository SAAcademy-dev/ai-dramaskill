// 합본 후반 편집: 자막 입히기, 전체 음량 조절, 허락된 배경음악 섞기.
// 사용법: node edit-final.mjs <원본.mp4> <새파일.mp4> [--subtitles 자막.srt|.ass] [--gain dB] [--music 음원 dB]
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { probe } from './join-clips.mjs';
import { isMain } from './lib.mjs';

const FONT = process.platform === 'win32' ? 'Malgun Gothic' : process.platform === 'darwin' ? 'Apple SD Gothic Neo' : 'Noto Sans CJK KR';

export function editFinal(input, output, { subtitles, gain, music } = {}) {
  if (existsSync(output)) throw new Error('출력 파일이 이미 있습니다. 새 파일명을 지정하세요.');
  const { duration, video, audio } = probe(input);
  const dir = mkdtempSync(join(dirname(resolve(output)), '.edit-'));
  try {
    const vf = [];
    if (subtitles) {
      const ext = extname(subtitles).toLowerCase();
      const name = 'captions' + (ext === '.ass' || ext === '.ssa' ? ext : '.srt');
      copyFileSync(subtitles, join(dir, name)); // 한글·공백 경로 문제를 피하려고 고정 이름으로 복사해 상대 경로로 넘긴다.
      // 정렬 10 = 화면 중앙(기존 키트 수업 기준).
      vf.push(`subtitles=${name}:force_style='Alignment=10,FontName=${FONT},FontSize=14,Outline=2,Shadow=0'`);
    }
    const inputs = ['-i', resolve(input)];
    const audioFilters = [];
    let audioMap = '0:a?';
    if (music) {
      inputs.push('-stream_loop', '-1', '-i', resolve(music.file));
      const base = audio ? `[0:${audio.index}]aresample=48000,aformat=channel_layouts=stereo[o];` : '';
      audioFilters.push(`${base}[1:a:0]aresample=48000,aformat=channel_layouts=stereo,volume=${music.volume}dB,atrim=duration=${duration}[m];`
        + (audio ? '[o][m]amix=inputs=2:normalize=0' : '[m]anull') + `,alimiter=limit=0.98,apad,atrim=duration=${duration}${gain ? `,volume=${gain}dB` : ''}[mix]`);
      audioMap = '[mix]';
    } else if (gain && audio) {
      audioFilters.push(`[0:${audio.index}]volume=${gain}dB,alimiter=limit=0.98[mix]`);
      audioMap = '[mix]';
    }
    const temp = join(dir, 'edited.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', ...inputs,
      ...(audioFilters.length ? ['-filter_complex', audioFilters.join(';')] : []),
      '-map', `0:${video.index}`, '-map', audioMap,
      ...(vf.length ? ['-vf', vf.join(','), '-c:v', 'libx264'] : ['-c:v', 'copy']),
      ...(audioMap === '0:a?' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']), '-movflags', '+faststart', temp], { cwd: dir, windowsHide: true });
    probe(temp);
    linkSync(temp, resolve(output));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (isMain(import.meta.url)) try {
  const [input, output, ...args] = process.argv.slice(2);
  if (!input || !output?.toLowerCase().endsWith('.mp4')) throw new Error('사용법: node edit-final.mjs 원본.mp4 새파일.mp4 [--subtitles 자막] [--gain dB] [--music 음원 dB]');
  const options = {};
  while (args.length) {
    const flag = args.shift();
    if (flag === '--subtitles') options.subtitles = resolve(args.shift());
    else if (flag === '--gain') options.gain = Number(args.shift());
    else if (flag === '--music') options.music = { file: args.shift(), volume: Number(args.shift()) };
    else throw new Error('알 수 없는 옵션: ' + flag);
  }
  if (options.music && (!existsSync(options.music.file) || !Number.isFinite(options.music.volume))) throw new Error('음원 파일과 음량(dB)을 확인하세요.');
  if (options.gain !== undefined && !Number.isFinite(options.gain)) throw new Error('--gain에는 dB 숫자를 적으세요.');
  editFinal(input, output, options);
  console.log('저장: ' + resolve(output));
} catch (error) { console.error(error.message); process.exitCode = 1; }
