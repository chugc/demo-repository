/**
 * download manager™ — toolbar popup.
 *
 * One screen, one job: show what this page (and the browser) has offered, and
 * put the chosen file where the user expects it. The download logic is in the
 * service worker (`dm:download`), so there is exactly one place that decides
 * "app, then bridge, then browser" — the popup only reports which happened.
 *
 * Everything is rendered with `textContent`, never `innerHTML`: the list is
 * filled with strings taken from a web page, and a filename is not a place to
 * trust.
 */
const send = (msg) => chrome.runtime.sendMessage(msg).catch((err) => ({ ok: false, error: String(err) }));

const $ = (id) => document.getElementById(id);
let state = { list: [], settings: {}, app: { up: false }, tabUrl: '', signedIn: [] };
let tab = 'file';
let scanning = false;

const KIND_LABEL = {
  file: 'file', video: 'vid', audio: 'aud', image: 'img',
  archive: 'zip', program: 'exe', document: 'doc', font: 'ttf',
};

/** Group a list into the tabs the popup shows; an empty group is still shown so
 *  the user can see that the page has no images rather than wonder. */
function groups(list) {
  return {
    file: list.filter((x) => ['file', 'archive', 'program', 'document'].includes(x.kind)),
    video: list.filter((x) => x.kind === 'video'),
    audio: list.filter((x) => x.kind === 'audio'),
    image: list.filter((x) => x.kind === 'image'),
  };
}

function renderState() {
  const el = $('state');
  el.classList.toggle('up', !!state.app.up);
  el.classList.toggle('down', !state.app.up);
  el.textContent = state.app.up
    ? `App connected on 127.0.0.1:${state.app.port || 8787}`
    : `App not running — the browser will save files`;
}

/**
 * The one line that says why this is not just a link opener: on these hosts the
 * app can send the browser's own session, so a file behind a login downloads.
 * Hosts only, never a header value — the popup has no reason to hold a cookie.
 */
function renderSession() {
  const el = $('session');
  if (!el) return;
  const hosts = state.signedIn || [];
  el.textContent = hosts.length
    ? `Session forwarding on: ${hosts.slice(0, 3).join(', ')}${hosts.length > 3 ? ` +${hosts.length - 3}` : ''}`
    : '';
  el.title = hosts.length
    ? 'These hosts answered a page with a sign-in. A file caught there is downloaded with the cookies the browser used, and only to that host.'
    : '';
  el.hidden = !hosts.length;
}

function renderTabs() {
  const g = groups(state.list);
  const host = $('tabs');
  host.textContent = '';
  for (const [kind, label] of [['file', 'Files'], ['video', 'Video'], ['audio', 'Audio'], ['image', 'Images']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(tab === kind));
    b.textContent = `${label} (${g[kind].length})`;
    b.addEventListener('click', () => {
      tab = kind;
      renderTabs();
      renderList();
    });
    host.append(b);
  }
}

function rowFor(item) {
  const card = document.createElement('div');
  card.className = `row-card${item.taken ? ' taken' : ''}`;

  const tag = document.createElement('span');
  tag.className = `tag ${item.kind || 'file'}`;
  tag.textContent = KIND_LABEL[item.kind] || 'file';

  const meta = document.createElement('div');
  meta.className = 'meta';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = item.name || 'download';
  name.title = item.url;
  const sub = document.createElement('div');
  sub.className = 'sub';
  // A stream has no size yet: saying "stream" is the useful fact, and "0 B"
  // would be a lie about a file that does not need to be small.
  sub.textContent = [
    item.page ? 'video page · the app offers the qualities' : item.stream ? 'stream · joined by the app' : item.size ? human(item.size) : '',
    item.pageTitle || hostOf(item.pageUrl) || 'this page',
  ]
    .filter(Boolean)
    .join(' · ');
  meta.append(name, sub);

  const get = document.createElement('button');
  get.type = 'button';
  get.className = 'get';
  get.textContent = item.taken ? 'Done' : 'Get';
  get.disabled = !!item.taken;
  get.addEventListener('click', async () => {
    get.disabled = true;
    get.textContent = '…';
    const res = await send({ type: 'dm:download', item });
    if (res?.ok) {
      get.className = `get ${res.via === 'app' ? 'done' : ''}`;
      get.textContent = res.via === 'app' ? 'Sent' : 'Saved';
      item.taken = true;
      $('foot').textContent = res.text || '';
      setTimeout(() => {
        get.textContent = 'Done';
      }, 1500);
    } else {
      get.className = 'get failed';
      get.textContent = 'Retry';
      get.disabled = false;
      $('foot').textContent = res?.text || 'Could not download that.';
    }
  });

  card.append(tag, meta, get);
  return card;
}

function renderList() {
  const g = groups(state.list);
  const host = $('list');
  host.textContent = '';
  const items = g[tab] || [];
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    const b = document.createElement('b');
    b.textContent = tab === 'file' ? 'Nothing caught on this page yet' : `No ${tab} caught`;
    const p = document.createElement('span');
    p.textContent =
      tab === 'file'
        ? 'Start a download, or right-click a link → Download with download manager™. A video that is playing shows up under Video once its stream starts.'
        : 'A video that plays through an HLS stream is caught as a playlist and joined into one .mp4 by the app. A DASH manifest (`.mpd`) is refused with the reason, because it needs a muxer this app does not ship.';
    empty.append(b, p);
    host.append(empty);
    return;
  }
  for (const item of items) host.append(rowFor(item));
}

function renderSettings() {
  const s = state.settings || {};
  $('mode').value = s.mode || 'app';
  $('media').checked = s.media !== false;
  $('minSize').value = String(s.minSize ?? 131072);
}

/**
 * First paint from storage alone.
 *
 * The state of the app has to be asked for over the network, and a popup that
 * says "Checking…" until that answers is a popup that looks broken when the app
 * is not running. The list and the settings are already in `chrome.storage`, so
 * they are drawn immediately and only the one line about the app waits.
 */
async function paintFromStorage() {
  const stored = await chrome.storage.local.get(['dm.caught', 'dm.settings']);
  state = { ...state, list: stored['dm.caught'] || [], settings: stored['dm.settings'] || {} };
  renderTabs();
  renderList();
  renderSettings();
}

async function refresh() {
  const res = await send({ type: 'dm:state' });
  if (!res?.ok) {
    $('state').textContent = 'The extension’s worker is not answering — reload it from chrome://extensions';
    return;
  }
  state = { ...state, ...res, list: res.list || [], settings: res.settings || {}, signedIn: res.signedIn || [] };
  renderState();
  renderSession();
  renderTabs();
  renderList();
  renderSettings();
}

/** The page's own files are scraped in the page, then pushed here. */
async function catchPage() {
  if (scanning) return;
  scanning = true;
  const button = $('catch-page');
  button.disabled = true;
  button.textContent = 'Scanning…';
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id },
      func: () => {
        const out = [];
        const seen = new Set();
        const add = (url) => {
          if (!url || seen.has(url) || !/^https?:/i.test(url)) return;
          // Two reasons a link is worth offering: it names a file, or the page
          // says it is one (`download`, `attachment`). The second half is what an
          // extensionless `/getfile?id=7` needs — the URL says nothing, the link
          // does.
          const namesAFile = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz|iso|img|exe|msi|dmg|pkg|deb|rpm|apk|pdf|epub|mkv|mp4|avi|mov|webm|mp3|flac|wav|m4a|docx?|xlsx?|pptx?|jar|crx|ttf|otf|woff2?)(\?|#|$)/i.test(url);
          if (!namesAFile) return;
          seen.add(url);
          out.push(url);
        };
        // An `<a download>` or a `?dl=` is an explicit request for a file even
        // when the path has no extension.
        for (const a of document.querySelectorAll('a[href]')) {
          const href = a.href;
          if (!/^https?:/i.test(href)) continue;
          if (a.hasAttribute('download') || /[?&](dl|download|attachment)=/i.test(href)) {
            if (!seen.has(href)) {
              seen.add(href);
              out.push(href);
            }
            continue;
          }
          add(href);
        }
        for (const el of document.querySelectorAll('video, audio, source')) add(el.currentSrc || el.src);
        for (const entry of performance.getEntriesByType('resource') || []) add(entry.name);
        return { urls: [...new Set(out)].slice(0, 200), title: document.title };
      },
    });
    const urls = result?.result?.urls || [];
    // Found, then sent — in one press. This is the "grab everything and hand it
    // over" behaviour the extension exists for; leaving the user to press Get on
    // each row afterwards is the busywork this avoids. The worker owns both
    // halves, because it has the identity and the app connection.
    const sent = await send({ type: 'dm:catch-page', urls, pageUrl: state.tabUrl || '' });
    $('foot').textContent = sent?.text || (urls.length ? `${urls.length} caught` : 'No file links on this page');
    await paintFromStorage();
    refresh();
    if (urls.length) $('list').scrollTo({ top: 0 });
  } catch (err) {
    $('foot').textContent = `Could not read this page (${err?.message || err})`;
  } finally {
    scanning = false;
    button.disabled = false;
    button.textContent = 'Catch this page';
  }
}

function human(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

// ------------------------------------------------------------------- wiring
$('settings-toggle').addEventListener('click', () => {
  const box = $('settings');
  box.hidden = !box.hidden;
});

$('mode').addEventListener('change', async (e) => {
  await send({ type: 'dm:settings', patch: { mode: e.target.value } });
  await paintFromStorage();
refresh();
});
$('media').addEventListener('change', async (e) => {
  await send({ type: 'dm:settings', patch: { media: e.target.checked } });
  await paintFromStorage();
refresh();
});
$('minSize').addEventListener('change', async (e) => {
  await send({ type: 'dm:settings', patch: { minSize: Number(e.target.value) } });
  await paintFromStorage();
refresh();
});
$('catch-page').addEventListener('click', catchPage);

/**
 * "Get all": everything waiting goes to the app in one request.
 *
 * This is the whole point of the extension being the main path — find the files,
 * press once, they are downloading. The worker does the scoping (each link with
 * its own host's session) and the app reports how many it accepted, so a partial
 * success is stated as a number rather than implied.
 */
$('get-all').addEventListener('click', async () => {
  const button = $('get-all');
  button.disabled = true;
  button.textContent = 'Sending…';
  try {
    const res = await send({ type: 'dm:download-all' });
    if (res?.ok) {
      button.textContent = 'Sent';
      $('foot').textContent = res.text || `Sent ${res.accepted || 0}`;
      await paintFromStorage();
      refresh();
    } else {
      button.textContent = 'Get all';
      button.disabled = false;
      $('foot').textContent = res?.text || 'Could not reach the app.';
    }
  } catch (err) {
    button.textContent = 'Get all';
    button.disabled = false;
    $('foot').textContent = String(err);
  }
  setTimeout(() => {
    button.textContent = 'Get all';
    button.disabled = false;
  }, 1800);
});
$('clear').addEventListener('click', async () => {
  await send({ type: 'dm:clear' });
  await paintFromStorage();
refresh();
});

paintFromStorage();
refresh();
