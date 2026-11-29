/**
 * CGC Download Manager — Windows build.
 *
 * This is the *Download Manager alone*: the manager window, the browser
 * extension (bundled into the installer), and nothing else. No desktop shell,
 * no panel, no dock, no fake file system — a Windows user who installs this
 * gets a download manager, not a demo environment.
 *
 *   node scripts/build-windows.mjs            renderer + dist/win (run via electron)
 *   node scripts/build-windows.mjs --installer  also run electron-builder --win
 *
 * Why a separate Electron main instead of reusing electron/main.cjs:
 *   • the shell app loads index.html, which mounts the whole desktop;
 *   • this one loads win/index.html → renderer-windows.jsx, which mounts the
 *     DownloadManager component by itself and sizes its window to it;
 *   • it also pre-installs the extension from the app bundle, so "extension
 *     included" is literally true rather than a README instruction.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist', 'win');
const BUILD = path.join(ROOT, 'build', 'win');
const wantInstaller = process.argv.includes('--installer');

// ---------------------------------------------------------------- icons (.ico)
// electron-builder wants an .ico for Windows. Rather than add a native image
// dependency, reuse the PNGs scripts/make-icons.mjs already rasterised and wrap
// them in the (simple, well-documented) ICO container.

function icoFromPngs(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; // width (0 means 256)
    e[1] = size >= 256 ? 0 : size; // height
    e[2] = 0; // palette
    e[3] = 0; // reserved
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

function buildIcons() {
  fs.mkdirSync(BUILD, { recursive: true });
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = sizes
    .map((size) => {
      const file = path.join(ROOT, 'build', 'icons', `${size}x${size}.png`);
      return fs.existsSync(file) ? { size, data: fs.readFileSync(file) } : null;
    })
    .filter(Boolean);
  if (!pngs.length) throw new Error('build/icons is empty — run: node scripts/make-icons.mjs');
  const ico = path.join(BUILD, 'icon.ico');
  fs.writeFileSync(ico, icoFromPngs(pngs));
  return { ico, count: pngs.length };
}

// ------------------------------------------------------------- renderer bundle

async function buildRenderer() {
  fs.mkdirSync(OUT, { recursive: true });
  // CSS goes to its own file: the web bundle imports it too, and `dist/` is
  // git-ignored, so relying on some other build's side effect is how the app
  // ended up rendering as unstyled markup.
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'renderer-windows.jsx')],
    bundle: true,
    outfile: path.join(OUT, 'app.js'),
    // esbuild would otherwise emit dist/win/app.css; that is what index.html
    // links directly, so the `<link>` below is not optional.
    assetNames: 'assets/[name]-[hash]',
    format: 'iife',
    target: 'chrome120',
    jsx: 'automatic',
    minify: true,
    sourcemap: false,
    loader: { '.jsx': 'jsx', '.jpg': 'file', '.png': 'file', '.svg': 'file', '.woff2': 'file' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
  });
  const bytes = fs.statSync(path.join(OUT, 'app.js')).size;
  return bytes;
}

/**
 * win/index.html is deliberately tiny and local-only: no CDN, no network font,
 * no inline analytics. A download manager must open instantly and work offline,
 * which also means no CSP surprises when it is packaged.
 */
function writeHtml() {
  const html = `<!doctype html>
<html lang="en" data-theme="dark" data-shell="windows">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>CGC Download Manager</title>
    <link rel="icon" href="./favicon.svg" />
    <link rel="stylesheet" href="./app.css" />
    <style>
      html, body { margin: 0; height: 100%; background: #0b1020; color: #e8eefc; overflow: hidden; }
      body { font: 13px/1.45 system-ui, "Segoe UI", sans-serif; }
      #root { height: 100%; }
      .win-boot { display: grid; place-items: center; height: 100%; gap: 10px; }
      .win-boot .spin { width: 22px; height: 22px; border-radius: 50%; border: 2px solid #2b3a55; border-top-color: #4c8dff; animation: spin 0.8s linear infinite; }
      @keyframes spin { to { transform: rotate(360deg); } }
    </style>
  </head>
  <body>
    <div id="root"><div class="win-boot"><div class="spin"></div><div>Starting CGC Download Manager…</div></div></div>
    <script src="./app.js"></script>
  </body>
</html>`;
  fs.writeFileSync(path.join(OUT, 'index.html'), html);
  // The icon must sit beside index.html: the page is loaded as file:// inside
  // Electron and served from dist/win by the test, so `../public/...` is a 404
  // in both. That 404 was the first real CI failure of this build.
  fs.copyFileSync(path.join(ROOT, 'public', 'favicon.svg'), path.join(OUT, 'favicon.svg'));
}

// --------------------------------------------------------------- electron-builder

function runInstaller() {
  // --config electron-builder-win.yml is not optional: the root package.json
  // `build` block describes the *Linux* app (main: electron/main.cjs, files
  // including index.html and dist/**). Reusing it here would package the whole
  // demo desktop into a Windows installer.
  const args = ['--win', '--x64', '--publish', 'never', '--config', 'electron-builder-win.yml'];
  execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    // Unsigned build: do not go looking for a certificate on this machine.
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
  });
}

const icons = buildIcons();
const bytes = await buildRenderer();
writeHtml();

// The extension ships inside the app: copy the unpacked extension next to the
// renderer so electron/main-windows.cjs can load it from disk.
const extSrc = path.join(ROOT, 'extension');
const extDst = path.join(OUT, 'extension');
fs.rmSync(extDst, { recursive: true, force: true });
fs.cpSync(extSrc, extDst, { recursive: true });

console.log(`renderer  dist/win/app.js — ${(bytes / 1024).toFixed(1)} kB`);
console.log(`icons     build/win/icon.ico (${icons.count} sizes)`);
console.log(`extension dist/win/extension (unpacked, ${fs.readdirSync(extDst).length} files)`);

if (wantInstaller) {
  runInstaller();
} else {
  console.log('\nNo installer built. Add --installer to produce dist/CGC-Download-Manager-Setup-*.exe');
}
