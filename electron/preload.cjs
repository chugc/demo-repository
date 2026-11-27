const { contextBridge, ipcRenderer } = require('electron');

/**
 * Safe, minimal bridge. The renderer stays a normal web app: if `window.arena`
 * is missing (browser build) every feature still works, it just falls back to
 * the browser APIs.
 */
contextBridge.exposeInMainWorld('arena', {
  isNative: true,
  version: () => ipcRenderer.invoke('arena:version'),
  openExternal: (url) => ipcRenderer.invoke('arena:open-external', url),
  toggleFullscreen: () => ipcRenderer.invoke('arena:toggle-fullscreen'),
  onShortcuts: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('arena:shortcuts', listener);
    return () => ipcRenderer.removeListener('arena:shortcuts', listener);
  },
  onOpenApp: (cb) => {
    const listener = (_e, appId) => cb(appId);
    ipcRenderer.on('arena:open-app', listener);
    return () => ipcRenderer.removeListener('arena:open-app', listener);
  },
});
