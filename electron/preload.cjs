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
});
