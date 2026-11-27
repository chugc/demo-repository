/**
 * The download engine.
 *
 * There is no real file being transferred — this is a browser demo — so the
 * engine simulates a server that supports HTTP range requests. What IS real:
 * the scheduling model. Every task is split into N segments (IDM calls them
 * connections), each segment advances independently, a queue limits how many
 * tasks run at once, and pause/resume keeps the partial bytes so a resumed
 * task continues from where it stopped.
 */
import { uid, hashCode, fileNameFromUrl, categoryOf, extOf, seededRandom } from './utils.js';

export const STORAGE_KEY = 'cgc.dm.v1';

export const SERVERS = [
  { id: 'eu', label: 'Frankfurt mirror', color: '#60a5fa', factor: 1 },
  { id: 'us', label: 'Virginia mirror', color: '#34d399', factor: 0.82 },
  { id: 'sg', label: 'Singapore mirror', color: '#fbbf24', factor: 1.14 },
  { id: 'cdn', label: 'Edge CDN', color: '#f472b6', factor: 1.35 },
];

/** IDM-style ceiling: one file can be pulled over at most 100 connections. */
export const MAX_CONNECTIONS = 100;
export const MIN_CONNECTIONS = 1;

/** Clamp anything (a slider, a URL parameter, a saved profile) to 1…100. */
export function clampConnections(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return DEFAULT_SETTINGS.connections;
  return Math.min(MAX_CONNECTIONS, Math.max(MIN_CONNECTIONS, v));
}

export const DEFAULT_SETTINGS = {
  connections: 8, // segments per task, up to MAX_CONNECTIONS (100)
  speedLimit: 0, // bytes/sec, 0 = unlimited
  maxConcurrent: 3,
  autoRetry: true,
  soundOnComplete: true,
  startInQueue: false,
  server: 'cdn',
};

const MB = 1024 * 1024;
const TYPICAL_SIZES = [
  [/\.(mp4|mkv|webm|mov)$/i, [180, 1400]],
  [/\.(mp3|m4a|flac)$/i, [4, 42]],
  [/\.(zip|rar|7z|iso)$/i, [60, 900]],
  [/\.(pdf|epub)$/i, [0.4, 18]],
  [/\.(jpg|png|webp|avif)$/i, [0.3, 9]],
  [/\.(exe|msi|apk|dmg)$/i, [12, 240]],
];

function deriveSize(task) {
  const known = TYPICAL_SIZES.find(([re]) => re.test(task.name));
  const [min, max] = known ? known[1] : [1.5, 320];
  const rand = seededRandom(hashCode(task.url + task.name));
  const mb = min + rand() * (max - min);
  // Round to something that looks like a real Content-Length.
  return Math.max(1024, Math.round(mb * MB));
}

let state = { tasks: [], settings: { ...DEFAULT_SETTINGS } };

function blankTask(input) {
  const url = (input.url || '').trim();
  const name = input.name?.trim() || fileNameFromUrl(url) || 'unknown-file.bin';
  const task = {
    id: uid('dl'),
    url,
    name,
    category: input.category || categoryOf(name),
    ext: extOf(name),
    folder: input.folder || 'Downloads',
    createdAt: Date.now(),
    startedAt: null,
    completedAt: null,
    size: 0,
    downloaded: 0,
    connections: clampConnections(input.connections || state?.settings?.connections || DEFAULT_SETTINGS.connections),
    segments: [],
    status: 'queued', // queued | connecting | running | paused | complete | error
    errorMessage: '',
    elapsed: 0,
    speed: 0,
    peakSpeed: 0,
    history: [], // [{t, speed}]
    resumeCount: 0,
    attempts: 0,
  };
  task.size = input.size || deriveSize(task);
  return task;
}

function makeSegments(size, count) {
  const segments = [];
  // Never create empty parts: a 300-byte file cannot be split 100 ways.
  count = Math.min(clampConnections(count), Math.max(1, Math.floor(size)));
  const chunk = Math.floor(size / count);
  for (let i = 0; i < count; i++) {
    const start = i * chunk;
    const end = i === count - 1 ? size : start + chunk;
    segments.push({ id: i, start, end, done: 0 });
  }
  return segments;
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { tasks: [], settings: { ...DEFAULT_SETTINGS }, seq: 0 };
    const parsed = JSON.parse(raw);
    return {
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
      seq: parsed.seq || 0,
    };
  } catch {
    return { tasks: [], settings: { ...DEFAULT_SETTINGS }, seq: 0 };
  }
}

state = load();
const listeners = new Set();
let saveTimer = null;

function emit() {
  const snapshot = {
    tasks: state.tasks,
    settings: state.settings,
  };
  listeners.forEach((fn) => fn(snapshot));
}

function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      // History entries are trimmed so localStorage never overflows.
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* ignore quota errors */
    }
  }, 400);
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getState() {
  return { tasks: state.tasks, settings: state.settings };
}

export function updateSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  emit();
  save();
}

function find(id) {
  return state.tasks.find((t) => t.id === id);
}

export function addTask(input) {
  const task = blankTask(input);
  if (!/^https?:\/\//i.test(task.url)) {
    task.status = 'error';
    task.errorMessage = 'Invalid URL — it must start with http:// or https://';
  } else if (input.startImmediately && !state.settings.startInQueue) {
    // Respect the concurrency limit even when the user picked "start now":
    // with every slot busy the task has to wait in the queue like in IDM.
    const active = state.tasks.filter((t) => t.status === 'running' || t.status === 'connecting').length;
    if (active < state.settings.maxConcurrent) {
      task.status = 'connecting';
      task.startedAt = Date.now();
      task.segments = makeSegments(task.size, task.connections);
    } else {
      task.status = 'queued';
    }
  } else {
    task.status = 'queued';
  }
  state.tasks = [task, ...state.tasks];
  emit();
  save();
  pump();
  return task.id;
}

export function addTasks(inputs) {
  return inputs.map((i) => addTask(i));
}

let pumpLock = false;

/** Promote queued tasks while there is a free connection slot. */
export function pump() {
  if (pumpLock) return;
  pumpLock = true;
  const running = state.tasks.filter((t) => t.status === 'running' || t.status === 'connecting');
  let slots = Math.max(0, state.settings.maxConcurrent - running.length);
  if (slots > 0) {
    const queued = [...state.tasks]
      .filter((t) => t.status === 'queued')
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const task of queued) {
      if (slots-- <= 0) break;
      task.status = 'connecting';
      task.startedAt = task.startedAt || Date.now();
      task.connectUntil = Date.now() + 500 + Math.random() * 500;
      if (!task.segments.length) task.segments = makeSegments(task.size, task.connections);
    }
  }
  pumpLock = false;
  emit();
  save();
}

export function pauseTask(id) {
  const task = find(id);
  if (!task || !['running', 'connecting'].includes(task.status)) return;
  task.status = 'paused';
  task.speed = 0;
  emit();
  save();
  pump();
}

export function resumeTask(id) {
  const task = find(id);
  if (!task) return;
  if (task.status === 'error') {
    task.errorMessage = '';
    task.status = 'queued';
  }
  if (task.status === 'paused') {
    task.resumeCount += 1;
    task.status = 'connecting';
    task.connectUntil = Date.now() + 350 + Math.random() * 400;
    task.startedAt = task.startedAt || Date.now();
  }
  pump();
}

export function removeTask(id, deleteFile = true) {
  const task = find(id);
  if (!task) return;
  state.tasks = state.tasks.filter((t) => t.id !== id);
  emit();
  save();
  pump();
}

export function clearCompleted() {
  state.tasks = state.tasks.filter((t) => t.status !== 'complete');
  emit();
  save();
}

export function retryTask(id) {
  const task = find(id);
  if (!task) return;
  task.status = 'queued';
  task.errorMessage = '';
  task.segments = [];
  task.downloaded = 0;
  task.elapsed = 0;
  task.attempts += 1;
  emit();
  save();
  pump();
}

export function setTaskFileId(id, fileId) {
  const task = find(id);
  if (task) task.fileId = fileId;
  save();
}

export function renameTask(id, name) {
  const task = find(id);
  if (!task) return;
  task.name = name;
  task.ext = extOf(name);
  task.category = categoryOf(name);
  emit();
  save();
}

/**
 * Change how many connections a task uses. Unfinished bytes are re-split across
 * the new number of parts and the bytes already fetched are kept, which is what
 * IDM does when you change "connections" on a paused download.
 */
export function setTaskConnections(id, count) {
  const task = state.tasks.find((t) => t.id === id);
  if (!task) return false;
  const next = clampConnections(count);
  const fetched = task.downloaded;
  task.connections = next;
  task.segments = makeSegments(task.size, next);
  // Put the already-downloaded bytes back into the new parts, front to back.
  let left = fetched;
  for (const seg of task.segments) {
    const len = seg.end - seg.start;
    seg.done = Math.min(len, Math.max(0, left));
    left -= seg.done;
  }
  emit();
  save();
  return true;
}

export function patchTask(id, patch) {
  const task = find(id);
  if (!task) return;
  Object.assign(task, patch);
  if (patch.connections && task.status !== 'complete') {
    // Re-slice the unfinished bytes across the new number of segments.
    const remaining = task.size - task.downloaded;
    const count = Math.max(1, Math.min(16, patch.connections));
    const chunk = Math.floor(remaining / count);
    let cursor = task.downloaded;
    task.segments = Array.from({ length: count }, (_, i) => {
      const start = cursor;
      const end = i === count - 1 ? task.size : start + chunk;
      cursor = end;
      return { id: i, start, end, done: 0 };
    });
  }
  emit();
  save();
}

export function setSpeedLimit(bytesPerSecond) {
  state.settings = { ...state.settings, speedLimit: bytesPerSecond };
  emit();
  save();
}

export function nudgeSpeed() {
  // Slight global network variation, shared by every running task, so the
  // graph feels like one connection instead of a pile of independent ones.
  return 0.75 + Math.random() * 0.55;
}

function tick() {
  const now = Date.now();
  const settings = state.settings;
  let changed = false;
  const network = nudgeSpeed();

  // Wake up queued work when slots are free.
  const activeCount = state.tasks.filter((t) => t.status === 'running' || t.status === 'connecting').length;
  if (activeCount < settings.maxConcurrent) pump();

  for (const task of state.tasks) {
    if (task.status === 'connecting') {
      if (!task.connectUntil || now >= task.connectUntil) {
        task.status = 'running';
        task.connectUntil = null;
        if (!task.segments.length) task.segments = makeSegments(task.size, task.connections);
        changed = true;
      }
      continue;
    }
    if (task.status !== 'running') continue;

    const server = SERVERS.find((s) => s.id === settings.server) || SERVERS[0];
    const dt = Math.min(1, (now - (task.lastTick || now - 250)) / 1000) || 0.25;
    task.lastTick = now;

    // Base throughput: a fun pipe between 1.2 and 9 MB/s scaled by server. Small
    // files get a saner pipe so short transfers do not finish instantly.
    const cap = task.size < 40 * MB ? 2.4 * MB : 9 * MB;
    const base = (1.2 + (hashCode(task.url) % 780) / 100) * MB * server.factor;
    let target = Math.min(base, cap) * network;
    if (settings.speedLimit > 0) target = Math.min(target, settings.speedLimit * (0.92 + Math.random() * 0.1));

    // Occasional congestion dip.
    if (Math.random() < 0.035) task.congestedUntil = now + 600 + Math.random() * 1400;
    const throttled = task.congestedUntil && now < task.congestedUntil;
    if (throttled) target *= 0.25 + Math.random() * 0.25;

    const bytes = Math.round(target * dt);
    const remaining = task.size - task.downloaded;
    const added = Math.min(bytes, remaining);

    if (added > 0) distribute(task, added, dt);
    task.downloaded = Math.min(task.size, task.downloaded + added);
    task.elapsed += dt;
    task.speed = Math.max(1, Math.round(target));
    task.peakSpeed = Math.max(task.peakSpeed || 0, Math.round(target));

    task.history = [...(task.history || []).slice(-79), { t: now, speed: task.speed }];
    changed = true;

    if (task.downloaded >= task.size) {
      task.status = 'complete';
      task.completedAt = now;
      task.speed = 0;
      task.segments = task.segments.map((s) => ({ ...s, done: s.end - s.start }));
      task.elapsed = Math.max(1, (now - (task.startedAt || now)) / 1000);
      if (settings.soundOnComplete) playChime();
      pump();
    }
  }

  if (changed) {
    emit();
    save();
  }
}

function distribute(task, bytes, dt = 0.25) {
  // Spread the new bytes across unfinished segments with a little randomness so
  // the segmented progress bar looks like independent connections at work.
  const open = task.segments.filter((s) => s.done < s.end - s.start);
  if (!open.length) return;
  // A connection that has not started yet picks up a tiny initial read, which is
  // what makes all N bars appear "alive" within the first second.
  open.forEach((seg) => {
    if (seg.done === 0) {
      const startBytes = Math.min(seg.end - seg.start, Math.round(8 * 1024 * dt * 4));
      seg.done += startBytes;
      bytes -= startBytes;
    }
  });
  const weights = open.map(() => 0.5 + Math.random());
  const total = weights.reduce((a, b) => a + b, 0);
  let left = bytes;
  open.forEach((seg, i) => {
    const room = seg.end - seg.start - seg.done;
    const share = i === open.length - 1 ? left : Math.min(room, Math.round((bytes * weights[i]) / total));
    seg.done = Math.min(seg.end - seg.start, seg.done + Math.max(0, share));
    left -= share;
  });
}

let chimeCtx = null;
export function playChime() {
  try {
    chimeCtx = chimeCtx || new (window.AudioContext || window.webkitAudioContext)();
    const ctx = chimeCtx;
    const now = ctx.currentTime;
    [880, 1174.7].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, now + i * 0.12);
      gain.gain.linearRampToValueAtTime(0.07, now + i * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.12 + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * 0.12);
      osc.stop(now + i * 0.12 + 0.4);
    });
  } catch {
    /* audio is a nice-to-have */
  }
}

let timer = null;
let engineUsers = 0;

/**
 * Every component that wants live numbers calls this. The interval is shared and
 * reference counted so windows opening or closing never stop the clock or leak a
 * second timer.
 */
export function startEngine() {
  engineUsers += 1;
  if (!timer) {
    timer = setInterval(tick, 250);
    pump();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    engineUsers = Math.max(0, engineUsers - 1);
    if (engineUsers === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function resetAll() {
  state = { tasks: [], settings: { ...DEFAULT_SETTINGS }, seq: 0 };
  localStorage.removeItem(STORAGE_KEY);
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  engineUsers = 0;
  emit();
}

// Seed a couple of finished downloads the first time someone opens the app so
// the Download Manager does not look empty.
export function seedIfEmpty(files = []) {
  if (state.tasks.length) return;
  const now = Date.now();
  const seedTasks = [
    {
      name: 'cgc-wallpapers.zip',
      url: 'https://cdn.cgc.edu.bd/packs/cgc-wallpapers.zip',
      size: 264 * MB,
      done: 264 * MB,
      when: now - 1000 * 60 * 60 * 27,
    },
    {
      name: 'inter-font-family.pdf',
      url: 'https://files.cgc.edu.bd/type/inter-font-family.pdf',
      size: 3.4 * MB,
      done: 3.4 * MB,
      when: now - 1000 * 60 * 60 * 3,
    },
  ];
  state.tasks = seedTasks.map((s) => {
    const segments = makeSegments(s.size, DEFAULT_SETTINGS.connections).map((seg) => ({
      ...seg,
      done: seg.end - seg.start,
    }));
    return {
      ...blankTask({ url: s.url, name: s.name, size: s.size }),
      category: categoryOf(s.name),
      downloaded: s.done,
      size: s.size,
      segments,
      status: 'complete',
      createdAt: s.when,
      startedAt: s.when,
      completedAt: s.when + 40000,
      seeded: true,
      elapsed: 40,
      speed: 0,
      peakSpeed: 6.4 * MB,
      history: Array.from({ length: 24 }, (_, i) => ({ t: s.when + i * 1500, speed: 2 * MB + Math.random() * 5 * MB })),
    };
  });
  emit();
  save();
}
