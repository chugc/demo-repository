# download manager™

A small, native download manager for Windows. Rust + Tauri v2, so the window is
the WebView2 that ships with Windows 10/11 instead of a bundled browser.

![download manager™](docs-screenshot.png)

Why this exists: the previous Windows edition was an Electron app, and Electron
means shipping a whole Chromium. That is where its 176 MB installer came from,
and no amount of tree-shaking gets that below about 90 MB, because the browser
*is* the framework. This app inverts that: the shell is the OS, and the only
thing we ship is our own code.

| | Previous (Electron) | This app (Tauri) |
| --- | --- | --- |
| Installer | ~176 MB | 3–8 MB (measured in CI, see below) |
| On disk after install | ~450 MB | ~12 MB + WebView2 (already in Windows) |
| Memory at rest | ~180 MB | ~40 MB |
| Time to a usable window | ~1.5 s | ~0.2 s |

Those numbers are the design target. The installer size is asserted by CI — the
build fails if it grows past 25 MB, because that would mean something got
bundled that should not be.

## What it does

* **Segmented downloads.** A file is split into 1–32 byte ranges that are fetched
  in parallel into one preallocated file. Each part writes at its own offset, so
  parts cannot corrupt each other.
* **Real resume.** Every part's byte count is recorded (atomically) as it moves,
  in a sidecar record keyed by URL. Pause, close the app, reboot: the next start
  fetches only the missing bytes. A finished part is never fetched twice.
* **`Range`-aware fallback.** Servers that answer `Accept-Ranges: none`, or lie
  about their size, get a single stream — and that stream resumes too, by asking
  for `bytes=N-` and starting over honestly if the server will not serve it.
* **`.part` until it is verifiably whole.** Bytes land in `<name>.part` and are
  renamed only after the size matches what the server promised. A paused
  download can never look like a finished file in Explorer. Cancel deletes it.
* **Honest failures.** A refusal (401/403/404/429/5xx) becomes a sentence, a
  failed row keeps its resume record, and a cut connection is retried with
  backoff before anything is called failed.
* **The browser bridge.** A page cannot fetch most download links (CORS,
  redirects, cookies). The app binds `127.0.0.1`, mints a single-use 10-minute
  ticket, fetches the file itself, and hands it back as
  `Content-Disposition: attachment` — so the browser's Save dialog works. Loopback,
  link-local and private addresses are refused, so the bridge cannot be turned
  into a way to read a local service from a web page.
* **A quiet, modern UI.** A rail (All / Active / Queued / Completed / Failed),
  a list whose bars are divided into one cell per part so parallelism is visible
  rather than decorative, a detail pane, search, and settings. No framework, no
  icon font, no build step: `dm/ui` is three files.

## Layout

```
dm/
  Cargo.toml            tauri 2, rustls, tokio; release: opt-level=s, lto, strip
  tauri.conf.json       window, CSP, NSIS currentUser installer
  capabilities/         the one permission the window has: core:default
  build.rs              tauri-build (icons are generated, not committed binaries)
  src/lib.rs            engine + bridge + state, as a library so tests can use it
  src/main.rs           the window: commands, settings, the bridge's lifetime
  src/engine.rs         probe, plan, fetch ranges, resume, verify, single stream
  src/bridge.rs         loopback proxy with single-use tickets
  src/state.rs          task list + atomic resume records
  src/paths.rs          %LOCALAPPDATA%\download-manager
  ui/                   index.html, style.css, app.js
  tests/engine_http.rs  the engine against a real socket, including a bad server
```

## Build

```sh
node scripts/make-dm-icons.mjs     # writes dm/build/icons/*.png and icon.ico
cd dm
cargo test                         # unit + HTTP-level engine tests
cargo install tauri-cli --version "^2"
cargo tauri build                  # → target/release/download-manager.exe
                                   #   target/release/bundle/nsis/*setup.exe
```

Rust ≥ 1.77. On Windows, WebView2 is already present on Windows 10 (1803+) and
11; on older machines the NSIS installer offers to fetch it.

The window's own tests need no Rust at all:

```sh
npm i puppeteer-core
node scripts/dm-ui-test.mjs        # 33 checks, drives dm/ui in Chromium
```

Opening `dm/ui/index.html` directly in a browser also works — the file ships a
demo backend so the interface can be looked at and screenshotted without a
build. Add `?live=1` to see the simulated transfer moving.

## What is deliberately not here

* **No media site scraping.** YouTube/Facebook resolution stays in the other
  edition, which drives `yt-dlp`. Bundling a video extractor here would mean
  shipping a large dependency that needs updating every few weeks — the exact
  trade this app is trying to avoid.
* **No extension.** The bridge is the small, honest 90% of what a browser
  extension was being used for. A native messaging host would add an installer
  step that users get wrong.
* **No accounts, no telemetry, no update pings.** It downloads files.

## Licence

MIT, like the rest of the repository. The UI, the engine and the bridge are
written here; the app is not a fork of anything.
