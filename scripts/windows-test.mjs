/**
 * Checks for the Windows-only build (CGC Download Manager, no desktop shell).
 *
 *   node scripts/windows-test.mjs
 *
 * Three layers, cheapest first:
 *
 *   1. the build outputs exist and are self-contained (no CDN, no missing CSS);
 *   2. the packaging config really points at the Windows entry and an .ico;
 *   3. the renderer actually *runs* in Chromium: the Download Manager mounts,
 *      nothing from the desktop shell is there, and the engine still accepts
 *      100 parts.
 *
 * Layer 3 needs a browser. It is skipped (loudly, with the reason) when there
 * is none, which is why the CI job installs puppeteer-core first.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist', 'win');
const results = [];
const check = (name, fn) => {
  let ok = false;
  let detail;
  try {
    const r = fn();
    if (r && typeof r === 'object' && 'ok' in r) {
      ok = !!r.ok;
      detail = r.detail;
    } else ok = !!r;
  } catch (err) {
    detail = err.message;
  }
  results.push({ name, ok, detail });
};

// ---------------------------------------------------------------- 1. artefacts
check('the Windows renderer was built', () => {
  const js = path.join(OUT, 'app.js');
  const css = path.join(OUT, 'app.css');
  return {
    ok: fs.existsSync(js) && fs.existsSync(css) && fs.statSync(js).size > 100 * 1024 && fs.statSync(css).size > 20 * 1024,
    detail: `${Math.round(fs.statSync(js).size / 1024)} kB js, ${Math.round(fs.statSync(css).size / 1024)} kB css`,
  };
});

check('index.html links its own stylesheet', () => {
  const html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
  return { ok: /<link[^>]+href="\.\/app\.css"/.test(html) && /<script[^>]+src="\.\/app\.js"/.test(html) };
});

check('every local file index.html references exists', () => {
  // The favicon pointed at ../public/favicon.svg, which is fine in a full
  // `npm run build` tree and a 404 in a clean CI checkout — the build must be
  // self-contained, so check each reference resolves inside dist/win.
  const html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith('http'));
  const missing = refs.filter((rel) => !fs.existsSync(path.join(OUT, rel.replace(/^\.\//, ''))));
  return { ok: missing.length === 0, detail: missing.length ? `missing ${missing.join(', ')}` : refs.join(', ') };
});

check('the page loads nothing from the network', () => {
  const html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(OUT, 'app.js'), 'utf8');
  const remote = [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map((m) => m[1]);
  const cdn = /fonts\.googleapis|cdn\.jsdelivr|unpkg\.com/.test(js);
  return { ok: remote.length === 0 && !cdn, detail: remote.join(', ') || 'offline' };
});

check('the bundled extension is complete', () => {
  const dir = path.join(OUT, 'extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const bg = fs.existsSync(path.join(dir, 'background.js'));
  const content = fs.existsSync(path.join(dir, 'content.js'));
  const icons = manifest.icons && Object.values(manifest.icons).every((rel) => fs.existsSync(path.join(dir, rel)));
  return { ok: bg && content && icons, detail: `${manifest.name} ${manifest.version}` };
});

check('the icon is a real multi-size .ico', () => {
  const buf = fs.readFileSync(path.join(ROOT, 'build', 'win', 'icon.ico'));
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  // The PNG payload starts after the 6-byte header and the directory entry
  // (16 bytes each), not at a fixed offset — an early version of this check
  // read the directory bytes and called a valid file broken.
  const firstOffset = buf.readUInt32LE(6 + 12);
  const first = buf.subarray(firstOffset, firstOffset + 4).toString('latin1');
  // every entry must point inside the file
  let inRange = true;
  for (let i = 0; i < count; i += 1) {
    const o = 6 + i * 16;
    const size = buf.readUInt32LE(o + 8);
    const off = buf.readUInt32LE(o + 12);
    if (off + size > buf.length) inRange = false;
  }
  return { ok: type === 1 && count >= 4 && first === '\x89PNG' && inRange, detail: `${count} sizes, ${buf.length} bytes` };
});

// ---------------------------------------------------------------- 2. packaging
check('the Windows builder config is separate from the Linux one', () => {
  // This is the check that matters most in this file. The root package.json
  // describes the Linux desktop app; if `--win` used it, the installer would
  // ship the whole demo shell. The Windows config must exist, must name the
  // Windows main, and must not include index.html or dist/app.js.
  const cfg = fs.readFileSync(path.join(ROOT, 'electron-builder-win.yml'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const targets = [...cfg.matchAll(/target: (nsis|portable)/g)].map((m) => m[1]);
  const leaks = pkg.build?.files?.some((f) => /^index\.html$|dist\/\*\*/.test(f)) && !pkg.build?.win;
  return {
    ok:
      /main: electron\/main-windows\.cjs/.test(cfg) &&
      // list entries only: the file's own comment explains why dist/** is absent
      !/^\s+- index\.html\s*$/m.test(cfg.replace(/^\s*#.*$/gm, '')) &&
      !/^\s+- dist\/app\.js\s*$/m.test(cfg.replace(/^\s*#.*$/gm, '')) &&
      targets.includes('nsis') &&
      targets.includes('portable') &&
      /icon: build\/win\/icon\.ico/.test(cfg) &&
      // and the Linux block is untouched
      pkg.main === 'electron/main.cjs' &&
      !pkg.build?.win,
    detail: `${targets.join(' + ')}, main=main-windows.cjs`,
  };
});

check('the Windows entry point is a separate Electron main', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main-windows.cjs'), 'utf8');
  return {
    ok: /dist', 'win', 'index\.html'/.test(main) && /loadExtension/.test(main) && /contextIsolation: true/.test(main),
  };
});

check('YouTube/Facebook support is wired into the Windows app', () => {
  // The user's complaint was that this build could not download a YouTube
  // video. The extractor has to be in the package, registered over IPC, and
  // exposed on the preload bridge — all three, or the feature is not there.
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main-windows.cjs'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  const mediaPath = path.join(ROOT, 'electron', 'media.cjs');
  return {
    ok:
      fs.existsSync(mediaPath) &&
      /require\('\.\/media\.cjs'\)/.test(main) &&
      /cgc:media-resolve/.test(main) &&
      /cgc:media-start/.test(main) &&
      /mediaStart:/.test(preload) &&
      /mediaResolve:/.test(preload),
  };
});

check('the extension is visible and usable from inside the app', () => {
  // The user's complaint: the extension was bundled but *invisible* — Electron
  // has no toolbar, so a loaded extension had no icon, no window, nothing to
  // click, and no way to tell whether it had loaded at all. Three things make it
  // visible: a sidebar panel, a menu item, and an export of the folder for Chrome.
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main-windows.cjs'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'src', 'apps', 'DownloadManager.jsx'), 'utf8');
  return {
    ok:
      /Browser extension…/.test(main) &&           // View menu entry
      /cgc:extension-export/.test(main) &&          // copy the folder somewhere findable
      /extensionExport/.test(preload) &&
      /extensionInfo/.test(preload) &&
      /Browser extension/.test(app) &&              // sidebar entry
      /ExtensionDialog/.test(app) &&
      /Load unpacked/.test(app),
    detail: 'sidebar entry + View menu + copy-to-Downloads',
  };
});

check('a failed extension load is explained, not silent', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main-windows.cjs'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'src', 'apps', 'DownloadManager.jsx'), 'utf8');
  return {
    ok: /extension\.log/.test(main) && /getAllExtensions/.test(main) && /Not loaded in this app/.test(app),
    detail: 'logged to extension.log, verified against the session',
  };
});

check('the extractor can install itself without admin rights', () => {
  const media = fs.readFileSync(path.join(ROOT, 'electron', 'media.cjs'), 'utf8');
  // It must download into the *user* folder, never Program Files.
  return {
    ok: /installDir\(\)/.test(media) && /userData/.test(media) && /yt-dlp\.exe/.test(media) && /\.part/.test(media),
    detail: 'per-user folder, .part then rename',
  };
});

check('the renderer mounts only the Download Manager', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer-windows.jsx'), 'utf8');
  return {
    ok: /apps\/DownloadManager\.jsx/.test(src) && !/Desktop\.jsx|shell\/Dock|TopPanel/.test(src),
  };
});

// ------------------------------------------------------- 3. it actually runs
function serve(root) {
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.png': 'image/png' };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    let file = path.join(root, url);
    if (url.endsWith('/')) file = path.join(file, 'index.html');
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/**
 * Find a browser the way the QA suite does, but survive a missing one: on a
 * developer machine without Chrome the static checks are still worth running,
 * while CI sets the path explicitly and E2E_REQUIRED=1 to make a skip a failure.
 * The previous version threw on a missing path and reported "skipped" as a
 * pass — which is how a broken job went green-looking.
 */
function findBrowser() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/tmp/chromium',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

let browser = null;
try {
  const { default: puppeteer } = await import('puppeteer-core');
  const exe = findBrowser();
  if (!exe) throw new Error('no Chrome/Chromium found; set PUPPETEER_EXECUTABLE_PATH');
  // Same headless mode as the QA suite: 'shell' is what the CI Chrome supports
  // and what the screenshots in docs/ were captured with.
  browser = await puppeteer.launch({
    executablePath: exe,
    headless: process.env.E2E_HEADFUL ? false : 'shell',
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--force-color-profile=srgb',
      // keep raster work on so a freshly mounted window is not a blank capture
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=CalculateNativeWinOcclusion',
      '--run-all-compositor-stages-before-draw',
    ],
  });
  const server = await serve(OUT);
  const port = server.address().port;
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.setViewport({ width: 1200, height: 760 });
  console.log(`::group::stage: boot (${exe})`);
  await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 900));

  console.log('::group::stage: mount');
  const state = await page.evaluate(() => ({
    toolbar: !!document.querySelector('.dm-toolbar'),
    nav: document.querySelectorAll('.dm-nav-item').length,
    shell: !!document.querySelector('.gpanel') || !!document.querySelector('.dock') || !!document.querySelector('.desktop'),
    titlebar: !!document.querySelector('.win-titlebar'),
    styled: getComputedStyle(document.querySelector('.dm-toolbar') || document.body).display !== 'block',
    rows: document.querySelectorAll('.dm-row').length,
  }));
  check('the manager mounts full-window', () => ({ ok: state.toolbar && state.nav >= 8 && state.styled, detail: `${state.nav} nav items, ${state.rows} rows` }));
  check('no desktop shell leaks into the Windows build', () => ({ ok: state.shell === false }));
  check('the native title bar renders', () => state.titlebar);

  // The 100-part rule has to hold in this build too — it is the same engine.
  console.log('::group::stage: parts');
  const parts = await page.evaluate(async () => {
    document.querySelector('.dm-toolbar .btn.primary')?.click();
    await new Promise((r) => setTimeout(r, 250));
    const buttons = [...document.querySelectorAll('.dm-dialog button')];
    const hundred = buttons.find((b) => b.textContent.trim() === '100');
    hundred?.click();
    await new Promise((r) => setTimeout(r, 120));
    const label = document.querySelector('.dm-dialog .row b.mono')?.textContent;
    const max = document.querySelector('.dm-dialog .range')?.getAttribute('max');
    return { clicked: !!hundred, label, max };
  });
  check('the Windows build offers the full 100 parts', () => ({ ok: parts.clicked && parts.max === '100' && parts.label === '100', detail: `selected=${parts.label} max=${parts.max}` }));
  check('no page errors in the Windows build', () => ({ ok: errors.length === 0, detail: errors[0] }));

  server.close();
} catch (err) {
  // A skipped browser stage is a *failure* when CI asks for it: a build that
  // cannot boot is exactly what this job exists to catch.
  const required = process.env.E2E_REQUIRED === '1';
  check('the build boots in a browser', () => ({
    ok: !required,
    detail: required ? `required but could not run — ${err.message}` : `skipped — ${err.message}`,
  }));
} finally {
  await browser?.close();
}

// The run log zip from a failed job is not always downloadable and the failure
// annotation only carries an exit code, so the checks are *also* emitted as
// error annotations — that is the one channel that reliably survives.
if (process.env.GITHUB_ACTIONS) {
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`::error title=Windows build: ${r.name}::${r.detail || 'failed'}`);
  }
}
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
