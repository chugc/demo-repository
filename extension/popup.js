/**
 * CGC Download Manager — toolbar popup.
 *
 * Asks the active tab's content script for its scraped media, shows one card per
 * asset with every quality, and sends the chosen URLs to the background worker.
 * If the page has no content script (chrome:// pages, the web store, a PDF), it
 * injects media.js + content.js on demand through chrome.scripting.
 */
/* global CGCMedia, CGCScrape */
const MAX_PARTS = 100;
let state = { assets: [], pageUrl: '', host: '' };
let tab = 'video';
const selected = new Map(); // asset key -> chosen url

const $ = (id) => document.getElementById(id);

document.getElementById('logo').src = chrome.runtime.getURL('icons/icon-48.png');

function setStatus(text, isError = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('err', !!isError);
}

function counts() {
  return {
    video: state.assets.filter((a) => a.kind === 'video').length,
    audio: state.assets.filter((a) => a.kind === 'audio').length,
    image: state.assets.filter((a) => a.kind === 'image').length,
  };
}

function renderTabs() {
  const c = counts();
  const tabs = $('tabs');
  tabs.textContent = '';
  for (const [kind, label, n] of [
    ['video', 'Video', c.video],
    ['audio', 'Audio', c.audio],
    ['image', 'Images', c.image],
  ]) {
    const b = document.createElement('button');
    b.textContent = `${label} (${n})`;
    b.setAttribute('aria-selected', String(tab === kind));
    b.addEventListener('click', () => {
      tab = kind;
      renderTabs();
      renderList();
    });
    tabs.append(b);
  }
}

function renderList() {
  const list = $('list');
  list.textContent = '';
  const items = state.assets.filter((a) => a.kind === tab);
  if (!items.length) {
    list.append(
      Object.assign(document.createElement('div'), {
        className: 'empty',
        textContent: `No ${tab} found. Play the video for a second and reopen, or try another tab.`,
      }),
    );
    updateGo();
    return;
  }
  for (const asset of items) {
    const card = document.createElement('div');
    card.className = 'card';

    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    if (asset.poster) thumb.style.backgroundImage = `url("${asset.poster}")`;
    else thumb.textContent = asset.kind === 'video' ? '🎬' : asset.kind === 'audio' ? '🎵' : '🖼️';

    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = asset.name;
    name.title = asset.name;
    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = `${asset.variants.length} quality option${asset.variants.length === 1 ? '' : 's'}`;
    const q = document.createElement('div');
    q.className = 'q';
    for (const v of asset.variants) {
      const b = document.createElement('button');
      b.textContent = v.quality;
      b.title = v.url;
      b.setAttribute('aria-pressed', String((selected.get(asset.key) || asset.best.url) === v.url));
      b.addEventListener('click', () => {
        selected.set(asset.key, v.url);
        for (const other of q.querySelectorAll('button')) other.setAttribute('aria-pressed', 'false');
        b.setAttribute('aria-pressed', 'true');
        updateGo();
      });
      q.append(b);
    }
    meta.append(name, sub, q);
    card.append(thumb, meta);
    list.append(card);
  }
  updateGo();
}

function picks() {
  return state.assets
    .filter((a) => a.kind === tab)
    .map((a) => {
      const url = selected.get(a.key) || a.best.url;
      const v = a.variants.find((x) => x.url === url) || {};
      return { url, name: a.name, kind: a.kind, quality: v.quality || '', pageUrl: state.pageUrl };
    });
}

function updateGo() {
  const n = picks().length;
  const go = $('go');
  go.disabled = n === 0;
  go.textContent = n ? `Download ${n}` : 'Download';
}

async function askTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!active?.id) return { assets: [], pageUrl: '', host: '—' };
  const host = (() => {
    try {
      return new URL(active.url).hostname;
    } catch {
      return '—';
    }
  })();
  try {
    const res = await chrome.tabs.sendMessage(active.id, { type: 'cgc:scrape' });
    return { assets: res?.assets || [], pageUrl: res?.pageUrl || active.url || '', host };
  } catch {
    // No content script yet: inject it, then ask again.
    try {
      await chrome.scripting.executeScript({ target: { tabId: active.id }, files: ['media.js', 'content.js'] });
      const res = await chrome.tabs.sendMessage(active.id, { type: 'cgc:scrape' });
      return { assets: res?.assets || [], pageUrl: res?.pageUrl || active.url || '', host };
    } catch {
      return { assets: [], pageUrl: active.url || '', host };
    }
  }
}

$('open').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.sendMessage({ type: 'cgc:open-app' });
});

$('go').addEventListener('click', async () => {
  const parts = Math.max(1, Math.min(MAX_PARTS, Number($('parts').value) || MAX_PARTS));
  $('parts').value = String(parts);
  chrome.storage?.local?.set({ cgcParts: parts });
  setStatus('Sending…');
  chrome.runtime.sendMessage({ type: 'cgc:send-to-app', items: picks(), parts }, (res) => {
    if (!res?.ok) {
      setStatus(res?.error || 'Could not send the download', true);
      return;
    }
    if (res.via === 'desktop') {
      setStatus(`Queued in the desktop app — ${res.count} item(s), ${parts} parts`);
    } else {
      setStatus('Desktop app not running — opening the web download manager with your picks');
      if (res.url) window.open(res.url, '_blank');
    }
  });
});

/**
 * YouTube, Facebook and friends do not expose a plain media URL to a content
 * script (signed URLs, CORS). Instead of showing an empty list, offer the one
 * thing that works: open the app's link detector on this page, where a resolver
 * you control (local yt-dlp bridge or your own cobalt) takes over.
 */
const PLATFORM = /(^|\.)(youtube\.com|youtu\.be|facebook\.com|fb\.watch|instagram\.com|tiktok\.com)$/i;
function maybeOfferResolve() {
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    let host = '';
    try {
      host = new URL(tab?.url || '').hostname;
    } catch {
      host = '';
    }
    if (!PLATFORM.test(host)) return;
    const hint = $('platform-hint');
    hint.style.display = 'block';
    $('resolve').addEventListener('click', () => {
      // Download, not "go and look at a web page": the agent's yt-dlp does the
      // transfer and the popup closes, with the badge showing progress.
      chrome.runtime.sendMessage({ type: 'cgc:download-page', url: tab.url });
      window.close();
    });
  });
}

(async function init() {
  maybeOfferResolve();
  chrome.storage?.local?.get(['cgcParts'], (v) => {
    if (v?.cgcParts) $('parts').value = String(v.cgcParts);
  });
  state = await askTab();
  $('host').textContent = state.host;
  for (const asset of state.assets) selected.set(asset.key, asset.best.url);
  const c = counts();
  const total = c.video + c.audio + c.image;
  setStatus(total ? `${total} downloadable item(s) found on this page` : 'Nothing found yet — press play, then reopen', !total);
  renderTabs();
  renderList();
})();
