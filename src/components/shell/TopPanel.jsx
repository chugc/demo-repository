import React, { useEffect, useRef, useState } from 'react';
import {
  Wifi,
  Volume2,
  BatteryFull,
  Bluetooth,
  Lock,
  Settings as SettingsIcon,
  Power,
  Search,
  ChevronRight,
  Monitor,
  Moon,
  Sun,
  Download,
  Bell,
  LogOut,
  Maximize2,
  Accessibility,
} from 'lucide-react';
import { useOS } from '../../store.jsx';
import { clsx, clock, clockSeconds, dateLong, formatSpeed, formatBytes } from '../../lib/utils.js';
import { useDownloads } from '../../lib/useDownloads.js';
import { APP_MAP } from '../../lib/apps.js';
import { AppIcon } from '../AppIcon.jsx';
import { Switch, SpeedGraph, Segmented } from '../ui.jsx';
import { vfs } from '../../lib/vfs.js';

/** GNOME-style single top bar: Activities | clock | tray → quick settings menu. */
export default function TopPanel() {
  const {
    prefs,
    setPref,
    openApp,
    setOverview,
    overview,
    activeWorkspace,
    switchWorkspace,
    lock,
    notify,
    closeAll,
  } = useOS();
  const dl = useDownloads();
  const [now, setNow] = useState(new Date());
  const [menu, setMenu] = useState(null); // 'quick' | 'clock' | 'user'
  const wrapRef = useRef(null);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), prefs.showSeconds ? 1000 : 15000);
    return () => clearInterval(t);
  }, [prefs.showSeconds]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e) => {
      if (!wrapRef.current?.contains(e.target)) setMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menu]);

  const battery = 78;

  return (
    <div className="gpanel" ref={wrapRef} onMouseDown={(e) => e.stopPropagation()}>
      <div className="gpanel-left">
        <button
          className={clsx('gpanel-btn activities', overview && 'active')}
          onClick={() => setOverview(!overview)}
          title="Activities (Super)"
        >
          Activities
        </button>
        <div className="gpanel-workspaces" title="Workspaces (Super+1…4)">
          {Array.from({ length: Math.max(1, prefs.workspaces) }).map((_, i) => (
            <button
              key={i}
              className={clsx('ws-dot', activeWorkspace === i && 'active')}
              onClick={() => switchWorkspace(i)}
              aria-label={`Workspace ${i + 1}`}
            />
          ))}
        </div>
      </div>

      <button className="gpanel-clock" onClick={() => setMenu(menu === 'clock' ? null : 'clock')}>
        {prefs.showSeconds ? clockSeconds(now) : clock(now)}
        <span className="gpanel-date">{now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span>
      </button>

      <div className="gpanel-right">
        {dl.runningTasks.length > 0 && (
          <button className="gpanel-btn downloads" onClick={() => openApp('dm')} title="Download Manager">
            <Download size={13} />
            <span className="mono">{formatSpeed(dl.totalSpeed)}</span>
          </button>
        )}
        <button className="gpanel-btn icon" title="Network — CGC Campus Wi-Fi">
          <Wifi size={14} />
        </button>
        <button className="gpanel-btn icon" title="Volume 64%">
          <Volume2 size={14} />
        </button>
        <button className="gpanel-btn icon" title={`Battery ${battery}%`}>
          <BatteryFull size={15} />
        </button>
        <button
          className="gpanel-btn tray"
          onClick={() => setMenu(menu === 'quick' ? null : 'quick')}
          title="System menu"
        >
          <ChevronRight size={13} style={{ transform: menu === 'quick' ? 'rotate(90deg)' : undefined, transition: 'transform .15s' }} />
        </button>
      </div>

      {menu === 'clock' && (
        <div className="gmenu calendar-menu" onMouseDown={(e) => e.stopPropagation()}>
          <div className="cal-head">
            <div className="cal-date">{dateLong(now)}</div>
            <div className="cal-time mono">{prefs.showSeconds ? clockSeconds(now) : clock(now)}</div>
          </div>
          <CalendarMonth date={now} />
          <div className="menu-sep" />
          <div className="cal-events">
            <div className="section-title" style={{ marginBottom: 6 }}>
              Today
            </div>
            <div className="cal-event">
              <span className="dot" />
              {dl.runningTasks.length ? `${dl.runningTasks.length} download(s) in progress` : 'No downloads running'}
            </div>
            <div className="cal-event">
              <span className="dot purple" />
              {vfs.files().length} files in the virtual file system
            </div>
          </div>
        </div>
      )}

      {menu === 'quick' && (
        <div className="gmenu quick-menu" onMouseDown={(e) => e.stopPropagation()}>
          <div className="quick-head">
            <div className="avatar" style={{ width: 32, height: 32 }}>
              {prefs.userName.slice(0, 1).toUpperCase()}
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{prefs.userName}</div>
              <div className="muted" style={{ fontSize: 10.5 }}>
                CGC Linux
              </div>
            </div>
            <button className="icon-btn" title="Settings" onClick={() => openApp('settings')}>
              <SettingsIcon size={15} />
            </button>
            <button className="icon-btn" title="Lock screen" onClick={lock}>
              <Lock size={15} />
            </button>
            <button
              className="icon-btn danger"
              title="Shut down"
              onClick={() => {
                setMenu(null);
                if (confirm('Shut down Chunarughat Govt. College and clear saved demo data?')) {
                  localStorage.clear();
                  window.location.reload();
                }
              }}
            >
              <Power size={15} />
            </button>
          </div>

          <div className="quick-tiles">
            {[
              { icon: Wifi, label: 'Wi-Fi', sub: 'CGC Campus Wi-Fi', on: true },
              { icon: Bluetooth, label: 'Bluetooth', sub: 'Off', on: false },
              { icon: prefs.theme === 'dark' ? Moon : Sun, label: 'Dark style', sub: prefs.theme, on: prefs.theme === 'dark' },
              { icon: Accessibility, label: 'Motion', sub: prefs.reduceMotion ? 'reduced' : 'full', on: !prefs.reduceMotion },
            ].map((t) => (
              <button
                key={t.label}
                className={clsx('quick-tile', t.on && 'on')}
                onClick={() => {
                  if (t.label === 'Dark style') setPref({ theme: prefs.theme === 'dark' ? 'light' : 'dark' });
                  if (t.label === 'Motion') setPref({ reduceMotion: !prefs.reduceMotion });
                }}
              >
                <t.icon size={16} />
                <div>
                  <b>{t.label}</b>
                  <small>{t.sub}</small>
                </div>
              </button>
            ))}
          </div>

          <div className="quick-slider">
            <Volume2 size={14} className="muted" />
            <input className="range" type="range" defaultValue={64} />
          </div>

          <div className="quick-stats">
            <div>
              <small>Speed</small>
              <b className="mono">{formatSpeed(dl.totalSpeed)}</b>
            </div>
            <div>
              <small>Active</small>
              <b className="mono">{dl.activeCount}</b>
            </div>
            <div>
              <small>Storage</small>
              <b className="mono">{formatBytes(vfs.usedBytes())}</b>
            </div>
          </div>

          <div className="quick-graph">
            <SpeedGraph
              data={(dl.runningTasks[0]?.history || []).map((h) => ({ speed: h.speed }))}
              width={268}
              height={40}
            />
          </div>

          <div className="quick-actions">
            <button className="btn sm" onClick={() => openApp('settings')}>
              <SettingsIcon size={13} /> Settings
            </button>
            <button className="btn sm" onClick={() => openApp('monitor')}>
              <Monitor size={13} /> System
            </button>
            <button
              className="btn sm"
              onClick={() => {
                closeAll();
                notify({ title: 'Signed out', body: 'All windows closed, downloads keep running.' });
                setMenu(null);
              }}
            >
              <LogOut size={13} /> Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function CalendarMonth({ date }) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const first = new Date(year, month, 1);
  const startDay = (first.getDay() + 6) % 7; // Monday first
  const days = new Date(year, month + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < startDay; i++) cells.push(null);
  for (let d = 1; d <= days; d++) cells.push(d);
  return (
    <div className="cal-grid">
      {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
        <span key={`h${i}`} className="cal-dow">
          {d}
        </span>
      ))}
      {cells.map((d, i) => (
        <span
          key={i}
          className={clsx('cal-day', d === date.getDate() && 'today', !d && 'empty')}
        >
          {d || ''}
        </span>
      ))}
    </div>
  );
}
