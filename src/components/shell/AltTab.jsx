import React from 'react';
import { useOS } from '../../store.jsx';
import { APP_MAP } from '../../lib/apps.js';
import { AppIcon } from '../AppIcon.jsx';
import { clsx } from '../../lib/utils.js';

/** GNOME-style Alt+Tab switcher overlay. */
export default function AltTab() {
  const { switcher, windows, focusWindow } = useOS();
  if (!switcher) return null;
  const items = switcher.ids.map((id) => windows.find((w) => w.id === id)).filter(Boolean);
  if (items.length < 2) return null;

  return (
    <div className="alttab">
      {items.map((w) => {
        const app = APP_MAP[w.appId];
        return (
          <button
            key={w.id}
            className={clsx('alttab-item', switcher.current === w.id && 'current')}
            onClick={() => focusWindow(w.id)}
          >
            <AppIcon app={app} size={44} radius={12} />
            <span>{w.title}</span>
          </button>
        );
      })}
    </div>
  );
}
