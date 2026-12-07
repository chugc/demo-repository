//! The download engine.
//!
//! A small, dependency-light segmented downloader. It is deliberately plain so
//! the interesting parts can be read in one sitting and tested without a
//! browser: probe, plan, fetch ranges in parallel, resume from what reached
//! disk, then verify.
//!
//! * **Probe** — `HEAD`, falling back to a one-byte `Range` GET. Records the
//!   size, whether ranges are supported, the filename and the content type.
//! * **Plan** — split the body into `parts` byte ranges (1…32; more than ~8 on
//!   one host is usually the server's limit, not ours).
//! * **Fetch** — N workers pull ranges into a preallocated file (`set_len`), each
//!   at its own offset. No part ever writes over another part's bytes.
//! * **Resume** — every finished part is recorded; a restart re-fetches only the
//!   unfinished ones, from the byte already on disk.
//! * **Verify** — a known size must match, otherwise the file is kept and the
//!   download is marked, not silently declared good.
//!
//! Where this needs the browser is the *first* hop only: a page cannot fetch
//! cross-origin bytes without CORS, so the UI's "download link" flow hands the
//! URL here and the file comes back through a 127.0.0.1 bridge that serves it
//! with `Content-Disposition: attachment`. After that it is a plain file.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::{Mutex, Notify};

use crate::state::{self, Task};

pub const MAX_PARTS: u32 = 32;
pub const MIN_PARTS: u32 = 1;

/// One HTTP client for the whole app: connection reuse is most of the speed on
/// many small ranges.
pub fn client() -> reqwest::Client {
    static ONCE: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    // `pool_max_idle_per_host(0)` would cost a handshake per part; the pool is
    // fine, the reason it must be idle-empty is in `probe`: a response body that
    // is never read keeps its connection checked out until the pool times out.
    ONCE.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(concat!("download manager/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(20))
            // A server that accepts the connection and then says nothing must
            // fail, not wait: without this, one stalled host hangs a worker (and
            // the window's progress bar) indefinitely.
            .read_timeout(Duration::from_secs(30))
            .pool_max_idle_per_host(MAX_PARTS as usize)
            .build()
            .expect("http client")
    })
    .clone()
}

#[derive(Debug, Clone, Serialize)]
pub struct Probe {
    pub url: String,
    pub final_url: String,
    pub name: String,
    pub size: u64,
    pub ranges: bool,
    pub mime: String,
    /// A watch page: the dialog offers qualities instead of a size, and the row
    /// says "video" rather than showing a part count that means nothing.
    #[serde(default)]
    pub page: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum EngineError {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("HTTP {0}")]
    Http(u16),
    #[error("{0}")]
    Net(#[from] reqwest::Error),
    #[error("the server did not send a size; this download cannot be split or resumed")]
    UnknownSize,
    #[error("cancelled")]
    Cancelled,
    /// A format this app will not fake: DRM, an encrypted playlist with no key,
    /// a stream that is not a file. The message is already a sentence for the
    /// window, so it is not wrapped again.
    #[error("{0}")]
    Refused(String),
}

/// Filename from `Content-Disposition`, else the URL's last path segment.
pub fn name_from(headers: &reqwest::header::HeaderMap, url: &str) -> String {
    if let Some(cd) = headers
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
    {
        // filename*=UTF-8''… first (RFC 5987), then the quoted form.
        if let Some(idx) = cd.to_ascii_lowercase().find("filename*=") {
            let mut rest = &cd[idx + "filename*=".len()..];
            if let Some(ticks) = rest.find("''") {
                rest = &rest[ticks + 2..];
            }
            let value = rest.split(';').next().unwrap_or("").trim().trim_matches('"');
            if let Ok(decoded) = percent_encoding::percent_decode_str(value).decode_utf8() {
                let cleaned = sanitize(&decoded);
                if !cleaned.is_empty() {
                    return cleaned;
                }
            }
        }
        if let Some(idx) = cd.to_ascii_lowercase().find("filename=") {
            let value = cd[idx + "filename=".len()..]
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches('"');
            let cleaned = sanitize(value);
            if !cleaned.is_empty() {
                return cleaned;
            }
        }
    }
    if let Ok(parsed) = url::Url::parse(url) {
        if let Some(segment) = parsed.path_segments().and_then(|s| s.last()) {
            let cleaned = sanitize(&percent_encoding::percent_decode_str(segment).decode_utf8_lossy());
            if !cleaned.is_empty() {
                return cleaned;
            }
        }
        if let Some(host) = parsed.host_str() {
            return sanitize(host);
        }
    }
    "download.bin".into()
}

/// Windows-safe file name: no path separators, no reserved characters, no
/// trailing dots or spaces, never `.`/`..`, and it must end non-empty.
pub fn sanitize(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for ch in name.chars() {
        match ch {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => out.push('_'),
            c if (c as u32) < 0x20 => {}
            c => out.push(c),
        }
    }
    let trimmed = out.trim().trim_end_matches('.').trim_end_matches(' ');
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    let stem = trimmed.split('.').next().unwrap_or("").to_ascii_uppercase();
    if reserved.contains(&stem.as_str()) {
        return format!("{trimmed}.file");
    }
    if trimmed.is_empty() {
        String::new()
    } else if trimmed.len() > 180 {
        // Keep the extension when shortening.
        let ext = Path::new(trimmed).extension().and_then(|e| e.to_str()).unwrap_or("");
        let keep = 170.min(trimmed.len());
        let cut = format!("{}.{}", &trimmed[..keep], ext);
        cut
    } else {
        trimmed.to_string()
    }
}

/// Ask the server what it will give us.
///
/// `identity` is the browser's headers for this host, when the extension caught
/// the link. Applying them is what makes a session-protected download work; see
/// `identity.rs`. An empty identity is the old behaviour, exactly.
pub async fn probe(url: &str, identity: &crate::identity::Identity) -> Result<Probe, EngineError> {
    let client = client();
    let mut res = identity.apply(client.head(url), url).send().await?;
    // Some CDNs answer HEAD with 405/403 but serve GET fine; fall back before
    // deciding the link is broken.
    if !res.status().is_success() {
        // Careful here: this answer is only used for its headers, so the body
        // must be dropped *and drained*. A body left unread keeps the
        // connection checked out of the pool, and the next request on this host
        // then waits for it — which looks like a hang, not a slow server.
        let mut probe_res = identity
            .apply(client.get(url).header(reqwest::header::RANGE, "bytes=0-0"), url)
            .send()
            .await?;
        // One byte was asked for; anything more is discarded.
        let _ = probe_res.chunk().await;
        res = probe_res;
    }
    if !res.status().is_success() && res.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        return Err(EngineError::Http(res.status().as_u16()));
    }
    let headers = res.headers().clone();
    let ranges = headers
        .get(reqwest::header::ACCEPT_RANGES)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.to_ascii_lowercase().contains("bytes"))
        .unwrap_or(false)
        || res.status() == reqwest::StatusCode::PARTIAL_CONTENT;

    // content-range: bytes 0-0/12345  → 12345
    let mut size = headers
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    if res.status() == reqwest::StatusCode::PARTIAL_CONTENT {
        if let Some(cr) = headers.get(reqwest::header::CONTENT_RANGE).and_then(|v| v.to_str().ok()) {
            if let Some(total) = cr.rsplit('/').next().and_then(|t| t.trim().parse::<u64>().ok()) {
                size = total;
            }
        }
        // A 0-0 answer's content-length is 1, not the file size.
        if size <= 1 {
            size = 0;
        }
    }

    let mime = headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();

    Ok(Probe {
        page: false,
        url: url.to_string(),
        final_url: res.url().to_string(),
        name: name_from(&headers, res.url().as_str()),
        size,
        ranges,
        mime,
    })
}

/// Runtime handles shared with the manager so pause/cancel reach the workers.
#[derive(Default)]
pub struct Control {
    pub cancelled: AtomicBool,
    pub paused: AtomicBool,
    pub notify: Notify,
}

impl Control {
    /// Shared with `hls`, which loops over segments and has to honour the same
    /// pause/cancel flags as the ranged path.
    pub(crate) fn stop_requested(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed) || self.paused.load(Ordering::Relaxed)
    }
}

/// What the UI hears while a transfer runs.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    Started {
        id: String,
        size: u64,
        parts: u32,
        ranges: bool,
        mime: String,
        name: String,
        path: String,
    },
    Progress {
        id: String,
        received: u64,
        total: u64,
        speed: u64,
        /// Per-part completion, 0…1, left to right. This is what makes the
        /// download bars in the UI show real segments instead of a decoration.
        segments: Vec<f32>,
    },
    Verifying {
        id: String,
    },
    Done {
        id: String,
        path: String,
        size: u64,
        elapsed: u64,
    },
    Paused {
        id: String,
        received: u64,
        total: u64,
    },
    Failed {
        id: String,
        error: String,
        resumable: bool,
    },
}

/// Where progress goes. `pub` because the integration tests drive the engine
/// directly, and a type they cannot name is a type they cannot use.
pub type Emit = Arc<dyn Fn(Event) + Send + Sync>;

/// Split `total` into `parts` contiguous ranges, inclusive of the last byte.
pub fn plan(total: u64, parts: u32) -> Vec<(u64, u64)> {
    let parts = parts.clamp(MIN_PARTS, MAX_PARTS).min(total.max(1) as u32).max(1);
    let chunk = total / parts as u64;
    let mut out = Vec::with_capacity(parts as usize);
    for i in 0..parts {
        let start = i as u64 * chunk;
        let end = if i + 1 == parts { total.saturating_sub(1) } else { start + chunk - 1 };
        out.push((start, end));
    }
    out
}

/// How many bytes of `total` were already written, given the recorded ranges.
pub fn resume_plan(total: u64, parts: u32, have: &[(u64, u64, u64)]) -> Vec<(u64, u64, u64)> {
    // `have` is `(start, end, done)` from the saved task. Rebuild the plan and
    // carry each part's progress, so a restart continues where it stopped.
    let base = plan(total, parts);
    base.into_iter()
        .map(|(start, end)| {
            let done = have
                .iter()
                .find(|(s, _, _)| *s == start)
                .map(|(_, _, d)| (*d).min(end - start + 1))
                .unwrap_or(0);
            (start, end, done)
        })
        .collect()
}

/// Fetch one range into `file` at its own offset, counting what reaches disk.
///
/// `done` is the byte count already on disk for this part (from a resume); the
/// counter starts there and is incremented as chunks land, so the UI's segments
/// and the resume record are both read from it rather than guessed.
#[allow(clippy::too_many_arguments)]
async fn fetch_part(
    client: reqwest::Client,
    url: String,
    file: Arc<Mutex<tokio::fs::File>>,
    control: Arc<Control>,
    start: u64,
    end: u64,
    done: u64,
    counter: Arc<AtomicU64>,
    speed_limit: Arc<AtomicU64>,
    identity: Arc<crate::identity::Identity>,
) -> Result<(), EngineError> {
    let mut cursor = start + done;
    let mut failures = 0u32;
    while cursor <= end {
        if control.cancelled.load(Ordering::Relaxed) {
            return Err(EngineError::Cancelled);
        }
        if control.paused.load(Ordering::Relaxed) {
            return Ok(());
        }
        // Each retry re-applies the identity: a resend is a new request and the
        // server has to see the same cookie or it is a 403 on the second try.
        let res = identity
            .apply(client.get(&url).header(reqwest::header::RANGE, format!("bytes={cursor}-{end}")), &url)
            .send()
            .await;
        let res = match res {
            Ok(r) => r,
            Err(err) => {
                failures += 1;
                // Retry only what is worth retrying: a refused connection or a
                // timeout can clear up, a malformed URL cannot.
                if failures > 5 || !(err.is_timeout() || err.is_connect()) {
                    return Err(EngineError::Net(err));
                }
                tokio::time::sleep(Duration::from_millis(250 * 2u64.pow(failures.min(4)))).await;
                continue;
            }
        };
        if res.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
            // The server says this range is already complete on its side.
            return Ok(());
        }
        if !res.status().is_success() {
            return Err(EngineError::Http(res.status().as_u16()));
        }

        let mut stream = res.bytes_stream();
        let mut failed_midstream = false;
        while let Some(chunk) = stream.next().await {
            let chunk = match chunk {
                Ok(c) => c,
                Err(err) => {
                    failures += 1;
                    if failures > 6 {
                        return Err(EngineError::Net(err));
                    }
                    failed_midstream = true;
                    break;
                }
            };
            if control.stop_requested() {
                // Keep what arrived: the counter already includes it, so a
                // resume continues from exactly this byte.
                return Ok(());
            }
            let room = (end - cursor + 1) as usize;
            let slice = if chunk.len() > room { chunk.slice(0..room) } else { chunk };
            {
                let mut fh = file.lock().await;
                fh.seek(std::io::SeekFrom::Start(cursor)).await?;
                fh.write_all(&slice).await?;
            }
            let n = slice.len() as u64;
            cursor += n;
            counter.fetch_add(n, Ordering::Relaxed);

            // Speed limit: n bytes at `limit` bytes/second costs n/limit seconds.
            let limit = speed_limit.load(Ordering::Relaxed);
            if limit > 0 {
                tokio::time::sleep(Duration::from_secs_f64(n as f64 / limit as f64)).await;
            }
            if cursor > end {
                break;
            }
        }
        if cursor > end {
            return Ok(());
        }
        if !failed_midstream {
            // The stream ended before the range did (a proxy cut it): ask for
            // the rest instead of declaring the file complete.
            failures += 1;
            if failures > 6 {
                return Err(EngineError::Http(200));
            }
            tokio::time::sleep(Duration::from_millis(250 * 2u64.pow(failures.min(4)))).await;
        }
    }
    Ok(())
}

/// Download `task` to `folder`, reporting through `emit`.
///
/// Every branch ends with exactly one terminal event (`Done`, `Paused` or
/// `Failed`), so the window never shows a spinner that will not stop.
/// Fetch a URL that might be an HLS playlist and parse it. `None` means "this is
/// an ordinary file, carry on"; an error means the playlist was fetched but is
/// not usable, and the caller stops with a sentence.
async fn fetch_playlist(
    url: &str,
    identity: &crate::identity::Identity,
) -> Result<Option<crate::hls::Playlist>, EngineError> {
    // The cheap test first: only `.m3u8` (with or without a query) and the two
    // playlist MIME types. A GET on every download to see whether it is a
    // playlist would double the requests for every file.
    let looks_like = {
        let path = url::Url::parse(url).map(|u| u.path().to_ascii_lowercase()).unwrap_or_default();
        path.ends_with(".m3u8") || path.ends_with(".m3u")
    };
    if !looks_like {
        return Ok(None);
    }
    let res = identity
        .apply(
            client()
                .get(url)
                .header(reqwest::header::ACCEPT, "application/vnd.apple.mpegurl,application/x-mpegurl,*/*"),
            url,
        )
        .send()
        .await
        .map_err(EngineError::Net)?;
    if !res.status().is_success() {
        return Err(EngineError::Http(res.status().as_u16()));
    }
    let body = res.text().await.map_err(EngineError::Net)?;
    // Some servers serve a login page or a JSON error with a `.m3u8` name.
    if !body.trim_start().starts_with("#EXTM3U") {
        return Err(EngineError::Refused(
            "that address does not serve a video playlist (the server sent something else)".into(),
        ));
    }
    Ok(Some(crate::hls::parse(url, &body)))
}

/// A `.m3u8` should become a `.mp4`, not a file no player opens.
fn hls_name(name: &str, url: &str) -> String {
    let base = if name.is_empty() || name == "download.bin" {
        crate::engine::name_from(&reqwest::header::HeaderMap::new(), url)
    } else {
        name.to_string()
    };
    let stem = base.rsplit_once('.').map(|(s, _)| s).unwrap_or(&base);
    format!("{stem}.mp4")
}

/// A YouTube watch page → one file.
///
/// Two paths, decided by what the page actually offers and by whether this
/// machine can join tracks:
///
///  * A progressive format (720p and below) is one request and one file.
///  * Otherwise the best video-only track and its audio are downloaded, and
///    `mux::join` makes one file out of them — the same thing every site that
///    offers "1080p" as a single file does. **Without ffmpeg they stay two
///    files** and the note says so: this app will not hand someone a silent
///    1080p video and call it done.
///
/// Nothing here transcodes or decodes a signature; only formats the page gives
/// directly are used, so what arrives is what YouTube served.
async fn youtube(id: &str, page: &str, folder: &Path, control: Arc<Control>, emit: Emit) -> Result<PathBuf, EngineError> {
    let video = match crate::ytdl::extract(page).await {
        Ok(v) => v,
        Err(why) => {
            emit(Event::Failed { id: id.to_string(), error: why.clone(), resumable: false });
            return Err(EngineError::Refused(why));
        }
    };
    if let Some(problem) = video.problem.clone() {
        emit(Event::Failed { id: id.to_string(), error: problem.clone(), resumable: false });
        return Err(EngineError::Refused(problem));
    }

    // One file already: nothing to join, nothing to explain.
    if let Some(format) = video.best_progressive().cloned() {
        let Some(url) = format.url.clone() else {
            let why = "the page listed a format but no address for it".to_string();
            emit(Event::Failed { id: id.to_string(), error: why.clone(), resumable: false });
            return Err(EngineError::Refused(why));
        };
        let dest = unique_path(folder, &video.file_name(&format.container));
        return crate::ytdl::download(id, &url, &dest, format.size, control, emit).await;
    }

    // No single file. Take the pair and join it — but only if joining is possible
    // on this machine, because otherwise the honest answer is two files.
    let Some((v, a)) = video.best_pair() else {
        let note = crate::ytdl::choices(&video).note;
        let why = if note.is_empty() {
            "this video has no downloadable format".to_string()
        } else {
            note
        };
        emit(Event::Failed { id: id.to_string(), error: why.clone(), resumable: false });
        return Err(EngineError::Refused(why));
    };
    let (Some(video_url), Some(audio_url)) = (v.url.clone(), a.url.clone()) else {
        let why = "the page listed a pair but no addresses for it".to_string();
        emit(Event::Failed { id: id.to_string(), error: why.clone(), resumable: false });
        return Err(EngineError::Refused(why));
    };
    let Some(ffmpeg) = crate::mux::find() else {
        // Say what is missing and what to do, in one message: a silent 1080p file
        // is the failure this whole module exists to avoid, and "install ffmpeg"
        // without a reason reads as a nag.
        let why = format!(
            "1080p is served as separate video and audio tracks. Install ffmpeg and this becomes one file; without it, download the 720p format instead. (looked for: {})",
            if cfg!(windows) { "ffmpeg.exe on PATH, C:\\ffmpeg\\bin" } else { "ffmpeg on PATH" }
        );
        emit(Event::Failed { id: id.to_string(), error: why.clone(), resumable: false });
        return Err(EngineError::Refused(why));
    };
    void_ffmpeg(&ffmpeg);

    let stem = video.file_name("mp4");
    let stem = stem.rsplit_once('.').map(|(s, _)| s).unwrap_or(&stem).to_string();
    let video_dest = unique_path(folder, &format!("{stem}.video.{}", v.container));
    let audio_dest = unique_path(folder, &format!("{stem}.audio.{}", if a.container == "webm" { "webm" } else { "m4a" }));

    // Both tracks, one after the other, under the *same* id: the window keeps one
    // row and its bar moves twice. The tracks are intermediates, so their `Done`
    // is held back — a row that says "finished" while half of it is still coming
    // is a lie the user would act on.
    let quiet = {
        let emit = emit.clone();
        Arc::new(move |event: Event| {
            if !matches!(event, Event::Done { .. }) {
                emit(event);
            }
        }) as Emit
    };
    if let Err(err) = crate::ytdl::download(id, &video_url, &video_dest, v.size, control.clone(), quiet.clone()).await {
        return Err(err);
    }
    if let Err(err) = crate::ytdl::download(id, &audio_url, &audio_dest, a.size, control.clone(), quiet.clone()).await {
        return Err(err);
    }

    let joined = unique_path(folder, &format!("{stem}.mp4"));
    match crate::mux::join(&video_dest, &audio_dest, &joined).await {
        Ok(path) => {
            // The two tracks were intermediates; leaving them behind is 200 MB of
            // duplicate for every 1080p download.
            let _ = tokio::fs::remove_file(&video_dest).await;
            let _ = tokio::fs::remove_file(&audio_dest).await;
            emit(Event::Done {
                id: id.to_string(),
                size: tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0),
                path: path.to_string_lossy().to_string(),
                elapsed: 0,
            });
            Ok(path)
        }
        Err(why) => {
            // The tracks are complete and on disk. That is a partial success the
            // user can finish by hand, so the files stay and the message says how.
            let msg = format!(
                "{why}. The two tracks are downloaded and kept: {} and {}",
                video_dest.display(),
                audio_dest.display()
            );
            emit(Event::Failed { id: id.to_string(), error: msg.clone(), resumable: false });
            Err(EngineError::Refused(msg))
        }
    }
}

/// Keep the found path alive in the log, so a support question ("which ffmpeg?")
/// has an answer without a debugger. Deliberately not in the UI.
fn void_ffmpeg(path: &std::path::Path) {
    eprintln!("youtube: joining with {}", path.display());
}

pub async fn run(
    task: Task,
    folder: PathBuf,
    control: Arc<Control>,
    emit: Emit,
    speed_limit: u64,
) -> Result<PathBuf, EngineError> {
    // The task carries the browser's identity when the extension caught it; a
    // task typed into the window carries none, and behaves exactly as before.
    let identity = Arc::new(task.identity.clone());
    run_with(task, folder, control, emit, speed_limit, identity).await
}

/// `run`, with an identity supplied by the caller rather than carried by the
/// task — the window's own downloads pass the default, and tests pass whatever
/// the fixture server is checking.
pub async fn run_with(
    task: Task,
    folder: PathBuf,
    control: Arc<Control>,
    emit: Emit,
    speed_limit: u64,
    identity: Arc<crate::identity::Identity>,
) -> Result<PathBuf, EngineError> {
    let id = task.id.clone();
    let probe = match probe(&task.url, &identity).await {
        Ok(p) => p,
        Err(EngineError::Http(code)) => {
            emit(Event::Failed { id, error: friendly_http(code), resumable: false });
            return Err(EngineError::Http(code));
        }
        Err(err) => {
            // `Refused` already holds a sentence ("this stream is protected…"),
            // so it is shown as is rather than wrapped.
            emit(Event::Failed { id, error: err.to_string(), resumable: false });
            return Err(err);
        }
    };

    let name = if task.name.is_empty() { probe.name.clone() } else { sanitize(&task.name) };
    tokio::fs::create_dir_all(&folder).await?;

    // A watch page is not a file either, and it is the case a download manager
    // is asked for most often. Before any of the file paths, ask the page what
    // it is offering and download the best single-file format it lists. A page
    // that offers nothing usable says why, in one sentence.
    if crate::ytdl::is_watch_page(&task.url) {
        return youtube(&id, &task.url, &folder, control, emit).await;
    }

    // A playlist is a list of segments, not a file with a length: it has to be
    // read and each segment fetched in order. Doing that here, before the sized
    // path, is what turns a `.m3u8` from "a 2 KB text file that does not play"
    // into a video.
    // A playlist that is not a playlist (a login page served with an `.m3u8`
    // name) is a refusal with a sentence, and the window has to hear it — a task
    // that stops without an event would sit there looking busy.
    let playlist = match fetch_playlist(&probe.final_url, &identity).await {
        Ok(p) => p,
        Err(err) => {
            emit(Event::Failed { id: id.clone(), error: err.to_string(), resumable: false });
            return Err(err);
        }
    };
    if let Some(mut playlist) = playlist {
        let dest = unique_path(&folder, &hls_name(&name, &probe.final_url));
        // A media playlist with no ENDLIST is still being appended to, i.e. a
        // live stream. That is the only signal the format gives, so `live` is
        // decided here rather than inside the parser.
        playlist.live = !playlist.ended && !playlist.segments.is_empty();
        return crate::hls::download(&id, &probe.final_url, &dest, playlist, 0, control, emit, identity).await;
    }

    // No size or no ranges: one stream straight to the file. Slower, but honest
    // — and it works on the many servers that answer `Accept-Ranges: none`.
    if probe.size == 0 || !probe.ranges {
        let dest = unique_path(&folder, &name);
        let url = probe.final_url.clone();
        return single_stream(&id, &url, &dest, probe, control, emit, identity).await;
    }

    let total = probe.size;
    let parts = if task.parts == 0 { 8 } else { task.parts.clamp(MIN_PARTS, MAX_PARTS) };

    // A resume record from an earlier run of the same URL wins: it knows where
    // the file is and how far each part got. Otherwise start a clean plan with a
    // unique name, so an existing file is never overwritten.
    let saved = state::load_resume(&task.url).filter(|r| r.total == total);
    let (ranges, part_path, dest) = match saved {
        // Reuse the recorded partition size, so every start offset still lines
        // up with the bytes already on disk.
        Some(record) => {
            let parts = (record.ranges.len() as u32).clamp(MIN_PARTS, MAX_PARTS);
            (
                resume_plan(total, parts, &record.ranges),
                PathBuf::from(record.path),
                PathBuf::from(record.dest),
            )
        }
        None => {
            let dest = unique_path(&folder, &name);
            let part = part_path_for(&dest);
            (
                plan(total, parts).into_iter().map(|(s, e)| (s, e, 0)).collect::<Vec<_>>(),
                part,
                dest,
            )
        }
    };

    // Bytes land in `<name>.part`; only a verified download gets the real name.
    // That way a paused or crashed transfer can never look like a finished file
    // in Explorer — and it cannot be opened as one.
    let file = tokio::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&part_path)
        .await?;
    file.set_len(total).await?;

    // One counter per part: the single source of truth for both the progress
    // bars and the resume record. Summing them is the received total, so a
    // paused worker can never double-count a byte.
    let counters: Vec<Arc<AtomicU64>> = ranges
        .iter()
        .map(|(_, _, done)| Arc::new(AtomicU64::new(*done)))
        .collect();
    let windows: Vec<(u64, u64)> = ranges.iter().map(|(s, e, _)| (*s, *e)).collect();

    emit(Event::Started {
        id: id.clone(),
        size: total,
        parts: ranges.len() as u32,
        ranges: true,
        mime: probe.mime.clone(),
        // Show the name it is going to have, not the temporary one.
        name: dest.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        path: dest.to_string_lossy().to_string(),
    });

    let file = Arc::new(Mutex::new(file));
    let limit = Arc::new(AtomicU64::new(speed_limit));

    // Progress ticker: one task emits, so the UI never sees interleaved writes.
    // Its own stop flag, because it must also stop when the transfer *finishes*:
    // waiting on a ticker that only quits on pause/cancel is a hang on every
    // successful download.
    let tick_stop = Arc::new(AtomicBool::new(false));
    let ticker = {
        let emit = emit.clone();
        let control = control.clone();
        let counters = counters.clone();
        let windows = windows.clone();
        let id = id.clone();
        let tick_stop = tick_stop.clone();
        tokio::spawn(async move {
            let mut last_total = 0u64;
            let mut last_at = Instant::now();
            loop {
                // The first tick happens immediately: a small file can finish
                // inside one interval, and a download with no progress event at
                // all would leave the window's bar empty until it jumps to done.
                tokio::time::sleep(Duration::from_millis(if last_at.elapsed() < Duration::from_millis(5) {
                    20
                } else {
                    350
                }))
                .await;
                if control.stop_requested() || tick_stop.load(Ordering::Relaxed) {
                    break;
                }
                let now: Vec<u64> = counters.iter().map(|c| c.load(Ordering::Relaxed)).collect();
                let received: u64 = now.iter().sum();
                let elapsed = last_at.elapsed().as_secs_f64().max(0.001);
                let speed = if received >= last_total {
                    ((received - last_total) as f64 / elapsed) as u64
                } else {
                    0
                };
                last_total = received;
                last_at = Instant::now();
                let segments = now
                    .iter()
                    .zip(windows.iter())
                    .map(|(done, (start, end))| {
                        let len = (end - start + 1).max(1) as f32;
                        (*done as f32 / len).clamp(0.0, 1.0)
                    })
                    .collect();
                emit(Event::Progress { id: id.clone(), received, total, speed, segments });
            }
        })
    };

    // One worker per part. The parts are disjoint byte windows in one file, so
    // they cannot collide.
    let mut workers = Vec::with_capacity(ranges.len());
    for (index, (start, end, done)) in ranges.iter().copied().enumerate() {
        let url = probe.final_url.clone();
        let file = file.clone();
        let control = control.clone();
        let limit = limit.clone();
        let counter = counters[index].clone();
        let identity = identity.clone();
        workers.push(tokio::spawn(async move {
            fetch_part(client(), url, file, control, start, end, done, counter, limit, identity).await
        }));
    }

    let mut first_error: Option<EngineError> = None;
    for worker in workers {
        match worker.await {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                if first_error.is_none() {
                    first_error = Some(err);
                }
            }
            Err(err) => {
                if first_error.is_none() {
                    first_error = Some(EngineError::Io(std::io::Error::other(err.to_string())));
                }
            }
        }
    }
    // The workers are done: stop the ticker before deciding the outcome.
    tick_stop.store(true, Ordering::Relaxed);
    let _ = ticker.await;

    // Flush before deciding anything: the byte counts above are only promises
    // until the file has them.
    {
        let fh = file.lock().await;
        let _ = fh.sync_all().await;
    }

    if control.paused.load(Ordering::Relaxed) {
        let ranges: Vec<(u64, u64, u64)> = windows
            .iter()
            .zip(counters.iter())
            .map(|((s, e), c)| (*s, *e, c.load(Ordering::Relaxed)))
            .collect();
        let received: u64 = ranges.iter().map(|(_, _, d)| *d).sum();
        state::save_resume(&task.url, total, &part_path, &dest, &ranges).await;
        emit(Event::Paused { id, received, total });
        return Ok(part_path);
    }
    if control.cancelled.load(Ordering::Relaxed) {
        // A cancel is "I do not want this file", so the bytes go too — leaving a
        // gigabyte `.part` behind with no row pointing at it is worse than
        // restarting another day.
        let _ = tokio::fs::remove_file(&part_path).await;
        state::clear_resume(&task.url).await;
        return Err(EngineError::Cancelled);
    }
    if let Some(err) = first_error {
        // Keep the resume record: most failures are a flaky connection, and the
        // bytes that did arrive are worth keeping.
        let ranges: Vec<(u64, u64, u64)> = windows
            .iter()
            .zip(counters.iter())
            .map(|((s, e), c)| (*s, *e, c.load(Ordering::Relaxed)))
            .collect();
        state::save_resume(&task.url, total, &part_path, &dest, &ranges).await;
        emit(Event::Failed { id, error: err.to_string(), resumable: true });
        return Err(err);
    }

    emit(Event::Verifying { id: id.clone() });
    let on_disk = tokio::fs::metadata(&part_path).await.map(|m| m.len()).unwrap_or(0);
    if on_disk != total {
        let err = format!("the file is {on_disk} bytes but the server said {total}");
        emit(Event::Failed { id, error: err.clone(), resumable: true });
        return Err(EngineError::Io(std::io::Error::other(err)));
    }
    tokio::fs::rename(&part_path, &dest).await?;
    state::clear_resume(&task.url).await;
    emit(Event::Done { id, path: dest.to_string_lossy().to_string(), size: total, elapsed: 0 });
    Ok(dest)
}

pub(crate) fn friendly_http(code: u16) -> String {
    match code {
        401 | 403 => "The server refused the request (403). It may need a sign-in, or it blocks this app.".into(),
        404 => "The file is not there any more (404).".into(),
        429 => "The server is rate-limiting this connection (429). Try again in a minute.".into(),
        c if c >= 500 => format!("The server had an error ({c}). Try again later."),
        c => format!("The server answered {c}."),
    }
}

/// `name`, or `name (2).ext`, `name (3).ext` … — never overwrites.
pub fn unique_path(folder: &Path, name: &str) -> PathBuf {
    let first = folder.join(name);
    if !first.exists() {
        return first;
    }
    let path = Path::new(name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("download");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    for i in 2..10_000 {
        let candidate = if ext.is_empty() {
            folder.join(format!("{stem} ({i})"))
        } else {
            folder.join(format!("{stem} ({i}).{ext}"))
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    folder.join(format!("{stem}-{}", uuid::Uuid::new_v4()))
}

/// No range support (or unknown size): one GET, streamed to disk. This is also
/// the fallback when a server answers ranges on HEAD but not on GET, which some
/// misconfigured CDNs do.
async fn single_stream(
    id: &str,
    url: &str,
    dest: &Path,
    probe: Probe,
    control: Arc<Control>,
    emit: Emit,
    identity: Arc<crate::identity::Identity>,
) -> Result<PathBuf, EngineError> {
    let part_path = part_path_for(dest);
    // Resume a single stream too, and honestly: if the server will serve a
    // `Range` from where the file stops, continue; if it will not, start over
    // and say so, instead of appending bytes into a corrupt file.
    let mut have = tokio::fs::metadata(&part_path).await.map(|m| m.len()).unwrap_or(0);
    if probe.size > 0 && have > probe.size {
        have = 0;
    }
    emit(Event::Started {
        id: id.to_string(),
        size: probe.size,
        parts: 1,
        ranges: false,
        mime: probe.mime.clone(),
        name: dest.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        path: dest.to_string_lossy().to_string(),
    });

    let mut request = identity.apply(client().get(url), url);
    if have > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let res = request.send().await?;
    let resuming = have > 0 && res.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    if have > 0 && !resuming {
        // No range support: the body is the whole file, so the old bytes are
        // useless. Truncate rather than glue two copies together.
        have = 0;
    }
    if !res.status().is_success() && res.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        let code = res.status().as_u16();
        emit(Event::Failed { id: id.to_string(), error: friendly_http(code), resumable: false });
        return Err(EngineError::Http(code));
    }

    let total = probe.size.max(res.content_length().unwrap_or(0) + have);
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(!resuming)
        .open(&part_path)
        .await?;
    if resuming {
        file.seek(std::io::SeekFrom::Start(have)).await?;
    }

    let mut received = have;
    let started = Instant::now();
    let mut last_at = Instant::now();
    let mut last = have;
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        if control.stop_requested() {
            file.flush().await?;
            let _ = file.sync_all().await;
            let inside = probe.size > 0 && received < probe.size;
            let event = if control.paused.load(Ordering::Relaxed) || inside {
                // Keep the `.part` file: a later run continues from `received`.
                Event::Paused { id: id.to_string(), received, total }
            } else {
                Event::Failed {
                    id: id.to_string(),
                    error: "cancelled".into(),
                    resumable: false,
                }
            };
            if control.cancelled.load(Ordering::Relaxed) {
                drop(file);
                let _ = tokio::fs::remove_file(&part_path).await;
            }
            emit(event);
            return Ok(part_path);
        }
        file.write_all(&chunk).await?;
        received += chunk.len() as u64;
        if last_at.elapsed() >= Duration::from_millis(400) {
            let elapsed = last_at.elapsed().as_secs_f64().max(0.001);
            let speed = ((received - last) as f64 / elapsed) as u64;
            last = received;
            last_at = Instant::now();
            emit(Event::Progress {
                id: id.to_string(),
                received,
                total,
                speed,
                segments: vec![if total > 0 { (received as f32 / total as f32).min(1.0) } else { 0.0 }],
            });
        }
    }
    file.flush().await?;
    file.sync_all().await?;
    drop(file);

    emit(Event::Verifying { id: id.to_string() });
    let on_disk = tokio::fs::metadata(&part_path).await.map(|m| m.len()).unwrap_or(0);
    // A size the server never gave (chunked responses) cannot be verified; a
    // size it did give can, and then the name is safe to use.
    if probe.size > 0 && on_disk != probe.size {
        let err = format!("the file is {on_disk} bytes but the server said {}", probe.size);
        emit(Event::Failed { id: id.to_string(), error: err.clone(), resumable: true });
        return Err(EngineError::Io(std::io::Error::other(err)));
    }
    tokio::fs::rename(&part_path, dest).await?;
    emit(Event::Done {
        id: id.to_string(),
        path: dest.to_string_lossy().to_string(),
        size: on_disk,
        elapsed: started.elapsed().as_secs(),
    });
    Ok(dest.to_path_buf())
}

/// The in-progress name for a download: `<name>.part`, unique like the target.
fn part_path_for(dest: &Path) -> PathBuf {
    let mut part = dest.as_os_str().to_os_string();
    part.push(".part");
    PathBuf::from(part)
}

/// Save a finished task into the app's own list file next to the download, so a
/// restart can resume. The UI keeps its own copy (localStorage); this is the
/// durable one.
pub async fn record(task: &Task) {
    let dir = crate::paths::state_dir();
    let _ = tokio::fs::create_dir_all(&dir).await;
    let _ = state::write_task(&dir, task).await;
}

/// A link the extension caught, queued for the window to pick up. The engine is
/// the one place that knows what "a download" is, so the queue lives beside it
/// rather than in the bridge that received it.
pub fn queue_from_extension(url: String, name: String) -> bool {
    queue_from_extension_with(url, name, crate::identity::Identity::default())
}

/// The same, with the browser's identity for the link. This is the path that
/// makes a session-protected download work: the cookie the browser used is sent
/// with the app's own request, and only to the host it belongs to.
pub fn queue_from_extension_with(
    url: String,
    name: String,
    identity: crate::identity::Identity,
) -> bool {
    if url.trim().is_empty() {
        return false;
    }
    crate::bridge::push_queued_with(url, name, identity);
    true
}

/// Probe is also used by the UI's "detect" action, where a failure must read as
/// a sentence rather than a debug string.
pub async fn probe_for_ui(url: &str) -> Result<Probe, String> {
    match probe(url, &crate::identity::Identity::default()).await {
        Ok(p) => Ok(p),
        // A playlist has no Content-Length worth showing and is not a file the
        // window should offer to split into parts: the dialog shows "stream",
        // the row shows a stripe, and the extension names it `<stem>.mp4`.
        Err(EngineError::Http(code)) => Err(friendly_http(code)),
        Err(EngineError::Refused(why)) => Err(why),
        Err(err) => Err(err.to_string()),
    }
}

/// What the new-download dialog should say about a URL, before anything is
/// downloaded: the real probe when it works, and for a playlist the honest
/// "no size, this is a stream" answer instead of a 200 OK with `size: 0` that
/// looks like a broken link.
/// Everything a watch page offers, for the dialog: the title, the qualities, and
/// the sentence about whatever is missing. `Err` is already a sentence.
pub async fn video_for_ui(url: &str) -> Result<crate::ytdl::Options, String> {
    let video = crate::ytdl::extract(url).await?;
    if let Some(problem) = video.problem.clone() {
        return Err(problem);
    }
    let options = crate::ytdl::choices(&video);
    if options.choices.is_empty() {
        return Err(if options.note.is_empty() {
            "this video offers no downloadable format".to_string()
        } else {
            options.note.clone()
        });
    }
    Ok(options)
}

pub async fn describe_for_ui(url: &str) -> Result<Probe, String> {
    // A watch page has a title, not a size: the dialog names it so the row does
    // not say "watch" with a question mark next to it.
    if crate::ytdl::is_watch_page(url) {
        let video = crate::ytdl::extract(url).await?;
        if let Some(problem) = video.problem {
            return Err(problem);
        }
        return Ok(Probe {
            url: url.to_string(),
            final_url: url.to_string(),
            name: video.file_name("mp4"),
            size: 0,
            ranges: false,
            mime: "video/youtube".to_string(),
            page: true,
        });
    }
    let mut probe = probe_for_ui(url).await?;
    let is_playlist = {
        let path = url::Url::parse(url).map(|u| u.path().to_ascii_lowercase()).unwrap_or_default();
        path.ends_with(".m3u8") || path.ends_with(".m3u")
    };
    if is_playlist {
        probe.name = hls_name(&probe.name, &probe.final_url);
        probe.size = 0;
        probe.ranges = false;
        probe.mime = "application/vnd.apple.mpegurl".to_string();
    }
    Ok(probe)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub folder: String,
    pub parts: u32,
    pub max_concurrent: u32,
    pub speed_limit: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            folder: dirs::download_dir()
                .or_else(dirs::home_dir)
                .unwrap_or_else(|| PathBuf::from("."))
                .to_string_lossy()
                .to_string(),
            parts: 8,
            max_concurrent: 3,
            speed_limit: 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_covers_every_byte_exactly_once() {
        for total in [1u64, 2, 7, 100, 1_000_000, 4_294_967_296] {
            for parts in [1u32, 2, 3, 8, 32] {
                let ranges = plan(total, parts);
                assert_eq!(ranges.first().unwrap().0, 0, "must start at 0");
                assert_eq!(ranges.last().unwrap().1, total - 1, "must end at the last byte");
                let mut expected = 0;
                for (i, (start, end)) in ranges.iter().enumerate() {
                    assert_eq!(*start, expected, "gap or overlap at part {i} ({total}/{parts})");
                    assert!(end >= start, "empty part {i}");
                    expected = end + 1;
                }
                assert_eq!(expected, total, "not all bytes covered ({total}/{parts})");
            }
        }
    }

    #[test]
    fn plan_never_creates_more_parts_than_bytes() {
        let ranges = plan(3, 32);
        assert_eq!(ranges.len(), 3);
    }

    #[test]
    fn resume_keeps_progress_and_does_not_double_count() {
        let have = vec![(0, 99, 100), (100, 199, 40), (200, 299, 0)];
        let ranges = resume_plan(300, 3, &have);
        assert_eq!(ranges[0], (0, 99, 100));
        assert_eq!(ranges[1], (100, 199, 40));
        assert_eq!(ranges[2], (200, 299, 0));
        // A part that claims more than it holds is clamped, so the file is not
        // written past its own end.
        let clamped = resume_plan(300, 3, &[(0, 99, 999), (100, 199, 0), (200, 299, 0)]);
        assert_eq!(clamped[0].2, 100);
    }

    #[test]
    fn a_playlist_is_saved_as_an_mp4() {
        // The obvious case, and the one the extension produces: it names the
        // stream `<stem>.mp4` itself, and that must not become `index.mp4.mp4`.
        assert_eq!(hls_name("lecture.mp4", "https://x/index.m3u8"), "lecture.mp4");
        assert_eq!(hls_name("lecture.m3u8", "https://x/index.m3u8"), "lecture.mp4");
        // No name at all falls back to the URL, with the playlist suffix swapped.
        assert_eq!(hls_name("", "https://x/live/index.m3u8"), "index.mp4");
        // A name with no extension keeps its text and gains one.
        assert_eq!(hls_name("class-7", "https://x/a.m3u8"), "class-7.mp4");
        // A dotted stem only loses the last part.
        assert_eq!(hls_name("week.7.lecture", "https://x/a.m3u8"), "week.7.mp4");
    }

    #[test]
    fn sanitize_blocks_paths_and_reserved_names() {
        assert_eq!(sanitize("../../etc/passwd"), ".._.._etc_passwd");
        assert_eq!(sanitize("a:b*c?d"), "a_b_c_d");
        assert_eq!(sanitize("trailing.  "), "trailing");
        assert_eq!(sanitize("CON"), "CON.file");
        assert_eq!(sanitize(""), "");
        assert!(!sanitize("x\u{0}y").contains('\u{0}'));
        let long = "a".repeat(400);
        assert!(sanitize(&long).len() <= 185);
    }

    #[test]
    fn name_comes_from_content_disposition_before_the_url() {
        use reqwest::header::{HeaderMap, HeaderValue, CONTENT_DISPOSITION};
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_DISPOSITION, HeaderValue::from_static("attachment; filename=\"report final.pdf\""));
        assert_eq!(name_from(&headers, "https://h/a/b"), "report final.pdf");

        headers.insert(
            CONTENT_DISPOSITION,
            HeaderValue::from_static("attachment; filename*=UTF-8''%E0%A6%AC%E0%A6%87.pdf"),
        );
        assert_eq!(name_from(&headers, "https://h/x"), "বই.pdf");

        let empty = HeaderMap::new();
        assert_eq!(name_from(&empty, "https://h/files/lecture-4.mp4?token=1"), "lecture-4.mp4");
        assert_eq!(name_from(&empty, "https://example.com/"), "example.com");
    }
}
