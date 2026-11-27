import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Minus, Square, X, Copy } from 'lucide-react';
import { useOS } from '../store.jsx';
import { APP_MAP } from '../lib/apps.js';
import { AppIcon } from './AppIcon.jsx';
import { clsx } from '../lib/utils.js';

const TASKBAR = 48;
const PANEL = 32;

export default function WindowFrame({ win, children, hidden = false }) {
  const { focused, focusWindow, closeWindow, minimizeWindow, toggleMaximize, updateWindow, viewport, prefs } = useOS();
  const gnome = prefs.shell === 'gnome';
  const topOffset = gnome ? PANEL : 0;
  // Pointer deltas arrive in screen px; with a zoomed shell they must be
  // converted back to CSS px so dragged windows stay under the cursor.
  const uiScale = Math.min(1.4, Math.max(0.8, (prefs.textScale || 13) / 13));
  const active = focused === win.id;
  const [drag, setDrag] = useState(null);
  const [snap, setSnap] = useState(null);
  const raf = useRef(0);
  const app = APP_MAP[win.appId];

  const clampToDesktop = useCallback(
    (x, y, w) => {
      // Keep a grabbable strip of the title bar on screen and never let it slide
      // under the top panel or the taskbar.
      const minX = -w + 120;
      const maxX = Math.max(minX, viewport.w - 120);
      const minY = topOffset;
      const maxY = Math.max(minY, viewport.h - TASKBAR - 44);
      return {
        x: Math.min(Math.max(x, minX), maxX),
        y: Math.min(Math.max(y, minY), maxY),
      };
    },
    [viewport, topOffset],
  );

  const startDrag = (e) => {
    if (win.maximized) return;
    if (e.button !== 0) return;
    if (e.target.closest('.win-btn')) return;
    focusWindow(win.id);
    if (win.tiled) {
      // Pull the tiled window back to its original size under the cursor.
      const r = win.restore || { w: Math.round(viewport.w * 0.62), h: Math.round(viewport.h * 0.66) };
      const nx = Math.min(Math.max(e.clientX - r.w / 2, 0), Math.max(0, viewport.w - r.w));
      updateWindow(win.id, { tiled: null, w: r.w, h: r.h, x: nx, y: topOffset, restore: null });
      setDrag({ startX: e.clientX, startY: e.clientY, ox: nx, oy: topOffset });
      return;
    }
    const startX = e.clientX;
    const startY = e.clientY;
    setDrag({ startX, startY, ox: win.x, oy: win.y });
  };

  useEffect(() => {
    if (!drag) return;
    const onMove = (e) => {
      cancelAnimationFrame(raf.current);
      raf.current = requestAnimationFrame(() => {
        const dx = (e.clientX - drag.startX) / uiScale;
        const dy = (e.clientY - drag.startY) / uiScale;
        const { x, y } = clampToDesktop(drag.ox + dx, drag.oy + dy, win.w);
        updateWindow(win.id, { x, y });
        // Edge snapping hint
        if (e.clientY < 6) setSnap('max');
        else if (e.clientX < 6) setSnap('left');
        else if (e.clientX > viewport.w - 6) setSnap('right');
        else setSnap(null);
      });
    };
    const onUp = () => {
      if (snap === 'max') {
        toggleMaximize(win.id);
      } else if (snap === 'left' || snap === 'right') {
        const w = Math.round(viewport.w / 2);
        const h = viewport.h - TASKBAR - topOffset;
        updateWindow(win.id, {
          maximized: false,
          tiled: snap,
          restore: { x: win.x, y: win.y, w: win.w, h: win.h },
          x: snap === 'left' ? 0 : w,
          y: topOffset,
          w,
          h,
        });
      }
      setDrag(null);
      setSnap(null);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [drag, snap, win, updateWindow, toggleMaximize, clampToDesktop, viewport, topOffset, uiScale]);

  const startResize = (e, dir) => {
    e.preventDefault();
    e.stopPropagation();
    focusWindow(win.id);
    if (win.maximized) return;
    const start = { x: e.clientX, y: e.clientY, w: win.w, h: win.h, ox: win.x, oy: win.y };
    const onMove = (ev) => {
      const dx = (ev.clientX - start.x) / uiScale;
      const dy = (ev.clientY - start.y) / uiScale;
      let { w, h, ox, oy } = start;
      const minW = app?.minWidth || 380;
      const minH = app?.minHeight || 260;
      if (dir.includes('e')) w = Math.max(minW, start.w + dx);
      if (dir.includes('s')) h = Math.max(minH, start.h + dy);
      if (dir.includes('w')) {
        w = Math.max(minW, start.w - dx);
        ox = start.ox + (start.w - w);
      }
      if (dir.includes('n')) {
        h = Math.max(minH, start.h - dy);
        oy = start.oy + (start.h - h);
      }
      updateWindow(win.id, { w, h, x: ox, y: oy });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  if (win.minimized) return null;

  const style = win.maximized
    ? {
        left: 0,
        top: topOffset,
        width: '100%',
        height: `calc(100% - ${topOffset + TASKBAR}px)`,
        zIndex: win.z,
        display: hidden ? 'none' : undefined,
      }
    : {
        left: win.x,
        top: Math.max(win.y, topOffset),
        width: win.w,
        height: win.h,
        zIndex: win.z,
        display: hidden ? 'none' : undefined,
      };

  return (
    <>
      {snap && drag && (
        <div
          className="snap-preview"
          style={
            snap === 'max'
              ? { left: 0, top: topOffset, width: viewport.w, height: viewport.h - TASKBAR - topOffset }
              : {
                  left: snap === 'left' ? 0 : viewport.w / 2,
                  top: topOffset,
                  width: viewport.w / 2,
                  height: viewport.h - TASKBAR - topOffset,
                }
          }
        />
      )}
      <div
        className={clsx('window', win.maximized && 'maximized', !active && 'inactive', drag && 'no-anim')}
        style={style}
        onMouseDown={() => focusWindow(win.id)}
      >
        <div
          className="window-titlebar"
          onMouseDown={startDrag}
          onDoubleClick={() => toggleMaximize(win.id)}
        >
          {app && <AppIcon app={app} size={16} />}
          <div className="title">{win.title || app?.name}</div>
          <div className="win-controls">
            <button className="win-btn" title="Minimize" onClick={() => minimizeWindow(win.id)}>
              <Minus size={14} />
            </button>
            <button
              className="win-btn"
              title={win.maximized ? 'Restore' : 'Maximize'}
              onClick={() => toggleMaximize(win.id)}
            >
              {win.maximized ? <Copy size={12} style={{ transform: 'scaleX(-1)' }} /> : <Square size={11} />}
            </button>
            <button className="win-btn close" title="Close" onClick={() => closeWindow(win.id)}>
              <X size={15} />
            </button>
          </div>
        </div>
        <div className="window-body">{children}</div>
        {!win.maximized && (
          <>
            <div className="rz rz-e" onMouseDown={(e) => startResize(e, 'e')} />
            <div className="rz rz-s" onMouseDown={(e) => startResize(e, 's')} />
            <div className="rz rz-w" onMouseDown={(e) => startResize(e, 'w')} />
            <div className="rz rz-n" onMouseDown={(e) => startResize(e, 'n')} />
            <div className="rz rz-se" onMouseDown={(e) => startResize(e, 'se')} />
            <div className="rz rz-sw" onMouseDown={(e) => startResize(e, 'sw')} />
            <div className="rz rz-ne" onMouseDown={(e) => startResize(e, 'ne')} />
            <div className="rz rz-nw" onMouseDown={(e) => startResize(e, 'nw')} />
          </>
        )}
      </div>
    </>
  );
}
