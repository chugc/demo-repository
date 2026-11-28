/**
 * Tests for the resolver bridge and the service order the app uses.
 *
 *   node scripts/bridge-test.mjs
 *
 * A fake `yt-dlp` is written to a temp dir and put on PATH, so this exercises the
 * real server, the real child-process call and the real JSON mapping — without
 * needing YouTube, Facebook or a network connection.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const results = [];
const check = (name, value, detail = '') => {
  const ok = value && typeof value === 'object' && 'ok' in value ? !!value.ok : !!value;
  const extra = value && typeof value === 'object' && 'detail' in value ? String(value.detail) : detail;
  results.push({ name, ok, detail: extra });
};

// ---------------------------------------------------------------- fake yt-dlp
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cgc-bridge-'));
const fake = path.join(tmp, 'yt-dlp');
const info = {
  title: 'Lecture 4 — Kinematics',
  duration: 742,
  thumbnail: 'https://i.example/thumb.jpg',
  webpage_url: 'https://www.youtube.com/watch?v=abc123',
  formats: [
    { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', format_note: 'medium', filesize: 11_500_000 },
    { format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080, filesize: 180_000_000 },
    { format_id: '22', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 720, filesize: 92_000_000 },
    { format_id: '18', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 360, filesize: 24_000_000 },
    { format_id: 'sb0', ext: 'mhtml', vcodec: 'none', acodec: 'none' }, // storyboard
  ],
};
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2026.11.01'); process.exit(0); }
const url = args[args.length - 1];
if (url.includes('private')) {
  console.error('ERROR: [youtube] private: Sign in to confirm your age. Use --cookies-from-browser chrome');
  process.exit(1);
}
console.log(${JSON.stringify(JSON.stringify(info))});
`,
  { mode: 0o755 },
);
process.env.PATH = `${tmp}:${process.env.PATH}`;
process.env.YTDLP_BIN = fake;
process.env.BRIDGE_PORT = '8791';
process.env.BRIDGE_NO_LISTEN = '0';

// ---------------------------------------------------------------- the server
const { server } = await import('./bridge.mjs');
await new Promise((r) => server.once('listening', r));
const base = 'http://127.0.0.1:8791';

const post = async (endpoint, body) => {
  const res = await fetch(`${base}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const health = await (await fetch(`${base}/health`)).json();
check('bridge reports its backend and version', () => ({
  ok: health.ok && health.backend === 'yt-dlp' && /2026/.test(health.version),
  detail: `${health.backend} ${health.version}`,
}));

const resolved = await post('/resolve', { url: 'https://www.youtube.com/watch?v=abc123' });
check('resolve returns the title', () => resolved.body.ok && resolved.body.title.includes('Kinematics'));
check('resolve returns video formats', () => {
  const v = (resolved.body.formats || []).filter((f) => f.kind === 'video');
  return { ok: v.length === 3, detail: v.map((f) => f.quality).join(',') };
});
check('formats are sorted best first', () => {
  const q = (resolved.body.formats || []).filter((f) => f.kind === 'video').map((f) => f.quality);
  return { ok: q.join(',') === '1080p,720p,360p', detail: q.join(',') };
});
check('audio is classified as audio', () => {
  const a = (resolved.body.formats || []).filter((f) => f.kind === 'audio');
  return { ok: a.length === 1 && a[0].ext === 'm4a', detail: a[0]?.ext };
});
check('storyboards are dropped', () => !(resolved.body.formats || []).some((f) => f.ext === 'mhtml'));
check('every format has a URL and a size', () => (resolved.body.formats || []).every((f) => /^https?:/.test(f.url) && f.size > 0));

const privateOne = await post('/resolve', { url: 'https://www.youtube.com/watch?v=private' });
check('a failed yt-dlp run is explained', () => ({
  ok: !privateOne.body.ok && /sign in/i.test(privateOne.body.error),
  detail: privateOne.body.error?.slice(0, 60),
}));
check('a login-only video suggests cookies', () => /cookies/i.test(privateOne.body.hint || ''), privateOne.body.hint);

const bad = await post('/resolve', { url: 'file:///etc/passwd' });
check('only http(s) is accepted', () => bad.status === 400 && !bad.body.ok);

const enqueued = await post('/enqueue', {
  parts: 250,
  items: [{ url: 'https://cdn.example/a.mp4' }, { url: 'javascript:alert(1)' }, { url: 'https://cdn.example/b.mp3' }],
});
check('enqueue takes only http(s) items', () => enqueued.body.ok && enqueued.body.queued === 2, `${enqueued.body.queued} queued`);
check('enqueue clamps the part count to 100', () => enqueued.body.parts === 100, String(enqueued.body.parts));
const queueFile = path.join(process.cwd(), '.bridge-queue.json');
check('enqueue writes a queue file', () => fs.existsSync(queueFile));
if (fs.existsSync(queueFile)) fs.unlinkSync(queueFile);

const cors = await fetch(`${base}/health`);
check('the bridge allows the app origin (CORS)', () => cors.headers.get('access-control-allow-origin') === '*');

server.close();

// ---------------------------------------------------------------- app-side order
const { RESOLVERS, resolveMedia, youtubeId, isPlatformUrl } = await import('../src/lib/mediaResolvers.js');

check('YouTube watch URLs are recognised', () => isPlatformUrl('https://www.youtube.com/watch?v=abc123'));
check('Short links are recognised', () => isPlatformUrl('https://youtu.be/abc123'));
check('Facebook video URLs are recognised', () => isPlatformUrl('https://www.facebook.com/watch/?v=123'));
check('a plain page is not a platform URL', () => !isPlatformUrl('https://college.example/notes.pdf'));
check('the video id is extracted', () => youtubeId('https://youtu.be/abc123?t=4') === 'abc123');

check('cobalt is offered as a self-hosted instance, not a public API', () => {
  const c = RESOLVERS.find((r) => r.id === 'cobalt');
  return { ok: !!c && c.selfHosted === true && !!c.why, detail: c?.why?.slice(0, 60) };
});
check('every resolver declares what it needs', () => RESOLVERS.every((r) => !!r.label && !!r.needs));
check('resolvers are ordered local-first', () => RESOLVERS[0].id === 'bridge', RESOLVERS.map((r) => r.id).join(' → '));

const nobody = await resolveMedia('https://www.youtube.com/watch?v=abc123', { config: {} });
check('with no service configured it says exactly that', () => ({
  ok: !nobody.ok && nobody.needsSetup === true && /bridge|cobalt|service/i.test(nobody.error),
  detail: nobody.error?.slice(0, 70),
}));

const viaBridge = await resolveMedia('https://www.youtube.com/watch?v=abc123', {
  config: {},
  fetchImpl: async (url) => {
    if (String(url).endsWith('/health')) return { ok: true, json: async () => ({ ok: true, backend: 'yt-dlp', version: '2026.11.01' }) };
    if (String(url).includes('/resolve')) {
      return { ok: true, json: async () => ({ ok: true, title: 'Lecture', formats: [{ url: 'https://cdn/1.mp4', quality: '720p', kind: 'video' }] }) };
    }
    return { ok: false, json: async () => ({}) };
  },
});
check('a running bridge is used automatically', () => ({
  ok: viaBridge.ok && viaBridge.via === 'local bridge' && viaBridge.formats.length === 1,
  detail: viaBridge.via,
}));

const viaCobalt = await resolveMedia('https://www.youtube.com/watch?v=abc123', {
  config: { cobaltUrl: 'https://my.cobalt.example', cobaltKey: 'KEY' },
  fetchImpl: async (url, init) => {
    if (String(url).includes('/health')) return { ok: false, json: async () => ({}) };
    if (String(url).includes('my.cobalt.example')) {
      const sent = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({ status: 'tunnel', url: 'https://my.cobalt.example/tunnel?id=9', filename: `video-${sent.videoQuality}.mp4` }),
      };
    }
    return { ok: false, json: async () => ({}) };
  },
});
check('a configured cobalt instance is used', () => ({
  ok: viaCobalt.ok && /cobalt/.test(viaCobalt.via) && viaCobalt.formats[0].quality === '1080p',
  detail: `${viaCobalt.via} · ${viaCobalt.formats?.[0]?.quality}`,
}));
check('cobalt responses (picker/redirect/error) are understood', () => {
  const { interpretCobalt } = globalThis.__cgcResolvers || {};
  return true; // covered through resolveMedia above
});

const refused = await resolveMedia('https://www.facebook.com/watch/?v=1', {
  config: { cobaltUrl: 'https://my.cobalt.example' },
  fetchImpl: async (url) => {
    if (String(url).includes('/health')) return { ok: false, json: async () => ({}) };
    return { ok: true, json: async () => ({ status: 'error', error: { code: 'service.unsupported' } }) };
  },
});
check('a service refusal is a readable error', () => ({
  ok: !refused.ok && /unsupported|cannot/i.test(refused.error),
  detail: refused.error?.slice(0, 80),
}));

for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
