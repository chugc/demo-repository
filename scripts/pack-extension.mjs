#!/usr/bin/env node
/**
 * Packages the browser extension into a zip you can load in Chrome/Edge/Brave
 * (chrome://extensions → Developer mode → Load unpacked, or drag the zip onto
 * that page) and, later, upload to the Chrome Web Store.
 *
 *   node scripts/pack-extension.mjs
 *   # -> extension/chunarughat-download-manager-<version>.zip
 *
 * A plain zip is used on purpose: no dependency, and the Web Store accepts the
 * same file. `manifest.json` must stay at the archive root.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
// The extension ships with the app, so it follows the app's version — one
// version to bump, and the zip name in the docs/release cannot drift.
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
if (manifest.version !== APP_VERSION) {
  manifest.version = APP_VERSION;
  fs.writeFileSync(path.join(SRC, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

// Everything the extension needs at runtime, nothing else (no test files, no
// docs, and above all no previous zip).
const FILES = [
  'manifest.json',
  'background.js',
  'content.js',
  'media.js',
  'overlay.css',
  'popup.html',
  'popup.js',
  'icons/icon-16.png',
  'icons/icon-32.png',
  'icons/icon-48.png',
  'icons/icon-128.png',
];

const missing = FILES.filter((f) => !fs.existsSync(path.join(SRC, f)));
if (missing.length) {
  console.error(`  missing from the extension: ${missing.join(', ')}`);
  process.exit(1);
}

// --- minimal zip writer (deflate, fixed timestamps so builds are reproducible)
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01

const local = [];
const central = [];
let offset = 0;

for (const name of FILES) {
  const raw = fs.readFileSync(path.join(SRC, name));
  const deflated = zlib.deflateRawSync(raw, { level: 9 });
  const nameBuf = Buffer.from(name, 'utf8');
  const crc = crc32(raw);

  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4); // version needed
  header.writeUInt16LE(0, 6); // flags
  header.writeUInt16LE(8, 8); // deflate
  header.writeUInt16LE(DOS_TIME, 10);
  header.writeUInt16LE(DOS_DATE, 12);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(deflated.length, 18);
  header.writeUInt32LE(raw.length, 22);
  header.writeUInt16LE(nameBuf.length, 26);
  header.writeUInt16LE(0, 28);

  local.push(header, nameBuf, deflated);

  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(20, 4);
  entry.writeUInt16LE(20, 6);
  entry.writeUInt16LE(0, 8);
  entry.writeUInt16LE(8, 10);
  entry.writeUInt16LE(DOS_TIME, 12);
  entry.writeUInt16LE(DOS_DATE, 14);
  entry.writeUInt32LE(crc, 16);
  entry.writeUInt32LE(deflated.length, 20);
  entry.writeUInt32LE(raw.length, 24);
  entry.writeUInt16LE(nameBuf.length, 28);
  entry.writeUInt16LE(0, 30);
  entry.writeUInt16LE(0, 32);
  entry.writeUInt16LE(0, 34);
  entry.writeUInt16LE(0, 36);
  entry.writeUInt32LE(0, 38);
  entry.writeUInt32LE(offset, 42);
  central.push(entry, nameBuf);

  offset += header.length + nameBuf.length + deflated.length;
}

const centralBuf = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(FILES.length, 8);
end.writeUInt16LE(FILES.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);

const out = path.join(SRC, `chunarughat-download-manager-${manifest.version}.zip`);
fs.writeFileSync(out, Buffer.concat([...local, centralBuf, end]));

const kb = (n) => `${(n / 1024).toFixed(0)} kB`;
console.log(`\n  extension/chunarughat-download-manager-${manifest.version}.zip — ${kb(fs.statSync(out).size)}`);
console.log(`  ${FILES.length} files (mv${manifest.manifest_version}: ${manifest.name})`);
console.log('  load it: chrome://extensions → Developer mode → Load unpacked → pick extension/\n');
