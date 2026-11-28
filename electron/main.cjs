/**
 * CGC Download Manager — native shell (Electron).
 *
 * Wraps the very same web app in a real desktop window so it can be shipped as
 * .deb / .rpm / .AppImage / .tar.gz and installed on Fedora, Ubuntu, Debian,
 * Arch or Kali.
 *
 * Run it in development:
 *   npm run electron        (expects `npm run build` to have produced dist/)
 *
 * Flags:
 *   --native-frame    use the window manager's own title bar
 *   --fullscreen      start in fullscreen
 *   --dev             open DevTools
 */
const { app, BrowserWindow, Menu, shell, ipcMain, dialog, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const ENTRY = path.join(ROOT, 'index.html');
const APP_ID = 'edu.bd.chunarughat.cgc';

const args = new Set(process.argv.slice(1));
const useNativeFrame = args.has('--native-frame');
const startFullscreen = args.has('--fullscreen');
const openDevTools = args.has('--dev') || !app.isPackaged;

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
    const next = { ...readState(), ...patch };
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(next, null, 2));
  } catch {
    /* a lost window position is not worth crashing over */
  }
}

function createWindow() {
  const saved = readState();
  const bounds = saved.bounds && saved.bounds.width > 400 ? saved.bounds : null;

  mainWindow = new BrowserWindow({
    width: bounds?.width ?? 1280,
    height: bounds?.height ?? 820,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 720,
    minHeight: 520,
    show: false,
    backgroundColor: '#0b1020',
    title: 'CGC Download Manager',
    icon: path.join(ROOT, 'build', 'icons', '512x512.png'),
    frame: useNativeFrame,
    titleBarStyle: useNativeFrame ? 'default' : 'hidden',
    autoHideMenuBar: true,
    fullscreen: startFullscreen,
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
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
    writeState({ bounds: mainWindow.getBounds() });
  };
  mainWindow.on('resize', persist);
  mainWindow.on('move', persist);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Keep the demo inside the app: never navigate away, open real links outside.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !url.includes('cgc.edu.bd')) shell.openExternal(url);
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
      label: 'CGC Download Manager',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: 'Preferences',
          accelerator: 'CmdOrCtrl+,',
          click: () => mainWindow?.webContents.send('cgc:open-app', 'settings'),
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About CGC Download Manager',
          click: () =>
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'About CGC Download Manager',
              message: 'CGC Download Manager 1.0.4 (native shell)',
              detail:
                `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node}\n\n` +
                'A Linux desktop environment and IDM-style download manager that run on top of the web platform.',
              buttons: ['Close'],
            }),
        },
        {
          label: 'Keyboard shortcuts',
          accelerator: 'F1',
          click: () => mainWindow?.webContents.send('cgc:shortcuts'),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Ignore the single-instance-relaunch dance: one desktop is enough.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    stateFile = path.join(app.getPath('userData'), 'window-state.json');
    nativeTheme.themeSource = 'dark';
    app.setName('CGC Download Manager');
    if (process.platform === 'linux') app.setDesktopName(`${APP_ID}.desktop`);
    buildMenu();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

// Tiny IPC surface for the renderer (all optional — the web build works alone).
ipcMain.handle('cgc:version', () => ({
  app: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
  arch: process.arch,
  packaged: app.isPackaged,
}));

ipcMain.handle('cgc:open-external', (_event, url) => {
  if (typeof url === 'string' && /^https?:/i.test(url)) return shell.openExternal(url);
  return false;
});

/**
 * Save a finished download to the user's Downloads folder.
 *
 * The renderer does the fetching (it is the only place with the session cookies
 * and the CORS context) and hands over an ArrayBuffer; this side just writes the
 * file. The name is sanitised — a download must never be able to escape the
 * Downloads folder with `../`.
 */
ipcMain.handle('cgc:save-file', async (_event, { name, buffer } = {}) => {
  try {
    const safe = String(name || 'download.bin')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/^\.+/, '')
      .slice(0, 180) || 'download.bin';
    const dir = app.getPath('downloads');
    fs.mkdirSync(dir, { recursive: true });
    // Never overwrite: report.txt, report (1).txt, report (2).txt …
    const ext = path.extname(safe);
    const base = safe.slice(0, safe.length - ext.length);
    let target = path.join(dir, safe);
    for (let i = 1; fs.existsSync(target) && i < 1000; i++) {
      target = path.join(dir, `${base} (${i})${ext}`);
    }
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
