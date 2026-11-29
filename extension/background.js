/**
 * CGC Download Manager — background service worker (MV3).
 *
 * Its whole job is to turn "the user picked these media URLs" into a download,
 * and to do that in the right place:
 *
 *   • the CGC desktop app is installed → POST the queue to its local agent
 *     (http://127.0.0.1:8787) so the native 100-part engine downloads it;
 *   • otherwise → open the app's download manager with everything pre-filled
 *     (`/#dm=…`), which works in any browser with no install at all.
 *
 * Nothing leaves the machine: the local agent is on loopback and the fallback is
 * a normal page load.
 */
const APP_URL = 'https://chugc.github.io/demo-repository/';
const LOCAL_AGENT = 'http://127.0.0.1:8787';
const HISTORY_KEY = 'cgc.handoff';
const MAX_PARTS = 100;

const log = [];
function note(text) {
  log.unshift({ t: Date.now(), text });
  log.length = Math.min(log.length, 40);
  chrome.storage?.local?.set({ cgcLog: log });
}

// The default must be the *ceiling*, not a smaller number that quietly
// replaces what the user asked for: the app's dialog and these menus now agree
// on 100 parts, and 16 here was resetting hand-offs that asked for more.
const DEFAULT_PARTS = 100;

const clampParts = (n) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) && v > 0 ? Math.min(MAX_PARTS, Math.max(1, v)) : DEFAULT_PARTS;
};

/** The minimal record the app needs; also what `/#dm=` carries. */
function payloadFor(items, parts) {
  return {
    parts: clampParts(parts),
    items: items
      .filter((i) => i && /^https?:\/\//i.test(i.url || ''))
      .map((i) => ({
        url: i.url,
        name: i.name || '',
        kind: i.kind || '',
        quality: i.quality || '',
        pageUrl: i.pageUrl || '',
      })),
  };
}

/**
 * Try the local agent first. It only exists when the desktop app is installed,
 * so a failure is normal and must stay silent — no scary console noise.
 */
async function tryAgent(payload) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1200);
    const res = await fetch(`${LOCAL_AGENT}/enqueue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (!res.ok) return { ok: false, reason: `agent ${res.status}` };
    const body = await res.json().catch(() => ({}));
    return { ok: true, via: 'desktop', queued: body.queued ?? payload.items.length };
  } catch (err) {
    return { ok: false, reason: 'no local agent' };
  }
}

/**
 * Encode the payload for the app URL. base64url keeps the fragment readable by
 * both sides and survives URL normalisation in every browser.
 */
function encodePayload(payload) {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function handOff(payload) {
  const viaApp = `${APP_URL.replace(/\/$/, '')}/#dm=${encodePayload(payload)}`;
  const agent = await tryAgent(payload);
  const result = agent.ok
    ? { ok: true, via: 'desktop', url: viaApp, count: payload.items.length }
    : { ok: true, via: 'web', url: viaApp, count: payload.items.length };

  note(
    agent.ok
      ? `Sent ${payload.items.length} item(s) to the desktop app (${payload.parts} parts each)`
      : `Desktop app not running — opened the web download manager with ${payload.items.length} item(s)`,
  );

  await chrome.storage?.local?.set({ [HISTORY_KEY]: { ...payload, at: Date.now() } });
  if (chrome.action?.setBadgeText) {
    chrome.action.setBadgeBackgroundColor({ color: '#2b7fd4' });
    chrome.action.setBadgeText({ text: String(Math.min(99, payload.items.length)) });
  }
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'cgc:send-to-app') {
    const payload = payloadFor(msg.items || [], msg.parts);
    if (!payload.items.length) {
      reply({ ok: false, error: 'nothing to download' });
      return true;
    }
    handOff(payload).then(reply).catch((err) => reply({ ok: false, error: err.message }));
    return true; // async reply
  }
  if (msg?.type === 'cgc:resolve-page') {
    // Hand the page to the app's link detector (#resolve=<page url>).
    const target = String(msg.url || '');
    if (!/^https?:\/\//i.test(target)) {
      reply({ ok: false, error: 'not a page url' });
      return true;
    }
    const url = `${APP_URL.replace(/\/$/, '')}/#resolve=${encodeURIComponent(target)}`;
    chrome.tabs.create({ url });
    note(`Asked the app to resolve ${new URL(target).hostname}`);
    reply({ ok: true, url });
    return true;
  }
  if (msg?.type === 'cgc:open-app') {
    chrome.tabs.create({ url: APP_URL });
    reply({ ok: true });
    return true;
  }
  return false;
});

chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== 'toggle-overlay') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'cgc:toggle-overlay' }).catch(() => {});
});

// Right-click a video/image → "Download with CGC" (the "click on it" path).
chrome.runtime.onInstalled.addListener(() => {
  for (const [id, title] of [
    ['cgc-send-media', 'Download with CGC Download Manager'],
    ['cgc-send-link', 'Send this link to CGC Download Manager'],
  ]) {
    chrome.contextMenus.create({ id, title, contexts: ['video', 'audio', 'image'] });
    chrome.contextMenus.create({ id, title, contexts: ['link'] });
  }
  note('Installed — open any page and click the CGC badge');
});

chrome.contextMenus?.onClicked.addListener(async (info, tab) => {
  const url = info.srcUrl || info.linkUrl;
  if (!url) return;
  const kind = info.mediaType === 'video' ? 'video' : info.mediaType === 'audio' ? 'audio' : info.mediaType === 'image' ? 'image' : '';
  // Use the user's saved preference, falling back to the full 100 parts.
  let saved = null;
  try {
    saved = await chrome.storage?.local?.get?.('cgcParts');
  } catch {
    /* storage can be unavailable (private window); the default is fine */
  }
  const payload = payloadFor(
    [{ url, kind, pageUrl: info.pageUrl || tab?.url || '' }],
    saved?.cgcParts ?? DEFAULT_PARTS,
  );
  await handOff(payload);
});
