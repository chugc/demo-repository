# YouTube, Facebook and friends

A browser page **cannot** pull a YouTube or Facebook video by itself. That is not
a bug in this project:

- the media URLs are **signed and expire in minutes**;
- YouTube uses **po-tokens** and often serves video and audio as separate streams;
- some content is **DRM-protected** (Netflix, paid Facebook video) — nothing can
  legally decrypt that;
- even with a URL, **CORS** stops a page from reading the bytes.

So the app does what actually works: it hands the link to a **resolver you own**.
Two options, both on your own machine or your own server.

## Option 1 — local bridge (recommended, works for Facebook too)

```bash
pipx install yt-dlp          # or: pip install --user yt-dlp
npm run bridge               # → http://127.0.0.1:8790
```

Then paste the YouTube/Facebook link into **Download Manager → Link detector**.
The dialog shows a green dot when the bridge is up; the resolvers return every
format (2160p … 144p, plus audio) and the normal 100-part engine downloads the
one you tick.

The bridge (`scripts/bridge.mjs`) only listens on loopback and only runs `yt-dlp`
with the URL you gave it — no shell, no other traffic. Endpoints:

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | `{ ok, backend, version }` |
| `POST /resolve` | `{ url }` → `{ ok, title, formats[] }` |
| `POST /enqueue` | `{ parts, items[] }` → the extension's desktop hand-off |

A private or age-restricted video comes back with the real reason and a hint:

> *Sign in to confirm your age* → use `yt-dlp --cookies-from-browser chrome`

## Option 2 — your own cobalt instance

```bash
docker run -p 9000:9000 ghcr.io/imputnet/cobalt:latest
```

Put that URL (and an API key if you set one) in **Link detector → Resolver setup**.

> **Why not the public cobalt API?** `api.cobalt.tools` is bot-protected and its
> own documentation asks that third-party apps not use it; it answers `401`/`429`
> and would break the app for everyone. Self-hosting is one Docker command.

## What is deliberately *not* used

- the ad-heavy "free downloader" sites — they return redirects to malware, expire
  weekly, and often lie about the format;
- scraping the watch page from the browser — YouTube's consent/CORS wall makes it
  useless, and pretending otherwise would produce an endless "0%" download;
- any service that asks for a password.

## Extension shortcut

On a YouTube/Facebook page the extension's empty state explains this and offers
**Download with CGC**, which opens the app at `#resolve=<page url>` with the link
detector already pointed at the page. The toolbar popup has the same button.

## A real run, step by step

```bash
# 1. the tools
pipx install yt-dlp
npm install                       # once, in the repo
npm run bridge                    # prints: bridge listening on 127.0.0.1:8790

# 2. check it from another terminal
curl -s 127.0.0.1:8790/health
# {"ok":true,"backend":"yt-dlp","version":"2026.11.20"}

curl -s -X POST 127.0.0.1:8790/resolve   -H 'content-type: application/json'   -d '{"url":"https://www.youtube.com/watch?v=VIDEO_ID"}' | head -c 400
# {"ok":true,"title":"…","formats":[{"quality":"1080p","ext":"mp4","kind":"video",…}]}

# 3. in the app: Link detector → paste → tick a row → Download
```

Facebook needs a login for most public-page videos; the same bridge handles it,
but pass cookies when yt-dlp asks:

```bash
yt-dlp --cookies-from-browser firefox "https://www.facebook.com/watch/?v=..."
```

`BRIDGE_PORT=8790 yt-dlp …` is not needed — the bridge already finds `yt-dlp` on
`PATH`, or you can point it at a specific binary with `YTDLP_BIN=/path/to/yt-dlp
npm run bridge`.

## Honestly: what a browser-only user gets

| Situation | Works? | Why |
| --- | --- | --- |
| YouTube video, bridge running | ✅ | yt-dlp asks YouTube directly, bridge hands over the streams |
| YouTube video, no bridge | ❌ | the app says so, with a Set up a resolver button — no fake 0% |
| Age/region-locked video | ⚠️ | needs `--cookies-from-browser` |
| Facebook public video, bridge running | ✅ | yt-dlp supports it |
| Facebook private group video | ⚠️ | needs your cookies |
| 4K video (separate audio track) | ⚠️ | yt-dlp picks a muxed stream up to 1080p; for 4K, grab video+audio and mux with ffmpeg |
| Netflix / paid DRM | ❌ | encryption; nothing legal can bypass it |

## Tests

```bash
npm run test:bridge   # 27 checks: fake yt-dlp on PATH, real server, format mapping,
                      # cobalt interpreted (tunnel/picker/error), honest failures
```

Nothing in the test suite touches the network, YouTube or Facebook.
