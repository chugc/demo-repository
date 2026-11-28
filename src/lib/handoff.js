/**
 * Handing downloads over from the browser extension.
 *
 * The extension has two delivery paths (see extension/background.js):
 *
 *   1. the desktop app is running → POST to its local agent, no URL needed;
 *   2. otherwise → open  …/#dm=<base64url payload>  and this module picks it up,
 *      queues the downloads and opens the Download Manager pre-filled.
 *
 * The payload is deliberately tiny and untrusted: URLs are re-validated here, the
 * part count is clamped to 1…100, and the fragment is cleared afterwards so a
 * refresh does not queue everything a second time.
 */
import * as dl from './downloadEngine.js';
import { clampConnections } from './downloadEngine.js';

const HASH_PREFIX = '#dm=';

function decodeBase64Url(text) {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** `#resolve=<url>` from the extension: open the link detector for that page. */
export function decodeResolve(hash) {
  if (typeof hash !== 'string' || !hash.startsWith('#resolve=')) return null;
  try {
    const url = decodeURIComponent(hash.slice('#resolve='.length));
    return /^https?:\/\//i.test(url) ? url : null;
  } catch {
    return null;
  }
}

/** Returns `{ parts, items }` or null. Never throws: a bad link is just ignored. */
export function decodeHandoff(hash) {
  if (typeof hash !== 'string' || !hash.startsWith(HASH_PREFIX)) return null;
  try {
    const parsed = JSON.parse(decodeBase64Url(hash.slice(HASH_PREFIX.length)));
    const items = (Array.isArray(parsed.items) ? parsed.items : [])
      .filter((i) => i && /^https?:\/\//i.test(String(i.url || '')))
      .slice(0, 100)
      .map((i) => ({
        url: String(i.url),
        name: i.name ? String(i.name).slice(0, 160) : '',
        kind: i.kind ? String(i.kind) : '',
        quality: i.quality ? String(i.quality).slice(0, 16) : '',
        pageUrl: i.pageUrl ? String(i.pageUrl).slice(0, 2048) : '',
      }));
    if (!items.length) return null;
    return { parts: clampConnections(parsed.parts), items };
  } catch {
    return null;
  }
}

/**
 * Queue the items that the extension sent and return `{ added, parts }` so the
 * caller can open the Download Manager with the right dialog.
 */
export function applyHandoff(payload) {
  if (!payload || !payload.items?.length) return null;
  const parts = clampConnections(payload.parts);
  for (const item of payload.items) {
    dl.addTask({
      url: item.url,
      name: item.name || undefined,
      connections: parts,
      // media captured from a page belongs in the media folder when its
      // extension says so, otherwise the normal Downloads folder
      startImmediately: true,
    });
  }
  return { added: payload.items.length, parts };
}
