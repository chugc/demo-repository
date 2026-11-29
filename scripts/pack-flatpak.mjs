#!/usr/bin/env node
/**
 * Builds the Flatpak bundle that ships with a release.
 *
 *   node scripts/pack-flatpak.mjs            # -> release/flatpak/edu.bd.chunarughat.cgc-<version>.flatpak
 *   node scripts/pack-flatpak.mjs --check    # only report whether the tools exist
 *
 * A `.flatpak` is a single-file bundle: on any distribution (Fedora, Ubuntu,
 * Debian, Arch, Kali…) the user runs `flatpak install ./file.flatpak` and the
 * sandboxed runtime is fetched by Flatpak itself. That makes it the one package
 * that works everywhere without root and without a distro package manager.
 *
 * What it needs, and why this script does not just call `flatpak-builder`:
 *
 *   • `flatpak-builder` and `flatpak` (on Debian/Ubuntu:
 *     `sudo apt install flatpak flatpak-builder`).
 *   • the SDK/runtime `org.freedesktop.Sdk//24.08` and the Electron base app
 *     `org.electronjs.Electron2.BaseApp//24.08`, from Flathub
 *     (`flatpak remote-add --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo`).
 *   • **network access to dl.flathub.org, ~1.5 GB** for those two.
 *
 * If any of that is missing the script exits **0 with a clear warning** and
 * writes nothing: a missing Flatpak must never fail a release, and pretending
 * to have built one would be worse than saying so.
 *
 * The manifest lives at distro/flatpak/edu.bd.chunarughat.cgc.yml and points at
 * this repository (`type: dir`), so the bundle is built from the working tree —
 * run `npm run build && node scripts/make-icons.mjs` first (the wrapper does).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const OUT_DIR = path.join(ROOT, 'release', 'flatpak');
const MANIFEST = path.join(ROOT, 'distro', 'flatpak', 'edu.bd.chunarughat.cgc.yml');
const APP_ID = 'edu.bd.chunarughat.cgc';
const checkOnly = process.argv.includes('--check');

// `command -v` is not enough: a runner image can have the binary on PATH and
// still refuse to execute it (a sandboxed runner is exactly that case). Ask the
// tool for its version instead.
const have = (bin, args = ['--version']) => {
  try {
    execFileSync(bin, args, { stdio: 'ignore', timeout: 60_000 });
    return true;
  } catch {
    return false;
  }
};

const warn = (msg) => console.log(`  ! ${msg}`);

if (!have('flatpak') || !have('flatpak-builder')) {
  warn(`reason=no-flatpak-builder (flatpak=${have('flatpak')}, flatpak-builder=${have('flatpak-builder')})`);
  warn('flatpak / flatpak-builder not installed — skipping the Flatpak bundle.');
  warn('Ubuntu/Debian: sudo apt install flatpak flatpak-builder');
  warn('Fedora:        sudo dnf install flatpak flatpak-builder');
  console.log('  (nothing was written; the rest of the release is unaffected)');
  process.exit(0);
}

const runtimes = () => {
  try {
    return execFileSync('flatpak', ['list', '--runtime', '--columns=ref'], { encoding: 'utf8' });
  } catch {
    return '';
  }
};

// Which freedesktop branch to target: FLATPAK_BRANCH if the caller chose one,
// otherwise whichever of 24.08 / 23.08 is actually installed. The two runtimes
// are published per branch (base app 24.08 = Electron 39, 23.08 = Electron 31),
// so building against the wrong one produces a bundle that starts and then
// cannot find its Electron.
const installed = runtimes();
const BRANCHES = ['24.08', '23.08'];
const branchOf = (ref) => ref.split('/')[2];
const bases = installed.split('\n').filter((r) => r.startsWith('org.electronjs.Electron2.BaseApp/x86_64/'));
const branch =
  process.env.FLATPAK_BRANCH && bases.some((r) => branchOf(r) === process.env.FLATPAK_BRANCH)
    ? process.env.FLATPAK_BRANCH
    : (BRANCHES.find((b) => bases.some((r) => branchOf(r) === b)) || '');
const needed = [`org.freedesktop.Sdk/x86_64/${branch}`, `org.electronjs.Electron2.BaseApp/x86_64/${branch}`];
const missing = branch ? needed.filter((ref) => !installed.includes(ref)) : needed;

if (missing.length) {
  warn(`reason=missing-runtime`);
  warn(`missing runtime(s): ${missing.join(', ')}${branch ? '' : ' (no branch installed at all)'}`);
  warn('add Flathub and install them (≈1.5 GB, needs network):');
  warn('  flatpak remote-add --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo');
  for (const ref of missing) {
    const [name, , branch] = ref.split('/');
    warn(`  flatpak install -y flathub ${name}//${branch}`);
  }
  console.log('  (nothing was written; the rest of the release is unaffected)');
  process.exit(0);
}

if (checkOnly) {
  console.log('  flatpak + flatpak-builder + the 24.08 runtime/base are present — a bundle can be built');
  process.exit(0);
}

for (const required of ['dist/app.js', 'index.html', 'electron/main.cjs', 'build/icons/512x512.png']) {
  if (!fs.existsSync(path.join(ROOT, required))) {
    console.error(`  ✗ ${required} is missing — run: npm run build && node scripts/make-icons.mjs`);
    process.exit(1);
  }
}

// The committed manifest pins 24.08; regenerate the two branch lines for the
// branch that is actually installed, keeping every other line byte-identical.
fs.mkdirSync(OUT_DIR, { recursive: true });
// (the manifest's `sources: path: ../..` is relative to the manifest's own
// directory, so the generated copy must sit exactly as deep as the original.)
const LOCAL_MANIFEST = path.join(ROOT, 'distro', 'flatpak', 'manifest.local.yml');
fs.writeFileSync(
  LOCAL_MANIFEST,
  fs
    .readFileSync(MANIFEST, 'utf8')
    .replace(/runtime-version: '[^']+'/, `runtime-version: '${branch}'`)
    .replace(/base-version: '[^']+'/, `base-version: '${branch}'`),
);
console.log(`  target branch: ${branch}`);

const repoDir = path.join(OUT_DIR, 'repo');
fs.rmSync(repoDir, { recursive: true, force: true });
const bundle = path.join(OUT_DIR, `${APP_ID}-${version}.flatpak`);

console.log(`  building ${path.relative(ROOT, bundle)}`);

// stdout is unbuffered here on purpose: if the runner kills the step we still
// want the last reason= line to have reached the log.
const step = (label, fn) => {
  try {
    fn();
    console.log(`  ✓ ${label}`);
    return true;
  } catch (err) {
    const detail = String(err.stderr || err.stdout || err.message || '').trim().split('\n').slice(-6).join('\n      ');
    console.error(`  reason=builder-failed`);
    console.error(`  ✗ ${label} (exit ${err.status ?? '?'})`);
    if (detail) console.error(`      ${detail}`);
    // Say what the release is actually getting, instead of dying silently.
    console.log('  ! no .flatpak this run — it is optional, the six other packages are unaffected.');
    console.log('    To build it locally: sudo apt install flatpak flatpak-builder, then');
    console.log('    node scripts/pack-flatpak.mjs  (needs the 24.08 SDK + Electron base app)');
    process.exit(0);
  }
};

step('flatpak-builder --force-clean (repo at release/flatpak/repo)', () => {
  execFileSync(
    'flatpak-builder',
    [
      // No --user: flatpak-builder *disables the sandbox* when it runs as root,
      // which is what happens on a runner. --user + sudo is the combination that
      // fails; as root the system installation (where the SDK was just
      // installed) is used instead.
      '--force-clean',
      '--disable-rofiles-fuse',
      '--repo', repoDir,
      '--default-branch', 'stable',
      path.join(OUT_DIR, 'build-dir'),
      LOCAL_MANIFEST,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );
});

step('flatpak build-bundle', () => {
  execFileSync(
    'flatpak',
    ['build-bundle', repoDir, bundle, APP_ID, 'stable', '--runtime-repo=https://flathub.org/repo/flathub.flatpakrepo'],
    { cwd: ROOT, stdio: 'inherit' },
  );
});

if (!fs.existsSync(bundle) || fs.statSync(bundle).size === 0) {
  console.error('  reason=no-output');
  console.error('  ✗ flatpak reported success but wrote no usable bundle');
  console.log('  ! no .flatpak this run — it is optional, the six other packages are unaffected.');
  process.exit(0);
}

const mb = (fs.statSync(bundle).size / 1_048_576).toFixed(1);
console.log(`  ✓ ${path.relative(ROOT, bundle)} — ${mb} MB`);
console.log('  install with: flatpak install ./' + path.basename(bundle));
