# YouTube, Facebook and friends

The Windows app **downloads these itself**. Paste a link into
**Download Manager → Link detector**, pick a quality, press *Download video* —
the extractor (yt-dlp) runs inside the app, fetches the best video + audio
streams, merges them with ffmpeg when needed, and the finished file lands in
your **Downloads** folder. There is no second terminal and no web page.

![The link detector listing the formats of a YouTube video](media-picker.png)

## Why it cannot work in the browser build

A browser page **cannot** pull a YouTube or Facebook video by itself:

- the media URLs are **signed and expire in minutes**;
- YouTube uses **po-tokens** and serves video and audio as **separate streams**
  above 720p;
- some content is **DRM-protected** (Netflix, paid Facebook video) — nothing can
  legally decrypt that;
- even with a URL, **CORS** stops a page from reading the bytes.

So the honest split is: the native app does it (it is allowed to run a real
extractor), and the browser build either talks to the local bridge or says
plainly that it needs one. What is never done is a fake 0% progress bar.

## In the Windows app (the normal path)

1. **Link detector** → paste the URL → *Detect*.
2. The strip shows `yt-dlp 2026.… ready`. If it is not installed yet,
   **Set up automatically** downloads yt-dlp into the app's own folder — no admin
   rights, nothing installed system-wide, and no `pip`.
3. Pick an offer:
   - **Best video · 1080p (merged)** — video + audio merged by yt-dlp;
   - **720p · mp4 · ready to play** — a progressive stream, no merging;
   - **1080p video only** — silent, needs an audio track;
   - **Audio · 128 kbps** — audio only.
4. *Download video* → progress (bytes, speed, %) → the file appears in Downloads.

`Update extractor` runs `yt-dlp -U`. YouTube changes often enough that a
year-old extractor stops working, and updating should not mean reinstalling the
app.

### ffmpeg

1080p and above exist only as separate video and audio streams, so merging needs
ffmpeg. Without it the app says so in the strip and falls back to the best
ready-to-play stream instead of failing with `ffmpeg not found`. To get merging,
put `ffmpeg.exe` next to yt-dlp or anywhere on `PATH`.

### Videos that need a sign-in

Age-restricted or members-only videos need cookies. Set
`CGC_YTDLP_COOKIES=chrome` (or `firefox`, `edge`) before starting the app and
yt-dlp will reuse that browser's session. Without it you get yt-dlp's own reason
("Sign in to confirm your age"), not a generic error.

## The browser extension

On a YouTube/Facebook/Instagram page the badge says the site hides its media and
offers **Download this video**. That now sends the page to the **desktop app's
agent** on `127.0.0.1:8787`, which resolves and downloads it; the toolbar badge
shows the percentage. If the agent is not running, the extension opens the app's
link detector so you can see what is missing, instead of doing nothing.

> **The port bug this replaced:** the extension has always posted to `8787`
> while the bridge listened on `8790`. Every hand-off timed out after 1.2 s and
> silently fell back to "open a web page" — which looked exactly like the
> extension being broken. One port now, checked by a test that reads both files.

## Running the bridge yourself (Linux / macOS, or the browser build)

```bash
pipx install yt-dlp          # or: pip install --user yt-dlp
npm run bridge               # → http://127.0.0.1:8787
```

The bridge is a loopback-only HTTP server; it runs `yt-dlp` with the URL you gave
it and nothing else. Endpoints:

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | `{ ok, backend, version }` |
| `POST /resolve` | `{ url }` → `{ ok, title, formats[], offers[] }` |
| `POST /media` | `{ url, format }` → NDJSON progress, then `{ ok, path }` — a real download |
| `POST /enqueue` | `{ parts, items[] }` → the extension's desktop hand-off |

`8790` is still accepted as an alias, so a saved `bridgeUrl` keeps working.

## Option 2 — your own cobalt instance

```bash
docker run -p 9000:9000 ghcr.io/imputnet/cobalt:latest
```

Put that URL in **Link detector → Resolver setup**. Cobalt resolves; the direct
stream it returns is then queued in the normal 100-part engine.

> **Why not the public cobalt API?** `api.cobalt.tools` is bot-protected and its
> own documentation asks that third-party apps not use it; it answers `401`/`429`
> and would break for everyone. Self-hosting is one Docker command.

## What is deliberately *not* used

- the ad-heavy "free downloader" sites — redirects to malware, expire weekly, and
  often lie about the format;
- scraping the watch page from a browser — YouTube's consent/CORS wall makes it
  useless, and pretending otherwise produces an endless "0%";
- any service that asks for a password.

## A real run, step by step

```bash
npm run build:win && npx electron electron/main-windows.cjs   # the Windows app
# in the app: Link detector → paste → Detect → pick 1080p → Download video
```

On Linux, the same flow with the bridge:

```bash
npm run bridge                     # prints: bridge listening on 127.0.0.1:8787
curl -s 127.0.0.1:8787/health      # {"ok":true,"backend":"yt-dlp","version":"2026.11.27"}
curl -s -X POST 127.0.0.1:8787/resolve -H 'content-type: application/json' \
     -d '{"url":"https://www.youtube.com/watch?v=VIDEO_ID"}' | head -c 400
```

## Honestly: what works

| Situation | Works? | Why |
| --- | --- | --- |
| Windows app, any YouTube video | ✅ | yt-dlp runs inside the app |
| 1080p / 1440p / 4K | ✅ with ffmpeg | separate streams get merged; without ffmpeg you get the best progressive stream |
| Age/region-locked video | ⚠️ | needs `CGC_YTDLP_COOKIES=chrome` |
| Facebook public video | ✅ | yt-dlp supports it |
| Facebook private group video | ⚠️ | needs your cookies |
| Instagram / TikTok / Vimeo | ✅ | same extractor |
| Netflix / paid DRM | ❌ | encryption; nothing legal can bypass it |
| Browser build without the bridge | ❌ | says so, and names the fix |

## Tests

```bash
npm run test:media    # 30 checks against a fake yt-dlp: resolve, offers,
                      # progress, the ffmpeg fallback, failures with the real reason
npm run test:bridge   # 27 checks: the server, format mapping, cobalt, enqueue
npm run test:extension
```

`test:media` spawns a fake `yt-dlp` (a small script) so the process handling,
JSON parsing, progress template and error paths are all real — without touching
the network.
