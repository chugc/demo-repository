/* download manager™ — UI
   ---------------------------------------------------------------------------
   Plain JS, no framework, no bundler: the whole window is a few hundred lines
   that talk to the Rust side over Tauri's `invoke` and listen for `dm://event`.
   That keeps the shipped binary tiny and the start-up instant.

   If `window.__TAURI__` is missing (opening ui/index.html in a browser while
   working on the design), a small demo backend takes over so the UI can be
   inspected and screenshotted without building Rust.
   ------------------------------------------------------------------------- */
(() => {
  'use strict';

  const TAURI = globalThis.__TAURI__;
  const ipc = TAURI?.core;
  const listen = TAURI?.event?.listen;

  // ------------------------------------------------------------- tiny helpers
  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (tag, props = {}, kids = []) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style') node.setAttribute('style', v);
      else if (v !== false && v != null) node.setAttribute(k, v);
    }
    for (const kid of [].concat(kids)) if (kid) node.append(kid);
    return node;
  };
  const esc = (s) => String(s ?? '');
  /** Inline SVG so the UI needs no icon font (and no tofu on a fresh Windows). */
  const icons = {
    search: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    info: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.6v.2"/></svg>',
    down: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 21h16"/></svg>',
    pause: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
    play: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M8 4.5v15l12-7.5z"/></svg>',
    folder: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    link: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/></svg>',
    trash: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>',
  };
  const icon = (name) => icons[name] || '';
  const fmtBytes = (n) => {
    n = Number(n) || 0;
    if (n <= 0) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) {
      n /= 1024;
      i += 1;
    }
    return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
  };
  const fmtSpeed = (n) => (Number(n) > 0 ? `${fmtBytes(n)}/s` : '—');
  const fmtAgo = (t) => {
    if (!t) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(t).toLocaleDateString();
  };

  // ------------------------------------------------------------------- state
  const STORE = 'dm.tasks.v1';
  const SETTINGS = 'dm.settings.v1';

  const state = {
    tasks: load(STORAGE_TASKS(), []),
    settings: load(STORAGE_SETTINGS(), null),
    filter: 'all',
    query: '',
    selected: null,
    detail: false,
    caught: [],
    caughtWaiting: 0,
    toastSeq: 0,
  };

  function STORAGE_TASKS() {
    return STORE;
  }
  function STORAGE_SETTINGS() {
    return SETTINGS;
  }
  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }
  function persist() {
    try {
      localStorage.setItem(STORE, JSON.stringify(state.tasks.slice(0, 300)));
      localStorage.setItem(SETTINGS, JSON.stringify(state.settings));
    } catch {
      /* private mode / quota — the app still works this session */
    }
    // The durable copy. Debounced: a progress event arrives every 350 ms and
    // rewriting the whole list on each one would be pointless disk traffic.
    clearTimeout(persist.timer);
    persist.timer = setTimeout(() => {
      backend.saveTasks(state.tasks.slice(0, 300)).catch(() => {});
    }, 1200);
  }

  // ------------------------------------------------------------- backend shim
  /** The real app when Tauri is there; a demo backend when the UI is opened
   *  directly in a browser. Same method names, so no code below branches. */
  const backend = ipc
    ? {
        info: () => ipc.invoke('app_info'),
        settings: () => ipc.invoke('get_settings'),
        saveSettings: (s) => ipc.invoke('set_settings', { settings: s }),
        probe: (url) => ipc.invoke('probe', { url }),
        videoOptions: (url) => ipc.invoke('video_options', { url }),
        // Whether ffmpeg is here decides what a 1080p row promises: one file, or
        // two and a command. The row must not promise what the machine cannot do.
        canJoin: () => ipc.invoke('can_join').catch(() => false),
        start: (task, folder) => ipc.invoke('start', { task, folder: folder || null }),
        pause: (id) => ipc.invoke('pause', { id }),
        cancel: (id) => ipc.invoke('cancel', { id }),
        openPath: (path) => ipc.invoke('open_path', { path }),
        loadTasks: () => ipc.invoke('load_tasks'),
        saveTasks: (tasks) => ipc.invoke('save_tasks', { tasks }),
        bridgeStart: (port) => ipc.invoke('bridge_start', { port: port || null }),
        bridgeTicket: (url, name) => ipc.invoke('bridge_ticket', { url, name }),
        caughtLinks: (limit) => ipc.invoke('caught_links', { limit: limit || 60 }),
        forgetCaught: (url) => ipc.invoke('forget_caught', { url: url || null }),
        takeCaught: () => ipc.invoke('take_caught'),
        onEvent: (cb) => listen?.('dm://event', (e) => cb(e.payload)),
        onError: (cb) => listen?.('dm://error', (e) => cb(e.payload)),
      }
    : demoBackend();

  // ------------------------------------------------------------------- toasts
  function toast(message, kind = 'ok') {
    const host = $('.toasts') || el('div', { class: 'toasts' });
    if (!host.isConnected) document.body.append(host);
    const id = ++state.toastSeq;
    const node = el('div', { class: `toast ${kind === 'error' ? 'error' : ''}`, text: message, 'data-toast': id });
    host.append(node);
    setTimeout(() => node.remove(), kind === 'error' ? 7000 : 4000);
  }

  // ------------------------------------------------------------------ render
  const SECTIONS = [
    { id: 'all', label: 'All downloads', match: () => true },
    { id: 'active', label: 'Active', match: (t) => t.status === 'running' || t.status === 'connecting' || t.status === 'verifying' },
    { id: 'queued', label: 'Queued', match: (t) => t.status === 'queued' || t.status === 'paused' },
    { id: 'done', label: 'Completed', match: (t) => t.status === 'complete' },
    { id: 'error', label: 'Failed', match: (t) => t.status === 'error' },
  ];

  function visible() {
    const sec = SECTIONS.find((s) => s.id === state.filter) || SECTIONS[0];
    const q = state.query.trim().toLowerCase();
    return state.tasks.filter((t) => sec.match(t) && (!q || t.name.toLowerCase().includes(q) || t.url.toLowerCase().includes(q)));
  }

  function statusBadge(t) {
    const map = {
      running: ['live', 'Downloading'],
      connecting: ['live', 'Connecting'],
      verifying: ['live', 'Verifying'],
      queued: ['', 'Queued'],
      paused: ['', 'Paused'],
      complete: ['done', 'Complete'],
      error: ['err', 'Failed'],
    };
    const [cls, label] = map[t.status] || ['', t.status];
    return el('span', { class: `badge ${cls}`, text: label });
  }

  function rowFor(t) {
    // A live stream has no total, so a percentage would be a lie. The bar shows
    // a moving stripe instead, and the line says "live" rather than "0 / 0".
    const unknown = t.status === 'running' && !t.size;
    const bar = el('div', { class: `bar ${unknown ? 'unknown' : ''}` });
    if (unknown) {
      bar.append(el('i', { style: '--p:0.34' }), el('i', { style: '--p:0' }), el('i', { style: '--p:0' }));
    } else {
      const segs = t.segments && t.segments.length ? t.segments : [t.progress || 0];
      for (const p of segs) bar.append(el('i', { style: `--p:${Math.max(0, Math.min(1, p)).toFixed(3)}` }));
    }
    const detail =
      t.status === 'error'
        ? t.error || 'failed'
        : t.status === 'complete'
          ? `${fmtBytes(t.size)} · ${fmtAgo(t.finishedAt)}`
          : unknown || t.stream
            ? `${fmtBytes(t.received)} · live${t.speed ? ` · ${fmtSpeed(t.speed)}` : ''}`
            : `${fmtBytes(t.received)}${t.size ? ` / ${fmtBytes(t.size)}` : ''}${t.speed ? ` · ${fmtSpeed(t.speed)}` : ''}`;

    const row = el('div', { class: `row ${t.status === 'complete' ? 'complete' : ''} ${t.status === 'error' ? 'error' : ''} ${state.selected === t.id ? 'selected' : ''}`, 'data-id': t.id }, [
      el('div', { class: 'status' }, [statusBadge(t)]),
      el('div', { style: 'min-width:0' }, [
        el('div', { class: 'name', text: t.name, title: t.name }),
        el('div', { style: 'margin-top:4px' }, [bar]),
        el('div', { class: 'sub', text: detail, title: t.error || '' }),
      ]),
      el('div', { class: 'right', text: t.size ? fmtBytes(t.size) : t.status === 'running' ? 'live' : '' }),
      el('div', { class: 'right', text: t.stream ? 'stream' : `${t.parts || 0} parts` }),
    ]);
    row.addEventListener('click', () => {
      state.selected = t.id;
      state.detail = true;
      render();
    });
    return row;
  }

  function detailFor(t) {
    if (!t) return el('div', { class: 'empty' }, [el('span', { text: 'Select a download to see its details.' })]);
    const kv = el('dl', { class: 'kv' });
    const put = (k, v) => {
      kv.append(el('dt', { text: k }), el('dd', { text: v || '—' }));
    };
    const words = { running: 'Downloading', connecting: 'Connecting', verifying: 'Verifying', queued: 'Queued', paused: 'Paused, can resume', complete: 'Complete', error: 'Failed' };
    put('Status', words[t.status] || t.status);
    put('Size', t.size ? fmtBytes(t.size) : 'unknown');
    put('Received', fmtBytes(t.received));
    put('Parts', String(t.parts || 1));
    put('Saved to', t.folder);
    // Only show a time that exists: an em dash next to "Started" looks like a
    // missing feature rather than a download from the demo list.
    if (t.startedAt) put('Started', new Date(t.startedAt).toLocaleString());
    if (t.status === 'complete' && t.finishedAt) put('Finished', new Date(t.finishedAt).toLocaleString());
    if (t.error) put('Problem', t.error);

    const actions = el('div', { class: 'actions' });
    if (t.status === 'running' || t.status === 'connecting') {
      actions.append(el('button', { html: `${icons.pause} Pause`, onclick: () => pause(t) }));
    }
    if (t.status === 'paused' || t.status === 'error' || t.status === 'queued') {
      actions.append(el('button', { class: 'primary', html: `${icons.play} ${t.status === 'error' ? 'Retry' : 'Resume'}`, onclick: () => resume(t) }));
    }
    if (t.status === 'complete') {
      actions.append(el('button', { html: `${icons.folder} Show in folder`, onclick: () => backend.openPath(`${t.folder}/${t.name}`) }));
    }
    actions.append(el('button', { html: `${icons.link} Copy link`, onclick: () => copy(t.url) }));
    actions.append(
      el('button', {
        class: 'ghost',
        html: `${icons.trash} Remove`,
        onclick: () => {
          backend.cancel(t.id);
          state.tasks = state.tasks.filter((x) => x.id !== t.id);
          state.selected = null;
          persist();
          render();
        },
      }),
    );

    return el('div', {}, [
      el('h2', { text: t.name }),
      el('div', { class: 'note', style: 'margin-bottom:10px' }, [el('span', { text: t.url })]),
      kv,
      actions,
    ]);
  }

  function render() {
    const rows = visible();
    const counts = Object.fromEntries(SECTIONS.map((s) => [s.id, state.tasks.filter(s.match).length]));
    const active = state.tasks.filter((t) => t.status === 'running');
    const totalSpeed = active.reduce((a, t) => a + (t.speed || 0), 0);

    const rail = el('nav', { class: 'rail' }, [
      el('div', { class: 'rail-label', text: 'Downloads' }),
      ...SECTIONS.map((s) =>
        el('button', { class: state.filter === s.id ? 'active' : '', onclick: () => { state.filter = s.id; render(); } }, [
          el('span', { text: s.label }),
          el('span', { class: 'count', text: String(counts[s.id] || '') }),
        ]),
      ),
      el('div', { class: 'rail-label', text: 'Extensions' }),
      el('button', { onclick: () => openCaught() }, [
        el('span', { text: 'Caught links' }),
        el('span', { class: 'count', text: state.caughtWaiting ? String(state.caughtWaiting) : '' }),
      ]),
      el('div', { class: 'rail-label', text: 'Tools' }),
      el('button', { onclick: () => openNewDialog() }, ['New download']),
      el('button', { onclick: () => openBridgeDialog() }, ['Browser bridge']),
      el('button', { onclick: () => openSettings() }, ['Settings']),
      el('div', { class: 'foot', text: 'download manager™ 1.0' }),
    ]);

    const listHead = el('div', { class: 'list-head' }, [
      el('h1', { text: (SECTIONS.find((s) => s.id === state.filter) || SECTIONS[0]).label }),
      el('span', { class: 'meta', text: `${rows.length} item${rows.length === 1 ? '' : 's'}${totalSpeed ? ` · ${fmtSpeed(totalSpeed)}` : ''}` }),
      el('button', { class: 'primary', html: `${icons.down} New download`, onclick: () => openNewDialog() }),
      el('button', { class: 'ghost icon', title: state.detail ? 'Hide details' : 'Show details', html: icon('info'), onclick: () => { state.detail = !state.detail; render(); } }),
    ]);

    const list = el('div', { class: 'rows' });
    if (!rows.length) {
      list.append(
        el('div', { class: 'empty' }, [
          el('strong', { text: state.query ? 'Nothing matches that search' : 'No downloads here yet' }),
          el('span', { text: state.query ? 'Try a different word, or clear the search.' : 'Paste a link into New download — or use the browser bridge to catch every link on a page.' }),
        ]),
      );
    } else {
      rows.forEach((t) => list.append(rowFor(t)));
    }

    const showDetail = Boolean(state.selected && state.detail);
    const main = el('div', { class: `main ${showDetail ? 'with-detail' : ''}` }, [
      el('section', { class: 'list-wrap' }, [listHead, list]),
      el('aside', { class: 'detail' }, [detailFor(state.tasks.find((t) => t.id === state.selected))]),
    ]);

    const top = el('header', { class: 'topbar' }, [
      el('div', { class: 'brand' }, [el('span', { class: 'mark' }), el('span', { text: 'download manager' }), el('sup', { text: '™' })]),
      el('div', { class: 'spacer' }),
      el('div', { class: 'search' }, [
        el('span', { class: 'search-icon', html: icons.search }),
        el('input', {
          type: 'text',
          placeholder: 'Search downloads',
          value: state.query,
          oninput: (e) => {
            state.query = e.target.value;
            // Re-render only the list to keep focus in the box.
            render();
            const input = $('.search input');
            if (input) {
              input.focus();
              input.setSelectionRange(input.value.length, input.value.length);
            }
          },
        }),
      ]),
      el('button', { class: 'ghost', onclick: () => openSettings() }, ['Settings']),
    ]);

    const root = $('#app');
    root.replaceChildren(el('div', { class: 'shell' }, [top, rail, main]));
    root.removeAttribute('aria-busy');
  }

  // ---------------------------------------------------------------- actions
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
    } catch {
      toast('Could not copy — select the text instead', 'error');
    }
  }

  function upsert(task) {
    const i = state.tasks.findIndex((t) => t.id === task.id);
    if (i >= 0) state.tasks[i] = { ...state.tasks[i], ...task };
    else state.tasks.unshift(task);
    persist();
  }

  async function startTask(url, { name = '', parts = 8, folder = '', stream = false } = {}) {
    const task = {
      id: crypto.randomUUID ? crypto.randomUUID() : `t${Date.now()}${Math.random().toString(36).slice(2)}`,
      url,
      name: name || url.split('/').pop().split('?')[0] || 'download.bin',
      // A playlist is not a file: the row must show the stripe from the first
      // moment, not only once the engine says so.
      stream: stream || /\.m3u8?(\?|$)/i.test(url),
      parts,
      folder: folder || state.settings.folder,
      status: 'queued',
      received: 0,
      size: 0,
      speed: 0,
      segments: [],
      startedAt: Date.now(),
    };
    upsert(task);
    render();
    try {
      await backend.start(task, task.folder);
      task.status = 'connecting';
      upsert(task);
      render();
    } catch (err) {
      task.status = 'error';
      task.error = String(err);
      upsert(task);
      render();
      toast(String(err), 'error');
    }
  }

  async function pause(t) {
    await backend.pause(t.id);
    t.status = 'paused';
    t.speed = 0;
    upsert(t);
    render();
  }

  async function resume(t) {
    t.status = 'connecting';
    t.error = '';
    upsert(t);
    render();
    await startTask2(t);
  }

  async function startTask2(t) {
    try {
      await backend.start(t, t.folder);
    } catch (err) {
      t.status = 'error';
      t.error = String(err);
      upsert(t);
      render();
    }
  }

  // ----------------------------------------------------------------- dialogs
  let dialogEl = null;
  function closeDialog() {
    dialogEl?.remove();
    dialogEl = null;
  }

  function modal(title, body, footer) {
    closeDialog();
    const box = el('div', { class: 'dialog' }, [
      el('header', {}, [el('strong', { text: title }), el('div', { class: 'spacer' }), el('button', { class: 'ghost icon', onclick: closeDialog, title: 'Close' }, ['✕'])]),
      el('div', { class: 'body' }, body),
      el('footer', {}, footer),
    ]);
    dialogEl = el('div', { class: 'backdrop' }, [box]);
    dialogEl.addEventListener('mousedown', (e) => {
      if (e.target === dialogEl) closeDialog();
    });
    document.body.append(dialogEl);
    return box;
  }

  function openNewDialog(prefill = '') {
    const urlInput = el('input', { type: 'text', placeholder: 'https://…/file.zip', value: prefill, autofocus: 'autofocus' });
    const nameInput = el('input', { type: 'text', placeholder: 'From the server, unless you type one' });
    const partsInput = el('input', { type: 'range', min: 1, max: 32, value: state.settings.parts || 8 });
    const partsLabel = el('b', { class: 'mono', text: String(state.settings.parts || 8) });
    partsInput.addEventListener('input', () => {
      partsLabel.textContent = partsInput.value;
    });
    const info = el('div', { class: 'hint', text: '' });
    const folderInput = el('input', { type: 'text', value: state.settings.folder });
    // What Detect learned about this URL, so Start does not have to guess.
    let detectedStream = /\.m3u8?(\?|$)/i.test(prefill);
    urlInput.addEventListener('input', () => {
      detectedStream = /\.m3u8?(\?|$)/i.test(urlInput.value.trim());
    });

    // A watch page has no size and no parts: it has qualities. This is the one
    // place in the window that knows the difference, so the rest of the dialog
    // keeps working for an ordinary file.
    let pickedVideo = null;
    // Set per dialog open: whether this machine can mux a video-only track with
    // its audio, which changes what the 1080p row says it will produce.
    let videoJoinable = false;
    const qualityBox = el('div', { class: 'qualities', hidden: 'hidden' });

    const showQualities = async (url) => {
      qualityBox.replaceChildren();
      qualityBox.hidden = false;
      qualityBox.append(el('div', { class: 'hint', text: 'Reading the page…' }));
      try {
        const [opts, canJoin] = await Promise.all([backend.videoOptions(url), backend.canJoin().catch(() => false)]);
        videoJoinable = !!canJoin;
        // The "Save as" line must match what will actually land in the folder:
        // .m4a for an audio-only row, .mp4 for a pair (the file ffmpeg makes),
        // .mp4 for a single playable stream.
        const nameFor = (c) => `${(opts.title || 'video').replace(/[\\/:*?"<>|]/g, '-')}${c?.kind === 'audio' ? '.m4a' : '.mp4'}`;
        nameInput.value = nameFor(opts.choices[0]);
        const rows = opts.choices.map((c, i) => {
          const input = el('input', { type: 'radio', name: 'quality', value: String(i) });
          if (i === 0) input.checked = true;
          // A pair row says what it will actually produce on *this* machine: one
          // file when ffmpeg is present, two files plus the command when it is
          // not. Promising "1080p, one file" without a muxer is the trap.
          // Keep the resolution (the reason to pick this row) and replace only the
          // tail that described the tracks.
          const qualityPart = (c.label || '').split(' — ')[0];
          const label = c.pair_url && !videoJoinable
            ? `${qualityPart} — video and audio as two files; install ffmpeg to join them`
            : c.pair_url
              ? `${qualityPart} — one file, joined with ffmpeg`
              : c.label;
          const row = el('label', { class: 'quality' }, [input, el('span', { text: label })]);
          input.addEventListener('change', () => {
            pickedVideo = c;
            nameInput.value = nameFor(c);
          });
          return row;
        });
        pickedVideo = opts.choices[0] || null;
        qualityBox.replaceChildren(...[
          el('div', { class: 'hint', text: [opts.author, opts.duration ? `${Math.round(opts.duration / 60)} min` : ''].filter(Boolean).join(' · ') }),
          ...rows,
          opts.note ? el('div', { class: 'note' }, [el('span', { text: opts.note })]) : null,
        ].filter(Boolean));
        // The note carries the limits (scrambled formats, the ffmpeg line), so
        // the line above stays empty rather than saying "see the note".
        info.textContent = '';
        partsInput.disabled = true;
      } catch (err) {
        qualityBox.hidden = true;
        info.textContent = String(err);
      }
    };

    const detect = el('button', {
      class: 'ghost',
      onclick: async () => {
        const url = urlInput.value.trim();
        if (!/^https?:\/\//i.test(url)) {
          info.textContent = 'That is not an http(s) link.';
          return;
        }
        if (/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com\/(watch|shorts|live|embed)|youtu\.be\/)/i.test(url)) {
          info.textContent = '';
          await showQualities(url);
          return;
        }
        info.textContent = 'Asking the server…';
        try {
          const p = await backend.probe(url);
          nameInput.value = p.name || '';
          // A playlist has no length and no parts: the honest line says stream,
          // not "0 B · 8 parts possible".
          const stream = /mpegurl/i.test(p.mime || '') || /\.m3u8?(\?|$)/i.test(p.finalUrl || url) || detectedStream;
          info.textContent = stream
            ? `${p.name} · a stream, joined into one file as it downloads (no size to show)`
            : `${p.name} · ${fmtBytes(p.size)}${p.ranges ? ` · ${partsInput.value} parts possible` : ' · no range support, one connection'}`;
          detectedStream = stream;
          partsInput.disabled = stream;
        } catch (err) {
          info.textContent = String(err);
        }
      },
    }, ['Detect']);

    const start = el('button', {
      class: 'primary',
      onclick: async () => {
        const raw = urlInput.value.trim();
        const urls = raw.split(/\s+/).filter((u) => /^https?:\/\//i.test(u));
        if (!urls.length) {
          info.textContent = 'Paste at least one http(s) link.';
          return;
        }
        const parts = Number(partsInput.value);
        const name = nameInput.value.trim();
        const folder = folderInput.value.trim();
        // A quality row is a stream URL, so starting a video is starting a
        // download of that URL — the same engine path as everything else.
        if (pickedVideo && pickedVideo.url) {
          const base = (name || 'video').replace(/\.[a-z0-9]{2,5}$/i, '');
          closeDialog();
          if (pickedVideo.pair_url && videoJoinable) {
            // ffmpeg is here, so the engine fetches both tracks, joins them and
            // reports one row from start to finish. That is the "1080p as one
            // file" path every competing site has.
            // The URL is the watch page, not a stream: the engine reads the page
            // itself and takes the pair, so the row survives a reload and the
            // resume record is keyed by the page rather than a URL that expires.
            startTask(raw, { name: `${base}.mp4`, parts: 1, folder });
            toast(`Downloading ${base}.mp4 at the quality you picked — the two tracks are joined when they finish.`);
            return;
          }
          if (pickedVideo.pair_url) {
            // 1080p and up is served as two tracks. Downloading only the video
            // would leave a silent file and an ffmpeg command with nothing to
            // join, so both halves are queued, named so they sort together.
            // Not awaited one after the other: `startTask` waits for the engine to
            // answer, and the second row should appear at once, not after the
            // first has connected.
            const audioExt = pickedVideo.pair_container === 'webm' ? 'webm' : 'm4a';
            startTask(pickedVideo.url, { name: `${base}.video.mp4`, parts: 1, folder });
            startTask(pickedVideo.pair_url, { name: `${base}.audio.${audioExt}`, parts: 1, folder });
            toast(`Two files queued: ${base}.video.mp4 + ${base}.audio.${audioExt}. The note has the ffmpeg line that joins them.`);
            return;
          }
          startTask(pickedVideo.url, { name: `${base}${pickedVideo.kind === 'audio' ? '.m4a' : '.mp4'}`, parts: 1, folder });
          return;
        }
        closeDialog();
        for (const [i, url] of urls.entries()) {
          await startTask(url, { name: i === 0 ? name : '', parts, folder, stream: detectedStream });
        }
      },
    }, ['Start download']);

    modal(
      'New download',
      [
        el('div', { class: 'field' }, [el('label', { text: 'Address (one per line)' }), urlInput, info, qualityBox]),
        el('div', { class: 'grid2' }, [
          el('div', { class: 'field' }, [el('label', { text: 'Save as' }), nameInput]),
          el('div', { class: 'field' }, [el('label', { text: 'Folder' }), folderInput]),
        ]),
        el('div', { class: 'field' }, [
          el('label', { text: 'Connections' }),
          el('div', { class: 'range' }, [partsInput, partsLabel]),
          el('div', { class: 'hint', text: 'More parts is faster only if the server allows it. 8 is a good default; above 16 most servers throttle.' }),
        ]),
      ],
      [el('button', { class: 'ghost', onclick: () => closeDialog() }, ['Cancel']), el('div', { class: 'spacer' }), detect, start],
    );
    urlInput.focus();
    // Browsers have been known to steal focus back while a dialog animates in;
    // one more try after the frame is cheap insurance.
    setTimeout(() => {
      if (!urlInput.value) urlInput.focus();
    }, 60);
  }

  /**
   * Links the browser extension caught.
   *
   * This panel is the reason the extension is worth having: the browser watches
   * responses the app cannot see (a signed URL behind a player, an attachment on
   * a page), and one click here downloads it with the app's engine — parts,
   * resume, cookies handled by the extension side.
   */
  async function openCaught() {
    const load = async () => {
      try {
        const res = await backend.caughtLinks(120);
        state.caught = res?.links || [];
        state.caughtWaiting = res?.waiting || 0;
      } catch (err) {
        state.caught = [];
        state.caughtWaiting = 0;
        void err;
      }
    };
    await load();

    const body = el('div', {});
    const draw = () => {
      body.replaceChildren(
        el('div', { class: 'note' }, [
          el('span', {
            text: state.caught.length
              ? `${state.caught.length} link${state.caught.length === 1 ? '' : 's'} caught by the browser extension. Downloading one here uses the app's engine, including cookies the page had.`
              : 'Nothing caught yet. Install the extension (Extensions → Browser extension), then start a download or open a video in the browser.',
          }),
        ]),
        ...state.caught.map((c) =>
          el('div', { class: 'caught-row' }, [
            el('div', { class: 'meta' }, [
              el('div', { class: 'name', text: c.name || c.url.split('/').pop().split('?')[0] || 'download' }),
              el('div', {
                class: 'hint',
                text: [
                  c.kind,
                  fmtBytes(c.size),
                  // The one fact that explains why this link works here when it
                  // would 403 in a fresh client: the browser's own session goes
                  // with it.
                  c.identity?.headers?.length ? 'browser session' : '',
                  fmtAgo(c.seenAt),
                  c.pageUrl ? new URL(c.pageUrl).host : '',
                ].filter(Boolean).join(' · '),
                title: c.identity?.headers?.length
                  ? `Downloaded with the browser's own session for ${c.identity.host} (cookie, referer, user-agent). Never sent to another host.`
                  : '',
              }),
            ]),
            el('button', {
              class: 'primary small',
              html: `${icon('down')} Download`,
              onclick: async () => {
                // The row has to exist before the engine starts: every event
                // looks the task up by id, and an id that is not in the list is
                // an event that quietly goes nowhere.
                const task = {
                  id: `x${Date.now()}`,
                  url: c.url,
                  name: c.name || c.url.split('/').pop().split('?')[0] || 'download.bin',
                  parts: Number(state.settings?.parts) || 8,
                  folder: state.settings?.folder || 'Downloads',
                  size: c.size || 0,
                  status: 'queued',
                  received: 0,
                  segments: null,
                  // A playlist is not a file: no size, and the row keeps the
                  // stripe instead of a bar that pretends to know.
                  stream: !!c.stream,
                  // A session-protected link was caught with the browser's own
                  // headers; without them the app's request is anonymous and the
                  // server answers 403. Only for the host they belong to.
                  ...(c.identity?.headers?.length ? { identity: c.identity } : {}),
                  startedAt: Date.now(),
                };
                upsert(task);
                render();
                try {
                  await backend.start(task, task.folder);
                  await backend.forgetCaught(c.url);
                  toast(`Added ${task.name}`);
                  await load();
                  draw();
                } catch (err) {
                  task.status = 'error';
                  task.error = String(err);
                  upsert(task);
                  render();
                  toast(String(err), 'error');
                }
              },
            }),
            el('button', {
              class: 'ghost icon',
              title: 'Copy the link',
              html: icon('link'),
              onclick: () => copy(c.url),
            }),
            el('button', {
              class: 'ghost icon',
              title: 'Forget this link',
              html: icon('trash'),
              onclick: async () => {
                await backend.forgetCaught(c.url);
                await load();
                draw();
              },
            }),
          ]),
        ),
      );
    };
    draw();

    modal(
      'Caught links',
      [body],
      [
        el('div', { class: 'spacer' }),
        el('button', { class: 'ghost', onclick: () => { backend.forgetCaught(null).then(() => { load().then(draw); }); } }, ['Clear all']),
        el('button', { class: 'ghost', onclick: closeDialog }, ['Close']),
      ],
    );
  }

  function openBridgeDialog() {
    const portInput = el('input', { type: 'number', value: 8787, min: 1024, max: 65535 });
    const status = el('div', { class: 'hint', text: 'The bridge listens on 127.0.0.1 only.' });
    const list = el('div', {});
    const urlInput = el('input', { type: 'text', placeholder: 'Paste a link the browser will not download' });
    const nameInput = el('input', { type: 'text', placeholder: 'File name' });

    const refresh = (link) => {
      list.replaceChildren(
        el('div', { class: 'field' }, [
          el('label', { text: 'Send this link to your browser' }),
          el('div', { style: 'display:flex;gap:6px' }, [
            el('input', { type: 'text', value: link, readonly: 'readonly', onfocus: (e) => e.target.select() }),
            el('button', { class: 'ghost', onclick: () => copy(link) }, ['Copy']),
            el('a', { href: link, style: 'display:none' }),
          ]),
          el('div', { class: 'hint', text: 'Single use, expires in 10 minutes. The browser saves the file with its real name — the redirects and cookies are handled here, not in the page.' }),
        ]),
      );
    };

    modal(
      'Browser bridge',
      [
        el('div', { class: 'note' }, [el('span', { text: 'Web pages are not allowed to fetch most download links (CORS, redirects, cookies). The bridge fetches the file here and hands it to the browser from 127.0.0.1, so the save works and the file stays local.' })]),
        el('div', { class: 'grid2' }, [el('div', { class: 'field' }, [el('label', { text: 'Port' }), portInput])]),
        el('div', { style: 'display:flex;gap:6px' }, [
          el('button', {
            onclick: async () => {
              try {
                const port = await backend.bridgeStart(Number(portInput.value));
                status.textContent = `Running on 127.0.0.1:${port}`;
                toast(`Bridge on 127.0.0.1:${port}`);
              } catch (err) {
                status.textContent = String(err);
                toast(String(err), 'error');
              }
            },
          }, ['Start bridge']),
        ]),
        status,
        el('div', { class: 'field' }, [el('label', { text: 'URL' }), urlInput]),
        el('div', { class: 'field' }, [el('label', { text: 'Name' }), nameInput]),
        el('button', {
          class: 'primary',
          onclick: async () => {
            const url = urlInput.value.trim();
            if (!/^https?:\/\//i.test(url)) {
              status.textContent = 'Paste an http(s) link.';
              return;
            }
            try {
              const link = await backend.bridgeTicket(url, nameInput.value.trim() || url.split('/').pop().split('?')[0]);
              refresh(link);
            } catch (err) {
              status.textContent = String(err);
            }
          },
        }, ['Create a browser link']),
        list,
      ],
      [el('div', { class: 'spacer' }), el('button', { class: 'ghost', onclick: closeDialog }, ['Close'])],
    );
  }

  async function openSettings() {
    // Rust serialises `Settings` as camelCase, but a hand-edited settings file
    // may still use snake_case; accept both so nothing silently resets.
    const raw = { ...state.settings };
    const s = { ...raw, maxConcurrent: raw.maxConcurrent ?? raw.max_concurrent ?? 3 };
    const save = el('button', {
      class: 'primary',
      onclick: async () => {
        state.settings = await backend.saveSettings(s);
        persist();
        closeDialog();
        toast('Settings saved');
      },
    }, ['Save']);

    const field = (label, control, hint) =>
      el('div', { class: 'field' }, [el('label', { text: label }), control, hint ? el('div', { class: 'hint', text: hint }) : null]);

    const folder = el('input', { type: 'text', value: s.folder || '' });
    folder.addEventListener('input', () => (s.folder = folder.value));
    const parts = el('input', { type: 'number', min: 1, max: 32, value: s.parts || 8 });
    parts.addEventListener('input', () => (s.parts = Number(parts.value)));
    const conc = el('input', { type: 'number', min: 1, max: 8, value: s.maxConcurrent });
    conc.addEventListener('input', () => (s.maxConcurrent = Number(conc.value)));
    const limit = el('input', { type: 'text', value: String(s.speedLimit || 0) });
    limit.addEventListener('input', () => (s.speedLimit = Number(limit.value.replace(/[^\d]/g, '')) || 0));

    modal(
      'Settings',
      [
        field('Download folder', folder, 'The picker is the Downloads folder for now — paste any path here.'),
        el('div', { class: 'grid2' }, [
          field('Default parts', parts, '1–32. Servers usually cap a single client anyway.'),
          field('At once', conc, 'How many downloads run in parallel.'),
        ]),
        field('Speed limit (bytes/s, 0 = none)', limit, 'Applies per download.'),
        el('div', { class: 'note' }, [
          el('span', { text: `Version ${(await backend.info()).version}. downloads are fetched directly — no browser, no third-party server.` }),
        ]),
      ],
      [el('div', { class: 'spacer' }), el('button', { class: 'ghost', onclick: closeDialog }, ['Cancel']), save],
    );
  }

  // ------------------------------------------------------------------ events
  backend.onEvent?.((event) => {
    if (!event || !event.id) return;
    const t = state.tasks.find((x) => x.id === event.id);
    if (!t) return;
    switch (event.kind) {
      case 'started':
        t.status = 'running';
        t.size = event.size || t.size;
        t.parts = event.parts || t.parts;
        // A playlist the app joins reports no size until it starts; saying
        // "stream" is more honest than showing a part count that means segments.
        // The name is a second signal: a task started from the window knows the
        // URL is a playlist before any event arrives.
        if (/mpegurl/i.test(event.mime || '') || /\.m3u8?(\?|$)/i.test(t.url || '')) {
          t.stream = true;
          t.size = 0;
        }
        // A YouTube stream is one connection: `parts: 1` would draw one
        // full-width bar, which looks like a bar with no progress in it.
        t.segments = event.parts === 1 ? [0] : new Array(event.parts || 1).fill(0);
        t.name = event.name || t.name;
        break;
      case 'progress':
        t.status = 'running';
        t.received = event.received;
        // `total: 0` from a stream means "unknown", not "nothing left": keep the
        // size unknown so the row keeps its stripe instead of a full bar.
        if (event.total) t.size = event.total;
        if (!event.total && (t.stream || !t.size)) t.size = 0;
        t.speed = event.speed || 0;
        if (Array.isArray(event.segments) && event.segments.length) t.segments = event.segments;
        break;
      case 'verifying':
        t.status = 'verifying';
        t.speed = 0;
        break;
      case 'done':
        t.status = 'complete';
        t.received = event.size || t.received;
        t.size = event.size || t.size;
        t.finishedAt = Date.now();
        t.speed = 0;
        t.segments = t.segments.map(() => 1);
        toast(`Saved ${t.name}`);
        break;
      case 'paused':
        t.status = 'paused';
        t.received = event.received || t.received;
        t.speed = 0;
        break;
      case 'failed':
        t.status = 'error';
        t.error = event.error;
        t.speed = 0;
        toast(`${t.name}: ${event.error}`, 'error');
        break;
      default:
        break;
    }
    upsert(t);
    render();
  });

  backend.onError?.((payload) => {
    const t = state.tasks.find((x) => x.id === payload.id);
    if (!t) return;
    t.status = 'error';
    t.error = payload.error;
    upsert(t);
    render();
  });

  // -------------------------------------------------------------------- boot
  (async () => {
    try {
      // The demo backend provides sample tasks; the real app starts from what
      // it saved last time (localStorage).
      // The browser preview has no process behind it, so nothing can be "still
      // running" on load. The demo list is shown live only when the URL asks for
      // it (`?live=1`), which keeps the walkthroughs that start a download from
      // starting on top of a fake one.
      // `primeDemo` is set below, in the demo backend's own closure: dispatch on
      // it rather than on its absence, so the real app is untouched.
      if (typeof backend.primeDemo === 'function' && !state.tasks.length) {
        const live = new URLSearchParams(location.search).get('live') === '1';
        state.tasks = backend.primeDemo({ live });
        render();
      }
      // Whatever the app itself remembers wins over the browser's copy, because
      // the browser copy can be cleared with site data and the file list cannot.
      try {
        const stored = await backend.loadTasks();
        if (Array.isArray(stored) && stored.length) state.tasks = stored;
      } catch {
        /* first launch: nothing stored yet */
      }
      // A transfer cannot survive the process that was running it, so anything
      // still marked live is paused and resumable. The demo list is exempt: it is
      // imitating a running app, and there is no process to have died.
      if (typeof backend.primeDemo !== 'function') {
        for (const t of state.tasks) {
          if (t.status === 'running' || t.status === 'connecting' || t.status === 'verifying') {
            t.status = 'paused';
            t.speed = 0;
          }
        }
      }
      const saved = await backend.settings();
      state.settings = { ...saved, ...(state.settings || {}) };
      if (state.settings.speedLimit == null) state.settings.speedLimit = saved.speedLimit ?? 0;
      if (state.settings.maxConcurrent == null) state.settings.maxConcurrent = saved.maxConcurrent ?? 3;
      if (!state.settings.folder) state.settings.folder = saved.folder;
    } catch {
      state.settings = { folder: 'Downloads', parts: 8, maxConcurrent: 3, speedLimit: 0 };
    }
    render();
  })();

  // ------------------------------------------------------------------- demo
  /**
   * A stand-in backend so `dm/ui/index.html` can be opened in a browser to
   * design and screenshot the UI. It simulates a download so the segmented bar,
   * the speed readout and the event handling can all be seen without Rust.
   */
  function demoBackend() {
    const listeners = [];
    const errors = [];
    let bridgePort = null;
    const emit = (e) => listeners.forEach((cb) => cb(e));
    const timers = new Map();
    const demo = [
      { id: 'd1', url: 'https://media.cgc.edu.bd/movies/sintel-4k-trailer.mp4', name: 'sintel-4k-trailer.mp4', parts: 16, size: 268_435_456, status: 'complete', received: 268_435_456, segments: new Array(16).fill(1), folder: 'Downloads', finishedAt: Date.now() - 5400000 },
      { id: 'd2', url: 'https://files.cgc.edu.bd/type/inter-font-family.pdf', name: 'inter-font-family.pdf', parts: 8, size: 3_400_000, status: 'complete', received: 3_400_000, segments: new Array(8).fill(1), folder: 'Downloads', finishedAt: Date.now() - 900000 },
      { id: 'd3', url: 'https://cdn.example.org/ubuntu-24.04-desktop-amd64.iso', name: 'ubuntu-24.04-desktop-amd64.iso', parts: 32, size: 5_368_709_120, status: 'running', received: 1_900_000_000, speed: 9_400_000, segments: null, folder: 'Downloads' },
    ];
    demo[2].segments = new Array(32).fill(0).map((_, i) => (i < 11 ? 1 : i === 11 ? 0.55 : Math.random() * 0.2));

    return {
      info: async () => ({ version: 'demo', os: 'browser', arch: 'web', webview: false }),
      settings: async () => ({ folder: 'Downloads', parts: 8, maxConcurrent: 3, speedLimit: 0 }),
      saveSettings: async (s) => s,
      // What a watch page would answer, so the quality picker can be looked at
      // (and tested) without a network. The note is the real one: a 1080p
      // download that leaves a silent file is the trap this UI avoids.
      // In the demo (a plain browser, no ffmpeg) the honest answer is "no", so the
      // picker shows the two-file wording — the path a machine without ffmpeg
      // sees, which is the one that must not promise a single file.
      canJoin: async () => false,
      videoOptions: async () => ({
        title: 'Lecture 7 — partial derivatives (demo)',
        author: 'Chunarughat Govt. College',
        duration: 1_284,
        thumbnail: '',
        choices: [
          { kind: 'progressive', label: '360p · mp4 · avc1 · 8.6 MB (itag 18)', itag: 18, height: 360, size: 9_000_000, url: 'https://media.cgc.edu.bd/lectures/week-7-360.mp4', pair_url: null },
          { kind: 'progressive', label: '720p · mp4 · avc1 · 42.0 MB (itag 22)', itag: 22, height: 720, size: 44_000_000, url: 'https://media.cgc.edu.bd/lectures/week-7-720.mp4', pair_url: null },
          { kind: 'video', label: '1080p · mp4 · avc1 — video only, the mp4 audio track joins it', itag: 137, height: 1080, size: 180_000_000, url: 'https://media.cgc.edu.bd/lectures/week-7-1080-video.mp4', pair_url: 'https://media.cgc.edu.bd/lectures/week-7-audio.m4a', pair_container: 'mp4' },
          { kind: 'audio', label: 'audio only · mp4 · 3.2 MB (itag 140)', itag: 140, height: 0, size: 3_400_000, url: 'https://media.cgc.edu.bd/lectures/week-7-audio.m4a', pair_url: null },
        ],
        note: 'Up to 2160p is listed by the page but signature-scrambled; that needs the player\'s JavaScript, which changes monthly. The formats above are direct and work today. To join the two files: ffmpeg -i "<name>.video.mp4" -i "<name>.audio.m4a" -c copy "<name>.mp4"',
      }),
      probe: async (url) => {
        // A playlist is not a file and has no length. The real probe says the
        // same thing, so the demo list looks like the app rather than better.
        const stream = /\.m3u8?(\?|$)/i.test(url);
        const stem = (url.split('/').pop().split('?')[0] || '').replace(/\.m3u8?$/i, '');
        return {
          url,
          finalUrl: url,
          name: stream ? `${stem || 'stream'}.mp4` : url.split('/').pop().split('?')[0] || 'download.bin',
          size: stream ? 0 : 92_000_000 + Math.round(Math.random() * 400_000_000),
          ranges: !stream,
          mime: stream ? 'application/vnd.apple.mpegurl' : 'application/octet-stream',
        };
      },
      start: async (task) => {
        const stream = /\.m3u8?(\?|$)/i.test(task.url);
        const parts = task.parts || 8;
        const t = { ...task, status: 'running', stream, size: stream ? 0 : task.size || 120_000_000 + Math.round(Math.random() * 300_000_000), received: 0 };
        t.segments = new Array(parts).fill(0);
        emit({ kind: 'started', id: t.id, size: t.size, parts, ranges: !stream, mime: stream ? 'application/vnd.apple.mpegurl' : '', name: t.name, path: `${t.folder}/${t.name}` });
        let done = 0;
        const timer = setInterval(() => {
          done += 1;
          if (stream) {
            // No total, by definition: the byte count grows and the bar stays a
            // stripe, which is exactly what the Rust path reports.
            emit({ kind: 'progress', id: t.id, received: done * 1_700_000, total: 0, speed: 1_800_000, segments: [0.35] });
            if (done >= 40) {
              clearInterval(timer);
              emit({ kind: 'done', id: t.id, path: `${t.folder}/${t.name}`, size: done * 1_700_000, elapsed: 9 });
            }
            return;
          }
          const received = Math.min(t.size, Math.round((t.size * done) / 40));
          const segs = t.segments.map((_, i) => Math.max(0, Math.min(1, (done / 40) * parts - i)));
          emit({ kind: 'progress', id: t.id, received, total: t.size, speed: 6_000_000 + Math.round(Math.random() * 5_000_000), segments: segs });
          if (done >= 40) {
            clearInterval(timer);
            emit({ kind: 'done', id: t.id, path: `${t.folder}/${t.name}`, size: t.size, elapsed: 4 });
          }
        }, 220);
        timers.set(t.id, timer);
      },
      pause: async (id) => {
        clearInterval(timers.get(id));
        timers.delete(id);
      },
      cancel: async (id) => {
        clearInterval(timers.get(id));
        timers.delete(id);
      },
      openPath: async (p) => toast(`Would open ${p}`),
      loadTasks: async () => [],
      saveTasks: async () => {},
      bridgeStart: async (port) => {
        bridgePort = port || 8787;
        return bridgePort;
      },
      bridgeTicket: async (_url, name) => `http://127.0.0.1:${bridgePort || 8787}/d/demo-${Math.random().toString(36).slice(2, 8)}/${encodeURIComponent(name)}`,
      // The demo list exists so the panel can be looked at without the app; it is
      // never shown in a real build.
      caughtLinks: async () => ({
        waiting: 2,
        links: [
          // This one was caught behind a sign-in, so it carries the browser's
          // session: the row says "browser session" and the download would 403
          // without it. The other one is a plain public link.
          {
            url: 'https://portal.cgc.edu.bd/files/handbook-2026.zip',
            name: 'handbook-2026.zip',
            kind: 'archive',
            size: 18_400_000,
            pageUrl: 'https://portal.cgc.edu.bd/notice',
            seenAt: Date.now() - 120_000,
            identity: { host: 'portal.cgc.edu.bd', headers: [['cookie', 'sid=demo'], ['referer', 'https://portal.cgc.edu.bd/notice']] },
          },
          { url: 'https://media.cgc.edu.bd/lecture/week-7.mp4', name: 'week-7.mp4', kind: 'video', size: 240_000_000, pageUrl: 'https://cgc.edu.bd/courses', seenAt: Date.now() - 900_000 },
        ],
      }),
      forgetCaught: async () => ({ links: [], waiting: 0 }),
      takeCaught: async () => [],
      onEvent: (cb) => listeners.push(cb),
      onError: (cb) => errors.push(cb),
      // The demo's own tasks, so the UI in a plain browser shows a full list.
      primeDemo: ({ live } = {}) =>
        demo
          .filter((t) => live || t.status !== 'running')
          .map((t) => ({ ...t })),
    };
  }
})();
