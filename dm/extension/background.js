/**
 * download manager™ — service worker.
 *
 * Three jobs, in order of how much they matter:
 *
 *  1. **Notice downloads.** `chrome.downloads` sees every download the browser
 *     starts, and `chrome.webRequest` sees media and attachments that never
 *     become a browser download at all. Both feed the same list.
 *  2. **Take the download over.** Unless the user asked to only watch, a caught
 *     download is cancelled in the browser and handed to the app — which is the
 *     one thing an ordinary extension cannot do: fetch a link that the page
 *     could not, because it has no cookie jar, no CORS exemption and no
 *     referrer.
 *  3. **Keep working when the app is not there.** No app: the link is still
 *     offered, saved in the extension, and can be fetched by the browser
 *     through the app's loopback bridge *if* the app is running, or downloaded
 *     by the browser itself as a last resort. A dead hand-off must never look
 *     like a dead extension.
 *
 * Everything here is event-driven and must survive being killed every 30
 * seconds; nothing may live only in a module variable.
 */
import { classifyResponse, fileNameFromDisposition, handoffBody, humanSize, identityFrom, isWatchPage } from './lib/capture.js';

/** Where the app listens. The app's bridge and this must agree — a mismatch here
 *  was, in an earlier version, the reason a hand-off silently never happened. */
const APP_PORT = 8787;
const APP = `http://127.0.0.1:${APP_PORT}`;

const KEY = {
  settings: 'dm.settings',
  caught: 'dm.caught',
  seenApp: 'dm.seenApp',
  handoffs: 'dm.handoffs',
  identity: 'dm.identity',
};

/** Defaults that make the extension useful the moment it is installed. */
const DEFAULT_SETTINGS = {
  /** 'app' = hand to download manager, 'watch' = list only, ask nothing. */
  mode: 'app',
  /** Catch media (video/audio) responses, not just browser downloads. */
  media: true,
  /** Ask before taking over a download the user started. */
  confirm: false,
  /** Files smaller than this are ignored (avatar images, tracking pixels). */
  minSize: 128 * 1024,
  /** The app's own roots, so the extension never fights itself. Only the app's
   *  exact origin is skipped: a file served by a local dev server is still a
   *  file the user asked for. */
  appOrigins: [`127.0.0.1:${APP_PORT}`, `localhost:${APP_PORT}`],
};

const MAX_CAUGHT = 200;

/**
 * A URL pointing at the app's own bridge. Not "everything on 127.0.0.1": a file
 * on a local dev server is an ordinary download, and an earlier version skipped
 * every loopback URL, which silently broke exactly that case.
 */
function isBridgeLink(url, settings) {
  const hosts = settings?.appOrigins?.length ? settings.appOrigins : [`127.0.0.1:${APP_PORT}`, `localhost:${APP_PORT}`];
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return false;
    return hosts.some((host) => parsed.host === host);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- storage
async function getSettings() {
  const stored = await chrome.storage.local.get(KEY.settings);
  return { ...DEFAULT_SETTINGS, ...(stored[KEY.settings] || {}) };
}

async function setSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [KEY.settings]: next });
  await updateBadge();
  return next;
}

async function getCaught() {
  const stored = await chrome.storage.local.get(KEY.caught);
  return Array.isArray(stored[KEY.caught]) ? stored[KEY.caught] : [];
}

/**
 * Add a caught link. One row per URL: a page that requests the same file twice
 * (a range retry, a lazy reload) must not fill the list with copies.
 * Returns the list after the change.
 */
async function remember(item) {
  const list = await getCaught();
  const url = String(item.url || '');
  if (!/^https?:/i.test(url)) return list;
  const at = Date.now();
  const existing = list.find((x) => x.url === url);
  if (existing) {
    existing.at = at;
    existing.taken = false;
    if (item.size) existing.size = item.size;
    if (item.stream) existing.stream = true;
    if (item.page) existing.page = true;
  } else {
    list.unshift({
      url,
      name: item.name || '',
      kind: item.kind || 'file',
      // A stream playlist is joined by the app, not saved as a text file.
      stream: !!item.stream,
      // A watch page: the app reads the qualities out of it.
      page: !!item.page,
      size: item.size || 0,
      pageUrl: item.pageUrl || '',
      pageTitle: item.pageTitle || '',
      at,
      taken: false,
    });
    if (list.length > MAX_CAUGHT) list.length = MAX_CAUGHT;
  }
  await chrome.storage.local.set({ [KEY.caught]: list });
  await updateBadge();
  // Push to the app in the background; a failure is normal when it is closed.
  pushToApp().catch(() => {});
  return list;
}

/**
 * The headers a session lives in, chosen by `identityFrom` in `lib/capture.js`.
 *
 * This is the whole reason a download manager beats a link: the browser is
 * already authenticated, so its `Cookie`/`Referer`/`User-Agent` make a protected
 * file work. What is kept, and what must never be, is decided in one place and
 * re-checked in Rust — see `lib/capture.js#identityFrom` and
 * `dm/src/identity.rs`.
 */

/** Identities are per host, so they are stored under it and never merged across. */
async function saveIdentity(host, headers) {
  if (!host || !headers.length) return;
  const stored = await chrome.storage.local.get(KEY.identity);
  const map = stored[KEY.identity] && typeof stored[KEY.identity] === 'object' ? stored[KEY.identity] : {};
  map[host] = { headers, at: Date.now() };
  // Bounded: a browser left open for a week visits thousands of hosts, and a
  // storage entry per host is not why this extension exists.
  const keys = Object.keys(map);
  if (keys.length > 120) {
    keys.sort((a, b) => (map[a].at || 0) - (map[b].at || 0));
    for (const k of keys.slice(0, keys.length - 120)) delete map[k];
  }
  await chrome.storage.local.set({ [KEY.identity]: map });
}

async function identityFor(url) {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  const stored = await chrome.storage.local.get(KEY.identity);
  const hit = (stored[KEY.identity] || {})[host];
  if (!hit || !Array.isArray(hit.headers) || !hit.headers.length) return undefined;
  return { host, headers: hit.headers };
}

async function forget(url) {
  const list = (await getCaught()).filter((x) => x.url !== url);
  await chrome.storage.local.set({ [KEY.caught]: list });
  await updateBadge();
  return list;
}

async function markTaken(url) {
  const list = await getCaught();
  const hit = list.find((x) => x.url === url);
  if (hit) hit.taken = true;
  await chrome.storage.local.set({ [KEY.caught]: list });
  await updateBadge();
}

/** The number on the toolbar icon: links waiting to be downloaded. */
async function updateBadge() {
  const list = await getCaught();
  const waiting = list.filter((x) => !x.taken).length;
  await chrome.action.setBadgeBackgroundColor({ color: waiting ? '#63f1c7' : '#3a4453' }).catch(() => {});
  await chrome.action.setBadgeTextColor?.({ color: '#04231d' }).catch(() => {});
  await chrome.action.setBadgeText({ text: waiting ? String(waiting > 99 ? '99+' : waiting) : '' }).catch(() => {});
}

// ------------------------------------------------------------- the app
let appAlive = false;
let appCheckedAt = 0;

/** Is the app there? Cached for a second so a page full of files asks once. */
async function appPresent(force = false) {
  if (!force && Date.now() - appCheckedAt < 1000) return appAlive;
  appCheckedAt = Date.now();
  try {
    const res = await fetchWithTimeout(`${APP}/extension/ping`, { method: 'GET' }, 700);
    if (!res.ok) throw new Error(`ping ${res.status}`);
    const body = await res.json();
    appAlive = !!body?.ok;
    if (appAlive) await chrome.storage.local.set({ [KEY.seenApp]: { version: body.version, at: Date.now() } });
  } catch {
    appAlive = false;
  }
  return appAlive;
}

function fetchWithTimeout(url, options, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

/** Everything caught since the last successful push. Bounded, and quiet. */
async function pushToApp() {
  if (!(await appPresent())) return { ok: false, reason: 'the app is not running' };
  const list = await getCaught();
  const fresh = list.slice(0, 60).map((x) => ({
    url: x.url,
    name: x.name,
    kind: x.kind,
    size: x.size,
    pageUrl: x.pageUrl,
    seenAt: x.at,
  }));
  if (!fresh.length) return { ok: true, accepted: 0 };
  try {
    const res = await fetchWithTimeout(
      `${APP}/extension/links`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ links: fresh }) },
      1500,
    );
    return { ok: res.ok, accepted: (await res.json().catch(() => ({}))).accepted || 0 };
  } catch (err) {
    appAlive = false;
    return { ok: false, reason: String(err) };
  }
}

/** Ask the app for a one-use link the browser can save with its own downloader. */
async function bridgeLink(url, name) {
  const res = await fetchWithTimeout(
    `${APP}/extension/fetch`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, name }) },
    2000,
  );
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `app ${res.status}`);
  const body = await res.json();
  return `${APP}${body.url}`;
}

/** Hand a download to the app: it downloads, the extension just reports. */
async function handToApp(url, name) {
  // The browser's headers for this host, so a session-protected file downloads
  // the way it would in the browser. `undefined` when nothing was captured, and
  // the app then sends a plain request exactly as before.
  const identity = await identityFor(url).catch(() => undefined);
  const res = await fetchWithTimeout(
    `${APP}/extension/download`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(handoffBody(url, name, identity ? { [identity.host]: identity } : {})),
    },
    2000,
  );
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `app ${res.status}`);
  return res.json();
}

/**
 * Queue many links in one request.
 *
 * The popup's "Get all" and the page catcher find a dozen files at once; a
 * `POST` per file would be a dozen round trips and a locked popup. Each link is
 * expanded with its own host's identity here, so a bulk send is exactly as
 * scoped as a single one.
 */
async function handManyToApp(items) {
  const identities = await chrome.storage.local.get(KEY.identity);
  const map = identities[KEY.identity] || {};
  const links = items.map((item) => handoffBody(item.url, item.name, map));
  const res = await fetchWithTimeout(
    `${APP}/extension/download-all`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ links }),
    },
    5000,
  );
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `app ${res.status}`);
  return res.json();
}

async function noteHandoff(entry) {
  const stored = await chrome.storage.local.get(KEY.handoffs);
  const list = Array.isArray(stored[KEY.handoffs]) ? stored[KEY.handoffs] : [];
  list.unshift({ ...entry, at: Date.now() });
  await chrome.storage.local.set({ [KEY.handoffs]: list.slice(0, 40) });
}

// --------------------------------------------------- watching the browser
/**
 * A browser download the extension should look at. `chrome.downloads.onCreated`
 * fires once per download; the decision is made on the URL there because the
 * response headers are not available until it starts. The interceptor below
 * does the header-level decision for anything the page fetches itself.
 */
/**
 * URLs taken over in the last few seconds. Not a permanent blacklist: the same
 * file downloaded again a minute later is a new download and must be taken
 * over again, but the browser sometimes reports one download twice.
 */
const recent = new Map();
const RECENT_MS = 10_000;
function recentlyHandled(url) {
  const now = Date.now();
  for (const [key, at] of recent) if (now - at > RECENT_MS) recent.delete(key);
  return recent.has(url);
}

chrome.downloads.onCreated.addListener(async (item) => {
  try {
    const settings = await getSettings();
    if (settings.mode === 'watch') return;
    if (!/^https?:/i.test(item.url || '')) return; // blob:, data:, chrome-extension:
    if (recentlyHandled(item.url)) return;

    // A link the app itself handed the browser (the bridge ticket), not a
    // download: leave it alone or the two would bounce it back and forth.
    if (isBridgeLink(item.url, settings)) return;

    // A download the browser has already started is a download by definition —
    // the user asked for it, or a page did. The classifier cannot help here: at
    // `onCreated` there are no response headers yet, and a URL like `/getfile`
    // says nothing. So everything the browser downloads is taken over, which is
    // also what IDM does; "watch only" is the setting for people who disagree.
    const verdict = classifyResponse({ url: item.url, headers: {}, method: 'GET' });
    const name = item.filename?.split(/[\\/]/).pop() || verdict.name;

    const caught = await remember({
      url: item.url,
      name,
      kind: verdict.kind,
      // A playlist is not a file with a size; the app knows what to do with it.
      stream: !!verdict.stream,
      size: item.totalBytes || item.fileSize || verdict.size,
      pageUrl: item.referrer || '',
      pageTitle: '',
    });

    if (!(await appPresent())) {
      // No app: let the browser download it, but say so once, with the link to
      // the app, instead of cancelling a download the user asked for.
      noteHandoff({ url: item.url, ok: false, reason: 'the app is not running; the browser kept the download' });
      return;
    }

    if (settings.confirm) {
      // A confirm flow would need a notification with buttons; until the user
      // has said yes, the browser keeps its download. The popup has the button.
      return;
    }

    recent.set(item.url, Date.now());
    await chrome.downloads.cancel(item.id).catch(() => {});
    await chrome.downloads.erase({ id: item.id }).catch(() => {});
    try {
      await handToApp(item.url, name);
      await markTaken(item.url);
      await noteHandoff({ url: item.url, ok: true, via: 'app', name });
    } catch (err) {
      // The app refused (or died between the ping and the hand-off): put the
      // download back through the browser so nothing is lost.
      await noteHandoff({ url: item.url, ok: false, reason: String(err) });
      try {
        const link = await bridgeLink(item.url, name);
        await chrome.downloads.download({ url: link, filename: name || undefined });
      } catch {
        await chrome.downloads.download({ url: item.url, filename: name || undefined }).catch(() => {});
      }
    }
    void caught;
  } catch (err) {
    console.warn('download manager: could not take over', err);
  }
});

/**
 * Media and attachments the page fetches itself. `onHeadersReceived` is the only
 * place `Content-Disposition` and the media type can be seen before the bytes
 * arrive, which is exactly what the classifier needs.
 *
 * `blocking` is deliberately not used: this must never make a page slower or
 * break a player. It only reads.
 */
chrome.webRequest.onHeadersReceived.addListener(
  async (details) => {
    try {
      if (details.tabId < 0) return; // not a page: the extension's own fetches
      if (details.statusCode >= 300 && details.statusCode < 400) return;
      const settings = await getSettings();
      if (!settings.media) return;

      const headers = {};
      for (const h of details.responseHeaders || []) headers[h.name.toLowerCase()] = h.value;
      if (headers['content-length'] && Number(headers['content-length']) < settings.minSize) return;

      const url = details.url;
      if (isBridgeLink(url, settings)) return;

      const type = (headers['content-type'] || '').toLowerCase();
      // Cheap rejection first: most responses are scripts and images.
      const interesting =
        /^(video|audio)\//.test(type) ||
        /mpegurl/i.test(type) ||
        /\.m3u8?(\?|$)/i.test(url) ||
        /attachment/i.test(headers['content-disposition'] || '') ||
        /\.(zip|rar|7z|iso|exe|msi|dmg|pkg|deb|rpm|apk|pdf|mkv|mp4|mp3|flac|epub|docx?|xlsx?|pptx?)(\?|$)/i.test(url);
      if (!interesting) return;

      const verdict = classifyResponse({
        url,
        headers: { ...headers, 'content-type': type },
        status: details.statusCode,
        method: details.method,
        // A media request from a player is being watched, not saved.
        fromMediaElement: /^(video|audio)\//.test(type) && details.type === 'media',
      });
      if (!verdict.download) return;

      const name = fileNameFromDisposition(headers['content-disposition']) || verdict.name;
      await remember({
        url,
        name,
        kind: verdict.kind,
        stream: !!verdict.stream,
        size: Number(headers['content-length']) || 0,
        pageUrl: details.initiator || '',
      });
    } catch {
      /* a page must never see this throw */
    }
  },
  { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame', 'media', 'object', 'xmlhttprequest', 'other'] },
  ['responseHeaders', 'extraHeaders'],
);

/**
 * The browser's own headers for a request — the one thing that makes a
 * session-protected link downloadable.
 *
 * `onSendHeaders` (not `onBeforeSendHeaders`) is the right event: it fires after
 * the browser has decided what it will send, so `Cookie` and `Referer` are
 * present, and it cannot be used to modify anything. `extraHeaders` is required
 * for `Cookie` to appear at all in MV3.
 *
 * The headers are stored per host and only kept for a while: this is a hand-off
 * mechanism, not a cookie jar. Nothing here is forwarded to the app unless the
 * user actually asks for that file.
 */
chrome.webRequest.onSendHeaders.addListener(
  (details) => {
    try {
      if (details.tabId < 0) return; // not a page: our own bridge traffic
      if (!/^https?:/i.test(details.url)) return;
      // Cheap gate first: only requests that could be a download.
      const type = details.type;
      if (!['main_frame', 'sub_frame', 'media', 'object', 'xmlhttprequest', 'other'].includes(type)) return;
      let host = '';
      try {
        host = new URL(details.url).hostname.toLowerCase();
      } catch {
        return;
      }
      const headers = identityFrom(details.requestHeaders || []);
      // A `Cookie` is what this is for; a bare `User-Agent` alone is worth
      // keeping too (some CDNs check it), but not worth a write per image.
      if (!headers.length) return;
      saveIdentity(host, headers).catch(() => {});
    } catch {
      /* a page must never see this throw */
    }
  },
  { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame', 'media', 'object', 'xmlhttprequest', 'other'] },
  ['requestHeaders', 'extraHeaders'],
);

// --------------------------------------------------------------- popup API
/**
 * The popup, the content script and the context menu all talk to the worker
 * through this one channel, so the behaviour lives here rather than in three
 * places that drift.
 */
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg?.type) {
      case 'dm:state': {
        const [settings, list, seen, stored] = await Promise.all([
          getSettings(),
          getCaught(),
          appPresent(true),
          chrome.storage.local.get(KEY.identity),
        ]);
        // Which hosts the extension has a session for. Not the headers — the
        // popup never needs a cookie value, and a value that is never passed is
        // a value that cannot be logged.
        const signedIn = Object.keys(stored[KEY.identity] || {}).sort();
        reply({
          ok: true,
          settings,
          list,
          signedIn,
          app: { up: seen, port: APP_PORT },
          tabUrl: sender?.tab?.url || '',
        });
        return;
      }
      case 'dm:settings': {
        reply({ ok: true, settings: await setSettings(msg.patch || {}) });
        return;
      }
      case 'dm:watch-page': {
        // The tab has a watch page in it. One row, named after the tab; the app
        // is what reads the qualities, so nothing here parses the page.
        const pageUrl = msg.url || sender?.tab?.url || '';
        if (!isWatchPage(pageUrl)) {
          reply({ ok: false, error: 'not a watch page' });
          return;
        }
        reply({ ok: true, list: await remember({ url: pageUrl, name: msg.name || 'YouTube video', kind: 'video', page: true, size: 0, pageUrl, pageTitle: msg.name || '' }) });
        return;
      }
      case 'dm:remember': {
        const list = await remember({ ...msg.item, pageUrl: msg.item?.pageUrl || sender?.tab?.url || '' });
        reply({ ok: true, list });
        return;
      }
      // The page catcher's links, in one go, and straight on to the app: a
      // "catch this page" that only fills a list is the busywork this replaces.
      case 'dm:catch-page': {
        const found = Array.isArray(msg.urls) ? msg.urls.filter((u) => /^https?:/i.test(String(u))) : [];
        if (!found.length) {
          reply({ ok: true, added: 0, text: 'No file links on this page' });
          return;
        }
        for (const url of found.slice(0, 200)) {
          await remember({
            url,
            name: url.split('/').pop().split('?')[0] || 'download',
            pageUrl: sender?.tab?.url || msg.pageUrl || '',
          });
        }
        if (!(await appPresent(true))) {
          reply({ ok: true, added: found.length, text: `${found.length} caught — the app is not running, so they are kept here` });
          return;
        }
        const all = await getCaught();
        const mine = all.filter((x) => found.includes(x.url));
        try {
          const result = await handManyToApp(mine);
          for (const item of mine) await markTaken(item.url);
          reply({ ok: true, added: found.length, accepted: result.accepted || 0, text: `Sent ${result.accepted || found.length} to download manager` });
        } catch (err) {
          reply({ ok: true, added: found.length, text: `${found.length} caught, but the app refused: ${err?.message || err}` });
        }
        return;
      }
      case 'dm:forget': {
        reply({ ok: true, list: await forget(msg.url) });
        return;
      }
      case 'dm:clear': {
        await chrome.storage.local.set({ [KEY.caught]: [] });
        await updateBadge();
        reply({ ok: true, list: [] });
        return;
      }
      case 'dm:download': {
        // The one action the popup's big button takes. Try the app, then the
        // browser through the bridge, then the browser directly. Every step is
        // reported so the UI can say which one happened.
        const item = msg.item || {};
        const name = item.name || '';
        if (await appPresent(true)) {
          try {
            await handToApp(item.url, name);
            await markTaken(item.url);
            await noteHandoff({ url: item.url, ok: true, via: 'app', name });
            reply({ ok: true, via: 'app', text: 'Sent to download manager' });
            return;
          } catch (err) {
            // fall through to the bridge
            void err;
          }
        }
        try {
          const link = await bridgeLink(item.url, name);
          await chrome.downloads.download({ url: link, filename: name || undefined });
          await markTaken(item.url);
          await noteHandoff({ url: item.url, ok: true, via: 'bridge', name });
          reply({ ok: true, via: 'bridge', text: 'The browser is saving it through the app' });
          return;
        } catch {
          // Last resort: the browser's own downloader.
        }
        try {
          await chrome.downloads.download({ url: item.url, filename: name || undefined });
          await noteHandoff({ url: item.url, ok: true, via: 'browser', name });
          reply({ ok: true, via: 'browser', text: 'The browser is downloading it directly' });
        } catch (err) {
          reply({ ok: false, text: `The browser refused: ${err?.message || err}` });
        }
        return;
      }
      case 'dm:download-all': {
        // Everything waiting, or the list the caller named. One request to the
        // app, and the rows are marked as taken so the badge drops.
        const all = await getCaught();
        const wanted = Array.isArray(msg.items) && msg.items.length ? msg.items : all.filter((x) => !x.taken);
        if (!wanted.length) {
          reply({ ok: false, text: 'Nothing caught to send' });
          return;
        }
        if (!(await appPresent(true))) {
          reply({ ok: false, text: 'Start download manager™ from the Start menu — the app is not answering.' });
          return;
        }
        try {
          const result = await handManyToApp(wanted);
          for (const item of wanted) await markTaken(item.url);
          await noteHandoff({ url: `${wanted.length} links`, ok: true, via: 'app', name: '' });
          // The list may include a link the app refused (a private address the
          // extension somehow kept); saying how many landed is the honest report.
          reply({
            ok: true,
            via: 'app',
            accepted: result.accepted || 0,
            refused: result.refused || [],
            text: result.accepted
              ? `Sent ${result.accepted} link${result.accepted === 1 ? '' : 's'}`
              : 'The app refused every link',
          });
        } catch (err) {
          reply({ ok: false, text: `Could not reach the app: ${err?.message || err}` });
        }
        return;
      }
      case 'dm:push': {
        reply({ ok: true, result: await pushToApp() });
        return;
      }
      case 'dm:open-app': {
        // No custom protocol handler yet; the app is a tray app, so this just
        // tells the user where it is. Kept as a message so the UI has one code
        // path for "I need the app".
        reply({ ok: false, text: 'Start download manager™ from the Start menu; the extension finds it by itself.' });
        return;
      }
      default:
        reply({ ok: false, error: `unknown message ${msg?.type}` });
    }
  })().catch((err) => reply({ ok: false, error: String(err) }));
  return true; // the reply is async
});

// ------------------------------------------------------------ context menus
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({ [KEY.settings]: { ...DEFAULT_SETTINGS, ...(await getSettings()) } });
  chrome.contextMenus.removeAll(() => {
    // A right-click on a file is the most direct way a person asks for this.
    chrome.contextMenus.create({ id: 'dm-link', title: 'Download with download manager™', contexts: ['link', 'video', 'audio', 'image'] });
    chrome.contextMenus.create({ id: 'dm-page', title: 'Catch every file on this page', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'dm-sep', type: 'separator', contexts: ['link', 'video', 'audio', 'image', 'page'] });
    chrome.contextMenus.create({ id: 'dm-open', title: 'download manager™ settings…', contexts: ['action'] });
  });
  updateBadge();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'dm-page') {
    // Scrape the page and remember what it found.
    const [hit] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const out = [];
        for (const el of document.querySelectorAll('a[href], video, audio, source, img')) {
          const url = el.href || el.currentSrc || el.src || '';
          if (/\.(zip|rar|7z|iso|exe|msi|dmg|pkg|deb|rpm|apk|pdf|mkv|mp4|mp3|flac|epub|docx?|xlsx?|pptx?)(\?|$)/i.test(url)) out.push(url);
        }
        return { urls: [...new Set(out)], title: document.title, page: location.href };
      },
    });
    const found = hit?.result?.urls || [];
    for (const url of found) {
      await remember({ url, name: url.split('/').pop().split('?')[0], pageUrl: tab?.url, pageTitle: hit?.result?.title });
    }
    // Right-click → catch the page is a request to download those files, not to
    // look at a list of them.
    if (found.length && (await appPresent(true))) {
      const list = (await getCaught()).filter((x) => found.includes(x.url));
      try {
        await handManyToApp(list);
        for (const item of list) await markTaken(item.url);
        await noteHandoff({ url: `${list.length} links from a page`, ok: true, via: 'app', name: '' });
      } catch (err) {
        await noteHandoff({ url: `${list.length} links from a page`, ok: false, reason: String(err) });
      }
    }
    chrome.action.setBadgeText({ text: found.length ? String(Math.min(found.length, 99)) : '' }).catch(() => {});
    return;
  }
  if (info.menuItemId === 'dm-open') {
    chrome.runtime.openOptionsPage?.();
    return;
  }
  const url = info.linkUrl || info.srcUrl;
  if (!url) return;
  const name = url.split('/').pop().split('?')[0] || '';
  await remember({ url, name, pageUrl: info.pageUrl });
  chrome.runtime.sendMessage({ type: 'dm:caught', url }).catch(() => {});
});

// A keyboard toggle for the on-page catcher; the content script owns the panel.
// Alt+Shift+D is 90% muscle memory for "something about downloads"; the panel
// also opens with a click, so a browser that refuses the shortcut still works.
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-overlay') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'dm:toggle-overlay' }).catch(() => {});
});

/**
 * A watch page is worth one row before any file appears.
 *
 * `chrome.tabs` is not in the permission list and does not need to be: an
 * `onUpdated` listener sees the change for its own tab and is given the URL with
 * it, which is exactly the "this tab has a video" signal. The row is the page,
 * not a file; pressing Get hands the app the page, and the app turns it into a
 * download (see `dm/src/ytdl.rs`).
 */
chrome.tabs.onUpdated.addListener((_tabId, change, tab) => {
  // Wait for the URL to stop changing: a page that redirects through three ad
  // hosts would otherwise leave three rows. `remember` also merges by URL, so a
  // reload of the same video is one row, not two.
  const url = change.url || tab?.url || '';
  if (change.status !== 'complete' && !change.url) return;
  if (!isWatchPage(url)) return;
  remember({
    url,
    name: tab?.title ? tab.title.replace(/\s*-\s*YouTube\s*$/i, '') : 'YouTube video',
    kind: 'video',
    page: true,
    size: 0,
    pageUrl: url,
    pageTitle: tab?.title || '',
  }).catch(() => {});
});

chrome.runtime.onStartup?.addListener(() => {
  updateBadge();
  appPresent(true).then((up) => up && pushToApp()).catch(() => {});
});

// Keep the icon honest from the first moment, including after an update.
updateBadge();

export { getSettings, setSettings, getCaught, remember, forget, classifyResponse, humanSize };
