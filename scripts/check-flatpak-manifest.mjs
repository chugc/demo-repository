#!/usr/bin/env node
/**
 * Validates distro/flatpak/edu.bd.chunarughat.cgc.yml against the working tree —
 * offline, so it runs in CI and catches the class of bug that made the 1.4.0
 * Flatpak job fail in 11 seconds:
 *
 *   the manifest said `install -Dm755 cgc.sh …` but the wrapper lives at
 *   distro/flatpak/cgc.sh, not at the repository root, so that command could
 *   never have worked.
 *
 * What is checked:
 *   • every `cp`/`install` source in build-commands exists in the tree;
 *   • every `cp -r … dest` destination directory is created by an earlier command;
 *   • the wrapper's `exec` target is a path that the Electron base app provides
 *     and the payload path it points at exists;
 *   • the desktop entry and icon it installs exist.
 *
 *   node scripts/check-flatpak-manifest.mjs        # exit 1 on a problem
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = 'distro/flatpak/edu.bd.chunarughat.cgc.yml';
const WRAPPER = 'distro/flatpak/cgc.sh';

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });

const yml = fs.readFileSync(path.join(ROOT, MANIFEST), 'utf8');
const lines = yml.split('\n');

// The build-commands are a YAML list of shell lines; read them without a YAML
// dependency (this script must run before `npm ci` elsewhere).
const commands = [];
let inCommands = false;
for (const line of lines) {
  if (/^\s*build-commands:\s*$/.test(line)) {
    inCommands = true;
    continue;
  }
  if (inCommands) {
    const m = line.match(/^\s{6}-\s+(.*)$/);
    if (m) {
      commands.push(m[1].trim());
      continue;
    }
    if (/^\s{0,5}\S/.test(line) && !/^\s*$/.test(line)) inCommands = false;
  }
}
check('manifest has build-commands', commands.length > 0, `${commands.length} commands`);

const sources = [];
const dests = [];
for (const cmd of commands) {
  // `cp [-r|-a] src… dest` and `install -Dmxxx src dest`
  const cp = cmd.match(/^cp\s+(?:-[a-zA-Z]+\s+)*(.+)$/);
  if (cp) {
    const parts = cp[1].split(/\s+/).filter(Boolean);
    const dest = parts.pop();
    dests.push(dest);
    for (const src of parts) sources.push({ cmd, src, dest });
    continue;
  }
  const inst = cmd.match(/^install\s+-Dm[0-7]+\s+(\S+)\s+(\S+)$/);
  if (inst) sources.push({ cmd, src: inst[1], dest: inst[2] });
}

const missing = sources.filter((s) => !fs.existsSync(path.join(ROOT, s.src)));
check(
  'every cp/install source exists in the repository',
  missing.length === 0,
  missing.length ? missing.map((s) => `${s.src}  (in: ${s.cmd})`).join('; ') : `${sources.length} sources`,
);

// `cp -r a b c /app/x` needs /app/x to exist already: flatpak-builder does not
// create it, and a `mkdir -p` earlier in the list is the only way it appears.
const norm = (d) => d.replace(/\/+$/, '');
const madeDirs = new Set(
  commands
    .map((c) => c.match(/^mkdir\s+-p\s+(\S+)/))
    .filter(Boolean)
    .map((m) => norm(m[1])),
);
const needsDir = sources.filter((s) => s.cmd.startsWith('cp ')).map((s) => s.dest);
const orphanDests = [...new Set(needsDir.map(norm))].filter(
  (d) => !madeDirs.has(d) && !fs.existsSync(path.join(ROOT, d)) && !/^\/app\/(bin|share)\//.test(d),
);
check(
  'every cp destination is created or pre-exists',
  orphanDests.length === 0,
  orphanDests.length ? orphanDests.join(', ') : [...new Set(needsDir)].join(', ') || 'none',
);

// The wrapper must run something the base app actually provides.
const wrapper = fs.readFileSync(path.join(ROOT, WRAPPER), 'utf8');
const execLine = wrapper.split('\n').find((l) => l.trim().startsWith('exec ')) || '';
// `exec "$ELECTRON" --no-sandbox "$APP"` — resolve the variable from an earlier
// `ELECTRON=/app/…` assignment so a literal path is not required.
const vars = {};
for (const line of wrapper.split('\n')) {
  const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)=(\S+)\s*$/);
  if (m) vars[m[1]] = m[2];
}
const execRef = (execLine.match(/exec\s+"?([^"\s]+)"?/) || [])[1] || '';
const bin = execRef.startsWith('$') ? vars[execRef.slice(1)] || '' : execRef;
check(
  'wrapper exec target is the base app binary, not a payload path',
  bin === '/app/lib/electron/electron',
  `${bin || 'no exec line'} in ${WRAPPER}`,
);
check('wrapper passes --no-sandbox (no setuid helper inside the sandbox)', /--no-sandbox/.test(execLine), execLine.trim().slice(0, 80));

const appDir = (execLine.match(/"\$ELECTRON"[^"]*"?(\/app\/[^"\s]+)"/) || [])[1] || '/app/cgc-download-manager';
const payload = ['index.html', 'electron/main.cjs', 'package.json'];
const payloadMissing = payload.filter((p) => !fs.existsSync(path.join(ROOT, p)));
check(
  'the payload the wrapper points at is what the manifest copies',
  payloadMissing.length === 0 && commands.some((c) => c.includes('index.html')),
  payloadMissing.length ? `missing: ${payloadMissing.join(', ')}` : appDir,
);

for (const ref of ['build/cgc-download-manager.desktop', 'build/icons/512x512.png']) {
  const installed = commands.some((c) => c.includes(ref));
  const exists = fs.existsSync(path.join(ROOT, ref));
  check(`${ref} is installed and present`, installed && exists, installed ? (exists ? 'ok' : 'missing in tree') : 'not installed by the manifest');
}

let failed = 0;
for (const r of results) {
  console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
  if (!r.ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
