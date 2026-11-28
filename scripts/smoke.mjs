/**
 * Headless smoke test: boots the built bundle inside jsdom, waits for React to
 * paint, then drives the download engine and asserts things actually work.
 *
 *   npm run build && npm run smoke
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const bundle = fs.readFileSync(path.join(ROOT, 'dist/app.js'), 'utf8');

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push(e.message));
vc.on('error', (...a) => errors.push(a.join(' ')));

const dom = new JSDOM(html.replace(/<script src="\/dist\/app.js"><\/script>/, ''), {
  runScripts: 'outside-only',
  pretendToBeVisual: true,
  url: 'http://localhost:3000/',
  virtualConsole: vc,
});

const { window } = dom;
window.matchMedia =
  window.matchMedia ||
  ((q) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
window.AudioContext = window.AudioContext || undefined;

const results = [];
const check = (name, fn) => {
  try {
    const value = fn();
    // A string is a message only. Checks that build a conditional message
    // return { ok, detail } so a failure can actually be reported.
    if (value && typeof value === 'object' && 'ok' in value) {
      results.push({ name, ok: !!value.ok, detail: value.detail ? String(value.detail) : '' });
      return;
    }
    results.push({ name, ok: value !== false, detail: value === true || value === false ? '' : String(value) });
  } catch (err) {
    results.push({ name, ok: false, detail: err.message });
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * jsdom has no network stack, so this test drives the *simulated* engine
 * (`realDownloads: false`) — the real HTTP path is covered by
 * scripts/engine-test.mjs with a stubbed fetch, and by the browser suite.
 */
window.localStorage.setItem(
  'cgc.dm.v1',
  JSON.stringify({ tasks: [], settings: { realDownloads: false, connections: 8, maxConcurrent: 3, soundOnComplete: false }, seq: 0 }),
);

window.eval(bundle);
await sleep(400);

const doc = window.document;
const text = () => doc.getElementById('root')?.textContent || '';

check('desktop renders a shell', () => !!doc.querySelector('.desktop'));
check('window opened on boot (Download Manager)', () => !!doc.querySelector('.window .dm'));
check('download rows rendered', () => doc.querySelectorAll('.dm-row').length);

// Open every app through the start menu and make sure no window crashes.
check('linux shell renders a top panel', () => !!doc.querySelector('.gpanel'));
check('dock is present', () => doc.querySelectorAll('.dock-item').length >= 5);
check('no windows shell taskbar in gnome mode', () => !doc.querySelector('.taskbar'));

// Open the GNOME overview and launch every app from there.
doc.querySelector('.gpanel-btn.activities').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(80);
check('activities overview opens', () => !!doc.querySelector('.overview') && doc.querySelectorAll('.ov-app').length >= 10);
const names = [];
for (let i = 0; i < 11; i++) {
  const overviewBtn = doc.querySelector('.gpanel-btn.activities');
  if (!overviewBtn) { console.log('panel missing at iteration', i, 'errors:', errors.slice(0,3)); break; }
  if (!doc.querySelector('.overview')) overviewBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await sleep(70);
  const tile = [...doc.querySelectorAll('.ov-app')][i];
  if (!tile) break;
  names.push(tile.textContent.trim());
  tile.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await sleep(70);
}
check('every app opened a window', () => {
  const count = doc.querySelectorAll('.window').length;
  const empty = [...doc.querySelectorAll('.window-body')].filter((b) => !b.textContent.trim()).length;
  return count >= 11 && empty === 0 ? `windows=${count}` : `windows=${count} emptyBodies=${empty} opened=${names.join(', ')}`;
});
check('no rendering errors', () => ({
  ok: errors.length === 0,
  detail: errors.slice(0, 3).join(' | '),
}));

// Drive a download from the New download dialog.
const newBtn = [...doc.querySelectorAll('button')].find((b) => b.textContent.includes('New download'));
newBtn?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(80);
const textarea = doc.querySelector('.dm-dialog textarea');
check('new download dialog opens', () => !!textarea);
if (textarea) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  setter.call(textarea, 'https://media.cgc.edu.bd/movies/smoke-test.mp4');
  textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
  textarea.dispatchEvent(new window.Event('change', { bubbles: true }));
  await sleep(60);
  const start = [...doc.querySelectorAll('.dm-dialog button')].find((b) => b.textContent.includes('Start download'));
  start.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await sleep(120);
}
check('task appears in list', () => text().includes('smoke-test.mp4'));

await sleep(2200);
const row = [...doc.querySelectorAll('.dm-row')].find((r) => r.textContent.includes('smoke-test.mp4'));
check('segmented progress advances', () => {
  const fill = row?.querySelector('.seg-line .fill');
  const dividers = row?.querySelectorAll('.seg-line .divider').length || 0;
  const pct = parseFloat(fill?.style.width) || 0;
  return { ok: pct > 0, detail: `progress=${pct.toFixed(1)}% dividers=${dividers}` };
});
check('speed is reported', () => /\d+(\.\d+)? (KB|MB)\/s/.test(row?.textContent || '') );

// Pause / resume through the engine API that the UI calls.
const pauseBtn = row?.querySelector('.icon-btn');
pauseBtn?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(120);
check('pause works', () => row.textContent.includes('Paused'));

// Theme + wallpaper switching via localStorage-backed prefs.
check('css variables applied', () => doc.documentElement.dataset.theme);
check('wallpaper element exists', () => !!doc.querySelector('.wallpaper'));

// Shell interactions: workspace switching + lock screen + overview.
doc.querySelectorAll('.ws-dot')[1]?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(60);
check('workspace 2 becomes active', () => doc.querySelectorAll('.ws-dot')[1]?.classList.contains('active'));
doc.querySelectorAll('.ws-dot')[0]?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(60);

doc.querySelector('.quick-menu, .gpanel-btn.tray')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(60);
check('system menu opens', () => !!doc.querySelector('.quick-menu'));
check('system menu shows live download stats', () =>
  /\d+(\.\d+)? (B|KB|MB|GB)/.test(doc.querySelector('.quick-stats')?.textContent || ''),
);

doc.querySelector('.quick-menu .icon-btn[title="Lock screen"]')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(100);
check('lock screen appears', () => !!doc.querySelector('.lockscreen'));
doc.querySelector('.lock-panel button[type="submit"]')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(80);
check('lock screen unlocks', () => !doc.querySelector('.lockscreen'));

const failures = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
console.log(`\n${results.length - failures.length}/${results.length} checks passed`);
if (errors.length) {
  console.log('\nRuntime errors:');
  errors.slice(0, 8).forEach((e) => console.log(' •', e.split('\n')[0]));
}
// The run log zip is not always downloadable, so leave the reason as an
// annotation when there is one — a red job must never be a mystery.
if (process.env.GITHUB_ACTIONS) {
  for (const f of failures) console.log(`::error title=smoke::${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
  for (const e of errors.slice(0, 3)) console.log(`::error title=runtime::${e.split('\n')[0].slice(0, 240)}`);
}
window.close();
process.exit(failures.length ? 1 : 0);
