import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Minus, Square, X, Copy } from 'lucide-react';
import { useOS } from '../store.jsx';
import { APP_MAP } from '../lib/apps.js';
import { AppIcon } from './AppIcon.jsx';
import { clsx } from '../lib/utils.js';
import { useWindowEffects, animateBox } from '../lib/effects.js';

const TASKBAR = 48;
const PANEL = 32;

export default function WindowFrame({ win, children, hidden = false }) {
  const {
    focused,
    focusWindow,
    closeWindow,
    minimizeWindow,
    toggleMaximize,
    updateWindow,
    viewport,
    prefs,
    workArea,
    fx,
    launchFeedback,
  } = useOS();
  // Plasma-style window effects (Scale / Genie / Dim Inactive).
  const winFx = useWindowEffects({ openFx: fx.openClose });
  const [closing, setClosing] = useState(false);
  const gnome = prefs.shell === 'gnome';
  const topOffset = gnome ? PANEL : 0;
  // Bottom edge of the usable desktop: above the dock when it sits at the
  // bottom, above the taskbar height otherwise.
  const bottomLimit = Math.max(TASKBAR, workArea?.bottom ?? TASKBAR);
  // Pointer deltas arrive in screen px; with a zoomed shell they must be
  // converted back to CSS px so dragged windows stay under the cursor.
  const uiScale = Math.min(1.4, Math.max(0.8, (prefs.textScale || 13) / 13));
  const active = focused === win.id;
  // A ref as well as state: the window position set by the drag is not
  // committed yet when the next mousemove arrives, and `win` in this render is
  // still the old value. Reading win.x here made the window stop after one step.
  const [drag, setDrag] = useState(null);
  const winRef = useRef(win);
  winRef.current = win;
  const [snap, setSnap] = useState(null);
  // The mouseup handler decides what to do from the snap zone. Reading the
  // state there means reading the value from when the effect last ran, so a
  // fast drag (or a synthetic one) could reach the edge and still drop the
  // window instead of tiling it. Keep the zone in a ref that onMove writes.
  const snapRef = useRef(null);
  const setSnapZone = (zone) => {
    snapRef.current = zone;
    setSnap(zone);
  };
  const app = APP_MAP[win.appId];

  /**
   * Plasma animates maximise/restore instead of snapping. The window's box is
   * known before the change (`prevBox`) and after it (the committed layout), so
   * the frame can be transformed from one to the other for 220ms while the
   * final layout stays crisp. Dragging is excluded: the pointer owns the
   * geometry then, and an animation on top of it would lag behind the cursor.
   */
  const prevBox = useRef({ x: win.x, y: win.y, w: win.w, h: win.h, maximized: win.maximized, tiled: win.tiled });
  useLayoutEffect(() => {
    const before = prevBox.current;
    prevBox.current = { x: win.x, y: win.y, w: win.w, h: win.h, maximized: win.maximized, tiled: win.tiled };
    const relayouted = before.maximized !== win.maximized || before.tiled !== win.tiled;
    if (!relayouted || !fx.openClose || drag || hidden || win.minimized) return;
    const el = winFx.ref.current;
    if (!el) return;
    const to = el.getBoundingClientRect();
    animateBox(
      el,
      { x: before.x, y: before.y, w: before.w, h: before.h },
      { x: to.x, y: to.y, w: to.width, h: to.height },
      { duration: 220 },
    );
  }, [win.maximized, win.tiled]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * The dock icon this window belongs to. Plasma's genie effect flies the
   * window into its launcher, so the effect needs that icon's box. Falls back
   * to the window's own titlebar when the dock is hidden (autohide, mobile).
   */
  const dockTarget = () => {
    const item = document.querySelector(`.dock-item[title="${APP_MAP[win.appId]?.name || ''}"]`);
    if (!item) return null;
    const r = item.getBoundingClientRect();
    return { x: r.x + 6, y: r.y + 6, w: r.width - 12, h: r.height - 12 };
  };

  // Animating a minimize keeps the window mounted for another ~300ms. A user
  // who clicks twice must not open two windows or minimize twice, so the
  // second click is swallowed by `busy`.
  const busy = useRef(false);

  const handleMinimize = (e) => {
    e?.stopPropagation();
    if (busy.current) return;
    if (!fx.minimize) return minimizeWindow(win.id);
    busy.current = true;
    focusWindow(win.id);
    winFx.minimize(dockTarget()).then(() => {
      busy.current = false;
      minimizeWindow(win.id);
      // Same acknowledgement as a launch: the window has arrived in the icon.
      if (fx.dockBounce) launchFeedback(win.appId);
    });
  };

  const handleClose = (e) => {
    e?.stopPropagation();
    if (busy.current) return;
    if (!fx.openClose) return closeWindow(win.id);
    busy.current = true;
    // Keep the element mounted while its shards fly, then let the store drop
    // it. `shatter` clones the frame and animates the clones, so the app inside
    // keeps rendering normally for those ~500ms.
    setClosing(true);
    winFx.close().then(() => closeWindow(win.id));
  };

  const clampToDesktop = useCallback(
    (x, y, w) => {
      // Keep a grabbable strip of the title bar on screen and never let it slide
      // under the top panel or the taskbar.
      const minX = -w + 120;
      const maxX = Math.max(minX, viewport.w - 120);
      const minY = topOffset;
      const maxY = Math.max(minY, viewport.h - bottomLimit - 44);
      return {
        x: Math.min(Math.max(x, minX), maxX),
        y: Math.min(Math.max(y, minY), maxY),
      };
    },
    [viewport, topOffset, bottomLimit],
  );

  const startDrag = (e) => {
    if (win.maximized) return;
    if (e.button !== 0) return;
    if (e.target.closest('.win-btn')) return;
    // Stop the browser from starting a native text/image drag: if it does, it
    // swallows every following mousemove and the window freezes mid-drag.
    e.preventDefault();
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
    setDrag({ startX, startY, ox: winRef.current.x, oy: winRef.current.y, w: winRef.current.w });
  };

  useEffect(() => {
    if (!drag) return;
    const onMove = (e) => {
      // Self-healing: if the release happened where we could not hear it (the
      // pointer left the window, the browser lost focus, ...), the button
      // state says so. Without this the window stayed latched to the cursor and
      // the *next* drag did nothing at all, because the old drag was still open.
      if (e.buttons === 0) {
        setDrag(null);
        setSnapZone(null);
        return;
      }
      // Update straight away instead of throttling through requestAnimationFrame:
      // rAF does not fire while the page is not painting, and any move dropped
      // that way left the window behind the cursor. React batches the renders.
      const dx = (e.clientX - drag.startX) / uiScale;
      const dy = (e.clientY - drag.startY) / uiScale;
      const { x, y } = clampToDesktop(drag.ox + dx, drag.oy + dy, drag.w || winRef.current.w);
      updateWindow(win.id, { x, y });
      // Edge snapping hint
      if (e.clientY < 6) setSnapZone('max');
      else if (e.clientX < 6) setSnapZone('left');
      else if (e.clientX > viewport.w - 6) setSnapZone('right');
      else setSnapZone(null);
    };
    const onUp = (e) => {
      const zone = snapRef.current;
      if (zone === 'max') {
        toggleMaximize(win.id);
      } else if (zone === 'left' || zone === 'right') {
        const w = Math.round(viewport.w / 2);
        const h = viewport.h - bottomLimit - topOffset;
        updateWindow(win.id, {
          maximized: false,
          tiled: zone,
          restore: { x: win.x, y: win.y, w: win.w, h: win.h },
          x: zone === 'left' ? 0 : w,
          y: topOffset,
          w,
          h,
        });
      }
      setDrag(null);
      setSnap(null);
    };
    const onBlur = () => {
      setDrag(null);
      setSnapZone(null);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [drag, updateWindow, toggleMaximize, clampToDesktop, viewport, topOffset, bottomLimit, uiScale]);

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
    const onUp = (e) => {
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
        ref={winFx.ref}
        className={clsx(
          'window',
          win.maximized && 'maximized',
          !active && 'inactive',
          !active && fx.dim && 'dimmed',
          drag && 'no-anim',
        )}
        style={style}
        onMouseDown={() => focusWindow(win.id)}
        aria-hidden={closing ? 'true' : undefined}
      >
        <div
          className="window-titlebar"
          onMouseDown={startDrag}
          onDoubleClick={() => toggleMaximize(win.id)}
        >
          {app && <AppIcon app={app} size={16} />}
          <div className="title">{win.title || app?.name}</div>
          <div className="win-controls">
            <button className="win-btn" title="Minimize" onClick={handleMinimize}>
              <Minus size={14} />
            </button>
            <button
              className="win-btn"
              title={win.maximized ? 'Restore' : 'Maximize'}
              onClick={() => toggleMaximize(win.id)}
            >
              {win.maximized ? <Copy size={12} style={{ transform: 'scaleX(-1)' }} /> : <Square size={11} />}
            </button>
            <button className="win-btn close" title="Close" onClick={handleClose}>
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
