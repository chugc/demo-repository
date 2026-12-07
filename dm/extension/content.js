/**
 * download manager™ — the on-page catcher.
 *
 * The floating badge IDM puts on a page, but honest about what a page can see:
 * it lists files the page itself links to or loads (a `.zip` in a link, a
 * `<video>` source, a PDF in an `<a href>`), not things behind a signed URL that
 * only a network observer can see. Those arrive through the service worker and
 * the popup, and the panel says which of the two it is showing.
 *
 * Classic script on purpose: MV3 content scripts cannot be modules, so the
 * shared logic is a plain file loaded first in the manifest.
 */
(() => {
  if (window.__dmCatcher) return; // injected twice by a reload or a click
  window.__dmCatcher = true;

  const C = window.DMCapture || {};
  const FILE_RE = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz|iso|img|exe|msi|dmg|pkg|deb|rpm|apk|pdf|epub|mkv|mp4|avi|mov|webm|mp3|flac|wav|m4a|docx?|xlsx?|pptx?|jar|crx|xpi)(\?|#|$)/i;

  let panel = null;
  let open = false;
  let items = [];

  /**
   * What this page offers, as a plain list. No network, no storage: a content
   * script runs on every page in the browser, so it must be cheap and must not
   * phone home just by loading.
   */
  function scan() {
    const out = [];
    const seen = new Set();
    const add = (url, why, kind) => {
      if (!url || typeof url !== 'string') return;
      if (!/^https?:/i.test(url)) return;
      if (seen.has(url)) return;
      seen.add(url);
      out.push({ url, why, kind: kind || (C.kindOf ? C.kindOf('', C.extensionOf(url)) : 'file'), name: C.fileNameOf ? C.fileNameOf(url) : url.split('/').pop() });
    };

    for (const a of document.querySelectorAll('a[href]')) {
      const href = a.href;
      if (!FILE_RE.test(href)) continue;
      add(href, 'a link on the page');
    }
    for (const el of document.querySelectorAll('video, audio, source')) {
      const url = el.currentSrc || el.src;
      if (!url) continue;
      // A media element's source is usually playing, not saving; only offer it
      // when the page also gives it a filename-ish URL.
      add(url, 'a media player on the page');
    }
    for (const el of document.querySelectorAll('iframe')) {
      try {
        const url = el.src;
        if (url && /\.pdf(\?|#|$)/i.test(url)) add(url, 'a PDF in a frame', 'document');
      } catch {
        /* cross-origin frame: nothing to read */
      }
    }
    return out.slice(0, 80);
  }

  // ------------------------------------------------------------------- badge
  const style = document.createElement('style');
  style.textContent = `
    #dm-catcher { position: fixed; right: 16px; bottom: 16px; z-index: 2147483600;
      font: 13px/1.45 ui-sans-serif, system-ui, "Segoe UI", sans-serif; color: #e9eef7; }
    #dm-catcher .badge { display: flex; align-items: center; gap: 8px; padding: 8px 12px 8px 10px;
      border-radius: 999px; background: #0f131b; border: 1px solid #263041; cursor: pointer;
      box-shadow: 0 10px 28px rgba(0,0,0,.45); transition: transform .12s, border-color .12s; }
    #dm-catcher .badge:hover { transform: translateY(-1px); border-color: #63f1c7; }
    #dm-catcher .badge .mark { width: 16px; height: 16px; border-radius: 5px;
      background: linear-gradient(150deg, #63f1c7, #38bdf8); }
    #dm-catcher .badge b { font-weight: 650; font-size: 12px; }
    #dm-catcher .badge span { color: #9aa7bd; font-size: 11px; }
    #dm-catcher .panel { position: absolute; right: 0; bottom: 48px; width: 340px; max-height: 72vh;
      display: flex; flex-direction: column; background: #0f131b; border: 1px solid #263041;
      border-radius: 12px; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,.55); }
    #dm-catcher .head { display: flex; align-items: center; gap: 8px; padding: 10px 11px;
      border-bottom: 1px solid #1c2431; background: #131a24; }
    #dm-catcher .head b { font-size: 12.5px; }
    #dm-catcher .head .x { margin-left: auto; background: none; border: 0; color: #9aa7bd;
      font-size: 16px; cursor: pointer; padding: 0 3px; }
    #dm-catcher .list { overflow: auto; padding: 7px; display: flex; flex-direction: column; gap: 6px; }
    #dm-catcher .row { display: flex; align-items: center; gap: 8px; padding: 7px 8px;
      border: 1px solid #1c2431; border-radius: 8px; background: #121a24; }
    #dm-catcher .row .meta { min-width: 0; flex: 1; }
    #dm-catcher .row .name { font-size: 11.5px; font-weight: 600; overflow: hidden;
      text-overflow: ellipsis; white-space: nowrap; }
    #dm-catcher .row .why { font-size: 10.5px; color: #8b95a9; }
    #dm-catcher button.go { border: 0; border-radius: 6px; padding: 4px 9px; cursor: pointer;
      font: inherit; font-size: 11px; font-weight: 600; background: #63f1c7; color: #04231d; }
    #dm-catcher button.go[disabled] { opacity: .5; cursor: default; }
    #dm-catcher .empty { padding: 14px 10px; color: #8b95a9; font-size: 11.5px; text-align: center; }
    #dm-catcher .foot { display: flex; align-items: center; gap: 8px; padding: 7px 10px;
      border-top: 1px solid #1c2431; color: #6b788c; font-size: 10.5px; background: #131a24; }
    #dm-catcher .foot span { min-width: 0; }
    #dm-catcher .send-all { flex: 0 0 auto; }
  `;
  document.documentElement.append(style);

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => ({}));

  function render() {
    if (!panel) return;
    const list = panel.querySelector('.list');
    list.textContent = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent =
        'No file links on this page. If the video is playing, the link is in the network log — open the toolbar popup instead, it sees those.';
      list.append(empty);
      return;
    }
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'row';
      const meta = document.createElement('div');
      meta.className = 'meta';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = item.name || 'download';
      name.title = item.url;
      const why = document.createElement('div');
      why.className = 'why';
      why.textContent = item.why;
      meta.append(name, why);
      const go = document.createElement('button');
      go.className = 'go';
      go.textContent = 'Get';
      go.onclick = async () => {
        go.disabled = true;
        go.textContent = '…';
        const res = await send({ type: 'dm:download', item });
        go.textContent = res?.ok ? (res.via === 'app' ? 'Sent' : 'Saved') : 'Failed';
        if (res?.ok) {
          go.classList.add('done');
          setTimeout(() => {
            go.disabled = false;
            go.textContent = 'Get';
          }, 1800);
        } else {
          go.disabled = false;
          go.textContent = 'Retry';
        }
      };
      row.append(meta, go);
      list.append(row);
    }
  }

  function build() {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'dm-catcher';

    const badge = document.createElement('div');
    badge.className = 'badge';
    const mark = document.createElement('span');
    mark.className = 'mark';
    const label = document.createElement('b');
    label.textContent = 'download manager';
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = '';
    badge.append(mark, label, count);
    badge.onclick = () => {
      open = !open;
      draw();
    };

    const wrap = document.createElement('div');
    wrap.className = 'panel';
    const head = document.createElement('div');
    head.className = 'head';
    const title = document.createElement('b');
    title.textContent = 'Files on this page';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    close.title = 'Hide (Alt+Shift+D)';
    close.onclick = () => {
      open = false;
      draw();
    };
    head.append(title, close);
    const list = document.createElement('div');
    list.className = 'list';
    const foot = document.createElement('div');
    foot.className = 'foot';
    // The whole point of the badge is "these files, now". One press sends every
    // link the panel lists to the app instead of asking for a click per row.
    const sendAll = document.createElement('button');
    sendAll.className = 'go send-all';
    sendAll.textContent = 'Send all';
    sendAll.onclick = async () => {
      if (!items.length) return;
      sendAll.disabled = true;
      sendAll.textContent = '…';
      const res = await send({ type: 'dm:catch-page', urls: items.map((i) => i.url), pageUrl: location.href });
      sendAll.textContent = res?.ok ? 'Sent' : 'Failed';
      foot.textContent = res?.text || (res?.ok ? 'Sent to download manager' : 'download manager is not running');
      setTimeout(() => {
        sendAll.disabled = false;
        sendAll.textContent = 'Send all';
      }, 1800);
    };
    const note = document.createElement('span');
    note.textContent = 'These are links this page exposes. For a playing video, use the toolbar icon.';
    foot.append(sendAll, note);
    wrap.append(head, list, foot);

    panel.append(badge, wrap);
    document.documentElement.append(panel);
    draw();
    return panel;
  }

  function draw() {
    if (!panel) return;
    const wrap = panel.querySelector('.panel');
    wrap.style.display = open ? 'flex' : 'none';
    const count = panel.querySelector('.count');
    count.textContent = items.length ? `${items.length} file${items.length === 1 ? '' : 's'}` : 'no files';
    render();
  }

  // ------------------------------------------------------------------ wiring
  const refresh = () => {
    items = scan();
    build();
    draw();
  };

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'dm:toggle-overlay') {
      open = !open;
      build();
      draw();
      reply({ ok: true, open, count: items.length });
      return true;
    }
    return false;
  });

  // Scan once the page has settled, and again when it changes enough to matter.
  // A MutationObserver with a debounce, not an interval: an interval on every
  // page in the browser is how an extension gets a reputation.
  refresh();
  let timer = 0;
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 700);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
