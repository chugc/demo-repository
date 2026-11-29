import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/base.css';
import { OSProvider, useOS } from './store.jsx';
import Desktop from './components/Desktop.jsx';
import Taskbar from './components/Taskbar.jsx';
import Toasts from './components/Toasts.jsx';
import { decodeHandoff, applyHandoff, decodeResolve } from './lib/handoff.js';
import WindowFrame from './components/Window.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import TopPanel from './components/shell/TopPanel.jsx';
import Overview from './components/shell/Overview.jsx';
import Dock from './components/shell/Dock.jsx';
import LockScreen from './components/shell/LockScreen.jsx';
import AltTab from './components/shell/AltTab.jsx';
import ShellHints from './components/shell/ShellHints.jsx';
import { seedIfEmpty } from './lib/downloadEngine.js';
import { clsx } from './lib/utils.js';
import { useWorkspaceSlide, spawnClickRipple, canAnimate } from './lib/effects.js';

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
import SiteWindow, { HomeScreen } from './apps/CollegeSites.jsx';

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
  home: HomeScreen,
  // the three college sites all render through one window component
  cyou: SiteWindow,
  bond: SiteWindow,
  cccd: SiteWindow,
};

function WindowsLayer({ layerRef }) {
  const { windows, activeWorkspace, overview } = useOS();
  return (
    <div ref={layerRef} className="win-layer">
      {windows.map((w) => {
        const Component = REGISTRY[w.appId];
        if (!Component) return null;
        const hidden = (w.workspace ?? 0) !== activeWorkspace || overview;
        return (
          <WindowFrame key={w.id} win={w} hidden={hidden}>
            <ErrorBoundary name={w.title}>
              <Component win={w} />
            </ErrorBoundary>
          </WindowFrame>
        );
      })}
    </div>
  );
}

function Shell() {
  const {
    prefs,
    openApp,
    windows,
    overview,
    setOverview,
    locked,
    switchWorkspace,
    cycleWindows,
    lock,
    tileWindow,
    tileAll,
    focused,
    toggleMaximize,
    setSwitcher,
    activeWorkspace,
    notify,
    fx,
    reduceMotion,
  } = useOS();
  const layerRef = React.useRef(null);
  useWorkspaceSlide(layerRef, activeWorkspace, reduceMotion || !fx.slide);

  // Plasma's "Mouse Click" effect. Capture phase on the shell root, so it fires
  // for every click the desktop sees (dock, panel, windows, desktop) without
  // each component having to know about it. The overlay is pointer-events:none
  // and the handler never prevents the event, so nothing can be swallowed.
  useEffect(() => {
    if (!fx.clickRipple) return undefined;
    const onDown = (e) => {
      if (e.button !== 0 || !canAnimate()) return;
      spawnClickRipple(e.clientX, e.clientY);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [fx.clickRipple]);

  const [startOpen, setStartOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [hints, setHints] = useState(false);
  const gnome = prefs.shell === 'gnome';
  const uiScale = Math.min(1.4, Math.max(0.8, (prefs.textScale || 13) / 13));

  useEffect(() => {
    document.documentElement.dataset.motion = prefs.reduceMotion ? 'reduced' : 'full';
  }, [prefs.reduceMotion]);

  // The browser extension hands downloads over as #dm=<payload>.
  useEffect(() => {
    const payload = decodeHandoff(window.location.hash);
    if (!payload) return;
    const result = applyHandoff(payload);
    // Clear the fragment so a refresh does not queue the same files again.
    try {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      /* ignore */
    }
    if (result) {
      openApp('dm', { handoff: payload.items, handoffParts: result.parts });
      notify?.({
        title: 'Downloads captured',
        body: `${result.added} item(s) from the browser extension · ${result.parts} parts each`,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "Resolve this page" from the browser extension (#resolve=<url>): open the
  // Download Manager with the link detector already pointed at it.
  useEffect(() => {
    const pageUrl = decodeResolve(window.location.hash);
    if (!pageUrl) return;
    try {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      /* ignore */
    }
    openApp('dm', { detectFor: pageUrl });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // First-visit behaviour: open the headline app and show the shortcut card.
  useEffect(() => {
    if (windows.length === 0) openApp('dm');
    try {
      if (!localStorage.getItem('cgc.hints.seen')) setHints(true);
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismissHints = () => {
    setHints(false);
    try {
      localStorage.setItem('cgc.hints.seen', '1');
    } catch {
      /* ignore */
    }
  };

  // Global keyboard shortcuts, modelled on GNOME's.
  useEffect(() => {
    const onKey = (e) => {
      const meta = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      // Ctrl/Cmd + Shift + D → Download Manager (works in both shells)
      if (meta && e.shiftKey && key === 'd') {
        e.preventDefault();
        openApp('dm');
        return;
      }

      if (!gnome) {
        if (e.key === 'Escape') {
          setStartOpen(false);
          setQuickOpen(false);
        }
        return;
      }

      // Super alone → Activities (browsers cannot emit a bare Meta press on all
      // platforms, so Ctrl+Alt+Space and F1 are offered as equivalents).
      if ((e.ctrlKey && e.altKey && e.code === 'Space') || e.key === 'F1') {
        e.preventDefault();
        setOverview((o) => !o);
        return;
      }
      if (e.metaKey && !e.ctrlKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        e.preventDefault();
        switchWorkspace(Number(e.key) - 1);
        return;
      }
      if (e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        if (focused) tileWindow(focused, e.key === 'ArrowLeft' ? 'left' : 'right');
        return;
      }
      // KDE Plasma's "Present Windows" equivalent for a single workspace: lay
      // every window out in a grid instead of leaving them stacked.
      if (e.metaKey && !e.ctrlKey && key === 't') {
        e.preventDefault();
        const n = tileAll();
        if (n < 2) notify({ title: 'Nothing to arrange', body: 'Open two or more windows first.' });
        return;
      }
      if (e.metaKey && e.key === 'ArrowUp') {
        e.preventDefault();
        if (focused) {
          const w = windows.find((x) => x.id === focused);
          if (w && !w.maximized) toggleMaximize(focused);
        }
        return;
      }
      if (e.altKey && key === 'tab') {
        e.preventDefault();
        cycleWindows(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.metaKey && key === 'l') {
        e.preventDefault();
        lock();
        return;
      }
      if (e.metaKey && key === 'a') {
        e.preventDefault();
        setOverview(true);
        return;
      }
      if (e.key === 'Escape') {
        setOverview(false);
        setStartOpen(false);
        setQuickOpen(false);
      }
    };
    // Releasing Alt/Meta commits the Alt+Tab selection immediately, like GNOME.
    const onKeyUp = (e) => {
      if (e.key === 'Alt' || e.key === 'Meta' || e.key === 'Shift') setSwitcher(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    openApp,
    gnome,
    setOverview,
    switchWorkspace,
    tileWindow,
    tileAll,
    toggleMaximize,
    cycleWindows,
    lock,
    focused,
    windows,
    setSwitcher,
    notify,
  ]);

  // The OS-level cheatsheet card lives on the first workspace only.
  const showHints = hints && !overview && !locked && activeWorkspace === 0;

  return (
    <div
      className={clsx(
        'shell-root',
        gnome && 'gnome',
        gnome && (prefs.dockPosition === 'left' ? 'shell-dock-left' : 'shell-dock-bottom'),
      )}
      style={{
        position: 'fixed',
        inset: 0,
        fontSize: prefs.textScale ? `${prefs.textScale}px` : undefined,
        // UI scale: zoom the whole shell so every fixed px grows together.
        // The store divides pointer deltas by this value.
        zoom: uiScale === 1 ? undefined : uiScale,
      }}
      data-motion={prefs.reduceMotion ? 'reduced' : 'full'}
    >
      <Desktop />
      <WindowsLayer layerRef={layerRef} />
      <div id="cgc-effects-layer" className="fx-layer" />

      {gnome ? (
        <>
          <TopPanel />
          <Dock />
          {overview && <Overview />}
          <AltTab />
          {showHints && <ShellHints onClose={dismissHints} />}
          <Toasts />
          {locked && <LockScreen />}
        </>
      ) : (
        <>
          <Toasts />
          <Taskbar
            startOpen={startOpen}
            setStartOpen={setStartOpen}
            quickOpen={quickOpen}
            setQuickOpen={setQuickOpen}
          />
          {locked && <LockScreen />}
        </>
      )}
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
