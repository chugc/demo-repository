/**
 * download manager™ — what counts as a download.
 *
 * One question, asked of every response the browser receives: *if I had been a
 * download manager instead of a browser, would I describe this as a file to
 * save?* Getting that wrong is the whole difference between an extension that
 * is useful and one that offers to download the page's own analytics.
 *
 * The rules, in the order they matter:
 *
 *  1. **A file attachment is never a question.** `Content-Disposition:
 *     attachment` means the server intends this to be saved.
 *  2. **A media element's own source is not a download.** An `<mp4>` playing on
 *     the page has a media type on the same origin and no filename; it is being
 *     watched, not saved. Offering it on every page with a video is noise.
 *  3. **Extensions we know are downloads** (`zip`, `exe`, `pdf`, `iso`, …) —
 *     even when the server calls them `application/octet-stream`.
 *  4. **A media type we know is a download** when the browser cannot play it
 *     inline anyway (`application/zip`, `font/*`, `application/vnd.*`).
 *  5. **A media file fetched as a file *is* a download.** Rule 2 rejects a
 *     playing `<video>`, but a site that hands out its own `.mp4` as an
 *     attachment — an API that returns a video, a download button that streams
 *     the file out of the same path as the player — is a download. So a
 *     `video/`/`audio/` response whose URL names a real file (or says
 *     `attachment`) is offered, and the one that is merely *playing* is not.
 *  6. **A stream playlist is a download now, but a different kind of one.**
 *     An `.m3u8` is not a file: it is a list of segments, and the app has an HLS
 *     reader (`dm/src/hls.rs`) that joins them. So it is offered as `stream`
 *     rather than refused — the extension only has to pass the playlist's URL
 *     and let the app do the work. DASH (`.mpd`) is still refused: joining
 *     separate audio and video tracks needs a muxer the app does not ship. So is
 *     a `googlevideo` chunk: YouTube's URLs are SABR ranges bound to a PO Token
 *     the page mints, so re-fetching one would produce an unplayable stub. That
 *     refusal is in one place, with the sentence the UI shows.
 *
 * Kept dependency-free and synchronous: this runs in the network event and in
 * the service worker, where a slow or throwing classifier loses the download.
 */

/** A URL that is one file's address: a real path, not a request endpoint. */
function looksFetchLike(pathname) {
  return /\/(api|graphql|ajax|rpc|rest|gql|_next\/data|assets\/api)(\/|$)/i.test(pathname) || /[?&](q|query|search|action|callback)=/i.test(pathname);
}

/** A path whose last segment has an extension — `/a/movie.mp4`, not `/watch`. */
function looksLikeFile(pathname) {
  const last = String(pathname).split('/').filter(Boolean).pop() || '';
  return /\.[a-z0-9]{2,5}$/i.test(last);
}

/** Things a browser shows inline when it can, and therefore are not downloads. */
const INLINE = /^(text\/html|application\/xhtml\+xml|text\/css|application\/javascript|text\/javascript|image\/(png|jpeg|gif|webp|avif|svg\+xml)|font\/|application\/font-|application\/json)/i;

/** Media the browser plays in a tab. A download manager should not chase it. */
const PLAYABLE = /^(video\/|audio\/)/i;

/** Files whose *extension* is enough, whatever the server claims. */
export const FILE_EXTENSIONS = new Set([
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'iso', 'img',
  'exe', 'msi', 'msix', 'appx', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'ipa',
  'pdf', 'epub', 'mobi', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods',
  'mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'mp3', 'flac', 'wav', 'm4a', 'opus', 'aac',
  'bin', 'dat', 'torrent', 'jar', 'crx', 'xpi', 'psd', 'ai', 'sketch', 'blend',
]);

/** Media types the browser hands over instead of displaying. */
const ATTACHMENT_TYPES = /^(application\/(zip|x-7z-compressed|x-rar-compressed|x-tar|x-gzip|x-bzip2|x-xz|x-iso9660-image|x-msdownload|x-msi|x-apple-diskimage|vnd\.(android\.package-archive|mozilla\.x-xpinstall)|octet-stream|pdf|epub\+zip|vnd\.openxmlformats-officedocument\.)|font\/|application\/x-font)/i;

/** A URL's own filename, if it has one: `/files/report.pdf?token=…` -> `report.pdf`. */
export function fileNameOf(url) {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    path = String(url).split(/[?#]/)[0];
  }
  const last = path.split('/').filter(Boolean).pop() || '';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** The extension of a URL, lower-case, without the dot. `''` when there is none. */
export function extensionOf(url) {
  const name = fileNameOf(url);
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  // A "extension" longer than a filename is not one.
  return name.length - dot <= 12 ? name.slice(dot + 1).toLowerCase() : '';
}

/** `attachment; filename="report.pdf"` / `filename*=UTF-8''…` -> `report.pdf`. */
export function fileNameFromDisposition(value) {
  if (!value) return '';
  const star = value.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
    } catch {
      /* fall through to the plain form */
    }
  }
  const plain = value.match(/filename\s*=\s*("([^"]*)"|[^;]+)/i);
  if (plain) return (plain[2] ?? plain[1] ?? '').trim();
  return '';
}

/** Bytes as a short string, for the details a list wants to show. */
export function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/**
 * Decide whether a response is a download.
 *
 * @param {{url: string, headers?: Record<string,string>, status?: number, method?: string,
 *          type?: string, fromMediaElement?: boolean, initiator?: string}} response
 * @returns {{download: boolean, why: string, name: string, kind: string, size: number}}
 *   `why` is a short sentence used in the UI and in the tests, never for logic.
 */
/** A playlist the app can join into one file. */
export function isStreamPlaylist(url, type = '') {
  const t = String(type).toLowerCase();
  const ext = extensionOf(url);
  return ext === 'm3u8' || t === 'application/vnd.apple.mpegurl' || t === 'application/x-mpegurl' || t === 'audio/mpegurl';
}

/**
 * A YouTube *watch page* — a page, not a file, but the one page a download
 * manager is asked about. The app reads its player data and turns it into a
 * stream; the extension's job is only to notice it and name it, so the popup can
 * offer "this video" instead of a list of unrelated files.
 */
export function isWatchPage(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(parsed.protocol)) return false;
  const host = parsed.host.replace(/^www\./, '').toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if (host === 'youtu.be') return /^\/[\w-]{6,}/.test(path);
  if (!/(^|\.)youtube\.com$/.test(host)) return false;
  return path === '/watch' || /^\/(shorts|live|embed)\/[\w-]{6,}/.test(path);
}

/** A host whose `mime=`/`type=` parameter describes a chunk, not a file. */
export function isChunkEndpoint(host) {
  return /(^|\.)googlevideo\.com$/i.test(String(host || ''));
}

export function classifyResponse(response) {
  const url = String(response?.url || '');
  const headers = lowerKeys(response?.headers || {});
  const type = (response?.type || headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const disposition = headers['content-disposition'] || '';
  const status = Number(response?.status || 200);
  const ext = extensionOf(url);
  const name = fileNameFromDisposition(disposition) || fileNameOf(url) || 'download.bin';
  const size = Number(headers['content-length'] || 0);
  const none = (why) => ({ download: false, why, name, kind: kindOf(type, ext), size });

  // A redirect, a 204 or a failed request never carries a file.
  if (status >= 300 && status < 400) return none('redirect');
  if (status === 204 || status === 304) return none('no body');
  if (status >= 400) return none('request failed');
  if (!/^https?:/i.test(url)) return none('not http');
  if (response?.method && String(response.method).toUpperCase() !== 'GET') return none('not a GET');

  // 1. The server said "save this".
  if (/(^|;)\s*attachment/i.test(disposition)) {
    return { download: true, why: 'the server sent it as an attachment', name, kind: kindOf(type, ext), size };
  }

  // 2. A `<video>`/`<audio>` source being played is not a download. The element
  //    check comes first because a `.mp4` on a page is almost always playing,
  //    while a `.mp4` from an API endpoint is almost always being fetched.
  let pathname = '';
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = '';
  }
  // 2a. A stream playlist before the media-element rule: a `<video>` playing an
  //     `.m3u8` is exactly the case this is for, and the app can join it.
  //     Exception: YouTube's `googlevideo` URLs. The `mime=` query parameter
  //     names a type, it does not make the request a file — what comes back is a
  //     SABR chunk range that needs the page's PO Token to be re-fetched at all,
  //     so offering it would produce an unplayable stub. Refusing with the reason
  //     is the honest answer, and it is done here, in one place.
  if (isStreamPlaylist(url, type)) {
    const streamName = (fileNameFromDisposition(disposition) || fileNameOf(url) || 'stream').replace(/\.m3u8?$/i, '') + '.mp4';
    return { download: true, why: 'a stream playlist; the app joins the segments', name: streamName, kind: 'video', size: 0, stream: true };
  }
  if (type === 'application/dash+xml' || ext === 'mpd') {
    return none('a DASH stream: separate audio and video tracks need a muxer the app does not ship');
  }
  if (ext === 'ts' || type === 'video/mp2t') return none('a stream segment, not the stream');
  if (response?.fromMediaElement) return none('playing on the page');
  // 2b. A chunk endpoint is never a file, whatever its `mime=` parameter says.
  let host = '';
  try {
    host = new URL(url).host;
  } catch {
    host = '';
  }
  if (isChunkEndpoint(host)) {
    return none(`a YouTube chunk request: it needs the page's own token, so it cannot be fetched again`);
  }
  if (PLAYABLE.test(type) && (looksFetchLike(url) || !looksLikeFile(pathname))) return none('played in the browser');
  // 2c. The media type *and* a real filename: a video handed out as a file.
  if (PLAYABLE.test(type) && looksLikeFile(pathname) && !looksFetchLike(url)) {
    return { download: true, why: `a ${type} file, not a player request`, name, kind: kindOf(type, ext), size };
  }

  // 3. A known file extension.
  if (FILE_EXTENSIONS.has(ext)) {
    return { download: true, why: `the URL names a .${ext} file`, name, kind: kindOf(type, ext), size };
  }

  // 4. A known attachment type.
  if (ATTACHMENT_TYPES.test(type)) {
    return { download: true, why: `the server sent ${type}`, name, kind: kindOf(type, ext), size };
  }

  // 5. An inline document (an HTML page, an image in an <img>, JSON) is not.
  if (INLINE.test(type) || PLAYABLE.test(type)) return none(type ? `${type} is shown in the browser` : 'shown in the browser');
  if (!type) return none('no type and no known extension');
  return none(`not a file type we save (${type})`);
}

/** `video`, `audio`, `image`, `document`, `archive`, `program`, `font`, or `file`. */
/**
 * The headers a session lives in — the ones worth carrying from the browser to
 * the app, and the only ones.
 *
 * A fixed list, not "everything the browser sent": `Content-Length`, `Range`,
 * `Host`, `Connection` and `Sec-Fetch-*` describe *that* request, and replaying
 * them describes a different one. The Rust side keeps the same list
 * (`dm/src/identity.rs`); both enforce it so neither is the only guard.
 */
export const IDENTITY_HEADERS = ['cookie', 'referer', 'user-agent', 'origin', 'authorization', 'accept', 'accept-language'];

/**
 * Pick the forwarding headers out of a `requestHeaders` array.
 *
 * Order is preserved (the first `Cookie` wins — the browser does not send two)
 * and an oversized value is dropped rather than truncated, because a truncated
 * cookie is an invalid session that looks like a server bug.
 */
export function identityFrom(headers = []) {
  const out = [];
  for (const h of headers || []) {
    const name = String(h?.name || '').toLowerCase();
    if (!IDENTITY_HEADERS.includes(name)) continue;
    const value = String(h?.value ?? h?.binaryValue ?? '');
    if (!value || value.length > 8192) continue;
    if (out.some(([n]) => n === name)) continue;
    out.push([name, value]);
  }
  return out;
}

/**
 * A caught link plus the browser's identity for its host — the body the app's
 * bridge expects. `undefined` when nothing was captured, so the caller can send
 * the old, smaller body and the app takes its old path.
 */
export function handoffBody(url, name, identities = {}) {
  const body = { url, name };
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return body;
  }
  const hit = identities?.[host];
  if (hit && Array.isArray(hit.headers) && hit.headers.length) {
    body.identity = { host, headers: hit.headers };
  }
  return body;
}

export function kindOf(type = '', ext = '') {
  const t = String(type).toLowerCase();
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('image/')) return 'image';
  if (/^font\/|font-/.test(t)) return 'font';
  if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv'].includes(ext)) return 'video';
  if (['mp3', 'flac', 'wav', 'm4a', 'opus', 'aac', 'ogg'].includes(ext)) return 'audio';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg'].includes(ext)) return 'image';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst'].includes(ext)) return 'archive';
  if (['exe', 'msi', 'msix', 'appx', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'ipa'].includes(ext)) return 'program';
  if (['pdf', 'epub', 'mobi', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods'].includes(ext)) return 'document';
  return 'file';
}

function lowerKeys(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (v == null) continue;
    out[String(k).toLowerCase()] = Array.isArray(v) ? v[0] : String(v);
  }
  return out;
}

/**
 * The first browser download the extension has taken over for a given URL is
 * the one it must not let through twice: the interceptor cancels the browser's
 * own download and either saves it here or hands it to the app. Everything
 * about "did we already handle this" lives in one place so a retry, a range
 * request or a duplicate event cannot create two files.
 */
export function onceKey(details) {
  return `${details.url}\n${details.downloadId ?? ''}`.trim();
}

/**
 * Classic-script bridge for `content.js`.
 *
 * A content script cannot be an ES module, and the manifest lists this file
 * before `content.js` as a plain script — so the same functions are exposed on
 * `window` here, and nothing is duplicated. The Node tests import the module
 * form, which keeps a test and the browser exercising one implementation.
 */
if (typeof window !== 'undefined') {
  window.DMCapture = {
    classifyResponse,
    isStreamPlaylist,
    isChunkEndpoint,
    isWatchPage,
    identityFrom,
    handoffBody,
    IDENTITY_HEADERS,
    kindOf,
    extensionOf,
    fileNameOf,
    fileNameFromDisposition,
    humanSize,
    FILE_EXTENSIONS,
  };
}
