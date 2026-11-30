const { contextBridge, ipcRenderer } = require('electron');

/**
 * Safe, minimal bridge. The renderer stays a normal web app: if `window.cgc`
 * is missing (browser build) every feature still works, it just falls back to
 * the browser APIs.
 */
contextBridge.exposeInMainWorld('cgc', {
  isNative: true,
  version: () => ipcRenderer.invoke('cgc:version'),
  openExternal: (url) => ipcRenderer.invoke('cgc:open-external', url),
  toggleFullscreen: () => ipcRenderer.invoke('cgc:toggle-fullscreen'),
  /** Save a finished download into ~/Downloads; returns { ok, path }. */
  saveFile: ({ name, buffer, type }) => ipcRenderer.invoke('cgc:save-file', { name, buffer, type }),
  showInFolder: (target) => ipcRenderer.invoke('cgc:show-in-folder', target),
  onShortcuts: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('cgc:shortcuts', listener);
    return () => ipcRenderer.removeListener('cgc:shortcuts', listener);
  },
  onOpenApp: (cb) => {
    const listener = (_e, appId) => cb(appId);
    ipcRenderer.on('cgc:open-app', listener);
    return () => ipcRenderer.removeListener('cgc:open-app', listener);
  },
  /** Windows build: "File → New download…" and the taskbar toast channel. */
  notify: (title, body) => ipcRenderer.invoke('cgc:notify', title, body),
  onMenu: (cb) => {
    const listener = (_e, action) => cb(action);
    ipcRenderer.on('cgc:menu', listener);
    return () => ipcRenderer.removeListener('cgc:menu', listener);
  },
  // ---- media (YouTube / Facebook / Instagram) -----------------------------
  // Metadata only: resolve returns the format list, start streams progress and
  // resolves with the finished file's path. The bytes are written by yt-dlp in
  // the main process, never sent over IPC.
  /** The bundled extension: state, where it is, and how to get it into Chrome. */
  extensionInfo: () => ipcRenderer.invoke('cgc:version'),
  extensionExport: () => ipcRenderer.invoke('cgc:extension-export'),
  extensionOpenFolder: () => ipcRenderer.invoke('cgc:extension-open-folder'),
  extensionOpenChrome: (which) => ipcRenderer.invoke('cgc:extension-open-chrome', which),
  mediaProbe: () => ipcRenderer.invoke('cgc:media-probe'),
  mediaSetup: (cb) => {
    const listener = (_e, line) => cb(line);
    ipcRenderer.on('cgc:media-setup-progress', listener);
    return ipcRenderer
      .invoke('cgc:media-setup')
      .then((result) => {
        ipcRenderer.removeListener('cgc:media-setup-progress', listener);
        return result;
      })
      .catch((err) => {
        ipcRenderer.removeListener('cgc:media-setup-progress', listener);
        throw err;
      });
  },
  mediaResolve: (url) => ipcRenderer.invoke('cgc:media-resolve', url),
  mediaStart: (job) => ipcRenderer.invoke('cgc:media-start', job),
  mediaCancel: (id) => ipcRenderer.invoke('cgc:media-cancel', id),
  mediaUpdate: () => ipcRenderer.invoke('cgc:media-update'),
  onMediaJob: (cb) => {
    const listener = (_e, event) => cb(event);
    ipcRenderer.on('cgc:media-event', listener);
    return () => ipcRenderer.removeListener('cgc:media-event', listener);
  },
  // View → Browser extension. Registered before the panel exists is fine: the
  // button lives in the Download Manager sidebar, this just opens it.
  onMenuCommand: (cb) => {
    const listener = (_e, action) => cb(action);
    ipcRenderer.on('cgc:menu', listener);
    return () => ipcRenderer.removeListener('cgc:menu', listener);
  },
  onToast: (cb) => {
    const listener = (_e, toast) => cb(toast);
    ipcRenderer.on('cgc:toast', listener);
    return () => ipcRenderer.removeListener('cgc:toast', listener);
  },
});
