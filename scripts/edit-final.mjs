// 합본 후반 편집: 자막 입히기, 전체 음량 조절, 허락된 배경음악 섞기.
// 사용법: node edit-final.mjs <원본.mp4> <새파일.mp4> [--subtitles 자막.srt|.ass] [--gain dB] [--music 음원 dB]
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { probe } from './join-clips.mjs';
import { isMain } from './lib.mjs';

// 대화 자막 줄의 세로 중심 위치(화면 위에서부터 비율). 모든 자막을 이 높이에 고정한다.
export const CAPTION_Y = 0.66;

export const FONT = process.platform === 'win32' ? 'Malgun Gothic' : process.platform === 'darwin' ? 'Apple SD Gothic Neo' : 'Noto Sans CJK KR';

export function editFinal(input, output, { subtitles, gain, music, zoom } = {}) {
  if (existsSync(output)) throw new Error('출력 파일이 이미 있습니다. 새 파일명을 지정하세요.');
  const { duration, video, audio } = probe(input);
  const dir = mkdtempSync(join(dirname(resolve(output)), '.edit-'));
  try {
    const vf = zoom ? [zoom] : []; // 확대는 자막보다 먼저 넣어 자막 크기와 높이를 지킨다.
    if (subtitles) {
      const ext = extname(subtitles).toLowerCase();
      // 한글·공백 경로 문제를 피하려고 고정 이름으로 작업 폴더에 두고 상대 경로로 넘긴다.
      if (ext === '.ass' || ext === '.ssa') {
        copyFileSync(subtitles, join(dir, 'captions' + ext));
        vf.push(`subtitles=captions${ext}`);
      } else {
        // SRT는 영상 크기 기준 ASS로 바꿔 모든 줄을 화면 높이 66% 지점에 고정한다.
        const rotation = video.side_data_list?.find(d => Number.isFinite(d.rotation))?.rotation ?? 0;
        const [w, h] = Math.abs(rotation) % 180 === 90 ? [video.height, video.width] : [video.width, video.height];
        writeFileSync(join(dir, 'captions.ass'), srtToAss(readFileSync(subtitles, 'utf8'), w, h));
        vf.push('subtitles=captions.ass');
      }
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

const assTime = t => {
  const cs = Math.max(0, Math.round(t * 100));
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

// SRT 자막을 영상 크기(width×height) 기준 ASS로 바꾼다. 줄 중심을 가로 가운데, 세로 CAPTION_Y에 고정하고
// 글자 크기와 외곽선은 기존 기준(높이 288 기준 14·2)을 화면 높이에 비례해 유지한다.
export function srtToAss(srt, width, height) {
  const seconds = s => { const [h, m, rest] = s.split(':'); return Number(h) * 3600 + Number(m) * 60 + Number(rest.replace(',', '.')); };
  const x = Math.round(width / 2), y = Math.round(height * CAPTION_Y);
  const size = Math.round(height * 14 / 288), outline = Math.max(1, Math.round(height * 2 / 288)), side = Math.round(width * 0.05);
  const events = srt.replace(/\r/g, '').split(/\n\s*\n/).flatMap(block => {
    const lines = block.trim().split('\n');
    const at = lines.findIndex(l => l.includes('-->'));
    if (at < 0) return [];
    const [from, to] = lines[at].split('-->').map(t => seconds(t.trim().split(/\s/)[0]));
    const text = lines.slice(at + 1).join('\\N').replace(/[{}]/g, '');
    return text ? [`Dialogue: 0,${assTime(from)},${assTime(to)},Default,,0,0,0,,{\\an5\\pos(${x},${y})}${text}`] : [];
  });
  return ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${width}`, `PlayResY: ${height}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
    `Style: Default,${FONT},${size},&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,${outline},0,5,${side},${side},0,1`, '',
    '[Events]', 'Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text', ...events, ''].join('\n');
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
