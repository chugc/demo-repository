/**
 * Media jobs — YouTube / Facebook / Instagram / TikTok downloads.
 *
 * The rule this module exists to enforce: **a browser tab cannot download these
 * itself.** The URLs are signed, protected by a `po-token`, and CORS forbids the
 * fetch. The app used to say so in a help dialog; that is not a downloader, and
 * "YouTube-এর ভিডিও ডাউনলোড করে না" was a fair complaint.
 *
 * What actually works is a real extractor running on the user's own machine, and
 * that is now part of the app instead of a second terminal window:
 *
 *   • **inside the Windows/native app** — `electron/media.cjs` spawns the user's
 *     `yt-dlp` (it can auto-install it), resolves the page, and *downloads and
 *     muxes the file* to the Downloads folder. Metadata only goes back to the
 *     renderer, so a large file never crosses IPC.
 *   • **in the browser build** — the same contract over the optional local
 *     bridge (`npm run bridge`), which runs the same yt-dlp code.
 *
 * Either way the renderer gets `{ ok, title, formats:[{url, ext, quality, …}] }`
 * and queues a normal task; nothing about the download engine is special-cased.
 */

/** Where the browser build looks for the bridge. The native app ignores this. */
export const BRIDGE_URL = 'http://127.0.0.1:8790';

/**
 * One port for the desktop side. The extension has always posted to
 * `127.0.0.1:8787` while the bridge listened on 8790, so the "desktop app is
 * running" path could never succeed — it silently fell back to opening a web
 * page. Both sides now read this value, and `scripts/bridge.mjs` listens on it.
 */
export const AGENT_PORT = 8787;

const YT_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;
const SOCIAL_HOSTS = /(^|\.)(facebook\.com|fb\.watch|fb\.me|instagram\.com|tiktok\.com|vimeo\.com|twitter\.com|x\.com|dailymotion\.com|reddit\.com)$/i;

/**
 * Sites that need a real extractor. Kept in one place so the link detector and
 * the new-download dialog agree — a YouTube URL used to reach the plain HTTP
 * engine and fail with a CORS error that explained nothing.
 */
export function isPlatformUrl(url) {
  try {
    const host = new URL(url).hostname;
    return YT_HOSTS.test(host) || SOCIAL_HOSTS.test(host);
  } catch {
    return false;
  }
}

export function isYouTube(url) {
  try {
    return YT_HOSTS.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** `…/watch?v=ID`, `youtu.be/ID`, `/shorts/ID`, `/embed/ID` → ID */
export function youtubeId(url) {
  try {
    const u = new URL(url);
    if (/youtu\.be$/i.test(u.hostname)) return u.pathname.slice(1).split('/')[0] || '';
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    const m = u.pathname.match(/\/(shorts|embed|live|v)\/([A-Za-z0-9_-]{6,})/);
    return m ? m[2] : '';
  } catch {
    return '';
  }
}

/** `{kbps}` and bytes → the two numbers the UI shows side by side. */
function parseNote(f) {
  const note = String(f.format_note || '').toLowerCase();
  const kbps = /(\d{2,4})\s*kbps|(\d{2,4})k\b/.exec(note);
  return kbps ? Number(kbps[1] || kbps[2]) : 0;
}

/**
 * Turn yt-dlp's format list into the offers a user can choose between.
 *
 * The important bit is **what is offered first**: yt-dlp's progressive formats
 * for YouTube stop at 720p (`format 22`); 1080p and above exist only as separate
 * video-only and audio-only streams that have to be muxed. A downloader that
 * silently lists only the video-only stream gives the user a silent video, and
 * one that lists only progressive formats hides 1080p. So the first offer is the
 * *whole video* — `bv*+ba` muxed by yt-dlp — and the individual streams come
 * after, labelled. That also keeps 100-part range downloading available, because
 * the final muxed file is fetched with the same engine when it is a plain URL.
 */
export function offersFrom(info, { max = 8 } = {}) {
  const formats = Array.isArray(info?.formats) ? info.formats : [];
  const offers = [];
  const seen = new Set();
  const sizeOf = (f) => Number(f.filesize || f.filesize_approx) || 0;
  const hasVideo = (f) => f.vcodec && f.vcodec !== 'none';
  const hasAudio = (f) => f.acodec && f.acodec !== 'none';

  // Progressive (video+audio in one file) — the only ones the plain engine can
  // fetch directly, so they stay first among the individual streams.
  const progressive = formats
    .filter((f) => hasVideo(f) && hasAudio(f))
    .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));
  const videoOnly = formats.filter((f) => hasVideo(f) && !hasAudio(f)).sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));
  const audioOnly = formats.filter((f) => !hasVideo(f) && hasAudio(f)).sort((a, b) => parseNote(b) - parseNote(a));

  const push = (offer) => {
    const key = offer.format || offer.url;
    if (!key || seen.has(key)) return;
    // A single-format answer from yt-dlp has no `formats` list to compare with.
    seen.add(key);
    offers.push(offer);
  };

  // The headline offer: best video + best audio, muxed by the extractor.
  const bestHeight = videoOnly[0]?.height || progressive[0]?.height || 0;
  if (bestHeight || videoOnly.length || progressive.length) {
    push({
      kind: 'video',
      label: bestHeight ? `Best video · ${bestHeight}p (merged)` : 'Best video (merged)',
      quality: bestHeight ? `${bestHeight}p` : 'best',
      ext: 'mp4',
      format: 'bv*+ba/b',
      muxed: true,
      size: sizeOf(progressive[0]) || sizeOf(videoOnly[0]) + sizeOf(audioOnly[0]),
      url: info?.url || '',
    });
  }

  progressive.forEach((f) =>
    push({
      kind: 'video',
      label: `${f.height || '?'}p · ${f.ext || 'mp4'} · ready to play`,
      quality: `${f.height || ''}p`,
      ext: f.ext || 'mp4',
      format: f.format_id,
      muxed: false,
      size: sizeOf(f),
      url: f.url || '',
      fps: Number(f.fps) || 0,
    }),
  );

  videoOnly.slice(0, 4).forEach((f) =>
    push({
      kind: 'video',
      label: `${f.height || '?'}p video only · ${f.ext || 'mp4'} · add audio`,
      quality: `${f.height || ''}p`,
      ext: f.ext || 'mp4',
      format: f.format_id,
      muxed: false,
      videoOnly: true,
      size: sizeOf(f),
      url: f.url || '',
    }),
  );

  audioOnly.slice(0, 3).forEach((f) =>
    push({
      kind: 'audio',
      label: `Audio · ${parseNote(f) ? `${parseNote(f)} kbps` : f.format_note || f.ext || 'm4a'}`,
      quality: 'audio',
      ext: f.ext || 'm4a',
      format: f.format_id,
      muxed: false,
      size: sizeOf(f),
      url: f.url || '',
    }),
  );

  // Non-YouTube sites often hand back one direct URL and no format list at all.
  if (!offers.length && info?.url) {
    push({
      kind: 'video',
      label: `${info.ext || 'mp4'} · ${info.format_note || 'direct'}`,
      quality: info.format_note || 'best',
      ext: info.ext || 'mp4',
      format: info.format_id || 'direct',
      muxed: false,
      size: Number(info.filesize || info.filesize_approx) || 0,
      url: info.url,
    });
  }

  return offers.slice(0, max);
}

/** Runtime facts the UI needs to give honest advice. */
export async function mediaRuntime() {
  const native = globalThis.window?.cgc;
  if (native?.mediaProbe) {
    try {
      const probe = await native.mediaProbe();
      return { mode: 'native', ...probe, ready: !!probe?.ytdlp };
    } catch (err) {
      return { mode: 'native', ready: false, error: err.message };
    }
  }
  try {
    const res = await fetch(`${BRIDGE_URL}/health`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return { mode: 'bridge', ready: !!data.ok, version: data.version || '', backend: data.backend || 'yt-dlp', installable: false };
  } catch {
    return { mode: 'none', ready: false };
  }
}

/** Install yt-dlp on this machine (native app only). Returns a progress stream. */
export async function installExtractor(onLine) {
  const native = globalThis.window?.cgc;
  if (!native?.mediaSetup) return { ok: false, error: 'not-available' };
  return native.mediaSetup(onLine);
}

/**
 * Resolve a page into downloadable options.
 *
 * Native app → `cgc:media-resolve` (returns the same shape the bridge does).
 * Browser    → POST to the bridge.
 */
export async function resolveMedia(url, { bridgeUrl = BRIDGE_URL } = {}) {
  if (!/^https?:\/\//i.test(url || '')) return { ok: false, error: 'not-http', message: 'A valid http(s) link is required.' };
  const native = globalThis.window?.cgc;
  if (native?.mediaResolve) {
    try {
      const data = await native.mediaResolve(url);
      return normalise(data, url, 'app');
    } catch (err) {
      return { ok: false, error: 'native', message: err.message || String(err) };
    }
  }
  try {
    const res = await fetch(`${bridgeUrl}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    return normalise(data, url, 'bridge');
  } catch (err) {
    return {
      ok: false,
      error: 'no-bridge',
      needsSetup: true,
      message:
        'This browser build cannot extract video by itself — start the local bridge (npm run bridge) ' +
        'with yt-dlp installed, or use the Windows app, which has yt-dlp built in.',
      detail: err.message,
    };
  }
}

function normalise(data, url, via) {
  if (!data || data.ok === false) {
    return {
      ok: false,
      error: data?.error || 'failed',
      message: data?.error || 'The extractor could not read that page.',
      hint: data?.hint || '',
      preview: data?.preview,
      via,
    };
  }
  const offers = Array.isArray(data.offers) && data.offers.length ? data.offers : offersFrom(data);
  return {
    ok: true,
    via,
    url,
    title: data.title || '',
    duration: Number(data.duration) || 0,
    thumbnail: data.thumbnail || '',
    pageUrl: data.pageUrl || url,
    offers,
  };
}

/**
 * Start a media download.
 *
 * Native: hand it to the main process, which runs yt-dlp and reports progress
 * through `onEvent` (`{ id, phase, percent, received, total, speed }`). The file
 * lands in Downloads already muxed.
 *
 * Bridge: it only resolves metadata, so the caller queues the chosen *direct*
 * offer through the normal download engine instead.
 */
export async function startMediaJob({ url, format, title = '', parts = 8, onEvent }) {
  const native = globalThis.window?.cgc;
  if (!native?.mediaStart) return { ok: false, error: 'no-native', message: 'The browser build downloads via the link below.' };
  const id = `mj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  let unsubscribe = null;
  if (onEvent && native.onMediaJob) {
    unsubscribe = native.onMediaJob((event) => {
      if (event && event.id === id) onEvent(event);
    });
  }
  try {
    const started = await native.mediaStart({ id, url, format, title, parts });
    if (!started?.ok) {
      unsubscribe?.();
      return { ok: false, error: started?.error || 'could not start', message: started?.message || started?.error };
    }
    return {
      ok: true,
      id,
      done: started.done.then((final) => {
        unsubscribe?.();
        return final;
      }),
    };
  } catch (err) {
    unsubscribe?.();
    return { ok: false, error: 'ipc', message: err.message };
  }
}

/** Human file size, shared by the resolver UI. */
export function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** `1:02:05` (never `01:…`, which reads like a clock). */
export function humanDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (!s) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  // Hours are not zero-padded (YouTube shows 1:02:05, not 01:02:05).
  return [h, m, sec].filter((_, i) => h || i > 0).map((v, i) => (i === 0 ? String(v) : String(v).padStart(2, '0'))).join(':');
}
