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
/**
 * The desktop app's local agent. THE ONE SPEC. The bridge (`npm run bridge`) and
 * the Windows app both listen here; this used to say 8787 while the bridge
 * listened on 8790, so the hand-off always timed out and quietly fell back to
 * opening a web page — which is what "extension ta kichu kore na" looked like.
 */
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

/**
 * Resolve a platform page and *download it through the agent*.
 *
 * For YouTube/Facebook the extension cannot hand the page URL to the plain HTTP
 * engine — the media is behind signed URLs and the tab cannot read it. So the
 * agent resolves the page, picks the best merged format and streams progress
 * back through chrome.runtime so the popup / badge can show it.
 */
async function resolveAndDownload(pageUrl, format = 'bv*+ba/b') {
  const health = await fetchJson(`${LOCAL_AGENT}/health`, 1500);
  if (!health?.ok) {
    // No agent: open the app on the link detector so the user sees exactly what
    // is missing, instead of a silent no-op.
    const url = `${APP_URL.replace(/\/$/, '')}/#resolve=${encodeURIComponent(pageUrl)}`;
    await chrome.tabs.create({ url });
    note('No local agent — opened the app’s link detector instead');
    return { ok: false, via: 'web', url, error: 'The desktop app / bridge is not running.' };
  }
  const meta = await fetchJson(`${LOCAL_AGENT}/resolve`, 120000, { method: 'POST', body: { url: pageUrl } });
  if (!meta?.ok) return { ok: false, error: meta?.error || 'the extractor could not read that page' };
  const res = await fetch(`${LOCAL_AGENT}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: pageUrl, format, title: meta.title }),
  });
  if (!res.ok || !res.body) return { ok: false, error: `agent media ${res.status}` };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let last = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      last = event;
      if (typeof event.percent === 'number') {
        const pct = Math.max(0, Math.min(100, Math.round(event.percent)));
        chrome.action?.setBadgeText?.({ text: `${pct}%` });
        chrome.runtime.sendMessage({ type: 'cgc:progress', ...event, title: meta.title }).catch(() => {});
      }
    }
  }
  chrome.action?.setBadgeText?.({ text: '' });
  if (last?.ok) note(`Downloaded “${meta.title || pageUrl}” via the desktop app`);
  else note(`Download failed: ${last?.error || 'unknown'}`);
  return last?.ok ? { ok: true, via: 'agent', path: last.path, title: meta.title } : { ok: false, error: last?.error || 'download failed' };
}

/** Small JSON helper with a timeout — a stopped agent must not hang the popup. */
async function fetchJson(url, timeout = 5000, init = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
      method: init.method || 'GET',
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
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
  if (msg?.type === 'cgc:download-page') {
    // YouTube, Facebook, …: a real download via the agent's yt-dlp.
    const target = String(msg.url || '');
    if (!/^https?:\/\//i.test(target)) {
      reply({ ok: false, error: 'not a page url' });
      return true;
    }
    resolveAndDownload(target, msg.format || 'bv*+ba/b')
      .then(reply)
      .catch((err) => reply({ ok: false, error: err.message }));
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
