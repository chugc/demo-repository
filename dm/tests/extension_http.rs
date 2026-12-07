//! The extension's endpoints, over real sockets.
//!
//! These are the requests a browser actually sends — the preflight, the ping,
//! the push of caught links, the one-use fetch link — because the part that has
//! failed before is not the logic but the bytes on the wire. A body that never
//! reached the parser, an `OPTIONS` answered without `Access-Control-Allow-Origin`,
//! a `/extension/` route that needed a ticket: all of those look fine in a unit
//! test and fail the moment Chrome tries them.
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use download_manager::bridge;

const EXT_ORIGIN: &str = "chrome-extension://jmjopbpfmnfidaglpebafdpoojgckcli";

/// `bridge::take_queued` is process-wide — it is the app's one hand-off queue —
/// and cargo runs these tests in parallel threads. Any test that drains it must
/// hold this, or one test's `take` steals another's link and both fail at
/// random. (An earlier version of this file had exactly that bug, visible only
/// as a 1-in-8 flake on CI.)
fn queue_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Start the bridge on a free port and return it.
async fn start_bridge() -> u16 {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
    let port = listener.local_addr().unwrap().port();
    let tickets = std::sync::Arc::new(bridge::Tickets::default());
    tokio::spawn(bridge::serve(listener, tickets));
    // The listener is already bound, so a connect cannot race the spawn.
    tokio::time::sleep(Duration::from_millis(30)).await;
    port
}

struct Reply {
    status: u16,
    head: String,
    body: String,
}

impl Reply {
    fn header(&self, name: &str) -> Option<&str> {
        self.head
            .split("\r\n")
            .find_map(|line| line.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case(name)).map(|(_, v)| v.trim()))
    }
}

/// One request, one connection, like a browser makes.
async fn request(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> Reply {
    let mut socket = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
    let mut head = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
    for (k, v) in headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    if !body.is_empty() {
        head.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    head.push_str("\r\n");
    socket.write_all(head.as_bytes()).await.expect("write head");
    if !body.is_empty() {
        socket.write_all(body.as_bytes()).await.expect("write body");
    }
    let mut raw = Vec::new();
    // A read timeout so a hang is a failure, not a hung test run.
    tokio::time::timeout(Duration::from_secs(5), socket.read_to_end(&mut raw))
        .await
        .expect("the bridge answered")
        .expect("read");
    let text = String::from_utf8_lossy(&raw).to_string();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((text.as_str(), ""));
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    Reply { status, head: head.to_string(), body: body.to_string() }
}

#[tokio::test]
async fn the_extension_can_ping_and_read_the_inbox() {
    let port = start_bridge().await;
    let ping = request(port, "GET", "/extension/ping", &[("Origin", EXT_ORIGIN)], "").await;
    assert_eq!(ping.status, 200, "{}", ping.head);
    assert_eq!(ping.header("access-control-allow-origin"), Some(EXT_ORIGIN));
    assert!(ping.body.contains("\"ok\":true"), "{}", ping.body);

    let links = request(port, "GET", "/extension/links", &[("Origin", EXT_ORIGIN)], "").await;
    assert_eq!(links.status, 200);
    assert!(links.body.contains("\"links\""), "{}", links.body);
}

#[tokio::test]
async fn a_preflight_is_answered_so_a_post_is_allowed() {
    // Chrome sends this before every JSON POST. Without the header the POST
    // never happens, and the extension looks broken for no visible reason.
    let port = start_bridge().await;
    let reply = request(
        port,
        "OPTIONS",
        "/extension/links",
        &[("Origin", EXT_ORIGIN), ("Access-Control-Request-Method", "POST"), ("Access-Control-Request-Headers", "content-type")],
        "",
    )
    .await;
    assert_eq!(reply.status, 204, "{}", reply.head);
    assert_eq!(reply.header("access-control-allow-origin"), Some(EXT_ORIGIN));
    assert!(reply.header("access-control-allow-headers").unwrap_or("").to_ascii_lowercase().contains("content-type"));
}

#[tokio::test]
async fn a_web_page_cannot_use_the_extension_api() {
    // The one guarantee that makes a loopback API safe to leave listening.
    let port = start_bridge().await;
    for origin in ["https://evil.example", "http://localhost:3000", "null"] {
        let get = request(port, "GET", "/extension/links", &[("Origin", origin)], "").await;
        assert_eq!(get.status, 403, "{origin} could read the inbox");
        assert!(get.header("access-control-allow-origin").is_none());

        let post = request(port, "POST", "/extension/download", &[("Origin", origin), ("Content-Type", "application/json")], r#"{"url":"https://example.com/a.zip"}"#).await;
        assert_eq!(post.status, 403, "{origin} could queue a download");
    }
}

#[tokio::test]
async fn caught_links_are_accepted_and_private_addresses_are_not() {
    let port = start_bridge().await;
    let body = r#"{"links":[
        {"url":"https://files.example.com/handbook.zip","name":"handbook.zip","kind":"archive","size":1234},
        {"url":"http://127.0.0.1:9000/secrets","name":"secrets"},
        {"url":"http://192.168.1.1/admin.zip","name":"admin.zip"}
    ]}"#;
    let reply = request(port, "POST", "/extension/links", &[("Origin", EXT_ORIGIN), ("Content-Type", "application/json")], body).await;
    assert_eq!(reply.status, 200, "{}", reply.head);
    assert!(reply.body.contains("\"accepted\":1"), "{}", reply.body);
    assert!(reply.body.contains("127.0.0.1"), "the refusal must name what it refused: {}", reply.body);

    let list = request(port, "GET", "/extension/links", &[("Origin", EXT_ORIGIN)], "").await;
    assert!(list.body.contains("handbook.zip"));
    assert!(!list.body.contains("secrets"), "a loopback URL must never be listed: {}", list.body);
}

#[tokio::test]
async fn a_fetch_link_is_issued_once_and_for_a_public_url_only() {
    let port = start_bridge().await;
    let ok = request(
        port,
        "POST",
        "/extension/fetch",
        &[("Origin", EXT_ORIGIN), ("Content-Type", "application/json")],
        r#"{"url":"https://files.example.com/handbook.zip","name":"handbook.zip"}"#,
    )
    .await;
    assert_eq!(ok.status, 200, "{}", ok.head);
    assert!(ok.body.contains("\"url\":\"/d/"), "{}", ok.body);

    let bad = request(
        port,
        "POST",
        "/extension/fetch",
        &[("Origin", EXT_ORIGIN), ("Content-Type", "application/json")],
        r#"{"url":"http://127.0.0.1:8787/health"}"#,
    )
    .await;
    assert_eq!(bad.status, 403);
}

#[tokio::test]
async fn a_queued_download_waits_for_the_app_to_take_it() {
    let _guard = queue_lock();
    let port = start_bridge().await;
    let reply = request(
        port,
        "POST",
        "/extension/download",
        &[("Origin", EXT_ORIGIN), ("Content-Type", "application/json")],
        r#"{"url":"https://files.example.com/handbook.zip","name":"handbook.zip"}"#,
    )
    .await;
    assert_eq!(reply.status, 200, "{}", reply.head);
    let queued = bridge::take_queued();
    assert!(
        queued.iter().any(|(u, n, _)| u == "https://files.example.com/handbook.zip" && n == "handbook.zip"),
        "the app must be handed the link and its name: {queued:?}"
    );
}

#[tokio::test]
async fn the_bridge_still_serves_its_old_endpoints() {
    // The extension did not replace the existing bridge; a browser that saved a
    // ticket link last week must still work.
    let port = start_bridge().await;
    let health = request(port, "GET", "/health", &[], "").await;
    assert_eq!(health.status, 200);
}

#[tokio::test]
async fn a_session_goes_with_the_link_but_only_to_its_own_host() {
    let _guard = queue_lock();
    let port = start_bridge().await;
    let _ = bridge::take_queued(); // a previous test in this process may have left one

    // The shape the extension sends after `onSendHeaders`.
    let reply = request(
        port,
        "POST",
        "/extension/download",
        &[("Origin", EXT_ORIGIN), ("Content-Type", "application/json")],
        r#"{"url":"https://portal.example.edu/files/handout.pdf","name":"handout.pdf","identity":{"host":"portal.example.edu","headers":[["cookie","sid=session-42"],["referer","https://portal.example.edu/course/7"],["content-length","999"]]}}"#,
    )
    .await;
    assert_eq!(reply.status, 200, "{}", reply.head);
    let queued = bridge::take_queued();
    let (_, _, identity) = queued
        .iter()
        .find(|(u, _, _)| u.contains("handout.pdf"))
        .expect("the link must be queued");
    assert_eq!(identity.host, "portal.example.edu");
    // The cookie and referer survive; the framing header never reaches the app.
    assert_eq!(identity.get("cookie"), Some("sid=session-42"));
    assert_eq!(identity.get("referer"), Some("https://portal.example.edu/course/7"));
    assert_eq!(identity.get("content-length"), None, "framing headers are dropped on arrival too");

    // A session addressed to another host is thrown away rather than stored: a
    // link can be caught on one site and point at another.
    let reply = request(
        port,
        "POST",
        "/extension/download",
        &[("Origin", EXT_ORIGIN), ("Content-Type", "application/json")],
        r#"{"url":"https://cdn.other.org/a.zip","name":"a.zip","identity":{"host":"portal.example.edu","headers":[["cookie","sid=session-42"]]}}"#,
    )
    .await;
    assert_eq!(reply.status, 200, "{}", reply.head);
    let queued = bridge::take_queued();
    let (_, _, identity) = queued
        .iter()
        .find(|(u, _, _)| u.contains("a.zip"))
        .expect("the link must still be queued");
    assert!(
        identity.is_empty(),
        "a cookie for another host must not travel with this link: {identity:?}"
    );
}

#[tokio::test]
async fn many_links_arrive_in_one_request_and_one_bad_one_does_not_lose_the_rest() {
    let _guard = queue_lock();
    let port = start_bridge().await;
    let _ = bridge::take_queued();

    let reply = request(
        port,
        "POST",
        "/extension/download-all",
        &[("Origin", EXT_ORIGIN), ("Content-Type", "application/json")],
        r#"{"links":[
            {"url":"https://files.example.com/a.zip","name":"a.zip"},
            {"url":"https://files.example.com/b.pdf","name":"b.pdf"},
            {"url":"http://127.0.0.1:8787/health","name":"local"},
            {"url":"file:///etc/passwd","name":"nope"},
            {"url":"https://portal.example.edu/c.pdf","name":"c.pdf","identity":{"host":"portal.example.edu","headers":[["cookie","sid=1"]]}}
        ]}"#,
    )
    .await;
    assert_eq!(reply.status, 200, "{}", reply.head);
    let body: serde_json::Value = serde_json::from_str(&reply.body).expect("json");
    assert_eq!(body["accepted"], 3, "three public links, two refused: {body}");
    assert_eq!(
        body["refused"].as_array().map(|a| a.len()),
        Some(2),
        "the private and the file:// link are named back: {body}"
    );

    let queued = bridge::take_queued();
    let urls: Vec<&str> = queued.iter().map(|(u, _, _)| u.as_str()).collect();
    assert_eq!(urls.len(), 3, "only the accepted links are queued: {urls:?}");
    // The session travels with the one link it belongs to, and only that one.
    let with_session: Vec<&str> = queued
        .iter()
        .filter(|(_, _, id)| id.get("cookie").is_some())
        .map(|(u, _, _)| u.as_str())
        .collect();
    assert_eq!(with_session, vec!["https://portal.example.edu/c.pdf"]);
}
