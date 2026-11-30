# CGC Download Manager

**An IDM-style download manager** — real HTTP downloads, up to **100 parallel parts**, pause/resume
that keeps the bytes already fetched, queues, and a link detector — wrapped in a GNOME/COSMIC
desktop you can install on Fedora, Ubuntu, Debian, Arch or Kali. Built for **Chunarughat Govt.
College**, so the desktop calls itself *CGC Linux* inside. It is a web-platform desktop wrapped in a native Electron shell, so the same code runs as
an installed app with its own window and icon, or in any browser tab.

The name is the college's, and it is used for the package name, the window title, the desktop
entry, the `/usr/bin/cgc-download-manager` launcher, the AppStream id
(`edu.bd.chunarughat.cgc`) and the machine identity inside the shell (`cgc@college`, CGC SSD,
CGC Campus Wi-Fi). Nothing inside still calls itself by the old demo name.

![Chunarughat Govt. College desktop with the top panel, dock and Download Manager](docs/gnome-desktop.png)

<p align="center"><img src="docs/windows-app.png" width="70%" alt="CGC Download Manager as a standalone Windows app" /></p>

<p align="center">
  <img src="docs/gnome-overview.png" width="32%" alt="Activities overview with workspaces" />
  <img src="docs/gnome-lock.png" width="32%" alt="Lock screen" />
  <img src="docs/gnome-light.png" width="32%" alt="Light theme" />
</p>

## The download manager (the IDM part)

This fetches **real bytes over HTTP**, the way IDM does — not a simulated bar:

- **Up to 100 parts per file.** The app probes the server (`HEAD`, then a 1-byte
  range `GET`), splits the file with `Range: bytes=…` requests and writes each
  part into its own slice of the buffer. A dropped part retries from the exact
  byte it reached; **pause keeps everything** and resume continues from there.
- **Honest about limits.** A browser only keeps a few sockets open per host, so a
  100-part plan is reported as *"4 of 100 parts"* — the requested count is never
  faked. Servers without `Accept-Ranges` fall back to a single streamed pass, and
  a CORS refusal is explained instead of spinning forever.
- **Your college sites as apps.** `chugc.cyou`, `chugc.bond` and `chugc.cc.cd`
  each get a desktop icon, a dock slot and their own window (College Home lists
  all three). A desktop window cannot embed another origin, so each site window
  shows the site's front page and has an **Open live site** button; the same
  window can queue a real 4 MB sample into the 100-part engine.
- **Link detector.** Paste a page URL and the app finds the files behind it
  (direct URLs, `<a href>`, `<video>/<audio>/<source>`, `srcset`, JSON-LD,
  OpenGraph) through public resolver services — then lists them for you to tick.
  A direct file URL never leaves the app.
- **YouTube / Facebook** need a resolver (signed URLs, po-tokens, CORS). This app
  uses one *you* own — the local `yt-dlp` bridge or your own cobalt instance —
  never somebody else's public API. → [docs/YOUTUBE-FACEBOOK.md](docs/YOUTUBE-FACEBOOK.md)

  ```bash
  pipx install yt-dlp && npm run bridge     # then paste the link in Link detector
  ```
- **Saving.** A finished file is handed to the browser's save dialog; in the
  Electron build it is written to `~/Downloads` with a collision-safe name
  (`report (1).txt`), and the row's Save button can save it again.
- **Browser extension** that catches every video, audio file and image on a page,
  groups the qualities of one asset into one card, and downloads the one you pick.
  → [docs/EXTENSION.md](docs/EXTENSION.md)

```bash
npm run pack:extension      # -> extension/cgc-download-manager-1.5.4.zip
```

## Install on Linux

Every package below ships the same app. Pick whichever matches your distro:

Grab them from **[the latest release](https://github.com/chugc/demo-repository/releases/latest)**.

| Distro | Package | Command |
| --- | --- | --- |
| **Any distribution** (sandboxed) | `edu.bd.chunarughat.cgc-1.5.4.flatpak` | `flatpak install ./edu.bd.chunarughat.cgc-1.5.4.flatpak` — **built separately**, see below |
| Ubuntu · Debian · Kali · Mint · Pop!_OS | `cgc-download-manager_1.5.4_amd64.deb` | `sudo apt install ./cgc-download-manager_1.5.4_amd64.deb` |
| Fedora · RHEL · openSUSE (rpm) | `cgc-download-manager-1.5.4.x86_64.rpm` | `sudo dnf install ./cgc-download-manager-1.5.4.x86_64.rpm` |
| Arch · Manjaro · EndeavourOS (package) | `cgc-download-manager-1.5.4-1-x86_64.pkg.tar.gz` | `sudo pacman -U cgc-download-manager-1.5.4-1-x86_64.pkg.tar.gz` |
| Arch · Manjaro (build it yourself) | `distro/arch/PKGBUILD` | `cd distro/arch && makepkg -si` |
| Any distro (no root needed) | `CGC.Download.Manager-1.5.4.AppImage` | `chmod +x CGC.Download.Manager-1.5.4.AppImage && ./CGC.Download.Manager-1.5.4.AppImage` |
| Any distro (unpacked tree) | `cgc-download-manager-1.5.4.tar.gz` | `tar xf … && ./cgc-download-manager-1.5.4/cgc-download-manager` |
| **Windows 10/11** (app, extension included) | `CGC-Download-Manager-Setup-<version>.exe` | run the installer — see [Windows](#windows-the-download-manager-on-its-own) |
| Windows · macOS · any browser (offline) | `cgc-download-manager.html` | double-click it — no install needed |
| …on a slow connection | `cgc-download-manager.html.gz` | `gunzip -k cgc-download-manager.html.gz`, then open the `.html` |
| Chrome · Edge · Brave extension | `cgc-download-manager-1.5.4.zip` | `chrome://extensions` → Developer mode → Load unpacked |

Nine files, every one of them the same app. **The `.flatpak` is the one that works on every
distribution without root** — Flatpak pulls its runtime itself, so the file stays small. It is
built by its own workflow (`.github/workflows/flatpak.yml`, run it from the Actions tab) because
GitHub's runner cannot install the Flathub runtime this project needs, so it is not attached to a
release automatically. The `.deb`, `.rpm` and `.pkg.tar.gz` are native packages for people who want
their package manager to own the app; the AppImage and `tar.gz` need no installation at all.

Then launch **CGC Download Manager** from your application menu, or run `cgc-download-manager` in a terminal. The
packages install a `.desktop` entry (`Utility;Network;FileTransfer;`), a hicolor icon set and a
`/usr/bin/cgc-download-manager` launcher — the same conventions as any other Linux app.

> **Where the binaries come from:** electron-builder needs to download a ~90 MB Electron runtime,
> which the development sandbox cannot reach. `release.yml` builds the real `.deb`, `.rpm`,
> `.AppImage` and `.tar.gz` on a GitHub runner — push a tag (`git tag v1.0.2 && git push origin v1.0.2`)
> and they land on the release page. Locally, `npm run dist` does the same on your own machine.
> The version in the file names comes from `package.json`, so bump it **before** tagging.
> `v1.0.3` is the first release under the college's name; the earlier `v1.0.2` run produced the
> same five files under the old name.

### Build the packages yourself

```bash
npm install
npm run dist            # AppImage + deb + rpm + tar.gz into release/
npm run dist:deb        # only the Debian package
npm run dist:rpm        # only the RPM package
npm run dist:appimage   # only the portable AppImage
npm run electron        # run the native window straight from source
```

### Windows: the Download Manager on its own

> **Are you here for the small app?** There is a second, native edition:
> **[`dm/`](dm/README.md)** — the same idea rebuilt on Rust + Tauri, so the window
> is the WebView2 that Windows already has instead of a bundled Chromium. The
> installer is a few MB rather than ~176 MB. It is a new app with its own engine
> (segmented, resumable, `.part`-until-verified, loopback bridge for browser
> downloads) and its own UI. The edition described in this section still exists
> and still has the extension and yt-dlp; `dm/` deliberately does not.

The Linux packages ship the whole demo desktop. On Windows that is not what you
want: this build is **only the download manager**, with the browser extension
inside the installer.

```bash
npm run build:win      # renderer + .ico + bundled extension  → dist/win
npm run electron:win   # run it locally (uses the Electron in node_modules)
npm run test:win       # boot it headless and check it (14 checks + package self-test)
npm run dist:win       # Windows installer → dist/CGC-Download-Manager-Setup-<version>.exe
```

The `.exe` itself is built on a Windows runner, because Windows tooling is needed
to stamp the icon and build the NSIS installer (there is no wine on the Linux CI):

**[Actions → Windows app](https://github.com/chugc/demo-repository/actions/workflows/windows.yml)
→ the latest green run → `CGC-Download-Manager-Windows`** (the artifact, at the
bottom of the run page), which contains
`CGC-Download-Manager-Setup-<version>.exe` (installer) and
`CGC-Download-Manager-Portable-<version>.exe` (no install). It also runs on a
`v*` tag. The job smoke-tests the build on Windows and then unpacks
`app.asar` to prove the desktop shell is **not** in it.

What you get:

* the same Download Manager — same 100-part engine, pause/resume, queue, link
  detector, capture list — in a normal window with a **native** Windows title bar;
* **YouTube / Facebook / Instagram downloads that actually work**: the link
  detector runs yt-dlp *inside the app*, merges 1080p video+audio when ffmpeg is
  present, and writes the file to Downloads. One click installs yt-dlp into the
  app's own folder if it is missing (no admin rights, no `pip`). See
  [docs/YOUTUBE-FACEBOOK.md](docs/YOUTUBE-FACEBOOK.md);
* **no desktop shell**: no panel, no dock, no activities overview, no virtual
  file system;
* the **extension, visible inside the app**: it is loaded into the app's own
  session, and — because Electron has no browser toolbar — the app has a
  **Browser extension** panel (sidebar → Tools, or **View → Browser extension**,
  `Ctrl+Shift+E`) that says whether it loaded, shows its id, and copies the
  folder to Downloads so Chrome/Edge can load it with *Load unpacked*.

Honest limits on Windows, because they matter before you install it:

* **The `.exe` is not code-signed.** Windows SmartScreen will warn on first run
  ("unknown publisher"); that is expected for an unsigned build. Choose *More
  info → Run anyway*, or build it yourself with `npm run dist:win`.
* Plain HTTP downloads still happen in the renderer, so the usual browser rules
  apply: a server that sends no `Access-Control-Allow-Origin` for cross-origin
  files will refuse the range requests. DRM-protected media (Netflix, paid
  Facebook video) cannot be fetched by anything legal.
* Merging 1080p+ needs ffmpeg. Without it the app downloads the best
  ready-to-play stream and says so, instead of failing.
* The extension is loaded for the app's own session, not for Chrome/Edge. That
  is what the panel's **Copy folder to Downloads** is for: `chrome://extensions`
  → *Developer mode* → *Load unpacked* → the copied folder.

### The desktop shell

- **Top panel** — Activities, workspace dots, clock/calendar, live download speed, tray menu with
  Wi-Fi/Bluetooth/dark-style/motion tiles, volume, session actions.
- **Activities overview** — window thumbnails, search across apps and files, and a workspace strip
  you can drag windows onto.
- **Workspaces** — 1–6 configurable desktops (`Super + 1…6`).
- **Dock** — on the bottom edge like a KDE Plasma panel: pinned apps, running indicators,
  optional auto-hide. Maximised windows, the icon grid, toasts and the cheat-sheet all stop
  above it. Settings → Dock can put it back on the left.
- **Lock screen** — large clock, user panel, log in / restart / power off.
- **Keyboard** — `Super+←/→` tiling, `Super+↑` maximise, `Super+T` arrange every window in a
  grid, `Alt+Tab` switcher, `Super+L` lock, `Ctrl+Alt+Space` overview, `Ctrl+Shift+D` Download
  Manager.
- **Desktop effects (KDE Plasma style)** — Scale (windows grow out of their frame), Genie
  (minimise into the dock icon), Slide (workspace switches slide the desktop), Dim inactive,
  Mouse click ripples and launcher feedback. Real compositor animations, not CSS hover states:
  `document.getAnimations()` reports them, and the e2e suite asserts they run — and that they
  stop when switched off. **Settings → Desktop → Desktop effects** toggles each one, and
  “Reduce animations” (or the OS `prefers-reduced-motion` setting) wins over all of them.
- **Settings → Desktop** — switch between the GNOME/COSMIC shell and the Windows 11 shell,
  workspace count, dock position, effects, lock screen, and native runtime info when installed.

## Make it public, then let GitHub do the building (cheaply)

You do **not** need to publish anything from a laptop — every workflow is already in the repo.
The short version:

1. **Make the repository public** — *Settings → General → Danger Zone → Change visibility → Make
   public*. (Private repos burn Actions minutes from your monthly quota; public repos are free.)
2. **Enable Pages** — *Settings → Pages → Build and deployment → Source: **GitHub Actions***.
   Without this the "Deploy to GitHub Pages" workflow fails with
   `Failed to create deployment (status: 404)`, which is exactly what happened on the last merge.
3. **Push a tag** (or run the workflow by hand from the Actions tab):

   ```bash
   # the file names come from package.json, so bump "version" first
   git tag v1.3.0
   git push origin v1.3.0
   ```

   → the **Release packages** workflow builds the `.deb`, `.rpm`, `.AppImage`, `.tar.gz` and the
   offline `cgc-download-manager.html`, then attaches all of them to a GitHub Release.
   → the **Deploy to GitHub Pages** workflow publishes the playable demo at
   `https://<your-user>.github.io/<repo>/`.

| Workflow | Runs on | Produces |
| --- | --- | --- |
| `checks.yml` | pull request, and pushes to `main` | unit tests, headless desktop boot, single-file build, icons; the 115-check browser QA on pull requests |
| `pages.yml` | push to `main` | the playable web demo on GitHub Pages |
| `proof-html.yml` | pull request that touches docs | dead-link check |
| `release.yml` | tag `v*` or manual | `.deb`, `.rpm`, `.AppImage`, `.tar.gz`, `cgc-download-manager.html`, extension zip, `SHA256SUMS` |

### Keeping Actions — and the account — safe

This repository used to run **two workflows on every push to every branch**, plus the whole suite
again on `main`, plus a 380 MB artefact per release. Over three days that came to **263 runs,
~5.4 hours of runner time and 5.2 GB of stored artefacts** — and the account was suspended, with
the org flagged alongside it. GitHub does not say which rule was hit; the traffic on its own is the
best explanation available. The full post-mortem, with timestamps and the rules that now apply, is
in **[`docs/CI.md`](docs/CI.md)**.

The short version of what changed:

- nothing runs on a branch push any more — **pull requests** get the full pass (including the
  browser QA), **`main`** gets the cheap half, and `release.yml` only runs on a `v*` tag;
- every workflow has `concurrency: … cancel-in-progress: true`, so five pushes cost one run;
- the release stages the Electron runtime once and packs four packages from it (~3.5 min instead
  of ~6.5), and its artefacts expire in a day and are deleted after publishing — the Release page
  is the download location, not the artefact bucket;
- no scheduled workflows, no chaining, no "run this for me" jobs.

Practically: **one PR at a time, batch your pushes, and run `npm test` / `npm run e2e` locally
before pushing.** Everything CI does has a one-line local equivalent (table in `docs/CI.md`).

### About the "Workflow permissions" radio buttons

You do **not** have to flip *Settings → Actions → General → Workflow permissions* to
**Read and write permissions**. Every workflow here declares exactly the scopes it needs:

```yaml
# release.yml — creates the Release and uploads the packages
permissions:
  contents: write
# pages.yml — needs to publish a deployment
permissions:
  pages: write
  id-token: write
# checks.yml — only reads the code
permissions: { contents: read }
```

A workflow-level `permissions:` block **grants** those scopes on top of the repository default,
so the default can stay on the safe "Read repository contents and packages permissions" setting.
That checkbox looking disabled (greyed out) is a GitHub display quirk, not a problem — and
"Allow GitHub Actions to create and approve pull requests" is only for bots that open PRs, which
none of these do. Leave both alone.

The one exception is an organisation that has locked *Organisation settings → Actions → General*
to read-only: that policy is a hard ceiling, and then an org owner has to relax it.

Notes that save time:

- The **AppImage** (`CGC.Download.Manager-1.5.4.AppImage`) needs no root and works on every distro, so it is
  the one to share in an issue or a README download button.
- **The release job builds the app once.** It stages the unpacked Electron tree with
  `--linux dir`, then packs `.deb`, `.rpm`, `.AppImage` and `.tar.gz` from that same tree with
  `--prepackaged`. If a pack ever produces no file, the step rebuilds that one target the plain way
  and leaves a `::warning:`, so a packaging regression costs a warning rather than a failed release.
- The **Linux job is pinned to `ubuntu-24.04` on purpose.** `ubuntu-latest` is Ubuntu 26.04 since
  late 2026 and ships **rpm 6**; electron-builder's bundled fpm 1.9.3 tells `rpmbuild` where the
  files are staged only via `--define buildroot`, which rpm ≥ 4.20 ignores, so the rpm target dies
  with a bare `rpmbuild failed (exit code 1)` (upstream fpm fixed this in 1.16.0). 24.04 has rpm
  4.18 and builds it fine. Unpin after upgrading to an electron-builder that bundles fpm ≥ 1.16.
- The rpm step is still **best-effort** (`continue-on-error`), and the "Flatten artefacts" step
  refuses to publish a release that is missing a package — it names the missing pattern instead of
  silently shipping four files. That guard is what caught the bug above.
- **Arch** users get a real `.pkg.tar.gz` built by `scripts/pack-arch.mjs` (plain `tar` +
  a `.PKGINFO` — no fpm on the runner, no `makepkg` for the user, and it does not bundle
  Electron because Arch ships it). `distro/arch/PKGBUILD` is still there for an AUR upload, which
  is a separate repository and not automated here.
- **The Flatpak targets whichever freedesktop branch is installed** (24.08 or 23.08 — the base app
  ships Electron 39 vs 31). The release job tries both, records the one that worked in
  `FLATPAK_BRANCH`, and `scripts/pack-flatpak.mjs` regenerates the manifest's two branch lines for
  it. `distro/flatpak/manifest.local.yml` is generated, git-ignored, and validated offline by
  `npm run test:flatpak`.
- On a private repo the Linux build may be skipped by your org's Actions policy; public is simpler.
- **Every release carries `SHA256SUMS`**, and `npm run dist` writes one locally too
  (`npm run checksums`). Verify a download before installing:

  ```bash
  sha256sum -c SHA256SUMS --ignore-missing
  ```

  The release job also refuses to publish if a package is missing or if the `.deb` has no
  `Maintainer`/`Homepage`/`Version` field — packaging mistakes fail loudly instead of shipping.
- Everything is reproducible locally: `npm run dist` → `release/` (+ `SHA256SUMS`).

## What is actually implemented

The downloads are simulated (no bytes leave your machine), but the *engine* is real:

- **Segmented transfers.** Every task is split into N connections (1–16). Each segment advances
  independently and the progress bar shows one solid fill with a divider tick per connection,
  exactly like IDM's multi-part bar.
- **Pause / resume that keeps partial bytes.** Pausing freezes every segment; resuming continues
  from the same offsets and increments a resume counter.
- **A real queue.** `maxConcurrent` limits how many tasks may run; the rest sit in *Queued* and
  are promoted automatically when a slot frees up.
- **Live speed graph**, ETA, peak speed, per-segment inspector (byte range + percentage), and a
  speed-limit slider that is actually enforced by the scheduler.
- **Batch import**, one-URL-per-line new download dialog, per-task options (re-segments the
  remaining bytes if you change the connection count), retry, rename, filters, categories,
  select-all bulk actions.
- **Files land in a virtual file system** when they finish, so File Explorer, Notepad and the
  start menu's *Recent* list all show them. The VFS survives a refresh (localStorage).
- **Browser integration.** The built-in CGC Browser intercepts a download link with a
  "Download this file?" prompt and hands it to the Download Manager with a prefilled URL.

## Apps in the box

| App | Notes |
| --- | --- |
| Download Manager | the headline app — queues, segments, graphs, options |
| CGC Browser | tabs, address bar, demo catalogue that triggers downloads |
| File Explorer | list/grid views, virtual folders, save a copy, delete |
| Terminal | working `cgc-sh` (`ls`, `cat`, `open`, `dl`, `speed`, `theme`, `neofetch`, …) |
| Notepad | opens VFS files, saves, exports |
| Sticky Notes | autosaved, colour-coded |
| Calculator | keyboard support, history |
| Photos | gallery with generated gradients, save |
| Music | silent demo player with visualiser |
| Task Manager | live process list; end tasks; performance graphs |
| Settings | wallpapers, accent colours, light/dark, download prefs, storage, about |

Desktop extras: draggable / resizable / maximisable windows, edge snapping, per-app error
boundaries, toast notifications with actions, taskbar flyouts, right-click desktop menus,
`Ctrl/Cmd + Shift + D` to jump to the Download Manager, and responsive layouts down to 390 px.

## Run it

### Easiest: one file, no install

Download **`cgc-download-manager.html`** from the repository root and double-click it. Everything (CSS,
JavaScript, Inter font, wallpaper, favicon) is inlined into that single ~700 kB file, so it
opens offline in Chrome, Edge, Firefox or Safari — **no Node.js, no build, no server**. There is
nothing to "install": it is a web app, not a native program, so there is no OS kernel, driver or
admin password involved. Saving it to your desktop and pinning it as an app (Chrome: ⋮ →
*Cast, save and share* → *Install page as app*) gives you a normal-looking program window.

`npm run package` regenerates that file, and it is also served at `/cgc-download-manager.html` by
`npm start` — handy when you want to send someone a single link instead of a zip.

### From source

```bash
npm install
npm run dev      # esbuild watch + static server on http://localhost:3000
```

Production:

```bash
npm run build    # bundles dist/app.js + dist/app.css
npm start        # serves the folder on http://localhost:3000
```

Checks:

```bash
npm run smoke            # jsdom boot test: opens every app, drives a download
npm run test:engine      # 33 scheduler checks, incl. real HTTP with a stubbed fetch
npm run test:links       # 33 link-detector checks (no network)
npm run test:bridge      # 27 resolver-bridge checks (fake yt-dlp, no network)
npm run test:extension   # 27 checks for the browser extension's media scraping (jsdom)
npm run e2e              # optional: 96 real-browser checks (needs Chrome + puppeteer-core)
```

`npm run e2e` drives an actual Chromium against the built app: it boots the desktop, drags,
tiles and resizes windows, opens Activities, runs the Alt+Tab switcher, starts a download and
checks the segmented bar, locks/unlocks, shrinks to a 390 px phone viewport and reloads to
verify persistence, checks that a download really gets 100 parts, and feeds it an extension
hand-off URL to see the captured files queue up. It prints one line per check, skips itself when no browser is installed,
and counts as a failing build if any check fails — which is why a UI regression cannot ship
without someone noticing.

## Deploying elsewhere

`index.html` uses relative asset paths, so the folder works from any static host (Netlify,
Cloudflare Pages, Vercel, a plain nginx). The Pages workflow only exists so GitHub can host the
demo for free — see "Make it public" above for the setting it needs.

## Layout

```
electron/
  main.cjs              native window, menu, single-instance lock, window state
  preload.cjs           safe bridge (window.cgc) — absent in the browser build
distro/
  arch/PKGBUILD         Arch/Manjaro package (uses the system electron)
  flatpak/*.yml         Flatpak manifest for every distro
build/
  icons/                generated PNG icons (16…1024 px)
  cgc-download-manager.desktop      desktop entry installed by the packages
src/
  main.jsx              boot + app registry + window layer
  store.jsx             OS context: windows, focus, prefs, notifications
  lib/
    downloadEngine.js   the scheduler (up to 100 parts, queue, speed limit, persistence)
    handoff.js          decodes the browser extension's #dm= / #resolve= payloads
    linkDetector.js     page → files, through reader/resolver services
    mediaResolvers.js   YouTube/Facebook via the local bridge or your cobalt
    useDownloads.js     React binding, reference-counted engine clock
    vfs.js              localStorage-backed virtual file system
    apps.js, utils.js   app metadata + formatting helpers
  apps/                 one file per application
  components/           shell: desktop, taskbar, window frame, toasts, ui kit
  styles/base.css       design tokens (light/dark) + Fluent-ish component styles
extension/              browser extension: media.js (scrape), content.js (overlay),
                        popup.html, background.js (hand-off)
scripts/                build, dev server, static server, smoke/engine/extension/
                        link/bridge tests, bridge.mjs (yt-dlp loopback),
                        pack-extension.mjs (zip for chrome://extensions)
```

## Screenshots

| File | What it shows |
| --- | --- |
| `docs/gnome-desktop.png` | top panel, bottom dock and a live transfer |
| `docs/desktop-effects.png` | Settings → Desktop → Desktop effects (the Plasma effect switches) |
| `docs/windows-app.png` | the standalone Windows build (Download Manager only, no desktop shell) |
| `docs/media-picker.png` | the link detector's format picker for a YouTube video |
| `docs/gnome-overview.png` | Activities with window thumbnails and workspace strip |
| `docs/gnome-lock.png` | lock screen |
| `docs/gnome-light.png` | light theme with a second window open |
| `docs/e2e/*.png` | screenshots captured by the QA suite (`npm run e2e`) |
| `extension/` | the browser extension (MV3) — see [docs/EXTENSION.md](docs/EXTENSION.md) |

## Which "kernel" is this?

None — and the question is worth answering honestly. The desktop you see is a **user-space
environment**, not a kernel. Installed, it is an Electron application: your distro's Linux kernel
boots, your display server (Wayland or X11) starts, and then Chunarughat Govt. College runs as one more GTK/Chromium
process inside that session — exactly like GNOME Shell or COSMIC, just built on the web platform
instead of Clutter/Rust. In a browser tab there is no Electron at all; the only kernel involved is
the browser's own (Blink + V8 in Chromium).

What the app *does* implement for real is a small operating-system layer in user space:

| Piece | Where |
| --- | --- |
| Window manager (drag, resize, snap, focus z-order, minimise/maximise) | `src/components/Window.jsx`, `src/store.jsx` |
| Process table, live CPU/memory view, "end task" | `src/apps/TaskManager.jsx` |
| Virtual file system + persistence (localStorage) | `src/lib/vfs.js` |
| Scheduler: segmented transfers, queue, speed limiter | `src/lib/downloadEngine.js` |
| Shell with pipes-less command set (`ls`, `cat`, `dl`, `open`, `neofetch`, …) | `src/apps/Terminal.jsx` |

For reference, the pieces that make it feel like an OS are still ordinary processes:

| Piece | Where |
| --- | --- |
| Window manager (drag, resize, snap, tile, focus z-order, workspaces) | `src/components/Window.jsx`, `src/store.jsx` |
| Shell (panel, overview, dock, lock screen, alt-tab) | `src/components/shell/*` |
| Process table, live CPU/memory view, "end task" | `src/apps/TaskManager.jsx` |
| Virtual file system + persistence (localStorage) | `src/lib/vfs.js` |
| Scheduler: segmented transfers, queue, speed limiter | `src/lib/downloadEngine.js` |
| Native window, menus, single-instance, window state | `electron/main.cjs` |

## Honest limits

- No bytes are transferred. Sizes are derived from file type so the numbers feel plausible.
- "Speed" is a simulation driven by a shared network factor, per-task character, congestion dips
  and the speed limit.
- Files created by downloads are metadata plus a small text placeholder; the *Open* button
  produces a real download of that placeholder so the interaction is honest.
