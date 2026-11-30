#!/usr/bin/env node
/**
 * CGC Download Manager — optional local resolver bridge.
 *
 *   node scripts/bridge.mjs            # listens on 127.0.0.1:8787
 *   npm run bridge                     # same thing
 *
 * WHY THIS EXISTS
 * A browser page cannot legally-or-technically pull a YouTube or Facebook video:
 * the URLs are signed, protected by DRM/po-token, and CORS blocks them anyway. The
 * reliable, self-hosted answer is `yt-dlp`, run on *your* machine. This tiny HTTP
 * server is the only place in the project that shells out, it binds to loopback,
 * and it talks to nothing except the URLs you give it.
 *
 * The app and the browser extension both look for it:
 *   GET  /health          -> { ok, backend, version }
 *   POST /resolve { url }  -> { ok, title, duration, formats: [{url, ext, quality, kind, size}] }
 *   POST /enqueue { parts, items } -> { ok, queued }   (the extension's desktop path)
 *   POST /media { url, format, title, id } -> NDJSON progress + { ok, path }
 *
 * THE PORT IS 8787 ON PURPOSE. The extension has always posted its hand-off to
 * 127.0.0.1:8787 while this server listened on 8790, so the "desktop app is
 * running" path could never succeed: it timed out and silently fell back to
 * opening a web page, which is why the extension looked like it did nothing.
 * 8790 is still accepted as a fallback so an existing saved bridgeUrl works.
 * Override with BRIDGE_PORT.
 *
 * It refuses anything that is not http(s) and never executes a shell.
 */
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.BRIDGE_PORT) || 8787;
const LEGACY_PORT = 8790; // the old default; kept alive so saved configs work
const HOST = process.env.BRIDGE_HOST || '127.0.0.1'; // loopback only, on purpose
const YTDLP = process.env.YTDLP_BIN || 'yt-dlp';
const MAX_BODY = 1024 * 256;
const TIMEOUT_MS = Number(process.env.BRIDGE_TIMEOUT_MS) || 45000;

const log = (...a) => console.log(new Date().toISOString(), ...a);

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    // The app runs on another origin (file://, github.io, localhost:3000), and
    // this server is loopback-only, so a permissive CORS header is the point.
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function run(bin, args, timeout = TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code ?? 0, stdout: stdout || '', stderr: stderr || (err ? err.message : '') });
    });
  });
}

/** yt-dlp needs ffmpeg to mux separate video+audio streams (1080p on YouTube). */
function findFfmpeg() {
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const candidate = path.join(d, name);
    try {
      if (fs.statSync(candidate).size > 0) return candidate;
    } catch {
      /* not here */
    }
  }
  return null;
}

/** yt-dlp's JSON -> the shape the download engine understands. */
export function mapFormats(info) {
  const formats = Array.isArray(info?.formats) ? info.formats : [];
  const out = [];
  const seen = new Set();
  const push = (f) => {
    if (!f?.url || seen.has(f.url)) return;
    // A "storyboard" / thumbnails-only entry is not a download.
    if (f.vcodec === 'none' && f.acodec === 'none') return;
    seen.add(f.url);
    const height = Number(f.height) || 0;
    const kind = f.vcodec && f.vcodec !== 'none' ? 'video' : 'audio';
    out.push({
      url: f.url,
      ext: f.ext || (kind === 'audio' ? 'm4a' : 'mp4'),
      kind,
      quality: height ? `${height}p` : f.format_note || f.format_id || 'audio',
      size: Number(f.filesize || f.filesize_approx) || 0,
      label: [f.format_note, f.format_id].filter(Boolean).join(' · '),
    });
  };
  formats.forEach(push);
  // Newer yt-dlp returns a single merged request for some sites.
  if (info?.url && !out.length) push({ ...info, format_id: info.format_id || 'direct' });
  // Best first, then by size.
  out.sort((a, b) => (parseInt(b.quality, 10) || 0) - (parseInt(a.quality, 10) || 0) || b.size - a.size);
  return out;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  if (req.method === 'OPTIONS') return json(res, 204, {});

  if (req.method === 'GET' && url.pathname === '/health') {
    const probe = await run(YTDLP, ['--version'], 8000);
    return json(res, 200, {
      ok: probe.ok,
      backend: 'yt-dlp',
      version: probe.stdout.trim().split('\n')[0] || (probe.ok ? 'unknown' : 'not installed'),
      hint: probe.ok ? 'ready' : `install it with: pipx install yt-dlp (or npm i -g yt-dlp-wrap) — looked for "${YTDLP}"`,
    });
  }

  if (req.method === 'POST' && url.pathname === '/resolve') {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { ok: false, error: err.message });
    }
    const target = String(body.url || '');
    if (!/^https?:\/\//i.test(target)) return json(res, 400, { ok: false, error: 'url must be http(s)' });

    log('resolve', target);
    const result = await run(YTDLP, [
      '-J',
      '--no-warnings',
      '--no-playlist',
      '--no-progress',
      '--socket-timeout',
      '15',
      target,
    ]);
    if (!result.ok) {
      // yt-dlp writes the real reason on stderr; first line is the useful one.
      const reason = result.stderr.split('\n').map((l) => l.trim()).find(Boolean) || 'yt-dlp failed';
      return json(res, 200, {
        ok: false,
        error: reason.replace(/^ERROR:\s*/i, '').slice(0, 300),
        hint: /Sign in|login|private|age/i.test(reason) ? 'That video needs a signed-in session — yt-dlp supports --cookies-from-browser chrome.' : '',
      });
    }
    let info;
    try {
      info = JSON.parse(result.stdout);
    } catch {
      return json(res, 200, { ok: false, error: 'yt-dlp returned something that is not JSON' });
    }
    const formats = mapFormats(info);
    return json(res, 200, {
      ok: true,
      via: 'local bridge (yt-dlp)',
      title: info.title || '',
      duration: Number(info.duration) || 0,
      thumbnail: info.thumbnail || '',
      pageUrl: info.webpage_url || target,
      formats,
    });
  }

  /**
   * The desktop hand-off contract the extension documents: queue N items.
   * Without the Electron app this only logs them; it exists so the endpoint is
   * real and testable rather than a promise in a README.
   */
  if (req.method === 'POST' && url.pathname === '/enqueue') {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { ok: false, error: err.message });
    }
    const items = (Array.isArray(body.items) ? body.items : []).filter((i) => /^https?:\/\//i.test(i?.url || ''));
    const queueFile = path.join(process.cwd(), '.bridge-queue.json');
    let queue = [];
    try {
      queue = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
      if (!Array.isArray(queue)) queue = [];
    } catch {
      queue = [];
    }
    const parts = Math.min(100, Math.max(1, Number(body.parts) || 8));
    queue.push(...items.map((i) => ({ ...i, parts, at: Date.now() })));
    fs.writeFileSync(queueFile, JSON.stringify(queue.slice(-200), null, 2));
    log('enqueue', items.length, 'item(s),', parts, 'parts');
    return json(res, 200, { ok: true, queued: items.length, parts });
  }

  /**
   * A real download, for the browser build / the extension.
   *
   * Resolution alone is not a downloader: the browser cannot fetch YouTube's
   * signed URLs, so the bridge has to do the transfer too. Progress is streamed
   * as NDJSON (`{"phase":"downloading","percent":12,…}` per line) and the last
   * line says where the file went. `format` is a yt-dlp format string chosen
   * from the offers `/resolve` returned.
   */
  if (req.method === 'POST' && url.pathname === '/media') {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { ok: false, error: err.message });
    }
    const target = String(body.url || '');
    if (!/^https?:\/\//i.test(target)) return json(res, 400, { ok: false, error: 'url must be http(s)' });
    const format = String(body.format || 'bv*+ba/b').slice(0, 120);

    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    const say = (obj) => {
      if (!res.writableEnded) res.write(JSON.stringify(obj) + '\n');
    };

    const dir = process.env.BRIDGE_DOWNLOAD_DIR || path.join(os.homedir(), 'Downloads');
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* it may already exist without being writable — yt-dlp will say so */
    }

    const args = [
      '--newline',
      '--no-playlist',
      '--no-warnings',
      '--no-check-certificates',
      '--retries',
      '10',
      '--progress-template',
      'cgc|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
      '-f',
      format,
      '-o',
      path.join(dir, '%(title).150B [%(id)s].%(ext)s'),
      '--print',
      'after_move:cgc-done|%(filepath)s',
      target,
    ];
    const ff = findFfmpeg();
    if (ff) args.push('--ffmpeg-location', ff);
    log('media', target, '→', format);

    const child = spawn(YTDLP, args, { windowsHide: true, env: { ...process.env, LC_ALL: 'C' } });
    let filePath = '';
    let failed = '';
    const tail = [];
    const onLine = (raw) => {
      const line = raw.trim();
      if (!line) return;
      if (line.startsWith('cgc|')) {
        const [, status, got, tot, est, spd, eta] = line.split('|');
        const received = Number(got) || 0;
        const total = Number(tot) || Number(est) || 0;
        say({
          phase: status === 'finished' ? 'merging' : 'downloading',
          received,
          total,
          speed: Number(spd) || 0,
          eta: Number(eta) || 0,
          percent: total ? Math.min(100, (received / total) * 100) : 0,
        });
        return;
      }
      if (line.startsWith('cgc-done|')) {
        filePath = line.slice('cgc-done|'.length);
        return;
      }
      if (/^ERROR:/i.test(line)) failed = line.replace(/^ERROR:\s*/i, '');
      tail.push(line);
      if (tail.length > 30) tail.shift();
    };
    const collect = (data) => String(data).split(/\r?\n/).forEach(onLine);
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (err) => {
      say({ ok: false, error: err.message });
      res.end();
    });
    child.on('close', (code) => {
      if (code === 0) say({ ok: true, path: filePath });
      else say({ ok: false, error: failed || tail.filter(Boolean).pop() || `yt-dlp exited with code ${code}` });
      res.end();
    });
    // If the client goes away, stop the transfer instead of orphaning it.
    req.on('close', () => {
      if (!res.writableEnded) {
        try {
          child.kill();
        } catch {
          /* already exited */
        }
      }
    });
    return;
  }

  json(res, 404, { ok: false, error: 'unknown endpoint' });
});

/**
 * An old saved bridgeUrl (or the docs people copied) may still say 8790. Rather
 * than fail those requests silently, listen there too when the port is free.
 */
function listenLegacy() {
  if (process.env.BRIDGE_NO_LISTEN === '1' || PORT === LEGACY_PORT) return;
  const alias = http.createServer(server.listeners('request')[0]);
  alias.on('error', () => {
    /* something else owns 8790 — not our problem */
  });
  alias.listen(LEGACY_PORT, HOST, () => console.log(`  …and on the old port http://${HOST}:${LEGACY_PORT}`));
}

if (process.env.BRIDGE_NO_LISTEN !== '1') {
  server.listen(PORT, HOST, () => {
    listenLegacy();
    console.log(`\n  CGC resolver bridge on http://${HOST}:${PORT}`);
    console.log(`  backend: ${YTDLP}${fs.existsSync('/usr/bin/yt-dlp') ? '' : ' (make sure it is on PATH)'}`);
    console.log('  open the app → Link detector → YouTube/Facebook links work through this.\n');
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
}

export { server };
