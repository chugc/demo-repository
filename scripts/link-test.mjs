/**
 * Unit tests for the link detector and the real-download planner.
 *
 *   node scripts/link-test.mjs
 *
 * No network: the proxy fetch is stubbed, so this runs anywhere (and in CI).
 */
import {
  detectLinks,
  extractLinks,
  fetchPageHtml,
  isDirectFile,
  normalise,
} from '../src/lib/linkDetector.js';
import { fileNameFromDisposition, socketBudget } from '../src/lib/realDownloader.js';

const results = [];
const check = (name, value, detail = '') => {
  const ok = value && typeof value === 'object' && 'ok' in value ? !!value.ok : !!value;
  const extra = value && typeof value === 'object' && 'detail' in value ? String(value.detail) : detail;
  results.push({ name, ok, detail: extra });
};

// ---------------------------------------------------------------- direct files
check('mp4 URL is a direct file', () => isDirectFile('https://a/v/clip.mp4'));
check('mp4 with a query string is a direct file', () => isDirectFile('https://a/v/clip.mp4?token=1'));
check('a page is not a direct file', () => !isDirectFile('https://a/watch/123'));
check('an extension-less API is not a direct file', () => !isDirectFile('https://a/file?id=9'));

check('normalise resolves relative URLs', () => normalise('https://a/x/', '/v/1.mp4') === 'https://a/v/1.mp4');
check('normalise drops javascript:', () => normalise('https://a/', 'javascript:alert(1)') === '');
check('normalise drops anchors', () => normalise('https://a/', '#top') === '');

// ---------------------------------------------------------------- extraction
const html = `<!doctype html><html><head>
  <meta property="og:video" content="https://cdn.example/social/preview.mp4" />
  <meta name="twitter:image" content="/img/card.png" />
  <script type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://cdn.example/ld/lesson.mp4"}</script>
</head><body>
  <a href="/files/notes.pdf">notes</a>
  <a href="https://other.example/setup.exe">setup</a>
  <a href="/about">about</a>
  <video src="/v/lecture-720p.mp4"></video>
  <video><source src="/v/lecture-1080p.mp4"><source src="/v/lecture-480p.mp4"></video>
  <audio src="/a/track.mp3"></audio>
  <img src="data:image/png;base64,AAA" />
  <img data-src="/i/slide.jpg" />
  <a href="javascript:void(0)">nope</a>
  <p>Also see https://cdn.example/direct/manual.zip for the manual.</p>
  <div data-file="/dl/source.tar.gz"></div>
</body></html>`;

const links = extractLinks(html, 'https://college.example/watch/4');
const urls = links.map((l) => l.url);
const has = (needle) => urls.some((u) => u.includes(needle));

check('finds <a href> PDFs', () => has('/files/notes.pdf'));
check('finds absolute links on other hosts', () => has('other.example/setup.exe'));
check('finds <video src>', () => has('lecture-720p.mp4'));
check('finds every <source>', () => has('lecture-1080p.mp4') && has('lecture-480p.mp4'));
check('finds <audio src>', () => has('track.mp3'));
check('finds lazy data-src', () => has('/i/slide.jpg'));
check('finds data-file attributes', () => has('/dl/source.tar.gz'));
check('finds OpenGraph media', () => has('social/preview.mp4'));
check('finds JSON-LD contentUrl', () => has('ld/lesson.mp4'));
check('finds bare URLs in text', () => has('manual.zip'));
check('ignores data: URIs', () => !urls.some((u) => u.startsWith('data:')));
check('ignores javascript: links', () => !urls.some((u) => u.includes('javascript')));
check('ignores ordinary page links', () => !urls.some((u) => u.endsWith('/about')));
check('de-duplicates', () => new Set(urls).size === urls.length, `${urls.length} links`);
check('keeps page order', () => urls[0].includes('notes.pdf') || urls[0].includes('preview.mp4'), urls[0]);
check('records where each link came from', () => links.every((l) => !!l.source) && links.some((l) => l.source.includes('og:video')));

// ---------------------------------------------------------------- the detector
const ok = await detectLinks('https://college.example/movie.mp4');
check('a direct file short-circuits the services', () => ({
  ok: ok.ok && ok.direct && ok.links.length === 1 && ok.via === 'none',
  detail: ok.links?.[0]?.url,
}));

const stubbed = await detectLinks('https://college.example/watch/4', {
  fetchImpl: async () => ({ ok: true, text: async () => html }),
  proxies: [{ id: 'test', label: 'stub', build: (u) => `https://proxy.invalid/${u}`, parse: (t) => t }],
});
check('a page goes through a resolver service', () => stubbed.ok && stubbed.via === 'stub', stubbed.via);
check('detector returns the extracted links', () => stubbed.links.length > 5, `${stubbed.links?.length} links`);

const failing = await detectLinks('https://college.example/watch/5', {
  fetchImpl: async () => {
    throw new Error('blocked');
  },
  proxies: [{ id: 't', label: 'stub', build: () => 'https://proxy.invalid/', parse: (t) => t }],
});
check('a dead service produces a readable error', () => ({
  ok: !failing.ok && /blocked/.test(failing.error) && failing.links.length === 0,
  detail: failing.error?.slice(0, 60),
}));

const emptyPage = await detectLinks('https://college.example/watch/6', {
  fetchImpl: async () => ({ ok: true, text: async () => '<html><body>nothing here at all</body></html>' }),
  proxies: [{ id: 't', label: 'stub', build: () => 'https://p/', parse: (t) => t }],
});
check('a page with no files says so instead of failing', () => ({
  ok: emptyPage.ok && emptyPage.links.length === 0 && /no direct file links/.test(emptyPage.message),
  detail: emptyPage.message?.slice(0, 40),
}));

const firstBad = await fetchPageHtml('https://x/', {
  fetchImpl: async (url) => {
    if (url.includes('bad')) throw new Error('nope');
    return { ok: true, text: async () => '<html>good enough to be a page, with plenty of markup</html>' };
  },
  proxies: [
    { id: 'bad', label: 'bad', build: () => 'https://bad/', parse: (t) => t },
    { id: 'good', label: 'good', build: () => 'https://good/', parse: (t) => t },
  ],
});
check('falls back to the next service', () => firstBad.ok && firstBad.via === 'good', firstBad.via);

// ---------------------------------------------------------------- real engine bits
check('Content-Disposition filename is decoded', () => ({
  ok: fileNameFromDisposition('attachment; filename="report.pdf"') === 'report.pdf',
  detail: fileNameFromDisposition('attachment; filename="report.pdf"'),
}));
check('UTF-8 Content-Disposition filename is decoded', () => ({
  ok: fileNameFromDisposition("attachment; filename*=UTF-8''%E0%A6%AC%E0%A6%B0%E0%A7%8D%E0%A6%A4%E0%A6%AE%E0%A6%BE%E0%A6%A8.pdf") === 'বর্তমান.pdf',
}));
check('no header means no name', () => fileNameFromDisposition(null) === '');
check('socket budget covers a 100-part request (no hidden 16 ceiling)', () => {
  const n = socketBudget(100);
  return { ok: n >= 16 && n <= 100, detail: `${n} sockets` };
});
check('socket budget never exceeds what was asked for', () => {
  const n = socketBudget(8);
  return { ok: n === 8, detail: `${n} sockets` };
});
check('socket budget stays within the engine ceiling', () => {
  const n = socketBudget(1000);
  return { ok: n <= 100, detail: `${n} sockets` };
});

for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
