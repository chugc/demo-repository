/**
 * CGC Download Manager — on-page media catcher.
 *
 * Shows a floating badge with how many videos / audio / images the page exposes.
 * Clicking it (or Alt+Shift+M, or the toolbar button) opens the picker: one card
 * per asset, every quality as a button, and a "Download" that hands the chosen
 * URL + part count to the extension background, which forwards it to the app.
 *
 * The scraping itself lives in media.js so the popup and the content script
 * share one implementation.
 */
(() => {
  if (window.__cgcMediaCatcher) return; // content scripts can be injected twice
  window.__cgcMediaCatcher = true;

  // media.js is loaded before this file (manifest order) and exposes window.CGCMedia.
  const M = window.CGCMedia || {};
  const MAX_PARTS = 100;
  const EXT_MARK = 'cgc-dm';

  let panel = null;
  let state = { hits: [], assets: [], pageUrl: location.href, frames: [] };

  // ---------------------------------------------------------------- styling
  const style = document.createElement('style');
  style.textContent = `
    #cgc-catcher { position: fixed; right: 18px; bottom: 18px; z-index: 2147483600;
      font: 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
      color: #e7eaf3; }
    #cgc-catcher * { box-sizing: border-box; }
    .cgc-badge { display: flex; align-items: center; gap: 8px; padding: 9px 13px 9px 11px;
      border-radius: 999px; background: #111827; border: 1px solid #2c3444; cursor: pointer;
      box-shadow: 0 10px 30px rgba(0,0,0,.45); transition: transform .12s ease, border-color .12s; }
    .cgc-badge:hover { transform: translateY(-1px); border-color: #4facfe; }
    .cgc-badge .dot { width: 9px; height: 9px; border-radius: 50%; background: #34d399; box-shadow: 0 0 8px #34d399; }
    .cgc-badge b { font-weight: 650; letter-spacing: .01em; }
    .cgc-badge span { color: #9aa4b8; font-size: 11.5px; }
    .cgc-panel { position: absolute; right: 0; bottom: 56px; width: 372px; max-height: 74vh;
      display: flex; flex-direction: column; background: #0e1420; border: 1px solid #2c3444;
      border-radius: 14px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,.55); }
    .cgc-head { display: flex; align-items: center; gap: 8px; padding: 11px 12px;
      border-bottom: 1px solid #222a38; background: #131a28; }
    .cgc-head b { font-size: 12.5px; }
    .cgc-head .x { margin-left: auto; background: none; border: 0; color: #9aa4b8; font-size: 17px;
      cursor: pointer; padding: 0 4px; }
    .cgc-tabs { display: flex; gap: 4px; padding: 8px 10px; border-bottom: 1px solid #222a38; }
    .cgc-tabs button { flex: 1; padding: 5px 6px; font-size: 11.5px; border-radius: 7px; cursor: pointer;
      background: #18202e; color: #b9c2d4; border: 1px solid #263041; }
    .cgc-tabs button[aria-selected="true"] { background: #1d3a5c; color: #dbe9ff; border-color: #3b6fa8; }
    .cgc-list { overflow: auto; padding: 8px; display: flex; flex-direction: column; gap: 7px; }
    .cgc-card { display: flex; gap: 9px; padding: 8px; border: 1px solid #222a38; border-radius: 10px;
      background: #121a27; }
    .cgc-thumb { width: 54px; height: 40px; border-radius: 6px; background: #1b2433 center/cover no-repeat;
      flex: 0 0 auto; display: grid; place-items: center; font-size: 16px; color: #7d8aa3; }
    .cgc-meta { min-width: 0; flex: 1; }
    .cgc-name { font-size: 12px; font-weight: 600; color: #e7eaf3; overflow: hidden;
      text-overflow: ellipsis; white-space: nowrap; }
    .cgc-sub { font-size: 10.5px; color: #8b95a9; margin-bottom: 5px; }
    .cgc-q { display: flex; flex-wrap: wrap; gap: 4px; }
    .cgc-q button { font-size: 10.5px; padding: 2px 7px; border-radius: 6px; cursor: pointer;
      background: #1a2231; border: 1px solid #2b3547; color: #c7d1e3; }
    .cgc-q button[aria-pressed="true"] { background: #1f7a5c; border-color: #34d399; color: #eafff6; }
    .cgc-foot { padding: 9px 10px; border-top: 1px solid #222a38; display: flex; gap: 8px;
      align-items: center; background: #131a28; }
    .cgc-foot label { font-size: 11px; color: #9aa4b8; }
    .cgc-foot input[type=number] { width: 54px; background: #0e1420; border: 1px solid #2c3444;
      color: #e7eaf3; border-radius: 6px; padding: 3px 5px; font: inherit; font-size: 11.5px; }
    .cgc-go { margin-left: auto; padding: 6px 12px; border-radius: 8px; border: 0; cursor: pointer;
      background: linear-gradient(180deg,#4facfe,#2b7fd4); color: #fff; font-weight: 650; font-size: 12px; }
    .cgc-go:disabled { opacity: .5; cursor: not-allowed; }
    .cgc-empty { padding: 18px 12px; text-align: center; color: #8b95a9; font-size: 11.5px; }
    .cgc-toast { position: absolute; right: 0; bottom: 56px; background: #10301f; border: 1px solid #34d399;
      color: #d8ffec; padding: 8px 12px; border-radius: 9px; font-size: 11.5px; }
  `;
  document.documentElement.appendChild(style);

  // ---------------------------------------------------------------- scraping
  const scrape = () => {
    const fn = M.scrapePage || window.__cgcScrapePage;
    if (typeof fn !== 'function') return { hits: [], frames: [] };
    try {
      return fn();
    } catch {
      return { hits: [], frames: [] };
    }
  };

  const refresh = () => {
    const raw = scrape();
    state.hits = raw.hits || [];
    state.frames = raw.frames || [];
    state.pageUrl = raw.pageUrl || location.href;
    const group = M.groupAssets || ((hits) => hits);
    state.assets = group(
      state.hits.map((h) => ({ ...h, pageUrl: state.pageUrl, quality: h.quality || (M.qualityOf ? M.qualityOf(h.url, h) : '') })),
    );
    // keep the user's choice: default to the best quality of each asset
    for (const asset of state.assets) {
      if (!asset.selected) asset.selected = asset.best.url;
    }
    render();
  };

  // ---------------------------------------------------------------- ui
  const counts = () => ({
    video: state.assets.filter((a) => a.kind === 'video').length,
    audio: state.assets.filter((a) => a.kind === 'audio').length,
    image: state.assets.filter((a) => a.kind === 'image').length,
  });

  let tab = 'video';

  const el = (tag, props = {}, kids = []) => {
    const node = document.createElement(tag);
    Object.assign(node, props);
    for (const kid of [].concat(kids)) if (kid) node.append(kid);
    return node;
  };

  function renderList() {
    const list = el('div', { className: 'cgc-list' });
    const items = state.assets.filter((a) => a.kind === tab);
    if (!items.length) {
      const platform = /(^|\.)(youtube\.com|youtu\.be|facebook\.com|fb\.watch|instagram\.com|tiktok\.com)$/i.test(location.hostname);
      const empty = el('div', { className: 'cgc-empty' });
      empty.append(
        document.createTextNode(
          platform
            ? 'This site hides its files behind signed URLs — a page script cannot read them. '
            : `No ${tab} found on this page yet. Play the video for a second, then reopen. `,
        ),
      );
      if (platform) {
        const b = el('button', { className: 'cgc-go', textContent: 'Download this video', style: 'margin-top:8px' });
        b.addEventListener('click', () => {
          // A real download: the agent resolves the page and yt-dlp fetches and
          // muxes it. Progress comes back as cgc:progress, so the badge reports
          // the percentage instead of the button opening a web page.
          b.disabled = true;
          b.textContent = 'Starting…';
          chrome.runtime.sendMessage({ type: 'cgc:download-page', url: location.href }, (reply) => {
            b.disabled = false;
            if (reply?.ok) {
              b.textContent = 'Downloading…';
              toast('The app is downloading this video — check its Downloads list.');
            } else {
              b.textContent = 'Download this video';
              toast(reply?.error ? `Could not download: ${reply.error}` : 'The desktop app is not running.');
            }
          });
        });
        empty.append(b);
      }
      list.append(empty);
      return list;
    }
    for (const asset of items) {
      const card = el('div', { className: 'cgc-card' });
      const thumb = el('div', { className: 'cgc-thumb' });
      if (asset.poster) thumb.style.backgroundImage = `url("${asset.poster}")`;
      else thumb.textContent = asset.kind === 'video' ? '🎬' : asset.kind === 'audio' ? '🎵' : '🖼️';
      const meta = el('div', { className: 'cgc-meta' });
      meta.append(el('div', { className: 'cgc-name', textContent: asset.name, title: asset.name }));
      meta.append(
        el('div', {
          className: 'cgc-sub',
          textContent: `${asset.variants.length} quality option${asset.variants.length === 1 ? '' : 's'} · ${asset.kind}`,
        }),
      );
      const qs = el('div', { className: 'cgc-q' });
      for (const v of asset.variants) {
        const b = el('button', { textContent: v.quality, title: v.url });
        b.setAttribute('aria-pressed', String(asset.selected === v.url));
        b.addEventListener('click', () => {
          asset.selected = v.url;
          for (const other of qs.querySelectorAll('button')) other.setAttribute('aria-pressed', 'false');
          b.setAttribute('aria-pressed', 'true');
        });
        qs.append(b);
      }
      meta.append(qs);
      card.append(thumb, meta);
      list.append(card);
    }
    return list;
  }

  function render() {
    const existing = document.getElementById('cgc-catcher');
    const wasOpen = panel && panel.dataset.open === '1';
    if (existing) existing.remove();

    const root = el('div', { id: 'cgc-catcher' });
    const c = counts();
    const badge = el('div', { className: 'cgc-badge', title: 'CGC Download Manager — click to pick a quality' });
    badge.append(el('span', { className: 'dot' }), el('b', { textContent: 'CGC Downloader' }));
    badge.append(el('span', { textContent: `${c.video} video · ${c.audio} audio · ${c.image} image` }));
    badge.addEventListener('click', () => {
      const current = root.querySelector('.cgc-panel');
      const open = current?.style.display === 'flex';
      current?.remove();
      const next = buildPanel(!open);
      next.style.display = !open ? 'flex' : 'none';
      root.append(next);
    });

    root.append(badge);
    root.append(buildPanel(wasOpen));
    document.documentElement.appendChild(root);
  }

  function buildPanel(openFirst = false) {
    const wrap = el('div', { className: 'cgc-panel' });
    wrap.dataset.open = openFirst ? '1' : '0';
    wrap.style.display = openFirst ? 'flex' : 'none';
    panel = wrap;

    const c = counts();
    const head = el('div', { className: 'cgc-head' });
    head.append(el('b', { textContent: 'Media on this page' }));
    head.append(el('span', { className: 'cgc-sub', textContent: `· ${state.assets.length} found` }));
    const x = el('button', { className: 'x', textContent: '×' });
    x.addEventListener('click', () => {
      wrap.style.display = 'none';
      wrap.dataset.open = '0';
    });
    head.append(x);

    const tabs = el('div', { className: 'cgc-tabs' });
    for (const [kind, label, n] of [
      ['video', 'Video', c.video],
      ['audio', 'Audio', c.audio],
      ['image', 'Images', c.image],
    ]) {
      const b = el('button', { textContent: `${label} (${n})` });
      b.setAttribute('aria-selected', String(tab === kind));
      b.addEventListener('click', () => {
        tab = kind;
        const fresh = buildPanel(true);
        wrap.replaceWith(fresh);
      });
      tabs.append(b);
    }

    const foot = el('div', { className: 'cgc-foot' });
    const partsLabel = el('label', { textContent: 'Parts' });
    const parts = el('input', { type: 'number', min: '1', max: String(MAX_PARTS), value: String(loadParts()) });
    parts.addEventListener('change', () => {
      const n = Math.max(1, Math.min(MAX_PARTS, Number(parts.value) || MAX_PARTS));
      parts.value = String(n);
      chrome.storage?.local?.set({ cgcParts: n });
    });
    foot.append(partsLabel, parts);
    const go = el('button', { className: 'cgc-go', textContent: 'Download' });
    go.addEventListener('click', () => sendSelected());
    foot.append(go);

    wrap.append(head, tabs, renderList(), foot);
    if (openFirst) setTimeout(() => (wrap.style.display = 'flex'), 0);
    return wrap;
  }

  function loadParts() {
    // Default to the ceiling (100) for the same reason as background.js: a
    // smaller default silently downgrades what the user picked in the popup.
    try {
      return Number(localStorage.getItem('cgc.parts')) || MAX_PARTS;
    } catch {
      return MAX_PARTS;
    }
  }

  function sendSelected() {
    const picks = state.assets
      .filter((a) => a.kind === tab && a.selected)
      .map((a) => ({
        url: a.selected,
        name: a.name,
        kind: a.kind,
        quality: (a.variants.find((v) => v.url === a.selected) || {}).quality || '',
        pageUrl: state.pageUrl,
      }));
    if (!picks.length) return;
    const parts = Math.max(1, Math.min(MAX_PARTS, Number(document.querySelector('#cgc-catcher input[type=number]')?.value) || MAX_PARTS));
    try {
      localStorage.setItem('cgc.parts', String(parts));
    } catch {
      /* private mode */
    }
    chrome.runtime.sendMessage({ type: 'cgc:send-to-app', items: picks, parts, pageUrl: state.pageUrl });
    toast(`Sent ${picks.length} item${picks.length === 1 ? '' : 's'} to CGC Download Manager`);
  }

  function toast(text) {
    const t = el('div', { className: 'cgc-toast', textContent: text });
    document.getElementById('cgc-catcher')?.append(t);
    setTimeout(() => t.remove(), 2600);
  }

  // ---------------------------------------------------------------- wiring
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'cgc:toggle-overlay') {
      const p = document.querySelector('#cgc-catcher .cgc-panel');
      if (p) {
        p.style.display = p.style.display === 'flex' ? 'none' : 'flex';
        p.dataset.open = p.style.display === 'flex' ? '1' : '0';
        refresh();
      }
      reply?.({ ok: true, assets: state.assets.length });
      return true;
    }
    if (msg?.type === 'cgc:scrape') {
      refresh();
      reply?.({
        ok: true,
        pageUrl: state.pageUrl,
        assets: state.assets.map((a) => ({
          key: a.key,
          kind: a.kind,
          name: a.name,
          poster: a.poster,
          variants: a.variants,
        })),
      });
      return true;
    }
    return false;
  });

  // Re-scan when the page swaps media (SPA route change, lazy video, etc.).
  let timer = null;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 1200);
  };
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('load', schedule, { once: true });

  refresh();
  // Mark the tab so the popup knows there is a catcher here.
  try {
    document.documentElement.dataset[EXT_MARK] = '1';
  } catch {
    /* ignore */
  }
})();
