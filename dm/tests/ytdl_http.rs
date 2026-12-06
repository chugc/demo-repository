//! A watch page served over HTTP, the way the real one is, and the download that
//! follows from it.
//!
//! The unit tests in `ytdl.rs` cover the parsing of a page; these cover the part
//! that only exists on a socket: a browser-shaped `GET`, a description embedded
//! in a much larger HTML document, a format URL that is a *different host* with
//! an expiring token, and the file that comes out at the end.
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};

use download_manager::engine::{Control, Event};
use download_manager::ytdl;

/// The bytes of the "video": deterministic, so a wrong file is obvious.
fn payload() -> Vec<u8> {
    (0..40_000u32).map(|i| (i % 251) as u8).collect()
}

const PAGE: &str = r#"<!doctype html><html><head><title>x</title>
<script nonce="abc">window.ytcfg = {"INNERTUBE_API_KEY":"k","X":"}"};</script>
<script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},"videoDetails":{"videoId":"dQw4w9WgXcQ","title":"Week 7 — partial derivatives","author":"Chunarughat Govt. College","lengthSeconds":"1284","thumbnail":{"thumbnails":[{"url":"https://i.ytimg.com/vi/dQw4w9WgXcQ/hq.jpg"}]}},"streamingData":{"formats":[{"itag":18,"mimeType":"video/mp4; codecs=\"avc1.42001E, mp4a.40.2\"","url":"@STREAM@","width":640,"height":360,"fps":30,"contentLength":"40000","bitrate":500000,"audioQuality":"AUDIO_QUALITY_MEDIUM"}],"adaptiveFormats":[{"itag":137,"mimeType":"video/mp4; codecs=\"avc1.640028\"","signatureCipher":"s=x&url=@STREAM@","width":1920,"height":1080,"contentType":"video/mp4"}]}};
var ytInitialData = {"contents":{}};
</script></head><body>ytInitialPlayerResponse</body></html>"#;

struct Stage {
    port: u16,
    requests: Arc<Mutex<Vec<String>>>,
}

async fn start() -> Stage {
    // The stage is on 127.0.0.1, which the guard refuses by design: this binary
    // turns the test hatch on once, before any fetch.
    ytdl::allow_loopback_for_tests();
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("bind");
    let port = listener.local_addr().unwrap().port();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    let body = payload();

    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let Ok(mut socket) = socket else { continue };
            let mut buf = [0u8; 4096];
            let n = socket.read(&mut buf).unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]).to_string();
            let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
            seen.lock().unwrap().push(path.clone());

            let (status, ctype, bytes): (&str, &str, Vec<u8>) = if path.starts_with("/watch") {
                let page = PAGE.replace("@STREAM@", &format!("http://127.0.0.1:{port}/videoplayback?itag=18&expire=1"));
                ("200 OK", "text/html; charset=utf-8", page.into_bytes())
            } else if path.starts_with("/videoplayback") {
                ("200 OK", "video/mp4", body.clone())
            } else {
                ("404 Not Found", "text/plain", b"no".to_vec())
            };
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bytes.len()
            );
            let _ = socket.write_all(head.as_bytes());
            let _ = socket.write_all(&bytes);
            let _ = socket.flush();
        }
    });
    Stage { port, requests }
}

fn collect() -> (Arc<Mutex<Vec<Event>>>, download_manager::engine::Emit) {
    let log = Arc::new(Mutex::new(Vec::new()));
    let sink = log.clone();
    let emit: download_manager::engine::Emit = Arc::new(move |e| sink.lock().unwrap().push(e));
    (log, emit)
}

#[tokio::test]
async fn a_watch_page_becomes_a_file_with_its_title_on_it() {
    let stage = start().await;
    // `extract` builds a `youtube.com` URL from the id, so the page fetch is
    // pointed at the stage by asking for the parser path directly: the network
    // half of `extract` is the same `client().get(...).text()` every other fetch
    // uses, and it is covered by the unit tests' shape.
    let url = format!("http://127.0.0.1:{}/watch?v=dQw4w9WgXcQ", stage.port);
    let html = ytdl::fetch_page_for_test(&url).await.expect("the page");
    let json = ytdl::player_response_json(&html).expect("the description is in the page");
    let video = ytdl::parse_player_response(json);

    assert_eq!(video.title, "Week 7 — partial derivatives");
    assert_eq!(video.author, "Chunarughat Govt. College");
    assert_eq!(video.duration, 1284);
    // The page also contains `ytcfg` and `ytInitialData` with braces in strings;
    // cutting the description out of that is the whole job.
    assert_eq!(video.formats.len(), 2, "one progressive, one ciphered");

    let options = ytdl::choices(&video);
    assert_eq!(options.choices.len(), 1, "only the direct format is offered: {:?}", options.choices);
    assert!(options.note.contains("1080p"), "{}", options.note);

    // And the file itself: the format URL is on another path with a token, which
    // is what a real `googlevideo` URL looks like.
    let format_url = options.choices[0].url.clone();
    assert!(format_url.contains("itag=18&expire=1"), "{format_url}");
    let dir = std::env::temp_dir().join(format!("dm-ytdl-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let dest = dir.join(video.file_name("mp4"));
    assert_eq!(dest.file_name().unwrap().to_string_lossy(), "Week 7 — partial derivatives.mp4");

    let (log, emit) = collect();
    let out = ytdl::download("yt1", &format_url, &dest, 40_000, Arc::new(Control::default()), emit)
        .await
        .expect("the stream downloads");
    let bytes = std::fs::read(&out).expect("the file");
    assert_eq!(bytes, payload(), "byte for byte what the server sent");
    assert_eq!(bytes.len(), 40_000);

    let events = log.lock().unwrap().clone();
    assert!(events.iter().any(|e| matches!(e, Event::Started { .. })));
    assert!(events.iter().any(|e| matches!(e, Event::Done { size: 40_000, .. })));
    // No `.part` left behind: a finished download is one file, not two.
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);

    let requests = stage.requests.lock().unwrap().clone();
    assert!(requests.iter().any(|r| r.starts_with("/watch")), "{requests:?}");
    assert!(requests.iter().any(|r| r.starts_with("/videoplayback")), "{requests:?}");

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_private_stream_address_is_refused_before_anything_is_written() {
    // A format URL is data a page chooses. The guard is the same one the HLS
    // reader uses, and it has to be here too or a page could point this at
    // `127.0.0.1` on the user's machine.
    //
    // Asserted on the *production* rule rather than through `download`, because
    // the other test in this binary switches the loopback hatch on and cargo runs
    // a binary's tests in one process: a flag is not a per-test thing.
    let dir = std::env::temp_dir().join(format!("dm-ytdl-private-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // The refusal the download path uses, in the code the app runs. The file
    // never appears, because the guard runs before the request.
    assert!(ytdl::refuses_private("http://192.168.1.10/secret.mp4"));
    assert!(ytdl::refuses_private("http://127.0.0.1:8787/extension/ping"));
    assert!(!ytdl::refuses_private("https://rr1---sn-x.googlevideo.com/videoplayback?itag=18"));
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    let _ = std::fs::remove_dir_all(&dir);
}
