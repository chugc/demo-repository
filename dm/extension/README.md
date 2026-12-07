# download manager™ — browser extension

The half of the app that lives in the browser. The app downloads; the extension
is what *notices* things worth downloading, including the links a page never
offers as a link.

## One press, all of it

The extension is the way this app is meant to be used, not a side door. On a page
with twelve handouts you should not be clicking twelve times:

| Where | What one press does |
| --- | --- |
| Popup → **Get all** | Every waiting link goes to the app in **one** `POST /extension/download-all`, each with its own host's session. |
| Popup → **Catch this page** | Scrapes the page (links, `<a download>`, `?dl=`, players, everything the page already fetched), then sends all of it — no list-then-click step. |
| Right-click → **Catch every file on this page** | Same scrape and send, without opening the popup. |
| On-page badge → **Send all** | The floating panel's list, sent in one go. |

The app reports `{accepted, refused}` for the batch, so "sent 11 of 12" is a
number rather than a hope — a single private or malformed link does not lose the
other eleven.

## What it does, in the order it matters

| | |
| --- | --- |
| **Watches downloads** | `chrome.downloads.onCreated` sees every download the browser starts. By default the extension cancels it and hands it to the app, which downloads it with parts, resume and the page's cookies. |
| **Watches responses** | `chrome.webRequest.onHeadersReceived` sees media, attachments and big files the page fetches itself — the thing a page's DOM never shows. That is how a `.mp4` behind a player or a `Content-Disposition` attachment gets caught. |
| **Lists them** | The toolbar popup groups what was caught into Files / Video / Audio / Images. The number on the icon is what is still waiting. |
| **Catches the page** | A floating badge (bottom-right, `Alt+Shift+D`) lists the files the page links to, and a right-click item catches all of them at once. |
| **Asks for six permissions** | `contextMenus`, `storage`, `webRequest`, `downloads`, `scripting`, `activeTab` — and nothing else: no `cookies`, no `history`, no `tabs`. A download manager has no business with those, and the test fails if one creeps back in. |
| **Still works without the app** | No app on `127.0.0.1:8787`: the browser keeps its download instead of eating it, the list still fills, and "Get" falls back to the app's loopback bridge, then to the browser's own downloader. Every step says which one happened. |

| **Catches streams, including live** | An HLS playlist (`.m3u8`, or any response the player labels `mpegurl`) is caught as a stream and listed as `name.mp4`: the app fetches the segments and joins them, so a live stream is a real download rather than a 2 KB text file. A DASH manifest (`.mpd`) and a bare `.ts` segment are still refused, with the reason — DASH needs a separate audio track muxed in, which the app does not ship. |

A video that is merely *playing* is not offered: the extension watches the
responses the player asks for, which for HLS is the playlist it keeps re-reading.

## Install (Chrome, Edge, Brave, Opera)

1. Build or download `download-manager-setup.exe` and run it once, so the app
   exists at `127.0.0.1:8787`. The extension works without it, but the hand-off
   does not.
2. Open `chrome://extensions`, turn on **Developer mode**.
3. **Load unpacked** → choose this `dm/extension` folder.

The unpacked id is fixed by the `key` in `manifest.json`, so the same folder on
another machine keeps the same id:

```
jmjopbpfmnfidaglpebafdpoojgckcli
```

The app grants CORS to any `chrome-extension://` / `moz-extension://` origin,
never `*`; a web page's `https://` origin is refused, which is what makes the
loopback bridge safe to leave running.

## Install (Firefox)

`about:debugging` → **This Firefox** → **Load Temporary Add-on** →
`manifest.firefox.json`. Firefox needs the temporary load because the add-on is
signed by nobody; a permanent install needs an add-on listing (`web-ext sign`),
which is outside what this repository can do.

## How the hand-off works

```
page ──download──▶ chrome.downloads ──▶ service worker
                                          │  cancel + POST /extension/download
                                          ▼
                                   app (127.0.0.1:8787) ──▶ engine ──▶ file
```

### The browser's session goes with the link

A file behind a portal login has no public URL: fetched anonymously it is a 403,
which is why a plain link opener fails where IDM succeeds. IDM succeeds because it
forwards the browser's own session, and so does this.

`chrome.webRequest.onSendHeaders` fires after the browser has decided what to
send, so `Cookie`, `Referer`, `User-Agent` and `Authorization` are readable
there. They are kept per host, and attached to the hand-off body as
`{"identity": {"host": …, "headers": [[name, value], …]}}`.

What keeps that from being a cookie leak:

| Rule | Why |
| --- | --- |
| A fixed allow-list — seven names, never `Range`, `Host`, `Content-Length`, `Connection` or `Sec-Fetch-*` | Those describe *that* request. Replaying them describes a different one: a forwarded `Content-Length` is a corrupt download, and a forwarded `Range` is one part of a file where a whole one was wanted. |
| Identities are keyed by host, and applied only to that exact host | A sub-domain is a different jar, and a redirect to another host is otherwise the natural way a session escapes. The app re-checks this on arrival (`dm/src/identity.rs`) rather than trusting the extension. |
| Values are re-filtered in Rust on deserialisation | The hand-off body is not a trusted format. Control characters are stripped, the allow-list is re-applied, and the length is bounded — so a compromised extension cannot inject a header through JSON. |
| Nothing is shown or logged | The popup displays *which hosts* have a session, never a value. There is no UI that prints a cookie. |

The bridge refuses every `Origin` that is not `chrome-extension://…`,
`moz-extension://…` or the app's own window, so an open web page cannot read the
list or queue a download. A `POST` is preflighted, which is where that is
enforced.

## Tests

```bash
node scripts/dm-extension-test.mjs          # classifier + manifest (any OS)
DM_EXT_BROWSER=1 node scripts/dm-extension-test.mjs   # + real Chrome, requires
                                            #   Chrome with extension support
```

`DM_EXT_BROWSER=1` matters: a Chromium that cannot load extensions (headless
shell, some Linux builds) reports *skipped*, and in CI it is a failure rather
than a silent green tick.

## Limits, stated plainly

- **Chrome Web Store / AMO publishing cannot be done from here.** Signing needs
  a developer account and a review; this is an unpacked extension.
- **A native-messaging host is not used.** It needs a manifest written into each
  browser profile at install time, which is where browser integration usually
  breaks. A loopback HTTP bridge needs nothing installed and works on every
  browser that can reach `127.0.0.1`.
- **DRM-protected video is not downloadable**, by design and by law.
- **`blob:` and `data:` downloads** cannot be handed to the app; they are offered
  to the browser instead.
- **Session forwarding is not a cookie jar.** It covers the requests the browser
  actually makes while you are on a page. A link whose session has already
  expired, or a signed URL that has timed out, still fails — and the app says so
  with the server's own refusal rather than pretending.
