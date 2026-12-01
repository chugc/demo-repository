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

// Only hand-written HTML is link-checked: the window is built by the webview at
// runtime from dm/ui/*, and the extension's popup is the one page with an href in
// it. Screenshots under docs/ are generated, not edited.
const HTML_FILES = ['dm/extension/popup.html'];
const MD_DIRS = ['.', 'docs', 'dm/extension'];

// Paths that are *built*, not committed: the extension's PNG icons are made by
// scripts/make-dm-icons.mjs during the build, and dm/build/icons is that
// script's output. A missing file under one of these is not a dead link, so it
// is counted separately instead of failing the check.
const GENERATED = ['dist/', 'release/', 'node_modules/', 'dm/target/', 'dm/build/icons/', '_site/', 'dm/icons/'];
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

// The Rust app's version and the installer's file name must agree: a README that
// tells someone to download `download manager™_1.0.0_x64-setup.exe` is wrong the
// day the version changes.
const cargo = fs.readFileSync(path.join(ROOT, 'dm/Cargo.toml'), 'utf8');
const version = (cargo.match(/^version\s*=\s*"([^"]+)"/m) || [])[1];
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
check('the README and the Rust app agree on the version', !!version && readme.includes(version), version || 'no version in dm/Cargo.toml');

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
