/**
 * Tests for the YouTube / Facebook download path — the thing the app now does
 * itself instead of telling the user to go and run yt-dlp in a terminal.
 *
 *   node scripts/media-test.mjs
 *
 * A **fake yt-dlp** is written to a temp dir and pointed at with CGC_YTDLP, so
 * the real code path is exercised end to end: process spawn, `-J` JSON parsing,
 * the format list, the progress template, the mux fallback when ffmpeg is
 * missing, and the final "file is on disk" answer. No network, no Electron.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { offersFrom, isPlatformUrl, isYouTube, youtubeId, humanSize, humanDuration } from '../src/lib/mediaJobs.js';

const require = createRequire(import.meta.url);
const results = [];
const check = (name, value, detail = '') => {
  // A bare arrow function is *evaluated*. Without this, `check('x', () => false)`
  // counts as a pass (functions are truthy) — which is how a whole port-mismatch
  // bug sat behind green tests.
  const v = typeof value === 'function' ? value() : value;
  const ok = v && typeof v === 'object' && 'ok' in v ? !!v.ok : !!v;
  const extra = v && typeof v === 'object' && 'detail' in v ? String(v.detail) : v && typeof v === 'object' && 'extra' in v ? String(v.extra) : detail;
  results.push({ name, ok, extra });
};

// --------------------------------------------------------------- fake yt-dlp
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cgc-media-'));
const fake = path.join(tmp, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const downloadDir = path.join(tmp, 'downloads');
fs.mkdirSync(downloadDir, { recursive: true });

/** What a real YouTube `-J` answer looks like, trimmed to the formats that matter. */
const info = {
  title: 'Lecture 4 — Kinematics',
  duration: 742,
  thumbnail: 'https://i.example/thumb.jpg',
  webpage_url: 'https://www.youtube.com/watch?v=abc123',
  extractor_key: 'Youtube',
  formats: [
    // progressive 720p (audio+video): plays as-is
    { format_id: '22', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 720, fps: 30, filesize: 92_000_000, url: 'https://cdn.example/22.mp4' },
    // progressive 360p
    { format_id: '18', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 360, filesize: 24_000_000, url: 'https://cdn.example/18.mp4' },
    // video-only 1080p — needs muxing
    { format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080, filesize: 180_000_000, url: 'https://cdn.example/137.mp4' },
    // audio only
    { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', format_note: 'medium', abr: 128, filesize: 11_500_000, url: 'https://cdn.example/140.m4a' },
    // storyboard: not a download at all
    { format_id: 'sb0', ext: 'mhtml', vcodec: 'none', acodec: 'none' },
  ],
};

fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
if (has('--version')) { console.log('2026.11.27'); process.exit(0); }
if (has('-U')) { console.log('yt-dlp is up to date (2026.11.27)'); process.exit(0); }
if (has('-J')) {
  if (process.env.FAKE_MEDIA_FAIL) { console.error('ERROR: [youtube] abc123: Video unavailable'); process.exit(1); }
  console.log(${JSON.stringify(JSON.stringify(info))});
  process.exit(0);
}
// A download: emit the machine progress lines, then "write" the file.
const fmt = args[args.indexOf('-f') + 1];
const out = args[args.indexOf('-o') + 1];
if (process.env.FAKE_MEDIA_FAIL && process.env.FAKE_MEDIA_FAIL !== 'resolve') {
  console.error('ERROR: unable to download video data: HTTP Error 403');
  process.exit(1);
}
console.log('[youtube] abc123: Downloading webpage');
console.log('cgc|downloading|1000|4000|4000|250000|12');
console.log('cgc|downloading|4000|4000|4000|250000|0');
console.log('cgc|finished|4000|4000|4000|');
const file = require('node:path').join(require('node:path').dirname(out), 'Lecture 4 [abc123].mp4');
require('node:fs').mkdirSync(require('node:path').dirname(file), { recursive: true });
require('node:fs').writeFileSync(file, 'fake media bytes');
console.log('cgc-done|' + file);
if (process.env.FAKE_PRINT_FMT) console.log('CHOSEN|' + fmt);
`,
  { mode: 0o755 },
);

process.env.CGC_YTDLP = fake;
process.env.CGC_DOWNLOAD_DIR = downloadDir;
// No ffmpeg on PATH for these tests: that is the interesting case (mux fallback).
process.env.PATH = `${tmp}${path.delimiter}${path.dirname(process.execPath)}`;
const media = require('../electron/media.cjs');

// ------------------------------------------------------------ platform logic
check('YouTube URLs are platform URLs', () => isPlatformUrl('https://www.youtube.com/watch?v=abc123') && isYouTube('https://youtu.be/abc123'));
check('short links and shorts count too', () => isPlatformUrl('https://youtube.com/shorts/abc123') && isPlatformUrl('https://www.youtube.com/live/abc123'));
check('Facebook, Instagram, TikTok are covered', () =>
  ['https://www.facebook.com/watch/?v=1', 'https://www.instagram.com/reel/x/', 'https://www.tiktok.com/@u/video/123', 'https://vimeo.com/1'].every((u) => isPlatformUrl(u)),
);
check('a direct file is NOT a platform URL', () => !isPlatformUrl('https://media.cgc.edu.bd/movie.mp4'));
check('the YouTube id is extracted from all four shapes', () =>
  youtubeId('https://www.youtube.com/watch?v=abc123') === 'abc123' &&
  youtubeId('https://youtu.be/abc123?t=4') === 'abc123' &&
  youtubeId('https://www.youtube.com/shorts/abc123') === 'abc123' &&
  youtubeId('https://www.youtube.com/embed/abc123') === 'abc123',
);
check('human sizes and durations are readable', () =>
  humanSize(92_000_000) === '88 MB' && humanSize(3_400_000) === '3.2 MB' && humanDuration(742) === '12:22' && humanDuration(3725) === '1:02:05',
);

// ------------------------------------------------------------- offersFrom()
const offers = offersFrom(info);
check('the merged best-video offer comes first', () => offers[0].muxed === true && offers[0].format === 'bv*+ba/b', offers[0].label);
check('1080p is offered even though YouTube has no progressive 1080p', () =>
  offers.some((o) => o.quality === '1080p'),
);
check('the ready-to-play 720p stream is labelled as such', () => offers.some((o) => /ready to play/.test(o.label) && o.quality === '720p'));
check('video-only streams say they need audio', () => offers.some((o) => o.videoOnly && /add audio/.test(o.label)));
check('audio-only is offered separately', () => offers.some((o) => o.kind === 'audio' && o.format === '140'));
check('storyboards are never offered', () => !offers.some((o) => /sb0|mhtml/.test(o.format || '')), offers.map((o) => o.format).join(','));
check('every offer names a quality and a size', () => offers.every((o) => o.quality && typeof o.size === 'number'));
check('a single-direct-URL site still yields one offer', () => {
  const single = offersFrom({ url: 'https://cdn.example/a.mp4', ext: 'mp4', format_id: 'direct', title: 'x' });
  return single.length === 1 && single[0].format === 'direct';
});

// ------------------------------------------------------------------- probe
const probe = await media.probe();
check('probe finds the extractor and reports its version', () => probe.ytdlp === '2026.11.27' && probe.source === 'CGC_YTDLP', `${probe.source} ${probe.ytdlp}`);
check('probe reports that ffmpeg is missing', () => probe.ffmpeg === false);

// ----------------------------------------------------------------- resolve
const resolved = await media.resolve('https://www.youtube.com/watch?v=abc123');
check('resolve returns the title and formats', () => resolved.ok && resolved.title === 'Lecture 4 — Kinematics' && resolved.formats.length === 5, resolved.title);
check('resolve keeps the extractor name', () => resolved.extractor === 'Youtube', resolved.extractor);

process.env.FAKE_MEDIA_FAIL = 'resolve';
const failed = await media.resolve('https://www.youtube.com/watch?v=abc123');
delete process.env.FAKE_MEDIA_FAIL;
check('a blocked video returns yt-dlp’s own reason, not "fetch failed"', () => !failed.ok && /Video unavailable/.test(failed.error), failed.error);
check('…and a sign-in hint only when it is relevant', () => failed.hint === '', JSON.stringify(failed.hint));

const notInstalled = await (async () => {
  const saved = process.env.CGC_YTDLP;
  const savedPath = process.env.PATH;
  process.env.CGC_YTDLP = path.join(tmp, 'nope'); // forced path that does not exist
  process.env.PATH = path.join(tmp, 'empty-bin'); // …and nothing on PATH either
  const r = await media.probe();
  process.env.CGC_YTDLP = saved;
  process.env.PATH = savedPath;
  return r;
})();
check('a missing extractor is reported as "set up", not as a failure', () => notInstalled.ytdlp === '' && notInstalled.canSetup === true);

// ------------------------------------------------------------------- start
const events = [];
const job = media.start({
  id: 'test-job',
  url: 'https://www.youtube.com/watch?v=abc123',
  format: 'bv*+ba/b',
  title: 'Lecture 4 — Kinematics',
  onEvent: (e) => events.push(e),
});
check('start accepted the job', () => job.ok === true);
check('…and degraded the muxed format because ffmpeg is absent', () => job.format === 'b' && /ffmpeg/.test(job.degraded), job.format);

const final = await job.done;
check('the job finishes successfully', () => final.ok === true, final.path);
check('the file exists in the download folder', () => {
  const p = final.path || '';
  return fs.existsSync(p) && path.dirname(p) === downloadDir;
});
check('progress reached 100 % and then "merging"', () => {
  const pcts = events.filter((e) => e.phase === 'downloading').map((e) => e.percent);
  return pcts.length >= 2 && Math.max(...pcts) === 100 && events.some((e) => e.phase === 'merging');
});
check('a "done" event carries the path', () => events.some((e) => e.phase === 'done' && /Lecture 4/.test(e.path || '')));
check('progress is reported as bytes, not percentages only', () => events.some((e) => e.phase === 'downloading' && e.received === 4000 && e.total === 4000));

// A hard failure mid-download must surface the reason.
process.env.FAKE_MEDIA_FAIL = 'download';
const bad = media.start({ id: 'bad-job', url: 'https://www.youtube.com/watch?v=abc123', format: '18', onEvent: () => {} });
const badFinal = await bad.done;
delete process.env.FAKE_MEDIA_FAIL;
check('a failed download explains why (403 from the site)', () => !badFinal.ok && /403/.test(badFinal.error), badFinal.error);

// Still 100 parts? The media path must not have reintroduced a cap.
const engine = await import('../src/lib/downloadEngine.js');
check('the engine still allows 100 parts after this change', () => engine.MAX_CONNECTIONS === 100 && engine.clampConnections(100) === 100 && engine.clampConnections(500) === 100);

// ------------------------------------------------------------------ report
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.extra ? ` — ${r.extra}` : ''}`);
const failedCount = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failedCount}/${results.length} checks passed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failedCount ? 1 : 0);
