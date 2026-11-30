/**
 * Verify the contents of the packaged Windows app.asar.
 *
 *   node scripts/check-package.mjs release/win-unpacked/resources/app.asar
 *
 * The Windows edition is supposed to be *only* the Download Manager. That is
 * hard to see from the outside: an installer builds, states its size, and looks
 * fine even when it shipped the whole demo desktop. So unpack the file list and
 * check both directions — what must be there, and what must not.
 *
 * Runs on Linux too, which is why the shape check is here rather than inline in
 * the Windows workflow: it can be exercised against a locally-built asar.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * `--selftest` builds two throwaway asars — one correct, one with the desktop
 * shell baked in — and asserts the checker rejects both directions. Without it
 * a broken checker would just print "ok" forever, which is worse than no check.
 */
if (process.argv.includes('--selftest')) {
  const { createPackage } = await import('@electron/asar');
  const os = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-selftest-'));
  const stage = (into, extra) => {
    fs.cpSync(path.join(root, 'dist', 'win'), path.join(into, 'dist', 'win'), { recursive: true });
    fs.mkdirSync(path.join(into, 'electron'), { recursive: true });
    // Every required file must be staged, or the check fails for a reason that
    // has nothing to do with what it is testing. That happened with media.cjs.
    for (const f of ['main-windows.cjs', 'preload.cjs', 'media.cjs']) {
      fs.copyFileSync(path.join(root, 'electron', f), path.join(into, 'electron', f));
    }
    if (extra) extra(into);
  };
  const good = path.join(tmp, 'good');
  const bad = path.join(tmp, 'bad');
  stage(good);
  stage(bad, (into) => {
    fs.writeFileSync(path.join(into, 'index.html'), '<!doctype html><title>desktop</title>');
  });
  await createPackage(good, path.join(tmp, 'good.asar'));
  await createPackage(bad, path.join(tmp, 'bad.asar'));
  const run = (p) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), p], { encoding: 'utf8' });
  const a = run(path.join(tmp, 'good.asar'));
  const b = run(path.join(tmp, 'bad.asar'));
  fs.rmSync(tmp, { recursive: true, force: true });
  const pass = a.status === 0 && b.status === 1;
  console.log(`${pass ? '✓' : '✗'} package checker accepts the manager-only build and rejects one with the shell`);
  console.log(`  clean: exit ${a.status} · with index.html: exit ${b.status}`);
  process.exit(pass ? 0 : 1);
}

const target = process.argv[2];
if (!target || !fs.existsSync(target)) {
  console.error(`usage: node scripts/check-package.mjs <app.asar>  (missing: ${target || 'no argument'})`);
  process.exit(2);
}

const asar = (await import('@electron/asar')).default ?? (await import('@electron/asar'));
const files = asar.listPackage(target).map((f) => f.replace(/\\/g, '/'));
const has = (needle) => files.includes(needle) || files.some((f) => f.endsWith(needle));

const required = [
  '/dist/win/index.html',
  '/dist/win/app.js',
  '/dist/win/app.css',
  '/dist/win/extension/manifest.json',
  '/dist/win/extension/background.js',
  '/electron/main-windows.cjs',
  '/electron/preload.cjs',
  // YouTube/Facebook downloads live here; a package without it silently loses
  // the feature the user asked for.
  '/electron/media.cjs',
];

// The desktop shell and everything around it. If any of these is in the
// package, the wrong builder config was used (the root package.json describes
// the Linux app, and pointing --win at it ships the whole demo).
const forbidden = [/^\/index\.html$/, /^\/dist\/app\.js$/, /^\/src\//, /^\/docs\//, /^\/distro\//, /^\/extension\//, /^\/scripts\//];

const missing = required.filter((r) => !has(r));
const leaked = files.filter((f) => forbidden.some((re) => re.test(f)));

console.log(`app.asar   ${files.length} entries, ${(fs.statSync(target).size / 1024 / 1024).toFixed(1)} MB`);
console.log(`required   ${required.length - missing.length}/${required.length} present`);
if (missing.length) console.log(`  missing: ${missing.join(', ')}`);
if (leaked.length) console.log(`  must not ship: ${leaked.slice(0, 10).join(', ')}${leaked.length > 10 ? ` … (${leaked.length} total)` : ''}`);

// The manager is the whole app: 16 nav items, a toolbar, and the extension.
const main = files.filter((f) => f.startsWith('/dist/win/')).length;
console.log(`windows    ${main} files under dist/win`);

const ok = missing.length === 0 && leaked.length === 0 && main > 5;
console.log(ok ? '\nok — this package is the Download Manager and nothing else' : '\nFAILED — see above');
process.exit(ok ? 0 : 1);
