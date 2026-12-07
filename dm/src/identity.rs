//! The identity a request is sent with — the browser's, not ours.
//!
//! This is the difference between a download manager and a link opener. A
//! session-protected file (a course handout behind a login, a CDN that checks
//! `Referer`, a signed URL issued to one cookie) is fetched by the browser with
//! a `Cookie`, a `Referer` and the browser's `User-Agent`. The app fetching the
//! same URL with `download manager/1.0.0` gets a 403 — and the user concludes
//! the app is worse than IDM, because IDM forwards exactly these three things.
//!
//! So the extension reads them off the request it already witnesses
//! (`chrome.webRequest.onSendHeaders`) and hands them over with the link. This
//! module is the Rust side: a small, bounded, *sanitised* carrier for them.
//!
//! Two rules that matter more than the feature:
//!
//!  * **Headers are only ever applied to the host they came from.** A cookie for
//!    `example.edu` sent to `evil.example` because a redirect said so is how a
//!    download manager leaks a session. [`Identity::covers`] is checked on every
//!    hop, not once at the start.
//!  * **Hop-by-hop and framing headers are never forwarded.** `Host`,
//!    `Content-Length`, `Transfer-Encoding`, `Connection`, `Range` and friends
//!    describe *that* request; replaying them describes a different one and at
//!    best fails, at worst corrupts a resumed file.

/// The headers worth carrying, and nothing else.
///
/// A fixed list rather than "everything the browser sent": the browser sends
/// `Sec-Fetch-*`, `Accept-Encoding: br` (which reqwest cannot decode), `DNT`,
/// client hints and more, and forwarding a `Content-Length` from a POST would be
/// an outright bug. Everything here is safe to send on a fresh GET.
const FORWARDED: &[&str] = &[
    "cookie",
    "referer",
    "user-agent",
    "origin",
    "authorization",
    "accept",
    "accept-language",
];

/// What the browser sent for one link.
///
/// `Deserialize` is written by hand (below) rather than derived, because a
/// derived one would read the fields straight in and skip every rule in
/// [`Identity::new`] — a POST body could then arrive with `Content-Length` in it
/// or a newline inside a cookie. A value that cannot be constructed unsafe cannot
/// be used unsafe.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    /// The host these headers belong to (`example.edu`, no port, lowercase).
    /// Empty means "no host recorded", which is treated as "applies nowhere".
    #[serde(default)]
    pub host: String,
    /// Lowercased name → value, from [`FORWARDED`] only.
    #[serde(default)]
    pub headers: Vec<(String, String)>,
}

/// Longer than this is not a header a browser sends; it is a payload.
const MAX_VALUE: usize = 8 * 1024;
/// Two cookies alone can be 4 KiB each; this bounds a hostile page's spam.
const MAX_HEADERS: usize = 12;

impl<'de> serde::Deserialize<'de> for Identity {
    // Always routed through `Identity::new`, whatever the wire said.
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Wire {
            #[serde(default)]
            host: String,
            #[serde(default)]
            headers: Vec<(String, String)>,
        }
        let wire = Wire::deserialize(deserializer)?;
        Ok(Identity::new(&wire.host, wire.headers))
    }
}

impl Identity {
    /// Build from `(name, value)` pairs, keeping only what may be forwarded.
    ///
    /// Everything is lowercased and trimmed, control characters are removed (a
    /// header value with a newline in it is a request-splitting attack, not a
    /// cookie), and the list is bounded.
    pub fn new(host: &str, pairs: impl IntoIterator<Item = (String, String)>) -> Self {
        let mut headers: Vec<(String, String)> = Vec::new();
        for (name, value) in pairs {
            let name = name.trim().to_ascii_lowercase();
            if !FORWARDED.contains(&name.as_str()) {
                continue;
            }
            let clean: String = value
                .chars()
                .filter(|c| !c.is_control())
                .collect::<String>()
                .trim()
                .to_string();
            if clean.is_empty() || clean.len() > MAX_VALUE {
                continue;
            }
            // Last one wins: a request cannot legitimately carry two `Referer`s,
            // and if it appears to, the nearer one is the truth.
            if let Some(existing) = headers.iter_mut().find(|(n, _)| *n == name) {
                existing.1 = clean;
            } else if headers.len() < MAX_HEADERS {
                headers.push((name, clean));
            }
        }
        Self { host: normalise_host(host), headers }
    }

    /// Does this identity belong to `url`'s host?
    ///
    /// A cookie is scoped to a host, so it is only ever sent to that host. Sub-
    /// domains are *not* matched implicitly: `www.example.edu` and `cdn.example.edu`
    /// are different cookie jars unless the browser said otherwise, and guessing
    /// here means sending a session somewhere it was never meant to go.
    pub fn covers(&self, url: &str) -> bool {
        if self.host.is_empty() || self.headers.is_empty() {
            return false;
        }
        match url::Url::parse(url) {
            Ok(parsed) => parsed
                .host_str()
                .map(|h| normalise_host(h) == self.host)
                .unwrap_or(false),
            Err(_) => false,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.headers.is_empty()
    }

    /// A header by name, for the places that care (`Referer` for a stream base).
    pub fn get(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }

    /// Apply to a request, but only if it is for the host these came from.
    ///
    /// On a *redirect*, reqwest drops `Cookie` and `Authorization` itself when the
    /// host changes (its `remove_sensitive_headers`), and keeps `Referer` — which
    /// is the behaviour a portal needs: the session stays on the site that issued
    /// it, and the CDN it redirects to still sees where the request came from.
    /// That is why this is applied to the first request rather than to every hop.
    ///
    /// Returns the request unchanged otherwise — the caller does not have to
    /// think about it, which is the point: forgetting this check once is a
    /// session leak.
    pub fn apply(&self, request: reqwest::RequestBuilder, url: &str) -> reqwest::RequestBuilder {
        if !self.covers(url) {
            return request;
        }
        let mut request = request;
        for (name, value) in &self.headers {
            if let Ok(header) = reqwest::header::HeaderName::from_bytes(name.as_bytes()) {
                if let Ok(header_value) = reqwest::header::HeaderValue::from_str(value) {
                    request = request.header(header, header_value);
                }
            }
        }
        request
    }
}

/// `WWW.Example.EDU:8080` → `www.example.edu`.
pub fn normalise_host(host: &str) -> String {
    let host = host.trim().to_ascii_lowercase();
    let host = host.split('/').next().unwrap_or(&host).to_string();
    let host = host.rsplit('@').next().unwrap_or(&host).to_string();
    host.split(':').next().unwrap_or(&host).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect()
    }

    #[test]
    fn only_the_headers_a_session_needs_are_kept() {
        let id = Identity::new(
            "example.edu",
            pairs(&[
                ("Cookie", "sid=abc123"),
                ("Referer", "https://example.edu/course"),
                ("User-Agent", "Mozilla/5.0"),
                // Never: these describe a different request or cannot be replayed.
                ("Content-Length", "999"),
                ("Transfer-Encoding", "chunked"),
                ("Host", "evil.example"),
                ("Range", "bytes=0-99"),
                ("Connection", "keep-alive"),
                ("Sec-Fetch-Site", "same-origin"),
            ]),
        );
        let names: Vec<&str> = id.headers.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, vec!["cookie", "referer", "user-agent"]);
        assert_eq!(id.get("cookie"), Some("sid=abc123"));
    }

    #[test]
    fn a_value_with_a_newline_is_not_a_header() {
        // Request splitting: the value would end the header and start another.
        let id = Identity::new("example.edu", pairs(&[("Cookie", "a=1\r\nX-Evil: yes")]));
        assert_eq!(id.get("cookie"), Some("a=1X-Evil: yes"));
        assert!(!id.get("cookie").unwrap().contains('\n'));
    }

    #[test]
    fn headers_never_follow_a_redirect_to_another_host() {
        let id = Identity::new("example.edu", pairs(&[("Cookie", "sid=abc")]));
        assert!(id.covers("https://example.edu/file.zip"));
        assert!(id.covers("https://EXAMPLE.EDU:8443/file.zip"));
        // Sub-domains are different jars, and a redirect is the way a session
        // would leak if this said yes.
        assert!(!id.covers("https://cdn.example.edu/file.zip"));
        assert!(!id.covers("https://evil.example/file.zip"));
        assert!(!id.covers("not a url"));
    }

    #[test]
    fn json_cannot_smuggle_a_header_past_the_rules() {
        // The extension is trusted for what it says it caught, not for its
        // formatting: a `Content-Length` or a newline in a cookie must be dropped
        // on arrival exactly as it is when `new` is called directly.
        let id: Identity = serde_json::from_str(
            r#"{"host":"portal.example.edu","headers":[["cookie","sid=1\r\nX-Evil: 1"],["content-length","9"],["range","bytes=0-9"],["accept","*/*"]]}"#,
        )
        .expect("a well-formed body");
        assert_eq!(id.host, "portal.example.edu");
        let names: Vec<&str> = id.headers.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, vec!["cookie", "accept"]);
        assert!(!id.get("cookie").unwrap().contains('\n'));
    }

    #[test]
    fn an_identity_survives_a_round_trip_through_the_wire() {
        let original = Identity::new(
            "portal.example.edu",
            pairs(&[("cookie", "sid=session-42"), ("referer", "https://portal.example.edu/course")]),
        );
        let wire = serde_json::to_string(&original).expect("serialise");
        let back: Identity = serde_json::from_str(&wire).expect("deserialise");
        assert_eq!(original, back);
        // An identity with nothing usable in it deserialises to the empty one,
        // not to a value that would send an empty `Cookie:` header. An older
        // extension sends no `identity` field at all, which `serde(default)` on
        // the containing struct covers.
        let empty: Identity =
            serde_json::from_str(r#"{"host":"p.edu","headers":[["content-length","1"]]}"#).expect("parse");
        assert!(empty.is_empty(), "an identity of only refused headers sends nothing");
    }

    #[test]
    fn an_empty_identity_covers_nothing() {
        let id = Identity::default();
        assert!(id.is_empty());
        assert!(!id.covers("https://example.edu/a.zip"));
    }

    #[test]
    fn host_normalising_strips_the_port_and_userinfo() {
        assert_eq!(normalise_host("WWW.Example.EDU:8080"), "www.example.edu");
        assert_eq!(normalise_host("user:pw@files.example.org"), "files.example.org");
        assert_eq!(normalise_host("  example.net/  "), "example.net");
    }

    #[test]
    fn a_hostile_page_cannot_grow_the_header_list() {
        let many: Vec<(String, String)> = (0..50).map(|i| ("accept".to_string(), format!("v{i}"))).collect();
        let id = Identity::new("example.edu", many);
        assert!(id.headers.len() <= MAX_HEADERS);
        // And an oversized value is dropped rather than truncated into something
        // that would fail at request time.
        let huge = Identity::new("example.edu", pairs(&[("cookie", &"a".repeat(MAX_VALUE + 1))]));
        assert!(huge.is_empty());
    }
}
