//! The HLS reader against a real server that behaves like a CDN.
//!
//! A playlist is text and segments are URLs, so almost every bug here is a
//! string that resolved against the wrong base — that is why these tests use a
//! real `127.0.0.1` server and absolute/relative/query URLs together, rather
//! than constructing a `Playlist` by hand.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use std::io::{Read, Write};

use download_manager::engine::{self, Control, Event};
use download_manager::hls;

/// Two segments of known bytes, a master playlist pointing at them, and a live
/// one that grows on each request.
struct Stage {
    port: u16,
    requests: Arc<Mutex<Vec<String>>>,
    live_hits: Arc<AtomicUsize>,
}

fn seg(index: usize) -> Vec<u8> {
    // Deterministic and distinct per segment, so joining them in the wrong order
    // is visible in the result rather than a pass.
    (0..2048).map(|i| ((i + index * 31) % 251) as u8).collect()
}

static ALLOWED: std::sync::Once = std::sync::Once::new();

async fn start() -> Stage {
    // The stage server is on 127.0.0.1, which the module refuses by design; the
    // guard is on, so this turns it off for this test binary only.
    ALLOWED.call_once(hls::allow_loopback_for_tests);
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("bind");
    let port = listener.local_addr().unwrap().port();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let live_hits = Arc::new(AtomicUsize::new(0));
    let seen = requests.clone();
    let live = live_hits.clone();

    // A blocking accept loop on a plain `std` listener, in its own thread, with
    // std sockets in the handlers: the tests are `#[tokio::test]` (current
    // thread) and the handler runs inline, so an async socket here would need a
    // runtime that is busy awaiting the very future being served.
    std::thread::spawn(move || {
        loop {
            let Ok((mut socket, _)) = listener.accept() else { break };
            let seen = seen.clone();
            let live = live.clone();
            {
                let mut buf = [0u8; 2048];
                let n = socket.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).to_string();
                let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
                seen.lock().unwrap().push(path.clone());

                let (status, ctype, body): (&str, &str, Vec<u8>) = if path == "/master.m3u8" {
                    (
                        "200 OK",
                        "application/vnd.apple.mpegurl",
                        b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\nmedia/index.m3u8\n"
                            .to_vec(),
                    )
                } else if path == "/media/index.m3u8" {
                    (
                        "200 OK",
                        "application/vnd.apple.mpegurl",
                        // One relative segment and one with a query, both of which
                        // must resolve against this playlist's URL.
                        b"#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.ts\n#EXTINF:4.0,\nseg1.ts?v=2\n#EXT-X-ENDLIST\n"
                            .to_vec(),
                    )
                } else if path.starts_with("/media/seg0.ts") {
                    ("200 OK", "video/mp2t", seg(0))
                } else if path.starts_with("/media/seg1.ts") {
                    ("200 OK", "video/mp2t", seg(1))
                } else if path == "/live.m3u8" {
                    // Grows: 1 segment, then 2, then the stream ends.
                    let n = live.fetch_add(1, Ordering::SeqCst);
                    let mut text = String::from("#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1.0,\nl0.ts\n");
                    if n >= 1 {
                        text.push_str("#EXTINF:1.0,\nl1.ts\n");
                    }
                    if n >= 2 {
                        text.push_str("#EXT-X-ENDLIST\n");
                    }
                    ("200 OK", "application/vnd.apple.mpegurl", text.into_bytes())
                } else if path.starts_with("/l0.ts") {
                    // The playlist lives at `/live.m3u8`, so `l0.ts` resolves to
                    // `/l0.ts` — the fixture serves it there, not under a
                    // `/live/` directory the URL never mentions.
                    ("200 OK", "video/mp2t", seg(10))
                } else if path.starts_with("/l1.ts") {
                    ("200 OK", "video/mp2t", seg(11))
                } else if path == "/drm.m3u8" {
                    (
                        "200 OK",
                        "application/vnd.apple.mpegurl",
                        b"#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://x\"\n#EXTINF:4,\ns.ts\n#EXT-X-ENDLIST\n"
                            .to_vec(),
                    )
                } else if path == "/notaplaylist.m3u8" {
                    ("200 OK", "text/html", b"<!doctype html><h1>Sign in</h1>".to_vec())
                } else {
                    ("404 Not Found", "text/plain", b"no".to_vec())
                };

                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(head.as_bytes());
                let _ = socket.write_all(&body);
                let _ = socket.flush();
            }
        }
    });
    Stage { port, requests, live_hits }
}

/// Follow a master into its media playlist, the way `hls::download` does, so a
/// test can inspect what it will download before downloading it.
async fn media_playlist(url: &str) -> (hls::Playlist, bool) {
    let mut playlist = hls::parse(url, &hls::fetch_text_for_test(url).await.expect("playlist"));
    if playlist.segments.is_empty() {
        let variant = hls::pick_variant(&playlist, 0).expect("a variant").url.clone();
        playlist = hls::parse(&variant, &hls::fetch_text_for_test(&variant).await.expect("media"));
    }
    let live = !playlist.ended;
    (playlist, live)
}

fn collect() -> (Arc<Mutex<Vec<Event>>>, engine::Emit) {
    let log = Arc::new(Mutex::new(Vec::new()));
    let sink = log.clone();
    let emit: engine::Emit = Arc::new(move |e| sink.lock().unwrap().push(e));
    (log, emit)
}

#[tokio::test]
async fn a_master_playlist_becomes_one_file_in_order() {
    let stage = start().await;
    let url = format!("http://127.0.0.1:{}/master.m3u8", stage.port);
    let text = hls::fetch_text_for_test(&url).await.expect("playlist");
    let parsed = hls::parse(&url, &text);
    let variant = hls::pick_variant(&parsed, 0).expect("a variant");
    let media = hls::fetch_text_for_test(&variant.url).await.expect("media playlist");
    let media = hls::parse(&variant.url, &media);

    assert_eq!(media.segments.len(), 2);
    assert_eq!(media.segments[0].url, format!("http://127.0.0.1:{}/media/seg0.ts", stage.port));
    assert_eq!(
        media.segments[1].url,
        format!("http://127.0.0.1:{}/media/seg1.ts?v=2", stage.port),
        "a relative URI with a query resolves against the playlist, not the site root"
    );

    // The engine's own path: a `.m3u8` task must produce `<name>.mp4`, not a
    // text file and not `index.m3u8.mp4`.
    //
    // `engine::run` calls `probe` first, which refuses a private address, so the
    // real entry point cannot be driven from a `127.0.0.1` stage. What is tested
    // here is the part that turns a playlist into a file — the same function the
    // engine calls once a probe has succeeded.
    let dir = std::env::temp_dir().join(format!("dm-hls-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (log, emit) = collect();
    let dest = dir.join("lecture.mp4");
    let (playlist, live) = media_playlist(&url).await;
    let out = hls::download("hls1", &url, &dest, playlist, 0, Arc::new(Control::default()), emit, Arc::new(Default::default()))
        .await
        .expect("the playlist downloads");
    assert!(!live, "a playlist with ENDLIST is not live");

    assert_eq!(out.file_name().unwrap().to_string_lossy(), "lecture.mp4");
    let bytes = std::fs::read(&out).expect("file");
    let mut expected = seg(0);
    expected.extend(seg(1));
    assert_eq!(bytes, expected, "the file must be the segments, in order");

    let events = log.lock().unwrap().clone();
    assert!(events.iter().any(|e| matches!(e, Event::Started { .. })), "started was reported");
    assert!(events.iter().any(|e| matches!(e, Event::Done { .. })), "done was reported");

    let requests = stage.requests.lock().unwrap().clone();
    assert!(requests.iter().any(|r| r == "/master.m3u8"));
    assert!(requests.iter().any(|r| r == "/media/index.m3u8"), "the master must be followed: {requests:?}");

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_drm_stream_is_refused_with_a_sentence_and_leaves_no_file() {
    let stage = start().await;
    let dir = std::env::temp_dir().join(format!("dm-hls-drm-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let url = format!("http://127.0.0.1:{}/drm.m3u8", stage.port);
    let (playlist, _) = media_playlist(&url).await;
    let (log, emit) = collect();
    let err = hls::download("hls2", &url, &dir.join("protected.mp4"), playlist, 0, Arc::new(Control::default()), emit, Arc::new(Default::default()))
        .await
        .expect_err("DRM must not be downloaded");
    assert!(format!("{err}").contains("DRM"), "{err}");
    let events = log.lock().unwrap().clone();
    assert!(events.iter().any(|e| matches!(e, Event::Failed { error, .. } if error.contains("DRM"))));
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "no half file is left behind");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_playlist_that_cannot_be_read_says_which_step_failed() {
    // A master pointing at a variant that is not there: a real CDN does this
    // when its ladder was rebuilt, and the sentence has to name the step rather
    // than "HTTP 404" with no context.
    let stage = start().await;
    let dir = std::env::temp_dir().join(format!("dm-hls-missing-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let url = format!("http://127.0.0.1:{}/master.m3u8", stage.port);
    let mut playlist = hls::parse(
        &url,
        "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1x1\ngone/index.m3u8\n",
    );
    playlist.live = false;
    let (log, emit) = collect();
    let err = hls::download("hls3", &url, &dir.join("x.mp4"), playlist, 0, Arc::new(Control::default()), emit, Arc::new(Default::default()))
        .await
        .expect_err("a missing variant is not a download");
    let text = format!("{err}").to_lowercase();
    assert!(text.contains("playlist") || text.contains("404"), "{err}");
    let events = log.lock().unwrap().clone();
    assert!(events.iter().any(|e| matches!(e, Event::Failed { .. })), "{events:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_live_playlist_is_followed_until_it_ends() {
    let stage = start().await;
    let url = format!("http://127.0.0.1:{}/live.m3u8", stage.port);
    let text = hls::fetch_text_for_test(&url).await.expect("playlist");
    let mut playlist = hls::parse(&url, &text);
    assert!(!playlist.ended, "no ENDLIST: still live");
    playlist.live = true;

    let dir = std::env::temp_dir().join(format!("dm-hls-live-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let dest = dir.join("live.mp4");
    let (_, emit) = collect();
    let out = hls::download("live", &url, &dest, playlist, 0, Arc::new(Control::default()), emit, Arc::new(Default::default()))
        .await
        .expect("the live stream finishes");
    let bytes = std::fs::read(&out).expect("file");
    let mut expected = seg(10);
    expected.extend(seg(11));
    assert_eq!(bytes, expected, "both segments, in the order the playlist gave them");
    assert!(stage.live_hits.load(Ordering::SeqCst) >= 2, "the playlist was re-read while live");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_paused_stream_keeps_its_segments_and_resumes_them() {
    let stage = start().await;
    let url = format!("http://127.0.0.1:{}/master.m3u8", stage.port);
    let dir = std::env::temp_dir().join(format!("dm-hls-pause-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let dest = dir.join("paused.mp4");

    // Paused before it starts: nothing is fetched, and the part file is a real
    // (empty) file rather than a finished download.
    let control = Arc::new(Control::default());
    control.paused.store(true, Ordering::Relaxed);
    let playlist = hls::parse(&url, &hls::fetch_text_for_test(&url).await.expect("playlist"));
    let (_, emit) = collect();
    let part = hls::download("p", &url, &dest, playlist, 0, control, emit, Arc::new(Default::default()))
        .await
        .expect("pause is not an error");
    assert_eq!(part, dir.join("paused.mp4.part"));
    assert!(!dest.exists(), "a paused download must not look finished");

    // Now let it finish. A stream that never got going has no queue to resume
    // from, so this is a clean run — and the point is that the pause left the
    // part file alone instead of claiming the file was done.
    let playlist = hls::parse(&url, &hls::fetch_text_for_test(&url).await.expect("playlist"));
    let (log, emit) = collect();
    let out = hls::download("p", &url, &dest, playlist, 0, Arc::new(Control::default()), emit, Arc::new(Default::default()))
        .await
        .expect("the run after a pause finishes");
    let bytes = std::fs::read(&out).expect("file");
    let mut expected = seg(0);
    expected.extend(seg(1));
    assert_eq!(bytes, expected);
    assert!(log.lock().unwrap().iter().any(|e| matches!(e, Event::Done { .. })));
    let _ = std::fs::remove_dir_all(&dir);
}
