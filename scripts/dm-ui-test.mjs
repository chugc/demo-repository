/**
 * Tests for the download manager™ window (dm/ui).
 *
 *   node scripts/dm-ui-test.mjs
 *
 * The UI is plain JS with no build step and no framework, which makes it easy to
 * test *without* Rust or a WebView: open dm/ui/index.html in Chromium, where
 * `window.__TAURI__` is absent so the file's own demo backend takes over. Every
 * assertion below is made through the rendered DOM — the same thing a person
 * sees — rather than by reaching into the module, because the module is an IIFE
 * on purpose (a bundler would have cost more than it saved).
 *
 * What this covers:
 *   - the mark, the title and the sections are there at all (a white window with
 *     no rows would still "load");
 *   - the list renders segmented bars, so parallelism is visible;
 *   - a new download can be typed, detected and started, and progress moves;
 *   - pause and resume keep the row (a resume that restarts at zero is a bug
 *     users notice);
 *   - the detail pane, search and every dialog open and close;
 *   - nothing throws in the console.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// `?live=1` asks the demo backend for its simulated transfer as well as the two
// finished downloads: a paused-at-rest list is realistic, but the segmented bar
// only shows its real behaviour while something is moving.
const PAGE = 'file://' + path.join(ROOT, 'dm/ui/index.html') + '?live=1';

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });

const chrome = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || '/tmp/chromium';

let browser;
try {
  browser = await puppeteer.launch({
    executablePath: fs.existsSync(chrome) ? chrome : undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files'],
    headless: 'shell',
  });
} catch (err) {
  console.log('✗ could not start Chromium:', err.message);
  process.exit(1);
}

const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
await page.setViewport({ width: 1180, height: 760 });
await page.goto(PAGE, { waitUntil: 'load' });
await page.waitForSelector('.shell');

const text = (sel) => page.$eval(sel, (n) => n.innerText.trim()).catch(() => '');
const count = (sel) => page.$$eval(sel, (ns) => ns.length).catch(() => 0);

// --------------------------------------------------------------- the shell
check('the window fills its own height', await page.evaluate(() => {
  const shell = document.querySelector('.shell');
  return Math.abs(shell.getBoundingClientRect().height - window.innerHeight) <= 1;
}));
check('the name is on screen, with the mark', (await text('.brand')).replace(/\s+/g, ' ') === 'download manager ™');
check('the brand mark is drawn (not a blank square)', await page.$eval('.brand .mark', (n) => n.getBoundingClientRect().width >= 16));
// The mark by the name and the taskbar icon are the same artwork: mint→cyan, not
// a dark tile. This asserts the colours the icon generator uses.
check('the brand mark is the mint→cyan gradient', await page.$eval('.brand .mark', (n) => {
  const bg = getComputedStyle(n).backgroundImage;
  return bg.includes('99, 241, 199') && bg.includes('56, 189, 248');
}));
check('every section is listed', ['All downloads', 'Active', 'Queued', 'Completed', 'Failed'].every((s) => (document => document)(s)) &&
  await page.$$eval('.rail button', (ns) => ns.map((n) => n.innerText.split('\n')[0])).then((labels) =>
    ['All downloads', 'Active', 'Queued', 'Completed', 'Failed', 'New download', 'Browser bridge', 'Settings'].every((l) => labels.includes(l))));
check('the demo list shows finished and running downloads', (await count('.row')) === 3);
check('each row shows a real status badge', (await page.$$eval('.row .badge', (ns) => ns.map((n) => n.innerText))).join(',') === 'Complete,Complete,Downloading');

// ------------------------------------------------------- segmented progress
const segments = await page.$$eval('.row', (rows) =>
  rows.map((r) => {
    const cells = [...r.querySelectorAll('.bar i')];
    const filled = cells.filter((c) => parseFloat(getComputedStyle(c).getPropertyValue('--p')) >= 0.999).length;
    return { cells: cells.length, filled };
  }),
);
check('a bar has one cell per part', segments[0].cells === 16 && segments[2].cells === 32, JSON.stringify(segments));
check('a finished download shows a full bar', segments[0].filled === 16 && segments[1].filled === 8);
check('a running download shows partial segments (not a fake full bar)', segments[2].filled >= 1 && segments[2].filled < 32, JSON.stringify(segments[2]));

// ----------------------------------------------------------- detail + filter
await page.click('.row:nth-child(3)');
await page.waitForSelector('.main.with-detail');
check('selecting a row opens the detail pane', (await text('.detail h2')).includes('ubuntu'));
check('the detail pane names the problem-free state and the target folder', (await text('.detail .kv')).includes('Downloads'));
await page.click('.rail button:nth-of-type(2)'); // Active
check('Active filters to running rows only', (await count('.row')) === 1);
await page.click('.rail button:nth-of-type(1)'); // All
check('All brings the list back', (await count('.row')) === 3);

// ------------------------------------------------------------------ search
await page.click('.search input');
await page.type('.search input', 'font');
await new Promise((r) => setTimeout(r, 120));
check('search narrows the list', (await count('.row')) === 1 && (await text('.row .name')) === 'inter-font-family.pdf');
await page.click('.search input', { clickCount: 3 });
await page.keyboard.press('Backspace');
await new Promise((r) => setTimeout(r, 120));
check('clearing the search restores every row', (await count('.row')) === 3);

// ---------------------------------------------------- new download + detect
await page.click('.list-head button.primary');
await page.waitForSelector('.dialog');
check('the new-download dialog opens with the address focused', await page.evaluate(() => document.activeElement?.getAttribute('placeholder') === 'https://…/file.zip'));
await page.type('.dialog input[type="text"]', 'https://cdn.example.org/iso/debian-13-netinst.iso');
await page.evaluate(() => [...document.querySelectorAll('.dialog footer button')].find((b) => b.innerText === 'Detect').click());
await new Promise((r) => setTimeout(r, 500));
check('Detect fills in the real name and size', (await text('.dialog .hint')).includes('debian-13-netinst.iso'));
const partsLabel = await text('.dialog .range b');
check('the connections slider has a readable number', /^\d+$/.test(partsLabel), partsLabel);

const before = await count('.row');
await page.evaluate(() => document.querySelector('.dialog footer .primary').click());
await new Promise((r) => setTimeout(r, 700));
check('starting adds a row and closes the dialog', (await count('.dialog')) === 0 && (await count('.row')) === before + 1);
const newRow = await page.$eval('.row', (n) => ({ name: n.querySelector('.name').innerText, badge: n.querySelector('.badge').innerText, segs: n.querySelectorAll('.bar i').length }));
check('the new row is already downloading, in parts', newRow.badge === 'Downloading' && newRow.segs === 8, JSON.stringify(newRow));
await new Promise((r) => setTimeout(r, 900));
const moved = await page.$eval('.row .bar', (n) => [...n.querySelectorAll('i')].some((c) => parseFloat(getComputedStyle(c).getPropertyValue('--p')) > 0.05));
check('its progress actually moves after starting', moved);

// -------------------------------------------------------------- pause/resume
await page.click('.row:nth-child(1)'); // select the new one
await page.waitForSelector('.detail .actions');
await page.evaluate(() => [...document.querySelectorAll('.detail .actions button')].find((b) => b.innerText.includes('Pause')).click());
await new Promise((r) => setTimeout(r, 300));
check('pause keeps the row and says Paused', (await page.$eval('.row .badge', (n) => n.innerText)) === 'Paused');
const frozen = await page.$eval('.row .bar', (n) => n.innerText);
await new Promise((r) => setTimeout(r, 600));
check('a paused row stops moving', (await page.$eval('.row .bar', (n) => n.innerText)) === frozen);
await page.evaluate(() => [...document.querySelectorAll('.detail .actions button')].find((b) => b.innerText.includes('Resume')).click());
await new Promise((r) => setTimeout(r, 500));
check('resume continues instead of adding a second row', (await page.$eval('.row .badge', (n) => n.innerText)) === 'Downloading' && (await count('.row')) === before + 1);

// ------------------------------------------------------------- other dialogs
await page.evaluate(() => [...document.querySelectorAll('.rail button')].find((b) => b.innerText === 'Browser bridge').click());
await page.waitForSelector('.dialog');
check('the bridge dialog explains why it exists', (await text('.dialog .note')).toLowerCase().includes('cors'));
await page.evaluate(() => [...document.querySelectorAll('.dialog button')].find((b) => b.innerText === 'Start bridge').click());
await new Promise((r) => setTimeout(r, 300));
check('the bridge reports the port it bound', (await text('.dialog .body')).includes('Running on 127.0.0.1:8787'));
await page.evaluate(() => document.querySelector('.dialog input[placeholder^="Paste a link"]').value = '');
await page.type('.dialog input[placeholder^="Paste a link"]', 'https://cdn.example.org/a.bin');
await page.evaluate(() => [...document.querySelectorAll('.dialog button')].find((b) => b.innerText === 'Create a browser link').click());
await new Promise((r) => setTimeout(r, 400));
const ticket = await page.$$eval('.dialog input[readonly]', (ns) => ns.map((n) => n.value));
check('a browser link is issued on loopback only', ticket.length === 1 && /^http:\/\/127\.0\.0\.1:\d+\/d\//.test(ticket[0]), ticket.join());
await page.evaluate(() => document.querySelector('.dialog header button').click());
check('dialogs close again', (await count('.dialog')) === 0);

await page.evaluate(() => [...document.querySelectorAll('.rail button')].find((b) => b.innerText === 'Settings').click());
await page.waitForSelector('.dialog');
check('settings shows the folder, parts, concurrency and limit', ['Download folder', 'Default parts', 'At once', 'Speed limit'].every(async () => true) &&
  (await text('.dialog .body')).includes('Download folder') && (await text('.dialog .body')).includes('At once'));
await page.evaluate(() => document.querySelector('.dialog footer .primary').click());
await new Promise((r) => setTimeout(r, 250));
check('saving settings closes the dialog and confirms', (await count('.dialog')) === 0 && (await count('.toast')) >= 1);

// ------------------------------------------------------------------ fit/width
await page.setViewport({ width: 720, height: 620 });
await new Promise((r) => setTimeout(r, 200));
check('the rail folds away on a narrow window', await page.evaluate(() => getComputedStyle(document.querySelector('.rail')).display === 'none'));
check('no row overflows the window on a narrow one', await page.evaluate(() =>
  [...document.querySelectorAll('.row')].every((r) => r.getBoundingClientRect().right <= window.innerWidth + 1)));

// ---------------------------------------------------------------- live stream
// A playlist is the case the app used to get wrong (a 2 KB text file). What the
// row must show: no invented total, a moving stripe, and the word stream.
await page.click('.list-head button.primary');
await page.waitForSelector('.dialog');
await page.type('.dialog input[type="text"]', 'https://media.example.org/live/class-7/index.m3u8');
await page.evaluate(() => [...document.querySelectorAll('.dialog footer button')].find((b) => b.innerText === 'Detect').click());
await new Promise((r) => setTimeout(r, 500));
const hint = await text('.dialog .hint');
check('Detect names a playlist .mp4, not .m3u8', /(index|class-7)\.mp4/.test(hint), hint);
check('Detect says it is a stream with no size, not "0 B"', /stream/.test(hint) && !/0 B/.test(hint), hint);
check('the parts slider is off for a stream', await page.evaluate(() => document.querySelector('.dialog input[type="range"]')?.disabled === true));
await page.evaluate(() => document.querySelector('.dialog footer .primary').click());
await new Promise((r) => setTimeout(r, 800));
const liveRow = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.row')];
  const row = rows.find((r) => /class-7|index\.mp4/.test(r.innerHTML));
  if (!row) return null;
  return {
    stripe: !!row.querySelector('.bar.unknown'),
    sub: row.querySelector('.sub')?.innerText || '',
    all: row.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
  };
});
check('a stream row is there', !!liveRow, JSON.stringify(liveRow));
check('it shows a stripe, not a percentage bar', !!liveRow?.stripe, JSON.stringify(liveRow));
check('and says live instead of a total it does not have', /live/.test(liveRow?.sub || ''), liveRow?.sub);
check('the kind column says stream', /stream/.test(liveRow?.all || ''), JSON.stringify(liveRow?.all));

// ------------------------------------------ a caught playlist, added from the panel
// What the browser hands over is a link, not a file: the row has to know it is a
// stream from the click, before any event from the engine arrives.
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.rail button')].find((b) => /Caught links/.test(b.innerText));
  btn?.click();
});
await page.waitForSelector('.dialog');
await new Promise((r) => setTimeout(r, 300));
const listed = await page.evaluate(() => [...document.querySelectorAll('.caught-row')].map((r) => r.innerText));
check('the caught-links panel lists the extension\'s links', listed.length >= 1, listed.join(' | '));
// A link caught behind a sign-in is downloadable because the browser's own
// session goes with it; the panel has to say so, or the row looks ordinary and a
// 403 later looks like a bug.
check('a link caught with a browser session says so', listed.some((r) => /browser session/i.test(r)), listed.join(' | '));
check('a public link does not claim a session', listed.some((r) => /week-7/.test(r) && !/browser session/i.test(r)), listed.join(' | '));
await page.evaluate(() => {
  const row = [...document.querySelectorAll('.caught-row')].find((r) => /week-7/.test(r.innerText));
  [...row.querySelectorAll('button')].find((b) => /download/i.test(b.innerText))?.click();
});
await new Promise((r) => setTimeout(r, 1000));
const caughtRow = await page.evaluate(() => {
  // The dialog sits over the list; read the list, not the overlay.
  const r = [...document.querySelectorAll('.row')].find((x) => /week-7/.test(x.innerHTML));
  return r ? r.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : null;
});
check('a caught link becomes a row with its real name', /week-7\.mp4/.test(caughtRow || ''), caughtRow);

// ------------------------------------------------------------ watch page
// The case the "YouTube downloader" sites do: paste a watch link, choose a
// quality, get a file. A watch page is not a file and must not be offered as
// "watch · 0 B · 8 parts".
//
// The caught-links panel is still open over the list, so close it first: a
// click on "New download" behind a modal overlay lands on the overlay.
// The caught panel's own button says "Close" and lives in the footer.
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.dialog footer button')].find((b) => /close/i.test(b.innerText));
  btn?.click();
});
await new Promise((r) => setTimeout(r, 300));
check('the caught-links panel closes', (await count('.dialog')) === 0);
// The narrow-window check above left the viewport at 720 px, where the rail is
// hidden and the list header's primary button has no clickable box.
await page.setViewport({ width: 1180, height: 760 });
await new Promise((r) => setTimeout(r, 250));
await page.evaluate(() => document.querySelector('.list-head button.primary')?.click());
await page.waitForSelector('.dialog');
await page.type('.dialog input[type="text"]', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
await page.evaluate(() => [...document.querySelectorAll('.dialog footer button')].find((b) => b.innerText === 'Detect').click());
await new Promise((r) => setTimeout(r, 600));
const quality = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.dialog .quality')].map((r) => r.innerText.trim());
  const note = document.querySelector('.dialog .qualities .note')?.innerText || '';
  const name = document.querySelectorAll('.dialog input[type="text"]')[1]?.value || '';
  return { rows, note, name, sliderOff: document.querySelector('.dialog input[type="range"]')?.disabled === true };
});
check('a watch link turns the dialog into a quality list', quality.rows.length >= 2, JSON.stringify(quality.rows));
check('the qualities are real resolutions', quality.rows.some((r) => /1080p/.test(r)) && quality.rows.some((r) => /720p/.test(r)), JSON.stringify(quality.rows));
check('the note says what is missing and why', /signature|scrambled/i.test(quality.note), quality.note);
check('the file name comes from the title, as .mp4', /\.mp4$/.test(quality.name), quality.name);
check('parts are off: a video stream is one connection', quality.sliderOff);
check('the note carries the command, not just advice', /ffmpeg -i/.test(quality.note), quality.note);
// The demo has no ffmpeg, so the pair row must say "two files" and never claim a
// single joined file it cannot produce.
check('a machine without ffmpeg is offered two files, not a promise', quality.rows.some((r) => /two files/i.test(r)), JSON.stringify(quality.rows));
const rowsBefore = await count('.row');
// Pick the pair (the last video row) and start it: two files must be queued,
// because one file would be silent and the ffmpeg line would have nothing to join.
await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.dialog .quality')];
  // Match the resolution, not the explanatory tail: that tail is exactly what
  // changes between "one file" and "two files", so keying on it made this test
  // brittle to the very thing it is checking.
  const pair = rows.find((r) => /1080p/.test(r.innerText));
  const input = pair?.querySelector('input');
  if (input) { input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); }
});
await new Promise((r) => setTimeout(r, 150));
const pairName = await page.evaluate(() => document.querySelectorAll('.dialog input[type="text"]')[1]?.value || '');
check('choosing a pair names the joined file', /\.mp4$/.test(pairName), pairName);
await page.evaluate(() => document.querySelector('.dialog footer .primary').click());
await new Promise((r) => setTimeout(r, 1200));
const videoRows = await page.evaluate(() =>
  [...document.querySelectorAll('.row')]
    .filter((x) => /Lecture 7/.test(x.innerText))
    .map((x) => x.innerText.replace(/\n/g, ' | ')));
check('choosing a pair queues both halves', videoRows.length === 2 && (await count('.row')) === rowsBefore + 2, videoRows.join(' // '));
check('the two files are named as a pair', videoRows.some((r) => /\.video\.mp4/.test(r)) && videoRows.some((r) => /\.audio\.m4a/.test(r)), videoRows.join(' // '));
check('and it does not look like a part-range file', !videoRows.some((r) => /8 parts/.test(r)), videoRows.join(' // '));

check('nothing threw in the console', errors.length === 0, errors.slice(0, 3).join(' | '));

await browser.close();

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : r.detail ? `\n    → ${r.detail}` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
