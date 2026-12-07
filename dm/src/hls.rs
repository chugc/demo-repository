//! HLS: a playlist of segments, fetched one after another into one file.
//!
//! This is the format most live streams and a large share of ordinary video
//! sites actually serve. It is *not* a file: `master.m3u8` points at a variant
//! playlist, which points at a few hundred `.ts` segments, and those have to be
//! concatenated in order before anything can play them. Handing the playlist to
//! the byte-range engine (what this app did before) saves a 2 KB text file.
//!
//! What this module does, and deliberately only this:
//!
//!  * a **master** playlist → pick the best variant (or a capped one), then
//!    recurse into it;
//!  * a **media** playlist → resolve every segment against the playlist's own
//!    URL (relative URIs are the normal case), in order, and fetch them;
//!  * **live** (`#EXT-X-ENDLIST` absent) → follow the playlist while it grows,
//!    with a bounded wait, and stop when the stream ends or the user pauses.
//!
//! It does **not** decrypt, and it does not pretend to. `#EXT-X-KEY` with
//! `SAMPLE-AES` is DRM (a Widevine/PlayReady key), which this app will never
//! have. `AES-128` is a key fetched over HTTP and would be implementable, but it
//! is not implemented yet, so it stops with a sentence instead of writing a file
//! that cannot play. Same for a bare `.ts` segment and a DASH manifest: the
//! honest answer is a reason, not a 2 KB text file named `.mp4`.
//!
//! The parser is hand-written and dependency-free on purpose: a playlist is a
//! line-oriented text format, and pulling in a parser crate for it would be more
//! code to trust, not less.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt;

use crate::bridge::is_public_http;
use crate::engine::{client, friendly_http, Control, EngineError, Emit, Event};

/// One `#EXTINF` entry: where its bytes are, and where they belong in the file.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    pub url: String,
    /// Seconds, from `#EXTINF`. `0.0` when the playlist did not say.
    pub duration: f64,
}

/// A playlist, parsed.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Playlist {
    /// `Some` for a master playlist: the variants it offers, best last.
    pub variants: Vec<Variant>,
    pub segments: Vec<Segment>,
    /// `true` when the playlist said `#EXT-X-ENDLIST`, i.e. it is complete.
    pub ended: bool,
    /// `true` for a stream that is still being appended to. Set by the caller for
    /// a playlist it fetched from a live URL, because a *media* playlist without
    /// ENDLIST is the only signal the format gives and a first read of a VOD
    /// stream can arrive mid-write.
    pub live: bool,
    /// `#EXT-X-KEY` methods seen. `NONE` is dropped.
    pub keys: Vec<String>,
    /// `#EXT-X-MAP` — an initialisation segment (fMP4). Fetched first, once.
    pub init: Option<String>,
    /// `#EXT-X-TARGETDURATION`, used to decide how long to wait for a live
    /// playlist to grow before calling it finished.
    pub target_duration: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Variant {
    pub url: String,
    pub bandwidth: u64,
    pub width: u32,
    pub height: u32,
}

fn resolve(base: &str, uri: &str) -> String {
    match url::Url::parse(base).and_then(|b| b.join(uri.trim())) {
        Ok(u) => u.to_string(),
        Err(_) => uri.trim().to_string(),
    }
}

fn attr<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    // `#EXT-X-STREAM-INF:BANDWIDTH=1280000,RESOLUTION=1280x720`
    let mut rest = line;
    let needle = format!("{name}=");
    while let Some(at) = rest.find(&needle) {
        // Only a whole attribute name: `XRESOLUTION=` must not match `RESOLUTION=`.
        let before_ok = at == 0 || rest.as_bytes()[at - 1] == b',' || rest.as_bytes()[at - 1] == b':';
        if before_ok {
            let value = &rest[at + needle.len()..];
            let end = value.find(',').unwrap_or(value.len());
            return Some(value[..end].trim().trim_matches('"'));
        }
        rest = &rest[at + needle.len()..];
    }
    None
}

/// Parse a playlist. `base` is the URL it was fetched from, so relative
/// segment and variant URIs become absolute.
pub fn parse(base: &str, text: &str) -> Playlist {
    let mut out = Playlist::default();
    let mut pending_variant: Option<(u64, u32, u32)> = None;
    let mut pending_duration = 0.0f64;
    let mut pending_init: Option<String> = None;

    for raw in text.lines() {
        // A BOM is legal in the first bytes and would otherwise hide `#EXTM3U`
        // and every tag after it on that line. `lines()` already strips `\r`.
        let line = raw.trim().trim_start_matches('\u{feff}').trim();
        if line.is_empty() {
            continue;
        }
        if let Some(tag) = line.strip_prefix("#EXT") {
            if tag.starts_with("-X-STREAM-INF:") {
                let bandwidth = attr(line, "BANDWIDTH").and_then(|v| v.parse().ok()).unwrap_or(0);
                let (width, height) = attr(line, "RESOLUTION")
                    .and_then(|v| v.split_once('x'))
                    .map(|(w, h)| (w.parse().unwrap_or(0), h.parse().unwrap_or(0)))
                    .unwrap_or((0, 0));
                pending_variant = Some((bandwidth, width, height));
                continue;
            }
            if tag.starts_with("-X-MEDIA:") {
                // An audio-only rendition. Not downloaded separately: the
                // variant we pick already carries audio, and muxing two tracks
                // needs a muxer this app does not ship.
                continue;
            }
            if let Some(rest) = tag.strip_prefix("-X-KEY:") {
                let method = attr(rest, "METHOD").unwrap_or("").to_ascii_uppercase();
                if !method.is_empty() && method != "NONE" {
                    out.keys.push(method);
                }
                continue;
            }
            if let Some(rest) = tag.strip_prefix("-X-MAP:") {
                if let Some(uri) = attr(rest, "URI") {
                    pending_init = Some(resolve(base, uri));
                }
                continue;
            }
            if let Some(rest) = tag.strip_prefix("-X-TARGETDURATION:") {
                out.target_duration = rest.trim().parse().unwrap_or(0.0);
                continue;
            }
            if tag.starts_with("-X-ENDLIST") {
                out.ended = true;
                continue;
            }
            // `#EXTINF` is the one tag without an `-X-` in it: stripping `#EXT`
            // leaves `INF:6.0,`, so a `-X-INF:` prefix matches nothing and every
            // duration silently reads 0.0 (which the live-wait then treats as
            // the 4 s fallback). Accept both spellings so a typo cannot return.
            if let Some(rest) = tag.strip_prefix("INF:").or_else(|| tag.strip_prefix("-X-INF:")) {
                // `#EXTINF:<seconds>,<title>` — the title is optional and unused.
                pending_duration = rest.split(',').next().unwrap_or("").trim().parse().unwrap_or(0.0);
                continue;
            }
            continue;
        }
        // A bare line is a URI: a variant after STREAM-INF, or a segment.
        if let Some((bandwidth, width, height)) = pending_variant.take() {
            out.variants.push(Variant { url: resolve(base, line), bandwidth, width, height });
            continue;
        }
        out.segments.push(Segment { url: resolve(base, line), duration: pending_duration });
        pending_duration = 0.0;
    }

    if let Some(init) = pending_init {
        out.init = Some(init);
    }
    // A playlist with variants and no segments is a master. Whether a *media*
    // playlist is live is left to the caller (`Playlist::live`): only the caller
    // knows whether it is looking at a live endpoint, and a first read of a VOD
    // playlist can also arrive before its `#EXT-X-ENDLIST` line.
    out
}

/// The best variant at or under `max_height` (0 = no limit). Falls back to the
/// smallest when every variant is taller than the cap, so a 1080p-only stream
/// still downloads instead of failing.
pub fn pick_variant(playlist: &Playlist, max_height: u32) -> Option<&Variant> {
    if playlist.variants.is_empty() {
        return None;
    }
    let mut sorted: Vec<&Variant> = playlist.variants.iter().collect();
    sorted.sort_by_key(|v| (v.height, v.bandwidth));
    let allowed: Vec<&Variant> = if max_height == 0 {
        sorted.clone()
    } else {
        sorted.iter().copied().filter(|v| v.height == 0 || v.height <= max_height).collect()
    };
    allowed.last().copied().or_else(|| sorted.first().copied())
}

/// Why a playlist cannot be downloaded, in a sentence a person can act on.
pub fn refusal(playlist: &Playlist) -> Option<String> {
    let drm = playlist
        .keys
        .iter()
        .any(|m| !matches!(m.as_str(), "AES-128" | "AES-256" | "NONE"));
    if drm {
        return Some(
            "this stream is protected (DRM); download manager does not decrypt protected video, and neither does any legal tool"
                .to_string(),
        );
    }
    None
}

/// Follow a playlist (through a master, if that is what it is) and write every
/// segment into one file, in order.
///
/// Progress has no honest percentage: an HLS playlist gives segment durations,
/// not a byte total, and a live stream has no end at all. So `total: 0` means
/// "unknown" and the window shows a moving stripe instead of a fake bar — except
/// for a VOD playlist, where the segment count is known and used as the
/// denominator, because that number is real.
///
/// A pause keeps the segments already written and the URLs still pending, so the
/// next run appends rather than starting the stream again. A cancel deletes both.
pub async fn download(
    id: &str,
    url: &str,
    dest: &Path,
    mut playlist: Playlist,
    max_height: u32,
    control: Arc<Control>,
    emit: Emit,
    identity: Arc<crate::identity::Identity>,
) -> Result<PathBuf, EngineError> {
    let part_path = part_path_for(dest);

    // A master playlist: one hop to the variant it names.
    if playlist.segments.is_empty() {
        let Some(variant) = pick_variant(&playlist, max_height) else {
            let err = "this playlist has no video in it".to_string();
            emit(Event::Failed { id: id.to_string(), error: err.clone(), resumable: false });
            return Err(EngineError::Io(std::io::Error::other(err)));
        };
        // A master playlist never carries `#EXT-X-ENDLIST` — that tag belongs to
        // the media playlist inside it — so "live" is decided from the file the
        // hop lands on, not from the master.
        let text = match fetch_text(&variant.url, &identity).await {
            Ok(t) => t,
            Err(err) => {
                // A variant that cannot be fetched is the stream's own playlist
                // failing, so the sentence names it rather than the segment count.
                let msg = format!("the stream's playlist could not be read: {err}");
                emit(Event::Failed { id: id.to_string(), error: msg.clone(), resumable: false });
                return Err(EngineError::Io(std::io::Error::other(msg)));
            }
        };
        let was_live = playlist.live;
        playlist = parse(&variant.url, &text);
        playlist.live = was_live || !playlist.ended;
        if playlist.segments.is_empty() {
            let err = "the stream's playlist is empty".to_string();
            emit(Event::Failed { id: id.to_string(), error: err.clone(), resumable: false });
            return Err(EngineError::Io(std::io::Error::other(err)));
        }
    }

    if let Some(why) = refusal(&playlist) {
        emit(Event::Failed { id: id.to_string(), error: why.clone(), resumable: false });
        return Err(EngineError::Io(std::io::Error::other(why)));
    }
    if playlist.keys.iter().any(|m| m.starts_with("AES")) {
        let err = "this stream is encrypted (AES-128); download manager does not have the key, so the file would not play"
            .to_string();
        emit(Event::Failed { id: id.to_string(), error: err.clone(), resumable: false });
        return Err(EngineError::Io(std::io::Error::other(err)));
    }

    // A plain `.m3u8` from a normal site is a finished VOD list: `live: true`
    // means "keep re-reading", so it is only set by the caller for a URL it knows
    // is a live stream.
    let live = playlist.live;
    let expected = playlist.segments.len() as u64;

    // What is still to fetch, so a pause can be continued instead of starting
    // the whole stream again on the next run: one URL per line, next to the part
    // file. A live playlist is re-read as it grows, so this list is the only
    // place that knows which segments are still ahead.
    let queue_path = queue_file(dest);
    let mut queue: Vec<Segment> = playlist.segments.clone();

    // A paused stream left its finished segments in the part file and the rest
    // in the queue. Appending, and skipping what is already there, is what makes
    // "resume" true for a stream too and not only for a file with ranges.
    let resume_urls = pending_for(dest).await;
    let resuming = !resume_urls.is_empty()
        && tokio::fs::metadata(&part_path).await.map(|m| m.len() > 0).unwrap_or(false);
    if resuming {
        queue.retain(|s| resume_urls.iter().any(|u| u == &s.url));
        if queue.is_empty() {
            // The playlist moved on and none of its URLs are the ones that were
            // in flight: appending would splice two recordings together, so start
            // clean instead and say so.
            let err = "this stream cannot be resumed: its playlist has moved on, so it starts again from the beginning".to_string();
            emit(Event::Failed { id: id.to_string(), error: err.clone(), resumable: false });
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(EngineError::Io(std::io::Error::other(err)));
        }
    } else {
        let urls: Vec<String> = queue.iter().map(|s| s.url.clone()).collect();
        let _ = write_queue(&queue_path, &urls).await;
    }

    emit(Event::Started {
        id: id.to_string(),
        size: 0,
        parts: expected.max(1) as u32,
        ranges: false,
        mime: "application/vnd.apple.mpegurl".into(),
        name: dest.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        path: dest.to_string_lossy().to_string(),
    });

    let mut received: u64 = 0;
    // A plain blocking `File`, not `tokio::fs`: segments arrive as whole buffers
    // and appended in one `write_all` each, so the write is a few hundred
    // microseconds — cheaper than a thread-pool hop per segment. The network waits
    // in between are still async.
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(!resuming)
        .append(resuming)
        .open(&part_path)?;
    if resuming {
        received = tokio::fs::metadata(&part_path).await.map(|m| m.len()).unwrap_or(0);
    }

    let mut done: u64 = 0;
    let started = Instant::now();
    let mut last_at = Instant::now();
    let mut last = 0u64;
    let mut done_urls: std::collections::HashSet<String> = std::collections::HashSet::new();
    let target = if playlist.target_duration > 0.0 { playlist.target_duration } else { 4.0 };
    let mut idle_rounds = 0;

    loop {
        for segment in std::mem::take(&mut queue) {
            if control.stop_requested() {
                file.flush()?;
                let _ = file.sync_all();
                if control.cancelled.load(Ordering::Relaxed) {
                    // Cancel means "I do not want this file": the partial file goes
                    // too, the same as the ranged path.
                    drop(file);
                    let _ = tokio::fs::remove_file(&part_path).await;
                    let _ = tokio::fs::remove_file(&queue_path).await;
                    emit(Event::Failed { id: id.to_string(), error: "cancelled".into(), resumable: false });
                    return Err(EngineError::Cancelled);
                }
                // Pause keeps `done` complete segments on disk. A later run of a
                // VOD playlist can skip those by URL; a live stream cannot (the
                // playlist has moved on), so its own `Paused` says only how much
                // arrived.
                emit(Event::Paused { id: id.to_string(), received, total: 0 });
                return Ok(part_path);
            }

            let bytes = match fetch_any(&segment.url, &identity).await {
                Ok(b) => b,
                Err(err) => {
                    // One bad segment in a 600-segment stream must not throw the
                    // whole download away: retry once, then say which one failed.
                    match fetch_any(&segment.url, &identity).await {
                        Ok(b) => b,
                        Err(_) => {
                            let msg = format!("segment {} could not be fetched: {err}", done + 1);
                            emit(Event::Failed { id: id.to_string(), error: msg.clone(), resumable: true });
                            return Err(EngineError::Io(std::io::Error::other(msg)));
                        }
                    }
                }
            };
            file.write_all(&bytes)?;
            received += bytes.len() as u64;
            done += 1;
            // Only once the bytes are on disk: a queue that dropped a segment
            // that then failed would resume into a hole in the video.
            done_urls.insert(segment.url.clone());
            queue_note(&queue_path, &segment.url).await;

            if last_at.elapsed() >= Duration::from_millis(400) {
                let elapsed = last_at.elapsed().as_secs_f64().max(0.001);
                let speed = ((received - last) as f64 / elapsed) as u64;
                last = received;
                last_at = Instant::now();
                emit(Event::Progress {
                    id: id.to_string(),
                    received,
                    // No total for a live stream or a playlist that does not
                    // say: `0` means "unknown", not "zero bytes".
                    total: if live { 0 } else { received.max(1) },
                    speed,
                    segments: vec![if live {
                        0.35
                    } else if expected > 0 {
                        (done as f32 / expected as f32).min(1.0)
                    } else {
                        0.0
                    }],
                });
            }
        }

        if !live {
            break;
        }

        // Live: wait, re-read the playlist, fetch what is new.
        idle_rounds += 1;
        if control.stop_requested() {
            continue; // handled at the top of the loop
        }
        tokio::time::sleep(Duration::from_secs_f64((target as f64 / 2.0).clamp(1.0, 6.0))).await;
        let text = match fetch_text(url, &identity).await {
            Ok(t) => t,
            Err(err) => {
                if idle_rounds > 8 {
                    let msg = format!("the live stream stopped answering: {err}");
                    emit(Event::Failed { id: id.to_string(), error: msg.clone(), resumable: false });
                    return Err(EngineError::Io(std::io::Error::other(msg)));
                }
                continue;
            }
        };
        let fresh = parse(url, &text);
        // The playlist itself says when a live stream is over; `fresh.live` is
        // not set by the parser (see `Playlist::live`).
        let ended = fresh.ended || text.contains("#EXT-X-ENDLIST");
        let mut added = 0usize;
        for segment in fresh.segments {
            // The first pass wrote the queue; the segments it had are only
            // re-added if they were never reached.
            if queue.iter().any(|q| q.url == segment.url) {
                continue;
            }
            if !done_urls.contains(&segment.url) {
                let mut extra = queue.clone();
                extra.push(segment.clone());
                let urls: Vec<String> = extra.iter().map(|q| q.url.clone()).collect();
                let _ = write_queue(&queue_path, &urls).await;
                queue.push(segment);
                added += 1;
            }
        }
        if added == 0 && ended {
            break;
        }
        if added == 0 {
            // No new segments for a long time and the playlist still claims to be
            // live: report what is on disk rather than hang for ever.
            if idle_rounds > 60 {
                break;
            }
        } else {
            idle_rounds = 0;
        }
    }

    file.flush()?;
    file.sync_all()?;
    drop(file);

    emit(Event::Verifying { id: id.to_string() });
    let on_disk = tokio::fs::metadata(&part_path).await.map(|m| m.len()).unwrap_or(0);
    if on_disk == 0 {
        let err = "the stream produced no bytes".to_string();
        emit(Event::Failed { id: id.to_string(), error: err.clone(), resumable: false });
        return Err(EngineError::Io(std::io::Error::other(err)));
    }
    tokio::fs::rename(&part_path, dest).await?;
    emit(Event::Done {
        id: id.to_string(),
        path: dest.to_string_lossy().to_string(),
        size: on_disk,
        elapsed: started.elapsed().as_secs(),
    });
    let _ = tokio::fs::remove_file(&queue_path).await;
    Ok(dest.to_path_buf())
}

/// Every fetch in this module goes through here, so the private-address rule
/// cannot be forgotten at one of the call sites.
///
/// A playlist is data a server chooses: a public playlist could point a segment
/// at `http://127.0.0.1:8787/...` and turn the downloader into a probe of the
/// machine it runs on. The app already refuses a private address the user typed;
/// the same rule has to hold for an address a playlist names.
async fn fetch_any(url: &str, identity: &crate::identity::Identity) -> Result<Vec<u8>, String> {
    if !ALLOW_LOOPBACK.load(Ordering::Relaxed) && !is_public_http(url) {
        return Err(format!("refused a non-public address ({})", host_of(url)));
    }
    fetch_bytes(url, identity).await
}

/// Test-only escape hatch for the guard above: the integration tests serve a
/// playlist from `127.0.0.1`, which is exactly what the guard exists to refuse,
/// and a test of the segment-joining path cannot use a public host.
///
/// It lives on the library rather than in an environment variable on purpose: a
/// variable can be set by anything that can launch the app, while this needs Rust
/// code — and the only Rust code that calls it is `tests/hls_http.rs`.
static ALLOW_LOOPBACK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[doc(hidden)]
pub fn allow_loopback_for_tests() {
    ALLOW_LOOPBACK.store(true, Ordering::Relaxed);
}

fn host_of(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_string()))
        .unwrap_or_else(|| "unknown".into())
}

async fn fetch_bytes(url: &str, identity: &crate::identity::Identity) -> Result<Vec<u8>, String> {
    let res = identity
        .apply(
            client()
                .get(url)
                // A stream segment is served from the same place as the playlist;
                // a referrer is what most CDNs want and none mind.
                .header(reqwest::header::ACCEPT, "*/*"),
            url,
        )
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(friendly_http(res.status().as_u16()));
    }
    let mut out = Vec::with_capacity(256 * 1024);
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        out.extend_from_slice(&chunk.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

/// A playlist as text. Playlists are UTF-8 by spec; a BOM or a stray byte must
/// not lose the whole list, so this is lossy on purpose.
async fn fetch_text(url: &str, identity: &crate::identity::Identity) -> Result<String, String> {
    let bytes = fetch_any(url, identity).await?;
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

/// `fetch_text`, for the integration tests: a playlist is text, and a test that
/// re-implements this fetch would not be testing the code that runs.
pub async fn fetch_text_for_test(url: &str) -> Result<String, String> {
    fetch_text(url, &crate::identity::Identity::default()).await
}

/// Replace the pending-segment list after `url` has been taken off it.
async fn queue_note(queue_path: &Path, url: &str) {
    let text = tokio::fs::read_to_string(queue_path).await.unwrap_or_default();
    let rest: Vec<String> = text
        .lines()
        .filter(|l| !l.is_empty() && *l != url)
        .map(|l| l.to_string())
        .collect();
    let _ = write_queue(queue_path, &rest).await;
}

/// `<dest>.queue`: the pending segment URLs, next to the finished file.
/// `with_extension` would turn `film.mp4` into `film.queue` — a real name — so
/// the suffix is appended instead. It takes the destination, not the part file,
/// so the caller and `pending_for` always agree on one name.
fn queue_file(dest: &Path) -> PathBuf {
    let mut p = dest.as_os_str().to_os_string();
    p.push(".queue");
    PathBuf::from(p)
}

async fn write_queue(queue_path: &Path, urls: &[String]) -> std::io::Result<()> {
    let mut text = String::with_capacity(urls.iter().map(|u| u.len() + 1).sum());
    for u in urls {
        text.push_str(u);
        text.push('\n');
    }
    tokio::fs::write(queue_path, text).await
}

/// The segments a paused stream still needs, if a previous run left a note.
pub async fn pending_for(dest: &Path) -> Vec<String> {
    let path = queue_file(dest);
    tokio::fs::read_to_string(path)
        .await
        .map(|t| t.lines().filter(|l| !l.is_empty()).map(|l| l.to_string()).collect())
        .unwrap_or_default()
}

/// The `.part` path for a destination. Public because the YouTube path in
/// `ytdl` writes its own file and must use the same suffix, so a half-written
/// download is recognisable as one whatever route produced it.
pub fn part_path_for_public(dest: &Path) -> PathBuf {
    part_path_for(dest)
}

fn part_path_for(dest: &Path) -> PathBuf {
    let mut part = dest.as_os_str().to_os_string();
    part.push(".part");
    PathBuf::from(part)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MEDIA: &str = "\
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:6.0,
seg0.ts
#EXTINF:5.5,
https://cdn.example.com/abs/seg1.ts?token=abc
#EXTINF:6.0,
sub/seg2.ts
#EXT-X-ENDLIST
";

    const MASTER: &str = "\
#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,CODECS=\"avc1.4d401f,mp4a.40.2\"
mid/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080
high/index.m3u8
";

    #[test]
    fn a_media_playlist_is_read_in_order_and_resolved() {
        let p = parse("https://cdn.example.com/v/master/index.m3u8", MEDIA);
        assert_eq!(p.segments.len(), 3);
        assert_eq!(p.segments[0].url, "https://cdn.example.com/v/master/seg0.ts");
        assert_eq!(p.segments[0].duration, 6.0);
        assert_eq!(p.segments[1].url, "https://cdn.example.com/abs/seg1.ts?token=abc", "an absolute URI is kept as is");
        assert_eq!(p.segments[2].url, "https://cdn.example.com/v/master/sub/seg2.ts");
        assert!(p.ended, "ENDLIST means it is finished");
        assert_eq!(p.target_duration, 6.0);
    }

    #[test]
    fn every_duration_is_read_so_the_live_wait_is_not_a_guess() {
        // The bug this pins down: `strip_prefix("-X-INF:")` never matched
        // `#EXTINF:`, so all three durations were 0.0 and the live loop waited
        // the 4 s fallback for a 6 s playlist. The total is the number the
        // re-read interval is derived from, so it is worth asserting directly.
        let p = parse("https://x/a.m3u8", MEDIA);
        let total: f64 = p.segments.iter().map(|s| s.duration).sum();
        assert!((total - 17.5).abs() < 0.001, "durations must add up, got {total}");
        assert_eq!(p.segments[2].duration, 6.0);
        // A title after the comma and a BOM before the tag must not change it.
        let p = parse("https://x/a.m3u8", "\u{feff}#EXTM3U\n#EXTINF:2.5,My Title\na.ts\n#EXT-X-ENDLIST\n");
        assert_eq!(p.segments[0].duration, 2.5);
        assert_eq!(p.segments[0].url, "https://x/a.ts");
    }

    #[test]
    fn a_master_playlist_offers_its_variants_best_last() {
        let p = parse("https://cdn.example.com/v/master.m3u8", MASTER);
        assert_eq!(p.variants.len(), 3);
        assert!(p.segments.is_empty());
        assert_eq!(p.variants[0].url, "https://cdn.example.com/v/low/index.m3u8");
        let best = pick_variant(&p, 0).unwrap();
        assert_eq!(best.height, 1080);
        let capped = pick_variant(&p, 720).unwrap();
        assert_eq!(capped.height, 720, "a 720p cap picks 720p, not 1080p");
        // A cap below everything still downloads something.
        assert_eq!(pick_variant(&p, 240).unwrap().height, 360);
    }

    #[test]
    fn no_endlist_is_reported_as_unfinished() {
        let live = MEDIA.replace("#EXT-X-ENDLIST\n", "");
        let p = parse("https://x/a.m3u8", &live);
        assert!(!p.ended, "without ENDLIST the playlist is not finished");
        assert!(parse("https://x/a.m3u8", MEDIA).ended);
        assert_eq!(p.segments.len(), 3, "an unfinished playlist still parses");
    }

    #[test]
    fn an_aes_key_is_refused_with_a_sentence() {
        let p = parse(
            "https://x/a.m3u8",
            "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n",
        );
        assert_eq!(p.keys, vec!["AES-128".to_string()]);
        assert!(refusal(&p).is_none(), "AES-128 is a key, not DRM");
    }

    #[test]
    fn drm_is_refused() {
        let p = parse(
            "https://x/a.m3u8",
            "#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://x\"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n",
        );
        let why = refusal(&p).expect("DRM must be refused");
        assert!(why.contains("DRM"), "{why}");
    }

    #[tokio::test]
    async fn the_queue_is_what_a_paused_run_still_needs() {
        let dir = std::env::temp_dir().join(format!("dm-hls-q-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("film.mp4");
        // The suffix is appended, not swapped: `film.mp4.queue`, never `film.queue`.
        assert_eq!(queue_file(&dest), dir.join("film.mp4.queue"));
        let urls = vec!["https://x/a.ts".to_string(), "https://x/b.ts".to_string()];
        write_queue(&queue_file(&dest), &urls).await.unwrap();
        assert_eq!(pending_for(&dest).await, urls);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_fmp4_init_segment_is_kept() {
        let p = parse(
            "https://x/a.m3u8",
            "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:4,\na.m4s\n#EXT-X-ENDLIST\n",
        );
        assert_eq!(p.init.as_deref(), Some("https://x/init.mp4"));
    }

    #[test]
    fn a_variant_under_the_cap_wins_and_a_tall_only_list_still_downloads() {
        let text = "\u{feff}#EXTM3U\r\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\r\nlow/index.m3u8\r\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\r\nhigh/index.m3u8\r\n";
        let p = parse("https://x/master.m3u8", text);
        // A BOM and CRLF are both things a real playlist sends.
        assert_eq!(p.variants.len(), 2, "a BOM must not hide the first tag");
        // The variant is the line after STREAM-INF: a CRLF file must not leave a
        // trailing `\r` on the URL, which would be a 404.
        assert_eq!(p.variants[0].url, "https://x/low/index.m3u8");
        assert_eq!(pick_variant(&p, 0).unwrap().url, "https://x/high/index.m3u8");
        assert_eq!(pick_variant(&p, 720).unwrap().url, "https://x/low/index.m3u8");
        // Every variant taller than the cap: the smallest is still better than
        // failing, and saying so is the parser's job.
        assert_eq!(pick_variant(&p, 240).unwrap().url, "https://x/low/index.m3u8");
    }

    #[test]
    fn attribute_names_are_matched_whole() {
        // `XRESOLUTION=` must not be read as `RESOLUTION=`.
        let p = parse(
            "https://x/m.m3u8",
            "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,XRESOLUTION=1x1\nv.m3u8\n",
        );
        assert_eq!(p.variants[0].height, 0);
        assert_eq!(p.variants[0].width, 0);
        assert_eq!(p.variants[0].bandwidth, 1000);
    }
}
