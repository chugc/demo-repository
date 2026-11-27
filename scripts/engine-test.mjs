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

engine.updateSettings({ maxConcurrent: 2, connections: 4, speedLimit: 0, soundOnComplete: false });
const stop = engine.startEngine();

const small = 220 * 1024; // completes in a tick or two
const id = engine.addTask({ url: 'https://cdn.arenaos.dev/test/small-file.zip', size: small, startImmediately: true });
const big = engine.addTask({ url: 'https://cdn.arenaos.dev/test/big-movie.mp4', startImmediately: true });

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
  engine.addTask({ url: 'https://cdn.arenaos.dev/test/extra-1.zip', startImmediately: true }),
  engine.addTask({ url: 'https://cdn.arenaos.dev/test/extra-2.zip', startImmediately: true }),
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

engine.removeTask(id);
check('removeTask drops it', () => !engine.getState().tasks.some((t) => t.id === id));

engine.renameTask(big, 'renamed-clip.mp4');
const renamed = engine.getState().tasks.find((t) => t.id === big);
check('rename updates category + extension', () => renamed.name === 'renamed-clip.mp4' && renamed.category === 'video');

stop();
check('engine stops cleanly', () => true);

for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
