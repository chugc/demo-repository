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
//!
//! ## The extension's half of it
//!
//! A browser extension cannot call a native app directly, and native-messaging
//! hosts need a per-browser manifest written into a per-browser profile, which is
//! where browser integration usually dies. So the extension talks to the same
//! loopback server over plain HTTP:
//!
//! ```text
//! GET  /extension/ping             -> {"ok":true,"app":"download-manager","version":"1.0.0"}
//! GET  /extension/links?limit=100  -> {"links":[{url,name,kind,size,pageUrl,seenAt}]}
//! POST /extension/fetch            -> {"token":"…","url":"http://127.0.0.1:8787/d/…"}
//! POST /extension/download         -> saves a link in the app itself, returns its id
//! ```
//!
//! Three rules make that safe to expose to any page on the machine:
//!
//! * **CORS is granted narrowly.** `chrome-extension://` origins and this app's
//!   own window only, never `*` — a web page cannot read or push links just by
//!   being open in a tab. `POST` is a preflighted request, and the preflight is
//!   where this is enforced.
//! * **`/extension/fetch` is a bearer capability.** It returns a ticket that the
//!   browser redeems once; without the ticket there is nothing to proxy.
//! * **Every URL still goes through `is_public_http`**, so the bridge cannot be
//!   pointed at a router, a printer or a local service.

use std::sync::OnceLock;

/// The links the extension has caught, newest first, bounded.
#[derive(Default)]
pub struct Inbox(Mutex<Vec<Caught>>);

/// One caught link, as the extension saw it.
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Caught {
    pub url: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub page_url: String,
    /// Milliseconds since the epoch, so the list can say how long ago.
    #[serde(default)]
    pub seen_at: u64,
    /// Set by the app when the link has been queued for download.
    #[serde(default)]
    pub taken: bool,
    /// The browser's cookie/referer/UA for this link's host, as the extension
    /// saw it. Empty when the extension could not read the request headers.
    #[serde(default, skip_serializing_if = "crate::identity::Identity::is_empty")]
    pub identity: crate::identity::Identity,
    /// A playlist the app has to join (HLS), not a file to save as it stands.
    /// Carried through the inbox so the window can show a stream row from the
    /// first click, before any progress event arrives.
    #[serde(default)]
    pub stream: bool,
}

const MAX_CAUGHT: usize = 200;

impl Inbox {
    /// Add a link, or move it to the front if it is already known. Returns how
    /// many are still waiting, which the toolbar badge shows.
    pub fn push(&self, mut item: Caught) -> usize {
        let mut list = self.0.lock().unwrap();
        if item.seen_at == 0 {
            item.seen_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
        }
        item.taken = false;
        list.retain(|existing| existing.url != item.url);
        list.insert(0, item);
        list.truncate(MAX_CAUGHT);
        list.iter().filter(|c| !c.taken).count()
    }

    pub fn links(&self, limit: usize) -> Vec<Caught> {
        let list = self.0.lock().unwrap();
        list.iter().take(limit.clamp(1, MAX_CAUGHT)).cloned().collect()
    }

    pub fn mark_taken(&self, url: &str) {
        if let Some(item) = self.0.lock().unwrap().iter_mut().find(|c| c.url == url) {
            item.taken = true;
        }
    }

    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }

    /// Drop one link, e.g. after the user says they do not want it.
    pub fn forget(&self, url: &str) {
        self.0.lock().unwrap().retain(|c| c.url != url);
    }

    pub fn waiting(&self) -> usize {
        self.0.lock().unwrap().iter().filter(|c| !c.taken).count()
    }
}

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

/// Links the extension has queued, drained by the app's own service loop so a
/// caught link becomes a normal download in the list.
///
/// The static lives at module scope on purpose: a `static` declared inside each
/// function is a *different* static per function, so `push` and `take` would
/// have their own queues and a hand-off would silently never arrive. A test
/// caught exactly that.
fn queued_links() -> &'static Mutex<Vec<(String, String, crate::identity::Identity)>> {
    static QUEUED: OnceLock<Mutex<Vec<(String, String, crate::identity::Identity)>>> = OnceLock::new();
    QUEUED.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn take_queued() -> Vec<(String, String, crate::identity::Identity)> {
    let mut queue = queued_links().lock().unwrap();
    std::mem::take(&mut *queue)
}

/// Queue a link with the browser's identity for it. A hand-off without an
/// identity is the same call with `Identity::default()`, which sends nothing
/// extra — the old behaviour.
pub fn push_queued_with(url: String, name: String, identity: crate::identity::Identity) {
    let mut queue = queued_links().lock().unwrap();
    // Bounded: a page that fires a thousand hand-offs must not grow this without
    // limit while the app is busy downloading something else.
    if queue.len() < 200 {
        queue.push((url, name, identity));
    }
}

pub fn push_queued(url: String, name: String) {
    push_queued_with(url, name, crate::identity::Identity::default());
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
    let inbox = inbox();
    loop {
        let Ok((socket, _peer)) = listener.accept().await else { continue };
        let tickets = tickets.clone();
        let inbox = inbox.clone();
        tokio::spawn(async move {
            let _ = handle(socket, tickets, inbox).await;
        });
    }
}

/// The inbox the extension fills. Created on first use so `main` can read it for
/// the badge without owning the listener.
pub fn inbox() -> std::sync::Arc<Inbox> {
    static INBOX: OnceLock<std::sync::Arc<Inbox>> = OnceLock::new();
    INBOX.get_or_init(|| std::sync::Arc::new(Inbox::default())).clone()
}

/// Whether a request may read or write the extension endpoints. A web page must
/// not: `chrome-extension://` origins and this app's own window only.
pub fn allowed_origin(origin: &str) -> bool {
    let o = origin.trim().to_ascii_lowercase();
    if o.is_empty() {
        // No Origin at all: this app's own UI (a webview request), curl, or a
        // test. Those are already on the machine and are not a web page.
        return true;
    }
    // A scheme with nothing after it is not an origin any browser sends, and
    // accepting it would mean accepting a prefix rather than an address.
    (o.starts_with("chrome-extension://") && o.len() > "chrome-extension://".len())
        || (o.starts_with("moz-extension://") && o.len() > "moz-extension://".len())
        || o == "tauri://localhost"
        || o == "http://tauri.localhost"
        || o == "https://tauri.localhost"
}

/// The CORS headers for an allowed extension origin; `None` means "refuse".
pub fn cors_headers(origin: &str) -> Option<String> {
    if !allowed_origin(origin) {
        return None;
    }
    Some(format!(
        "Access-Control-Allow-Origin: {origin}\r\n\
         Access-Control-Allow-Headers: Content-Type\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Max-Age: 600\r\n\
         Vary: Origin\r\n"
    ))
}

async fn handle(
    mut socket: TcpStream,
    tickets: std::sync::Arc<Tickets>,
    inbox: std::sync::Arc<Inbox>,
) -> std::io::Result<()> {
    // Read the request head only. A download manager has no business buffering
    // a body, and a header bigger than 16 KiB is not a download request. The
    // extension's JSON bodies are read on top of this, bounded, below.
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    loop {
        let n = socket.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            // Everything stays in `buf`; the head is separated from the body
            // below. (An earlier version split and re-appended here, which put
            // the delimiter back into the body and broke every POST.)
            break;
        }
        if buf.len() > 16 * 1024 {
            return respond(&mut socket, 431, "text/plain", b"request too large", None).await;
        }
    }
    let head_end = buf.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4).unwrap_or(buf.len());
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut body = buf[head_end..].to_vec();

    let mut lines = head.split("\r\n");
    let Some(request_line) = lines.next() else {
        return respond(&mut socket, 400, "text/plain", b"bad request", None).await;
    };
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("/").to_string();
    let mut range_header: Option<String> = None;
    let mut origin = String::new();
    let mut content_length = 0usize;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let (k, v) = (k.trim(), v.trim());
            if k.eq_ignore_ascii_case("range") {
                range_header = Some(v.to_string());
            } else if k.eq_ignore_ascii_case("origin") {
                origin = v.to_string();
            } else if k.eq_ignore_ascii_case("content-length") {
                content_length = v.parse().unwrap_or(0);
            }
        }
    }
    // A JSON body, bounded: 1 MiB is thousands of links.
    if method == "POST" && content_length > body.len() && content_length <= 1024 * 1024 {
        let mut rest = vec![0u8; content_length - body.len()];
        socket.read_exact(&mut rest).await?;
        body.extend_from_slice(&rest);
    }
    let body = if body.len() > 1024 * 1024 { Vec::new() } else { body };

    // ---------------------------------------------------------- extension API
    if let Some(route) = path.strip_prefix("/extension/") {
        let cors = cors_headers(&origin);
        if method == "OPTIONS" {
            return match cors {
                Some(headers) => {
                    let head = format!("HTTP/1.1 204 No Content\r\n{headers}Content-Length: 0\r\nConnection: close\r\n\r\n");
                    socket.write_all(head.as_bytes()).await?;
                    let _ = socket.shutdown().await;
                    Ok(())
                }
                None => respond(&mut socket, 403, "text/plain", b"a web page cannot use this", None).await,
            };
        }
        let Some(cors) = cors else {
            return respond(&mut socket, 403, "text/plain", b"a web page cannot use this", None).await;
        };
        return extension_api(&mut socket, route, &method, &body, &tickets, &inbox, &cors).await;
    }

    if path == "/health" {
        return respond(&mut socket, 200, "application/json", br#"{"ok":true}"#, None).await;
    }

    let token = path.split(['?', '#']).next().unwrap_or("").strip_prefix("/d/").unwrap_or("");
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

/// The extension's endpoints. Kept in one function so the surface is auditable:
/// four routes, all of them read-mostly, all of them behind `allowed_origin`.
async fn extension_api(
    socket: &mut TcpStream,
    route: &str,
    method: &str,
    body: &[u8],
    tickets: &std::sync::Arc<Tickets>,
    inbox: &std::sync::Arc<Inbox>,
    cors: &str,
) -> std::io::Result<()> {
    let json = |status: u16, value: serde_json::Value| {
        let text = value.to_string();
        (status, text)
    };

    match (route, method) {
        ("ping", "GET") | ("ping", "HEAD") => {
            let (status, text) = json(
                200,
                serde_json::json!({
                    "ok": true,
                    "app": "download manager",
                    "version": env!("CARGO_PKG_VERSION"),
                    "inbox": inbox.waiting(),
                }),
            );
            respond_cors(socket, status, "application/json", text.as_bytes(), cors).await
        }

        ("links", "GET") => {
            let (status, text) = json(200, serde_json::json!({ "links": inbox.links(MAX_CAUGHT) }));
            respond_cors(socket, status, "application/json", text.as_bytes(), cors).await
        }

        // The extension pushes everything it caught in one request; duplicates
        // are merged by URL, so a page that downloads the same file twice does
        // not fill the list.
        ("links", "POST") => {
            #[derive(serde::Deserialize)]
            struct Push {
                #[serde(default)]
                links: Vec<Caught>,
            }
            let Ok(push) = serde_json::from_slice::<Push>(body) else {
                return respond_cors(socket, 400, "application/json", br#"{"ok":false,"error":"expected {links:[...]}"}"#, cors).await;
            };
            let mut accepted = 0usize;
            let mut refused = Vec::new();
            for mut link in push.links.into_iter().take(MAX_CAUGHT) {
                // The same rule as everywhere else: only public http(s), and a
                // name that is a name rather than a path.
                if !is_public_http(&link.url) {
                    refused.push(link.url);
                    continue;
                }
                link.name = crate::engine::sanitize(&link.name);
                inbox.push(link);
                accepted += 1;
            }
            let (status, text) = json(
                200,
                serde_json::json!({ "ok": true, "accepted": accepted, "refused": refused, "waiting": inbox.waiting() }),
            );
            respond_cors(socket, status, "application/json", text.as_bytes(), cors).await
        }

        // Hand the browser a one-use link for a URL it cannot fetch itself (no
        // CORS, a redirect chain, a cookie it lacks). The browser then saves
        // through the normal download path.
        ("fetch", "POST") => {
            #[derive(serde::Deserialize)]
            struct Ask {
                url: String,
                #[serde(default)]
                name: String,
            }
            let Ok(ask) = serde_json::from_slice::<Ask>(body) else {
                return respond_cors(socket, 400, "application/json", br#"{"ok":false,"error":"expected {url}"}"#, cors).await;
            };
            if !is_public_http(&ask.url) {
                return respond_cors(socket, 403, "application/json", br#"{"ok":false,"error":"that address is not allowed"}"#, cors).await;
            }
            let name = if ask.name.trim().is_empty() {
                crate::engine::name_from(&reqwest::header::HeaderMap::new(), &ask.url)
            } else {
                crate::engine::sanitize(&ask.name)
            };
            let token = tickets.issue(ask.url.clone(), name);
            let (status, text) = json(
                200,
                serde_json::json!({ "ok": true, "token": token, "url": format!("/d/{token}") }),
            );
            respond_cors(socket, status, "application/json", text.as_bytes(), cors).await
        }

        // Queue a link in the app itself.
        ("download", "POST") => {
            #[derive(serde::Deserialize)]
            struct Ask {
                url: String,
                #[serde(default)]
                name: String,
                /// The browser's cookie/referer/UA for this host. Optional: an
                /// older extension, or the popup's own fallback, omits it and
                /// gets the plain request it always got.
                #[serde(default)]
                identity: crate::identity::Identity,
            }
            let Ok(ask) = serde_json::from_slice::<Ask>(body) else {
                return respond_cors(socket, 400, "application/json", br#"{"ok":false,"error":"expected {url}"}"#, cors).await;
            };
            if !is_public_http(&ask.url) {
                return respond_cors(socket, 403, "application/json", br#"{"ok":false,"error":"that address is not allowed"}"#, cors).await;
            }
            let name = if ask.name.trim().is_empty() {
                crate::engine::name_from(&reqwest::header::HeaderMap::new(), &ask.url)
            } else {
                crate::engine::sanitize(&ask.name)
            };
            // A cookie for another host is worse than no cookie: it is a header
            // the server did not ask for on a URL it does not belong to. The
            // extension is trusted for content, not for scope.
            let identity = if ask.identity.covers(&ask.url) {
                ask.identity
            } else {
                crate::identity::Identity::default()
            };
            let queued = crate::engine::queue_from_extension_with(ask.url.clone(), name, identity);
            inbox.mark_taken(&ask.url);
            let (status, text) = json(200, serde_json::json!({ "ok": queued }));
            respond_cors(socket, status, "application/json", text.as_bytes(), cors).await
        }

        // Many links in one request. The popup's "Get all" and the page catcher
        // both find a dozen files at once; a POST per file would be a dozen
        // round trips, a dozen CORS preflights, and a popup that looks frozen.
        //
        // Every link goes through the same checks as the single route — public
        // http(s) only, a sanitised name, an identity that covers its own host —
        // and each answer is reported separately, so one refused URL in a page of
        // twenty does not lose the other nineteen.
        ("download-all", "POST") => {
            #[derive(serde::Deserialize)]
            struct Item {
                url: String,
                #[serde(default)]
                name: String,
                #[serde(default)]
                identity: crate::identity::Identity,
            }
            #[derive(serde::Deserialize)]
            struct Ask {
                #[serde(default)]
                links: Vec<Item>,
            }
            let Ok(ask) = serde_json::from_slice::<Ask>(body) else {
                return respond_cors(socket, 400, "application/json", br#"{"ok":false,"error":"expected {links:[...]}"}"#, cors).await;
            };
            let mut accepted = 0usize;
            let mut refused: Vec<String> = Vec::new();
            // Bounded like the inbox: a page that hands over a thousand links is
            // a page that will be told about the first 200 of them.
            for item in ask.links.into_iter().take(MAX_CAUGHT) {
                let url = item.url.trim().to_string();
                if !is_public_http(&url) {
                    refused.push(url);
                    continue;
                }
                let name = if item.name.trim().is_empty() {
                    crate::engine::name_from(&reqwest::header::HeaderMap::new(), &url)
                } else {
                    crate::engine::sanitize(&item.name)
                };
                let identity = if item.identity.covers(&url) {
                    item.identity
                } else {
                    crate::identity::Identity::default()
                };
                if crate::engine::queue_from_extension_with(url.clone(), name, identity) {
                    inbox.mark_taken(&url);
                    accepted += 1;
                } else {
                    refused.push(url);
                }
            }
            let (status, text) = json(
                200,
                serde_json::json!({ "ok": true, "accepted": accepted, "refused": refused }),
            );
            respond_cors(socket, status, "application/json", text.as_bytes(), cors).await
        }

        _ => respond_cors(socket, 404, "application/json", br#"{"ok":false,"error":"no such endpoint"}"#, cors).await,
    }
}

async fn respond_cors(
    socket: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
    cors: &str,
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n{cors}Cache-Control: no-store\r\nConnection: close\r\n\r\n",
        reason(status),
        body.len()
    );
    socket.write_all(head.as_bytes()).await?;
    socket.write_all(body).await?;
    let _ = socket.shutdown().await;
    Ok(())
}

fn reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        204 => "No Content",
        405 => "Method Not Allowed",
        410 => "Gone",
        413 => "Payload Too Large",
        431 => "Request Header Fields Too Large",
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

    #[test]
    fn only_an_extension_may_touch_the_extension_api() {
        // What the browser sends.
        for ok in [
            "chrome-extension://jmjopbpfmnfidaglpebafdpoojgckcli",
            "moz-extension://5a0e1a2b-1111-4a2b-9c3d-1234567890ab",
            "tauri://localhost",
            "http://tauri.localhost",
            // No Origin: the app's own webview, curl, a test.
            "",
        ] {
            assert!(allowed_origin(ok), "{ok:?} should be allowed");
            if ok.is_empty() {
                assert!(cors_headers(ok).is_some());
            }
        }
        // What a web page sends. This is the whole reason the bridge is safe to
        // leave listening: a page cannot read the list or queue a download.
        for bad in [
            "https://evil.example",
            "http://localhost:3000",
            "http://127.0.0.1:8787",
            "chrome-extension://",
            "null",
            "HTTPS://EVIL.EXAMPLE",
        ] {
            assert!(!allowed_origin(bad), "{bad:?} must be refused");
            assert!(cors_headers(bad).is_none(), "{bad:?} must get no CORS grant");
        }
    }

    #[test]
    fn the_inbox_keeps_one_row_per_url_and_a_bounded_list() {
        let inbox = Inbox::default();
        for i in 0..(MAX_CAUGHT + 25) {
            inbox.push(Caught {
                url: format!("https://x/{i}.zip"),
                name: format!("{i}.zip"),
                ..Default::default()
            });
        }
        assert_eq!(inbox.links(MAX_CAUGHT + 50).len(), MAX_CAUGHT);

        // The same URL twice moves to the front instead of appearing twice.
        inbox.push(Caught { url: "https://x/same.zip".into(), name: "same.zip".into(), ..Default::default() });
        inbox.push(Caught { url: "https://x/same.zip".into(), name: "same.zip".into(), ..Default::default() });
        let twice = inbox.links(MAX_CAUGHT).into_iter().filter(|c| c.url == "https://x/same.zip").count();
        assert_eq!(twice, 1, "a repeated URL must not be listed twice");
    }

    #[test]
    fn waiting_counts_only_what_has_not_been_taken() {
        let inbox = Inbox::default();
        inbox.push(Caught { url: "https://x/a.zip".into(), ..Default::default() });
        inbox.push(Caught { url: "https://x/b.zip".into(), ..Default::default() });
        assert_eq!(inbox.waiting(), 2);
        inbox.mark_taken("https://x/a.zip");
        assert_eq!(inbox.waiting(), 1);
        inbox.forget("https://x/b.zip");
        assert_eq!(inbox.waiting(), 0);
        // The taken link stays in the list — the window shows it as taken, and
        // dropping it the moment it is queued would make the list flicker
        // empty while the download is still starting.
        assert_eq!(inbox.links(10).len(), 1);
        inbox.clear();
        assert!(inbox.links(10).is_empty());
    }
}
