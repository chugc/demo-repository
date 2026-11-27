/**
 * A tiny virtual file system backed by localStorage so the desktop survives a
 * refresh. Files never actually exist on disk — only metadata does, which keeps
 * everything comfortably inside the storage quota.
 */
import { uid } from './utils.js';

const KEY = 'cgc.fs.v1';
const listeners = new Set();

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return seed();
    return JSON.parse(raw);
  } catch {
    return seed();
  }
}

let state = read();

function seed() {
  const now = Date.now();
  return {
    quick: ['Desktop', 'Downloads', 'Documents', 'Music', 'Pictures', 'Videos'],
    files: [
      {
        id: uid('f'),
        name: 'Welcome.txt',
        folder: 'Documents',
        size: 6400,
        ext: 'txt',
        createdAt: now - 1000 * 60 * 60 * 26,
        content:
          'Welcome to Chunarughat Govt. College!\n\nDouble-click any app icon to get started.\nOpen Download Manager to grab something from the web.\n\nTip: right-click the desktop to change the wallpaper.',
      },
      {
        id: uid('f'),
        name: 'roadmap-2027.md',
        folder: 'Documents',
        size: 14800,
        ext: 'md',
        createdAt: now - 1000 * 60 * 60 * 4,
        content: '# Roadmap\n\n- [x] Segmented downloading\n- [x] Pause / resume\n- [ ] Browser extension\n',
      },
    ],
  };
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage full — ignore, app stays usable for the session */
  }
  listeners.forEach((fn) => fn(state));
}

export const vfs = {
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  snapshot() {
    return state;
  },
  files(folder) {
    return folder ? state.files.filter((f) => f.folder === folder) : state.files;
  },
  add(file) {
    const entry = {
      id: uid('f'),
      createdAt: Date.now(),
      ...file,
    };
    state = { ...state, files: [entry, ...state.files] };
    persist();
    return entry;
  },
  remove(id) {
    state = { ...state, files: state.files.filter((f) => f.id !== id) };
    persist();
  },
  rename(id, name) {
    state = { ...state, files: state.files.map((f) => (f.id === id ? { ...f, name } : f)) };
    persist();
  },
  move(id, folder) {
    state = { ...state, files: state.files.map((f) => (f.id === id ? { ...f, folder } : f)) };
    persist();
  },
  usedBytes() {
    return state.files.reduce((sum, f) => sum + (f.size || 0), 0);
  },
  reset() {
    state = seed();
    persist();
  },
};

// Create a real, downloadable blob for a virtual file so "Open" and "Save"
// buttons do something tangible.
export function fileBlobUrl(file) {
  const header = `${file.name}\n${'='.repeat(file.name.length)}\n\n`;
  const body =
    file.content ||
    `This is a placeholder created by Chunarughat Govt. College.\n\nName: ${file.name}\nVirtual size: ${file.size} bytes\nCreated: ${new Date(
      file.createdAt || Date.now(),
    ).toLocaleString()}\n\nIn a real IDM the file would be assembled from ${'segments'} on disk.`;
  return URL.createObjectURL(new Blob([header + body], { type: 'text/plain' }));
}

export function downloadBlob(url, name) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
