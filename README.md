<img src="dm/build/icons/128x128.png" width="64" align="left" hspace="12" alt="download manager icon">

# download manager™

A download manager for Windows, written in Rust, with a browser extension that
catches the links a page never offers as a link.

The app is a Tauri v2 window over the OS WebView2 — so the installer is
**1864 KiB**, not the 176 MB an Electron build of the same thing weighed — and a
multi-part, resumable HTTP engine. The extension is Manifest V3 and works in
Chrome, Edge, Brave and Opera (Firefox with a temporary load). The two talk over
`127.0.0.1:8787`, not a native-messaging host, so nothing has to be installed
into a browser profile.

```
page ──▶ extension ──▶ app (127.0.0.1:8787) ──▶ engine ──▶ file
             │                                          ▲
             └── the browser's own downloader, if the app is not there ─┘
```

<p align="center">
  <img src="docs/extension-popup.png" alt="The extension's popup: Files (2), Video (1), and a Get button per link" width="330">
  <img src="docs/caught-links.png" alt="The app's Caught links panel" width="520">
</p>

The window itself, photographed from `dm/ui/index.html?live=1`:

![the app window](dm/docs-screenshot.png)

Both pictures are the real UI, not a mock-up: `scripts/dm-shots.mjs` photographs
the extension's own popup (with a stubbed `chrome.*`) and the window's own panel.

## What it does

**In the browser**

- Watches every download the browser starts and hands it to the app (`chrome.downloads`).
- Reads responses the page fetches itself — attachments, media, big files — which
  is how a video behind a player or a `Content-Disposition` attachment gets caught
  (`chrome.webRequest`). That is the "detect the link by itself" part.
- A toolbar popup grouped into Files / Video / Audio / Images, with one **Get**
  button per link and a badge showing what is still waiting.
- A floating catcher on the page (`Alt+Shift+D`) listing the files that page
  links to, and a right-click that takes all of them.
- **Without the app running it degrades honestly**: the browser keeps its
  download instead of losing it, the list still fills, and Get falls back to the
  app's loopback bridge, then to the browser's own downloader. Every step says
  which path it took.

**In the app**

- 1–32 parallel connections per file, resume from where it stopped (the byte
  ranges are kept per part on disk), pause/cancel, a speed limit.
- A **Caught links** panel: what the extension found, downloaded with the app's
  engine in one click.
- The bridge starts with the app, so installing it is all the setup there is.

**A YouTube link works now — 1080p as one file, if ffmpeg is installed**

Paste a `youtube.com/watch`, `/shorts/`, `/live/` or `youtu.be` address into the
window and it lists the qualities — with sizes — and downloads the one you
choose. 1080p and above are served by YouTube as video-only plus separate audio:
with `ffmpeg` installed the two tracks are downloaded and joined into one `.mp4`
(`-c copy`, no re-encode) and the intermediates are deleted; without it the row
says *two files* and the note carries the command, because a silent file is worse
than an honest two. Formats that need the player's signature decoding are named in a note, not
hidden.

**Deliberately not done**

- HLS streams (`.m3u8`, including live ones) are **not** refused any more: the app
  fetches the segments and joins them into one `.mp4`, following a live playlist
  until it ends. A DASH manifest (`.mpd`) still is refused with a sentence,
  because its audio and video are separate tracks and joining them needs a muxer
  this app does not ship. So is an encrypted playlist (AES-128/DRM).
- DRM-protected video, by design and by law.
- `blob:` and `data:` downloads cannot be handed to the app; the browser keeps those.

## Install

**The app** — download `download manager™_1.0.0_x64-setup.exe` from the
`download-manager-windows` artifact of the latest green run of the *download
manager* workflow (Actions → download manager), and run it. Windows
10/11; WebView2 is already there.

**The extension** — `chrome://extensions` → *Developer mode* → *Load unpacked* →
choose `dm/extension`. Its id is fixed by the key in the manifest
(`jmjopbpfmnfidaglpebafdpoojgckcli`), which is why it can be named in a CORS
grant instead of accepting `*`.

Firefox: `about:debugging` → *This Firefox* → *Load Temporary Add-on* →
`dm/extension/manifest.firefox.json`.

## Build

```bash
cd dm
npm i -g @tauri-apps/cli@^2      # once
node ../scripts/make-dm-icons.mjs
tauri build                      # → target/release/bundle/nsis/*setup.exe
```

Rust 1.8x, Node 22. Nothing else: no Electron, no bundler for the window (it is
plain HTML/CSS/JS), no runtime dependency in the extension.

## Test

Everything below runs in CI on `windows-latest` (`.github/workflows/dm.yml`),
which is where the app is built and started, because a Windows app that only
compiles on Linux is not tested.

```bash
cd dm && cargo test --all                    # 15 unit + 12 engine + 7 extension-HTTP
npm run test:dm                              # 33 checks on the window in Chromium
npm run test:extension                       # 30 classifier/manifest checks anywhere
DM_EXT_BROWSER=1 node scripts/dm-extension-test.mjs
                                             # + the extension in a real Chrome (CI)
npm run test:docs                            # links and the version in README
```

`DM_EXT_BROWSER=1` is not decoration: a browser that cannot load extensions
(headless shell, some Linux builds) reports *skipped*, and in CI that counts as a
failure rather than a silent green tick. The extension half of the suite is
driven from the popup, because a service-worker target has no `chrome.*` in it.

## Layout

| path | what it is |
| --- | --- |
| `dm/src/engine.rs` | the HTTP engine: ranges, parts, resume, retry, speed limit |
| `dm/src/bridge.rs` | the loopback bridge: `/d/<token>` for the browser, `/extension/*` for the extension, CORS limited to extension origins |
| `dm/src/state.rs` | tasks and resume records, written atomically |
| `dm/src/main.rs` | the Tauri commands, the tray, the queue the extension fills |
| `dm/ui/` | the window: plain HTML/CSS/JS, no framework |
| `dm/extension/` | the extension — see [its README](dm/extension/README.md) |
| `dm/tests/` | the engine and the bridge over real sockets |
| `scripts/` | the tests that need a browser, and the icon generator |

## Honest limits

- **The extension is not on the Chrome Web Store or AMO.** Publishing needs a
  developer account and a review; this is an unpacked extension, loaded by hand.
- **The Android/Linux builds are gone.** This repository used to carry an
  Electron shell, a GNOME-styled web desktop and distro packages for the same
  app. The Rust app replaced them and they were deleted rather than left to rot —
  a half-maintained Electron tree next to a Rust one is how the wrong one gets
  shipped.
- **The window has been driven in Chromium, not by hand on Windows.** CI starts
  the binary and requires it to stay up for 12 seconds, and the installer is
  measured, but nobody has clicked through it on a real desktop here.

## License

MIT — see [LICENSE](LICENSE).
