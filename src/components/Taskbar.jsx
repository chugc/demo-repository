import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  LayoutGrid,
  Volume2,
  Wifi,
  BatteryFull,
  ChevronUp,
  Power,
  Lock,
  User,
  Download,
  HardDrive,
} from 'lucide-react';
import { useOS } from '../store.jsx';
import { APP_MAP, APPS } from '../lib/apps.js';
import { AppIcon } from './AppIcon.jsx';
import { clsx, clock, dateLong, formatBytes, formatSpeed } from '../lib/utils.js';
import { useDownloads } from '../lib/useDownloads.js';
import { vfs } from '../lib/vfs.js';

function WindowsLogo({ size = 22 }) {
  const cells = [];
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 2; c++) {
      cells.push(
        <rect
          key={`${r}${c}`}
          x={1 + c * 10.5}
          y={1 + r * 10.5}
          width={9}
          height={9}
          rx={1.6}
          fill="currentColor"
        />,
      );
    }
  }
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" aria-hidden>
      {cells}
    </svg>
  );
}

export default function Taskbar({ startOpen, setStartOpen, quickOpen, setQuickOpen }) {
  const { windows, focused, openApp, restoreWindow, minimizeWindow, prefs } = useOS();
  const [now, setNow] = useState(new Date());
  const [ping, setPing] = useState(14);
  const [showHidden, setShowHidden] = useState(false);
  const { runningTasks, totalSpeed } = useDownloads();
  const startRef = useRef(null);
  const quickRef = useRef(null);

  useEffect(() => {
    const t = setInterval(() => {
      setNow(new Date());
      setPing(9 + Math.round(Math.random() * 9));
    }, 1000);
    return () => clearInterval(t);
  }, []);

  // Close the flyouts on an outside click.
  useEffect(() => {
    if (!startOpen && !quickOpen) return;
    const onDown = (e) => {
      if (startRef.current?.contains(e.target) || quickRef.current?.contains(e.target)) return;
      if (e.target.closest('[data-tb-toggle]')) return;
      setStartOpen(false);
      setQuickOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [startOpen, quickOpen, setStartOpen, setQuickOpen]);

  const pinned = ['browser', 'files', 'dm', 'notepad', 'terminal'];
  const runningApps = Array.from(new Set(windows.map((w) => w.appId)));

  const byApp = (appId) => windows.filter((w) => w.appId === appId);

  const handleTaskClick = (appId) => {
    const list = byApp(appId);
    if (!list.length) return openApp(appId);
    const top = list.reduce((a, b) => (a.z > b.z ? a : b));
    if (list.some((w) => !w.minimized) && focused === top.id) {
      minimizeWindow(top.id);
    } else {
      restoreWindow(top.id);
    }
  };

  return (
    <div className="taskbar" ref={startRef}>
      <div className="taskbar-left">
        <button
          className={clsx('tb-btn', startOpen && 'active')}
          data-tb-toggle="start"
          title="Start"
          onClick={() => {
            setStartOpen((s) => !s);
            setQuickOpen(false);
          }}
        >
          <WindowsLogo size={21} />
        </button>
        <button className="tb-btn" title="Search" onClick={() => setStartOpen(true)}>
          <Search size={17} />
        </button>
        <button className="tb-btn" title="Task view" onClick={() => openApp('monitor')}>
          <LayoutGrid size={17} />
        </button>
      </div>

      <div className="tb-center" style={{ display: 'flex', gap: 2 }}>
        {pinned.map((id) => {
          const app = APP_MAP[id];
          const list = byApp(id);
          const isActive = list.some((w) => !w.minimized && w.id === focused);
          return (
            <button
              key={id}
              className={clsx('tb-btn', isActive && 'active')}
              title={app.name}
              onClick={() => handleTaskClick(id)}
            >
              <AppIcon app={app} size={25} radius={7} />
              {list.length > 0 && <span className="running-dot" />}
            </button>
          );
        })}

        {runningApps
          .filter((id) => !pinned.includes(id))
          .map((id) => {
            const app = APP_MAP[id];
            const list = byApp(id);
            const isActive = list.some((w) => !w.minimized && w.id === focused);
            return (
              <button
                key={id}
                className={clsx('tb-btn', isActive && 'active')}
                title={app.name}
                onClick={() => handleTaskClick(id)}
              >
                <AppIcon app={app} size={25} radius={7} />
                <span className="running-dot" />
              </button>
            );
          })}

        {runningTasks.length > 0 && (
          <button
            className="tb-btn"
            title={`${runningTasks.length} active download(s) · ${formatSpeed(totalSpeed)}`}
            onClick={() => openApp('dm')}
            style={{ marginLeft: 6 }}
          >
            <div
              style={{
                width: 26,
                height: 26,
                borderRadius: 8,
                display: 'grid',
                placeItems: 'center',
                background: 'color-mix(in srgb, var(--accent-2) 22%, transparent)',
                color: 'var(--accent-2)',
                position: 'relative',
              }}
            >
              <Download size={15} />
            </div>
            <span className="running-dot" />
            <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--accent-2)' }}>
              {formatSpeed(totalSpeed)}
            </span>
          </button>
        )}
      </div>

      <div className="taskbar-right" ref={quickRef}>
        <button className="tb-tray" title="Hidden icons" onClick={() => setShowHidden((s) => !s)}>
          <ChevronUp size={13} />
        </button>
        <button
          className="tb-tray"
          title="Network · Internet access"
          onClick={() => openApp('settings')}
        >
          <Wifi size={15} />
          <Volume2 size={15} />
          <BatteryFull size={16} />
        </button>
        <button
          className="tb-clock tb-keep"
          onClick={() => {
            setQuickOpen((q) => !q);
            setStartOpen(false);
          }}
        >
          <div className="mono">{clock(now)}</div>
          <small className="muted" style={{ fontSize: 11 }}>
            {now.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' })}
          </small>
        </button>
        <button className="tb-tray" title="Notifications" onClick={() => setQuickOpen(true)}>
          <div style={{ position: 'relative' }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.7 21a2 2 0 0 1-3.4 0" />
            </svg>
          </div>
        </button>
      </div>

      {startOpen && <StartMenu onClose={() => setStartOpen(false)} />}
      {quickOpen && <QuickPanel now={now} ping={ping} onClose={() => setQuickOpen(false)} />}
      {showHidden && <HiddenTray onClose={() => setShowHidden(false)} onOpenSettings={() => openApp('settings')} />}
    </div>
  );
}

function StartMenu({ onClose }) {
  const { openApp, prefs, closeAll, notify } = useOS();
  const [q, setQ] = useState('');
  const inputRef = useRef(null);
  useEffect(() => inputRef.current?.focus(), []);

  const recent = vfs.files().slice(0, 4);
  const filtered = q
    ? APPS.filter((a) => a.name.toLowerCase().includes(q.toLowerCase()))
    : APPS;

  return (
    <div className="start-menu" onMouseDown={(e) => e.stopPropagation()}>
      <div className="start-search">
        <Search size={15} />
        <input
          ref={inputRef}
          placeholder="Search apps, files and the web"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && filtered[0]) {
              openApp(filtered[0].id);
              onClose();
            }
          }}
        />
      </div>
      <div className="start-scroll">
        {!q && (
          <div className="start-section">
            <div className="start-head">
              Recent
              <button onClick={() => openApp('files')}>More</button>
            </div>
            <div className="start-recent">
              {recent.map((f) => (
                <button
                  key={f.id}
                  className="recent-row"
                  onClick={() => {
                    openApp('notepad', { fileId: f.id });
                    onClose();
                  }}
                >
                  <div
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 7,
                      background: 'var(--surface-3)',
                      display: 'grid',
                      placeItems: 'center',
                      flex: 'none',
                    }}
                  >
                    <Download size={14} className="muted" />
                  </div>
                  <div className="meta">
                    <strong>{f.name}</strong>
                    <small>{f.folder}</small>
                  </div>
                </button>
              ))}
              {!recent.length && <div className="muted" style={{ padding: 8 }}>No recent files yet</div>}
            </div>
          </div>
        )}

        <div className="start-section">
          <div className="start-head">
            {q ? 'Results' : 'All apps'}
            <button>Sort A–Z</button>
          </div>
          <div className="app-grid">
            {filtered.map((app) => (
              <button
                key={app.id}
                className="app-tile"
                onClick={() => {
                  openApp(app.id);
                  onClose();
                }}
              >
                <AppIcon app={app} size={34} />
                <span>{app.name}</span>
              </button>
            ))}
            {!filtered.length && <div className="muted" style={{ padding: 8 }}>Nothing matches “{q}”</div>}
          </div>
        </div>
      </div>

      <div className="start-footer">
        <button className="user-chip">
          <div className="avatar">{prefs.userName.slice(0, 1).toUpperCase()}</div>
          {prefs.userName}
        </button>
        <div className="row">
          <button
            className="power-btn"
            title="Sign out (refresh)"
            onClick={() => window.location.reload()}
          >
            <User size={16} />
          </button>
          <button
            className="power-btn"
            title="Lock — closes every window"
            onClick={() => {
              closeAll();
              notify({ title: 'Session locked', body: 'All windows closed. Your downloads keep running.' });
              onClose();
            }}
          >
            <Lock size={15} />
          </button>
          <button
            className="power-btn"
            title="Shut down — clears the demo data"
            onClick={() => {
              onClose();
              if (confirm('Shut down Chunarughat Govt. College and clear saved demo data?')) {
                localStorage.clear();
                window.location.reload();
              }
            }}
          >
            <Power size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

function QuickPanel({ now, ping, onClose }) {
  const { openApp, prefs, setPref } = useOS();
  const used = vfs.usedBytes();
  const cap = 512 * 1024 * 1024 * 1024;
  const battery = 78;

  return (
    <div className="quick-panel" onMouseDown={(e) => e.stopPropagation()}>
      <div className="qp-date">{dateLong(now)}</div>
      <div className="qp-time mono">{clock(now)}</div>

      <div className="qp-grid">
        <div className="qp-card">
          <small>Battery</small>
          <strong>{battery}%</strong>
          <div className="qp-meter">
            <i style={{ width: `${battery}%` }} />
          </div>
        </div>
        <div className="qp-card">
          <small>Storage</small>
          <strong>{formatBytes(used)}</strong>
          <div className="qp-meter">
            <i style={{ width: `${Math.min(100, (used / cap) * 100 + 4)}%` }} />
          </div>
        </div>
        <div className="qp-card">
          <small>Network</small>
          <strong>{ping} ms</strong>
          <div className="qp-meter">
            <i style={{ width: `${100 - Math.min(80, ping * 2)}%` }} />
          </div>
        </div>
      </div>

      <div className="row" style={{ marginTop: 12, gap: 6 }}>
        <button
          className={clsx('btn', 'sm')}
          style={{ flex: 1 }}
          onClick={() => setPref({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })}
        >
          {prefs.theme === 'dark' ? 'Light mode' : 'Dark mode'}
        </button>
        <button
          className="btn sm"
          style={{ flex: 1 }}
          onClick={() => {
            openApp('dm');
            onClose();
          }}
        >
          <Download size={13} /> Downloads
        </button>
        <button
          className="btn sm"
          style={{ flex: 1 }}
          onClick={() => {
            openApp('settings');
            onClose();
          }}
        >
          Settings
        </button>
      </div>
    </div>
  );
}

function HiddenTray({ onClose, onOpenSettings }) {
  return (
    <div
      className="menu"
      style={{ right: 12, bottom: 54, left: 'auto', top: 'auto' }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="menu-label">System tray</div>
      <button className="menu-item" onClick={onOpenSettings}>
        <Wifi size={14} /> Network — CGC Campus Wi-Fi
      </button>
      <button className="menu-item" onClick={onOpenSettings}>
        <Volume2 size={14} /> Speakers — 64%
      </button>
      <button className="menu-item" onClick={onOpenSettings}>
        <HardDrive size={14} /> CGC SSD — 78% free
      </button>
      <div className="menu-sep" />
      <button className="menu-item" onClick={onClose}>
        <ChevronUp size={14} style={{ transform: 'rotate(180deg)' }} /> Hide
      </button>
    </div>
  );
}
