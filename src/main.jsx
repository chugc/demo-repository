import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/base.css';
import { OSProvider } from './store.jsx';
import Desktop from './components/Desktop.jsx';
import Taskbar from './components/Taskbar.jsx';
import Toasts from './components/Toasts.jsx';
import WindowFrame from './components/Window.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { useOS } from './store.jsx';
import { seedIfEmpty } from './lib/downloadEngine.js';

import DownloadManager from './apps/DownloadManager.jsx';
import Browser from './apps/Browser.jsx';
import FileExplorer from './apps/FileExplorer.jsx';
import StickyNotes from './apps/StickyNotes.jsx';
import Terminal from './apps/Terminal.jsx';
import Calculator from './apps/Calculator.jsx';
import Music from './apps/Music.jsx';
import Photos from './apps/Photos.jsx';
import Notepad from './apps/Notepad.jsx';
import Settings from './apps/Settings.jsx';
import TaskManager from './apps/TaskManager.jsx';

const REGISTRY = {
  dm: DownloadManager,
  browser: Browser,
  files: FileExplorer,
  notes: StickyNotes,
  terminal: Terminal,
  calculator: Calculator,
  music: Music,
  photos: Photos,
  notepad: Notepad,
  settings: Settings,
  monitor: TaskManager,
};

function WindowsLayer() {
  const { windows, prefs } = useOS();
  return (
    <>
      {windows.map((w) => {
        const Component = REGISTRY[w.appId];
        if (!Component) return null;
        return (
          <WindowFrame key={w.id} win={w}>
            <ErrorBoundary name={w.title}>
              <Component win={w} />
            </ErrorBoundary>
          </WindowFrame>
        );
      })}
      <div data-motion={prefs.reduceMotion ? 'reduced' : 'full'} />
    </>
  );
}

function Shell() {
  const [startOpen, setStartOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const { prefs, openApp, windows } = useOS();

  // Apply the "reduce motion" preference as a data attribute on the html tag.
  useEffect(() => {
    document.documentElement.dataset.motion = prefs.reduceMotion ? 'reduced' : 'full';
  }, [prefs.reduceMotion]);

  // Global shortcut: Ctrl/Cmd + Shift + D opens the Download Manager.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        openApp('dm');
      }
      if (e.key === 'Escape') {
        setStartOpen(false);
        setQuickOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openApp]);

  // Open the main app once on first visit so the demo is never an empty desktop.
  useEffect(() => {
    if (windows.length === 0) {
      openApp('dm');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        fontSize: prefs.textScale ? `${prefs.textScale}px` : undefined,
      }}
      data-motion={prefs.reduceMotion ? 'reduced' : 'full'}
    >
      <Desktop />
      <WindowsLayer />
      <Toasts />
      <Taskbar
        startOpen={startOpen}
        setStartOpen={setStartOpen}
        quickOpen={quickOpen}
        setQuickOpen={setQuickOpen}
      />
    </div>
  );
}

seedIfEmpty();

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <OSProvider>
      <Shell />
    </OSProvider>
  </React.StrictMode>,
);
