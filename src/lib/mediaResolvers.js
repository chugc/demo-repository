/**
 * YouTube / Facebook / Instagram resolution.
 *
 * A web page cannot extract these links by itself: the media is behind signed
 * URLs, po-tokens, sometimes DRM, and CORS blocks the result anyway. So the app
 * does not pretend — it talks to a resolver you control, in this order:
 *
 *   1. **local bridge** (`node scripts/bridge.mjs`) — yt-dlp on your own machine.
 *      Nothing leaves the computer, and it works for Facebook too.
 *   2. **your own cobalt instance** — one Docker command, `POST /` with
 *      `{url, videoQuality}`; set the URL (and optionally an API key) in Settings.
 *
 * What is deliberately *not* offered: somebody else's public API. cobalt's hosted
 * API is bot-protected and its documentation asks that it not be used by third
 * parties, and the ad-heavy "free downloader" sites return junk that breaks
 * weekly. A resolver you own is the only thing that keeps working.
 *
 * YouTube's own oEmbed endpoint *is* public and stable, so it is used for the
 * title/thumbnail preview before any resolver is involved.
 */

export const BRIDGE_URL = 'http://127.0.0.1:8790';

export const RESOLVERS = [
  {
    id: 'bridge',
    label: 'Local bridge (yt-dlp)',
    needs: 'node scripts/bridge.mjs + yt-dlp installed',
    selfHosted: true,
    why: 'Runs on your machine, no third party sees the video, works for YouTube and Facebook.',
  },
  {
    id: 'cobalt',
    label: 'Your cobalt instance',
    needs: 'docker run ghcr.io/imputnet/cobalt + its URL in Settings',
    selfHosted: true,
    why: "cobalt's public API is bot-protected and not for third-party apps; your own instance is.",
  },
  {
    id: 'oembed',
    label: 'YouTube oEmbed (title only)',
    needs: 'nothing',
    selfHosted: false,
    why: 'Public and stable, but it only reports the title and thumbnail — no media URL.',
  },
];

const YT_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;
const FB_HOSTS = /(^|\.)(facebook\.com|fb\.watch|fb\.me)$/i;

export function isPlatformUrl(url) {
  try {
    const host = new URL(url).hostname;
    return YT_HOSTS.test(host) || FB_HOSTS.test(host);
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

async function fetchJson(fetchImpl, url, init) {
  const res = await fetchImpl(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Title + thumbnail with no service at all. */
export async function oembedPreview(url, fetchImpl = fetch) {
  const id = youtubeId(url);
  if (!id) return null;
  try {
    const data = await fetchJson(
      fetchImpl,
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
    );
    return { title: data.title || '', thumbnail: data.thumbnail_url || '', author: data.author_name || '' };
  } catch {
    return null;
  }
}

/** Is the local bridge alive, and what backend does it have? */
export async function bridgeHealth({ fetchImpl = fetch, url = BRIDGE_URL } = {}) {
  try {
    const data = await fetchJson(fetchImpl, `${url}/health`);
    return { ok: !!data.ok, backend: data.backend || '', version: data.version || '', url };
  } catch {
    return { ok: false, backend: '', version: '', url };
  }
}

/**
 * cobalt answers with `{status:"tunnel"|"redirect", url}` for a file, a `picker`
 * array when it needs a sidecar/format decision, or `{status:"error"}`.
 */
export function interpretCobalt(data, requestedQuality = '1080') {
  if (!data) return { ok: false, error: 'empty answer from cobalt' };
  if (data.status === 'error') {
    const code = data.error?.code || 'unknown';
    const friendly =
      code === 'service.unsupported'
        ? 'That service is unsupported by this cobalt instance (it may have been disabled).'
        : code === 'error.api.link.invalid'
          ? 'cobalt could not read that link.'
          : `cobalt refused the request (${code}).`;
    return { ok: false, error: friendly };
  }
  if (Array.isArray(data.picker)) {
    const first = data.picker.find((p) => p.type === 'video') || data.picker[0];
    if (first?.url) {
      return {
        ok: true,
        formats: [{ url: first.url, ext: 'mp4', kind: 'video', quality: `${requestedQuality}p`, size: 0, label: 'cobalt picker' }],
        title: '',
      };
    }
    return { ok: false, error: 'cobalt asked for a choice this app cannot make (audio track picker).' };
  }
  if (typeof data.url === 'string' && data.url) {
    const audio = data.status === 'redirect' && /\.(mp3|m4a|opus|ogg)(\?|$)/i.test(data.filename || data.url);
    return {
      ok: true,
      title: (data.filename || '').replace(/\.[^.]+$/, ''),
      formats: [
        {
          url: data.url,
          ext: audio ? 'mp3' : 'mp4',
          kind: audio ? 'audio' : 'video',
          quality: audio ? 'audio' : `${requestedQuality}p`,
          size: 0,
          label: 'cobalt',
        },
      ],
    };
  }
  return { ok: false, error: 'cobalt returned no URL' };
}

/**
 * The whole flow: try the bridge, then the configured cobalt instance.
 * `config` is `{ cobaltUrl, cobaltKey, quality, bridgeUrl }` from Settings.
 * Returns `{ ok, via, title, thumbnail, formats[] }` — formats feed the normal
 * download engine, so no special cases downstream.
 */
export async function resolveMedia(url, { config = {}, fetchImpl = fetch } = {}) {
  if (!/^https?:\/\//i.test(url || '')) return { ok: false, error: 'That is not an http(s) link.' };
  const quality = String(config.quality || '1080').replace(/p$/, '');
  const tried = [];

  // 1) local bridge
  const bridgeUrl = config.bridgeUrl || BRIDGE_URL;
  const health = await bridgeHealth({ fetchImpl, url: bridgeUrl });
  if (health.ok) {
    try {
      const data = await fetchJson(fetchImpl, `${bridgeUrl}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      if (data.ok && Array.isArray(data.formats) && data.formats.length) {
        return {
          ok: true,
          via: 'local bridge',
          title: data.title || '',
          duration: data.duration || 0,
          thumbnail: data.thumbnail || '',
          formats: data.formats,
          resolver: 'bridge',
        };
      }
      tried.push(`bridge: ${data.error || 'no formats'}`);
    } catch (err) {
      tried.push(`bridge: ${err.message}`);
    }
  } else {
    tried.push('bridge: not running');
  }

  // 2) your own cobalt instance
  if (config.cobaltUrl) {
    try {
      const data = await fetchJson(fetchImpl, config.cobaltUrl.replace(/\/$/, '') + '/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(config.cobaltKey ? { Authorization: `Api-Key ${config.cobaltKey}` } : {}),
        },
        body: JSON.stringify({ url, videoQuality: quality, downloadMode: 'auto' }),
      });
      const parsed = interpretCobalt(data, quality);
      if (parsed.ok) {
        return {
          ok: true,
          via: 'your cobalt instance',
          title: parsed.title || '',
          thumbnail: '',
          formats: parsed.formats,
          resolver: 'cobalt',
        };
      }
      tried.push(`cobalt: ${parsed.error}`);
    } catch (err) {
      tried.push(`cobalt: ${err.message}`);
    }
  } else {
    tried.push('cobalt: no instance configured');
  }

  // 3) nothing worked — say exactly what to do, with the public preview if any
  const preview = await oembedPreview(url, fetchImpl).catch(() => null);
  return {
    ok: false,
    needsSetup: true,
    preview,
    error:
      `${url.includes('facebook') ? 'Facebook' : 'This site'} needs a resolver: ${tried.join(' · ')}. ` +
      'Start the local bridge (`npm run bridge`) with yt-dlp installed, or put your cobalt instance URL in Settings → Link detector.',
    tried,
  };
}
