import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useOS } from '../../store.jsx';
import { APPS, APP_MAP } from '../../lib/apps.js';
import { AppIcon } from '../AppIcon.jsx';
import { clsx } from '../../lib/utils.js';
import { vfs } from '../../lib/vfs.js';

/**
 * GNOME's overview: every open window shrinks into a live-ish thumbnail grid on
 * top of the wallpaper, a search entry filters apps, and the workspace strip on
 * the right lets you jump between desktops.
 */
export default function Overview() {
  const {
    windows,
    activeWorkspace,
    switchWorkspace,
    prefs,
    setOverview,
    openApp,
    focusWindow,
    moveWindowToWorkspace,
    closeWindow,
  } = useOS();
  const [q, setQ] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const results = useMemo(() => {
    if (!q.trim()) return APPS;
    const needle = q.toLowerCase();
    return APPS.filter((a) => a.name.toLowerCase().includes(needle));
  }, [q]);

  const files = useMemo(() => (q.trim() ? vfs.files().filter((f) => f.name.toLowerCase().includes(q.toLowerCase())).slice(0, 4) : []), [q]);

  const ws = Array.from({ length: Math.max(1, prefs.workspaces) });

  return (
    <div
      className="overview"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && setOverview(false)}
    >
      <div className="ov-search">
        <Search size={15} className="muted" />
        <input
          ref={inputRef}
          placeholder="Type to search apps and files…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOverview(false);
            if (e.key === 'Enter' && results[0]) openApp(results[0].id);
          }}
        />
        {q && (
          <button className="icon-btn" onClick={() => setQ('')}>
            <X size={14} />
          </button>
        )}
      </div>

      <div className="ov-body">
        <div className="ov-main">
          {windows.length > 0 && !q && (
            <>
              <div className="ov-label">
                Windows
                <span className="muted">drag a thumbnail onto a workspace to move it</span>
              </div>
              <div className="ov-windows">
                {windows
                  .filter((w) => w.workspace === activeWorkspace)
                  .map((w) => {
                    const app = APP_MAP[w.appId];
                    return (
                      <div
                        key={w.id}
                        className="ov-card"
                        draggable
                        onDragStart={(e) => e.dataTransfer.setData('text/plain', w.id)}
                        onClick={() => {
                          focusWindow(w.id);
                          setOverview(false);
                        }}
                        onMouseEnter={() => {}}
                      >
                        <div className="ov-thumb">
                          <div className="ov-thumb-bar">
                            <AppIcon app={app} size={13} />
                            <span>{w.title}</span>
                            <button
                              className="ov-close"
                              title="Close"
                              onClick={(e) => {
                                e.stopPropagation();
                                closeWindow(w.id);
                              }}
                            >
                              <X size={11} />
                            </button>
                          </div>
                          <div className="ov-thumb-body">
                            <ThumbPreview appId={w.appId} />
                          </div>
                        </div>
                        <div className="ov-caption">{w.title}</div>
                      </div>
                    );
                  })}
                {!windows.some((w) => w.workspace === activeWorkspace) && (
                  <div className="ov-empty">No windows on this workspace</div>
                )}
              </div>
            </>
          )}

          <div className="ov-label" style={{ marginTop: windows.length && !q ? 14 : 0 }}>
            {q ? 'Results' : 'Apps'}
          </div>
          <div className="ov-apps">
            {results.map((app) => (
              <button key={app.id} className="ov-app" onClick={() => openApp(app.id)}>
                <AppIcon app={app} size={34} />
                <span>{app.name}</span>
              </button>
            ))}
            {!results.length && <div className="muted" style={{ padding: 10 }}>No app matches “{q}”</div>}
          </div>

          {files.length > 0 && (
            <>
              <div className="ov-label" style={{ marginTop: 12 }}>
                Files
              </div>
              <div className="ov-files">
                {files.map((f) => (
                  <button key={f.id} className="ov-file" onClick={() => openApp('notepad', { fileId: f.id })}>
                    {f.name}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="ov-workspaces">
          {ws.map((_, i) => (
            <div
              key={i}
              className={clsx('ov-ws', activeWorkspace === i && 'active')}
              onClick={() => switchWorkspace(i)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                const id = e.dataTransfer.getData('text/plain');
                if (id) moveWindowToWorkspace(id, i);
              }}
            >
              <div className="ov-ws-thumb">
                {windows
                  .filter((w) => w.workspace === i)
                  .slice(0, 4)
                  .map((w) => (
                    <span key={w.id} className="ov-ws-chip" />
                  ))}
              </div>
              <span>Workspace {i + 1}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A tiny, deliberately abstract preview of the app's content. */
function ThumbPreview({ appId }) {
  if (appId === 'dm') {
    return (
      <div className="thumb-dm">
        {[72, 48, 88].map((w, i) => (
          <div key={i} className="thumb-row">
            <span className="thumb-dot" />
            <div>
              <div className="thumb-line" style={{ width: `${60 + i * 8}%` }} />
              <div className="thumb-track">
                <i style={{ width: `${w}%` }} />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (appId === 'browser') {
    return (
      <div className="thumb-browser">
        <div className="thumb-urlbar" />
        <div className="thumb-hero" />
        <div className="thumb-line" style={{ width: '70%' }} />
        <div className="thumb-line" style={{ width: '45%' }} />
      </div>
    );
  }
  if (appId === 'terminal') {
    return (
      <div className="thumb-term">
        <span>cgc@college ~$ neofetch</span>
        <span className="dim">OS: CGC Linux</span>
        <span className="dim">Kernel: React 19</span>
        <span>cgc@college ~$ ▊</span>
      </div>
    );
  }
  return (
    <div className="thumb-generic">
      <div className="thumb-line" style={{ width: '55%' }} />
      <div className="thumb-line" style={{ width: '86%' }} />
      <div className="thumb-line" style={{ width: '72%' }} />
      <div className="thumb-line" style={{ width: '64%' }} />
    </div>
  );
}
