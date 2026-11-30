/**
 * CGC Download Manager — Windows native shell.
 *
 * Deliberately separate from electron/main.cjs (the Linux desktop app): this
 * one loads dist/win/index.html, which mounts *only* the Download Manager, and
 * it pre-installs the bundled browser extension into the session so capture
 * works the moment the app starts.
 *
 *   dev:      npm run build:win && npx electron electron/main-windows.cjs
 *   package:  npm run dist:win   → dist/CGC-Download-Manager-Setup-<ver>.exe
 *
 * The renderer never gets Node: contextIsolation stays on, and the only IPC is
 * the small surface below (save a file, reveal it, report versions).
 */
const { app, BrowserWindow, Menu, shell, ipcMain, dialog, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
// The real extractor (yt-dlp): resolving and downloading YouTube/Facebook/
// Instagram media. metadata only crosses IPC; see electron/media.cjs.
const media = require('./media.cjs');
const ENTRY = path.join(ROOT, 'dist', 'win', 'index.html');
const EXTENSION_DIR = path.join(ROOT, 'dist', 'win', 'extension');
const APP_ID = 'edu.bd.chunarughat.cgc.download-manager';

const openDevTools = process.argv.includes('--dev');

let mainWindow = null;
let stateFile = null;

function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(patch) {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ ...readState(), ...patch }, null, 2));
  } catch {
    /* a lost window position is not worth a crash */
  }
}

/**
 * Load the extension straight from the app bundle.
 *
 * Chrome only allows this in a packaged app when the extension is signed or in
 * dev mode, but Electron's `session.loadExtension` accepts an unpacked folder —
 * which is exactly what ships here. Failure is non-fatal: the manager works,
 * the user just loses the right-click "Download with CGC" capture.
 */
async function installExtension() {
  if (!fs.existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
    return { ok: false, reason: 'the extension folder is missing from this build' };
  }
  const ses = session.defaultSession;
  try {
    // Electron 38 moved this to `session.extensions` and deprecated the old
    // call; keep both so the app also runs on an older runtime.
    const api = ses.extensions?.loadExtension ? ses.extensions : ses;
    const loaded = await api.loadExtension(EXTENSION_DIR, { allowFileAccess: true });
    return { ok: true, id: loaded.id, name: loaded.name, version: loaded.version, url: loaded.url };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

function createWindow() {
  const saved = readState();
  const bounds = saved.bounds && saved.bounds.width > 640 ? saved.bounds : null;

  mainWindow = new BrowserWindow({
    width: bounds?.width ?? 1180,
    height: bounds?.height ?? 760,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: '#0b1020',
    title: 'CGC Download Manager',
    // A real Windows title bar: native buttons, native snapping, native Aero
    // shake. The app's own dark bar sits underneath it as the app menu strip.
    frame: true,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadFile(ENTRY);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (openDevTools) mainWindow.webContents.openDevTools({ mode: 'detach' });
  });

  const persist = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized()) return;
    writeState({ bounds: mainWindow.getBounds() });
  };
  mainWindow.on('resize', persist);
  mainWindow.on('move', persist);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // The app is a download manager, not a browser: real links go to Windows.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  return mainWindow;
}

function buildMenu() {
  const template = [
    {
      label: '&File',
      submenu: [
        {
          label: 'New download…',
          accelerator: 'CmdOrCtrl+N',
          click: () => mainWindow?.webContents.send('cgc:menu', 'new-download'),
        },
        {
          label: 'Open Downloads folder',
          click: () => shell.openPath(app.getPath('downloads')),
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: '&View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }],
    },
    {
      label: '&Help',
      submenu: [
        {
          label: 'About CGC Download Manager',
          click: () => {
            const ext = installedExtension;
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'About',
              message: `CGC Download Manager ${app.getVersion()}`,
              detail:
                `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node}\n` +
                `Browser extension: ${ext?.ok ? `loaded (${ext.name} ${ext.version})` : `not loaded — ${ext?.reason || 'not attempted'}`}\n\n` +
                'Fetches files over HTTP with up to 100 parallel parts. Chunarughat Govt. College.',
              buttons: ['Close'],
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let installedExtension = { ok: false, reason: 'not attempted' };

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.setAppUserModelId(APP_ID);

  app.whenReady().then(async () => {
    stateFile = path.join(app.getPath('userData'), 'window-state.json');
    app.setName('CGC Download Manager');
    installedExtension = await installExtension();
    // The window title bar and the taskbar thumbnail both read this.
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => app.quit());
}

ipcMain.handle('cgc:version', () => ({
  app: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
  arch: process.arch,
  packaged: app.isPackaged,
  extension: installedExtension,
}));

ipcMain.handle('cgc:open-external', (_event, url) => {
  if (typeof url === 'string' && /^https?:/i.test(url)) return shell.openExternal(url);
  return false;
});

ipcMain.handle('cgc:notify', (event, title, body) => {
  // Windows toast through the renderer's Notification API is unreliable in a
  // packaged app without a shortcut; a taskbar flash plus a dialog is honest.
  try {
    event.sender.send('cgc:toast', { title, body });
  } catch {
    /* ignore */
  }
});

/**
 * Write a finished download to the real Downloads folder.
 *
 * The renderer fetches the bytes (that is where the session cookies and the
 * CORS context live); this side only writes them. The name is sanitised so a
 * malicious Content-Disposition cannot escape the folder with `../`, and an
 * existing file is never overwritten — Windows' own " (1)" convention is used.
 */
ipcMain.handle('cgc:save-file', async (_event, { name, buffer } = {}) => {
  try {
    const safe =
      String(name || 'download.bin')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/^\.+/, '')
        .slice(0, 180) || 'download.bin';
    const dir = app.getPath('downloads');
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(safe);
    const base = safe.slice(0, safe.length - ext.length);
    let target = path.join(dir, safe);
    for (let i = 1; fs.existsSync(target) && i < 1000; i++) target = path.join(dir, `${base} (${i})${ext}`);
    fs.writeFileSync(target, Buffer.from(buffer));
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('cgc:show-in-folder', (_event, target) => {
  if (typeof target === 'string' && fs.existsSync(target)) shell.showItemInFolder(target);
});

ipcMain.handle('cgc:toggle-fullscreen', () => {
  if (!mainWindow) return false;
  mainWindow.setFullScreen(!mainWindow.isFullScreen());
  return mainWindow.isFullScreen();
});

// ---------------------------------------------------------------------------
// Media (YouTube / Facebook / Instagram …) — electron/media.cjs does the work.
// ---------------------------------------------------------------------------

ipcMain.handle('cgc:media-probe', () => media.probe());

ipcMain.handle('cgc:media-setup', async (event) => {
  const result = await media.setup((line) => {
    try {
      event.sender.send('cgc:media-setup-progress', line);
    } catch {
      /* window closed mid-download */
    }
  });
  return result;
});

ipcMain.handle('cgc:media-resolve', (_event, url) => {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { ok: false, error: 'not an http(s) link' };
  return media.resolve(url);
});

ipcMain.handle('cgc:media-start', (event, job = {}) => {
  if (typeof job.url !== 'string' || !/^https?:\/\//i.test(job.url)) {
    return { ok: false, error: 'not an http(s) link' };
  }
  const started = media.start({
    id: String(job.id || `mj_${Date.now()}`),
    url: job.url,
    format: String(job.format || 'bv*+ba/b').slice(0, 120),
    title: String(job.title || '').slice(0, 160),
    onEvent: (payload) => {
      try {
        event.sender.send('cgc:media-event', payload);
      } catch {
        /* window closed; yt-dlp keeps writing to disk, which is correct */
      }
    },
  });
  if (!started.ok) return started;
  // `done` is a promise; IPC serialises only its resolution.
  return { ok: true, degraded: started.degraded, format: started.format, dir: started.dir, done: started.done };
});

ipcMain.handle('cgc:media-cancel', (_event, id) => media.cancel(String(id)));

ipcMain.handle('cgc:media-update', () => media.update());
