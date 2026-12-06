//! A watch page → a file. The part of a "YouTube downloader site" that is
//! actually technical.
//!
//! Everything before this module could take a URL that *is* a file (or a
//! playlist of them). A YouTube watch page is not: it is HTML, and the video
//! behind it is described in a JSON blob that the player reads at runtime. The
//! sites this mirrors (YtGot, FileShot, Zeemo) do one thing between the paste
//! and the download: they ask the platform for that description and pull the
//! stream URLs out of it.
//!
//! That is what `extract` does, and nothing more:
//!
//!  * send a normal browser `GET` for the watch page (no login, no cookies);
//!  * find `ytInitialPlayerResponse` and read `streamingData`;
//!  * turn the progressive (`https://…mime=video/mp4…`) and adaptive formats into
//!    a list with quality, codec, size and whether audio is inside;
//!  * say, in a sentence, when the answer is "no" — a sign-in wall, a
//!    cipher-only stream, a live broadcast, a region block.
//!
//! Two hard limits are stated in the code rather than hidden, because a
//! downloader that lies about them wastes the user's time:
//!
//!  * **A high-resolution video and its audio are separate streams.** Asking for
//!    one URL gives a silent 1080p file. This app has no muxer, so it offers the
//!    progressive (audio+video) formats, and for the higher ones it offers the
//!    pair plus the one command that joins them (`ffmpeg -i v -i a -c copy`).
//!  * **Some formats arrive signature-scrambled** (`signatureCipher`). Decoding
//!    them is the player's JavaScript, which changes every few weeks; rather than
//!    ship a decoder that quietly breaks, those formats are marked and the direct
//!    ones are used. In 2026 most progressive formats are still direct, so this
//!    costs resolution, not the whole download.
//!
//! The network calls go through `crate::engine::client`, so the same timeouts
//! and the same "public address only" rule apply as everywhere else.

use std::sync::Arc;
use std::time::Instant;

use futures_util::StreamExt;
use tokio::io::AsyncWriteExt;

use crate::bridge::is_public_http;
use crate::engine::{client, friendly_http, Control, EngineError, Emit, Event};

/// One downloadable track, as the page describes it.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Format {
    /// `137`, `22`, `140` — stable across videos, so it is worth showing.
    pub itag: u64,
    /// `video/mp4; codecs="avc1.640028"` → `mp4`.
    pub container: String,
    pub codec: String,
    /// `video`, `audio`, or `both` (progressive: audio is inside the file).
    pub kind: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    /// Bytes, from `contentLength`. `0` when the page did not say.
    pub size: u64,
    /// The bitrate the page reports, for picking one of two same-size formats.
    pub bitrate: u64,
    /// Audio inside this file: a progressive format, playable on its own.
    pub with_audio: bool,
    /// The playable URL, when the page gave one directly.
    pub url: Option<String>,
    /// `true` when the URL needs the player's JavaScript to unscramble. Kept in
    /// the list so the UI can say "not this one" instead of the user wondering
    /// why 1080p is missing.
    pub scrambled: bool,
}

/// Everything the page said that is worth acting on.
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct Video {
    pub id: String,
    pub title: String,
    pub author: String,
    /// Seconds. `0` when the page did not say.
    pub duration: u64,
    pub thumbnail: String,
    /// Best first.
    pub formats: Vec<Format>,
    /// Subtitles/captions, as `(language, url)`, when the page lists them.
    pub captions: Vec<(String, String)>,
    /// A sentence the window can show when there is nothing to download.
    pub problem: Option<String>,
}

impl Video {
    /// The best format that is a single playable *video* file (audio inside).
    ///
    /// `kind == "both"` matters: an audio-only track also reports "audio is
    /// inside", and offering a `.m4a` as the video download is the kind of bug
    /// that only shows up after the file has finished arriving.
    pub fn best_progressive(&self) -> Option<&Format> {
        self.formats
            .iter()
            .filter(|f| f.kind == "both" && f.url.is_some())
            .max_by_key(|f| (f.height, f.bitrate))
    }

    /// The best audio-only track — a podcast, or the second half of a 1080p pair.
    pub fn best_audio(&self) -> Option<&Format> {
        self.formats
            .iter()
            .filter(|f| f.kind == "audio" && f.url.is_some())
            .max_by_key(|f| f.bitrate)
    }

    /// The video-only format with the highest resolution that has a URL, and the
    /// best audio-only one to go with it — the pair a muxer would join.
    pub fn best_pair(&self) -> Option<(&Format, &Format)> {
        let video = self
            .formats
            .iter()
            .filter(|f| f.kind == "video" && f.url.is_some())
            .max_by_key(|f| (f.height, f.bitrate))?;
        let audio = self
            .formats
            .iter()
            .filter(|f| f.kind == "audio" && f.url.is_some())
            .max_by_key(|f| f.bitrate)?;
        Some((video, audio))
    }

    /// A name a file can have: the title, cleaned, with the container's own
    /// extension. Windows rules are the strictest of the three platforms, so
    /// `engine::sanitize` is the one that decides.
    pub fn file_name(&self, container: &str) -> String {
        let stem = crate::engine::sanitize(&self.title);
        let stem = if stem.is_empty() { format!("video-{}", self.id) } else { stem };
        format!("{stem}.{}", if container.is_empty() { "mp4" } else { container })
    }
}

/// Is this URL a watch page rather than a file?
///
/// Deliberately narrow: `youtu.be/<id>`, `youtube.com/watch?v=`, `/shorts/`,
/// `/live/`, `/embed/`. A `googlevideo` URL is *not* — that is a stream already,
/// and it goes through the ordinary download path (or is refused there, with a
/// reason).
pub fn is_watch_page(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else { return false };
    let host = parsed.host_str().unwrap_or("").trim_start_matches("www.").to_ascii_lowercase();
    let path = parsed.path().to_ascii_lowercase();
    match host.as_str() {
        "youtube.com" | "m.youtube.com" | "music.youtube.com" => {
            path == "/watch" || path.starts_with("/shorts/") || path.starts_with("/live/") || path.starts_with("/embed/")
        }
        "youtu.be" => path.trim_matches('/').split('/').next().map(|s| !s.is_empty()).unwrap_or(false),
        _ => false,
    }
}

/// The video id in a watch URL, if there is one.
pub fn video_id(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let host = parsed.host_str()?.trim_start_matches("www.").to_ascii_lowercase();
    if host == "youtu.be" {
        return parsed.path().trim_matches('/').split('/').next().filter(|s| !s.is_empty()).map(|s| s.to_string());
    }
    let path = parsed.path().to_ascii_lowercase();
    for prefix in ["/shorts/", "/live/", "/embed/"] {
        if let Some(rest) = path.strip_prefix(prefix) {
            return rest.split('/').next().filter(|s| !s.is_empty()).map(|s| s.to_string());
        }
    }
    parsed
        .query_pairs()
        .find(|(k, _)| k == "v")
        .map(|(_, v)| v.to_string())
        .filter(|v| !v.is_empty())
}

/// What the window sees after "look at this link".
#[derive(Debug, Clone, serde::Serialize)]
pub struct Options {
    pub title: String,
    pub author: String,
    pub duration: u64,
    pub thumbnail: String,
    /// One line per choice, in the order the UI should show them.
    pub choices: Vec<Choice>,
    /// The honest sentence about anything not offered.
    pub note: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Choice {
    /// `progressive` (one file), `video` / `audio` (a pair to be joined).
    pub kind: String,
    pub label: String,
    pub itag: u64,
    pub height: u32,
    pub size: u64,
    /// The URL the app would download.
    pub url: String,
    /// For a pair: the other half, so the UI can offer "both" and say one command.
    pub pair_url: Option<String>,
    /// Container of the paired audio (`mp4`/`webm`), so the app can name the
    /// second file without guessing from the URL.
    pub pair_container: String,
}

// --------------------------------------------------------------- the page

/// The description the player embeds in the watch page.
///
/// `ytInitialPlayerResponse` is assigned exactly once, as a JSON object, and the
/// rest of the page follows it. Scanning for the matching brace is what makes
/// this survive a page that changes around it — a regex cannot match nested
/// JSON, and a fixed-offset slice breaks on the first redesign.
pub fn player_response_json(html: &str) -> Option<&str> {
    const MARK: &str = "ytInitialPlayerResponse";
    let mut from = 0usize;
    while let Some(at) = html[from..].find(MARK) {
        let start = from + at + MARK.len();
        from = start;
        // `var ytInitialPlayerResponse = {`, or `"ytInitialPlayerResponse":{`.
        let Some(open_rel) = html[start..].find('{') else { return None };
        let open = start + open_rel;
        // Nothing but `= `, `: ` or whitespace may sit between the name and `{`,
        // otherwise this was a different mention of the word (a script tag URL).
        let between = &html[start..open];
        if !between.chars().all(|c| c.is_whitespace() || c == '=' || c == ':') {
            continue;
        }
        if let Some(end) = matching_brace(html, open) {
            return Some(&html[open..=end]);
        }
    }
    None
}

/// Index of the `}` that closes the `{` at `open`, counting quotes and escapes
/// so a brace inside a title ("{") does not end the object early.
fn matching_brace(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (i, &b) in bytes.iter().enumerate().skip(open) {
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

/// Turn the player response into formats.
pub fn parse_player_response(json: &str) -> Video {
    let Ok(root) = serde_json::from_str::<serde_json::Value>(json) else {
        return Video { problem: Some("the page described the video in a form this app could not read".into()), ..Default::default() };
    };
    let mut out = Video::default();

    if let Some(details) = root.get("videoDetails") {
        out.id = details.get("videoId").and_then(|v| v.as_str()).unwrap_or("").to_string();
        out.title = details.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
        out.author = details.get("author").and_then(|v| v.as_str()).unwrap_or("").to_string();
        out.duration = details
            .get("lengthSeconds")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
    }
    if let Some(thumbs) = root.pointer("/videoDetails/thumbnail/thumbnails").and_then(|v| v.as_array()) {
        // The last one is the largest.
        if let Some(best) = thumbs.last() {
            out.thumbnail = best.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        }
    }

    // A sign-in wall, a private video, a country block: the page says so in
    // `playabilityStatus`, and saying it back is more useful than "not found".
    if let Some(status) = root.pointer("/playabilityStatus/status").and_then(|v| v.as_str()) {
        if !status.eq_ignore_ascii_case("ok") {
            let reason = root
                .pointer("/playabilityStatus/reason")
                .and_then(|v| v.as_str())
                .unwrap_or("the video is not available");
            out.problem = Some(format!("YouTube will not play this video here: {reason}"));
            return out;
        }
    }

    if let Some(data) = root.get("streamingData") {
        for key in ["formats", "adaptiveFormats"] {
            if let Some(list) = data.get(key).and_then(|v| v.as_array()) {
                for raw in list {
                    if let Some(format) = read_format(raw) {
                        out.formats.push(format);
                    }
                }
            }
        }
    }

    if out.formats.is_empty() && out.problem.is_none() {
        out.problem = Some(
            "the page lists no downloadable format: every stream needs the player's own signature decoding"
                .into(),
        );
    }
    // Best first: what a person means by "quality".
    out.formats.sort_by_key(|f| (std::cmp::Reverse(f.height), std::cmp::Reverse(f.bitrate)));
    out
}

fn read_format(raw: &serde_json::Value) -> Option<Format> {
    let itag = raw.get("itag").and_then(|v| v.as_u64())?;
    let mime = raw.get("mimeType").and_then(|v| v.as_str()).unwrap_or("");
    // The *container* is what follows the slash: `video/mp4` → `mp4`. The kind
    // is decided from the leading half, not from the container — checking
    // `container.starts_with("audio")` is never true for a video file, and this
    // is exactly the distinction a silent 1080p file comes from.
    let top = mime.split(';').next().unwrap_or("").trim().to_lowercase();
    let kind_from_mime = top.split('/').next().unwrap_or("");
    let container = top.rsplit('/').next().unwrap_or("").to_string();
    let codec = mime
        .split("codecs=")
        .nth(1)
        .map(|c| c.trim().trim_matches('"').to_string())
        .unwrap_or_default();
    // A muxed format is announced by what it carries, never by its container:
    // YouTube's `formats[]` entries for a 360p/720p file say `video/mp4` *and*
    // list an audio track. `adaptiveFormats` video entries list none.
    let has_audio_track = raw.get("audioQuality").is_some()
        || raw.get("audioSampleRate").is_some()
        || raw.get("audioBitrate").is_some()
        || raw.get("audio_channels").is_some();
    let kind = if kind_from_mime == "audio" {
        "audio"
    } else if has_audio_track {
        "both"
    } else {
        "video"
    };
    // `progressive` formats carry an audio track; an `adaptiveFormats` video does
    // not. That distinction is the difference between a 720p file that plays and
    // a 1080p file that is silent.
    let with_audio = kind == "both" || kind == "audio";

    let url = raw.get("url").and_then(|v| v.as_str()).map(|s| s.to_string());
    let scrambled = url.is_none() && raw.get("signatureCipher").is_some();

    Some(Format {
        itag,
        container,
        codec,
        kind: kind.to_string(),
        width: raw.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
        height: raw.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
        fps: raw.get("fps").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
        size: raw
            .get("contentLength")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse().ok())
            .or_else(|| raw.get("contentLength").and_then(|v| v.as_u64()))
            .unwrap_or(0),
        bitrate: raw.get("bitrate").and_then(|v| v.as_u64()).unwrap_or(0),
        with_audio,
        url,
        scrambled,
    })
}

/// Captions, when the page lists any. The URLs expire with the page's own token,
/// which is why they are fetched now rather than stored for later.
pub fn captions_from(json: &str) -> Vec<(String, String)> {
    let Ok(root) = serde_json::from_str::<serde_json::Value>(json) else { return Vec::new() };
    let Some(tracks) = root
        .pointer("/captions/playerCaptionsTracklistRenderer/captionTracks")
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    tracks
        .iter()
        .filter_map(|t| {
            let url = t.get("baseUrl").and_then(|v| v.as_str())?;
            let lang = t
                .get("languageCode")
                .and_then(|v| v.as_str())
                .or_else(|| t.get("name/simpleText").and_then(|v| v.as_str()))
                .unwrap_or("caption");
            Some((lang.to_string(), url.to_string()))
        })
        .collect()
}

// ------------------------------------------------------------- the network

/// Test-only escape hatch: `tests/ytdl_http.rs` serves its fixture page from
/// `127.0.0.1`, which is exactly what the guard refuses. Rust code has to call
/// this, so nothing launched from outside the process can switch it off — the
/// same shape as `hls::allow_loopback_for_tests`.
static ALLOW_LOOPBACK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[doc(hidden)]
pub fn allow_loopback_for_tests() {
    ALLOW_LOOPBACK.store(true, std::sync::atomic::Ordering::Relaxed);
}

fn allowed(url: &str) -> bool {
    ALLOW_LOOPBACK.load(std::sync::atomic::Ordering::Relaxed) || is_public_http(url)
}

/// Does the download path refuse this URL? The guard itself, exposed so a test
/// can assert the rule without racing another test's loopback flag.
pub fn refuses_private(format_url: &str) -> bool {
    !is_public_http(format_url)
}

/// The page fetch, for the integration tests: the fixture is `127.0.0.1`, so
/// this is `extract`'s network half with the address guard already decided.
pub async fn fetch_page_for_test(url: &str) -> Result<String, String> {
    let res = client()
        .get(url)
        .header(reqwest::header::ACCEPT, "text/html")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(friendly_http(res.status().as_u16()));
    }
    res.text().await.map_err(|e| e.to_string())
}

/// Fetch the watch page the way a browser would, and read the description out
/// of it.
pub async fn extract(url: &str) -> Result<Video, String> {
    if !is_watch_page(url) {
        return Err("this is not a YouTube watch link".to_string());
    }
    if !allowed(url) {
        return Err("only public http(s) addresses can be fetched".to_string());
    }
    let id = video_id(url).unwrap_or_default();
    let page = format!("https://www.youtube.com/watch?v={id}&hl=en&has_verified=1&bpctr=9999999999");
    let res = client()
        .get(&page)
        // The page chooses what it sends based on the `User-Agent`; a desktop
        // Safari one is served the same `ytInitialPlayerResponse` a browser gets,
        // which is what every downloader reads. No cookie is sent or stored.
        .header(reqwest::header::USER_AGENT, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
        .send()
        .await
        // `e` on its own reads "error sending request for url (...)": the one
        // thing worth saying is *which* failure it was, since the fixes differ
        // (no network, DNS, TLS, or a page that never finishes).
        .map_err(|e| {
            let mut cause = String::new();
            let mut src: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(&e);
            while let Some(inner) = src {
                if !cause.is_empty() {
                    cause.push_str(": ");
                }
                cause.push_str(&inner.to_string());
                src = inner.source();
            }
            if e.is_timeout() {
                format!("youtube.com did not answer in time ({cause}). Try again, or check that the connection can reach it.")
            } else if e.is_connect() {
                format!("youtube.com could not be reached ({cause}). Check the connection, a proxy, or a firewall.")
            } else {
                format!("the page could not be fetched: {cause}")
            }
        })?;
    if !res.status().is_success() {
        return Err(friendly_http(res.status().as_u16()));
    }
    let html = res.text().await.map_err(|e| format!("the page could not be read: {e}"))?;

    // Consent wall: YouTube sends a stripped page to a fresh client in the EU.
    // The description is still in it for most videos, so only a page *without*
    // one is treated as blocked.
    let Some(json) = player_response_json(&html) else {
        return Err(
            "the page has no player data: YouTube answered with a consent or bot check page. Open the video in the browser once, then try again."
                .to_string(),
        );
    };
    let mut video = parse_player_response(json);
    video.captions = captions_from(json);
    if video.id.is_empty() {
        video.id = id;
    }
    Ok(video)
}

/// The choices the window offers, with the honest note about what is missing.
pub fn choices(video: &Video) -> Options {
    let mut choices = Vec::new();
    let mut note = String::new();

    let progressive: Vec<&Format> = video.formats.iter().filter(|f| f.kind == "both" && f.url.is_some()).collect();
    for f in &progressive {
        choices.push(Choice {
            kind: "progressive".into(),
            label: label_for(f, true),
            itag: f.itag,
            height: f.height,
            size: f.size,
            url: f.url.clone().unwrap_or_default(),
            pair_url: None,
            pair_container: String::new(),
        });
    }

    if let Some((v, a)) = video.best_pair() {
        choices.push(Choice {
            kind: "video".into(),
            label: format!(
                "{} — video only, {} audio joins it with one command",
                label_for(v, false),
                a.container
            ),
            itag: v.itag,
            height: v.height,
            size: v.size,
            url: v.url.clone().unwrap_or_default(),
            pair_url: a.url.clone(),
            pair_container: a.container.clone(),
        });
    }

    // Audio on its own is a legitimate download (a lecture, a podcast) and is
    // what the 1080p pair's second half already is, so it is offered once, here.
    if let Some(a) = video.best_audio() {
        choices.push(Choice {
            kind: "audio".into(),
            label: format!("audio only · {} · {:.1} MB (itag {})", a.container, a.size as f64 / 1_048_576.0, a.itag),
            itag: a.itag,
            height: 0,
            size: a.size,
            url: a.url.clone().unwrap_or_default(),
            pair_url: None,
            pair_container: String::new(),
        });
    }

    let scrambled: Vec<&Format> = video.formats.iter().filter(|f| f.scrambled).collect();
    let heights: Vec<u32> = scrambled.iter().map(|f| f.height).filter(|h| *h > 0).collect();
    if !scrambled.is_empty() {
        let best = heights.iter().max().copied().unwrap_or(0);
        note = if best > 0 {
            format!(
                "Up to {best}p is listed by the page but signature-scrambled; that needs the player's JavaScript, which changes monthly. The formats above are direct and work today."
            )
        } else {
            "Every stream on this page is signature-scrambled; there is nothing direct to download.".to_string()
        };
    }
    if progressive.is_empty() && video.best_pair().is_some() && note.is_empty() {
        note = "This page offers no combined audio+video file; the video and its audio download as two files, and one ffmpeg command joins them.".to_string();
    }
    // If a pair is on offer, the note carries the command itself: "join them with
    // ffmpeg" without the line to paste is the kind of help that ends in a search.
    if video.best_pair().is_some() {
        let cmd = "ffmpeg -i \"<name>.video.mp4\" -i \"<name>.audio.m4a\" -c copy \"<name>.mp4\"";
        if note.is_empty() {
            note = format!("1080p and above arrive as two tracks. Join them with: {cmd}");
        } else {
            note = format!("{note} To join the two files: {cmd}");
        }
    }

    Options {
        title: video.title.clone(),
        author: video.author.clone(),
        duration: video.duration,
        thumbnail: video.thumbnail.clone(),
        choices,
        note,
    }
}

fn label_for(f: &Format, playable: bool) -> String {
    let mut parts = Vec::new();
    if f.height > 0 {
        parts.push(format!("{}p", f.height));
    }
    if f.fps >= 50 {
        parts.push(format!("{}fps", f.fps));
    }
    if !f.container.is_empty() {
        parts.push(f.container.clone());
    }
    if !f.codec.is_empty() {
        // `avc1.640028` → `avc1`; the profile hex is noise in a menu.
        parts.push(f.codec.split('.').next().unwrap_or(&f.codec).to_string());
    }
    if f.size > 0 {
        parts.push(format!("{:.1} MB", f.size as f64 / 1_048_576.0));
    }
    if playable {
        parts.push("audio inside".into());
    }
    format!("{} (itag {})", parts.join(" · "), f.itag)
}

/// Write the caption track as `.vtt` next to the video.
pub async fn download_captions(lang: &str, url: &str, dest: &std::path::Path) -> Result<std::path::PathBuf, String> {
    if !is_public_http(url) {
        return Err("only public http(s) addresses can be fetched".to_string());
    }
    let res = client()
        .get(url)
        .header(reqwest::header::ACCEPT, "text/vtt,*/*")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(friendly_http(res.status().as_u16()));
    }
    let body = res.text().await.map_err(|e| e.to_string())?;
    // YouTube's `fmt=vtt` is already WebVTT; any other flavour gets the header
    // it needs so the file opens in a player instead of looking corrupt.
    let text = if body.starts_with("WEBVTT") {
        body
    } else {
        format!("WEBVTT\n\n{}", body.replace('\u{feff}', ""))
    };
    let path = dest.to_path_buf();
    tokio::fs::create_dir_all(path.parent().unwrap_or(std::path::Path::new(".")))
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::write(&path, text).await.map_err(|e| e.to_string())?;
    let _ = lang;
    Ok(path)
}

// --------------------------------------------------------------- download

/// Download one format to `dest`, reporting progress the same way the rest of
/// the engine does.
pub async fn download(
    id: &str,
    format_url: &str,
    dest: &std::path::Path,
    expected: u64,
    control: Arc<Control>,
    emit: Emit,
) -> Result<std::path::PathBuf, EngineError> {
    // A format URL is data a page chooses, so the same rule as every other
    // fetch applies: a page must not be able to point this at `127.0.0.1` on the
    // machine the app runs on.
    if !is_public_http(format_url) && !ALLOW_LOOPBACK.load(std::sync::atomic::Ordering::Relaxed) {
        return Err(EngineError::Refused("that stream is not a public address".into()));
    }
    let part = crate::hls::part_path_for_public(dest);
    emit(Event::Started {
        id: id.to_string(),
        size: expected,
        parts: 1,
        ranges: false,
        mime: "video/mp4".into(),
        name: dest.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        path: dest.to_string_lossy().to_string(),
    });
    let res = client()
        .get(format_url)
        .header(reqwest::header::ACCEPT, "*/*")
        .send()
        .await?;
    if !res.status().is_success() {
        let code = res.status().as_u16();
        emit(Event::Failed { id: id.to_string(), error: friendly_http(code), resumable: false });
        return Err(EngineError::Http(code));
    }
    let total = res.content_length().unwrap_or(expected);
    let started = Instant::now();
    let mut file = tokio::fs::File::create(&part).await?;
    let mut received = 0u64;
    let mut last_at = Instant::now();
    let mut last = 0u64;
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        if control.stop_requested() {
            // A stream URL carries an expiring token, so a resumed file cannot be
            // spliced later: say so instead of starting over silently.
            let _ = file.flush().await;
            drop(file);
            let _ = tokio::fs::remove_file(&part).await;
            if control.cancelled.load(std::sync::atomic::Ordering::Relaxed) {
                emit(Event::Failed { id: id.to_string(), error: "cancelled".into(), resumable: false });
                return Err(EngineError::Cancelled);
            }
            emit(Event::Paused { id: id.to_string(), received, total });
            return Err(EngineError::Cancelled);
        }
        let chunk = chunk?;
        file.write_all(&chunk).await?;
        received += chunk.len() as u64;
        if last_at.elapsed() >= std::time::Duration::from_millis(400) {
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
    drop(file);
    emit(Event::Verifying { id: id.to_string() });
    let on_disk = tokio::fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0);
    if on_disk == 0 {
        emit(Event::Failed { id: id.to_string(), error: "the stream produced no bytes".into(), resumable: false });
        return Err(EngineError::Refused("the stream produced no bytes".into()));
    }
    tokio::fs::rename(&part, dest).await?;
    emit(Event::Done {
        id: id.to_string(),
        path: dest.to_string_lossy().to_string(),
        size: on_disk,
        elapsed: started.elapsed().as_secs(),
    });
    Ok(dest.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A miniature of the real page: the description is assigned as a JSON
    /// object, followed by unrelated script that also contains braces and the
    /// word "ytInitialPlayerResponse".
    const PAGE: &str = r#"<!doctype html><html><head><script>
var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},"videoDetails":{"videoId":"dQw4w9WgXcQ","title":"A \"title\" with } a brace","author":"Someone","lengthSeconds":"212","thumbnail":{"thumbnails":[{"url":"https://i.ytimg.com/small.jpg"},{"url":"https://i.ytimg.com/max.jpg"}]}},"streamingData":{"formats":[{"itag":18,"mimeType":"video/mp4; codecs=\"avc1.42001E, mp4a.40.2\"","url":"https://rr1.googlevideo.com/videoplayback?itag=18","width":640,"height":360,"fps":30,"contentLength":"9000000","bitrate":500000,"audioQuality":"AUDIO_QUALITY_MEDIUM"}],"adaptiveFormats":[{"itag":137,"mimeType":"video/mp4; codecs=\"avc1.640028\"","url":"https://rr1.googlevideo.com/videoplayback?itag=137","width":1920,"height":1080,"fps":30,"contentLength":"48000000","bitrate":4000000},{"itag":140,"mimeType":"audio/mp4; codecs=\"mp4a.40.2\"","url":"https://rr1.googlevideo.com/videoplayback?itag=140","contentLength":"3400000","bitrate":129000},{"itag":248,"mimeType":"video/webm; codecs=\"vp9\"","signatureCipher":"s=abc&url=https%3A%2F%2Frr1.googlevideo.com%2Fvideoplayback","width":1920,"height":1080,"fps":60}]}};
var meta = {"a": {"b": 1}};
</script></head><body>ytInitialPlayerResponse</body></html>"#;

    #[test]
    fn the_player_data_is_cut_out_of_the_page_even_with_braces_in_a_title() {
        let json = player_response_json(PAGE).expect("the blob is in the page");
        assert!(json.starts_with('{'));
        assert!(json.ends_with('}'));
        // The whole point of scanning instead of slicing: the fragment is a
        // complete JSON object, even though the *title* contains a `}`, so a
        // raw brace count is not balanced — validity is the check that matters.
        assert!(serde_json::from_str::<serde_json::Value>(json).is_ok(), "the fragment must parse");
        assert!(json.ends_with('}'));
        assert!(json.contains("A \\\"title\\\" with } a brace"));
    }

    #[test]
    fn progressive_and_adaptive_formats_are_told_apart() {
        let video = parse_player_response(player_response_json(PAGE).unwrap());
        assert_eq!(video.id, "dQw4w9WgXcQ");
        assert_eq!(video.duration, 212);
        assert!(video.title.contains("brace"), "{}", video.title);
        assert_eq!(video.thumbnail, "https://i.ytimg.com/max.jpg");
        assert_eq!(video.formats.len(), 4);

        let progressive = video.best_progressive().expect("the 360p muxed format");
        assert_eq!(progressive.itag, 18);
        assert_eq!(progressive.height, 360);
        assert!(progressive.with_audio, "formats[] carries audio");
        assert_eq!(progressive.container, "mp4");
        assert_eq!(progressive.size, 9_000_000);

        // The 1080p video-only entry exists but must not be offered as one file.
        let pair = video.best_pair().expect("1080p + audio");
        assert_eq!(pair.0.itag, 137);
        assert_eq!(pair.0.height, 1080);
        assert!(!pair.0.with_audio);
        assert_eq!(pair.1.itag, 140);

        let scrambled = video.formats.iter().find(|f| f.itag == 248).expect("the webm format");
        assert!(scrambled.scrambled);
        assert!(scrambled.url.is_none());
    }

    #[test]
    fn the_choices_say_what_is_missing_instead_of_hiding_it() {
        let video = parse_player_response(player_response_json(PAGE).unwrap());
        let options = choices(&video);
        assert_eq!(options.choices[0].kind, "progressive");
        assert!(options.choices[0].label.contains("360p"), "{:?}", options.choices[0]);
        // The 1080p pair, then the audio on its own: three rows, not four, and
        // the audio track is never mislabelled as a video.
        assert_eq!(options.choices.len(), 3, "{:?}", options.choices);
        assert_eq!(options.choices[2].kind, "audio");
        assert!(options.choices.iter().any(|c| c.kind == "video" && c.pair_url.is_some()));
        // The UI names the second file from this, and the note must carry the
        // command itself — advice without a pasteable line is not help.
        let pair = options.choices.iter().find(|c| c.kind == "video").unwrap();
        assert_eq!(pair.pair_container, "mp4");
        assert!(options.note.contains("ffmpeg -i"), "{}", options.note);
        assert!(options.note.contains("1080p"), "the note must name the scrambled resolution: {}", options.note);
        assert!(options.note.contains("signature"), "{}", options.note);
    }

    #[test]
    fn a_sign_in_wall_is_a_sentence_not_an_empty_list() {
        let video = parse_player_response(
            r#"{"playabilityStatus":{"status":"LOGIN_REQUIRED","reason":"Sign in to confirm you are not a bot"}}"#,
        );
        assert!(video.formats.is_empty());
        assert!(video.problem.as_deref().unwrap_or("").contains("Sign in"), "{:?}", video.problem);
    }

    #[test]
    fn a_watch_link_is_a_page_and_a_stream_link_is_not() {
        for page in [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtube.com/watch?v=dQw4w9WgXcQ&t=30s",
            "https://m.youtube.com/watch?v=abc",
            "https://youtu.be/dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ?t=9",
            "https://www.youtube.com/shorts/abc123",
            "https://www.youtube.com/live/abc123",
            "https://www.youtube.com/embed/abc123",
        ] {
            assert!(is_watch_page(page), "{page} is a watch page");
        }
        for other in [
            "https://rr1.googlevideo.com/videoplayback?itag=18",
            "https://www.youtube.com/results?search_query=x",
            "https://example.com/watch?v=abc",
            "https://youtu.be/",
        ] {
            assert!(!is_watch_page(other), "{other} is not a watch page");
        }
        assert_eq!(video_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(video_id("https://youtu.be/abc?t=1").as_deref(), Some("abc"));
        assert_eq!(video_id("https://www.youtube.com/shorts/xyz").as_deref(), Some("xyz"));
        assert_eq!(video_id("https://www.youtube.com/watch"), None);
    }

    #[test]
    fn a_name_a_file_can_have() {
        let video = Video { id: "abc".into(), title: "a/b: c?".into(), ..Default::default() };
        assert_eq!(video.file_name("mp4"), "a_b_ c_.mp4");
        let untitled = Video { id: "abc".into(), ..Default::default() };
        assert_eq!(untitled.file_name(""), "video-abc.mp4");
    }

    #[test]
    fn captions_are_read_with_their_language() {
        let json = r#"{"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[
            {"baseUrl":"https://www.youtube.com/api/timedtext?v=1&lang=bn","languageCode":"bn"},
            {"baseUrl":"https://www.youtube.com/api/timedtext?v=1&lang=en","languageCode":"en"}
        ]}}}"#;
        let tracks = captions_from(json);
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0].0, "bn");
        assert!(tracks[1].1.contains("lang=en"));
    }
}
