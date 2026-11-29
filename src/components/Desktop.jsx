import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download, Folder, Globe, Image, FileText, Settings as SettingsIcon, RefreshCw, Palette, Info, Plus } from 'lucide-react';
import { useOS, DOCK_H, DOCK_GAP } from '../store.jsx';
import { APPS, APP_MAP, WALLPAPERS } from '../lib/apps.js';
import { AppIcon } from './AppIcon.jsx';
import { clsx, clockSeconds, dateLong } from '../lib/utils.js';

// The college sites come first: they are what the desktop is for.
const DESKTOP_ITEMS = ['cyou', 'bond', 'cccd', 'home', 'dm', 'browser', 'files', 'notes', 'notepad', 'settings'];

export default function Desktop() {
  const os = useOS();
  const { prefs } = os;
  const gnome = prefs.shell === 'gnome';
  const [menu, setMenu] = useState(null);
  const [selected, setSelected] = useState(null);
  const [now, setNow] = useState(new Date());
  const desktopRef = useRef(null);
  const gridRef = useRef(null);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
    };
  }, []);

  const onContextMenu = (e) => {
    e.preventDefault();
    const target = e.target.closest('[data-icon-app]');
    const rect = desktopRef.current.getBoundingClientRect();
    const x = Math.min(e.clientX - rect.left, rect.width - 236);
    const y = Math.min(e.clientY - rect.top, rect.height - 300);
    setMenu(
      target
        ? { x, y, kind: 'icon', appId: target.dataset.iconApp }
        : { x, y, kind: 'desktop' },
    );
  };

  const wallpaper = WALLPAPERS.find((w) => w.id === prefs.wallpaper) || WALLPAPERS[0];

  // Desktop icons fill top-to-bottom, then wrap into the next column. Measured
  // rather than hard-coded: the number of rows that fit depends on the UI
  // scale, the viewport and whether the dock is on the bottom (which sets
  // --dock-h) or on the left. `desktopRef` is the positioned ancestor, so the
  // offset maths below is relative to the desktop, not the page.
  const [gridStyle, setGridStyle] = useState(null);
  useLayoutEffect(() => {
    if (!gnome) return setGridStyle(null);
    const measure = () => {
      const desk = desktopRef.current;
      const grid = gridRef.current;
      if (!desk || !grid) return;
      const top = grid.offsetTop;
      // 92px is one icon row (see `.desktop-icons` grid-template-rows in
      // base.css); the bottom dock costs its height plus the gap it floats in.
      const reserve = prefs.dockPosition === 'left' ? 16 : DOCK_H + DOCK_GAP + 6;
      const fit = Math.max(3, Math.floor((desk.clientHeight - reserve - top) / 92));
      const usedCols = Math.ceil(DESKTOP_ITEMS.length / fit);
      // 84px icon + 6px gap between columns.
      setGridStyle({ gridTemplateRows: `repeat(${fit}, 92px)`, minWidth: usedCols * 90 + 2 });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [gnome, prefs.dockPosition, prefs.textScale]);

  return (
    <div
      className={clsx(
        'desktop',
        gnome && 'gnome',
        gnome && (prefs.dockPosition === 'left' ? 'shell-dock-left' : 'shell-dock-bottom'),
      )}
      ref={desktopRef}
      onContextMenu={onContextMenu}
      onClick={() => setSelected(null)}
    >
      <div className={`wallpaper ${wallpaper.className}`} />

      {prefs.wallpaper === 'bloom' && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            background: 'radial-gradient(40% 30% at 50% 45%, rgba(255,255,255,.06), transparent 70%)',
          }}
        />
      )}

      <div
        ref={gridRef}
        className={clsx(
          'desktop-icons',
          gnome && prefs.dockPosition === 'left' && 'beside-dock',
          gnome && prefs.dockPosition !== 'left' && 'above-dock',
        )}
        style={gridStyle}
      >
        {DESKTOP_ITEMS.map((id) => {
          const app = APP_MAP[id];
          if (!app) return null;
          return (
            <button
              key={id}
              className={clsx('desktop-icon', selected === id && 'selected')}
              data-icon-app={id}
              title={app.siteUrl || app.name}
              onClick={(e) => {
                e.stopPropagation();
                setSelected(id);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                os.openApp(id);
              }}
            >
              <AppIcon app={app} size={40} />
              {/* Site icons read better as a host name than as a window title */}
              <span>{app.siteUrl ? app.siteUrl.replace('https://', '') : app.name}</span>
            </button>
          );
        })}
      </div>

      {!gnome && (
      <div
        style={{
          position: 'absolute',
          right: 26,
          top: 22,
          textAlign: 'right',
          color: '#fff',
          textShadow: '0 2px 12px rgba(0,0,0,.55)',
          pointerEvents: 'none',
        }}
      >
        <div style={{ fontSize: 46, fontWeight: 300, letterSpacing: '-0.02em', lineHeight: 1 }} className="mono">
          {clockSeconds(now).replace(/\s?[AP]M/, '')}
        </div>
        <div style={{ fontSize: 13, fontWeight: 500, opacity: 0.9, marginTop: 6 }}>{dateLong(now)}</div>
      </div>
      )}

      {menu && (
        <div
          className="menu"
          style={{ left: menu.x, top: menu.y, right: 'auto', bottom: 'auto' }}
          onClick={(e) => e.stopPropagation()}
        >
          {menu.kind === 'icon' ? (
            <>
              <button
                className="menu-item"
                onClick={() => {
                  os.openApp(menu.appId);
                  setMenu(null);
                }}
              >
                <Globe size={14} /> Open {APP_MAP[menu.appId]?.name}
              </button>
              <button className="menu-item" onClick={() => setMenu(null)}>
                <Info size={14} /> App info
              </button>
              <div className="menu-sep" />
              <button className="menu-item" onClick={() => setMenu(null)}>
                <SettingsIcon size={14} /> App settings
              </button>
            </>
          ) : (
            <>
              <button
                className="menu-item"
                onClick={() => {
                  os.openApp('dm');
                  setMenu(null);
                }}
              >
                <Download size={14} /> New download…
              </button>
              <button
                className="menu-item"
                onClick={() => {
                  os.openApp('files');
                  setMenu(null);
                }}
              >
                <Folder size={14} /> Open File Explorer
              </button>
              <div className="menu-sep" />
              <button
                className="menu-item"
                onClick={() => {
                  const i = WALLPAPERS.findIndex((w) => w.id === prefs.wallpaper);
                  os.setPref({ wallpaper: WALLPAPERS[(i + 1) % WALLPAPERS.length].id });
                  setMenu(null);
                }}
              >
                <Image size={14} /> Next wallpaper
              </button>
              <button
                className="menu-item"
                onClick={() => {
                  os.setPref({ theme: prefs.theme === 'dark' ? 'light' : 'dark' });
                  setMenu(null);
                }}
              >
                <Palette size={14} /> Toggle {prefs.theme === 'dark' ? 'light' : 'dark'} mode
              </button>
              <button
                className="menu-item"
                onClick={() => {
                  os.openApp('settings');
                  setMenu(null);
                }}
              >
                <SettingsIcon size={14} /> Personalize
              </button>
              <div className="menu-sep" />
              <button
                className="menu-item"
                onClick={() => {
                  setMenu(null);
                  os.notify({
                    title: 'CGC Download Manager',
                    body: 'Everything runs locally. No data leaves this tab.',
                    timeout: 5000,
                  });
                }}
              >
                <Info size={14} /> About this demo
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
