/**
 * Link detector — turn a page URL into the download links it hides.
 *
 * Two levels, because a browser is not allowed to read other origins directly:
 *
 *   1. **Direct file URL** → nothing to detect, it is already the download.
 *   2. **Anything else** → fetch the HTML through a reader/resolver service and
 *      scrape `href`, `<video>/<audio>/<source>`, `data-*` attributes, JSON-LD
 *      `contentUrl`, OpenGraph `og:video` and raw absolute URLs.
 *
 * Services are tried in order and the first answer wins; each can be disabled in
 * Settings, and the list is data, not code, so adding one is a one-line change.
 * These are third-party public endpoints — the app never sends anything except
 * the URL you typed, and the result is shown before anything is queued.
 */

/** Reader/proxy endpoints that return the HTML of another page with CORS on. */
export const HTML_PROXIES = [
  {
    id: 'allorigins',
    label: 'AllOrigins',
    homepage: 'https://allorigins.win/',
    // returns JSON: { contents: "<html>…" }
    build: (url) => `https://api.allorigins.win/get?url=${encodeURIComponent(url)}`,
    parse: (text) => {
      try {
        const data = JSON.parse(text);
        return data?.contents || '';
      } catch {
        return '';
      }
    },
  },
  {
    id: 'corsproxy',
    label: 'corsproxy.io',
    homepage: 'https://corsproxy.io/',
    build: (url) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
    parse: (text) => text,
  },
  {
    id: 'codetabs',
    label: 'CodeTabs proxy',
    homepage: 'https://codetabs.com/cors-proxy/cors-proxy.html',
    build: (url) => `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(url)}`,
    parse: (text) => text,
  },
  {
    id: 'r.jina.ai',
    label: 'Jina Reader',
    homepage: 'https://jina.ai/reader/',
    build: (url) => `https://r.jina.ai/${url}`,
    parse: (text) => text,
    // the reader returns markdown by default; ask for the raw HTML
    headers: { 'x-respond-with': 'html' },
  },
];

const DOWNLOADABLE = /\.(mp4|m4v|webm|mkv|mov|ts|mp3|m4a|aac|ogg|opus|flac|wav|m3u8|mpd|zip|rar|7z|tar|gz|bz2|xz|iso|pdf|epub|apk|exe|msi|dmg|deb|rpm|appimage|bin|dat|img|torrent|jpg|jpeg|png|webp|avif|gif|svg|srt|vtt|csv|json|docx?|xlsx?|pptx?|ttf|otf|woff2?)(\?|#|$)/i;

/** The attribute soup a page can hide a media/file URL in. */
const ATTRS = ['href', 'src', 'data-src', 'data-href', 'data-url', 'data-file', 'data-download', 'data-video', 'data-audio', 'data-original', 'content'];

export function isDirectFile(url) {
  try {
    const u = new URL(url);
    return DOWNLOADABLE.test(u.pathname);
  } catch {
    return false;
  }
}

/** Absolute-ise, drop junk, de-duplicate, keep page order. */
export function normalise(base, raw) {
  if (!raw) return '';
  const trimmed = String(raw).trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed || /^(javascript|mailto|tel|about|chrome):/i.test(trimmed)) return '';
  if (trimmed.startsWith('#')) return '';
  try {
    const abs = new URL(trimmed, base);
    if (!/^https?:$/i.test(abs.protocol)) return '';
    return abs.toString();
  } catch {
    return '';
  }
}

/**
 * Pull every plausible download link out of an HTML string.
 * Pure string work (no DOM) so it runs in Node tests and in a worker alike.
 */
export function extractLinks(html, pageUrl) {
  if (!html) return [];
  const found = [];
  const push = (raw, source) => {
    const abs = normalise(pageUrl, raw);
    if (!abs || !DOWNLOADABLE.test(abs)) return;
    found.push({ url: abs, source });
  };

  // <a href>, <img src>, <video src>, <source src>, …
  const tagRe = /<(a|img|video|audio|source|track|embed|iframe|link)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const attrs = m[2];
    for (const attr of ATTRS) {
      const re = new RegExp(`${attr}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
      const hit = re.exec(attrs);
      if (hit) push(hit[2] ?? hit[3] ?? hit[4], `<${m[1].toLowerCase()} ${attr}>`);
    }
    // <video><source srcset="…">, srcset lists
    const srcset = /srcset\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
    if (srcset) {
      for (const part of (srcset[2] ?? srcset[3] ?? '').split(',')) push(part.trim().split(/\s+/)[0], 'srcset');
    }
  }

  // JSON-LD and embedded player configs: "contentUrl": "…", "file": "…"
  const jsonRe = /"(contentUrl|contentURL|file|url|src|downloadUrl|hls|dash|stream_url)"\s*:\s*"([^"]+)"/gi;
  while ((m = jsonRe.exec(html))) {
    const value = m[2].replace(/\\\//g, '/');
    // JSON escapes: only trust it when it looks like a file URL
    if (DOWNLOADABLE.test(value)) push(value, `json:${m[1]}`);
  }

  // Any absolute URL in the source that points at a real file.
  const absRe = /(?:https?:)?\/\/[^\s"'<>\\)]+/gi;
  while ((m = absRe.exec(html))) {
    const value = m[0].startsWith('//') ? `https:${m[0]}` : m[0];
    if (!DOWNLOADABLE.test(value)) continue;
    const abs = normalise(pageUrl, value.replace(/&amp;/g, '&'));
    if (abs) found.push({ url: abs, source: 'page source' });
  }

  // OpenGraph / Twitter cards (meta content=…)
  const metaRe = /<meta[^>]+(?:property|name)\s*=\s*["'](og:video|og:audio|og:image|twitter:player:stream|twitter:image)["'][^>]*>/gi;
  while ((m = metaRe.exec(html))) {
    const content = /content\s*=\s*("([^"]*)"|'([^']*)')/i.exec(m[0]);
    if (content) push(content[2] ?? content[3], m[1]);
  }

  // De-duplicate, keep first occurrence (page order = usually best first).
  const seen = new Set();
  const out = [];
  for (const item of found) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
  }
  return out;
}

/** Fetch `pageUrl` through the first proxy that answers. */
export async function fetchPageHtml(pageUrl, { proxies = HTML_PROXIES, timeoutMs = 15000, fetchImpl } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));
  const errors = [];
  for (const proxy of proxies) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(proxy.build(pageUrl), {
        signal: controller.signal,
        headers: proxy.headers || {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const html = proxy.parse(text);
      if (!html || html.length < 60) throw new Error('empty response');
      return { ok: true, html, via: proxy.label };
    } catch (err) {
      errors.push(`${proxy.label}: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, error: errors.join(' · ') || 'no service answered', errors };
}

/**
 * The whole detector: from a URL the user pasted to a list of links.
 * A direct file short-circuits — no service is contacted at all.
 */
export async function detectLinks(pageUrl, { proxies, fetchImpl } = {}) {
  const clean = normalise(pageUrl, pageUrl);
  if (!clean) return { ok: false, error: 'That does not look like an http(s) link.', links: [] };
  if (isDirectFile(clean)) {
    return { ok: true, direct: true, links: [{ url: clean, source: 'direct file' }], via: 'none' };
  }
  const page = await fetchPageHtml(clean, { proxies, fetchImpl });
  if (!page.ok) {
    return {
      ok: false,
      error: `No link service could read that page (${page.error}). Try the direct file URL, or use the extension on the page.`,
      links: [],
    };
  }
  const links = extractLinks(page.html, clean);
  return {
    ok: true,
    direct: false,
    via: page.via,
    links,
    message: links.length ? '' : 'The page was read, but it contains no direct file links (a player may load them with JavaScript).',
  };
}
