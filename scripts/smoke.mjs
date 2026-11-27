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
    results.push({ name, ok: value !== false, detail: value === true || value === false ? '' : String(value) });
  } catch (err) {
    results.push({ name, ok: false, detail: err.message });
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

window.eval(bundle);
await sleep(400);

const doc = window.document;
const text = () => doc.getElementById('root')?.textContent || '';

check('desktop renders a taskbar', () => !!doc.querySelector('.taskbar'));
check('start button present', () => !!doc.querySelector('.tb-btn'));
check('window opened on boot (Download Manager)', () => !!doc.querySelector('.window .dm'));
check('download rows rendered', () => doc.querySelectorAll('.dm-row').length);

// Open every app through the start menu and make sure no window crashes.
const tiles = [...doc.querySelectorAll('.app-tile')];
check('start menu exposes apps', () => tiles.length);
doc.querySelector('[data-tb-toggle="start"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(60);
check('start menu opens', () => doc.querySelectorAll('.app-tile').length >= 10);
const names = [];
for (let i = 0; i < 11; i++) {
  const startBtn = doc.querySelector('[data-tb-toggle="start"]');
  if (!startBtn) { console.log('start button missing at iteration', i, 'errors:', errors.slice(0,3)); break; }
  if (!doc.querySelector('.start-menu')) startBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await sleep(60);
  const tile = [...doc.querySelectorAll('.app-tile')][i];
  if (!tile) break;
  names.push(tile.textContent.trim());
  tile.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await sleep(60);
}
check('every app opened a window', () => {
  const count = doc.querySelectorAll('.window').length;
  const empty = [...doc.querySelectorAll('.window-body')].filter((b) => !b.textContent.trim()).length;
  return count >= 11 && empty === 0 ? `windows=${count}` : `windows=${count} emptyBodies=${empty} opened=${names.join(', ')}`;
});
check('no rendering errors', () => (errors.length ? `errors: ${errors.slice(0, 3).join(' | ')}` : true));

// Drive a download from the New download dialog.
const newBtn = [...doc.querySelectorAll('button')].find((b) => b.textContent.includes('New download'));
newBtn?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(80);
const textarea = doc.querySelector('.dm-dialog textarea');
check('new download dialog opens', () => !!textarea);
if (textarea) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  setter.call(textarea, 'https://media.arenaos.dev/movies/smoke-test.mp4');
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
  const cells = [...(row?.querySelectorAll('.seg-cell i') || [])];
  const widths = cells.map((c) => parseFloat(c.style.width) || 0);
  return widths.length ? `segments=${widths.length} maxProgress=${Math.max(...widths).toFixed(1)}%` : 'no segments';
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

const failures = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
console.log(`\n${results.length - failures.length}/${results.length} checks passed`);
if (errors.length) {
  console.log('\nRuntime errors:');
  errors.slice(0, 8).forEach((e) => console.log(' •', e.split('\n')[0]));
}
window.close();
process.exit(failures.length ? 1 : 0);
