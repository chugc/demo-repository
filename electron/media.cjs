/**
 * The real extractor for the Windows / desktop app: yt-dlp.
 *
 * Why this file exists at all: a web page cannot download from YouTube,
 * Facebook or Instagram. The media URLs are signed and time-limited, YouTube
 * also needs a `po-token` from the player, and CORS forbids reading the bytes
 * from a page. Tools that try (bookmarklets, "online downloader" sites) break
 * every few weeks for exactly that reason. yt-dlp is the thing that keeps
 * working, and it runs on the user's own machine.
 *
 * So the app now ships the *integration* rather than pointing at a command line:
 *
 *   • it finds yt-dlp (app folder → PATH → %LOCALAPPDATA%\CGC Download Manager);
 *   • if it is missing, `setup()` downloads the official Windows build into the
 *     app's own folder — no admin rights, no installer, nothing global;
 *   • `resolve()` runs `yt-dlp -J` and turns the format list into the offers the
 *     picker shows (see offersFrom in src/lib/mediaJobs.js);
 *   • `start()` runs the real download **in this process** and muxes separate
 *     video+audio streams with ffmpeg when the chosen quality needs it.
 *
 * The renderer only ever receives metadata and progress — a 2 GB video never
 * travels through IPC. Nothing is sent anywhere except the site you asked for.
 */
const { spawn, execFile } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const https = require('node:https');

/**
 * Electron is optional here on purpose: the module must be runnable in plain
 * node so scripts/media-test.mjs can exercise resolve/start against a fake
 * yt-dlp without launching a browser engine. Everything that needs `app` falls
 * back to the same user folder Electron would have used.
 */
let electron = null;
try {
  electron = require('electron');
} catch {
  electron = null;
}
const appPath = (name) => {
  try {
    return electron?.app?.getPath?.(name);
  } catch {
    return null;
  }
};

const EXE = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const DOWNLOAD_URL =
  process.platform === 'win32'
    ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
    : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

/** Where a per-user install lives. `app.getPath` needs app to be ready. */
function installDir() {
  if (process.env.CGC_EXTRACTOR_DIR) return process.env.CGC_EXTRACTOR_DIR;
  const userData = appPath('userData');
  return userData ? path.join(userData, 'extractor') : path.join(os.homedir(), '.cgc-download-manager', 'extractor');
}

function fileExists(p) {
  try {
    return !!p && fs.statSync(p).size > 0;
  } catch {
    return false;
  }
}

/**
 * Look for a usable yt-dlp, cheapest first. A path can be forced with
 * `CGC_YTDLP=/path/to/yt-dlp` for testing; that is also how the test suite
 * points at a fake binary.
 */
function locate() {
  const forced = process.env.CGC_YTDLP;
  if (fileExists(forced)) return { path: forced, source: 'CGC_YTDLP' };

  const local = path.join(installDir(), EXE);
  if (fileExists(local)) return { path: local, source: 'app' };

  // A bundled copy (built into the installer later, if we ever ship one).
  const bundled = path.join(__dirname, '..', 'dist', 'win', 'bin', EXE);
  if (fileExists(bundled)) return { path: bundled, source: 'bundled' };

  // On PATH. On Windows this is `where`, elsewhere the shell resolves it.
  const env = process.env;
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, EXE);
    if (fileExists(candidate)) return { path: candidate, source: 'PATH' };
  }
  return { path: null, source: 'none' };
}

/** Version of a binary, or '' if it cannot run. */
function version(bin) {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 15000, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout) => {
      resolve(err ? '' : String(stdout).trim().split(/\r?\n/)[0]);
    });
  });
}

/** ffmpeg next to yt-dlp (yt-dlp looks there too) or on PATH. */
function findFfmpeg() {
  const dir = installDir();
  for (const name of process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg']) {
    const local = path.join(dir, name);
    if (fileExists(local)) return { path: local, ffmpeg: true };
  }
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const candidate = path.join(d, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    if (fileExists(candidate)) return { path: candidate, ffmpeg: true };
  }
  return { path: null, ffmpeg: false };
}

async function probe() {
  const found = locate();
  if (!found.path) {
    return { ytdlp: '', ytdlpPath: '', source: 'none', ffmpeg: findFfmpeg().ffmpeg, canSetup: process.platform === 'win32' || process.platform === 'linux' };
  }
  const v = await version(found.path);
  const fm = findFfmpeg();
  return { ytdlp: v, ytdlpPath: found.path, source: found.source, ffmpeg: fm.ffmpeg, ffmpegPath: fm.path, canSetup: true };
}

/**
 * Download yt-dlp into the app's own folder.
 *
 * GitHub's release URL 302s to a CDN, so redirects are followed by hand. Every
 * chunk is written straight to a `.part` file and renamed at the end, so a
 * half-downloaded binary can never be mistaken for a working one by `locate()`.
 */
function setup(onLine = () => {}) {
  const dir = installDir();
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, EXE);
  const tmp = `${dest}.part`;

  return new Promise((resolve) => {
    let hops = 0;
    const follow = (url) => {
      if (++hops > 8) return finish({ ok: false, error: 'too many redirects' });
      onLine({ phase: 'download', line: `GET ${new URL(url).host}${new URL(url).pathname}` });
      const req = https.get(url, { headers: { 'User-Agent': 'cgc-download-manager' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return follow(new URL(res.headers.location, url).toString());
        }
        if (res.statusCode !== 200) {
          res.resume();
          return finish({ ok: false, error: `HTTP ${res.statusCode} while downloading yt-dlp` });
        }
        const total = Number(res.headers['content-length']) || 0;
        let got = 0;
        let lastPct = -1;
        const out = fs.createWriteStream(tmp);
        res.on('data', (chunk) => {
          got += chunk.length;
          const pct = total ? Math.floor((got / total) * 100) : 0;
          if (pct !== lastPct) {
            lastPct = pct;
            onLine({ phase: 'download', percent: pct, received: got, total });
          }
        });
        res.pipe(out);
        out.on('error', (err) => finish({ ok: false, error: err.message }));
        out.on('finish', () => {
          out.close(() => {
            try {
              fs.renameSync(tmp, dest);
              if (process.platform !== 'win32') fs.chmodSync(dest, 0o755);
              finish({ ok: true, path: dest });
            } catch (err) {
              finish({ ok: false, error: err.message });
            }
          });
        });
      });
      req.on('error', (err) => finish({ ok: false, error: err.message }));
      req.setTimeout(60000, () => req.destroy(new Error('timed out reaching github.com')));
    };

    const finish = (result) => {
      try {
        if (!result.ok && fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        /* nothing to clean */
      }
      resolve(result);
    };

    follow(DOWNLOAD_URL);
  });
}

/** Run yt-dlp and collect stdout; stderr is kept for the error message. */
function run(bin, args, { timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } },
      (err, stdout, stderr) => resolve({ ok: !err, stdout: stdout || '', stderr: stderr || (err ? err.message : ''), code: err?.code ?? 0 }),
    );
  });
}

/** The one-line reason yt-dlp gave, with the noise removed. */
function firstReason(stderr) {
  const line = String(stderr || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^error/i.test(l) || /sign in|private|age|unavailable|geo|removed/i.test(l));
  return (line || 'yt-dlp failed').replace(/^ERROR:\s*/i, '').slice(0, 400);
}

/**
 * Resolve a page. `--no-playlist` keeps a video inside a playlist a single
 * video, which is what someone pasting one link expects.
 */
async function resolve(url) {
  const found = locate();
  if (!found.path) {
    return {
      ok: false,
      error: 'yt-dlp is not installed yet',
      needsSetup: true,
      hint: 'Use “Set up automatically” — it downloads yt-dlp into this app’s folder. No admin rights needed.',
    };
  }
  const result = await run(found.path, ['-J', '--no-warnings', '--no-playlist', '--no-progress', '--socket-timeout', '15', '--no-check-certificates', url], {
    timeout: 90000,
  });
  if (!result.ok) {
    const reason = firstReason(result.stderr);
    return {
      ok: false,
      error: reason,
      hint: /sign in|login|private|age/i.test(reason)
        ? 'That video needs a signed-in session. yt-dlp can reuse your browser cookies (Settings → cookies from browser).'
        : /429|too many/i.test(reason)
          ? 'YouTube is rate-limiting this network. Wait a few minutes, or sign in with cookies.'
          : '',
    };
  }
  let info;
  try {
    info = JSON.parse(result.stdout);
  } catch {
    return { ok: false, error: 'The extractor returned something that is not JSON.' };
  }
  return {
    ok: true,
    title: info.title || '',
    duration: Number(info.duration) || 0,
    thumbnail: info.thumbnail || '',
    pageUrl: info.webpage_url || url,
    extractor: info.extractor_key || info.extractor || '',
    // The renderer turns this into offers, so the labelling logic lives in one
    // place (src/lib/mediaJobs.js) and the tests there cover it.
    formats: Array.isArray(info.formats) ? info.formats : [],
    url: info.url || '',
    ext: info.ext || '',
    format_id: info.format_id || '',
    format_note: info.format_note || '',
    filesize: info.filesize || info.filesize_approx || 0,
  };
}

const running = new Map();

/**
 * Download one media job.
 *
 * Progress comes from `--newline --progress-template`, which is stable machine
 * output; the human progress bar would have to be parsed with a regex that
 * changes between yt-dlp releases.
 *
 * The output template asks for `<title> [<id>].<ext>` in Downloads, never
 * overwriting an existing file. For a muxed offer (`bv*+ba`), yt-dlp needs
 * ffmpeg; if ffmpeg is missing the format string is degraded to the best
 * progressive stream and the user is told, rather than the job dying with
 * "ffmpeg not found".
 */
function start({ id, url, format = 'bv*+ba/b', title = '', onEvent }) {
  const found = locate();
  if (!found.path) {
    return { ok: false, error: 'yt-dlp is not installed', message: 'Install the extractor first (Set up automatically).' };
  }
  if (running.has(id)) return { ok: false, error: 'already running' };

  const fm = findFfmpeg();
  // `+` in a yt-dlp format string means two streams to mux, which needs ffmpeg.
  const wantsMux = format.includes('+');
  let chosen = format;
  let degraded = '';
  if (wantsMux && !fm.path) {
    // "best" (b) is the best single progressive stream: lower quality, but it
    // plays without muxing. Saying so beats dying with "ffmpeg not found".
    chosen = 'b';
    degraded = 'ffmpeg is not installed, so the separate audio track cannot be merged — the best ready-to-play stream is used instead.';
  }

  const dir = process.env.CGC_DOWNLOAD_DIR || appPath('downloads') || path.join(os.homedir(), 'Downloads');
  fs.mkdirSync(dir, { recursive: true });

  const safeTitle = String(title || '').replace(/[\u0000-\u001f]/g, '').slice(0, 40);
  const outTemplate = path.join(dir, '%(title).150B [%(id)s].%(ext)s');

  const args = [
    '--newline',
    '--no-playlist',
    '--no-warnings',
    '--no-check-certificates',
    '--retries',
    '10',
    '--fragment-retries',
    '10',
    '--progress-template',
    'cgc|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
    '-f',
    chosen,
    '-o',
    outTemplate,
    '--print',
    'after_move:cgc-done|%(filepath)s',
  ];
  if (fm.path) args.push('--ffmpeg-location', path.dirname(fm.path));
  // Reuse the browser's YouTube cookies when the user asked for it; many videos
  // now demand a signed-in session. Opt-in, because it reads a local database.
  if (process.env.CGC_YTDLP_COOKIES) args.push('--cookies-from-browser', process.env.CGC_YTDLP_COOKIES);
  args.push(url);

  const child = spawn(found.path, args, { windowsHide: true, env: { ...process.env, LC_ALL: 'C' } });
  running.set(id, child);

  let received = 0;
  let total = 0;
  let speed = 0;
  let filePath = '';
  const stderrTail = [];

  const parse = (line) => {
    if (line.startsWith('cgc|')) {
      const [, status, got, tot, est, spd, eta] = line.split('|');
      received = Number(got) || 0;
      total = Number(tot) || Number(est) || 0;
      speed = Number(spd) || 0;
      const percent = total ? Math.min(100, (received / total) * 100) : 0;
      onEvent({ id, phase: status === 'finished' ? 'merging' : 'downloading', received, total, speed, eta: Number(eta) || 0, percent });
      return;
    }
    if (line.startsWith('cgc-done|')) {
      filePath = line.slice('cgc-done|'.length);
      return;
    }
    // Keep the tail only: enough to explain a failure, not the whole log.
    stderrTail.push(line);
    if (stderrTail.length > 40) stderrTail.shift();
    if (/^\[download\]\s+Destination/.test(line)) onEvent({ id, phase: 'starting' });
    if (/^\[Merger\]/.test(line) || /^\[ExtractAudio\]/.test(line)) onEvent({ id, phase: 'merging' });
  };

  const std = (data) => {
    for (const raw of String(data).split(/\r?\n/)) {
      const line = raw.trim();
      if (line) parse(line);
    }
  };
  child.stdout.on('data', std);
  child.stderr.on('data', std);

  const done = new Promise((resolve) => {
    child.on('error', (err) => {
      running.delete(id);
      onEvent({ id, phase: 'error', message: err.message });
      resolve({ ok: false, error: err.message });
    });
    child.on('close', (code) => {
      running.delete(id);
      if (code === 0) {
        onEvent({ id, phase: 'done', path: filePath, received, total: total || received });
        resolve({ ok: true, path: filePath, title: safeTitle || filePath });
        return;
      }
      const reason = firstReason(stderrTail.join('\n')) || `yt-dlp exited with code ${code}`;
      onEvent({ id, phase: 'error', message: reason });
      resolve({ ok: false, error: reason });
    });
  });

  // Let the caller cancel from the UI.
  const cancel = () => {
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  };

  return { ok: true, done, cancel, degraded, format: chosen, dir };
}

function cancel(id) {
  const child = running.get(id);
  if (!child) return false;
  try {
    child.kill();
  } catch {
    return false;
  }
  return true;
}

/**
 * yt-dlp's own self-update. Worth exposing: YouTube changes its player often
 * enough that a year-old extractor stops working, and "update" should not mean
 * "reinstall the app".
 */
async function update() {
  const found = locate();
  if (!found.path) return { ok: false, error: 'yt-dlp is not installed' };
  const result = await run(found.path, ['-U'], { timeout: 120000 });
  return {
    ok: result.ok,
    output: (result.stdout || result.stderr).trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 300),
  };
}

module.exports = { probe, setup, resolve, start, cancel, update, locate, installDir, DOWNLOAD_URL };
