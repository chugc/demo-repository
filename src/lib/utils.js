export const clsx = (...parts) => parts.filter(Boolean).join(' ');

export const uid = (prefix = 'id') =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function hashCode(str = '') {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
export function formatBytes(bytes = 0, digits = 1) {
  if (!bytes) return '0 B';
  const i = Math.min(UNITS.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value.toFixed(i === 0 ? 0 : digits)} ${UNITS[i]}`;
}

export function formatSpeed(bytesPerSec = 0) {
  return `${formatBytes(bytesPerSec, 1)}/s`;
}

export function formatDuration(seconds) {
  if (!isFinite(seconds) || seconds <= 0) return '—';
  const s = Math.round(seconds);
  if (s < 60) return `${s} sec`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} sec`;
  const h = Math.floor(m / 60);
  return `${h} hr ${m % 60} min`;
}

export function clock(date = new Date()) {
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export function clockSeconds(date = new Date()) {
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

export function dateLong(date = new Date()) {
  return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

export function shortDate(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function timeAgo(ts) {
  if (!ts) return '—';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days} day${days > 1 ? 's' : ''} ago`;
  return shortDate(ts);
}

export function extOf(name = '') {
  const clean = name.split('?')[0];
  const idx = clean.lastIndexOf('.');
  return idx === -1 ? '' : clean.slice(idx + 1).toLowerCase();
}

export const CATEGORIES = [
  { id: 'video', label: 'Video' },
  { id: 'music', label: 'Music' },
  { id: 'programs', label: 'Programs' },
  { id: 'documents', label: 'Documents' },
  { id: 'compressed', label: 'Compressed' },
  { id: 'images', label: 'Images' },
  { id: 'other', label: 'Other' },
];

export function categoryOf(name = '') {
  const ext = extOf(name);
  if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'm4v'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac'].includes(ext)) return 'music';
  if (['exe', 'msi', 'apk', 'dmg', 'deb', 'appimage'].includes(ext)) return 'programs';
  if (['pdf', 'doc', 'docx', 'txt', 'md', 'xls', 'xlsx', 'ppt', 'pptx', 'csv'].includes(ext)) return 'documents';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'iso', 'xz'].includes(ext)) return 'compressed';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'].includes(ext)) return 'images';
  return 'other';
}

export function fileNameFromUrl(url = '') {
  try {
    const path = new URL(url).pathname;
    const last = decodeURIComponent(path.split('/').filter(Boolean).pop() || '');
    return last || `download-${Date.now().toString(36)}`;
  } catch {
    return url.split('/').filter(Boolean).pop() || 'download.bin';
  }
}

export function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

export function bytesToSizeLabel(bytes) {
  return formatBytes(bytes, bytes > 1024 * 1024 * 1024 ? 2 : 1);
}

export function seededRandom(seed) {
  let state = seed % 2147483647;
  if (state <= 0) state += 2147483646;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
