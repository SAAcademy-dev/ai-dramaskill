// 8비트 비인터레이스 PNG 읽기·쓰기(Node 표준 라이브러리만). 다른 형식은 ffmpeg로 읽는다.
import { deflateSync, inflateSync } from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export const isPng = (buf) => buf.length > 8 && buf.subarray(0, 8).equals(SIG);

/** 블록 단위로 트래버스: [{type, data, start, end}], end는 이 블록 뒤의 오프셋입니다(CRC 포함).*/
export function chunks(buf) {
  if (!isPng(buf)) throw new Error('PNG 파일이 아닙니다');
  const out = [];
  let off = 8;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    if (len > buf.length - off - 12) throw new Error('PNG 데이터 블록이 잘렸습니다');
    const type = buf.toString('ascii', off + 4, off + 8);
    out.push({ type, data: buf.subarray(off + 8, off + 8 + len), start: off, end: off + 12 + len });
    off += 12 + len;
    if (type === 'IEND') break;
  }
  return out;
}

export function pngInfo(buf) {
  const ihdr = chunks(buf).find((c) => c.type === 'IHDR');
  if (!ihdr) throw new Error('PNG에 IHDR이 없습니다');
  const d = ihdr.data;
  return { width: d.readUInt32BE(0), height: d.readUInt32BE(4), depth: d[8], colorType: d[9], interlace: d[12] };
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** RGB(A) 픽셀을 해결합니다. 8비트 깊이, 비인터레이스만 지원됩니다. 그렇지 않으면 null이 반환됩니다(게이트는 이를 명시적으로 건너뜁니다).*/
export function decode(buf) {
  const info = pngInfo(buf);
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[info.colorType];
  if (info.depth !== 8 || !bpp || info.interlace) return null;
  const { width: w, height: h } = info;
  const stride = w * bpp;
  const expected = h * (stride + 1);
  if (!expected || expected > 256 * 1024 * 1024) throw new Error('PNG 픽셀 크기를 확인하세요');
  const raw = inflateSync(Buffer.concat(chunks(buf).filter((c) => c.type === 'IDAT').map((c) => c.data)), { maxOutputLength: expected });
  if (raw.length !== expected) throw new Error('PNG에 필요한 픽셀 데이터가 없습니다');
  const px = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    if (f > 4) throw new Error('PNG 픽셀 필터가 잘못됐습니다');
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[x - bpp] : 0;
      const up = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const p = a + up - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
      const pred = [0, a, up, (a + up) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? up : c][f];
      out[x] = (line[x] + pred) & 255;
    }
    prev = out;
  }
  return { width: w, height: h, bpp, px };
}

/** 단색 RGB PNG 생성 - 자체 테스트용으로만 사용되며 자리 표시자 이미지를 호출하는 데도 편리합니다.*/
export function solidPng(w, h, rgb = [255, 255, 255], paint = null) {
  const stride = w * 3;
  const raw = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint ? paint(x, y) : rgb;
      const i = y * (stride + 1) + 1 + x * 3;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
