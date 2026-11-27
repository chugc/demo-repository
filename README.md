# Arena OS — a browser desktop with an IDM-style download manager

A tiny operating system that runs in one browser tab: Windows 11–flavoured desktop, window
manager, taskbar, start menu — and in the middle of it, a **Download Manager inspired by
Internet Download Manager** with real scheduling behaviour.

![Arena OS desktop with the Download Manager running three segmented transfers](docs/screenshot-dark.png)

<p align="center">
  <img src="docs/screenshot-start.png" width="49%" alt="Start menu" />
  <img src="docs/screenshot-light.png" width="49%" alt="Light theme settings" />
</p>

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
- **Browser integration.** The built-in Arena Browser intercepts a download link with a
  "Download this file?" prompt and hands it to the Download Manager with a prefilled URL.

## Apps in the box

| App | Notes |
| --- | --- |
| Download Manager | the headline app — queues, segments, graphs, options |
| Arena Browser | tabs, address bar, demo catalogue that triggers downloads |
| File Explorer | list/grid views, virtual folders, save a copy, delete |
| Terminal | working `arena-sh` (`ls`, `cat`, `open`, `dl`, `speed`, `theme`, `neofetch`, …) |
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

Download **`arena-os.html`** from the repository root and double-click it. Everything (CSS,
JavaScript, Inter font, wallpaper, favicon) is inlined into that single ~700 kB file, so it
opens offline in Chrome, Edge, Firefox or Safari — **no Node.js, no build, no server**. There is
nothing to "install": it is a web app, not a native program, so there is no OS kernel, driver or
admin password involved. Saving it to your desktop and pinning it as an app (Chrome: ⋮ →
*Cast, save and share* → *Install page as app*) gives you a normal-looking program window.

`npm run package` regenerates that file, and it is also served at `/arena-os.html` by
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
npm run smoke        # jsdom boot test: opens every app, drives a download
npm run test:engine  # unit tests for the download scheduler (no browser needed)
```

## Deploying

`index.html` uses relative asset paths, so the folder works from any static host. Pushing to
`main` runs `.github/workflows/pages.yml`, which builds the bundle and publishes
`index.html`, `dist/` and `public/` to GitHub Pages.

## Layout

```
src/
  main.jsx              boot + app registry + window layer
  store.jsx             OS context: windows, focus, prefs, notifications
  lib/
    downloadEngine.js   the scheduler (segments, queue, speed limit, persistence)
    useDownloads.js     React binding, reference-counted engine clock
    vfs.js              localStorage-backed virtual file system
    apps.js, utils.js   app metadata + formatting helpers
  apps/                 one file per application
  components/           shell: desktop, taskbar, window frame, toasts, ui kit
  styles/base.css       design tokens (light/dark) + Fluent-ish component styles
scripts/                build, dev server, static server, smoke + engine tests
```

## Screenshots

| File | What it shows |
| --- | --- |
| `docs/screenshot-dark.png` | three live transfers, one with the per-connection inspector open |
| `docs/screenshot-start.png` | start menu with recent files and all apps |
| `docs/screenshot-light.png` | light theme, personalization page |

## Which "kernel" is this?

None — and the question is worth answering honestly. Arena OS is **not** an operating system in
the kernel sense; it is a single-page web application. The only kernel involved is the one built
into the browser you open it with (Chrome/Edge → Blink + V8, Firefox → Gecko + SpiderMonkey,
Safari → WebKit). It runs the same way on Windows, macOS, Linux, Android and iOS because the
browser is the platform.

What the app *does* implement for real is a small operating-system layer in user space:

| Piece | Where |
| --- | --- |
| Window manager (drag, resize, snap, focus z-order, minimise/maximise) | `src/components/Window.jsx`, `src/store.jsx` |
| Process table, live CPU/memory view, "end task" | `src/apps/TaskManager.jsx` |
| Virtual file system + persistence (localStorage) | `src/lib/vfs.js` |
| Scheduler: segmented transfers, queue, speed limiter | `src/lib/downloadEngine.js` |
| Shell with pipes-less command set (`ls`, `cat`, `dl`, `open`, `neofetch`, …) | `src/apps/Terminal.jsx` |

If you ever wanted a *real* installable package instead of a web app, the honest paths would be
Electron/Tauri (a window that loads this same HTML) or a WebView shell — each needs a native
build step and a target OS (Windows `.exe`, macOS `.app`, Linux `.deb`/`.AppImage`). Say the word
and we can wire up a Tauri config so you get a real double-clickable desktop binary; the app code
would not change at all.

## Honest limits

- No bytes are transferred. Sizes are derived from file type so the numbers feel plausible.
- "Speed" is a simulation driven by a shared network factor, per-task character, congestion dips
  and the speed limit.
- Files created by downloads are metadata plus a small text placeholder; the *Open* button
  produces a real download of that placeholder so the interaction is honest.
