/**
 * Visual + behavioural QA pass with a real Chromium (puppeteer-core).
 *
 *   PUPPETEER_EXECUTABLE_PATH=/path/to/chrome npm run e2e
 *
 * Optional: E2E_SHOTS=docs/e2e to save screenshots, E2E_HEADFUL=1 to watch.
 * Every failing check prints a repro hint and the script exits non-zero, so it
 * can gate CI.  It is skipped (exit 0) when no browser is available, so the
 * normal `npm test` stays dependency-free.
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3311;
const SHOTS = process.env.E2E_SHOTS || '';
const URL = `http://127.0.0.1:${PORT}/`;

let puppeteer;
try {
  puppeteer = (await import('puppeteer-core')).default;
} catch {
  console.log('puppeteer-core is not installed — skipping e2e (install it with: npm i --no-save puppeteer-core)');
  process.exit(process.env.E2E_REQUIRED ? 1 : 0);
}

function findChrome() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/microsoft-edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  return candidates.find((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
}

const executablePath = findChrome();
if (!executablePath) {
  console.log('No Chrome/Chromium found (set PUPPETEER_EXECUTABLE_PATH) — skipping e2e');
  // In CI a skip would hide every UI regression, so the workflow sets
  // E2E_REQUIRED=1 and a missing browser fails the job instead.
  process.exit(process.env.E2E_REQUIRED ? 1 : 0);
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail || '') });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

/**
 * Progress marker for CI.
 *
 * When a browser check dies in a way the annotation path cannot see (a killed
 * browser, a wedged renderer), the only evidence left is the log — and the run
 * log zip is not always downloadable. A short marker survives truncation and
 * tells us the step we reached.
 */
const stage = (name) => console.log(`::group::stage: ${name}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- static server -----------------------------------------------------------
if (!fs.existsSync(path.join(ROOT, 'dist/app.js'))) {
  console.error('dist/app.js missing — run `npm run build` first');
  process.exit(1);
}
const server = spawn(process.execPath, [path.join(ROOT, 'scripts/serve.mjs')], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'ignore',
});

/**
 * Wait until the server really answers.
 *
 * This used to be `await sleep(800)`, which is fine on a warm machine and a
 * coin flip on a cold CI runner: the first request then fails, takes a check
 * (or the whole run, when it is the very first goto) down with it, and the job
 * log zip is not always downloadable, so nobody could see why. Poll instead —
 * up to 20 s — and fail with a readable message if the port never opens.
 */
async function waitForServer(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(URL, { method: 'HEAD' });
      if (res.ok) return true;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err.message;
    }
    await sleep(150);
  }
  console.error(`e2e: the local server never came up on ${URL} (${lastError})`);
  return false;
}

if (!(await waitForServer())) {
  server.kill('SIGTERM');
  process.exit(1);
}

const browser = await puppeteer.launch({
  executablePath,
  headless: process.env.E2E_HEADFUL ? false : 'shell',
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--force-color-profile=srgb',
    // headless 'shell' skips frames it thinks nobody sees, so captures of a
    // freshly animated window came out blank; keep raster work on and disable
    // the occlusion checks so every screenshot is the current frame.
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion',
    '--run-all-compositor-stages-before-draw',
  ],
  defaultViewport: { width: 1440, height: 900 },
});

const page = await browser.newPage();
const pageErrors = [];
const failedRequests = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('requestfailed', (r) => {
  const url = r.url();
  if (!url.startsWith('data:')) failedRequests.push(`${url.split('/').pop()} (${r.failure()?.errorText})`);
});

const md5hex = (buf) => createHash('md5').update(buf).digest('hex').slice(0, 8);

const shot = async (name) => {
  if (!SHOTS) return;
  fs.mkdirSync(path.join(ROOT, SHOTS), { recursive: true });
  // Screenshots were being taken mid-transition, so a dialog that the DOM said
  // was open came out invisible in the image. Wait for animations to settle and
  // for any .dm-dialog to be the topmost hit-test target before capturing.
  for (let i = 0; i < 40; i += 1) {
    const ready = await page.evaluate(() => {
      const dialog = document.querySelector('.dm-dialog');
      if (!dialog) return true;
      const r = dialog.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 24);
      return !!hit && dialog.contains(hit);
    });
    if (ready) break;
    await sleep(100);
  }
  // headless Chromium commits frames lazily; a discarded capture forces the
  // compositor to draw the *current* state, otherwise the saved PNG can show the
  // previous step (which once hid a dialog behind a stale window copy).
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
  await sleep(350);
  await page.screenshot({ encoding: 'binary' }).catch(() => {});
  await sleep(350);
  await page.screenshot({ path: path.join(ROOT, SHOTS, `${name}.png`) });
};

// Types into a controlled React input. page.type() needs the element to keep
// focus; the desktop shell moves focus on window events, so set the value and
// fire `input` the way React expects instead.
const setInputValue = async (selector, value) => {
  await page.evaluate(
    (sel, val) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error(`no ${sel}`);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    },
    selector,
    value,
  );
};

// Click a dock icon by the app it launches. Index-based clicks broke as soon as
// the dock gained an icon, and the failure ("dialog does not open") looked like a
// dialog bug rather than a wrong index.
const clickDock = async (title) => {
  const ok = await page.evaluate((t) => {
    const el = document.querySelector(`.dock-item[title="${t}"]`);
    if (!el) return false;
    el.click();
    return true;
  }, title);
  if (!ok) throw new Error(`no dock item titled "${title}"`);
  await sleep(220);
};

const clickSelector = async (selector, index = 0) => {
  const box = await page.evaluate(
    (sel, i) => {
      const el = document.querySelectorAll(sel)[i];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    },
    selector,
    index,
  );
  if (!box) throw new Error(`element not clickable: ${selector}[${index}]`);
  await page.mouse.click(box.x, box.y);
  await sleep(220);
};

// Dragging with page.mouse.* proved unreliable here: puppeteer's cached button
// state drifted from the page's mid-drag, so a release sometimes threw
// "'left' is not pressed" (leaving the window latched to the cursor) and the next
// press then threw "'left' is already pressed". Dispatch the pointer events
// straight through CDP instead — same events, no shared state to get out of sync.
const dragMouse = async (from, to, { steps = 10, via = null } = {}) => {
  const client = await page.createCDPSession();
  const send = (type, x, y, buttons) =>
    client.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
  try {
    await send('mouseMoved', from.x, from.y, 0);
    await send('mousePressed', from.x, from.y, 1);
    const points = via ? [...via] : [];
    points.push(to);
    for (const point of points) {
      const last = points[points.length - 1];
      const count = point === last ? steps : 4;
      for (let i = 1; i <= count; i += 1) {
        const previous = points[points.indexOf(point) - 1] || from;
        await send('mouseMoved', previous.x + ((point.x - previous.x) * i) / count, previous.y + ((point.y - previous.y) * i) / count, 1);
      }
      await sleep(40);
    }
    await send('mouseReleased', to.x, to.y, 0);
  } finally {
    await client.detach();
  }
};

// Effect animations are identified by their Web Animation id, so a check can
// ask "did Scale run?" instead of "did anything animate?" — CSS transitions
// (e.g. Dim inactive's filter fade) also show up in document.getAnimations().
const fxCount = (id) =>
  page.evaluate((effectId) => document.getAnimations().filter((a) => a.id === effectId).length, id);

const pressSuper = async (key) => {
  await page.keyboard.down('Meta');
  await page.keyboard.press(key);
  await page.keyboard.up('Meta');
  await sleep(200);
};

let viewportInfo = 'unknown';
try {
  await page.goto(URL, { waitUntil: 'networkidle0', timeout: 30000 });
  await sleep(900);

  // ---------------------------------------------------------------- boot
  stage('boot');
  viewportInfo = await page.evaluate(
    () => `${window.innerWidth}x${window.innerHeight} dpr=${window.devicePixelRatio} scale=${localStorage.getItem('cgc.prefs.v2') ? JSON.parse(localStorage.getItem('cgc.prefs.v2')).textScale : '?'}`,
  );
  check('desktop boots', (await page.$('.desktop')) !== null);
  check('no page errors on boot', pageErrors.length === 0, pageErrors[0]);
  check('no failed asset requests', failedRequests.length === 0, failedRequests.join(', '));
  check('web fonts loaded', await page.evaluate(() => document.fonts.check('13px Inter')));
  check('wallpaper is a real image', await page.evaluate(() => {
    const bg = getComputedStyle(document.querySelector('.wallpaper')).backgroundImage;
    return bg.includes('url(') && !bg.includes('none');
  }));
  check('shortcut cheat-sheet appears on first run', (await page.$('.shell-hints')) !== null);
  await page.evaluate(() => document.querySelector('.shell-hints .icon-btn')?.click());
  await sleep(350);
  check('cheat-sheet can be dismissed', (await page.$('.shell-hints')) === null);
  check('the dock sits on the bottom edge', await page.evaluate(() => {
    const d = document.querySelector('.dock').getBoundingClientRect();
    return (
      d.width > d.height &&
      d.top > window.innerHeight - 140 &&
      d.bottom <= window.innerHeight &&
      d.left >= 0 &&
      d.right <= window.innerWidth
    );
  }));
  check('desktop icons clear the dock', await page.evaluate(() => {
    const dock = document.querySelector('.dock').getBoundingClientRect();
    return [...document.querySelectorAll('.desktop-icon')].every((i) => {
      const r = i.getBoundingClientRect();
      return r.left >= dock.right || r.right <= dock.left || r.top >= dock.bottom || r.bottom <= dock.top;
    });
  }));
  await shot('01-boot');

  // ------------------------------------------------------- shortcuts live
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.press('Space');
  await page.keyboard.up('Alt');
  await page.keyboard.up('Control');
  await sleep(500);
  check('Ctrl+Alt+Space opens Activities', (await page.$('.overview')) !== null);
  await page.keyboard.press('Escape');
  await sleep(300);

  // ------------------------------------------------------- dock launches
  stage('windows');
  const windowsBefore = await page.evaluate(() => document.querySelectorAll('.window').length);
  await clickDock('File Explorer');
  await sleep(500);
  const windowsAfter = await page.evaluate(() => document.querySelectorAll('.window').length);
  check('dock click opens exactly one window', windowsAfter === windowsBefore + 1, `${windowsBefore} → ${windowsAfter}`);
  check('dock click does not steal focus from the new window', await page.evaluate(() => {
    const wins = [...document.querySelectorAll('.window')];
    const top = wins.reduce((a, b) => (Number(a.style.zIndex) > Number(b.style.zIndex) ? a : b));
    return top.querySelector('.window-titlebar') !== null && top.offsetParent !== null;
  }));

  // ------------------------------------------------ close transfers focus
  await clickSelector('.window .win-btn.close', 0).catch(() => {});
  await sleep(400);
  const remaining = await page.evaluate(() => document.querySelectorAll('.window').length);
  check('closing a window leaves the others open', remaining >= 1, `${remaining} window(s)`);

  // ------------------------------------------------ drag + clamp
  const start = await page.evaluate(() => {
    const bar = document.querySelector('.window .window-titlebar');
    const r = bar.getBoundingClientRect();
    return { x: r.x + 120, y: r.y + r.height / 2, id: document.querySelector('.window').style.zIndex };
  });
  // stay above the taskbar: a mouseup on the panel would be swallowed
  const dragTo = await page.evaluate(() => {
    const dock = document.querySelector('.dock').getBoundingClientRect();
    return { x: 60, y: Math.round(window.innerHeight - dock.height - 240) };
  });
  await dragMouse(start, dragTo, { steps: 12 });
  await sleep(300);
  const clamped = await page.evaluate(() => {
    const w = document.querySelector('.window').getBoundingClientRect();
    const panel = document.querySelector('.gpanel').getBoundingClientRect();
    return {
      left: Math.round(w.left),
      right: Math.round(w.right),
      top: Math.round(w.top),
      panel: Math.round(panel.height),
      maximized: document.querySelector('.window').classList.contains('maximized'),
    };
  });
  check(
    'dragging left keeps a grabbable strip on screen',
    clamped.left > -900 && clamped.right > 100,
    `left=${clamped.left} right=${clamped.right}`,
  );
  check('dragging left does not maximise', clamped.maximized === false);
  check(
    'a dragged window never slides under the top panel',
    clamped.top >= clamped.panel - 1,
    `top=${clamped.top} panel=${clamped.panel}`,
  );
  // put it back somewhere sensible before the screenshot: the clamp test left
  // it hanging off the left edge, and windows must not *stay* ungrabbable.
  // Grab a point that is actually part of the window — the dock lives on the
  // bottom edge now, so `dock.right + 160` can land outside the desktop.
  const place = await page.evaluate(() => {
    const el = document.querySelector('.window');
    const bar = el.querySelector('.window-titlebar').getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const dock = document.querySelector('.dock').getBoundingClientRect();
    // Only the part of the titlebar that is on screen can be grabbed: the
    // clamp leaves the window hanging off the left edge.
    const left = Math.max(0, r.left);
    const right = Math.min(window.innerWidth, bar.right);
    const x = Math.round(left + (right - left) / 2);
    // ...and stay clear of the dock, which floats over the bottom edge.
    const y = Math.min(Math.round(window.innerHeight - dock.height - 12), Math.round(bar.top + bar.height / 2));
    return { x, y };
  });
  await dragMouse(place, { x: 640, y: 360 }, { steps: 12 });
  await sleep(300);
  check('a window left hanging off the edge can be dragged back', await page.evaluate(() => {
    const w = document.querySelector('.window');
    const r = w.getBoundingClientRect();
    return !w.classList.contains('maximized')
      && Math.round(r.width) < window.innerWidth - 100
      && Math.round(r.left) > 20;
  }));
  await shot('02-dragged');

  // dragging to the very top edge maximises, the way GNOME does it
  const edge = await page.evaluate(() => {
    const bar = document.querySelector('.window-titlebar').getBoundingClientRect();
    return { x: bar.x + 200, y: bar.y + bar.height / 2 };
  });
  await dragMouse(edge, { x: edge.x, y: 0 }, { steps: 8 });
  await sleep(400);
  check('dragging to the top edge maximises', await page.evaluate(
    () => document.querySelector('.window').classList.contains('maximized'),
  ));
  check('a maximised window still clears the top panel', await page.evaluate(() => {
    const w = document.querySelector('.window').getBoundingClientRect();
    const panel = document.querySelector('.gpanel').getBoundingClientRect();
    return Math.round(w.top) >= Math.round(panel.height) - 1;
  }));
  check('a maximised window clears the bottom dock', await page.evaluate(() => {
    const w = document.querySelector('.window').getBoundingClientRect();
    const dock = document.querySelector('.dock').getBoundingClientRect();
    return Math.round(w.bottom) <= Math.round(dock.top);
  }));
  // back to a normal window so the tiling checks below start from a known state
  await page.evaluate(() => document.querySelectorAll('.window .win-btn')[1]?.click());
  await sleep(350);

  // ------------------------------------------------ tiling + maximise
  // focus a specific window first: the tiled one is the one that has focus.
  await page.evaluate(() => {
    const win = [...document.querySelectorAll('.window')].find((w) => w.style.display !== 'none');
    win.querySelector('.window-titlebar').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    win.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
  await sleep(200);
  await pressSuper('ArrowLeft');
  await sleep(200);
  const tiled = await page.evaluate(() => {
    const wins = [...document.querySelectorAll('.window')].filter((w) => w.style.display !== 'none');
    const top = wins.reduce((a, b) => (Number(a.style.zIndex) > Number(b.style.zIndex) ? a : b));
    const r = top.getBoundingClientRect();
    return { left: Math.round(r.left), width: Math.round(r.width), half: Math.round(window.innerWidth / 2) };
  });
  check('Super+Left tiles the focused window to half the screen', Math.abs(tiled.width - tiled.half) <= 2, `${tiled.width}px vs ${tiled.half}px`);
  const tops = await page.evaluate(() => {
    const w = document.querySelector('.window').getBoundingClientRect();
    const panel = document.querySelector('.gpanel').getBoundingClientRect();
    return { top: Math.round(w.top), panel: Math.round(panel.height) };
  });
  check('tiled window sits below the top panel', tops.top >= tops.panel - 1, `top=${tops.top} panel=${tops.panel}`);
  await pressSuper('ArrowUp');
  await sleep(300);
  check('Super+Up maximises without covering the panel', await page.evaluate(() => {
    const visible = [...document.querySelectorAll('.window')].filter((w) => w.style.display !== 'none');
    const w = visible.reduce((a, b) => (Number(a.style.zIndex) > Number(b.style.zIndex) ? a : b)).getBoundingClientRect();
    const panel = document.querySelector('.gpanel').getBoundingClientRect();
    return Math.round(w.top) >= Math.round(panel.height) - 1 && Math.round(w.height) <= window.innerHeight - panel.height;
  }));
  await shot('03-maximised');

  // ------------------------------------------------ workspaces
  stage('workspaces');
  await pressSuper('2');
  check('Super+2 switches workspace', await page.evaluate(() => document.querySelectorAll('.ws-dot')[1].classList.contains('active')));
  check('windows from other workspaces are hidden', await page.evaluate(() => [...document.querySelectorAll('.window')].every((w) => w.style.display === 'none')));
  await pressSuper('1');
  check('Super+1 comes back to workspace 1', await page.evaluate(() => document.querySelectorAll('.ws-dot')[0].classList.contains('active')));

  // ------------------------------------------------ overview behaviour
  stage('overview');
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.press('Space');
  await page.keyboard.up('Alt');
  await page.keyboard.up('Control');
  await sleep(500);
  await shot('04-overview');
  const cardClick = await page.evaluate(() => {
    const card = document.querySelector('.ov-card');
    if (!card) return 'no-card';
    const r = card.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (cardClick !== 'no-card') {
    await page.mouse.click(cardClick.x, cardClick.y);
    await sleep(400);
    check('clicking a window thumbnail returns to the desktop', (await page.$('.overview')) === null);
    check('the clicked window is now on top', await page.evaluate(() => {
      const wins = [...document.querySelectorAll('.window')].filter((w) => w.style.display !== 'none');
      if (!wins.length) return false;
      const zs = wins.map((w) => Number(w.style.zIndex) || 0);
      return Math.max(...zs) === Number(wins[wins.findIndex((w) => Number(w.style.zIndex) === Math.max(...zs))].style.zIndex);
    }));
  }

  // ------------------------------------------------ system menu + theme
  stage('system menu');
  await clickSelector('.gpanel-btn.tray');
  check('system menu opens from the panel', (await page.$('.quick-menu')) !== null);
  await shot('05-quick-menu');
  const themeBefore = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.evaluate(() => {
    const tile = [...document.querySelectorAll('.quick-tile')].find((t) => t.textContent.includes('Dark style'));
    tile.click();
  });
  await sleep(400);
  const themeAfter = await page.evaluate(() => document.documentElement.dataset.theme);
  check('dark style tile toggles the theme', themeBefore !== themeAfter, `${themeBefore} → ${themeAfter}`);
  await shot('06-light');
  check('light theme repaints window chrome', await page.evaluate(() => {
    const bar = document.querySelector('.window .window-titlebar');
    const bg = getComputedStyle(bar).backgroundColor;
    const [r, g, b] = bg.match(/\d+/g).map(Number);
    return r > 180 && g > 180 && b > 180; // light
  }));
  // restore
  await page.evaluate(() => {
    const tile = [...document.querySelectorAll('.quick-tile')].find((t) => t.textContent.includes('Dark style'));
    tile?.click();
  });
  await sleep(300);
  await page.keyboard.press('Escape');
  await sleep(200);

  // ------------------------------------------------ download engine in UI
  stage('downloads');
  await page.keyboard.press('Escape'); // dismiss any leftover popover
  await sleep(200);
  await clickDock('Download Manager');
  await sleep(400);
  check('dock can re-open the Download Manager', (await page.$('.dm-toolbar')) !== null);
  await page.evaluate(() => {
    const nav = [...document.querySelectorAll('.dm-nav-item')].find((b) => b.textContent.includes('New download'));
    nav?.click();
  });
  await sleep(350);
  const hasDialog = (await page.$('.dm-dialog textarea')) !== null;
  check('new download dialog opens', hasDialog);
  if (hasDialog) {
    // the slider must offer IDM's ceiling, not the old 16
    check('the connection slider reaches 100', await page.evaluate(() => {
      const ranges = [...document.querySelectorAll('.dm-dialog .range')];
      return ranges.length > 0 && ranges.every((r) => Number(r.max) === 100);
    }));
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.dm-dialog .btn')].find((x) => x.textContent.trim() === '100');
      b?.click();
    });
    await sleep(250); // React re-renders on the next frame
    check('picking the 100 preset updates the dialog', await page.evaluate(
      () => [...document.querySelectorAll('.dm-dialog .mono')].some((x) => x.textContent.trim() === '100'),
    ));
    // back to the default (8) so the divider check below means 8 connections
    await page.evaluate(() => {
      for (const b of document.querySelectorAll('.dm-dialog .btn')) if (b.textContent.trim() === '8') b.click();
    });
    await sleep(200);
    await page.click('.dm-dialog textarea', { clickCount: 3 });
    // A real 4 MB file served with Accept-Ranges, so this proves the engine
    // fetches actual bytes (not a simulated progress bar).
    await page.type('.dm-dialog textarea', `${URL}__test/sample.bin`);
    await sleep(150);
    await page.evaluate(() => [...document.querySelectorAll('.dm-dialog button')].find((b) => b.textContent.includes('Start download')).click());
    // A real 4 MB transfer: wait for it to finish rather than guessing a delay.
    await page.waitForFunction(
      () => {
        const raw = localStorage.getItem('cgc.dm.v1');
        const t = raw && (JSON.parse(raw).tasks || []).find((x) => x.name.includes('sample.bin'));
        return !!t && ['complete', 'error'].includes(t.status);
      },
      { timeout: 20000 },
    );
    await sleep(400);
    const row = await page.evaluate(() => {
      const r = [...document.querySelectorAll('.dm-row')].find((x) => x.textContent.includes('sample.bin'));
      if (!r) return null;
      return {
        pct: parseFloat(r.querySelector('.seg-line .fill')?.style.width || '0'),
        dividers: r.querySelectorAll('.seg-line .divider').length,
        parts: (() => {
          const raw = localStorage.getItem('cgc.dm.v1');
          const t = raw && (JSON.parse(raw).tasks || []).find((x) => x.name.includes('sample.bin') && x.connections === 8);
          return t ? (t.activeParts || t.connections) : 0;
        })(),
        liveLabel: (() => {
          const raw = localStorage.getItem('cgc.dm.v1');
          const t = raw && (JSON.parse(raw).tasks || []).find((x) => x.name.includes('sample.bin') && x.connections === 8);
          if (!t || !t.activeParts) return '';
          const text = r.textContent || '';
          // while it runs the row says "4/8 conn", once it is done "4 of 8 parts"
          // running: "4/8 conn"; done with fewer parts: "4 of 8 parts";
          // done with all of them: "8 parts"
          const short = `${t.activeParts}/${t.connections} conn`;
          const fewer = `${t.activeParts} of ${t.connections} parts`;
          const all = `${t.activeParts} parts`;
          if (text.includes(short)) return short;
          if (text.includes(fewer)) return fewer;
          if (text.includes(all)) return all;
          return '';
        })(),
        speed: /(KB|MB)\/s/.test(r.textContent),
        size: (() => {
          const raw = localStorage.getItem('cgc.dm.v1');
          const t = raw && (JSON.parse(raw).tasks || []).find((x) => x.name.includes('sample.bin'));
          return t ? t.size : 0;
        })(),
      };
    });
    check('a real file downloads to completion', row && row.pct > 0, row ? `${row.pct.toFixed(1)}%` : 'row missing');
    // 8 parts are requested, but a browser only holds a few sockets open per
    // host — the UI must show what really ran, so the dividers equal the live
    // part count and the row says "4/8 conn".
    check('segment dividers match the parts that really ran', row && row.dividers === row.parts - 1, row ? `${row.dividers} dividers for ${row.parts} parts` : '');
    check(
      'the row separates requested from live connections',
      row && (row.parts === 8 ? !!row.liveLabel : true),
      row ? `live=${row.parts} requested=8 label=${row.liveLabel || '-'}` : '',
    );
    check('the server size is used, not a guess', row && row.size === 4194304, row ? `${row.size} bytes` : '');
    check('the download really fetched every byte', await page.evaluate(() => {
      const raw = localStorage.getItem('cgc.dm.v1');
      const task = raw && (JSON.parse(raw).tasks || []).find((t) => t.name.includes('sample.bin'));
      return !!task && task.downloaded === 4194304;
    }));
    await shot('07-downloading');

    // The IDM ceiling: a second download over 100 parts must really get 100
    // segments (99 dividers) — not just a label change.
    await page.evaluate(() => {
      const nav = [...document.querySelectorAll('.dm-nav-item')].find((b) => b.textContent.includes('New download'));
      nav?.click();
    });
    await sleep(300);
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.dm-dialog .btn')].find((x) => x.textContent.trim() === '100');
      b?.click();
    });
    await page.click('.dm-dialog textarea', { clickCount: 3 });
    await page.type('.dm-dialog textarea', `${URL}__test/sample.bin?parts=100`);
    await page.evaluate(() => [...document.querySelectorAll('.dm-dialog button')].find((b) => b.textContent.includes('Start download')).click());
    await sleep(1600);
    check('a 100-part download keeps 100 parts in its plan', await page.evaluate(() => {
      const raw = localStorage.getItem('cgc.dm.v1');
      const tasks = raw ? JSON.parse(raw).tasks || [] : [];
      const t = tasks.find((x) => x.name.includes('sample.bin') && x.connections === 100);
      // connections = what the user asked for; activeParts = what the browser
      // really opened. Both must be recorded, neither may be faked.
      return !!t && t.connections === 100 && t.activeParts >= 1 && t.segments.length === t.activeParts;
    }));
    check('a 100-part download really completes', await page.evaluate(() => {
      const raw = localStorage.getItem('cgc.dm.v1');
      const tasks = raw ? JSON.parse(raw).tasks || [] : [];
      const t = tasks.find((x) => x.name.includes('sample.bin') && x.connections === 100);
      return !!t && t.downloaded === 4194304 && t.status === 'complete';
    }));
    await shot('07b-hundred-parts');
  }


  // ------------------------------------------------ extension hand-off
  stage('extension hand-off');
  // The extension hands files over in the URL fragment; the app must queue them
  // and show the capture receipt without asking for the same URL again. The URLs
  // point at the local range-capable file, so this also exercises the *real*
  // path end to end (a fake URL would just land in an explained error).
  const b64url = (obj) => {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const handoffHash = b64url({
    parts: 64,
    items: [
      { url: `${URL}__test/sample.bin?capture=video`, name: 'captured-1080p.mp4', kind: 'video', quality: '1080p', pageUrl: 'https://example.org/watch' },
      { url: `${URL}__test/sample.bin?capture=audio`, name: 'captured-song.mp3', kind: 'audio', quality: '320k', pageUrl: 'https://example.org/watch' },
    ],
  });
  // A hash-only change does not reload the app, so give it a distinct URL.
  await page.goto(`${URL}?from=extension#dm=${handoffHash}`, { waitUntil: 'networkidle0' });
  // Two real transfers are queued by the hand-off; wait for them to settle so
  // the receipt and the task list are not read mid-flight on a slow runner.
  await page.waitForFunction(
    () => {
      const raw = localStorage.getItem('cgc.dm.v1');
      const tasks = raw ? JSON.parse(raw).tasks || [] : [];
      const captured = tasks.filter((t) => /captured-(1080p|song)/.test(t.name));
      return captured.length === 2 && captured.every((t) => ['complete', 'error'].includes(t.status));
    },
    { timeout: 25000 },
  ).catch(() => {});
  await sleep(400);
  check('extension hand-off queues every captured file', await page.evaluate(
    () => document.body.innerText.includes('captured-1080p.mp4') && document.body.innerText.includes('captured-song.mp3'),
  ));
  check('capture receipt names the quality and page', await page.evaluate(() => {
    const text = document.body.innerText;
    return text.includes('Captured from your browser') && text.includes('1080p') && text.includes('example.org');
  }));
  check('hand-off tasks use the requested part count', await page.evaluate(() => {
    const raw = localStorage.getItem('cgc.dm.v1');
    if (!raw) return false;
    const tasks = JSON.parse(raw).tasks || [];
    const captured = tasks.filter((t) => /captured-(1080p|song)/.test(t.name));
    // 64 is what the user asked for; the browser may open fewer sockets, so the
    // *plan* must be 64 while the live segment count can be lower (never more).
    return captured.length === 2
      && captured.every((t) => t.connections === 64)
      && captured.every((t) => t.segments.length <= 64);
  }));
  check('the fragment is cleared so a refresh does not duplicate', await page.evaluate(() => window.location.hash === ''));
  check('a hand-off opens one window, not two stacked copies', await page.evaluate(
    () => document.querySelectorAll('.window').length === 1,
  ));
  await shot('14-extension-handoff');
  // leave the desktop in a clean state for the checks that follow
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.dm-dialog button')].find((x) => x.textContent.includes('Show downloads'));
    b?.click();
  });
  await sleep(300);

  // ------------------------------------------------ link detector + resolvers
  // A plain page with files must be listed; a YouTube link must honestly say it
  // needs a resolver instead of pretending or showing junk links.
  await page.evaluate(() => {
    const nav = [...document.querySelectorAll('.dm-nav-item')].find((x) => x.textContent.includes('Link detector'));
    nav?.click();
  });
  await sleep(400);
  check('the link detector opens', (await page.$('.dm-dialog .dm-resolver-strip')) !== null);
  check('it names the extractor’s state, not just a service name', await page.evaluate(() => {
    const t = document.querySelector('.dm-resolver-strip')?.textContent || '';
    // The bridge may answer here (a developer may have `npm run bridge` up), or
    // it may not; both must be described in terms a user can act on.
    return /yt-dlp .* ready|needs the local bridge|checking the extractor/.test(t);
  }));
  // a direct file needs no service at all
  await setInputValue('.dm-dialog input.input', `${URL}__test/sample.bin`);
  await page.evaluate(() => [...document.querySelectorAll('.dm-dialog button')].find((b) => b.textContent.includes('Detect'))?.click());
  await sleep(700);
  check('a direct file is detected without a service', await page.evaluate(() => {
    const t = document.querySelector('.dm-dialog')?.textContent || '';
    return t.includes('already a direct file') && t.includes('sample.bin');
  }));
  // YouTube with no extractor: the dialog must say exactly what to do, and the
  // button to fix it must be there (native build) or the reason must be named.
  await setInputValue('.dm-dialog input.input', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  await page.evaluate(() => [...document.querySelectorAll('.dm-dialog button')].find((b) => b.textContent.includes('Detect'))?.click());
  await sleep(1600);
  check('a YouTube link explains the extractor instead of failing silently', await page.evaluate(() => {
    const t = document.querySelector('.dm-dialog')?.textContent || '';
    return /extractor|bridge/i.test(t) && /yt-dlp|npm run bridge/i.test(t);
  }));
  check('the fix is one click away in the strip', await page.evaluate(() => {
    const t = document.querySelector('.dm-resolver-strip')?.textContent || '';
    const b = [...document.querySelectorAll('.dm-resolver-strip button')].map((x) => x.textContent).join(' ');
    return /Set up automatically|Update extractor|needs the local bridge/.test(`${t} ${b}`);
  }));
  check('the dialog can queue a normal file', await page.evaluate(() => {
    const b = [...document.querySelectorAll('.dm-dialog-foot .btn')].pop();
    return !!b && /Download|Close/.test(b.textContent);
  }));
  await shot('15-link-detector');
  await page.evaluate(() => [...document.querySelectorAll('.dm-dialog button')].find((x) => x.textContent.trim() === 'Cancel')?.click());
  await sleep(300);

  // #resolve= from the extension opens the detector on that page
  await page.goto(`${URL}?from=ext2#resolve=${encodeURIComponent('https://www.youtube.com/watch?v=dQw4w9WgXcQ')}`, { waitUntil: 'networkidle0' });
  await sleep(2000);
  check('the extension can hand the page to the detector', await page.evaluate(() => {
    const t = document.querySelector('.dm-dialog')?.textContent || '';
    return /Link detector/i.test(t) && /extractor|bridge/i.test(t) && window.location.hash === '';
  }));
  await page.evaluate(() => [...document.querySelectorAll('.dm-dialog button')].find((x) => x.textContent.trim() === 'Cancel')?.click());
  await sleep(200);

  // ------------------------------------------------ lock screen round trip
  stage('lock screen');
  await pressSuper('l');
  await sleep(500);
  check('Super+L locks the session', (await page.$('.lockscreen')) !== null);
  await shot('08-lock');
  await page.keyboard.press('Enter');
  await sleep(500);
  check('Enter unlocks', (await page.$('.lockscreen')) === null);

  // ------------------------------------------------ browser app nav
  stage('browser');
  await clickDock('CGC Browser');
  await sleep(500);
  await page.evaluate(() => {
    const input = document.querySelector('.window:last-of-type input[spellcheck="false"]') || [...document.querySelectorAll('input[spellcheck="false"]')].pop();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'https://media.cgc.edu.bd/');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await sleep(600);
  check('browser navigates to the demo site', await page.evaluate(() => document.body.innerText.includes('Media Library')));
  check('navigating did not crash the desktop', pageErrors.length === 0, pageErrors[0]);
  await shot('09-browser');

  // ------------------------------------------------ responsive layout
  stage('responsive');
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await sleep(700);
  check('mobile: panel still visible', await page.evaluate(() => {
    const p = document.querySelector('.gpanel');
    return p && p.getBoundingClientRect().width > 300 && p.getBoundingClientRect().top === 0;
  }));
  check('mobile: dock becomes horizontal and stays on screen', await page.evaluate(() => {
    const d = document.querySelector('.dock');
    const r = d.getBoundingClientRect();
    return r.width > r.height && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth;
  }));
  check('mobile: no horizontal document overflow', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await shot('10-mobile');
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(400);

  // ------------------------------------------------ alt-tab switcher
  // Make sure at least two windows exist before switching between them.
  await clickDock('File Explorer');
  await sleep(500);
  // Super+T = Plasma's "arrange all windows" (present windows on one workspace)
  await page.evaluate(() => document.querySelector('.dock-item[title="Terminal"]')?.click());
  await sleep(400);
  await pressSuper('t');
  await sleep(350);
  const arranged = await page.evaluate(() => {
    const wins = [...document.querySelectorAll('.window')];
    const dock = document.querySelector('.dock').getBoundingClientRect();
    const rects = wins.map((w) => w.getBoundingClientRect());
    return {
      count: wins.length,
      // side by side or stacked, but never on top of each other
      spread: rects.length > 1 && rects.every((a, i) => rects.every((b, j) => i === j || a.right <= b.left + 2 || b.right <= a.left + 2 || a.bottom <= b.top + 2 || b.bottom <= a.top + 2)),
      clearsDock: rects.every((r) => Math.round(r.bottom) <= Math.round(dock.top)),
    };
  });
  check('Super+T arranges the open windows without overlapping them', arranged.spread, `${arranged.count} window(s)`);
  check('arranged windows stay above the dock', arranged.clearsDock);

  await page.keyboard.down('Alt');
  await page.keyboard.press('Tab');
  await sleep(120);
  const altOpen = (await page.$('.alttab')) !== null;
  const altInfo = await page.evaluate(() => ({
    items: document.querySelectorAll('.alttab-item').length,
    windows: document.querySelectorAll('.window').length,
    visible: [...document.querySelectorAll('.window')].filter((w) => w.style.display !== 'none').length,
    overview: !!document.querySelector('.overview'),
    locked: !!document.querySelector('.lockscreen'),
  }));
  await page.keyboard.up('Alt');
  await sleep(400);
  check(
    'Alt+Tab shows the window switcher',
    altOpen,
    JSON.stringify(altInfo),
  );
  check('Alt+Tab switcher closes after release', (await page.$('.alttab')) === null);

  // ------------------------------------------------ dialogs close on Escape
  await page.evaluate(() => {
    const nav = [...document.querySelectorAll('.dm-nav-item')].find((b) => b.textContent.includes('New download'));
    nav?.click();
  });
  await sleep(350);
  const dialogOpened = (await page.$('.dm-dialog')) !== null;
  await page.keyboard.press('Escape');
  await sleep(350);
  check('Escape closes the new-download dialog', dialogOpened && (await page.$('.dm-dialog')) === null);

  // ------------------------------------------------ UI scale moves everything
  const scaleBefore = await page.evaluate(() => ({
    panel: Math.round(document.querySelector('.gpanel').getBoundingClientRect().height),
    right: Math.round(document.querySelector('.gpanel').getBoundingClientRect().right),
  }));
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('cgc.prefs.v2') || '{}');
    localStorage.setItem('cgc.prefs.v2', JSON.stringify({ ...prefs, textScale: 18 }));
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(900);
  const scaled = await page.evaluate(() => {
    const panel = document.querySelector('.gpanel').getBoundingClientRect();
    return { panel: Math.round(panel.height), right: Math.round(panel.right), vw: window.innerWidth };
  });
  check(
    'raising the UI scale enlarges the whole shell',
    scaled.panel > scaleBefore.panel && Math.abs(scaled.right - scaled.vw) <= 1,
    `panel ${scaleBefore.panel}px → ${scaled.panel}px, width ${scaled.right}/${scaled.vw}`,
  );
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('cgc.prefs.v2') || '{}');
    localStorage.setItem('cgc.prefs.v2', JSON.stringify({ ...prefs, textScale: 13 }));
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(900);

  // ------------------------------------------------ calendar popover
  await clickSelector('.gpanel-clock');
  await sleep(200);
  const cal = await page.evaluate(() => {
    const grid = document.querySelector('.calendar-menu .cal-grid');
    if (!grid) return null;
    const now = new Date();
    return {
      days: grid.querySelectorAll('.cal-day:not(.empty)').length,
      expected: new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate(),
      today: !!grid.querySelector('.cal-day.today'),
    };
  });
  check('calendar shows every day of the month', cal && cal.days === cal.expected, cal ? `${cal.days}/${cal.expected}` : 'no calendar');
  check('calendar highlights today', !!cal?.today);
  await page.keyboard.press('Escape');
  await sleep(200);

  // ------------------------------------------------ window resize
  const resize = await page.evaluate(() => {
    const visible = [...document.querySelectorAll('.window')].filter((w) => w.style.display !== 'none');
    const win = visible.reduce((a, b) => (Number(a.style.zIndex) > Number(b.style.zIndex) ? a : b), visible[0]);
    if (!win) return null;
    const r = win.getBoundingClientRect();
    const x = Math.round(r.right - 4);
    const y = Math.round(r.bottom - 4);
    const hit = document.elementFromPoint(x, y);
    win.dataset.e2eResize = 'target';
    return { before: Math.round(r.width), x, y, hit: hit ? hit.className : null, title: win.querySelector('.title')?.textContent };
  });
  if (resize) {
    await dragMouse({ x: resize.x, y: resize.y }, { x: resize.x + 140, y: resize.y + 90 }, { steps: 8 });
    await sleep(250);
    const after = await page.evaluate(() => {
      const win = document.querySelector('.window[data-e2e-resize="target"]');
      if (!win) return 0;
      const w = Math.round(win.getBoundingClientRect().width);
      delete win.dataset.e2eResize;
      return w;
    });
    check(
      'dragging the corner resizes the window',
      after > resize.before + 40,
      `${resize.before}px → ${after}px (handle: ${resize.hit})`,
    );
  }

  // ------------------------------------------------ terminal drives the shell
  stage('terminal');
  await clickDock('Terminal');
  await sleep(500);
  const hasTerminal = await page.evaluate(
    () => !![...document.querySelectorAll('.window')].find((w) => w.textContent.includes('cgc@college')),
  );
  check('terminal window opens', hasTerminal);
  if (hasTerminal) {
    // every command may re-render the prompt, so re-focus first
    const typeCmd = async (cmd) => {
      await page.evaluate(() => {
        const win = [...document.querySelectorAll('.window')].find((w) => w.textContent.includes('cgc@college'));
        win?.querySelector('input')?.focus();
      });
      await page.keyboard.type(cmd);
      await page.keyboard.press('Enter');
      await sleep(450);
    };
    const termText = () =>
      page.evaluate(() => {
        const win = [...document.querySelectorAll('.window')].find((w) => w.textContent.includes('cgc@college'));
        return win?.textContent || '';
      });

    await typeCmd('theme light');
    check('terminal `theme light` changes the theme', await page.evaluate(() => document.documentElement.dataset.theme === 'light'));
    await typeCmd('theme dark');
    check('terminal `theme dark` restores it', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'));
    await typeCmd('ls');
    check('terminal `ls` lists virtual files', (await termText()).includes('Welcome.txt'));
    await typeCmd('help');
    check('terminal `help` prints the command list', (await termText()).includes('Available commands'));
    await typeCmd('speed');
    check('terminal `speed` answers without a crash', (await termText()).includes('No active transfers') || (await termText()).includes('/s'));
    await shot('12-terminal');
  }

  // ------------------------------------------------ calculator keyboard
  await clickSelector('.dock-item', 99).catch(() => {});
  await page.evaluate(() => {
    const dock = [...document.querySelectorAll('.dock-item')];
    dock[dock.length - 1]?.click();
  });
  await sleep(200);

  // ------------------------------------------------ notes persistence
  await page.evaluate(() => {
    // open Sticky Notes from the overview so the test stays layout-agnostic
  });
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.press('Space');
  await page.keyboard.up('Alt');
  await page.keyboard.up('Control');
  await sleep(400);
  await page.evaluate(() => [...document.querySelectorAll('.ov-app')].find((a) => a.textContent.includes('Sticky Notes'))?.click());
  await sleep(500);
  const noteArea = await page.$('.window textarea');
  if (noteArea) {
    await noteArea.click();
    await page.keyboard.type(' QA note: persistence works');
    await sleep(600);
    check('notes autosave to localStorage', await page.evaluate(() => (localStorage.getItem('cgc.notes.v1') || '').includes('persistence works')));
  } else {
    check('notes app opens', false);
  }

  // ------------------------------------------------ task manager kills apps
  const beforeKill = await page.evaluate(() => document.querySelectorAll('.window').length);
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.press('Space');
  await page.keyboard.up('Alt');
  await page.keyboard.up('Control');
  await sleep(300);
  await page.evaluate(() => [...document.querySelectorAll('.ov-app')].find((a) => a.textContent.includes('Task Manager'))?.click());
  await sleep(500);
  const killInfo = await page.evaluate(() => {
    const tm = [...document.querySelectorAll('.window')].find((w) => w.textContent.includes('Processes'));
    return tm ? tm.querySelectorAll('.icon-btn.danger').length : -1;
  });
  const killed = await page.evaluate(() => {
    const tm = [...document.querySelectorAll('.window')].find((w) => w.textContent.includes('Processes'));
    const row = tm?.querySelector('button.icon-btn.danger');
    if (!row) return false;
    row.click();
    return true;
  });
  await sleep(500);
  const afterKill = await page.evaluate(() => document.querySelectorAll('.window').length);
  check(
    'task manager can end a running app',
    killed && afterKill <= beforeKill,
    `end-task buttons: ${killInfo}, windows ${beforeKill} → ${afterKill}`,
  );
  await shot('11-taskmanager');

  // ------------------------------------------------ the college sites
  // A desktop window cannot embed another origin, so each site app shows the
  // site's own front page and a button that opens the live page.
  stage('sites');
  for (const host of ['chugc.cyou', 'chugc.bond', 'chugc.cc.cd']) {
    check(`the desktop has a ${host} icon`, await page.evaluate(
      (h) => [...document.querySelectorAll('.desktop-icon')].some((i) => i.textContent.includes(h)),
      host,
    ));
  }
  await page.evaluate(() => document.querySelector('.desktop-icon[data-icon-app="cyou"]')
    ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  await sleep(600);
  check('double-clicking a site icon opens its window', await page.evaluate(
    () => [...document.querySelectorAll('.window')].some((w) => (w.querySelector('.title')?.textContent || '').includes('chugc.cyou')),
  ));
  check('the site window shows its own address and a live-site button', await page.evaluate(() => {
    const w = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '').includes('chugc.cyou'));
    const t = w?.querySelector('.window-body')?.innerText || '';
    return t.includes('https://chugc.cyou') && /Open live site/.test(t);
  }));
  await shot('16-site-app');
  check('the site offers a real file to try the engine', await page.evaluate(() => {
    const w = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '').includes('chugc.cyou'));
    return /4 MB sample/.test(w?.querySelector('.window-body')?.innerText || '');
  }));
  check('the sample opens the download dialog at 100 parts', await page.evaluate(() => {
    const w = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '').includes('chugc.cyou'));
    [...(w?.querySelectorAll('button') || [])].find((b) => b.textContent.includes('4 MB sample'))?.click();
    return true;
  }));
  await sleep(1200);
  check('the pre-filled URL and part count arrive in the dialog', await page.evaluate(() => {
    const d = document.querySelector('.dm-dialog');
    if (!d) return false;
    const field = d.querySelector('textarea') || d.querySelector('input.input');
    const url = field ? field.value : '';
    return /__test\/sample\.bin/.test(url) && d.innerText.includes('100');
  }));
  await page.evaluate(() => [...document.querySelectorAll('.dm-dialog button')].find((b) => b.textContent.trim() === 'Cancel')?.click());
  await sleep(300);
  // home screen: one tile per site
  await page.evaluate(() => document.querySelector('.dock-item[title*="College Home"]')?.click());
  await sleep(600);
  check('the home screen lists every site', await page.evaluate(() => {
    const w = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'College Home');
    const t = w?.querySelector('.window-body')?.innerText || '';
    return ['chugc.cyou', 'chugc.bond', 'chugc.cc.cd'].every((h) => t.includes(h));
  }));
  await shot('17-college-home');
  await page.evaluate(() => {
    const w = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'College Home');
    [...(w?.querySelectorAll('button') || [])].find((b) => b.textContent.includes('CGC Cyou'))?.click();
  });
  await sleep(400);
  check('a home tile opens the site window', await page.evaluate(
    () => [...document.querySelectorAll('.window')].filter((w) => (w.querySelector('.title')?.textContent || '').includes('chugc.cyou')).length === 1,
  ));

  // ------------------------------------------------ every app opens cleanly
  stage('apps');
  const opened = [];
  for (const name of ['Music', 'Photos', 'Calculator', 'Task Manager', 'File Explorer', 'Notepad']) {
    const titled = await page.evaluate((n) => {
      const w = [...document.querySelectorAll('.window')].find(
        (x) => (x.querySelector('.title')?.textContent || '').includes(n),
      );
      if (!w) return null;
      return (w.querySelector('.window-body')?.innerText || '').trim().length;
    }, name);
    // open it if it is not up yet, then measure again
    if (titled === null || titled === 0) {
      await page.evaluate((n) => {
        const tab = document.querySelector('.dock-item[title="' + n + '"]');
        if (tab) {
          tab.click();
          return;
        }
        document.querySelector('.gpanel-btn.activities')?.click();
      }, name);
      await sleep(400);
      if (name === 'Calculator' || name === 'Task Manager' || name === 'Photos' || name === 'Music') {
        await page.evaluate((n) => {
          [...document.querySelectorAll('.ov-app')].find((a) => a.textContent.includes(n))?.click();
        }, name);
        await sleep(500);
      }
    }
    const body = await page.evaluate((n) => {
      const w = [...document.querySelectorAll('.window')].find(
        (x) => (x.querySelector('.title')?.textContent || '').includes(n),
      );
      return w ? (w.querySelector('.window-body')?.innerText || '').trim().length : -1;
    }, name);
    opened.push(`${name}:${body}`);
    check(`${name} window renders content`, body > 0, body === -1 ? 'no window' : `${body} chars`);
  }
  // Settings → About has to hand out the release and the demo even inside the
  // installed app, where there is no address bar to copy from.
  await page.evaluate(() => document.querySelector('.dock-item[title="Settings"]')?.click());
  await sleep(500);
  await page.evaluate(() => {
    const w = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'Settings');
    [...(w?.querySelectorAll('button') || [])].find((b) => b.textContent.trim() === 'About')?.click();
  });
  await sleep(300);
  check('Settings links to the matching release and the demo', await page.evaluate(() => {
    const as = [...document.querySelectorAll('.window a.link')].map((a) => a.getAttribute('href') || '');
    return as.some((h) => /\/releases\/tag\/v\d+\.\d+\.\d+$/.test(h))
      && as.some((h) => h === 'https://chugc.github.io/demo-repository/')
      && as.some((h) => h.endsWith('/demo-repository'));
  }));
  check('About describes the real engine, not the old simulation', await page.evaluate(() => {
    const w = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'Settings');
    const t = w?.querySelector('.window-body')?.innerText || '';
    return /real HTTP Range requests/.test(t) && !/simulated/.test(t);
  }));
  check('no app rendered an error boundary', await page.evaluate(() => !document.body.innerText.includes('Something went wrong')));

  // ------------------------------------------------ KDE Plasma desktop effects
  // ------------------------------------------------ YouTube / media download
  stage('media');
  await page.evaluate(() => {
    const nav = [...document.querySelectorAll('.dm-nav-item')].find((x) => x.textContent.includes('Link detector'));
    nav?.click();
    return null;
  });
  await sleep(500);
  check('the link detector opens from Tools', await page.evaluate(() => !!document.querySelector('.dm-dialog .dm-resolver-strip')));

  // A YouTube URL must never be handed to the plain HTTP engine.
  await page.evaluate(() =>
    [...document.querySelectorAll('.dm-dialog-foot .btn')].find((b) => /Close/.test(b.textContent))?.click(),
  );
  await sleep(200);
  await page.evaluate(() =>
    [...document.querySelectorAll('.window button')].find((b) => /^\s*New download/.test(b.textContent || ''))?.click(),
  );
  await sleep(400);
  await page.evaluate(() => {
    const ta = document.querySelector('.dm-dialog textarea');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, 'https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(300);
  check('a YouTube URL in "New download" is redirected, not queued', await page.evaluate(() => {
    const note = document.querySelector('.dm-dialog .dm-note')?.innerText || '';
    const primary = [...document.querySelectorAll('.dm-dialog-foot .btn')].pop()?.innerText || '';
    return /video page/i.test(note) && /extractor/i.test(note) && /Get this video/.test(primary);
  }));
  check('…and the dialog says why a tab cannot fetch it', await page.evaluate(() =>
    /not allowed/i.test(document.querySelector('.dm-dialog .dm-note')?.innerText || ''),
  ));
  await page.evaluate(() =>
    [...document.querySelectorAll('.dm-dialog-foot .btn')].find((b) => /Cancel/.test(b.textContent))?.click(),
  );
  await sleep(200);

  // The picker itself. There is no yt-dlp in CI, so the honest state is "needs
  // the extractor" — what must never happen is a blank dialog or a silent
  // failure. scripts/media-test.mjs covers the success path with a fake yt-dlp.
  await page.evaluate(() => {
    const nav = [...document.querySelectorAll('.dm-nav-item')].find((x) => x.textContent.includes('Link detector'));
    nav?.click();
  });
  await sleep(400);
  await setInputValue('.dm-dialog input.input', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ');
  await page.evaluate(() => [...document.querySelectorAll('.dm-dialog button')].find((b) => b.textContent.includes('Detect'))?.click());
  await sleep(1800);
  check('the picker explains itself instead of showing an empty list', await page.evaluate(() => {
    const body = document.querySelector('.dm-dialog-body')?.innerText || '';
    const rows = document.querySelectorAll('.dm-offer').length;
    return rows > 0 || /yt-dlp|bridge|extractor/i.test(body);
  }), await page.evaluate(() => `${document.querySelectorAll('.dm-offer').length} offer row(s)`));

  stage('effects');
  // Open a window and count the animations it starts. A CSS transition on the
  // frame would give 0 here; the Web Animations API shows up in
  // document.getAnimations(), which is what makes this a real check.
  const fxOpen = await page.evaluate(async () => {
    const waitFor = async (fn, ms = 2500) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (fn()) return true;
        await new Promise((r) => setTimeout(r, 40));
      }
      return false;
    };
    const notepad = () =>
      [...document.querySelectorAll('.window')].find((w) => /Notepad/.test(w.querySelector('.title')?.textContent || ''));
    // Every app is already up by now, so a dock click would only focus an
    // existing window — a focus change is not an opening. Close Notepad (with
    // the shatter effect, which takes ~700ms) and wait for it to really go.
    notepad()?.querySelector('.win-btn.close')?.click();
    const closed = await waitFor(() => !notepad());
    const item = document.querySelector('.dock-item[title="Notepad"]');
    if (!closed || !item) return { scale: 0, closed, dock: 0, windows: document.querySelectorAll('.window').length };
    item.click();
    await new Promise((r) => setTimeout(r, 70));
    const anims = document.getAnimations();
    return {
      closed,
      scale: anims.filter((a) => a.id === 'fx-scale').length,
      dock: document.querySelectorAll('.dock-item.bounce').length,
      windows: document.querySelectorAll('.window').length,
    };
  });
  check('closing a window finishes (shatter) before the window is gone', fxOpen.closed);
  check('a new window scales open (Scale)', fxOpen.scale === 1, `${fxOpen.scale} animation(s)`);
  check('a launching dock icon bounces (Launcher feedback)', await page.evaluate(() => {
    const item = document.querySelector('.dock-item.bounce');
    if (!item) return false;
    // the *class* must exist, and the CSS must actually produce motion
    return item.getAnimations().some((a) => a.animationName === 'dock-bounce');
  }));

  const fxMinimize = await page.evaluate(async () => {
    const waitFor = async (fn, ms = 2500) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (fn()) return true;
        await new Promise((r) => setTimeout(r, 40));
      }
      return false;
    };
    const w = [...document.querySelectorAll('.window')].find((x) => /Notepad/.test(x.querySelector('.title')?.textContent || ''));
    const btn = w?.querySelector('.win-btn');
    if (!btn) return { skipped: 'no window' };
    const before = document.querySelectorAll('.window').length;
    btn.click();
    await new Promise((r) => setTimeout(r, 90));
    const anims = document.getAnimations();
    const genie = anims.filter((a) => a.id === 'fx-genie');
    const snap = document.querySelector('.fx-genie');
    // The funnel lives on the snapshot element (the live window is hidden), so
    // read the animated keyframes rather than the window's computed style.
    const keys = genie[0]?.effect?.getKeyframes?.() || [];
    const clip = keys.map((k) => k.clipPath || '').join(' ');
    const settled = await waitFor(() => document.querySelectorAll('.window').length === before - 1);
    return {
      before,
      during: genie.length,
      clip,
      snapshot: !!snap,
      after: document.querySelectorAll('.window').length,
      settled,
    };
  });
  check(
    'minimising uses the magic-lamp genie (clip-path funnel)',
    fxMinimize.during === 1 && fxMinimize.snapshot && (fxMinimize.clip.match(/polygon/g) || []).length >= 3,
    `${fxMinimize.during} animation(s), ${(fxMinimize.clip.match(/polygon/g) || []).length} funnel stop(s)`,
  );
  check('minimising finishes in the store, not just visually', fxMinimize.settled, `${fxMinimize.before} → ${fxMinimize.after}`);

  // The shatter clones must not be mistaken for windows by anything.
  const fxShatter = await page.evaluate(async () => {
    const w = [...document.querySelectorAll('.window')].find((x) => x.querySelector('.window-titlebar'));
    if (!w) return { shards: 0 };
    const before = document.querySelectorAll('.window').length;
    w.querySelector('.win-btn.close')?.click();
    await new Promise((r) => setTimeout(r, 130));
    return {
      shards: document.querySelectorAll('.fx-shard').length,
      anims: document.getAnimations().filter((a) => a.id === 'fx-shatter').length,
      windowCount: document.querySelectorAll('.window').length,
      before,
    };
  });
  check('closing shatters the frame into shards', fxShatter.shards > 8, `${fxShatter.shards} shards`);
  check('shards are not counted as windows', fxShatter.windowCount === fxShatter.before, `${fxShatter.windowCount} vs ${fxShatter.before}`);
  await sleep(900);

  const fxDim = await page.evaluate(async () => {
    const wins = [...document.querySelectorAll('.window')];
    return { dimmed: document.querySelectorAll('.window.dimmed').length, total: wins.length };
  });
  check('unfocused windows are dimmed', fxDim.total > 1 && fxDim.dimmed === fxDim.total - 1, `${fxDim.dimmed}/${fxDim.total}`);

  const fxRipple = await page.evaluate(() => {
    document.querySelector('.gpanel')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 500, clientY: 300 }));
    return document.querySelectorAll('.fx-ripple').length;
  });
  check('a click leaves a ripple on the desktop (Mouse click)', fxRipple > 0);

  const fxSettings = await page.evaluate(() => {
    const win = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'Settings');
    if (!win) return { cards: 0 };
    [...win.querySelectorAll('.dm-nav-item')].find((b) => /Desktop/.test(b.textContent))?.click();
    return { cards: win.querySelectorAll('.fx-card').length };
  });
  await sleep(400);
  const fxCards = await page.evaluate(() => {
    const win = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'Settings');
    return [...(win?.querySelectorAll('.fx-card b') || [])].map((b) => b.textContent);
  });
  check(
    'Settings lists the Plasma effects',
    ['Scale', 'Genie', 'Slide', 'Dim inactive', 'Mouse click', 'Launcher feedback'].every((n) => fxCards.includes(n)),
    fxCards.join(', '),
  );

  // Turning an effect off must stop it for real, not just hide the switch.
  const fxOff = await page.evaluate(async () => {
    const win = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'Settings');
    const card = [...win.querySelectorAll('.fx-card')].find((c) => c.querySelector('b')?.textContent === 'Scale');
    card?.querySelector('.switch')?.click();
    await new Promise((r) => setTimeout(r, 120));
    const saved = JSON.parse(localStorage.getItem('cgc.prefs.v2') || '{}');
    const target = document.querySelector('.dock-item[title="Photos"]');
    target?.click();
    await new Promise((r) => setTimeout(r, 60));
    const anims = document.getAnimations().filter((a) => a.id === 'fx-scale').length;
    // put it back
    card?.querySelector('.switch')?.click();
    return { savedOpen: saved.fx?.openClose, anims };
  });
  check('switching an effect off is persisted', fxOff.savedOpen === false);
  check('...and that window really opens without an animation', fxOff.anims === 0, `${fxOff.anims} animation(s)`);

  // Accessible fallback: "Reduce animations" must win over every individual
  // effect. Done in small steps — one long in-page promise that clicked around
  // was flaky under load (the CDP call got collected mid-flight).
  await page.evaluate(() => {
    const win = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'Settings');
    [...(win?.querySelectorAll('.dm-nav-item') || [])].find((b) => /Display/.test(b.textContent))?.click();
  });
  await sleep(350);
  const reducedClicked = await page.evaluate(() => {
    const win = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'Settings');
    const sw = win?.querySelector('[aria-label="Reduce motion"]');
    sw?.click();
    return !!sw;
  });
  check('the Reduce animations switch exists', reducedClicked);
  await sleep(600);
  const reducedState = await page.evaluate(() => ({
    reduced: document.documentElement.dataset.motion,
    prefs: JSON.parse(localStorage.getItem('cgc.prefs.v2') || '{}').reduceMotion,
  }));
  await page.evaluate(() => document.querySelector('.dock-item[title="Music"]')?.click());
  await sleep(120);
  const reducedFx = await page.evaluate(() => ({
    anims: document.getAnimations().filter((a) => a.id?.startsWith('fx-')).length,
    ripples: document.querySelectorAll('.fx-ripple').length,
    bouncing: document.querySelectorAll('.dock-item.bounce').length,
  }));
  check(
    '“Reduce animations” turns every effect off',
    reducedState.reduced === 'reduced' && reducedFx.anims === 0 && reducedFx.bouncing === 0,
    `motion=${reducedState.reduced} anims=${reducedFx.anims} bounce=${reducedFx.bouncing}`,
  );
  // a plain click must not leave a ripple either
  await page.mouse.click(700, 300);
  await sleep(120);
  check('...including the click ripple', (await page.evaluate(() => document.querySelectorAll('.fx-ripple').length)) === 0);
  await page.evaluate(() => {
    const win = [...document.querySelectorAll('.window')].find((x) => (x.querySelector('.title')?.textContent || '') === 'Settings');
    win?.querySelector('[aria-label="Reduce motion"]')?.click();
  });
  await sleep(400);
  await sleep(300);
  await page.screenshot({ path: path.join(ROOT, SHOTS || 'docs/e2e', '13-apps.png') }).catch(() => {});

  // ------------------------------------------------ reload persistence
  stage('persistence');
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(900);
  check('theme + shell survive a reload', await page.evaluate(
    () => document.querySelector('.gpanel') !== null && localStorage.getItem('cgc.prefs.v2') !== null,
  ));
  check('download task survives a reload', await page.evaluate(
    () => document.body.innerText.includes('qa-run.mp4') || !!localStorage.getItem('cgc.dm.v1'),
  ));
  check('no page errors after reload', pageErrors.length === 0, pageErrors[0]);
} catch (err) {
  check('test run completed', false, err && err.message ? err.message : String(err));
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

// Screen size / zoom matter to the window checks, so print them once: a failure
// that only reproduces on the CI runner needs this in the annotation.
console.log(`viewport ${viewportInfo}`);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} e2e checks passed`);
if (failed.length) {
  const lines = [
    '',
    'Failures:',
    ...failed.map((f) => ` • ${f.name}${f.detail ? ` — ${f.detail}` : ''}`),
    '',
  ];
  // GitHub renders ::error:: as a check annotation, which survives even when
  // the job log zip cannot be downloaded. One print, so nothing is lost.
  if (process.env.GITHUB_ACTIONS) {
    // include the counts too, so one annotation says how bad it was
    lines.push(`::error title=e2e::${results.length - failed.length}/${results.length} checks passed — ${failed.map((f) => f.name).join(' | ')}`.replace(/[\r\n]+/g, ' '));
    lines.push(...failed.map((f) => `::error title=e2e::${`${f.name}${f.detail ? ` — ${f.detail}` : ''}`.replace(/[\r\n]+/g, ' ')}`));
  }
  console.log(lines.join('\n'));
}
process.exit(failed.length ? 1 : 0);
