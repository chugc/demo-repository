/**
 * CGC Download Manager — Windows renderer.
 *
 * Mounts the Download Manager window *only*. No desktop shell, no panel, no
 * dock, no virtual file system: on Windows this app is a download manager.
 *
 * The manager component is normally a window inside the demo shell, where the
 * OS store provides `openApp`, `notify`, downloads and the file system. Here
 * those are supplied by a minimal stand-in so the exact same component — same
 * engine, same 100-part support, same UI — runs full-window.
 */
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/base.css';
import DownloadManager from './apps/DownloadManager.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { seedIfEmpty } from './lib/downloadEngine.js';
import { APP_VERSION } from './lib/version.js';
import { vfs } from './lib/vfs.js';
import { OSContext } from './store.jsx';
import { WINDOWS_OS } from './lib/windowsOs.jsx';

const isNative = !!window.cgc?.isNative;


function Chrome() {
  const [version, setVersion] = useState(APP_VERSION);
  const [saved, setSaved] = useState(0);

  useEffect(() => {
    // The native shell reports its own version; show both so a bug report can
    // say which combination failed.
    if (isNative) window.cgc.version().then((v) => setVersion(`${v.app} · Electron ${v.electron}`)).catch(() => {});
    // Keep the counter of files the manager wrote to the real Downloads folder.
    const read = () => setSaved(vfs.files().length);
    read();
    const t = setInterval(read, 1500);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="win-app">
      <div className="win-titlebar" data-drag>
        <div className="win-title">
          <span className="win-mark" aria-hidden="true" />
          CGC Download Manager
        </div>
        <div className="win-meta">
          <span className="mono">{version}</span>
          <span className="win-tag">{isNative ? 'desktop app' : 'browser'}</span>
          <span className="win-tag">{saved} saved</span>
        </div>
      </div>
      <div className="win-body">
        <ErrorBoundary name="Download Manager">
          <DownloadManager win={{ id: 'native', appId: 'dm', props: {} }} />
        </ErrorBoundary>
      </div>
    </div>
  );
}

// The manager talks to the OS through `useOS()`. Rather than fork the
// component (which would drift from the Linux build), provide the same context
// with the small Windows surface from lib/windowsOs.jsx.
const root = createRoot(document.getElementById('root'));
seedIfEmpty();
root.render(
  <OSContext.Provider value={WINDOWS_OS}>
    <Chrome />
  </OSContext.Provider>,
);
