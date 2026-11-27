import React, { useState } from 'react';
import {
  Palette,
  Monitor,
  Download,
  Info,
  Wifi,
  Bluetooth,
  Volume2,
  Moon,
  Sun,
  Trash2,
  Check,
  HardDrive,
  Cpu,
  Zap,
} from 'lucide-react';
import { useOS, ACCENTS } from '../store.jsx';
import { WALLPAPERS } from '../lib/apps.js';
import { useDownloads } from '../lib/useDownloads.js';
import { Switch, Segmented, SpeedGraph } from '../components/ui.jsx';
import { clsx, formatBytes, formatSpeed } from '../lib/utils.js';
import { vfs } from '../lib/vfs.js';

const SECTIONS = [
  { id: 'personalize', label: 'Personalization', icon: Palette },
  { id: 'display', label: 'Display & sound', icon: Monitor },
  { id: 'downloads', label: 'Downloads', icon: Download },
  { id: 'storage', label: 'Storage', icon: HardDrive },
  { id: 'about', label: 'About', icon: Info },
];

export default function Settings() {
  const os = useOS();
  const dl = useDownloads();
  const [section, setSection] = useState('personalize');
  const { prefs } = os;

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0, background: 'var(--surface)' }}>
      <div style={{ width: 208, flex: 'none', background: 'var(--surface-2)', borderRight: '1px solid var(--stroke)', padding: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '4px 6px 14px' }}>
          <div className="avatar">{prefs.userName.slice(0, 1)}</div>
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>{prefs.userName}</div>
            <div className="muted" style={{ fontSize: 10.5 }}>
              Local account
            </div>
          </div>
        </div>
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            className={clsx('dm-nav-item', section === s.id && 'active')}
            onClick={() => setSection(s.id)}
          >
            <s.icon size={14} />
            <span className="label">{s.label}</span>
          </button>
        ))}
      </div>

      <div style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: '20px 24px' }}>
        {section === 'personalize' && (
          <>
            <h2 style={h2}>Background</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(126px,1fr))', gap: 10 }}>
              {WALLPAPERS.map((w) => (
                <button
                  key={w.id}
                  onClick={() => os.setPref({ wallpaper: w.id })}
                  style={{
                    border: prefs.wallpaper === w.id ? '2px solid var(--accent)' : '2px solid var(--stroke)',
                    borderRadius: 9,
                    padding: 3,
                    background: 'var(--surface-2)',
                  }}
                >
                  <div className={`${w.className}`} style={{ height: 66, borderRadius: 6, backgroundSize: 'cover', position: 'relative' }} />
                  <div style={{ fontSize: 11.5, padding: '5px 4px 2px', display: 'flex', alignItems: 'center', gap: 5 }}>
                    {prefs.wallpaper === w.id && <Check size={11} style={{ color: 'var(--accent)' }} />}
                    {w.label}
                  </div>
                </button>
              ))}
            </div>

            <h2 style={{ ...h2, marginTop: 24 }}>Accent color</h2>
            <div className="row" style={{ gap: 8 }}>
              {Object.entries(ACCENTS).map(([key, a]) => (
                <button
                  key={key}
                  onClick={() => os.setPref({ accent: key })}
                  title={a.name}
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 8,
                    background: `linear-gradient(150deg, ${a.soft}, ${a.base})`,
                    border: prefs.accent === key ? '2.5px solid var(--text)' : '2px solid transparent',
                    display: 'grid',
                    placeItems: 'center',
                    color: '#fff',
                  }}
                >
                  {prefs.accent === key && <Check size={15} />}
                </button>
              ))}
            </div>

            <h2 style={{ ...h2, marginTop: 24 }}>Mode</h2>
            <Segmented
              value={prefs.theme}
              onChange={(theme) => os.setPref({ theme })}
              options={[
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
              ]}
            />

            <h2 style={{ ...h2, marginTop: 24 }}>Account</h2>
            <div className="field" style={{ maxWidth: 320 }}>
              <label>Display name</label>
              <input
                className="input"
                value={prefs.userName}
                onChange={(e) => os.setPref({ userName: e.target.value.slice(0, 22) || 'Arena' })}
              />
            </div>
          </>
        )}

        {section === 'display' && (
          <>
            <h2 style={h2}>Quick settings</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(140px,1fr))', gap: 10, maxWidth: 560 }}>
              {[
                { icon: Wifi, label: 'Wi-Fi', sub: 'Arena 5G', on: true },
                { icon: Bluetooth, label: 'Bluetooth', sub: 'Off', on: false },
                { icon: Volume2, label: 'Speakers', sub: '64%', on: true },
                { icon: prefs.theme === 'dark' ? Moon : Sun, label: 'Theme', sub: prefs.theme, on: true },
              ].map((t) => (
                <div
                  key={t.label}
                  style={{
                    border: '1px solid var(--stroke)',
                    background: t.on ? 'color-mix(in srgb, var(--accent) 10%, var(--surface-2))' : 'var(--surface-2)',
                    borderRadius: 9,
                    padding: 12,
                  }}
                >
                  <t.icon size={17} style={{ color: t.on ? 'var(--accent)' : 'var(--text-3)' }} />
                  <div style={{ fontSize: 12.5, fontWeight: 500, marginTop: 7 }}>{t.label}</div>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {t.sub}
                  </div>
                </div>
              ))}
            </div>

            <h2 style={{ ...h2, marginTop: 24 }}>Text size</h2>
            <div className="row" style={{ gap: 10, maxWidth: 380 }}>
              <span className="muted" style={{ fontSize: 11 }}>A</span>
              <input
                className="range"
                type="range"
                min={12}
                max={18}
                value={prefs.textScale || 13}
                onChange={(e) => os.setPref({ textScale: Number(e.target.value) })}
              />
              <span style={{ fontSize: 17 }}>A</span>
            </div>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
              Adjusts the desktop UI scale.
            </div>

            <h2 style={{ ...h2, marginTop: 24 }}>Motion</h2>
            <label className="row" style={{ gap: 10 }}>
              <Switch
                checked={prefs.reduceMotion}
                onChange={(v) => os.setPref({ reduceMotion: v })}
                label="Reduce motion"
              />
              <div>
                <div style={{ fontSize: 12.5 }}>Reduce animations</div>
                <div className="muted" style={{ fontSize: 11 }}>
                  Minimise window and menu transitions
                </div>
              </div>
            </label>
          </>
        )}

        {section === 'downloads' && (
          <>
            <h2 style={h2}>Download Manager</h2>
            <div className="row" style={{ gap: 10, marginBottom: 16 }}>
              <div className="qp-card" style={{ flex: 1 }}>
                <small>Connections</small>
                <strong>{dl.settings.connections}</strong>
              </div>
              <div className="qp-card" style={{ flex: 1 }}>
                <small>Concurrent</small>
                <strong>{dl.settings.maxConcurrent}</strong>
              </div>
              <div className="qp-card" style={{ flex: 1 }}>
                <small>Speed limit</small>
                <strong>{dl.settings.speedLimit ? formatSpeed(dl.settings.speedLimit) : 'Off'}</strong>
              </div>
              <div className="qp-card" style={{ flex: 1 }}>
                <small>Completed</small>
                <strong>{dl.completedCount}</strong>
              </div>
            </div>

            <div className="field" style={{ maxWidth: 420 }}>
              <label className="row" style={{ justifyContent: 'space-between' }}>
                <span>Default connections per file</span>
                <b className="mono">{dl.settings.connections}</b>
              </label>
              <input
                className="range"
                type="range"
                min={1}
                max={16}
                value={dl.settings.connections}
                onChange={(e) => dl.updateSettings({ connections: Number(e.target.value) })}
              />
            </div>

            <div className="field" style={{ maxWidth: 420, marginTop: 16 }}>
              <label className="row" style={{ justifyContent: 'space-between' }}>
                <span>Speed limit</span>
                <b className="mono">{dl.settings.speedLimit ? formatSpeed(dl.settings.speedLimit) : 'Unlimited'}</b>
              </label>
              <input
                className="range"
                type="range"
                min={0}
                max={12}
                step={0.5}
                value={dl.settings.speedLimit / (1024 * 1024)}
                onChange={(e) => dl.updateSettings({ speedLimit: Number(e.target.value) * 1024 * 1024 })}
              />
            </div>

            <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 460 }}>
              {[
                ['autoRetry', 'Auto-retry failed downloads'],
                ['soundOnComplete', 'Play a sound when a download completes'],
                ['startInQueue', 'Queue new downloads instead of starting them'],
              ].map(([key, label]) => (
                <label key={key} className="row" style={{ gap: 10 }}>
                  <Switch
                    checked={dl.settings[key]}
                    onChange={(v) => dl.updateSettings({ [key]: v })}
                    label={label}
                  />
                  <span style={{ fontSize: 12.5 }}>{label}</span>
                </label>
              ))}
            </div>

            <div style={{ marginTop: 22, display: 'flex', gap: 8 }}>
              <button className="btn" onClick={() => os.openApp('dm')}>
                <Download size={13} /> Open Download Manager
              </button>
              <button className="btn" onClick={() => dl.clearCompleted()}>
                <Trash2 size={13} /> Clear completed
              </button>
            </div>
          </>
        )}

        {section === 'storage' && (
          <>
            <h2 style={h2}>This device</h2>
            <div className="qp-card" style={{ maxWidth: 460 }}>
              <small>Arena SSD · 512 GB</small>
              <strong>{formatBytes(vfs.usedBytes() + 118 * 1024 * 1024 * 1024)} used</strong>
              <div className="qp-meter" style={{ height: 8, marginTop: 10 }}>
                <i style={{ width: '24%' }} />
              </div>
              <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>
                Demo files only take a few kilobytes — the rest is cosmetic.
              </div>
            </div>

            <h2 style={{ ...h2, marginTop: 24 }}>Downloads on disk</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 520 }}>
              {dl.tasks.slice(0, 6).map((t) => (
                <div
                  key={t.id}
                  className="row"
                  style={{ gap: 8, padding: '7px 10px', border: '1px solid var(--stroke)', borderRadius: 7, background: 'var(--surface-2)' }}
                >
                  <Download size={13} className="muted" />
                  <span style={{ flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t.name}
                  </span>
                  <span className="muted mono" style={{ fontSize: 10.5 }}>
                    {formatBytes(t.size)}
                  </span>
                </div>
              ))}
              {!dl.tasks.length && <div className="muted" style={{ fontSize: 12 }}>No downloads yet.</div>}
            </div>

            <div style={{ marginTop: 22 }}>
              <button
                className="btn"
                onClick={() => {
                  if (confirm('Delete every demo download and reset the file system?')) {
                    dl.resetAll();
                    vfs.reset();
                    os.notify({ title: 'Demo data cleared', body: 'Downloads and files were reset.' });
                  }
                }}
              >
                <Trash2 size={13} /> Reset demo data
              </button>
            </div>
          </>
        )}

        {section === 'about' && (
          <>
            <h2 style={h2}>Arena OS</h2>
            <div
              style={{
                border: '1px solid var(--stroke)',
                borderRadius: 10,
                padding: 18,
                maxWidth: 520,
                background: 'var(--surface-2)',
              }}
            >
              <div className="row" style={{ gap: 12 }}>
                <div
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 14,
                    background: 'linear-gradient(150deg,#4facfe,#00d4ff)',
                    display: 'grid',
                    placeItems: 'center',
                    color: '#fff',
                  }}
                >
                  <Zap size={24} />
                </div>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 600 }}>Arena OS 1.0.0</div>
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    Browser edition · build 2026.11.27
                  </div>
                </div>
              </div>

              <div style={{ marginTop: 16, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 11.5 }}>
                {[
                  ['Runtime', 'React 19 + esbuild'],
                  ['Renderer', 'CSS backdrop-filter'],
                  ['Storage', 'localStorage'],
                  ['Network', 'simulated'],
                ].map(([k, v]) => (
                  <div key={k}>
                    <div className="muted">{k}</div>
                    <div style={{ fontWeight: 500 }}>{v}</div>
                  </div>
                ))}
              </div>

              <div className="row" style={{ gap: 6, marginTop: 16, fontSize: 11, color: 'var(--text-3)' }}>
                <Cpu size={12} /> Everything runs locally in your tab. No files are uploaded.
              </div>
            </div>

            <div style={{ marginTop: 22, maxWidth: 520 }}>
              <div className="section-title" style={{ marginBottom: 8 }}>
                Live download activity
              </div>
              <SpeedGraph
                data={dl.tasks.find((t) => t.status === 'running')?.history || []}
                width={480}
                height={70}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const h2 = { fontSize: 15, fontWeight: 600, margin: '0 0 12px', letterSpacing: '-0.01em' };
