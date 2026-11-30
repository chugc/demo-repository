/**
 * Unit tests for the download engine, run directly in Node with a tiny
 * localStorage shim so the browser module loads unchanged.
 *
 *   node scripts/engine-test.mjs
 */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

import { readFileSync } from 'node:fs';
import fs from 'node:fs';

const engine = await import('../src/lib/downloadEngine.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
/**
 * A check passes when it returns `true` (or nothing), or `{ ok, detail }`.
 * Returning a bare string is only a *message*: it used to make every check
 * pass, so callers that build a conditional message must return an object.
 */
function check(name, fn) {
  try {
    const value = fn();
    if (value && typeof value === 'object' && 'ok' in value) {
      results.push({ name, ok: !!value.ok, detail: value.detail ? String(value.detail) : '' });
      return;
    }
    results.push({ name, ok: value !== false, detail: typeof value === 'string' ? value : '' });
  } catch (err) {
    results.push({ name, ok: false, detail: err.message });
  }
}

// These checks are about the scheduler, so keep them on the offline simulation;
// the real HTTP path has its own checks at the bottom (with a stubbed fetch).
engine.updateSettings({ maxConcurrent: 2, connections: 4, speedLimit: 0, soundOnComplete: false, realDownloads: false });
const stop = engine.startEngine();

const small = 220 * 1024; // completes in a tick or two
const id = engine.addTask({ url: 'https://cdn.cgc.edu.bd/test/small-file.zip', size: small, startImmediately: true });
const big = engine.addTask({ url: 'https://cdn.cgc.edu.bd/test/big-movie.mp4', startImmediately: true });

await sleep(1300);
const running = engine.getState().tasks.find((t) => t.id === id);
check('task gets 4 segments', () => running.segments.length === 4);
check('task starts running', () => ({
  ok: ['running', 'connecting', 'complete'].includes(running.status),
  detail: running.status,
}));
check('bytes flow', () => running.downloaded > 0);

const second = engine.getState().tasks.find((t) => t.id === big);
check('queue enforces concurrency', () => {
  const active = engine.getState().tasks.filter((t) => ['running', 'connecting'].includes(t.status));
  return { ok: active.length <= 2, detail: `active=${active.length} (limit 2)` };
});
check('second task is queued or running', () => !!second && ['queued', 'connecting', 'running'].includes(second.status));

await sleep(2200);
const done = engine.getState().tasks.find((t) => t.id === id);
check('small task completes', () => done.status === 'complete');
check('downloaded equals size', () => done.downloaded === done.size);
check('all segments full', () => done.segments.every((s) => s.done === s.end - s.start));
check('completedAt set', () => !!done.completedAt);

// Pause / resume keeps the partial bytes.
engine.pauseTask(big);
const paused = engine.getState().tasks.find((t) => t.id === big);
const partial = paused.downloaded;
check('pause stops the transfer', () => paused.status === 'paused');
await sleep(400);
check('paused task does not advance', () => engine.getState().tasks.find((t) => t.id === big).downloaded === partial);

engine.resumeTask(big);
await sleep(1600);
const resumed = engine.getState().tasks.find((t) => t.id === big);
check('resume continues from partial bytes', () => ({
  ok: resumed.downloaded > partial && resumed.resumeCount === 1,
  detail: `${Math.round((partial / 1024 / 1024) * 10) / 10} MB → ${Math.round((resumed.downloaded / 1024 / 1024) * 10) / 10} MB (resumes=${resumed.resumeCount}, status=${resumed.status})`,
}));

// Speed limit is respected.
engine.updateSettings({ speedLimit: 400 * 1024 });
await sleep(1200);
const limited = engine.getState().tasks.find((t) => t.id === big);
check('speed limit applied', () => ({
  ok: limited.speed <= 500 * 1024,
  detail: `${Math.round(limited.speed / 1024)} KB/s (limit 400 KB/s)`,
}));

// "Start now" must not exceed the concurrency limit — extra tasks queue up.
const extra = [
  engine.addTask({ url: 'https://cdn.cgc.edu.bd/test/extra-1.zip', startImmediately: true }),
  engine.addTask({ url: 'https://cdn.cgc.edu.bd/test/extra-2.zip', startImmediately: true }),
];
const activeAfter = engine.getState().tasks.filter((t) => ['running', 'connecting'].includes(t.status)).length;
const queuedAfter = engine.getState().tasks.filter((t) => t.status === 'queued').length;
const limit = engine.getState().settings.maxConcurrent;
check('start-now respects maxConcurrent', () => ({
  ok: activeAfter <= limit && queuedAfter >= 1,
  detail: `active=${activeAfter} queued=${queuedAfter} limit=${limit}`,
}));
extra.forEach((taskId) => engine.removeTask(taskId));

// Task patching re-slices remaining segments.
engine.patchTask(big, { connections: 8 });
check('patch re-slices segments', () => engine.getState().tasks.find((t) => t.id === big).segments.length === 8);
// Regression: patching used to cap at 16, so the 100-part ceiling disappeared
// as soon as a task was edited instead of created.
engine.patchTask(big, { connections: 100 });
check(
  'editing a task can reach the 100-part ceiling too',
  () => {
    const t = engine.getState().tasks.find((x) => x.id === big);
    const segs = [...t.segments].sort((a, b) => a.start - b.start);
    const covered = segs.every((s, i) => (i === 0 ? s.start === t.downloaded : s.start === segs[i - 1].end));
    return {
      ok: t.connections === 100 && segs.length === 100 && covered && segs[segs.length - 1].end === t.size,
      detail: `${segs.length} segments, ${t.connections} connections`,
    };
  },
);

engine.removeTask(id);
check('removeTask drops it', () => !engine.getState().tasks.some((t) => t.id === id));

engine.renameTask(big, 'renamed-clip.mp4');
const renamed = engine.getState().tasks.find((t) => t.id === big);
check('rename updates category + extension', () => renamed.name === 'renamed-clip.mp4' && renamed.category === 'video');

// ------------------------------------------------- ceiling guards (regression)
// "Ask for 100, get 16" happened twice, in two different places: a hard
// `Math.min(16, …)` inside patchTask, and a 16-socket budget in the real
// downloader. Both were invisible because the tests only ever asked for 8.
// This guard reads the sources and fails if either ceiling reappears.
const SOURCES = ['src/lib/downloadEngine.js', 'src/lib/realDownloader.js'];
check(
  'no hard-coded 16-part ceiling in the engine or the downloader',
  () => {
    const bad = [];
    for (const rel of SOURCES) {
      const text = readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
      text.split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\*)/.test(line)) return; // comments may mention 16
        if (/Math\.(min|max)\(\s*16\b/.test(line) || /\b16\s*\)\s*;?\s*$/.test(line) && /connections|parts|socket/i.test(line)) {
          bad.push(`${rel}:${i + 1}`);
        }
      });
    }
    return { ok: bad.length === 0, detail: bad.join(', ') || 'clean' };
  },
);
check(
  'every path that accepts a part count uses clampConnections / MAX_CONNECTIONS',
  () => {
    const text = readFileSync(new URL('../src/lib/downloadEngine.js', import.meta.url), 'utf8');
    const literalCaps = [...text.matchAll(/Math\.min\(\s*(\d+)\s*,\s*patch\.connections/g)];
    return { ok: literalCaps.length === 0, detail: literalCaps.map((m) => m[1]).join(', ') || 'none' };
  },
);

// ---------------------------------------------------------------- 100 parts
check('the ceiling is 100 connections', () => engine.MAX_CONNECTIONS === 100);
check('clamp keeps 1…100', () => ({
  ok: engine.clampConnections(0) === 1
    && engine.clampConnections(100) === 100
    && engine.clampConnections(1000) === 100
    && engine.clampConnections(-5) === 1,
  detail: `${engine.clampConnections(0)}/${engine.clampConnections(1000)}`,
}));
check('junk input falls back to the default', () => engine.clampConnections('abc') === 8);

const hundred = engine.addTask({
  url: 'https://cdn.cgc.edu.bd/test/hundred-parts.bin',
  size: 900 * 1024 * 1024,
  connections: 100,
  startImmediately: true,
});
const t100 = engine.getState().tasks.find((t) => t.id === hundred);
check('a task really gets 100 segments', () => ({
  ok: t100.connections === 100 && t100.segments.length === 100,
  detail: `${t100.segments.length} segments`,
}));
check('the 100 parts tile the file with no gaps', () => {
  const segs = [...t100.segments].sort((a, b) => a.start - b.start);
  const covered = segs.every((s, i) => s.start === (i === 0 ? 0 : segs[i - 1].end));
  return { ok: covered && segs[segs.length - 1].end === t100.size, detail: `${segs.length} parts` };
});
check('segments are never empty', () => t100.segments.every((s) => s.end > s.start));

// A tiny file cannot be split 100 ways.
const tiny = engine.addTask({ url: 'https://cdn.cgc.edu.bd/tiny.txt', size: 40, connections: 100, startImmediately: false });
const tTiny = engine.getState().tasks.find((t) => t.id === tiny);
check('a 40-byte file is not split 100 ways', () => tTiny.segments.length <= 40, `${tTiny.segments.length} parts`);
engine.removeTask(tiny);

// Re-splitting keeps the bytes already fetched.
engine.setTaskConnections(big, 64);
const resplit = engine.getState().tasks.find((t) => t.id === big);
check('setTaskConnections re-splits and keeps progress', () => ({
  ok: resplit.connections === 64 && resplit.segments.length === 64 && resplit.downloaded > 0,
  detail: `${resplit.segments.length} parts, ${resplit.downloaded} bytes kept`,
}));
check('kept bytes stay inside the new parts', () => {
  const sum = resplit.segments.reduce((a, s) => a + s.done, 0);
  return { ok: sum === resplit.downloaded, detail: `${sum} of ${resplit.downloaded}` };
});
engine.removeTask(hundred);

// ------------------------------------------------- real downloads (stubbed)
const bytes = new Uint8Array(200 * 1024).map((_, i) => i % 251);
const rangeCalls = [];
globalThis.fetch = async (url, init = {}) => {
  const headers = new Headers(init.headers || {});
  const range = headers.get('range');
  if ((!init.method || init.method === 'GET') && range) rangeCalls.push(range);
  if (init.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: { 'content-length': String(bytes.length), 'accept-ranges': 'bytes', 'content-type': 'video/mp4' },
    });
  }
  if (range) {
    const [a, b] = range.replace(/bytes=/, '').split('-').map(Number);
    const end = Number.isFinite(b) ? Math.min(b, bytes.length - 1) : bytes.length - 1;
    return new Response(bytes.slice(a, end + 1), {
      status: 206,
      headers: { 'content-range': `bytes ${a}-${end}/${bytes.length}`, 'accept-ranges': 'bytes' },
    });
  }
  return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
};

const realEngine = await import('../src/lib/downloadEngine.js');
realEngine.updateSettings({ realDownloads: true, maxConcurrent: 1, soundOnComplete: false });
realEngine.resetAll();
const realId = realEngine.addTask({
  url: 'https://cdn.cgc.edu.bd/test/real-file.mp4',
  connections: 8,
  startImmediately: true,
});
await sleep(1200);
const realTask = realEngine.getState().tasks.find((t) => t.id === realId);
check('a real task learns its size from the server', () => ({
  ok: realTask.size === bytes.length,
  detail: `${realTask.size} bytes`,
}));
check('a real task actually downloads the bytes', () => ({
  ok: realTask.status === 'complete' && realTask.downloaded === bytes.length,
  detail: `${realTask.status}, ${realTask.downloaded} bytes`,
}));
check('real download issues range requests', () => ({
  ok: rangeCalls.length >= 2 && rangeCalls[0].startsWith('bytes=0-'),
  detail: `${rangeCalls.length} range request(s)`,
}));
check('a finished real task keeps the file as a Blob', () => {
  const blob = realEngine.taskBlob(realId);
  return { ok: !!blob && blob.size === bytes.length, detail: blob ? `${blob.size} bytes` : 'no blob' };
});

// No range support ⇒ one streamed pass, still a complete file.
globalThis.fetch = async (url, init = {}) => {
  if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(bytes.length) } });
  return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
};
realEngine.removeTask(realTask.id);
const plainId = realEngine.addTask({ url: 'https://cdn.cgc.edu.bd/test/no-ranges.bin', connections: 32, startImmediately: true });
await sleep(900);
const plain = realEngine.getState().tasks.find((t) => t.id === plainId);
check('a server without ranges falls back to one stream', () => ({
  ok: plain.status === 'complete' && plain.downloaded === bytes.length && plain.serverRanges === false,
  detail: `${plain.status}, ranges=${plain.serverRanges}`,
}));

// A server that refuses everything must explain itself, not spin.
globalThis.fetch = async () => new Response('nope', { status: 403 });
realEngine.removeTask(plain.id);
const badId = realEngine.addTask({ url: 'https://cdn.cgc.edu.bd/private/secret.zip', startImmediately: true });
await sleep(500);
const bad = realEngine.getState().tasks.find((t) => t.id === badId);
check('a refused download ends in an explained error', () => ({
  ok: bad.status === 'error' && /403/.test(bad.errorMessage),
  detail: bad.errorMessage,
}));

stop();
check('engine stops cleanly', () => true);

// ---------------------------------------------------------------------------
// YouTube must never reach the plain HTTP engine.
//
// A tab cannot fetch a YouTube stream (signed URL + po-token + CORS), so sending
// one to addTask produced an opaque failure. These guards keep the routing in
// place: the dialog has to offer the link detector instead, and the dialog has
// to know which URLs are platform URLs at all.
// ---------------------------------------------------------------------------
const dialogSource = fs.readFileSync(new URL('../src/apps/DownloadManager.jsx', import.meta.url), 'utf8');
const jobsSource = fs.readFileSync(new URL('../src/lib/mediaJobs.js', import.meta.url), 'utf8');
check('the new-download dialog routes platform URLs elsewhere', () =>
  /isPlatformUrl\(u\)/.test(dialogSource) && /onMedia\(platform\[0\]\)/.test(dialogSource));
check('it only queues the non-platform URLs', () => /onAdd\(\{ urls: plain/.test(dialogSource));
check('the link detector can download, not just list', () =>
  /startMediaJob/.test(dialogSource) && /installExtractor/.test(dialogSource) && /Set up automatically/.test(dialogSource));
check('a platform list is shared, not duplicated per component', () => {
  const hits = (dialogSource.match(/youtube\.com\|youtu\.be/g) || []).length;
  return hits === 0 && /SOCIAL_HOSTS/.test(jobsSource);
});

for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
