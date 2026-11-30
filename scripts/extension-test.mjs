/**
 * Unit tests for the browser extension's media scraping and grouping.
 *
 *   node scripts/extension-test.mjs
 *
 * Runs the real `extension/media.js` against a jsdom page, so the grouping,
 * quality labels and "don't miss the HLS manifest" behaviour are covered without
 * loading the extension into Chrome.
 */
import { JSDOM } from 'jsdom';
import fs from 'node:fs';

const results = [];
const check = (name, value, detail = '') => {
  const ok = value && typeof value === 'object' && 'ok' in value ? !!value.ok : !!value;
  const extra = value && typeof value === 'object' && 'detail' in value ? String(value.detail) : detail;
  results.push({ name, ok, detail: extra });
};

const M = await import('../extension/media.js');

// ---------------------------------------------------------------- units
check('classify knows video', () => M.classify('https://a/x/movie.mp4?t=1')?.kind === 'video');
check('classify knows audio', () => M.classify('https://a/x/song.m4a')?.kind === 'audio');
check('classify knows image', () => M.classify('https://a/x/photo.webp')?.kind === 'image');
check('classify rejects html', () => M.classify('https://a/page.html') === null);
check('assetKey drops the signature', () => M.assetKey('https://a/x/movie.mp4?token=abc') === 'https://a/x/movie.mp4');

check('quality comes from the URL', () => ({
  ok: M.qualityOf('https://a/x/movie.1080p.mp4') === '1080p',
  detail: M.qualityOf('https://a/x/movie.1080p.mp4'),
}));
check('4K is recognised', () => M.qualityOf('https://a/x/film-2160p.webm') === '2160p');
check('height attribute is used when the URL has none', () => M.qualityOf('https://a/x/v.mp4', { height: 720 }) === '720p');
check('unknown stays unknown', () => M.qualityOf('https://a/x/v.mp4') === 'unknown');

// ---------------------------------------------------------------- grouping
const grouped = M.groupAssets([
  { url: 'https://a/v/movie.360p.mp4' },
  { url: 'https://a/v/movie.1080p.mp4' },
  { url: 'https://a/v/movie.720p.mp4' },
  { url: 'https://a/v/movie.1080p.mp4?token=zzz' }, // same file, new signature
]);
check('three qualities become one asset', () => ({
  ok: grouped.length === 1 && grouped[0].variants.length === 3,
  detail: `${grouped.length} asset(s), ${grouped[0]?.variants.length} variants`,
}));
check('variants are sorted best first', () => grouped[0].variants.map((v) => v.quality).join(',') === '1080p,720p,360p');
check('best points at the top quality', () => grouped[0].best.quality === '1080p');
check('images and video do not merge', () => {
  const g = M.groupAssets([{ url: 'https://a/m/pic.jpg' }, { url: 'https://a/m/clip.mp4' }]);
  return g.length === 2;
});

// ---------------------------------------------------------------- scraping
const dom = new JSDOM(
  `<!doctype html><html><head><title>Lecture 4</title></head><body>
    <video src="/v/lecture-720p.mp4" poster="/img/poster.jpg"></video>
    <video><source src="/v/lecture-1080p.mp4" label="1080p"><source src="/v/lecture-480p.mp4" label="480p"></video>
    <audio src="/a/lecture-audio.mp3"></audio>
    <img src="/i/slide-1.png" alt="Slide 1">
    <img src="/i/placeholder.png" data-src="/i/slide-2-hi.jpg">
    <img src="/i/slide-3.png" srcset="/i/slide-3-400w.png 400w, /i/slide-3-1200w.png 1200w">
    <div style="background-image: url('/i/hero-banner.png')"></div>
    <iframe src="https://player.example/embed/abc"></iframe>
    <script>/* not media */</script>
  </body></html>`,
  { url: 'https://college.example/watch/4' },
);

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
globalThis.performance = {
  getEntriesByType: () => [
    { name: 'https://cdn.example/stream/master.m3u8', transferSize: 1200 },
    { name: 'https://cdn.example/page/style.css', transferSize: 300 },
  ],
};

const page = M.scrapePage();
const urls = page.hits.map((h) => h.url);
const has = (needle) => urls.some((u) => u.includes(needle));

check('scrape returns the page URL', () => page.pageUrl === 'https://college.example/watch/4');
check('finds <video src>', () => has('/v/lecture-720p.mp4'));
check('finds both <source> qualities', () => has('lecture-1080p.mp4') && has('lecture-480p.mp4'));
check('finds <audio>', () => has('/a/lecture-audio.mp3'));
check('finds lazy data-src images', () => has('/i/slide-2-hi.jpg'));
check('finds srcset images', () => has('/i/slide-3-1200w.png'));
check('finds CSS background images', () => has('/i/hero-banner.png'));
check('finds the HLS manifest from the network log', () => has('master.m3u8'));
check('ignores css and scripts', () => !urls.some((u) => u.endsWith('.css') || u.endsWith('.js')));
check('resolves relative URLs', () => urls.every((u) => u.startsWith('https://') || u.startsWith('blob:')), urls[0]);
check('reports the iframe embeds separately', () => page.frames.some((f) => f.includes('player.example')));
check('does not include data: URIs', () => !urls.some((u) => u.startsWith('data:')));

const assets = M.groupAssets(page.hits.map((h) => ({ ...h, quality: M.qualityOf(h.url, h) })));
const lecture = assets.find((a) => a.name.includes('lecture'));
check('the lecture becomes one card with all qualities', () => ({
  ok: lecture && lecture.variants.length >= 3,
  detail: lecture ? lecture.variants.map((v) => v.quality).join('+') : 'missing',
}));
check('poster is attached to the card', () => lecture?.poster?.includes('poster.jpg'));

// ------------------------------------------------- desktop hand-off agreement
/**
 * The extension posts its hand-off to the app's local agent. That port used to
 * be 8787 in the extension and 8790 in the bridge, so the "desktop app" path
 * could never succeed: the request timed out and the extension silently opened
 * a web page instead. That is exactly what "extension ta kichu kore na" was.
 *
 * Both sides are read from source here, because the failure is invisible at
 * runtime — it looks like a working fallback.
 */
const bgSource = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
const bridgeSource = fs.readFileSync(new URL('./bridge.mjs', import.meta.url), 'utf8');
const appSource = fs.readFileSync(new URL('../src/lib/mediaJobs.js', import.meta.url), 'utf8');
const portOf = (src, re) => (src.match(re) || [])[1];
const extPort = portOf(bgSource, /LOCAL_AGENT\s*=\s*'http:\/\/127\.0\.0\.1:(\d+)'/);
const bridgePort = portOf(bridgeSource, /process\.env\.BRIDGE_PORT\)\s*\|\|\s*(\d+)/);
const appPort = portOf(appSource, /AGENT_PORT\s*=\s*(\d+)/);
check('the extension talks to the same port the bridge listens on', () => extPort === bridgePort && extPort === appPort, `${extPort} / ${bridgePort} / ${appPort}`);
check('the bridge keeps the old port alive for saved configs', () => /LEGACY_PORT\s*=\s*8790/.test(bridgeSource));
check('the extension can actually download a platform page', () => /cgc:download-page/.test(bgSource) && /\/media`/.test(bgSource));
check('the platform button no longer just opens a web page', () =>
  /download-page/.test(fs.readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8')) &&
  !/'Download this video'[\s\S]{0,200}resolve-page/.test(fs.readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8')),
);

for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
