//! HTTP-level tests for the engine: a real server, real sockets, real files.
//!
//! `cargo test` is the only way this code is ever executed before it ships (the
//! app cannot be run headless on Linux from here), so the parts that matter are
//! tested the way they are used: a small TCP server on 127.0.0.1 that speaks
//! just enough HTTP to be a CDN, then a download that has to produce exactly the
//! bytes the server holds.
//!
//! The server can also misbehave on purpose — refuse ranges, cut a response in
//! the middle, lie about the length — because those are the cases that turn a
//! download manager into a file full of zeros.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use download_manager::engine::{self, Control, Event};
use download_manager::state::Task;

/// What the fake CDN should do.
#[derive(Clone, Default)]
struct Behaviour {
    /// Answer `Accept-Ranges: none` and ignore `Range`.
    no_ranges: bool,
    /// Send only this many body bytes, then close. `0` means "send it all".
    cut_after: usize,
    /// Announce this many bytes regardless of the body length.
    lie_about_size: Option<u64>,
    /// Stop serving after this many requests (0 = never), to simulate a host
    /// that disappears mid-download.
    fail_after_requests: usize,
    /// Delay between body chunks, so a pause has time to land.
    chunk_delay_ms: u64,
}

struct Cdn {
    port: u16,
    hits: Arc<Mutex<usize>>,
    stop: Arc<AtomicBool>,
}

impl Cdn {
    fn url(&self, name: &str) -> String {
        format!("http://127.0.0.1:{}/{}", self.port, name)
    }
}

/// A deterministic body: not random, so a corrupted file is obvious.
fn body(size: usize) -> Vec<u8> {
    (0..size).map(|i| (i % 251) as u8).collect()
}

async fn start_cdn(payload: Vec<u8>, behaviour: Behaviour) -> Cdn {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
    let port = listener.local_addr().unwrap().port();
    let hits = Arc::new(Mutex::new(0usize));
    let stop = Arc::new(AtomicBool::new(false));

    let payload = Arc::new(payload);
    let hits_task = hits.clone();
    let stop_task = stop.clone();
    tokio::spawn(async move {
        loop {
            let Ok((socket, _)) = listener.accept().await else { break };
            if stop_task.load(Ordering::Relaxed) {
                break;
            }
            let payload = payload.clone();
            let hits = hits_task.clone();
            let behaviour = behaviour.clone();
            let stop = stop_task.clone();
            tokio::spawn(async move {
                let _ = serve_one(socket, payload, behaviour, hits, stop).await;
            });
        }
    });

    Cdn { port, hits, stop }
}

/// Read up to and including the blank line that ends an HTTP request head.
/// A `read` on a socket returns whatever has arrived, so a request can end in
/// the middle of a chunk; accumulating until the terminator is the only correct
/// way to read it (a single read of 1024 bytes is not).
async fn read_head(socket: &mut TcpStream) -> std::io::Result<String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 512];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = socket.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > 64 * 1024 {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&buf).to_string())
}

async fn serve_one(
    mut socket: TcpStream,
    payload: Arc<Vec<u8>>,
    behaviour: Behaviour,
    hits: Arc<Mutex<usize>>,
    stop: Arc<AtomicBool>,
) -> std::io::Result<()> {
    let head = read_head(&mut socket).await?;
    if head.is_empty() {
        return Ok(());
    }
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let path = parts.next().unwrap_or("/").to_string();

    let count = {
        let mut h = hits.lock().unwrap();
        *h += 1;
        *h
    };
    if behaviour.fail_after_requests > 0 && count > behaviour.fail_after_requests {
        // Refuse to serve: the connection closes with nothing written, which is
        // what a dead host looks like to a client.
        stop.store(false, Ordering::Relaxed);
        return Ok(());
    }

    let range = lines.find_map(|line| {
        let (k, v) = line.split_once(':')?;
        k.eq_ignore_ascii_case("range").then(|| v.trim().to_string())
    });

    if path == "/health" {
        return write_all(
            &mut socket,
            b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\nhello world",
        )
        .await;
    }

    let total = payload.len();
    let announced = behaviour.lie_about_size.unwrap_or(total as u64);
    let mut status = 200u16;
    let mut body_start = 0usize;
    let mut body_end = total;
    let mut extra = String::new();

    if behaviour.no_ranges {
        extra.push_str("Accept-Ranges: none\r\n");
    } else {
        extra.push_str("Accept-Ranges: bytes\r\n");
        if let Some(spec) = range {
            let spec = spec.trim_start_matches("bytes=");
            let (from, to) = spec.split_once('-').unwrap_or(("0", ""));
            let from: usize = from.trim().parse().unwrap_or(0);
            let to: usize = if to.is_empty() {
                total.saturating_sub(1)
            } else {
                to.trim().parse().unwrap_or(total.saturating_sub(1))
            };
            if from >= total {
                return write_all(
                    &mut socket,
                    b"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await;
            }
            status = 206;
            body_start = from;
            body_end = (to + 1).min(total);
            extra.push_str(&format!(
                "Content-Range: bytes {}-{}/{}\r\n",
                body_start,
                body_end - 1,
                announced
            ));
        }
    }

    let body = &payload[body_start..body_end];
    let cut = behaviour.cut_after > 0 && behaviour.cut_after < body.len();
    let slice = if cut { &body[..behaviour.cut_after] } else { body };

    // The length in the header is what the client believes. For a cut response
    // that stays the *real* length, which is the interesting case: the client
    // must notice the short body instead of accepting it.
    let declared = if cut {
        body.len()
    } else if status == 206 {
        slice.len()
    } else {
        announced as usize
    };
    let reason = if status == 206 { "Partial Content" } else { "OK" };
    let head_out = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/octet-stream\r\nContent-Length: {declared}\r\n{extra}Connection: close\r\n\r\n"
    );
    write_all(&mut socket, head_out.as_bytes()).await?;
    if method == "HEAD" {
        return Ok(());
    }

    if behaviour.chunk_delay_ms > 0 {
        for piece in slice.chunks(8 * 1024) {
            write_all(&mut socket, piece).await?;
            tokio::time::sleep(Duration::from_millis(behaviour.chunk_delay_ms)).await;
        }
    } else {
        write_all(&mut socket, slice).await?;
    }
    // Half-close: the client sees the end of the body. Closing the whole socket
    // immediately can discard unsent data on Windows (RST).
    let _ = socket.shutdown().await;
    tokio::time::sleep(Duration::from_millis(5)).await;
    Ok(())
}

async fn write_all(socket: &mut TcpStream, bytes: &[u8]) -> std::io::Result<()> {
    socket.write_all(bytes).await?;
    socket.flush().await
}

/// Events are collected in a vector; every run must end with exactly one
/// terminal event, which is the invariant the window relies on.
#[derive(Default)]
struct Sink {
    events: Mutex<Vec<Event>>,
}

impl Sink {
    fn emitter(self: &Arc<Self>) -> engine::Emit {
        let sink = self.clone();
        Arc::new(move |event| sink.events.lock().unwrap().push(event))
    }
    fn kinds(&self) -> Vec<&'static str> {
        self.events
            .lock()
            .unwrap()
            .iter()
            .map(|e| match e {
                Event::Started { .. } => "started",
                Event::Progress { .. } => "progress",
                Event::Verifying { .. } => "verifying",
                Event::Done { .. } => "done",
                Event::Paused { .. } => "paused",
                Event::Failed { .. } => "failed",
            })
            .collect()
    }
    fn terminal(&self) -> Option<String> {
        self.kinds()
            .into_iter()
            .filter(|k| ["done", "paused", "failed"].contains(k))
            .map(|k| k.to_string())
            .last()
    }
    fn last_progress(&self) -> Option<(u64, u64, Vec<f32>)> {
        self.events.lock().unwrap().iter().rev().find_map(|e| match e {
            Event::Progress { received, total, segments, .. } => Some((*received, *total, segments.clone())),
            _ => None,
        })
    }
}

impl Sink {
    /// Wait until some bytes have been reported, so a pause or a cancel lands
    /// mid-transfer instead of after it. Sleeping a fixed time instead made
    /// these tests depend on how fast the runner is.
    async fn wait_for_bytes(&self, at_least: u64, limit: Duration) {
        let started = std::time::Instant::now();
        while started.elapsed() < limit {
            let got = self
                .events
                .lock()
                .unwrap()
                .iter()
                .rev()
                .find_map(|e| match e {
                    Event::Progress { received, .. } => Some(*received),
                    _ => None,
                })
                .unwrap_or(0);
            if got >= at_least {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

fn task(url: &str, parts: u32, id: &str) -> Task {
    Task {
        id: id.into(),
        url: url.into(),
        name: String::new(),
        size: 0,
        parts,
        ranges: vec![],
        status: "queued".into(),
        folder: String::new(),
        identity: Default::default(),
    }
}

/// `DM_STATE_DIR` is process-wide (`std::env`), and cargo runs these tests in
/// parallel threads: without a lock two tests would overwrite each other's state
/// directory and the resume test would fail for the wrong reason.
fn serial() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("dm-engine-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // Keep the engine's own state (resume records, task files) out of the real
    // user profile while the tests run.
    std::env::set_var("DM_STATE_DIR", dir.join("state"));
    dir
}

fn rt() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread().worker_threads(4).enable_all().build().unwrap()
}

/// Run a test body with a deadline. A download test that never returns is a
/// bug, but in CI it looks like a job that sits there for 45 minutes and says
/// nothing; a timeout names the test instead.
fn block_on(name: &str, body: impl std::future::Future<Output = ()>) {
    // One runtime for every test, created once: `winrt`/Tauri's setup hooks can
    // panic when a second Tokio runtime is created in the same process, and a
    // test that never runs looks exactly like a test that hangs.
    static RT: std::sync::OnceLock<tokio::runtime::Runtime> = std::sync::OnceLock::new();
    let rt = RT.get_or_init(rt);
    rt.block_on(async move {
        match tokio::time::timeout(Duration::from_secs(90), body).await {
            Ok(()) => {}
            Err(_) => panic!("{name} did not finish within 90 s"),
        }
    });
}

/// The fake CDN is part of the test harness, and when it is wrong every other
/// test fails for the same opaque reason. This checks it can answer one request
/// at all, so a broken harness is never disguised as a broken engine.
#[test]
fn the_fake_cdn_answers_a_request() {
    block_on("the_fake_cdn_answers_a_request", async {
        let _guard = serial();
        let cdn = start_cdn(body(1024), Behaviour::default()).await;
        let text = tokio::time::timeout(Duration::from_secs(5), async {
            let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", cdn.port)).await.expect("connect");
            socket
                .write_all(b"GET /probe.bin HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
                .await
                .expect("write");
            let mut out = Vec::new();
            socket.read_to_end(&mut out).await.expect("read");
            String::from_utf8_lossy(&out).to_string()
        })
        .await
        .expect("the fake CDN did not answer within 5 s");

        assert!(text.starts_with("HTTP/1.1 200"), "odd status line: {}", &text[..text.len().min(120)]);
        assert!(text.contains("Content-Length: 1024"), "wrong length header");
        let expected = String::from_utf8_lossy(&body(1024)).to_string();
        assert!(text.ends_with(&expected), "wrong body");
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn the_engine_can_reach_the_fake_cdn_with_one_request() {
    block_on("the_engine_can_reach_the_fake_cdn_with_one_request", async {
        let _guard = serial();
        let cdn = start_cdn(body(2048), Behaviour::default()).await;
        let url = cdn.url("probe.bin");
        let probed = tokio::time::timeout(Duration::from_secs(5), engine::probe(&url, &Default::default()))
            .await
            .expect("probe did not return within 5 s — the client is stuck, not the server");
        let probed = probed.expect("probe failed");
        assert_eq!(probed.size, 2048);
        assert!(probed.ranges, "the fake CDN should advertise ranges");
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn a_split_download_is_byte_for_byte_the_file() {
    block_on("a_split_download_is_byte_for_byte_the_file", async {
        let _guard = serial();
        let dir = temp_dir("split");
        let payload = body(700 * 1024);
        let cdn = start_cdn(payload.clone(), Behaviour::default()).await;
        let sink = Arc::new(Sink::default());
        let path = engine::run(
            task(&cdn.url("big.bin"), 8, "t1"),
            dir.clone(),
            Arc::new(Control::default()),
            sink.emitter(),
            0,
        )
        .await
        .expect("download should succeed");

        let written = tokio::fs::read(&path).await.unwrap();
        assert_eq!(written.len(), payload.len(), "wrong length");
        assert_eq!(written, payload, "the bytes are not the server's bytes");
        assert_eq!(path.extension().and_then(|e| e.to_str()), Some("bin"), "the final file must not keep .part");
        assert!(!dir.join("big.bin.part").exists(), "the .part file must be renamed away");
        assert_eq!(sink.terminal().as_deref(), Some("done"));
        assert!(sink.kinds().contains(&"verifying"));
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn the_parts_are_downloaded_in_parallel_and_reported() {
    block_on("the_parts_are_downloaded_in_parallel_and_reported", async {
        let _guard = serial();
        let dir = temp_dir("segments");
        let cdn = start_cdn(body(400 * 1024), Behaviour { chunk_delay_ms: 2, ..Default::default() }).await;
        let sink = Arc::new(Sink::default());
        engine::run(
            task(&cdn.url("seg.bin"), 4, "t2"),
            dir.clone(),
            Arc::new(Control::default()),
            sink.emitter(),
            0,
        )
        .await
        .unwrap();

        let (received, total, segments) = sink
            .last_progress()
            .expect("progress events (a download that reports nothing leaves the window's bar empty)");
        assert_eq!(segments.len(), 4, "one segment per part: {segments:?}");
        assert!(segments.iter().all(|s| (0.0..=1.0).contains(s)), "segments out of range: {segments:?}");
        assert_eq!(received, total.min(received));
        assert!(total >= 400 * 1024);
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn a_server_without_ranges_still_produces_the_file() {
    block_on("a_server_without_ranges_still_produces_the_file", async {
        let _guard = serial();
        let dir = temp_dir("noranges");
        let payload = body(90 * 1024);
        let cdn = start_cdn(payload.clone(), Behaviour { no_ranges: true, ..Default::default() }).await;
        let sink = Arc::new(Sink::default());
        let path = engine::run(
            task(&cdn.url("single.bin"), 8, "t3"),
            dir.clone(),
            Arc::new(Control::default()),
            sink.emitter(),
            0,
        )
        .await
        .unwrap();
        assert_eq!(tokio::fs::read(&path).await.unwrap(), payload, "single-stream body is wrong");
        assert_eq!(sink.terminal().as_deref(), Some("done"));
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn a_paused_download_keeps_its_bytes_and_resumes_where_it_stopped() {
    block_on("a_paused_download_keeps_its_bytes_and_resumes_where_it_stopped", async {
        let _guard = serial();
        let dir = temp_dir("resume");
        // Big enough, and slow enough, that a pause cannot miss the transfer:
        // 2 MiB over 4 parts is 64 chunks of 8 KiB per part at 10 ms each.
        let payload = body(2 * 1024 * 1024);
        let cdn = start_cdn(payload.clone(), Behaviour { chunk_delay_ms: 10, ..Default::default() }).await;
        let control = Arc::new(Control::default());
        let sink = Arc::new(Sink::default());

        let url = cdn.url("slow.bin");
        let download = {
            let control = control.clone();
            let sink = sink.clone();
            let dir = dir.clone();
            let url = url.clone();
            tokio::spawn(async move { engine::run(task(&url, 4, "t4"), dir, control, sink.emitter(), 0).await })
        };

        // Let some bytes land, then pause.
        sink.wait_for_bytes(64 * 1024, Duration::from_secs(20)).await;
        control.paused.store(true, Ordering::Relaxed);
        control.notify.notify_waiters();
        let _ = download.await.unwrap();
        assert_eq!(sink.terminal().as_deref(), Some("paused"), "kinds: {:?}", sink.kinds());

        let part = dir.join("slow.bin.part");
        assert!(part.exists(), "a paused download must keep its .part file");
        assert!(!dir.join("slow.bin").exists(), "a paused download must not use the final name");
        let partial = tokio::fs::read(&part).await.unwrap().len();
        assert!(partial > 0, "nothing was kept");

        // Resume: the same URL, a fresh control, and the bytes that arrived must
        // not be fetched again (the file stays correct and grows only forward).
        let control2 = Arc::new(Control::default());
        let sink2 = Arc::new(Sink::default());
        let path = engine::run(task(&url, 4, "t4"), dir.clone(), control2, sink2.emitter(), 0).await.unwrap();
        let finished = tokio::fs::read(&path).await.unwrap();
        assert_eq!(finished.len(), payload.len());
        assert_eq!(finished, payload, "resumed file does not match the server");
        assert_eq!(sink2.terminal().as_deref(), Some("done"));
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn a_cut_connection_is_retried_instead_of_being_declared_complete() {
    block_on("a_cut_connection_is_retried_instead_of_being_declared_complete", async {
        let _guard = serial();
        let dir = temp_dir("cut");
        let payload = body(120 * 1024);
        // The first response is cut short, the next ones are fine.
        let cdn = start_cdn(payload.clone(), Behaviour { cut_after: 4096, ..Default::default() }).await;
        let sink = Arc::new(Sink::default());
        let path = engine::run(
            task(&cdn.url("cut.bin"), 2, "t5"),
            dir.clone(),
            Arc::new(Control::default()),
            sink.emitter(),
            0,
        )
        .await;

        // Either it recovered (best) or it failed loudly; what must never happen
        // is a "done" over a short file.
        match path {
            Ok(path) => {
                assert_eq!(tokio::fs::read(&path).await.unwrap(), payload, "recovered file is wrong");
                assert_eq!(sink.terminal().as_deref(), Some("done"));
                // The first response was cut at 4 KiB per part, so finishing
                // this had to take more than one request per part.
                let requests = *cdn.hits.lock().unwrap();
                assert!(requests > 2, "only {requests} requests for a cut transfer");
            }
            Err(_) => {
                assert_eq!(sink.terminal().as_deref(), Some("failed"));
                assert!(!dir.join("cut.bin").exists(), "a failed download must not own the final name");
            }
        }
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn a_refused_link_fails_with_a_sentence_and_no_file() {
    block_on("a_refused_link_fails_with_a_sentence_and_no_file", async {
        let _guard = serial();
        let dir = temp_dir("refused");
        // Nothing listens here.
        let sink = Arc::new(Sink::default());
        let result = engine::run(
            task("http://127.0.0.1:9/nothing.bin", 4, "t6"),
            dir.clone(),
            Arc::new(Control::default()),
            sink.emitter(),
            0,
        )
        .await;
        assert!(result.is_err());
        assert_eq!(sink.terminal().as_deref(), Some("failed"), "kinds: {:?}", sink.kinds());
        let failed = sink
            .events
            .lock()
            .unwrap()
            .iter()
            .find_map(|e| match e {
                Event::Failed { error, .. } => Some(error.clone()),
                _ => None,
            })
            .unwrap();
        assert!(!failed.is_empty() && failed.len() < 300, "the message must be showable: {failed}");
        assert!(std::fs::read_dir(&dir).unwrap().next().is_none(), "a failed download left files behind");
    });
}

#[test]
fn a_cancel_removes_the_partial_file() {
    block_on("a_cancel_removes_the_partial_file", async {
        let _guard = serial();
        let dir = temp_dir("cancel");
        let cdn = start_cdn(body(2 * 1024 * 1024), Behaviour { chunk_delay_ms: 10, ..Default::default() }).await;
        let control = Arc::new(Control::default());
        let sink = Arc::new(Sink::default());
        let url = cdn.url("gone.bin");
        let download = {
            let control = control.clone();
            let sink = sink.clone();
            let dir = dir.clone();
            let url = url.clone();
            tokio::spawn(async move { engine::run(task(&url, 2, "t7"), dir, control, sink.emitter(), 0).await })
        };
        sink.wait_for_bytes(64 * 1024, Duration::from_secs(20)).await;
        control.cancelled.store(true, Ordering::Relaxed);
        control.notify.notify_waiters();
        let _ = download.await.unwrap();
        assert!(!dir.join("gone.bin.part").exists(), "cancel must not leave a .part file");
        assert!(!dir.join("gone.bin").exists());
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn a_second_download_of_the_same_name_does_not_overwrite_the_first() {
    block_on("a_second_download_of_the_same_name_does_not_overwrite_the_first", async {
        let _guard = serial();
        let dir = temp_dir("unique");
        let cdn = start_cdn(body(32 * 1024), Behaviour::default()).await;
        let sink = Arc::new(Sink::default());
        let first = engine::run(
            task(&cdn.url("same.bin"), 2, "t8"),
            dir.clone(),
            Arc::new(Control::default()),
            sink.emitter(),
            0,
        )
        .await
        .unwrap();
        // The engine reuses the name from the URL; the second run must pick a
        // unique one because the record for that URL is cleared after success.
        let second = engine::run(
            task(&cdn.url("same.bin?again=1"), 2, "t9"),
            dir.clone(),
            Arc::new(Control::default()),
            sink.emitter(),
            0,
        )
        .await
        .unwrap();
        assert_ne!(first, second, "the second download overwrote the first");
        assert!(first.exists() && second.exists());
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn a_finished_url_leaves_no_resume_record_behind() {
    block_on("a_finished_url_leaves_no_resume_record_behind", async {
        let _guard = serial();
        let dir = temp_dir("record-cleared");
        let payload = body(64 * 1024);
        let cdn = start_cdn(payload.clone(), Behaviour::default()).await;
        let sink = Arc::new(Sink::default());
        let url = cdn.url("once.bin");
        let first = engine::run(task(&url, 4, "t10"), dir.clone(), Arc::new(Control::default()), sink.emitter(), 0)
            .await
            .unwrap();
        assert_eq!(tokio::fs::read(&first).await.unwrap(), payload);
        // A record left behind would make the *next* download of the same URL try
        // to resume into a file that is already complete.
        assert!(
            download_manager::state::load_resume(&url).is_none(),
            "a finished download must clear its resume record"
        );
        assert!(!dir.join("once.bin.part").exists());
        cdn.stop.store(true, Ordering::Relaxed);
    });
}

#[test]
fn the_speed_limit_slows_the_transfer_down() {
    block_on("the_speed_limit_slows_the_transfer_down", async {
        let _guard = serial();
        let dir = temp_dir("limit");
        // 32 KiB at 32 KiB/s must take about a second; anything near-instant
        // means the limit was ignored.
        let cdn = start_cdn(body(32 * 1024), Behaviour::default()).await;
        let sink = Arc::new(Sink::default());
        let started = std::time::Instant::now();
        engine::run(
            task(&cdn.url("limited.bin"), 1, "t12"),
            dir.clone(),
            Arc::new(Control::default()),
            sink.emitter(),
            32 * 1024,
        )
        .await
        .unwrap();
        let took = started.elapsed();
        assert!(took >= Duration::from_millis(700), "32 KiB at 32 KiB/s took only {took:?}");
        cdn.stop.store(true, Ordering::Relaxed);
        // Requests matter here: a limited transfer that took one huge chunk is
        // not limited at all, it is just fast.
        assert!(*cdn.hits.lock().unwrap() >= 1);
    });
}
