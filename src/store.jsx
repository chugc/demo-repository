import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { APP_MAP } from './lib/apps.js';
import { uid } from './lib/utils.js';

const OS_KEY = 'arenaos.prefs.v1';
const TASKBAR_H = 48;

const DEFAULT_PREFS = {
  theme: 'dark',
  wallpaper: 'photo',
  accent: 'blue',
  userName: 'Arena',
  reduceMotion: false,
  sound: true,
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
  const [focused, setFocused] = useState(null);
  const [prefs, setPrefs] = useState(loadPrefs);
  const [toasts, setToasts] = useState([]);
  const zRef = useRef(10);
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight });

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Keep every window reachable when the browser is resized or the page is
  // opened on a smaller screen: shrink it to fit and clamp its title bar inside
  // the desktop.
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
      const existing = windows.find((w) => w.appId === appId);
      if (existing && !props.forceNew) {
        zRef.current += 1;
        const z = zRef.current;
        setWindows((ws) =>
          ws.map((w) => (w.id === existing.id ? { ...w, z, minimized: false, props: { ...w.props, ...props } } : w)),
        );
        setFocused(existing.id);
        return existing.id;
      }
      const id = uid('win');
      zRef.current += 1;
      const dw = app.defaultSize?.w || 900;
      const dh = app.defaultSize?.h || 600;
      const w = isMobile ? viewport.w : Math.min(dw, viewport.w - 40);
      const h = isMobile ? viewport.h - 48 : Math.min(dh, viewport.h - 100);
      const offset = windows.length % 5;
      const x = isMobile ? 0 : Math.max(12, Math.round((viewport.w - w) / 2) + offset * 26 - 52);
      const y = isMobile ? 0 : Math.max(12, Math.round((viewport.h - 48 - h) / 2) + offset * 20 - 40);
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
        props,
      };
      setWindows((ws) => [...ws, win]);
      setFocused(id);
      return id;
    },
    [windows, isMobile, viewport],
  );

  const closeWindow = useCallback((id) => {
    setWindows((ws) => ws.filter((w) => w.id !== id));
    setFocused((f) => (f === id ? null : f));
  }, []);

  const minimizeWindow = useCallback((id) => {
    setWindows((ws) => ws.map((w) => (w.id === id ? { ...w, minimized: true } : w)));
    setFocused((f) => (f === id ? null : f));
  }, []);

  const restoreWindow = useCallback(
    (id) => {
      zRef.current += 1;
      setWindows((ws) => ws.map((w) => (w.id === id ? { ...w, minimized: false, z: zRef.current } : w)));
      setFocused(id);
    },
    [],
  );

  const toggleMaximize = useCallback(
    (id) => {
      setWindows((ws) =>
        ws.map((w) => {
          if (w.id !== id) return w;
          if (w.maximized) {
            const r = w.restore || { x: 60, y: 40, w: 900, h: 600 };
            return { ...w, maximized: false, ...r, restore: null };
          }
          return { ...w, maximized: true, restore: { x: w.x, y: w.y, w: w.w, h: w.h } };
        }),
      );
      focusWindow(id);
    },
    [focusWindow],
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

  const value = useMemo(
    () => ({
      windows,
      focused,
      prefs,
      toasts,
      viewport,
      isMobile,
      openApp,
      closeWindow,
      minimizeWindow,
      restoreWindow,
      toggleMaximize,
      focusWindow,
      updateWindow,
      notify,
      dismissToast,
      setPref,
      closeAll,
    }),
    [
      windows,
      focused,
      prefs,
      toasts,
      viewport,
      isMobile,
      openApp,
      closeWindow,
      minimizeWindow,
      restoreWindow,
      toggleMaximize,
      focusWindow,
      updateWindow,
      notify,
      dismissToast,
      setPref,
      closeAll,
    ],
  );

  return <OSContext.Provider value={value}>{children}</OSContext.Provider>;
}

export function useOS() {
  const ctx = useContext(OSContext);
  if (!ctx) throw new Error('useOS must be used inside OSProvider');
  return ctx;
}
