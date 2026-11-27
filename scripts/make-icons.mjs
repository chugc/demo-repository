/**
 * Renders the app icon at every size Linux packaging needs, without any native
 * image dependency: a tiny PNG encoder plus a hand-rasterised artwork that
 * matches public/favicon.svg (rounded blue tile + download arrow).
 *
 *   node scripts/make-icons.mjs   ->  build/icons/{16..1024}x{...}.png
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'build', 'icons');
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Draws the Chunarughat Govt. College mark at an arbitrary resolution with 4×4 supersampling. */
function renderIcon(size) {
  const px = Buffer.alloc(size * size * 4);
  const SS = size <= 48 ? 8 : 4; // supersample factor
  const radius = size * 0.235;
  const gradA = [79, 172, 254];
  const gradB = [0, 212, 255];
  const white = [255, 255, 255];

  // Signed distance to a rounded rectangle.
  const roundRectDist = (x, y, w, h, r) => {
    const dx = Math.abs(x - w / 2) - (w / 2 - r);
    const dy = Math.abs(y - h / 2) - (h / 2 - r);
    const ax = Math.max(dx, 0);
    const ay = Math.max(dy, 0);
    return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(dx, dy), 0) - r;
  };

  const inArrow = (x, y) => {
    const u = x / size;
    const v = y / size;
    // shaft
    if (u > 0.462 && u < 0.538 && v > 0.22 && v < 0.58) return true;
    // arrow head (two mirrored diagonal bars meeting at the tip)
    const headTop = 0.50;
    const headBottom = 0.72;
    const halfWidth = 0.185;
    if (v < headTop || v > headBottom) return false;
    const t = (v - headTop) / (headBottom - headTop); // 0 at top → 1 at tip
    const centre = 0.5;
    const width = halfWidth * (1 - t);
    return Math.abs(u - centre) <= width + 0.019;
  };

  const inBase = (x, y) => {
    const u = x / size;
    const v = y / size;
    return v > 0.78 && v < 0.83 && u > 0.255 && u < 0.745;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const fx = x + (sx + 0.5) / SS;
          const fy = y + (sy + 0.5) / SS;
          const d = roundRectDist(fx, fy, size, size, radius);
          if (d > 0.5) continue;
          const alpha = clamp01(0.5 - d);
          // diagonal gradient
          const t = clamp01((fx / size) * 0.55 + (fy / size) * 0.45);
          let color = mix(gradA, gradB, t);
          // soft top highlight
          const highlight = clamp01(1 - fy / (size * 0.55)) * 0.16;
          color = mix(color, white, highlight);
          if (inArrow(fx, fy) || inBase(fx, fy)) color = white;
          rSum += color[0] * alpha;
          gSum += color[1] * alpha;
          bSum += color[2] * alpha;
          aSum += alpha;
        }
      }
      const samples = SS * SS;
      const idx = (y * size + x) * 4;
      if (aSum <= 0) {
        px[idx] = 0;
        px[idx + 1] = 0;
        px[idx + 2] = 0;
        px[idx + 3] = 0;
        continue;
      }
      px[idx] = Math.round(rSum / aSum);
      px[idx + 1] = Math.round(gSum / aSum);
      px[idx + 2] = Math.round(bSum / aSum);
      px[idx + 3] = Math.round((aSum / samples) * 255);
    }
  }
  return encodePng(size, size, px);
}

fs.mkdirSync(OUT, { recursive: true });
for (const size of SIZES) {
  const file = path.join(OUT, `${size}x${size}.png`);
  fs.writeFileSync(file, renderIcon(size));
}
fs.copyFileSync(path.join(OUT, '512x512.png'), path.join(OUT, 'icon.png'));

// The browser extension loads its icons from its own folder (a pack file has to
// be self-contained), so mirror the same artwork there.
const EXT = path.join(ROOT, 'extension/icons');
fs.mkdirSync(EXT, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  fs.copyFileSync(path.join(OUT, `${size}x${size}.png`), path.join(EXT, `icon-${size}.png`));
}

console.log(`wrote ${SIZES.length + 1} icons to build/icons (${SIZES.join(', ')} px)`);
console.log('wrote 4 icons to extension/icons (16, 32, 48, 128 px)');
