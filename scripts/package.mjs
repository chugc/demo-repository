/**
 * Builds a single self-contained HTML file: CSS, JS, fonts and the wallpaper are
 * all inlined, so the app can be opened by double-clicking — no Node, no server,
 * no internet needed.
 *
 *   npm run package   ->  dist/chunarughat-govt-college.html
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

if (!fs.existsSync(path.join(DIST, 'app.js'))) {
  console.error('dist/app.js is missing — run `npm run build` first.');
  process.exit(1);
}

const MIME = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

let css = fs.readFileSync(path.join(DIST, 'app.css'), 'utf8');
const js = fs.readFileSync(path.join(DIST, 'app.js'), 'utf8');

let inlined = 0;
let missing = [];

// Inline every url(...) the bundler emitted (fonts + wallpaper).
css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (match, quote, ref) => {
  if (/^(data:|https?:|#)/.test(ref)) return match;
  const file = path.resolve(DIST, ref);
  if (!fs.existsSync(file)) {
    missing.push(ref);
    return match;
  }
  const mime = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  inlined += 1;
  return `url("data:${mime};base64,${fs.readFileSync(file).toString('base64')}")`;
});

// Drop the sourcemap comment so the single file stays tidy, and make sure no
// `</script>` sequence inside the bundle can terminate the inline tag early.
const cleanJs = js
  .replace(/\/\/# sourceMappingURL=.*$/m, '')
  .replace(/<\/script/gi, '<\\/script')
  .replace(/<\/style/gi, '<\\/style');

let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

// Same guard for the stylesheet payload.
css = css.replace(/<\/style/gi, '<\\/style');

// NOTE: replacer *functions* are used on purpose — a plain string replacement
// would interpret `$&`/`$1` sequences that occur inside the minified bundle.
html = html
  .replace(
    /<link rel="stylesheet" href="\.\/dist\/app\.css" \/>/,
    () => `<style>\n${css}\n</style>`,
  )
  .replace(
    /<link rel="icon"[^>]*>/,
    () =>
      `<link rel="icon" href="data:image/svg+xml;base64,${fs
        .readFileSync(path.join(ROOT, 'public/favicon.svg'))
        .toString('base64')}" />`,
  )
  .replace(
    /<script src="\.\/dist\/app\.js"><\/script>/,
    () => `<script>\n${cleanJs}\n</script>`,
  )
  // Static assets are already inlined — make sure nothing tries to fetch them.
  .replace(/<img[^>]*src="\.\/public\/[^"]*"[^>]*>/g, '');

const out = path.join(DIST, 'chunarughat-govt-college.html');
fs.writeFileSync(out, html);
// A copy at the repository root is committed on purpose: it is the file you can
// download from GitHub and double-click. Keep it in sync with `npm run package`.
fs.copyFileSync(out, path.join(ROOT, 'chunarughat-govt-college.html'));

const kb = (n) => `${(n / 1024).toFixed(0)} kB`;
console.log(`\n  dist/chunarughat-govt-college.html + chunarughat-govt-college.html  —  ${kb(html.length)} (single file, works offline)`);
console.log(`  inlined ${inlined} asset(s)${missing.length ? `, MISSING: ${missing.join(', ')}` : ''}`);
console.log('  open it with a double-click, or host it anywhere.\n');
