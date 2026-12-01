/**
 * Screenshots for the docs, from the real UI rather than a mock-up.
 *
 *   node scripts/dm-shots.mjs            # → docs/extension-popup.png, docs/caught-links.png
 *
 * The popup is the extension's own HTML/CSS/JS with a stubbed `chrome.*`, because
 * a screenshot taken against a redrawn copy is a screenshot of nothing. The
 * window is `dm/ui/index.html?live=1`, which ships a demo backend exactly for
 * this. Both are then readable in the README without building Rust or installing
 * anything.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH || '/tmp/chromium';

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files'],
});

/** A believable caught list, so the popup is not photographed empty. */
const CAUGHT = [
  { url: 'https://files.cgc.edu.bd/handbook-2026.zip', name: 'handbook-2026.zip', kind: 'archive', size: 18_400_000, pageUrl: 'https://cgc.edu.bd/notice', at: Date.now() - 120_000 },
  { url: 'https://media.cgc.edu.bd/lecture/week-7.mp4', name: 'week-7.mp4', kind: 'video', size: 240_000_000, pageUrl: 'https://cgc.edu.bd/courses', at: Date.now() - 900_000 },
  { url: 'https://cdn.example.org/inter-font.woff2', name: 'inter-font.woff2', kind: 'font', size: 61_000, pageUrl: 'https://cgc.edu.bd/', at: Date.now() - 1_800_000 },
  { url: 'https://files.cgc.edu.bd/results-2026.pdf', name: 'results-2026.pdf', kind: 'document', size: 3_400_000, pageUrl: 'https://cgc.edu.bd/results', at: Date.now() - 3_600_000 },
];

// --------------------------------------------------------------- the popup
{
  const page = await browser.newPage();
  await page.setViewport({ width: 392, height: 620, deviceScaleFactor: 2 });
  await page.evaluateOnNewDocument((caught) => {
    // Just enough of the extension APIs for the popup's own code to run.
    const store = { 'dm.caught': caught, 'dm.settings': { mode: 'app', media: true, minSize: 131072 } };
    window.chrome = {
      storage: {
        local: {
          get: async (keys) => {
            if (typeof keys === 'string') return { [keys]: store[keys] };
            if (Array.isArray(keys)) return Object.fromEntries(keys.map((k) => [k, store[k]]));
            return { ...store };
          },
          set: async (patch) => Object.assign(store, patch),
        },
      },
      runtime: {
        id: 'jmjopbpfmnfidaglpebafdpoojgckcli',
        sendMessage: async (msg) => {
          if (msg?.type === 'dm:state') {
            return {
              ok: true,
              settings: store['dm.settings'],
              list: store['dm.caught'],
              app: { up: true, port: 8787 },
            };
          }
          return { ok: true, list: store['dm.caught'] };
        },
      },
      tabs: { query: async () => [{ id: 1, url: 'https://cgc.edu.bd/notice' }] },
      scripting: { executeScript: async () => [{ result: { urls: [], title: '' } }] },
    };
  }, CAUGHT);
  await page.goto(`file://${ROOT}/dm/extension/popup.html`, { waitUntil: 'load' });
  await new Promise((r) => setTimeout(r, 600));
  const height = await page.evaluate(() => Math.ceil(document.body.scrollHeight));
  await page.setViewport({ width: 392, height, deviceScaleFactor: 2 });
  await new Promise((r) => setTimeout(r, 200));
  await page.screenshot({ path: path.join(ROOT, 'docs/extension-popup.png') });
  console.log('✓ docs/extension-popup.png');
  await page.close();
}

// --------------------------------------------------------- the window's panel
{
  const page = await browser.newPage();
  await page.setViewport({ width: 1080, height: 720, deviceScaleFactor: 2 });
  await page.goto(`file://${ROOT}/dm/ui/index.html?live=1`, { waitUntil: 'load' });
  await new Promise((r) => setTimeout(r, 600));
  const opened = await page.evaluate(() => {
    const button = [...document.querySelectorAll('.rail button')].find((b) => b.textContent.includes('Caught links'));
    if (!button) return false;
    button.click();
    return true;
  });
  await new Promise((r) => setTimeout(r, 700));
  if (!opened) throw new Error('the Caught links button is not in the rail');
  await page.screenshot({ path: path.join(ROOT, 'docs/caught-links.png') });
  console.log('✓ docs/caught-links.png');
  await page.close();
}

await browser.close();
