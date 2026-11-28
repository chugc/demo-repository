import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { APP_MAP } from './lib/apps.js';
import { uid } from './lib/utils.js';

const OS_KEY = 'cgc.prefs.v2';
const TASKBAR_H = 48;

const DEFAULT_PREFS = {
  // 'gnome' gives the Linux desktop shell (top panel, overview, workspaces, dock).
  // 'windows' keeps the Windows 11 style taskbar from earlier versions.
  shell: 'gnome',
  theme: 'dark',
  wallpaper: 'photo',
  accent: 'blue',
  userName: 'CGC',
  reduceMotion: false,
  sound: true,
  textScale: 13,
  dockPosition: 'left',
  dockAutoHide: false,
  workspaces: 4,
  showSeconds: false,
};

export const ACCENTS = {
  blue: { name: 'Blue', base: '#0067c0', soft: '#4cc2ff' },
  teal: { name: 'Teal', base: '#0d7a72', soft: '#4de2cf' },
  violet: { name: 'Violet', base: '#6b46c1', soft: '#b794f6' },
  rose: { name: 'Rose', base: '#b02a58', soft: '#ff8fb1' },
  amber: { name: 'Amber', base: '#a8620a', soft: '#f7c66a' },
};

function loadPrefs() {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(OS_KEY) || '{}') };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

const OSContext = createContext(null);

export function OSProvider({ children }) {
  const [windows, setWindows] = useState([]);
  // Mirror of `windows` that openApp() can update synchronously (see the note
  // there). Kept in step after each commit, which is when the state is final.
  const windowsRef = useRef([]);
  useEffect(() => {
    windowsRef.current = windows;
  }, [windows]);
  const [focused, setFocused] = useState(null);
  const [prefs, setPrefs] = useState(loadPrefs);
  const [toasts, setToasts] = useState([]);
  const [activeWorkspace, setActiveWorkspace] = useState(0);
  const [overview, setOverview] = useState(false);
  const [locked, setLocked] = useState(false);
  const [switcher, setSwitcher] = useState(null); // Alt+Tab overlay
  const zRef = useRef(10);
  // The shell is rendered inside a zoomed container when the user picks a
  // bigger UI scale, so every layout number below must be in CSS px, not
  // screen px: innerWidth / scale.
  const uiScale = Math.min(1.4, Math.max(0.8, (prefs.textScale || 13) / 13));
  const [viewport, setViewport] = useState({
    w: Math.round(window.innerWidth / uiScale),
    h: Math.round(window.innerHeight / uiScale),
  });

  useEffect(() => {
    const onResize = () =>
      setViewport({ w: Math.round(window.innerWidth / uiScale), h: Math.round(window.innerHeight / uiScale) });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [uiScale]);

  // Keep every window reachable when the browser is resized or the page is
  // opened on a smaller screen.
  useEffect(() => {
    setWindows((ws) => {
      let touched = false;
      const next = ws.map((w) => {
        if (w.maximized) return w;
        const maxW = Math.max(280, viewport.w - 8);
        const maxH = Math.max(240, viewport.h - TASKBAR_H - 8);
        const nw = Math.min(w.w, maxW);
        const nh = Math.min(w.h, maxH);
        const nx = Math.min(Math.max(w.x, 0), Math.max(0, viewport.w - nw));
        const ny = Math.min(Math.max(w.y, 0), Math.max(0, viewport.h - TASKBAR_H - 40));
        if (nw === w.w && nh === w.h && nx === w.x && ny === w.y) return w;
        touched = true;
        return { ...w, w: nw, h: nh, x: nx, y: ny };
      });
      return touched ? next : ws;
    });
  }, [viewport.w, viewport.h]);

  useEffect(() => {
    localStorage.setItem(OS_KEY, JSON.stringify(prefs));
    const root = document.documentElement;
    root.dataset.theme = prefs.theme;
    root.dataset.shell = prefs.shell;
    const accent = ACCENTS[prefs.accent] || ACCENTS.blue;
    root.style.setProperty('--accent', accent.base);
    root.style.setProperty('--accent-2', accent.soft);
  }, [prefs]);

  const isMobile = viewport.w < 720;

  const focusWindow = useCallback((id) => {
    zRef.current += 1;
    const z = zRef.current;
    setWindows((ws) => ws.map((w) => (w.id === id ? { ...w, z, minimized: false } : w)));
    setFocused(id);
  }, []);

  const openApp = useCallback(
    (appId, props = {}) => {
      const app = APP_MAP[appId];
      if (!app) return null;
      // Read the window list from a ref, not from this closure. React StrictMode
      // invokes mount effects twice in the same tick, and a closure captured
      // before the first openApp() commits still says "no Download Manager" —
      // so both calls created a window. Two identical windows meant the second
      // one sat on top of the first, hiding its dialogs behind a stale copy.
      const existing = windowsRef.current.find((w) => w.appId === appId);
      if (existing && !props.forceNew) {
        zRef.current += 1;
        const z = zRef.current;
        const next = windowsRef.current.map((w) =>
          w.id === existing.id
            ? { ...w, z, minimized: false, workspace: activeWorkspace, props: { ...w.props, ...props } }
            : w,
        );
        windowsRef.current = next;
        setWindows(next);
        setFocused(existing.id);
        setOverview(false);
        return existing.id;
      }
      const id = uid('win');
      zRef.current += 1;
      const dw = app.defaultSize?.w || 900;
      const dh = app.defaultSize?.h || 600;
      const w = isMobile ? viewport.w : Math.min(dw, viewport.w - 40);
      const h = isMobile ? viewport.h - 48 : Math.min(dh, viewport.h - 100);
      const offset = windowsRef.current.length % 5;
      const x = isMobile ? 0 : Math.max(12, Math.round((viewport.w - w) / 2) + offset * 26 - 52);
      const y = isMobile ? 0 : Math.max(32, Math.round((viewport.h - 48 - h) / 2) + offset * 20 - 40);
      const win = {
        id,
        appId,
        title: app.name,
        x,
        y,
        w,
        h,
        z: zRef.current,
        minimized: false,
        maximized: isMobile,
        restore: null,
        workspace: activeWorkspace,
        props,
      };
      windowsRef.current = [...windowsRef.current, win];
      setWindows(windowsRef.current);
      setFocused(id);
      setOverview(false);
      return id;
    },
    [isMobile, viewport, activeWorkspace],
  );

  /**
   * Picks the window that should receive focus after `id` goes away: the
   * top-most visible window on the current workspace, else on any workspace.
   */
  const nextFocusTarget = useCallback(
    (allWindows, id) => {
      const candidates = allWindows
        .filter((w) => w.id !== id && !w.minimized && w.workspace === activeWorkspace)
        .sort((a, b) => b.z - a.z);
      if (candidates.length) return candidates[0].id;
      const fallback = allWindows.filter((w) => w.id !== id && !w.minimized).sort((a, b) => b.z - a.z);
      return fallback[0]?.id ?? null;
    },
    [activeWorkspace],
  );

  const closeWindow = useCallback(
    (id) => {
      setWindows((ws) => {
        const rest = ws.filter((w) => w.id !== id);
        setFocused((f) => (f === id ? nextFocusTarget(rest, id) : f));
        return rest;
      });
    },
    [nextFocusTarget],
  );

  const minimizeWindow = useCallback(
    (id) => {
      setWindows((ws) => {
        const next = ws.map((w) => (w.id === id ? { ...w, minimized: true } : w));
        setFocused((f) => (f === id ? nextFocusTarget(next, id) : f));
        return next;
      });
    },
    [nextFocusTarget],
  );

  const restoreWindow = useCallback((id) => {
    zRef.current += 1;
    setWindows((ws) => ws.map((w) => (w.id === id ? { ...w, minimized: false, z: zRef.current } : w)));
    setFocused(id);
  }, []);

  const toggleMaximize = useCallback(
    (id) => {
      setWindows((ws) =>
        ws.map((w) => {
          if (w.id !== id) return w;
          if (w.maximized) {
            const r = w.restore || { x: 60, y: 40, w: 900, h: 600 };
            return { ...w, maximized: false, tiled: null, ...r, restore: null };
          }
          return { ...w, maximized: true, tiled: null, restore: { x: w.x, y: w.y, w: w.w, h: w.h } };
        }),
      );
      focusWindow(id);
    },
    [focusWindow],
  );

  /** GNOME-style half tiling (Super+Left / Super+Right). */
  const tileWindow = useCallback(
    (id, side) => {
      setWindows((ws) =>
        ws.map((w) => {
          if (w.id !== id) return w;
          if (w.tiled === side) {
            const r = w.restore || { x: 80, y: 60, w: 900, h: 600 };
            return { ...w, tiled: null, maximized: false, ...r, restore: null };
          }
          const width = Math.round(viewport.w / 2);
          return {
            ...w,
            tiled: side,
            maximized: false,
            restore: w.restore || { x: w.x, y: w.y, w: w.w, h: w.h },
            x: side === 'left' ? 0 : width,
            y: 0,
            w: width,
            h: viewport.h - TASKBAR_H,
          };
        }),
      );
      focusWindow(id);
    },
    [focusWindow, viewport],
  );

  const updateWindow = useCallback((id, patch) => {
    setWindows((ws) => ws.map((w) => (w.id === id ? { ...w, ...patch } : w)));
  }, []);

  const notify = useCallback((toast) => {
    const id = uid('toast');
    setToasts((t) => [...t.slice(-2), { id, ...toast }]);
    const timeout = toast.timeout ?? 4200;
    if (timeout > 0) {
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), timeout);
    }
    return id;
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  const setPref = useCallback((patch) => setPrefs((p) => ({ ...p, ...patch })), []);

  const closeAll = useCallback(() => {
    setWindows([]);
    setFocused(null);
  }, []);

  const switchWorkspace = useCallback(
    (index) => {
      setActiveWorkspace((prev) => {
        const count = Math.max(1, prefs.workspaces);
        const next = Math.max(0, Math.min(count - 1, index));
        if (next !== prev) {
          setOverview(false);
        }
        return next;
      });
    },
    [prefs.workspaces],
  );

  const moveWindowToWorkspace = useCallback((id, index) => {
    setWindows((ws) => ws.map((w) => (w.id === id ? { ...w, workspace: index } : w)));
  }, []);

  const lock = useCallback(() => {
    setLocked(true);
    setOverview(false);
  }, []);

  const unlock = useCallback(() => setLocked(false), []);

  const cycleWindows = useCallback(
    (direction = 1) => {
      const visible = windows
        .filter((w) => w.workspace === activeWorkspace && !w.minimized)
        .sort((a, b) => b.z - a.z);
      // GNOME still shows the switcher for a single window, so show it here too
      // instead of making the shortcut feel dead.
      if (visible.length === 0) return;
      const idx = visible.findIndex((w) => w.id === focused);
      const next = visible[(idx + direction + visible.length) % visible.length];
      focusWindow(next.id);
      setSwitcher({ ids: visible.map((w) => w.id), current: next.id });
      clearTimeout(cycleWindows._t);
      cycleWindows._t = setTimeout(() => setSwitcher(null), 900);
    },
    [windows, activeWorkspace, focused, focusWindow],
  );

  const visibleWindows = useMemo(
    () => windows.filter((w) => (w.workspace ?? 0) === activeWorkspace),
    [windows, activeWorkspace],
  );

  const value = useMemo(
    () => ({
      windows,
      visibleWindows,
      focused,
      prefs,
      toasts,
      viewport,
      isMobile,
      activeWorkspace,
      overview,
      locked,
      switcher,
      setOverview,
      switchWorkspace,
      moveWindowToWorkspace,
      openApp,
      closeWindow,
      minimizeWindow,
      restoreWindow,
      toggleMaximize,
      tileWindow,
      focusWindow,
      updateWindow,
      notify,
      dismissToast,
      setPref,
      closeAll,
      lock,
      unlock,
      cycleWindows,
      setSwitcher,
    }),
    [
      windows,
      visibleWindows,
      focused,
      prefs,
      toasts,
      viewport,
      isMobile,
      activeWorkspace,
      overview,
      locked,
      switcher,
      switchWorkspace,
      moveWindowToWorkspace,
      openApp,
      closeWindow,
      minimizeWindow,
      restoreWindow,
      toggleMaximize,
      tileWindow,
      focusWindow,
      updateWindow,
      notify,
      dismissToast,
      setPref,
      closeAll,
      lock,
      unlock,
      cycleWindows,
    ],
  );

  return <OSContext.Provider value={value}>{children}</OSContext.Provider>;
}

export function useOS() {
  const ctx = useContext(OSContext);
  if (!ctx) throw new Error('useOS must be used inside OSProvider');
  return ctx;
}
