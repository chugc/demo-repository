/**
 * The "download manager™" icon, rasterised from scratch.
 *
 *   node scripts/make-dm-icons.mjs   ->  dm/build/icons/{16..256}.png + icon.ico
 *
 * The artwork is the app's own mark, not a dark tile: the mint→cyan gradient
 * that `dm/ui/style.css` uses for `.brand .mark` and the extension's popup mark,
 * with a deep-ink down arrow and a bar under it. The first version put that
 * arrow on a graphite tile, which made the icon a dark square on the taskbar and
 * on the extension's toolbar; the brand is the gradient, so the gradient is the
 * tile. The arrow is drawn in `--accent-ink` (#04231d) for the same reason it is
 * in the UI: white on mint is thin, ink on mint is legible at 16 px.
 *
 * No native image library: the PNG encoder and the supersampling are here.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dm', 'build', 'icons');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, sum]);
}

function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// Palette: the brand gradient as the tile, deep ink for the mark
// (dm/ui/style.css: --accent #63f1c7, --accent-2 #38bdf8, --accent-ink #04231d).
const TILE_A = [99, 241, 199];
const TILE_B = [56, 189, 248];
const INK = [4, 35, 29];
const WHITE = [255, 255, 255];

function renderIcon(size) {
  const px = Buffer.alloc(size * size * 4);
  const SS = size <= 48 ? 8 : 4;
  const radius = size * 0.24;

  const roundRect = (x, y, inset, r) => {
    const dx = Math.abs(x - size / 2) - (size / 2 - inset - r);
    const dy = Math.abs(y - size / 2) - (size / 2 - inset - r);
    const ax = Math.max(dx, 0);
    const ay = Math.max(dy, 0);
    return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(dx, dy), 0) - r;
  };

  // Geometry as fractions of the tile.
  const inShaft = (u, v) => u > 0.455 && u < 0.545 && v > 0.20 && v < 0.52;
  const inHead = (u, v) => {
    if (v < 0.46 || v > 0.70) return false;
    const t = (v - 0.46) / (0.70 - 0.46);
    return Math.abs(u - 0.5) <= 0.20 * (1 - t) + 0.02;
  };
  const inBar = (u, v) => v > 0.755 && v < 0.815 && u > 0.26 && u < 0.74;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const fx = x + (sx + 0.5) / SS;
          const fy = y + (sy + 0.5) / SS;
          const d = roundRect(fx, fy, size * 0.04, radius);
          if (d > 0.5) continue;
          const alpha = clamp01(0.5 - d);
          const u = fx / size;
          const v = fy / size;
          // background: the mint→cyan gradient, lit from the top-left exactly as
          // the CSS `linear-gradient(150deg, …)` next to the name
          let col = mix(TILE_A, TILE_B, clamp01(u * 0.42 + v * 0.58));
          col = mix(col, WHITE, clamp01(1 - v / 0.6) * 0.10);
          // the arrow, in ink
          const onArrow = inShaft(u, v) || inHead(u, v);
          if (onArrow) col = INK;
          // the bar under it, ink with a quiet centre so it reads as progress
          if (inBar(u, v)) {
            const t = clamp01((u - 0.26) / 0.48);
            col = mix(INK, mix(INK, WHITE, 0.35), Math.sin(t * Math.PI) * 0.55);
          }
          r += col[0] * alpha;
          g += col[1] * alpha;
          b += col[2] * alpha;
          a += alpha;
        }
      }
      const i = (y * size + x) * 4;
      if (a <= 0) continue;
      px[i] = Math.round(r / a);
      px[i + 1] = Math.round(g / a);
      px[i + 2] = Math.round(b / a);
      px[i + 3] = Math.round((a / (SS * SS)) * 255);
    }
  }
  return encodePng(size, size, px);
}

/** Multi-size .ico; same container format the other build's script writes. */
function icoFromPngs(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

fs.mkdirSync(OUT, { recursive: true });
const pngs = SIZES.map((size) => {
  const data = renderIcon(size);
  fs.writeFileSync(path.join(OUT, `${size}x${size}.png`), data);
  return { size, data };
});
fs.copyFileSync(path.join(OUT, '256x256.png'), path.join(OUT, 'icon.png'));

// The extension is a self-contained folder — Chrome loads icons from it, not
// from dm/build — so the same artwork is mirrored there. Keeping two copies by
// hand is how the toolbar ends up showing last month's icon.
const EXT = path.join(ROOT, 'dm', 'extension', 'icons');
fs.mkdirSync(EXT, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  fs.copyFileSync(path.join(OUT, `${size}x${size}.png`), path.join(EXT, `${size}.png`));
}
fs.writeFileSync(path.join(ROOT, 'dm', 'build', 'icon.ico'), icoFromPngs(pngs.filter((p) => p.size >= 32 || p.size === 16)));
console.log(`wrote ${SIZES.length} PNGs and a ${pngs.length}-size .ico to dm/build`);
console.log('wrote 4 icons to dm/extension/icons (16, 32, 48, 128 px)');
