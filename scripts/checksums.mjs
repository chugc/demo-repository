#!/usr/bin/env node
/**
 * Writes a SHA256SUMS file next to the packages so a download can be verified.
 *
 *   node scripts/checksums.mjs release            # -> release/SHA256SUMS
 *   node scripts/checksums.mjs release files/out  # -> both folders
 *
 * The format is what `sha256sum -c SHA256SUMS` expects, so:
 *
 *   sha256sum -c SHA256SUMS --ignore-missing
 *
 * sorts the output by file name (`LC_ALL=C`) so two runs over the same files
 * produce byte-identical files — otherwise every release would show a noisy
 * diff for no reason.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const EXTS = ['.deb', '.rpm', '.pacman', '.AppImage', '.tar.gz', '.flatpak', '.html', '.html.gz', '.zip']; // .zip = the browser extension
const dirs = process.argv.slice(2).filter(Boolean);

if (!dirs.length) {
  console.error('usage: node scripts/checksums.mjs <dir> [more dirs…]');
  process.exit(2);
}

let total = 0;

for (const dir of dirs) {
  if (!fs.existsSync(dir)) {
    console.log(`  ${dir}: missing, skipped`);
    continue;
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f !== 'SHA256SUMS' && EXTS.some((e) => f.endsWith(e)))
    // `unpacked` directories are build leftovers, not something to download
    .filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .sort();

  if (!files.length) {
    console.log(`  ${dir}: no packages yet, skipped`);
    continue;
  }

  const lines = files.map((f) => {
    const hash = createHash('sha256')
      .update(fs.readFileSync(path.join(dir, f)))
      .digest('hex');
    const mb = (fs.statSync(path.join(dir, f)).size / 1_048_576).toFixed(1);
    console.log(`  ${hash.slice(0, 16)}…  ${mb.padStart(6)} MB  ${f}`);
    return `${hash}  ${f}`;
  });

  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${lines.join('\n')}\n`);
  total += files.length;
  console.log(`  ${dir}/SHA256SUMS — ${files.length} file(s)\n`);
}

if (!total) {
  console.error('  nothing to checksum');
  process.exit(1);
}
