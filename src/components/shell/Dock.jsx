import React from 'react';
import { useOS } from '../../store.jsx';
import { APP_MAP } from '../../lib/apps.js';
import { AppIcon } from '../AppIcon.jsx';
import { clsx } from '../../lib/utils.js';

const PINNED = ['cyou', 'home', 'browser', 'files', 'dm', 'notepad', 'terminal', 'music', 'settings'];

/**
 * Ubuntu/COSMIC-style dock. Sits on the left edge (or bottom on small screens),
 * shows running dots and doubles as a launcher.
 */
export default function Dock() {
  const { windows, focused, openApp, restoreWindow, minimizeWindow, prefs, isMobile, fx, bouncingApp, launchFeedback } =
    useOS();

  const runningIds = Array.from(new Set(windows.map((w) => w.appId)));
  const extra = runningIds.filter((id) => !PINNED.includes(id));
  const items = [...PINNED, ...extra];
  const vertical = prefs.dockPosition === 'left' && !isMobile;

  const click = (e, appId) => {
    e.stopPropagation();
    // Plasma's launcher feedback: the icon acknowledges the press before the
    // window appears, so a 250ms open feels instant. The bounce is a CSS class
    // owned by the store, so the re-render that follows the launch cannot cut
    // it short.
    if (fx.dockBounce) launchFeedback(appId);
    const list = windows.filter((w) => w.appId === appId);
    if (!list.length) return openApp(appId);
    const top = list.reduce((a, b) => (a.z > b.z ? a : b));
    if (list.some((w) => !w.minimized) && focused === top.id) minimizeWindow(top.id);
    else restoreWindow(top.id);
  };

  return (
    <div
      className={clsx('dock', vertical ? 'vertical' : 'horizontal', prefs.dockAutoHide && 'autohide')}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {items.map((id) => {
        const app = APP_MAP[id];
        const list = windows.filter((w) => w.appId === id);
        const active = list.some((w) => !w.minimized && w.id === focused);
        if (!app) return null;
        return (
          <button
            key={id}
            className={clsx('dock-item', active && 'active', list.length > 0 && 'running', bouncingApp === id && 'bounce')}
            onClick={(e) => click(e, id)}
            title={app.name}
          >
            <AppIcon app={app} size={vertical ? 38 : 34} radius={10} />
            {list.length > 0 && <span className="dock-dot" />}
          </button>
        );
      })}
    </div>
  );
}
