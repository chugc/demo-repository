# download manager™

A small, native download manager for Windows. Rust + Tauri v2, so the window is
the WebView2 that ships with Windows 10/11 instead of a bundled browser.

![download manager™](docs-screenshot.png)

The extension, photographed from its own popup by `scripts/dm-shots.mjs`:

![the extension's popup](../docs/extension-popup.png)

Why this exists: the previous Windows edition was an Electron app, and Electron
means shipping a whole Chromium. That is where its 176 MB installer came from,
and no amount of tree-shaking gets that below about 90 MB, because the browser
*is* the framework. This app inverts that: the shell is the OS, and the only
thing we ship is our own code.

| | Previous (Electron) | This app (Tauri, measured) |
| --- | --- | --- |
| Installer | ~176 MB | **1.85 MB** |
| The program itself | — | 4.7 MB |
| On disk after install | ~450 MB | ~5 MB + WebView2 (already in Windows) |
| Time to a usable window | ~1.5 s | well under a second |

The numbers in the right column are from the Windows CI build, not an estimate.
The installer size is asserted there: the build fails above 25 MB, because that
would mean something got bundled that should not be. The full Windows artifact
(`*_x64-setup.exe` and the bare `.exe`) is kept for 30 days on every run of the
[download manager workflow](../.github/workflows/dm.yml).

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
* **The browser's own session goes with the link.** This is the capability that
  separates a download manager from a link opener, and the one IDM was always
  right about: a handout behind a portal login has no public URL, so a fresh
  request is a 403. The extension reads the headers the browser *already sent*
  (`onSendHeaders`: `Cookie`, `Referer`, `User-Agent`, `Authorization`) and hands
  them over with the link; the app sends them, so the file downloads exactly as
  it would in the tab. Three rules bound it: only a fixed allow-list of headers
  is ever carried (never `Content-Length`, `Range`, `Host` or hop-by-hop ones),
  a session is only ever applied to the host it came from — a redirect to
  another host gets a plain request — and the value is re-filtered in Rust on
  arrival, so a malformed or hostile extension cannot inject one. Nothing is
  stored beyond what is needed for the next hand-off, and the popup shows which
  hosts it has a session for (hosts only, never a cookie value).
  See [`src/identity.rs`](src/identity.rs) and `tests/identity_http.rs`, which
  serves a 403-until-authenticated file from a real socket and downloads it.
* **The extension.** `dm/extension` watches the browser (`chrome.downloads`,
  `chrome.webRequest`), takes a download over by asking the app on
  `127.0.0.1:8787`, falls back to the browser if the app is closed, and lists
  what it caught in the window's **Caught links** panel. The app's `/extension/*`
  endpoints grant CORS to extension origins only — never `*` — and the bridge is
  started on launch. See [extension/README.md](extension/README.md).
* **A quiet, modern UI.** A rail (All / Active / Queued / Completed / Failed),
  a list whose bars are divided into one cell per part so parallelism is visible
  rather than decorative, a detail pane, search, and settings. No framework, no
  icon font, no build step: `dm/ui` is three files.

## Test

```bash
cargo test --all                       # unit + engine/extension/identity HTTP tests
node ../scripts/dm-ui-test.mjs         # 33 checks on the window in Chromium
node ../scripts/dm-extension-test.mjs  # the extension: classifier here, browser in CI
```

The window test opens `ui/index.html?live=1` with a demo backend, so it runs
without building Rust; the Rust half is tested at the HTTP level against a local
server that misbehaves on purpose. CI (`.github/workflows/dm.yml`) is where the
binary is built and started, and where the extension is loaded into Chrome for
Testing.

## Layout

```
dm/
  Cargo.toml            tauri 2, rustls, tokio; release: opt-level=s, lto, strip
  tauri.conf.json       window, CSP, NSIS currentUser installer
  capabilities/         the one permission the window has: core:default
  build.rs              tauri-build (icons are generated, not committed binaries)
  src/lib.rs            engine + bridge + state, as a library so tests can use it
  src/main.rs           the window: commands, settings, the bridge, the hand-off queue
  src/engine.rs         probe, plan, fetch ranges, resume, verify, single stream
  src/bridge.rs         loopback proxy with single-use tickets; /extension/* for the
                        extension, behind a CORS grant that only extension origins get
  src/state.rs          task list + atomic resume records
  src/paths.rs          %LOCALAPPDATA%\download-manager
  ui/                   index.html, style.css, app.js  (Caught links lives here)
  extension/            the browser extension — manifest, worker, popup, page badge
  tests/engine_http.rs  the engine against a real socket, including a bad server
  tests/extension_http.rs  the extension's endpoints: preflight, refusal, hand-off
```

## Build

```sh
node ../scripts/make-dm-icons.mjs  # writes dm/build/icons/*.png and icon.ico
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
node ../scripts/dm-ui-test.mjs     # 33 checks, drives dm/ui in Chromium
```

Opening `dm/ui/index.html` directly in a browser also works — the file ships a
demo backend so the interface can be looked at and screenshotted without a
build. Add `?live=1` to see the simulated transfer moving.

## What the tests cover

`cargo test` and the two Node scripts cover four things:

* **unit** — the range planner covers every byte exactly once, resume never
  double-counts, filenames are Windows-safe (`CON`, `../../etc/passwd`, trailing
  dots), `Content-Disposition` beats the URL for a name, tickets are single-use
  and bounded, and the boxed-IPv6 form cannot slip past the bridge guard;
* **HTTP** (`tests/engine_http.rs`) — a real `127.0.0.1` server that can behave
  badly: refuse ranges, cut a response in the middle, announce the wrong length,
  or not answer at all. A split download is compared byte-for-byte, a pause is
  taken mid-transfer and the resumed file must still match, a cancel must leave
  nothing behind, and an unreachable host must fail with a sentence;
* **the extension's endpoints** (`tests/extension_http.rs`) — a preflight gets
  its CORS grant (without it the browser never sends the POST), a web page is
  refused, a loopback URL is never listed, a fetch ticket is issued for public
  addresses only, and a queued hand-off is still there for the app to take;
* **the window** (`scripts/dm-ui-test.mjs`, in Chromium) — 33 assertions about
  what is actually on screen, including that a paused row does not move and that
  the bridge link is on loopback;
* **the extension** (`scripts/dm-extension-test.mjs`) — the classifier anywhere,
  and in CI a real Chrome with the unpacked extension: the popup, the takeover of
  a download, the on-page badge, and the fallback when the app is not running.

## Trying it without building anything

`dm/ui/index.html` is a complete, working interface with a demo backend: open it
in any browser and it runs (add `?live=1` to see a transfer moving). That is how
the screenshot above was taken, and it is the fastest way to judge the design
before a Rust build.

To run the real app without building it yourself, take the artifact from a green
run of the [download manager workflow](../.github/workflows/dm.yml):
`download manager™_1.0.0_x64-setup.exe` installs for the current user only.

## What is deliberately not here

* **1080p becomes one file when the machine has ffmpeg.** YouTube serves 1080p
  and above as a video-only track plus separate audio. With `ffmpeg` on `PATH`
  (or in `C:\ffmpeg\bin`), both tracks are downloaded and joined with
  `-c copy` — no re-encode, a container rewrite that takes a second and cannot
  lose quality — and the two intermediates are deleted. Without it, the 1080p row
  says *"two files; install ffmpeg to join them"* instead of promising a single
  file, and the note carries the exact command. Nothing is bundled: a static
  ffmpeg is 80–120 MB, which would undo the one number this app is proud of.
  See [`src/mux.rs`](src/mux.rs).
* **A watch page is supported, and its limits are named.** Paste a YouTube
  `/watch`, `/shorts/`, `/live/` or `youtu.be` link into the window and it reads
  the player data out of the page (`dm/src/ytdl.rs`), lists the qualities with
  their sizes, and downloads the one you pick through the ordinary engine. What
  it will *not* do is pretend: a page that lists only signature-ciphered formats
  says so, and a 1080p stream (which YouTube serves as video-only) is offered as
  the video plus its audio with the one `ffmpeg` command that joins them —
  never as one silent file. Facebook and other sites are not extracted at all;
  the extension catches whatever they *serve* over HTTP.
* **No PO Token minting, no signature decoding.** Those are the two things that
  change whenever the player does. The app uses only the direct format URLs the
  page hands out, so it may offer 720p where a site that ships a decoder offers
  4K. That is a deliberate trade: a feature that silently stops working once a
  month is worse than one with a lower ceiling that keeps working.
* **No DASH muxing.** An HLS playlist (`.m3u8`, live or VOD) *is* joined into one
  `.mp4` — segments fetched in order, a master followed to its best variant, a
  live list re-read until it ends, a pause resumable from the segments already on
  disk. A DASH manifest (`.mpd`) is refused with a sentence, because it carries
  audio and video as separate tracks and merging them needs a muxer this app does
  not ship (`ffmpeg` would be several times the whole installer).
* **No native messaging host.** It needs a manifest written into every browser
  profile at install time, which is where browser integration usually breaks. The
  loopback bridge needs nothing installed and works in every browser.
* **No store listing.** The extension is unpacked: signing and review are outside
  what this repository can do.
* **No accounts, no telemetry, no update pings.** It downloads files.

## Licence

MIT, like the rest of the repository. The UI, the engine and the bridge are
written here; the app is not a fork of anything.
