/**
 * CGC Download Manager — media scraping.
 *
 * Shared by the content script and the popup (Chrome MV3 service workers have no
 * DOM, so this file must not touch `document` at load time). Two sources:
 *
 *   1. the DOM — <video src>, <source>, <audio>, <img data-src>, CSS background
 *      images, and anything that looks like a media URL in the page source;
 *   2. performance entries — every network request the page made, which is how
 *      you catch a stream (m3u8/mpd) that never got a <video src>.
 *
 * The point is to keep *every* quality of the same asset. A YouTube-style
 * player loads 360p/720p/1080p separately; they must show up as one card with
 * three quality buttons, not three unrelated rows.
 */

export const KIND_BY_EXT = {
  video: ['mp4', 'webm', 'mkv', 'mov', 'm4v', 'avi', 'mpd', 'm3u8', 'ts'],
  audio: ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac'],
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'svg'],
};

const ALL_EXTS = Object.entries(KIND_BY_EXT).flatMap(([kind, exts]) => exts.map((e) => [e, kind]));

/** `https://cdn/x/movie.720p.mp4?token=1` -> `{ ext: 'mp4', kind: 'video' }` */
export function classify(url) {
  let path = url;
  try {
    path = new URL(url, 'https://x/').pathname;
  } catch {
    /* keep the raw string */
  }
  const m = path.toLowerCase().match(/\.([a-z0-9]{2,5})(?:$|[?#])/);
  if (!m) return null;
  const hit = ALL_EXTS.find(([ext]) => ext === m[1]);
  return hit ? { ext: hit[0], kind: hit[1] } : null;
}

/** Strip tokens so the same asset with different signatures groups together. */
export function assetKey(url) {
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return url.split('?')[0];
  }
}

const QUALITY_TAGS = [
  [/\b(2160|4k|uhd)\b/i, '2160p'],
  [/\b(1440|qhd)\b/i, '1440p'],
  [/\b1080|fhd\b/i, '1080p'],
  [/\b720|hd\b/i, '720p'],
  [/\b480\b/i, '480p'],
  [/\b360\b/i, '360p'],
  [/\b240\b/i, '240p'],
  [/\b144\b/i, '144p'],
];

/**
 * Best-effort quality label. Tries, in order: an explicit 720p/1080p in the URL,
 * `height`/`width` attributes, then the file size (bigger file ⇒ likelier HD).
 */
export function qualityOf(url, meta = {}) {
  const probe = `${url} ${meta.label || ''}`;
  for (const [re, tag] of QUALITY_TAGS) if (re.test(probe)) return tag;
  const h = Number(meta.height) || Number(meta.videoHeight);
  if (h) {
    const near = [2160, 1440, 1080, 720, 480, 360, 240, 144].find((q) => Math.abs(q - h) <= q * 0.18);
    if (near) return `${near}p`;
  }
  if (meta.size) {
    const mb = meta.size / 1_048_576;
    if (mb > 400) return '1080p?';
    if (mb > 120) return '720p?';
    if (mb > 40) return '480p?';
  }
  return meta.kind === 'image' ? 'original' : 'unknown';
}

/** Sort keys: 4K first, unknown last — the popup shows best quality first. */
export function qualityRank(label) {
  const n = parseInt(String(label), 10);
  return Number.isFinite(n) ? n : -1;
}

/** Group a flat list of media hits into one card per asset. */
export function groupAssets(hits) {
  const byKey = new Map();
  for (const hit of hits) {
    if (!hit || !hit.url) continue;
    const kind = hit.kind || classify(hit.url)?.kind;
    if (!kind) continue;
    const key = `${kind}:${hit.assetKey || assetKey(hit.url)}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        key,
        kind,
        name: hit.name || nameFromUrl(hit.url),
        variants: [],
        poster: hit.poster || '',
        pageUrl: hit.pageUrl || '',
      });
    }
    const asset = byKey.get(key);
    if (!asset.poster && hit.poster) asset.poster = hit.poster;
    if (hit.pageUrl) asset.pageUrl = hit.pageUrl;
    const quality = hit.quality || qualityOf(hit.url, { ...hit, kind });
    if (!asset.variants.some((v) => v.url === hit.url)) {
      asset.variants.push({
        url: hit.url,
        quality,
        size: Number(hit.size) || 0,
        ext: classify(hit.url)?.ext || 'bin',
        label: hit.label || '',
      });
    }
  }
  for (const asset of byKey.values()) {
    asset.variants.sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality) || b.size - a.size);
    asset.best = asset.variants[0];
  }
  return [...byKey.values()].sort((a, b) => {
    const order = { video: 0, audio: 1, image: 2 };
    return order[a.kind] - order[b.kind] || a.name.localeCompare(b.name);
  });
}

export function nameFromUrl(url) {
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || 'media');
    return last.length > 60 ? `${last.slice(0, 57)}…` : last;
  } catch {
    return 'media';
  }
}

/**
 * Runs inside the page. Kept as a string so both the content script and the
 * popup can execute it with `chrome.scripting.executeScript({ func })`.
 */
export function scrapePage() {
  const out = [];
  const seen = new Set();
  const add = (url, meta = {}) => {
    if (!url || typeof url !== 'string') return;
    if (!/^(https?:|blob:|data:)/i.test(url)) return;
    if (url.startsWith('data:')) return; // inline icons, not downloads
    if (seen.has(url)) return;
    seen.add(url);
    out.push({ url, ...meta });
  };
  const absolute = (u) => {
    try {
      return new URL(u, location.href).toString();
    } catch {
      return '';
    }
  };

  // <video> / <audio>, including nested <source> children
  for (const el of document.querySelectorAll('video, audio')) {
    const kind = el.tagName === 'VIDEO' ? 'video' : 'audio';
    const poster = el.getAttribute('poster') ? absolute(el.getAttribute('poster')) : '';
    if (el.currentSrc || el.src) add(absolute(el.currentSrc || el.src), { kind, poster, height: el.videoHeight, width: el.videoWidth });
    for (const s of el.querySelectorAll('source')) {
      add(absolute(s.src || s.getAttribute('src')), {
        kind,
        poster,
        label: s.getAttribute('label') || s.getAttribute('data-quality') || s.getAttribute('size') || '',
        height: s.getAttribute('height'),
      });
    }
  }

  // images, lazy-loaded ones included
  for (const img of document.querySelectorAll('img')) {
    add(absolute(img.currentSrc || img.src || img.getAttribute('data-src') || img.getAttribute('data-original')), {
      kind: 'image',
      label: img.getAttribute('alt') || '',
      width: img.naturalWidth,
      height: img.naturalHeight,
    });
    const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset');
    if (srcset) {
      for (const part of srcset.split(',')) {
        const [u, size] = part.trim().split(/\s+/);
        if (u) add(absolute(u), { kind: 'image', label: size || '', width: (size || '').replace(/w$/, '') });
      }
    }
  }

  // CSS backgrounds (hero videos are often a background-image)
  for (const el of document.querySelectorAll('div, section, header, main')) {
    const bg = getComputedStyle(el).backgroundImage;
    const m = bg && bg.match(/url\(["']?(.*?)["']?\)/);
    if (m && m[1]) add(absolute(m[1]), { kind: 'image' });
  }

  // network log: catches HLS/DASH manifests that never get a src attribute
  try {
    for (const entry of performance.getEntriesByType('resource')) {
      const url = entry.name;
      if (!/\.(mp4|webm|mkv|mov|m3u8|mpd|mp3|m4a|aac|ogg|opus|flac|jpg|jpeg|png|webp|avif)(\?|$)/i.test(url)) continue;
      add(url, { size: Math.round(entry.transferSize || entry.encodedBodySize || 0) });
    }
  } catch {
    /* older browsers */
  }

  // embeds that will only reveal their media in their own frame
  const frames = [...document.querySelectorAll('iframe')]
    .map((f) => absolute(f.src))
    .filter((u) => u && !/^about:/.test(u))
    .slice(0, 12);

  return { pageUrl: location.href, pageTitle: document.title, hits: out, frames };
}

/**
 * Classic-script bridge.
 *
 * Chrome content scripts cannot be ES modules, so `content.js` (injected from the
 * manifest) would otherwise see nothing. Everything above stays importable for
 * the Node test, and this block makes it reachable from a plain <script>.
 */
if (typeof window !== 'undefined') window.CGCMedia = { scrapePage, groupAssets, qualityOf, classify, assetKey, nameFromUrl };
