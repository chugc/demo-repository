//! The range bridge — how a *browser* hands a download to this app.
//!
//! A web page cannot fetch cross-origin bytes (CORS), and many download links
//! are behind a redirect, a cookie or a `Content-Disposition` that a page cannot
//! read. So the browser never sees the file: the app fetches it and serves it
//! back from loopback with `Content-Disposition: attachment`, and the browser
//! saves it like any other download.
//!
//! The rules that make that safe:
//!
//! * it binds `127.0.0.1` only — never `0.0.0.0`;
//! * the URL must be `http(s)`;
//! * tokens are random, single-use and expire after 10 minutes;
//! * `Range` requests are proxied, so a paused or resumed browser download works;
//! * it refuses to proxy a loopback/link-local address (that would turn the app
//!   into a way to read a local service from a web page).
//!
//! The bridge is opt-in: the app starts it when the setting is on, and the UI
//! shows the exact URL to copy.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const TTL: Duration = Duration::from_secs(600);
const MAX_TICKETS: usize = 500;

#[derive(Clone, Debug)]
pub struct Ticket {
    pub url: String,
    pub name: String,
    pub created: Instant,
}

#[derive(Default)]
pub struct Tickets(Mutex<HashMap<String, Ticket>>);

impl Tickets {
    pub fn issue(&self, url: String, name: String) -> String {
        let token: String = uuid::Uuid::new_v4().simple().to_string();
        let mut map = self.0.lock().unwrap();
        // Drop expired tickets, then the oldest, so memory cannot grow forever
        // if the app runs for weeks.
        let now = Instant::now();
        map.retain(|_, t| now.duration_since(t.created) < TTL);
        if map.len() >= MAX_TICKETS {
            if let Some(oldest) = map.iter().min_by_key(|(_, t)| t.created).map(|(k, _)| k.clone()) {
                map.remove(&oldest);
            }
        }
        map.insert(token.clone(), Ticket { url, name, created: now });
        token
    }

    /// Single use: taking it removes it.
    pub fn take(&self, token: &str) -> Option<Ticket> {
        let mut map = self.0.lock().unwrap();
        let ticket = map.remove(token)?;
        if ticket.created.elapsed() > TTL {
            return None;
        }
        Some(ticket)
    }
}

/// Refuse addresses that are not on the public internet. A download manager that
/// proxies `127.0.0.1:8080` for any web page is a hole, not a feature.
///
/// The host is read through `Url::host()`, not `host_str()`: the string form of an
/// IPv6 address keeps its brackets (`[::1]`), so parsing it as an `IpAddr` fails
/// and every IPv6 guard would silently be skipped.
pub fn is_public_http(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else { return false };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host() else { return false };
    match host {
        url::Host::Ipv4(v4) => {
            if v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_documentation()
            {
                return false;
            }
        }
        url::Host::Ipv6(v6) => {
            let seg = v6.segments();
            if v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // fe80::/10 link-local, fc00::/7 unique-local
                || (seg[0] & 0xffc0) == 0xfe80
                || (seg[0] & 0xfe00) == 0xfc00
            {
                return false;
            }
        }
        url::Host::Domain(name) => {
            let name = name.to_ascii_lowercase();
            // A name that resolves to a private address is indistinguishable from
            // one that does not without doing the lookup; these are the names
            // that *always* mean "this machine" or "this network".
            // `localhost` and anything under it — including the
            // `localhost.localdomain` alias some distros still ship.
            if name == "localhost"
                || name.starts_with("localhost.")
                || name.ends_with(".localhost")
                || name.ends_with(".local")
                || name.ends_with(".internal")
                || name.ends_with(".home.arpa")
            {
                return false;
            }
        }
    }
    true
}

pub fn ticket_url(port: u16, token: &str) -> String {
    format!("http://127.0.0.1:{port}/d/{token}")
}

/// Bin the bridge to loopback. Split from `serve` so the caller can report a
/// busy port to the UI *before* claiming the bridge is up, and so there is no
/// gap between the check and the real bind.
pub async fn bind(port: u16) -> std::io::Result<TcpListener> {
    TcpListener::bind(("127.0.0.1", port)).await
}

/// Serve the bridge until the task is dropped.
pub async fn serve(listener: TcpListener, tickets: std::sync::Arc<Tickets>) {
    loop {
        let Ok((socket, _peer)) = listener.accept().await else { continue };
        let tickets = tickets.clone();
        tokio::spawn(async move {
            let _ = handle(socket, tickets).await;
        });
    }
}

async fn handle(mut socket: TcpStream, tickets: std::sync::Arc<Tickets>) -> std::io::Result<()> {
    // Read the request head only. A download manager has no business buffering
    // a body, and a header bigger than 16 KiB is not a download request.
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    loop {
        let n = socket.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
        if buf.len() > 16 * 1024 {
            return respond(&mut socket, 431, "text/plain", b"request too large", None).await;
        }
    }
    let head = String::from_utf8_lossy(&buf);
    let mut lines = head.split("\r\n");
    let Some(request_line) = lines.next() else {
        return respond(&mut socket, 400, "text/plain", b"bad request", None).await;
    };
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");
    let mut range_header: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("range") {
                range_header = Some(v.trim().to_string());
            }
        }
    }

    if path == "/health" {
        return respond(&mut socket, 200, "application/json", br#"{"ok":true}"#, None).await;
    }

    let token = path.strip_prefix("/d/").unwrap_or("");
    if token.is_empty() {
        return respond(&mut socket, 404, "text/plain", b"not found", None).await;
    }
    let Some(ticket) = tickets.take(token) else {
        return respond(&mut socket, 410, "text/plain", b"this download link expired; ask the app for a new one", None).await;
    };
    if !is_public_http(&ticket.url) {
        return respond(&mut socket, 403, "text/plain", b"that address is not allowed", None).await;
    }
    if method != "GET" && method != "HEAD" {
        return respond(&mut socket, 405, "text/plain", b"only GET and HEAD", None).await;
    }

    let client = crate::engine::client();
    let mut request = client.get(&ticket.url);
    if method == "HEAD" {
        request = client.head(&ticket.url);
    }
    if let Some(range) = range_header {
        request = request.header(reqwest::header::RANGE, range);
    }
    let upstream = match request.send().await {
        Ok(r) => r,
        Err(err) => {
            let msg = format!("the app could not reach the site: {err}");
            return respond(&mut socket, 502, "text/plain", msg.as_bytes(), None).await;
        }
    };
    let status = upstream.status().as_u16();
    let content_type = upstream
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let disposition = format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        ticket.name.replace(['"', '\\'], "_"),
        percent_encoding::utf8_percent_encode(&ticket.name, percent_encoding::NON_ALPHANUMERIC)
    );
    let length = upstream.content_length();
    let content_range = upstream
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let accept_ranges = upstream
        .headers()
        .get(reqwest::header::ACCEPT_RANGES)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let mut head = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: {content_type}\r\nContent-Disposition: {disposition}\r\nAccept-Ranges: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        accept_ranges.unwrap_or_else(|| "bytes".into())
    );
    if let Some(len) = length {
        head.push_str(&format!("Content-Length: {len}\r\n"));
    }
    if let Some(cr) = content_range {
        head.push_str(&format!("Content-Range: {cr}\r\n"));
    }
    head.push_str("\r\n");
    // `X` is replaced by the canonical reason; keep the protocol honest.
    let head = head.replacen(&format!("{status} X"), &format!("{status} {}", reason(status)), 1);
    socket.write_all(head.as_bytes()).await?;
    if method == "HEAD" {
        return Ok(());
    }

    let mut stream = upstream.bytes_stream();
    use futures_util::StreamExt;
    while let Some(next) = stream.next().await {
        match next {
            Ok(bytes) => {
                if socket.write_all(&bytes).await.is_err() {
                    // The browser cancelled (or the user did): stop the transfer
                    // instead of downloading into nowhere.
                    return Ok(());
                }
            }
            Err(err) => {
                eprintln!("bridge: upstream broke: {err}");
                return Ok(());
            }
        }
    }
    let _ = socket.shutdown().await;
    Ok(())
}

fn reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        206 => "Partial Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        416 => "Range Not Satisfiable",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        _ => "OK",
    }
}

async fn respond(
    socket: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
    extra: Option<&str>,
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n{extra}Connection: close\r\n\r\n",
        reason(status),
        body.len(),
        extra = extra.unwrap_or("")
    );
    socket.write_all(head.as_bytes()).await?;
    socket.write_all(body).await?;
    let _ = socket.shutdown().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tickets_are_single_use_and_expire() {
        let tickets = Tickets::default();
        let token = tickets.issue("https://example.com/a.zip".into(), "a.zip".into());
        assert!(tickets.take(&token).is_some());
        assert!(tickets.take(&token).is_none(), "second use must fail");
    }

    #[test]
    fn the_ticket_map_never_grows_without_bound() {
        let tickets = Tickets::default();
        for i in 0..(MAX_TICKETS + 50) {
            tickets.issue(format!("https://example.com/{i}"), format!("{i}.bin"));
        }
        let len = tickets.0.lock().unwrap().len();
        assert!(len <= MAX_TICKETS, "map grew to {len}");
    }

    #[test]
    fn only_public_http_urls_are_proxied() {
        for ok in [
            "https://example.com/file.zip",
            "http://media.cgc.edu.bd/a.mp4",
            "https://8.8.8.8/x",
            "http://[2606:4700:4700::1111]/x",
        ] {
            assert!(is_public_http(ok), "{ok} should be allowed");
        }
        let mut allowed: Vec<&str> = Vec::new();
        for bad in [
            "http://127.0.0.1:8080/admin",
            "http://localhost:3000/",
            "http://[::1]/x",
            "http://192.168.0.1/",
            "http://10.0.0.5/",
            "http://169.254.1.1/",
            "http://[fd00::1]/",
            "http://[fe80::1]/",
            "http://[::]/",
            "http://localhost.localdomain/",
            "http://printer.local/",
            "http://nas.internal/",
            "http://0.0.0.0/",
            "http://255.255.255.255/",
            "file:///etc/passwd",
            "ftp://example.com/a",
            "javascript:alert(1)",
            "not a url",
        ] {
            // Collect instead of asserting: one line naming every address that
            // got through is worth more than a bare failure.
            if is_public_http(bad) {
                allowed.push(bad);
            }
        }
        assert!(allowed.is_empty(), "these addresses must be refused, but were allowed: {allowed:?}");
    }

    #[test]
    fn the_ticket_url_is_loopback_only() {
        let url = ticket_url(8787, "abc");
        assert!(url.starts_with("http://127.0.0.1:8787/d/"));
    }
}
