//! A session-protected download — the IDM case, end to end in Rust.
//!
//! The engine test (`engine_http.rs`) proves bytes arrive and resume. This one
//! proves the thing the extension exists for: a server that only serves a file
//! to a request carrying the session it issued. Without the browser's cookie it
//! is a 403; with it, the file. That is exactly what separates this app from a
//! link opener, and it is invisible to any test that only counts bytes.
//!
//! The server here is a real socket speaking real HTTP, because the header has to
//! survive the actual request path — `probe`, the range workers, the retry loop —
//! not a mocked one. A unit test of `Identity::apply` would prove the header is
//! set; it would not prove the download works.
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use download_manager::engine::{self, Control, Event};
use download_manager::identity::Identity;
use download_manager::state::Task;

fn body(size: usize) -> Vec<u8> {
    (0..size).map(|i| (i % 251) as u8).collect()
}

/// What the server saw, so the test can assert on it rather than on a feeling.
#[derive(Default)]
struct Seen {
    cookies: Mutex<Vec<String>>,
    referers: Mutex<Vec<String>>,
    agents: Mutex<Vec<String>>,
    requests: AtomicUsize,
}

/// A CDN that requires `sid=session-42` and a `Referer` from its own site, and
/// answers 403 to anything else — the shape of a course handout or a portal.
async fn start_protected(payload: Vec<u8>) -> (u16, Arc<Seen>, Arc<AtomicBool>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Seen::default());
    let stop = Arc::new(AtomicBool::new(false));

    let srv_seen = seen.clone();
    let srv_stop = stop.clone();
    tokio::spawn(async move {
        loop {
            if srv_stop.load(Ordering::Relaxed) {
                break;
            }
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let payload = payload.clone();
            let seen = srv_seen.clone();
            tokio::spawn(async move {
                serve(&mut socket, payload, seen).await;
            });
        }
    });
    (port, seen, stop)
}

async fn serve(socket: &mut TcpStream, payload: Vec<u8>, seen: Arc<Seen>) {
    let mut head = Vec::new();
    let mut chunk = [0u8; 2048];
    // Read the request head only; these requests have no body.
    loop {
        match socket.read(&mut chunk).await {
            Ok(0) => return,
            Ok(n) => head.extend_from_slice(&chunk[..n]),
            Err(_) => return,
        }
        if head.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
        if head.len() > 16 * 1024 {
            return;
        }
    }
    let text = String::from_utf8_lossy(&head).to_string();
    let mut lines = text.lines();
    let request_line = lines.next().unwrap_or("").to_string();
    let method = request_line.split(' ').next().unwrap_or("GET").to_string();

    let header = |name: &str| -> String {
        text.lines()
            .skip(1)
            .take_while(|l| !l.trim().is_empty())
            .find(|l| l.to_ascii_lowercase().starts_with(&format!("{name}:")))
            .map(|l| l.splitn(2, ':').nth(1).unwrap_or("").trim().to_string())
            .unwrap_or_default()
    };
    let cookie = header("cookie");
    let referer = header("referer");
    let agent = header("user-agent");
    seen.requests.fetch_add(1, Ordering::Relaxed);
    seen.cookies.lock().unwrap().push(cookie.clone());
    seen.referers.lock().unwrap().push(referer.clone());
    seen.agents.lock().unwrap().push(agent.clone());

    // The gate: both must be the session the site issued.
    let allowed = cookie.contains("sid=session-42") && referer.starts_with("https://portal.example.edu/");
    if !allowed {
        let out = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let _ = socket.write_all(out.as_bytes()).await;
        let _ = socket.shutdown().await;
        return;
    }

    // Range support, so the multi-part path (the one that actually runs for a
    // real download) is what gets tested, not only the single-stream fallback.
    let range = header("range");
    let total = payload.len();
    let (start, end) = match range.strip_prefix("bytes=") {
        Some(spec) => {
            let mut it = spec.split('-');
            let s = it.next().and_then(|v| v.parse::<usize>().ok()).unwrap_or(0);
            let e = it
                .next()
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(total - 1)
                .min(total - 1);
            (s, e)
        }
        None => (0, total - 1),
    };
    let slice = &payload[start..=end];
    let (status, extra) = if range.is_empty() {
        ("200 OK", String::new())
    } else {
        (
            "206 Partial Content",
            format!("Content-Range: bytes {start}-{end}/{total}\r\n"),
        )
    };
    if method == "HEAD" {
        // A HEAD must not carry a body, and it is what `probe` tries first.
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {total}\r\nAccept-Ranges: bytes\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n"
        );
        let _ = socket.write_all(head.as_bytes()).await;
        let _ = socket.shutdown().await;
        return;
    }
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\n{extra}Accept-Ranges: bytes\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
        slice.len()
    );
    let _ = socket.write_all(head.as_bytes()).await;
    let _ = socket.write_all(slice).await;
    let _ = socket.shutdown().await;
}

/// A state dir per test binary, so a resume record written here can never land
/// in a real user's `%LOCALAPPDATA%` — and so parallel tests cannot read each
/// other's records. `DM_STATE_DIR` is process-wide, hence the serial guard.
fn use_temp_state(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("dm-identity-state-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    std::env::set_var("DM_STATE_DIR", &dir);
    dir
}

fn tmpdir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("dm-identity-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn serial() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Run a download and wait for the terminal event, so a failure is reported as
/// the sentence the window would show rather than a timeout.
async fn download_to(
    url: &str,
    dest_dir: &std::path::Path,
    identity: Identity,
    id: &str,
) -> (Result<std::path::PathBuf, engine::EngineError>, Vec<Event>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let collected = events.clone();
    let emit: Arc<dyn Fn(Event) + Send + Sync> = Arc::new(move |event| {
        collected.lock().unwrap().push(event);
    });
    let control = Arc::new(Control::default());
    let task = Task {
        id: id.to_string(),
        url: url.to_string(),
        name: "handout.pdf".into(),
        size: 0,
        parts: 4,
        ranges: Vec::new(),
        status: "queued".into(),
        folder: dest_dir.to_string_lossy().to_string(),
        identity: identity.clone(),
    };
    // The identity goes on the task, exactly as a queued hand-off carries it —
    // so this test covers the path the app actually takes, not a test-only one.
    let result = tokio::time::timeout(
        Duration::from_secs(10),
        engine::run_with(
            task,
            dest_dir.to_path_buf(),
            control,
            emit,
            0,
            Arc::new(identity.clone()),
        ),
    )
    .await
    .expect("a download must not hang");
    let list = events.lock().unwrap().clone();
    (result, list)
}

#[tokio::test]
async fn the_browser_cookie_and_referer_make_a_protected_file_download() {
    let _guard = serial();
    use_temp_state("protected");
    let payload = body(40_000);
    let (port, seen, stop) = start_protected(payload.clone()).await;
    let url = format!("http://127.0.0.1:{port}/course/handout.pdf");
    let dir = tmpdir("protected");

    let identity = Identity::new(
        "127.0.0.1",
        vec![
            ("cookie".to_string(), "sid=session-42; theme=dark".to_string()),
            ("referer".to_string(), "https://portal.example.edu/course/7".to_string()),
            ("user-agent".to_string(), "Mozilla/5.0 (Windows NT 10.0)".to_string()),
        ],
    );

    let (result, events) = download_to(&url, &dir, identity, "id1").await;
    let path = result.expect("the file must download when the session is sent");
    let got = std::fs::read(&path).expect("read the downloaded file");
    assert_eq!(got, payload, "the bytes must be the server's bytes");

    // What the server actually received, not what we meant to send.
    let cookies = seen.cookies.lock().unwrap().clone();
    assert!(
        cookies.iter().all(|c| c.contains("sid=session-42")),
        "every request must carry the session, including retries: {cookies:?}"
    );
    assert!(cookies.len() >= 2, "the probe and the parts are separate requests");
    assert!(!seen.referers.lock().unwrap().is_empty());
    let agents = seen.agents.lock().unwrap().clone();
    assert!(
        agents.iter().any(|a| a.contains("Mozilla")),
        "the browser's UA must be sent, not the app's: {agents:?}"
    );

    // The window hears a start and a finish, with the size the server gave.
    assert!(events.iter().any(|e| matches!(e, Event::Started { .. })), "{events:?}");
    assert!(
        events.iter().any(|e| matches!(e, Event::Done { size, .. } if *size == 40_000)),
        "{events:?}"
    );

    stop.store(true, Ordering::Relaxed);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn without_the_session_it_is_a_403_and_the_sentence_says_so() {
    let _guard = serial();
    use_temp_state("no-session");
    let (port, _seen, stop) = start_protected(body(4096)).await;
    let url = format!("http://127.0.0.1:{port}/course/handout.pdf");
    let dir = tmpdir("no-session");

    // No identity: exactly what the app did before, and exactly what a link
    // opener does. It must fail, and the message must be the friendly one.
    let (result, events) = download_to(&url, &dir, Identity::default(), "id2").await;
    assert!(result.is_err(), "a protected file must not download without the session");
    let failure = events
        .iter()
        .find_map(|e| match e {
            Event::Failed { error, .. } => Some(error.clone()),
            _ => None,
        })
        .expect("the window must be told why");
    assert!(
        failure.contains("refused") || failure.contains("403") || failure.contains("sign-in"),
        "the sentence must name the refusal, not a debug string: {failure}"
    );
    // And no half file left behind to look like a real one.
    assert!(
        !dir.join("handout.pdf").exists(),
        "a refused download must not leave a named file"
    );

    stop.store(true, Ordering::Relaxed);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_cookie_for_one_host_is_not_sent_to_another() {
    let _guard = serial();
    use_temp_state("wrong-host");
    let (port, seen, stop) = start_protected(body(2048)).await;
    let url = format!("http://127.0.0.1:{port}/handout.pdf");
    let dir = tmpdir("wrong-host");

    // Same headers, but scoped to a host the download is not for. Sending them
    // here would be a session leak in the other direction: a cookie handed to a
    // server that never issued it.
    let identity = Identity::new(
        "portal.example.edu",
        vec![("cookie".to_string(), "sid=session-42".to_string())],
    );
    assert!(!identity.covers(&url), "a foreign host must not be covered");

    let (_result, _events) = download_to(&url, &dir, identity, "id3").await;
    let cookies = seen.cookies.lock().unwrap().clone();
    assert!(
        cookies.iter().all(|c| !c.contains("session-42")),
        "the cookie must not cross hosts: {cookies:?}"
    );

    stop.store(true, Ordering::Relaxed);
    let _ = std::fs::remove_dir_all(&dir);
}
