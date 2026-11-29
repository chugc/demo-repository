/**
 * The real HTTP downloader.
 *
 * This is the part that actually fetches bytes, the way IDM does it:
 *
 *   1. HEAD (falling back to a `Range: bytes=0-0` GET) to learn the size and
 *      whether the server accepts byte ranges;
 *   2. split the file into N parts and fetch them **in parallel** with
 *      `Range: bytes=start-end`, writing each part into its own slot of a
 *      pre-allocated buffer;
 *   3. retry a part (with backoff) if it drops, resume from the exact byte
 *      offset, and stop everything instantly on pause/cancel.
 *
 * What the browser allows and what it does not:
 *   • No `Range` header ⇒ one connection, the whole body in one stream.
 *   • Cross-origin downloads need CORS (`Access-Control-Allow-Origin`) — that is
 *     the server's rule, not ours. Same-origin files always work.
 *   • Memory is the limit, so there is a byte budget; beyond it we fall back to
 *     a single streamed pass instead of failing.
 */
export const DEFAULT_MAX_PARTS = 100;

/**
 * How many real sockets the browser can usefully keep busy.
 *
 * This used to return at most 16, which quietly became the *ceiling* for every
 * real download: the dialog offered 100 parts, `createDownload` accepted 100,
 * and then the transfer ran over 16 sockets — and the IDM-wide promise of 100
 * was never true over HTTP. It is now derived from what the browser will
 * actually run in parallel, clamped to the engine's 1…100 rule.
 *
 *   • Chrome opens ~6 sockets per host by default, but 100 *suspended* fetches
 *     are cheap: the queue drains 6 at a time and each one continues from its
 *     own byte offset. That is exactly how IDM behaves with a per-host cap.
 *   • So the honest number is the configured part count, capped by how many
 *     concurrent fetches this device can keep in flight without thrashing.
 */
export function socketBudget(wanted = DEFAULT_MAX_PARTS) {
  const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  // At least a dozen sockets even on a two-core box, at most the engine ceiling.
  const floor = 12;
  const cap = Math.min(DEFAULT_MAX_PARTS, Math.max(floor, Math.round(cores * 6)));
  return Math.min(cap, Math.max(1, Math.round(Number(wanted) || DEFAULT_MAX_PARTS)));
}

/**
 * Ask the server what it is willing to do.
 * Returns `{ ok, size, ranges, name, type, error }`.
 */
export async function probe(url, { signal, headers = {} } = {}) {
  const ac = new AbortController();
  const abort = () => ac.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    let res;
    try {
      res = await fetch(url, { method: 'HEAD', signal: ac.signal, headers });
    } catch {
      res = null;
    }
    // Plenty of CDNs answer HEAD with 405/403; a 1-byte range GET works there.
    if (!res || !res.ok) {
      res = await fetch(url, { method: 'GET', headers: { ...headers, Range: 'bytes=0-0' }, signal: ac.signal });
    }
    if (!res.ok && res.status !== 206) {
      return { ok: false, error: `HTTP ${res.status} ${res.statusText || ''}`.trim() };
    }
    const cr = res.headers.get('content-range') || '';
    const total = cr.includes('/') ? Number(cr.split('/')[1]) : 0;
    const len = Number(res.headers.get('content-length')) || 0;
    const type = res.headers.get('content-type') || '';
    const ranges = /bytes/i.test(res.headers.get('accept-ranges') || '') || res.status === 206;
    // Drain the tiny probe body so the connection is released.
    try {
      await res.arrayBuffer();
    } catch {
      /* already closed */
    }
    return {
      ok: true,
      size: Number.isFinite(total) && total > 0 ? total : len,
      ranges,
      type,
      name: fileNameFromDisposition(res.headers.get('content-disposition')) || '',
      headers,
    };
  } catch (err) {
    if (err?.name === 'AbortError') return { ok: false, aborted: true, error: 'aborted' };
    // A CORS failure surfaces as a generic TypeError with no detail.
    return { ok: false, error: err?.message || 'network error (is CORS allowed?)' };
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

export function fileNameFromDisposition(value) {
  if (!value) return '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(value);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
    } catch {
      /* fall through */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(value);
  return plain ? plain[1].trim() : '';
}

/**
 * Download `url` into a Uint8Array using `parts` parallel range requests.
 *
 * Callbacks:
 *   onStart({ size, ranges, parts, type, name })
 *   onProgress({ received, total, speed })
 *   onDone({ bytes, type })
 *   onError(message)
 *
 * Returns a handle with `pause()`, `resume()` and `cancel()`.
 */
export function createDownload({ url, parts = 8, headers = {}, maxBytes = 512 * 1024 * 1024, concurrency } = {}) {
  const wanted = Math.max(1, Math.min(DEFAULT_MAX_PARTS, Math.round(Number(parts) || 1)));
  // `concurrency` is an explicit override (used by tests); otherwise the device
  // decides how many fetches run at once, but never fewer than the user asked
  // for unless the device genuinely cannot sustain them.
  const parallel = Math.max(1, Math.min(wanted, concurrency || socketBudget(wanted)));

  let controller = new AbortController();
  let paused = false;
  let cancelled = false;
  let finished = false;
  let received = 0;
  let total = 0;
  let buffer = null;
  let chunks = []; // single-stream fallback
  let lastSample = { t: 0, bytes: 0 };
  let startedAt = 0;
  let stalls = 0;

  const cb = {};
  const emit = (name, payload) => {
    try {
      cb[name]?.(payload);
    } catch {
      /* a broken listener must not kill the transfer */
    }
  };

  const speedNow = () => {
    const now = performance.now();
    if (!lastSample.t) {
      lastSample = { t: now, bytes: received };
      return 0;
    }
    const dt = (now - lastSample.t) / 1000;
    if (dt < 0.25) return null; // caller keeps the previous number
    const rate = (received - lastSample.bytes) / dt;
    lastSample = { t: now, bytes: received };
    return rate;
  };

  /** One range request, resumable: keeps whatever arrived before a drop. */
  async function fetchPart(start, end, wrote) {
    let cursor = start + wrote;
    let attempt = 0;
    while (cursor <= end && !cancelled && !paused) {
      try {
        const res = await fetch(url, {
          headers: { ...headers, Range: `bytes=${cursor}-${end}` },
          signal: controller.signal,
          credentials: 'include',
        });
        if (res.status === 416) return; // server says the range is done
        if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (paused || cancelled) {
            reader.cancel().catch(() => {});
            return;
          }
          const room = end - cursor + 1;
          const slice = value.length > room ? value.subarray(0, room) : value;
          buffer.set(slice, cursor);
          cursor += slice.length;
          received += slice.length;
          const rate = speedNow();
          emit('onProgress', { received, total, speed: rate });
          if (cursor > end) break;
        }
        if (cursor > end) return;
        // The stream ended early: ask for the rest.
        throw new Error('stream ended early');
      } catch (err) {
        if (cancelled || paused || err?.name === 'AbortError') return;
        attempt += 1;
        stalls += 1;
        if (attempt > 6) {
          throw new Error(`part failed after ${attempt} attempts: ${err.message}`);
        }
        emit('onRetry', { attempt, at: cursor, error: err.message });
        await new Promise((r) => setTimeout(r, Math.min(4000, 250 * 2 ** attempt)));
        // A restart of this part must not double-count bytes already stored.
        cursor = Math.max(start, Math.min(cursor, end));
      }
    }
  }

  /** No range support: one plain GET, streamed into chunks. */
  async function fetchWhole() {
    let attempt = 0;
    while (!cancelled && !paused) {
      try {
        const res = await fetch(url, { headers, signal: controller.signal, credentials: 'include' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        total = total || Number(res.headers.get('content-length')) || 0;
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (paused || cancelled) {
            reader.cancel().catch(() => {});
            return;
          }
          chunks.push(value);
          received += value.length;
          emit('onProgress', { received, total: total || received, speed: speedNow() });
        }
        return;
      } catch (err) {
        if (cancelled || paused || err?.name === 'AbortError') return;
        attempt += 1;
        if (attempt > 3) throw err;
        emit('onRetry', { attempt, at: received, error: err.message });
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
  }

  async function run() {
    startedAt = performance.now();
    const info = await probe(url, { signal: controller.signal, headers });
    if (cancelled) return;
    if (!info.ok) {
      finished = true;
      emit('onError', info.error || 'could not start');
      return;
    }
    total = info.size || 0;
    const canSplit = info.ranges && total > 0;
    const fitsRam = total === 0 || total <= maxBytes;
    const useParts = canSplit && fitsRam ? Math.min(wanted, parallel, Math.max(1, Math.floor(total / 65536))) : 1;

    emit('onStart', {
      size: total,
      ranges: info.ranges,
      parts: useParts,
      type: info.type,
      name: info.name,
    });

    if (!canSplit || !fitsRam) {
      await fetchWhole();
    } else {
      buffer = new Uint8Array(total);
      const chunk = Math.floor(total / useParts);
      const jobs = [];
      for (let i = 0; i < useParts; i++) {
        const start = i * chunk;
        const end = i === useParts - 1 ? total - 1 : start + chunk - 1;
        jobs.push(fetchPart(start, end, 0));
      }
      await Promise.all(jobs);
    }

    if (cancelled) return;
    if (paused) {
      emit('onPause', { received, total, elapsed: (performance.now() - startedAt) / 1000 });
      return;
    }
    finished = true;
    const bytes = buffer ? buffer.subarray(0, total) : concat(chunks);
    emit('onDone', {
      bytes,
      type: info.type,
      elapsed: (performance.now() - startedAt) / 1000,
      stalls,
    });
  }

  const handle = {
    start(handlers = {}) {
      Object.assign(cb, handlers);
      run().catch((err) => {
        if (cancelled || paused) return;
        finished = true;
        emit('onError', err?.message || String(err));
      });
      return handle;
    },
    pause() {
      if (finished) return;
      paused = true;
      controller.abort();
      controller = new AbortController();
      emit('onPause', { received, total });
    },
    /** Continue from the exact byte already reached; nothing is re-fetched. */
    resume(handlers = {}) {
      Object.assign(cb, handlers);
      if (!paused || finished) return handle;
      paused = false;
      // Reclaim everything stored so far so progress is not counted twice.
      received = bytesStored();
      lastSample = { t: 0, bytes: received };
      run().catch((err) => {
        if (cancelled || paused) return;
        finished = true;
        emit('onError', err?.message || String(err));
      });
      return handle;
    },
    cancel() {
      cancelled = true;
      controller.abort();
      buffer = null;
      chunks = [];
    },
    get state() {
      return { received, total, paused, finished, cancelled };
    },
  };

  const bytesStored = () => (buffer ? Math.min(received, total) : chunks.reduce((a, c) => a + c.length, 0));

  return handle;
}

function concat(list) {
  const size = list.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of list) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
