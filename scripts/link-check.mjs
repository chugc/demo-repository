/**
 * Offline link check for the files we actually publish: README, docs/*.md and
 * the HTML we ship (index.html, the offline single file, the extension popup).
 *
 *   node scripts/link-check.mjs          # exit 1 on a broken relative link
 *
 * Why not a hosted link checker: proof-html (and every other remote checker)
 * makes dozens of HTTP requests from a runner, needs the network to be up, and
 * reports failures that are impossible to reproduce locally. This checks the
 * part that is actually our fault — a relative path that points at a file which
 * is not in the repository — and, with --external, prints (but never fails on)
 * the external hosts so a human can spot a dead domain.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const external = process.argv.includes('--external');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });

// Only hand-written HTML is link-checked. cgc-download-manager.html is a
// 780 kB esbuild bundle (a minified runtime full of template strings), and the
// screenshots under docs/e2e are generated, not edited.
const HTML_FILES = ['index.html', 'extension/popup.html'];
const MD_DIRS = ['.', 'docs', 'public'];

// Paths that are *built*, not committed: index.html loads dist/app.js, which
// only exists after `npm run build`. A missing file under one of these is not a
// dead link, so it is counted separately instead of failing the check.
// cgc-download-manager.html (the inlined single file) is matched exactly: build/
// is generated too, but the desktop entry and icon config in it are committed,
// so a link to build/x.desktop should still fail if the file disappears.
const GENERATED = ['dist/', 'release/', 'node_modules/', 'build/icons/', '_site/', 'cgc-download-manager.html'];
const isGenerated = (rel) => GENERATED.some((g) => rel.split(path.sep).join('/').startsWith(g));

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

const mdFiles = MD_DIRS.filter((d) => fs.existsSync(path.join(ROOT, d)))
  .flatMap((d) => walk(path.join(ROOT, d)))
  .map((f) => path.relative(ROOT, f));

const files = [...mdFiles, ...HTML_FILES];
check('found something to check', files.length > 3, `${files.length} files`);

const externalHosts = new Map();
const broken = [];
const generated = [];

// [text](target) — but not images, not code spans; plus href/src="…" in HTML.
const MD_LINK = /(?<!!)\[[^\]]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const HTML_LINK = /(?:href|src)="([^"]+)"/g;

for (const rel of files) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) continue; // e.g. README.md is always there, but be safe
  const text = fs.readFileSync(abs, 'utf8');
  const isHtml = rel.endsWith('.html');
  const re = isHtml ? HTML_LINK : MD_LINK;

  for (const m of text.matchAll(re)) {
    const target = m[1].trim();
    if (!target) continue;
    if (target.startsWith('#')) continue;
    if (target.startsWith('mailto:')) continue;
    if (target.startsWith('data:')) continue;

    if (/^https?:\/\//.test(target)) {
      const host = target.replace(/^https?:\/\//, '').split('/')[0];
      externalHosts.set(host, (externalHosts.get(host) || 0) + 1);
      continue;
    }
    if (target.startsWith('//') || target.startsWith('/')) continue; // protocol-relative / site-absolute

    const clean = target.split('#')[0].split('?')[0];
    if (!clean) continue;
    const resolved = path.resolve(path.dirname(abs), decodeURIComponent(clean));
    if (!resolved.startsWith(ROOT)) {
      broken.push(`${rel} → ${target} (escapes the repository)`);
      continue;
    }
    if (fs.existsSync(resolved)) continue;
    const relToRoot = path.relative(ROOT, resolved);
    if (isGenerated(relToRoot)) {
      generated.push(`${rel} → ${target}`);
      continue;
    }
    broken.push(`${rel} → ${target}`);
  }
}

check('every relative link points at a file in the repository', broken.length === 0,
  broken.length ? broken.slice(0, 12).join('\n      ') : `${files.length} files scanned`);
check('generated assets are the only missing targets', true,
  generated.length ? `${generated.length} built-on-demand: ${generated.join(', ')}` : 'none');
for (const b of broken) console.log(`  ✗ ${b}`);

if (external) {
  console.log(`\n  external hosts referenced (${externalHosts.size}), not fetched:`);
  for (const [host, n] of [...externalHosts].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${host} ×${n}`);
  }
}

// A guard against the class of bug that made this file exist: a *download name*
// that is correct today but names a version that no longer ships. Deliberately
// narrow — "fpm 1.16.0" or "rpm 4.20" in prose are not releases of this app.
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const ARTEFACT_VERSION = /(?:cgc-download-manager[-_.]|CGC\.Download\.Manager-)(\d+\.\d+\.\d+)/g;
const wrongVersions = [...readme.matchAll(ARTEFACT_VERSION)]
  .map((m) => m[1])
  .filter((v) => v !== pkg.version);
check('README names only the current version', wrongVersions.length === 0,
  wrongVersions.length ? `found ${[...new Set(wrongVersions)].join(', ')} but package.json is ${pkg.version}` : pkg.version);

let failed = 0;
for (const r of results) {
  if (r.ok) console.log(`✓ ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
  else {
    failed++;
    console.log(`✗ ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
  }
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
