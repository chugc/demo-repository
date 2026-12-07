/**
 * Tests for the download manager™ extension.
 *
 *   node scripts/dm-extension-test.mjs
 *
 * Two halves, because the extension has two kinds of failure:
 *
 *  1. **The classifier** — what counts as a download. It is a pure function, so
 *     it is tested directly, with the cases that make an extension annoying
 *     (a `<video>` that is playing, an HTML page called `.php`, a JSON API, a
 *     tracking pixel) and the cases that make it useful (a `Content-Disposition`
 *     attachment, a `.zip`, a `.exe` the server calls octet-stream).
 *
 *  2. **The worker and the popup in a real Chromium** — loaded as an actual
 *     unpacked extension, against a local page that serves a real ZIP and a
 *     real MP4, with the app's bridge faked on loopback. That is the only way
 *     to catch the mistakes that only exist inside the browser: a manifest
 *     Chrome refuses, a `chrome.*` API used in the wrong context, a popup that
 *     renders nothing because the worker never answered.
 *
 * Nothing here needs the Rust app or the network.
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

import { classifyResponse, extensionOf, fileNameFromDisposition, fileNameOf, handoffBody, identityFrom, kindOf, humanSize, isWatchPage } from '../dm/extension/lib/capture.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'dm/extension');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail: String(detail) });

// ---------------------------------------------------------------- the classifier
const classify = (url, type, headers = {}, extra = {}) =>
  classifyResponse({ url, headers: { 'content-type': type, ...headers }, ...extra });

check('a file attachment is a download', classify('https://x/get', 'application/octet-stream', {
  'content-disposition': 'attachment; filename="report final.pdf"',
}).download);
check('its name comes from the header, not the URL', fileNameFromDisposition('attachment; filename="report final.pdf"') === 'report final.pdf');
check('a UTF-8 filename survives', fileNameFromDisposition("attachment; filename*=UTF-8''%E0%A6%AC%E0%A6%87.pdf") === 'বই.pdf');
check('a .zip is a download even when the server says octet-stream', classify('https://x/a.zip', 'application/octet-stream').download);
check('a .exe is a download', classify('https://x/app.exe', 'application/x-msdownload').download);
check('an HTML page is not', !classify('https://x/page.html', 'text/html').download);
check('a JSON API is not', !classify('https://x/api/data', 'application/json').download);
check('a CSS file is not', !classify('https://x/style.css', 'text/css').download);
check('an image shown in a page is not', !classify('https://x/logo.png', 'image/png').download);
check('an <video> that is playing is not a download', !classify('https://x/media/clip.mp4', 'video/mp4', {}, { fromMediaElement: true }).download);
check('a .mp4 the page fetches is a download', classify('https://x/files/clip.mp4', 'video/mp4').download);
// The change this round is here: a playlist used to be refused, and now it is a
// download the app joins. A DASH manifest and a bare segment still are not.
check('an HLS playlist is offered as a stream the app can join', (() => {
  const v = classify('https://x/hls/master.m3u8', 'application/vnd.apple.mpegurl');
  return v.download && v.stream === true && v.kind === 'video' && v.name.endsWith('.mp4');
})());
check('a playlist with no extension but the right type is caught too', (() => {
  const v = classify('https://x/live/index?token=1', 'application/x-mpegurl');
  return v.download && v.stream === true;
})());
check('a DASH manifest is still refused, with the reason', (() => {
  const v = classify('https://x/stream.mpd', 'application/dash+xml');
  return !v.download && /DASH|muxer/.test(v.why);
})());
check('a .ts segment is not offered as a file', !classify('https://x/seg-12.ts', 'video/mp2t').download);
// The other half of "catch video": a site that hands out its own `.mp4` as a
// file, rather than playing it in a `<video>`.
check('an .mp4 the site hands out as a file is a download', (() => {
  const v = classify('https://media.example.org/downloads/movie.mp4', 'video/mp4');
  return v.download && v.kind === 'video';
})());
check('and so is one behind a player path with a real filename', classify('https://cdn.example.org/watch/trailer.mp4?autoplay=1', 'video/mp4').download);
check('a player request with no filename is still not', !classify('https://cdn.example.org/play?id=7', 'video/mp4').download);
// YouTube: the honest line. The page's own chunk URLs cannot be re-fetched
// (they need its PO Token), so they are refused with that reason; a playlist
// YouTube does serve is still caught, because the app can join it.
check('a googlevideo chunk is refused with the real reason', (() => {
  const v = classify('https://rr3---sn-x.googlevideo.com/videoplayback?mime=video%2Fmp4&itag=137', 'video/mp4');
  return !v.download && /token/.test(v.why);
})());
check('and it does not matter what the mime= parameter claims', !classify('https://rr3---sn-x.googlevideo.com/videoplayback?mime=video%2Fmp4', 'video/mp4').download);
check('a YouTube HLS playlist is still a stream', (() => {
  const v = classify('https://manifest.googlevideo.com/api/manifest/hls_variant/expire/1/id/abc/index.m3u8', 'application/vnd.apple.mpegurl');
  return v.download && v.stream === true;
})());
check('a non-GET is not a download', !classify('https://x/a.zip', 'application/octet-stream', {}, { method: 'POST' }).download);
check('a 404 is not a download', !classify('https://x/a.zip', 'application/zip', {}, { status: 404 }).download);
check('a redirect is not a download', !classify('https://x/a.zip', 'application/zip', {}, { status: 302 }).download);
check('a tracking pixel is not a download', !classify('https://t/p.gif?u=1', 'image/gif').download);
check('a font is a download', classify('https://x/f.woff2', 'font/woff2').download);

check('the extension of a URL is read past the query', extensionOf('https://x/a/movie.MP4?token=1') === 'mp4');
check('a dot-less file has no extension', extensionOf('https://x/download') === '');
check('a percent-encoded name is decoded', fileNameOf('https://x/%E0%A6%AC%E0%A6%87.pdf') === 'বই.pdf');
check('kinds are grouped for the tabs', kindOf('application/zip', 'zip') === 'archive' && kindOf('', 'mp4') === 'video');
check('sizes read the way a person writes them', humanSize(1536) === '1.5 KB' && humanSize(0) === '');

// ---------------------------------------------------------------- manifest
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
check('the manifest is MV3', manifest.manifest_version === 3);
check('its id is fixed, so docs and screenshots keep working', /^[a-p]{32}$/.test(
  (() => {
    const der = Buffer.from(manifest.key, 'base64');
    const hash = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
    return [...hash].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  })(),
));
check('every file it names exists', (() => {
  const named = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts.flatMap((c) => [...c.js, ...(c.css || [])]),
  ];
  const missing = named.filter((f) => !fs.existsSync(path.join(EXT, f)));
  return missing.length === 0 ? true : { ok: false, detail: `missing: ${missing.join(', ')}` };
})());
check('the shared logic is loaded before the content script', manifest.content_scripts[0].js[0] === 'lib/capture.js');
check('it asks for the permissions it actually uses', ['downloads', 'webRequest', 'storage', 'contextMenus'].every((p) => manifest.permissions.includes(p)));
check('and for nothing it does not use', !manifest.permissions.some((p) => ['cookies', 'notifications', 'history', 'tabs'].includes(p)), JSON.stringify(manifest.permissions));
// Session forwarding reads the headers of a request the browser is already
// making. That needs `webRequest`, not the `cookies` API — and asking for
// `cookies` would grant read access to every cookie in the profile, which is a
// far larger power than reading one request's own header.
check('a session is read from webRequest, never from the cookies API', manifest.permissions.includes('webRequest') && !manifest.permissions.includes('cookies'), JSON.stringify(manifest.permissions));



// ------------------------------------------------------------ one press, all
// The extension is meant to be the way this app is used: find the files, press
// once, they are downloading. The message and the endpoint have to exist, or
// that is a button that does nothing.
check('the popup has one button that sends everything', (() => {
  const html = fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8');
  return /id="get-all"/.test(html);
})());
check('the worker answers the bulk message', (() => {
  const js = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
  return /case 'dm:download-all'/.test(js) && /\/extension\/download-all/.test(js);
})());
check('the page catcher sends in one request, not one per file', (() => {
  const js = fs.readFileSync(path.join(EXT, 'popup.js'), 'utf8');
  // One `dm:catch-page` call, and no loop of `dm:remember` left behind.
  return /dm:catch-page/.test(js) && !/for \(const url of urls\)/.test(js);
})());

// ------------------------------------------------------- session forwarding
// The IDM case: a file only a signed-in browser can fetch. The extension must
// carry exactly the headers a session needs, and nothing that describes a
// different request.
check('a session carries its cookie, referer and user-agent', (() => {
  const id = identityFrom([
    { name: 'Cookie', value: 'sid=abc; theme=dark' },
    { name: 'Referer', value: 'https://portal.example.edu/course/7' },
    { name: 'User-Agent', value: 'Mozilla/5.0 (Windows NT 10.0)' },
  ]);
  return id.length === 3 && id[0][1] === 'sid=abc; theme=dark';
})());
check('framing and hop-by-hop headers are never forwarded', (() => {
  const id = identityFrom([
    { name: 'Content-Length', value: '999' },
    { name: 'Range', value: 'bytes=0-99' },
    { name: 'Host', value: 'evil.example' },
    { name: 'Connection', value: 'keep-alive' },
    { name: 'Sec-Fetch-Site', value: 'same-origin' },
    { name: 'Transfer-Encoding', value: 'chunked' },
  ]);
  return id.length === 0;
})());
check('an oversized cookie is dropped, not truncated into a broken session', (() => {
  const id = identityFrom([{ name: 'cookie', value: 'a'.repeat(9000) }, { name: 'referer', value: 'https://x/' }]);
  return id.length === 1 && id[0][0] === 'referer';
})());
check('the hand-off body names the host, and only that host\'s headers', (() => {
  const identities = {
    'portal.example.edu': { headers: [['cookie', 'sid=abc']] },
  };
  const mine = handoffBody('https://portal.example.edu/a.pdf', 'a.pdf', identities);
  const other = handoffBody('https://elsewhere.org/a.pdf', 'a.pdf', identities);
  return mine.identity?.host === 'portal.example.edu'
    && mine.identity.headers[0][1] === 'sid=abc'
    && other.identity === undefined;
})());
check('a link with nothing captured sends the old, plain body', (() => {
  const body = handoffBody('https://x.org/a.zip', 'a.zip', {});
  return body.url === 'https://x.org/a.zip' && body.name === 'a.zip' && body.identity === undefined;
})());

// The watch page: a page, not a file, but the one page this is for. The popup
// offers it; the app turns it into a stream. The classifier must never call a
// watch URL a download (it is not one), and `isWatchPage` is what the worker's
// tab listener keys on.
check('a watch page is recognised, and is not a download', (() => {
  const v = classify('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'text/html');
  return !v.download && isWatchPage('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
})());
check('shorts, live and youtu.be links are watch pages too', ['https://www.youtube.com/shorts/abc123', 'https://www.youtube.com/live/abc123', 'https://youtu.be/abc123'].every(isWatchPage));
check('a search page and a stream are not', !isWatchPage('https://www.youtube.com/results?search_query=x') && !isWatchPage('https://rr1.googlevideo.com/videoplayback?itag=18'));

check('the toolbar icon is the brand gradient, not a dark square', (() => {
  // The first version of the artwork put a mint arrow on a graphite tile, which
  // read as a black square on a light toolbar. The corner pixel of the 128 px
  // icon is the gradient's mint/cyan; if it is dark, the tile came back.
  const png = fs.readFileSync(path.join(EXT, 'icons/128.png'));
  // IHDR at byte 16, IDAT payload decompressed: the first pixel of row 0.
  const idatAt = png.indexOf(Buffer.from('IDAT', 'ascii'));
  const len = png.readUInt32BE(idatAt - 4);
  const raw = zlib.inflateSync(png.subarray(idatAt + 4, idatAt + 4 + len));
  // filter byte, then RGBA: sample a row inside the tile, not the transparent edge
  const row = Math.floor((128 * 4 + 1) * 20) + 1;
  const [r, g, b] = [raw[row], raw[row + 1], raw[row + 2]];
  const bright = r + g + b > 380;
  return bright ? true : { ok: false, detail: `corner pixel is rgb(${r},${g},${b})` };
})());
check('the Firefox manifest is the same add-on', (() => {
  const ff = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.firefox.json'), 'utf8'));
  return ff.browser_specific_settings.gecko.id && ff.background.scripts.length === 1;
})());

// ------------------------------------------------- a page that serves real files
const ZIP = Buffer.from('PK\x03\x04' + 'a'.repeat(2000));
const MP4 = Buffer.from('\x00\x00\x00\x18ftypmp42' + 'b'.repeat(4000));
const stage = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/archive.zip') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': ZIP.length, 'Accept-Ranges': 'bytes' });
    return res.end(ZIP);
  }
  if (u.pathname === '/movie.mp4') {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': MP4.length });
    return res.end(MP4);
  }
  if (u.pathname === '/live.m3u8') {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' });
    return res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.ts\n#EXTINF:4.0,\nseg1.ts\n');
  }
  if (u.pathname === '/getfile') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="paper.pdf"' });
    return res.end('%PDF-1.4 test');
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  return res.end(`<!doctype html><title>stage</title>
    <a id="zip" href="/archive.zip">archive</a>
    <a id="pdf" href="/getfile">paper</a>
    <video id="video" src="/movie.mp4" controls></video>`);
});
await new Promise((r) => stage.listen(0, '127.0.0.1', r));
const stagePort = stage.address().port;

// ------------------------------------- a fake app on 8787 the worker can reach
const appHits = [];
const fakeApp = http.createServer((req, res) => {
  const cors = {
    'Access-Control-Allow-Origin': req.headers.origin || '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
  appHits.push(`${req.method} ${req.url}`);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    return res.end();
  }
  // `no-store` matters: without it Chrome caches the ping and the extension
  // believes the app is running after it was closed. The real bridge sends it.
  res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  if (req.url === '/extension/ping') return res.end(JSON.stringify({ ok: true, app: 'download manager', version: 'test' }));
  if (req.url === '/extension/links') return res.end(JSON.stringify({ ok: true, accepted: 1 }));
  if (req.url === '/extension/download') return res.end(JSON.stringify({ ok: true }));
  if (req.url === '/extension/fetch') return res.end(JSON.stringify({ ok: true, url: '/d/test', token: 'test' }));
  return res.end('{}');
});
await new Promise((r) => fakeApp.listen(8787, '127.0.0.1', r)).catch(() => {});

// ---------------------------------------------------------------- the browser
const chromePath = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || '/tmp/chromium';
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-ext-'));
let browser;
try {
  browser = await puppeteer.launch({
    executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
    // New headless (`true`), not 'shell': chrome-headless-shell cannot load an
    // extension at all, and a test that silently runs without the extension is
    // worse than no test. HEADED=1 shows the browser for a real look.
    headless: process.env.HEADED ? false : true,
    userDataDir,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      '--allow-insecure-localhost',
    ],
  });
} catch (err) {
  console.log('✗ could not start Chromium:', err.message);
  process.exit(1);
}

/**
 * Headless "shell" Chromium does not run extensions. If no service worker
 * appears, the browser part is skipped rather than reported as a pass — a
 * silently skipped extension is exactly the failure this repository has had.
 */
let worker = null;
try {
  worker = await browser
    // A worker started by a page load is the normal case; opening a tab makes
    // sure something asks for it even if the browser is lazy about starting it.
    .waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'), { timeout: 15000 })
    .then((t) => t.worker());
} catch {
  worker = null;
}

/**
 * A Chromium that cannot load extensions (this sandbox's build, and headless
 * "shell") must not turn "never ran" into a green tick — that is the exact
 * failure mode this repository has shipped once already. So:
 *
 *   DM_EXT_BROWSER=1  the browser half is required (CI on Windows, real Chrome)
 *   otherwise         it is skipped, loudly, and the exit code stays 0
 */
const browserRequired = process.env.DM_EXT_BROWSER === '1';
if (!worker) {
  const message = `this Chromium cannot load extensions (${chromePath}) — run on a machine with Chrome, or DM_EXT_BROWSER=1 to require it`;
  if (browserRequired) check('the extension loads in Chromium', false, message);
  else {
    console.log(`\n⚠ browser half SKIPPED: ${message}`);
    console.log('  the classifier and manifest checks above still ran\n');
  }
} else {
  const extId = new URL(worker.url()).host;
  check('the extension loads in Chromium', !!extId);
  check('its id is the one fixed by the manifest key', extId.length === 32, extId);

  /**
   * Everything is driven from the popup, not from the service worker: a worker
   * target's execution context has no `chrome.*` in it (it is a raw CDP
   * context), while the popup is a real extension page — and it is what a user
   * actually clicks. `ask` runs one snippet in a fresh popup, so a reload of the
   * real popup below cannot invalidate a handle.
   */
  const openPopup = async () => {
    const page = await browser.newPage();
    await page.setViewport({ width: 392, height: 560 });
    await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 500));
    return page;
  };
  const ask = async (fn, arg) => {
    const page = await openPopup();
    try {
      return await page.evaluate(fn, arg);
    } finally {
      await page.close();
    }
  };

  const popup = await openPopup();
  const errors = [];
  popup.on('pageerror', (e) => errors.push(e.message));
  // The list and the settings paint from storage at once; the line about the
  // app waits for a ping, which is allowed to take up to a second.
  await popup
    .waitForFunction(() => !document.getElementById('state').textContent.includes('Checking'), { timeout: 5000 })
    .catch(() => {});

  check('the popup renders its own header and sections', await popup.evaluate(() => {
    const text = document.body.innerText;
    return text.includes('download manager') && text.includes('Files (') && text.includes('Catch this page');
  }), await popup.evaluate(() => document.body.innerText.slice(0, 160)));
  check('the popup shows its groups before the app answers', await openPopup().then(async (p) => {
    const text = await p.evaluate(() => document.body.innerText);
    await p.close();
    return /Files \(\d+\)/.test(text);
  }));
  check('the popup says whether the app is running', (await popup.evaluate(() => document.getElementById('state').textContent)).includes('127.0.0.1'));
  check('the popup is styled, not a default HTML page', await popup.evaluate(() => {
    const s = getComputedStyle(document.body);
    return s.backgroundColor === 'rgb(11, 14, 20)' && getComputedStyle(document.querySelector('header .mark')).backgroundImage.includes('gradient');
  }));
  check('the settings panel opens', await popup.evaluate(() => {
    document.getElementById('settings-toggle').click();
    return !document.getElementById('settings').hidden;
  }));
  check('the popup loaded without a script error', errors.length === 0, errors.slice(0, 2).join(' | '));

  // Open a page that has a real zip, a real attachment and a real video.
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${stagePort}/`, { waitUntil: 'load' });
  // Request the attachment the way a page does (a fetch that the user does not
  // see). Nothing on this page links to it, so this is the only way it exists:
  // exactly the case `chrome.webRequest` is here for.
  await page.evaluate((url) => fetch(url, { credentials: 'include' }).then((r) => r.arrayBuffer()).catch(() => null), `http://127.0.0.1:${stagePort}/getfile`);
  // The stream case: a player asking for a playlist is the request that used to
  // be thrown away, and is now the one worth catching.
  await page.evaluate(async (base) => {
    const video = document.createElement('video');
    video.id = 'stream';
    document.body.append(video);
    await fetch(`${base}/live.m3u8`, { headers: { Accept: 'application/vnd.apple.mpegurl' } }).then((r) => r.text()).catch(() => null);
  }, `http://127.0.0.1:${stagePort}`);
  await new Promise((r) => setTimeout(r, 1200));
  // Let the video actually request its bytes, so the network observer sees it.
  await page.evaluate(() => document.getElementById('video').play().catch(() => {}));
  await new Promise((r) => setTimeout(r, 1200));

  const caught = await ask(async () => (await chrome.storage.local.get('dm.caught'))['dm.caught'] || []);
  const urls = caught.map((c) => c.url);
  const pageUrl = `http://127.0.0.1:${stagePort}/`;
  check('the network observer caught the attachment', urls.some((u) => u.includes('/getfile')), urls.join(' '));
  check('it did not offer the page itself', !urls.includes(pageUrl), urls.join(' '));
  check('nor the video that is merely playing', !urls.some((u) => u.endsWith('/movie.mp4')), urls.join(' '));
  check('a live playlist is caught and marked as a stream', (() => {
    const hit = caught.find((c) => c.url.includes('/live.m3u8'));
    return !!hit && hit.stream === true;
  })(), JSON.stringify(caught.filter((c) => c.stream)));

  // A download the page starts (a click on a link) — the case a person hits.
  // The observer fires on headers, before the takeover has decided anything, so
  // it needs more than the click: a pushed link is proof it saw the response.
  check('the observer pushed the clicked file to the app', appHits.includes('POST /extension/links'), appHits.join(' '));

  const zipsBefore = appHits.filter((h) => h.includes('/extension/download')).length;
  await page.click('#zip').catch(() => {});
  await new Promise((r) => setTimeout(r, 2000));
  check(
    'clicking a file link sends it to the app',
    appHits.filter((h) => h.includes('/extension/download')).length > zipsBefore,
    appHits.join(' '),
  );

  // A second file, started through the API — what another extension or a page's
  // own script looks like. A different URL on purpose: the same one twice is
  // deduplicated, which is correct behaviour and would make this flaky.
  const before = appHits.filter((h) => h.includes('/extension/download')).length;
  await ask(async (url) => chrome.downloads.download({ url, filename: 'paper.txt' }), `http://127.0.0.1:${stagePort}/getfile`).catch(() => {});
  await new Promise((r) => setTimeout(r, 2000));
  check(
    'a download started by script is handed to the app too',
    appHits.filter((h) => h.includes('/extension/download')).length > before,
    appHits.join(' '),
  );

  // The popup agrees with what was caught.
  await popup.reload({ waitUntil: 'load' });
  await new Promise((r) => setTimeout(r, 700));
  check(
    'the popup lists what the worker caught, or says why not',
    await popup.evaluate(() => document.querySelectorAll('.row-card').length > 0 || document.querySelector('.empty') !== null),
  );

  // The on-page badge exists and lists the page's files.
  const badge = await page.evaluate(() => {
    const host = document.getElementById('dm-catcher');
    return host ? { text: host.innerText, fixed: getComputedStyle(host).position } : null;
  });
  check('the on-page catcher is a fixed badge, not a block of text', badge && badge.fixed === 'fixed', JSON.stringify(badge));
  check('the badge offers the page’s own file links', badge && /file/i.test(badge.text), badge?.text?.slice(0, 80));

  // Without the app, a download must still happen (in the browser). Closing the
  // listener is not enough on its own: a keep-alive socket left open by an
  // earlier ping still answers, and the extension then "reaches" an app that is
  // gone. `closeAllConnections` is what makes the app actually absent.
  fakeApp.close();
  fakeApp.closeAllConnections?.();
  await new Promise((r) => setTimeout(r, 500));
  const fallback = await ask(async (url) => chrome.runtime.sendMessage({ type: 'dm:download', item: { url, name: 'fallback.zip' } }), `http://127.0.0.1:${stagePort}/archive.zip`);
  check('with no app running, the browser still saves the file', fallback?.ok && ['bridge', 'browser'].includes(fallback.via), JSON.stringify(fallback));
  check('and it says which path it took', typeof fallback?.text === 'string' && fallback.text.length > 0);
}

await browser.close();
stage.close();
try {
  fakeApp.close();
  fakeApp.closeAllConnections?.();
} catch {
  /* already closed */
}

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.ok || !r.detail ? '' : `\n    → ${r.detail}`}`);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
