# download manager™ — browser extension

The half of the app that lives in the browser. The app downloads; the extension
is what *notices* things worth downloading, including the links a page never
offers as a link.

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
