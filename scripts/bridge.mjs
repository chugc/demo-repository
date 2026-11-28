#!/usr/bin/env node
/**
 * CGC Download Manager — optional local resolver bridge.
 *
 *   node scripts/bridge.mjs            # listens on 127.0.0.1:8790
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
 *
 * It refuses anything that is not http(s) and never executes a shell.
 */
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.BRIDGE_PORT) || 8790;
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

  json(res, 404, { ok: false, error: 'unknown endpoint' });
});

if (process.env.BRIDGE_NO_LISTEN !== '1') {
  server.listen(PORT, HOST, () => {
    console.log(`\n  CGC resolver bridge on http://${HOST}:${PORT}`);
    console.log(`  backend: ${YTDLP}${fs.existsSync('/usr/bin/yt-dlp') ? '' : ' (make sure it is on PATH)'}`);
    console.log('  open the app → Link detector → YouTube/Facebook links work through this.\n');
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
}

export { server };
