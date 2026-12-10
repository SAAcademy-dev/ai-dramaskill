// 영상 참조와 확인용 이미지를 가볍게 준비한다.
// - 여러 칸 설정 시트에서 대표 큰 칸(메인 뷰) 하나만 잘라 영상 참조로 쓴다. 원본 시트는 그대로 둔다.
// - 모델이 원본 PNG를 직접 읽지 않도록 긴 변 768px 이하의 확인용 사본과 모음, 클립 타일을 만든다.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode, isPng, solidPng } from './png.mjs';
import { projectFile, sha256 } from './lib.mjs';

export const PREVIEW_MAX = 768;
export const panelDir = 'images/영상참조';
export const previewDir = 'images/확인용';

// 8비트 PNG는 순수 Node로, 그 밖의 형식은 ffmpeg로 RGB 픽셀을 읽는다.
export function readPixels(bytes) {
  if (isPng(bytes)) {
    const image = decode(bytes);
    if (image) {
      const { width, height, bpp, px } = image;
      const rgb = Buffer.alloc(width * height * 3);
      for (let i = 0; i < width * height; i++) {
        const o = i * bpp;
        const [r, g, b] = bpp >= 3 ? [px[o], px[o + 1], px[o + 2]] : [px[o], px[o], px[o]];
        const a = bpp === 4 ? px[o + 3] : bpp === 2 ? px[o + 1] : 255;
        rgb[i * 3] = Math.round((r * a + 255 * (255 - a)) / 255);
        rgb[i * 3 + 1] = Math.round((g * a + 255 * (255 - a)) / 255);
        rgb[i * 3 + 2] = Math.round((b * a + 255 * (255 - a)) / 255);
      }
      return { width, height, rgb };
    }
  }
  const png = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'rgb24', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'],
    { input: bytes, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  const image = decode(png);
  if (!image || image.bpp !== 3) throw new Error('이미지 픽셀을 읽을 수 없습니다.');
  return { width: image.width, height: image.height, rgb: image.px };
}

const encode = ({ width, height, rgb }) => solidPng(width, height, undefined, (x, y) => {
  const i = (y * width + x) * 3;
  return [rgb[i], rgb[i + 1], rgb[i + 2]];
});

function crop(image, { x, y, width, height }) {
  const rgb = Buffer.alloc(width * height * 3);
  for (let row = 0; row < height; row++) {
    image.rgb.copy(rgb, row * width * 3, ((y + row) * image.width + x) * 3, ((y + row) * image.width + x + width) * 3);
  }
  return { width, height, rgb };
}

// 영역 평균으로 줄인다. 확인용 사본이므로 속도보다 단순함을 우선한다.
export function shrink(image, max = PREVIEW_MAX) {
  const scale = Math.min(1, max / Math.max(image.width, image.height));
  if (scale === 1) return image;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y / scale), y1 = Math.max(y0 + 1, Math.min(image.height, Math.floor((y + 1) / scale)));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x / scale), x1 = Math.max(x0 + 1, Math.min(image.width, Math.floor((x + 1) / scale)));
      const sum = [0, 0, 0];
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) {
        const i = (sy * image.width + sx) * 3;
        sum[0] += image.rgb[i]; sum[1] += image.rgb[i + 1]; sum[2] += image.rgb[i + 2];
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * width + x) * 3;
      rgb[o] = Math.round(sum[0] / n); rgb[o + 1] = Math.round(sum[1] / n); rgb[o + 2] = Math.round(sum[2] / n);
    }
  }
  return { width, height, rgb };
}

// 칸 경계선 찾기: 일정 구간에서 거의 한 색인 얇은 줄이고, 양옆에는 그림이 있어야 한다.
// 단색 사진이나 넓은 벽처럼 경계가 아닌 균일 영역은 폭 제한과 양옆 조건으로 걸러낸다.
function dividers(length, span, uniform) {
  const maxWidth = Math.max(2, Math.round(length * 0.03));
  const found = [];
  let start = -1;
  for (let i = 0; i <= length; i++) {
    const flat = i < length && uniform(i, span);
    if (flat && start < 0) start = i;
    if (!flat && start >= 0) {
      const end = i - 1;
      if (start > 0 && i < length && end - start + 1 <= maxWidth && !uniform(start - 1, span) && !uniform(i, span)) found.push({ start, end });
      start = -1;
    }
  }
  return found;
}

export function mainPanel(image) {
  const { width: w, height: h, rgb } = image;
  if (w < 32 || h < 32) return null;
  const gray = (x, y) => { const i = (y * w + x) * 3; return (rgb[i] * 299 + rgb[i + 1] * 587 + rgb[i + 2] * 114) / 1000; };
  const tolerance = 24;
  const column = (x, [a, b]) => { let lo = 255, hi = 0; for (let y = a; y < b; y++) { const v = gray(x, y); if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo <= tolerance; };
  const row = (y, [a, b]) => { let lo = 255, hi = 0; for (let x = a; x < b; x++) { const v = gray(x, y); if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo <= tolerance; };
  const vertical = dividers(w, [Math.round(h * 0.03), Math.round(h * 0.6)], column).find(d => d.start >= w * 0.3 && d.end <= w * 0.97);
  const horizontal = dividers(h, [Math.round(w * 0.03), Math.round(w * 0.6)], row).find(d => d.start >= h * 0.3 && d.end <= h * 0.97);
  if (!vertical && !horizontal) return null;
  return { x: 0, y: 0, width: vertical ? vertical.start : w, height: horizontal ? horizontal.start : h };
}

// 생성 단계의 고정 레이아웃(image.panel, 0~1 비율)이 있으면 그것을 쓴다. false면 자르지 않는다.
function fixedPanel(panel, image) {
  if (panel === undefined || panel === null) return undefined;
  if (panel === false || panel === 'whole') return null;
  const { x = 0, y = 0, width, height } = panel;
  if (![x, y, width, height].every(n => Number.isFinite(n) && n >= 0 && n <= 1) || !width || !height || x + width > 1 || y + height > 1) {
    throw new Error('image.panel은 0~1 비율의 x, y, width, height로 적으세요.');
  }
  return { x: Math.round(x * image.width), y: Math.round(y * image.height),
    width: Math.max(1, Math.round(width * image.width)), height: Math.max(1, Math.round(height * image.height)) };
}

function writeOnce(path, bytes) {
  if (!existsSync(path)) writeFileSync(path, bytes, { flag: 'wx' });
  else if (!readFileSync(path).equals(bytes)) throw new Error('기존 확인용 파일의 내용이 달라졌습니다: ' + path);
}

const stem = file => basename(file, extname(file));

// 영상 참조 PNG를 images/영상참조/<이름>.png로 만든다. 여러 칸 시트면 대표 큰 칸만 자르고, 한 장짜리면 그대로 복사한다.
// 원본은 건드리지 않는다. panel: 0~1 비율 {x,y,width,height}, false/'whole'(자르지 않음), 생략(자동 감지).
export function videoReference(project, ref, panel, name = stem(ref)) {
  const bytes = readFileSync(projectFile(project, ref));
  const image = readPixels(bytes);
  const box = fixedPanel(panel, image);
  const area = box === undefined ? mainPanel(image) : box;
  const file = `${panelDir}/${name}.png`;
  mkdirSync(projectFile(project, panelDir), { recursive: true });
  writeFileSync(projectFile(project, file), area ? encode(crop(image, area)) : encode(image));
  return area ? { file, source: ref, panel: area } : { file, source: ref };
}

// 확인용 사본(긴 변 768px 이하). 여러 장이면 한 장 모음으로 묶는다.
export function previewImage(project, files, max = PREVIEW_MAX) {
  if (!files.length) throw new Error('확인할 이미지를 지정하세요.');
  const images = files.map(f => readPixels(readFileSync(projectFile(project, f))));
  let out;
  if (images.length === 1) out = shrink(images[0], max);
  else {
    const cols = Math.ceil(Math.sqrt(images.length));
    const rows = Math.ceil(images.length / cols);
    const cell = Math.floor((max - 4 * (cols + 1)) / cols);
    const cellH = Math.min(cell, Math.floor((max - 4 * (rows + 1)) / rows));
    const width = cols * cell + 4 * (cols + 1), height = rows * cellH + 4 * (rows + 1);
    const rgb = Buffer.alloc(width * height * 3, 255);
    images.forEach((image, i) => {
      const scale = Math.min(1, cell / image.width, cellH / image.height);
      const fit = shrink(image, Math.max(1, Math.floor(Math.max(image.width, image.height) * scale)));
      const ox = 4 + (i % cols) * (cell + 4) + Math.floor((cell - fit.width) / 2);
      const oy = 4 + Math.floor(i / cols) * (cellH + 4) + Math.floor((cellH - fit.height) / 2);
      for (let y = 0; y < fit.height; y++) fit.rgb.copy(rgb, ((oy + y) * width + ox) * 3, y * fit.width * 3, (y + 1) * fit.width * 3);
    });
    out = { width, height, rgb };
  }
  const bytes = encode(out);
  const label = files.length === 1 ? stem(files[0]) : `모음-${files.length}장`;
  const name = `${previewDir}/${label}-${sha256(bytes).slice(0, 12)}.png`;
  mkdirSync(projectFile(project, previewDir), { recursive: true });
  writeOnce(projectFile(project, name), bytes);
  return { file: name, width: out.width, height: out.height };
}

// 컷 검수용 타일 한 장: 클립 전체에서 고르게 뽑은 프레임을 긴 변 768px 이하로 묶는다.
export function clipTile(project, clip, count = 6, max = PREVIEW_MAX) {
  if (!Number.isInteger(count) || count < 2 || count > 12) throw new Error('타일 프레임 수는 2~12장으로 지정하세요.');
  const source = projectFile(project, clip);
  const duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', source], { encoding: 'utf8', windowsHide: true }).trim());
  if (!(duration > 0)) throw new Error('클립 길이를 읽을 수 없습니다: ' + clip);
  const cols = count <= 4 ? count : Math.ceil(count / 2);
  const rows = Math.ceil(count / cols);
  const cell = Math.floor(max / cols) - 4;
  const name = `${previewDir}/${stem(clip)}-타일-${sha256(readFileSync(source)).slice(0, 12)}.jpg`;
  mkdirSync(projectFile(project, previewDir), { recursive: true });
  const target = projectFile(project, name);
  if (!existsSync(target)) {
    execFileSync('ffmpeg', ['-v', 'error', '-i', source, '-vf',
      `fps=${count / duration},scale=${cell}:${cell}:force_original_aspect_ratio=decrease,pad=${cell}:${cell}:(ow-iw)/2:(oh-ih)/2:white,tile=${cols}x${rows}:padding=4:color=white`,
      '-frames:v', '1', '-q:v', '4', target], { windowsHide: true });
  }
  return { file: name, frames: count, seconds: duration };
}

// 이어받기 컷의 시작 프레임: 앞 컷의 마지막 프레임을 images/이어받기/<NN>.png로 저장한다.
export function lastFrame(project, clip, cut) {
  const file = `images/이어받기/${String(cut).padStart(2, '0')}.png`;
  mkdirSync(projectFile(project, 'images/이어받기'), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-sseof', '-0.1', '-i', projectFile(project, clip), '-update', '1', '-frames:v', '1', projectFile(project, file)], { windowsHide: true });
  return { file, preview: previewImage(project, [file]).file };
}

const ratio = text => text === undefined ? undefined : text === 'whole' ? false
  : (([x, y, width, height]) => ({ x, y, width, height }))(text.split(',').map(Number));

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [project, command, ...rest] = process.argv.slice(2);
    if (!project || !rest.length) throw new Error('사용법: node reference-image.mjs <작품 폴더> <preview|panel|tile|lastframe> <작품 안 경로...> [panel: x,y,w,h|whole] [tile: 장수] [lastframe: 컷 번호]');
    const folder = resolve(project);
    let result = null;
    if (command === 'preview') result = previewImage(folder, rest.flatMap(p => existsSync(projectFile(folder, p)) && statSync(projectFile(folder, p)).isDirectory()
      ? readdirSync(projectFile(folder, p)).filter(f => /\.(png|jpe?g|webp)$/i.test(f)).sort().map(f => `${p}/${f}`) : [p]));
    if (command === 'panel' && rest.length <= 2) {
      result = videoReference(folder, rest[0], ratio(rest[1]));
      result.preview = previewImage(folder, [result.file]).file;
    }
    if (command === 'lastframe' && rest.length === 2) result = lastFrame(folder, rest[0], Number(rest[1]));
    if (command === 'tile' && rest.length <= 2) result = clipTile(folder, rest[0], rest[1] === undefined ? 6 : Number(rest[1]));
    if (!result) throw new Error('preview, panel, tile 중 하나와 경로를 지정하세요.');
    console.log(JSON.stringify(result));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
