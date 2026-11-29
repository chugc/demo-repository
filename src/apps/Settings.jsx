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
  Square,
  Minimize2,
  Layers,
  MousePointerClick,
} from 'lucide-react';
import { useOS, ACCENTS } from '../store.jsx';
import { WALLPAPERS } from '../lib/apps.js';
import { useDownloads } from '../lib/useDownloads.js';
import { Switch, Segmented, SpeedGraph } from '../components/ui.jsx';
import { clsx, formatBytes, formatSpeed } from '../lib/utils.js';
import { vfs } from '../lib/vfs.js';
import { canAnimate, spawnClickRipple } from '../lib/effects.js';
import { APP_VERSION, DEMO_URL, RELEASE_URL, REPO_URL } from '../lib/version.js';

const SECTIONS = [
  { id: 'desktop', label: 'Desktop', icon: Monitor },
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
        {section === 'desktop' && <DesktopSection />}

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
                onChange={(e) => os.setPref({ userName: e.target.value.slice(0, 22) || 'CGC' })}
              />
            </div>
          </>
        )}

        {section === 'display' && (
          <>
            <h2 style={h2}>Quick settings</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(140px,1fr))', gap: 10, maxWidth: 560 }}>
              {[
                { icon: Wifi, label: 'Wi-Fi', sub: 'CGC Campus Wi-Fi', on: true },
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
              Scales the whole desktop — panel, windows, icons and text together.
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
                  Turns every desktop effect off at once — the same switch your operating system's
                  “reduce motion” setting uses.
                </div>
              </div>
            </label>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
              Individual effects live in <b>Desktop → Desktop effects</b>.
            </div>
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
              <small>CGC SSD · 512 GB</small>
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
            <h2 style={h2}>CGC Download Manager</h2>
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
                  <div style={{ fontSize: 15, fontWeight: 600 }}>{`CGC Download Manager ${APP_VERSION}`}</div>
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    Browser edition · up to 100 parts per file
                  </div>
                </div>
              </div>

              <div style={{ marginTop: 16, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 11.5 }}>
                {[
                  ['Runtime', 'React 19 + esbuild'],
                  ['Renderer', 'CSS backdrop-filter'],
                  ['Storage', 'localStorage + IndexedDB'],
                  ['Network', 'real HTTP Range requests'],
                ].map(([k, v]) => (
                  <div key={k}>
                    <div className="muted">{k}</div>
                    <div style={{ fontWeight: 500 }}>{v}</div>
                  </div>
                ))}
              </div>

              <NativeInfo />

              <div className="row" style={{ gap: 6, marginTop: 16, fontSize: 11, color: 'var(--text-3)' }}>
                <Cpu size={12} /> Everything runs locally — no files are uploaded.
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

            <AboutSession />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Settings → About → this session. Its own component because the session
 * details need a hook (to ask the Electron preload), and the About tab can then
 * stay a plain fragment.
 */
function AboutSession() {
  const [native, setNative] = React.useState(null);
  React.useEffect(() => {
    if (window.cgc?.isNative) window.cgc.version().then(setNative).catch(() => {});
  }, []);

  return (
    <>
      <h2 style={{ ...h2, marginTop: 22 }}>About this session</h2>
      <div className="qp-card" style={{ maxWidth: 460 }}>
        <small>{native ? 'Native build' : 'Browser build'}</small>
        <strong>{native ? `Electron ${native.electron} · ${native.platform}` : 'Web app in a browser tab'}</strong>
        <div className="muted" style={{ fontSize: 11, marginTop: 6, lineHeight: 1.6 }}>
          {native
            ? 'Installed as a desktop application — packaged with electron-builder for .deb, .rpm, .AppImage and .tar.gz.'
            : 'For a standalone window install the Linux packages (deb / rpm / AppImage), or download the single HTML file and open it anywhere.'}
        </div>
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5 }}>
          <a className="link" href={`${RELEASE_URL}/tag/v${APP_VERSION}`} target="_blank" rel="noreferrer">
            Download packages &amp; the single-file build (v{APP_VERSION})
          </a>
          <a className="link" href={DEMO_URL} target="_blank" rel="noreferrer">
            Play the web demo
          </a>
          <a className="link" href={REPO_URL} target="_blank" rel="noreferrer">
            Source, issues and the browser extension
          </a>
        </div>
      </div>
    </>
  );
}

const h2 = { fontSize: 15, fontWeight: 600, margin: '0 0 12px', letterSpacing: '-0.01em' };

function NativeInfo() {
  const [info, setInfo] = React.useState(null);
  React.useEffect(() => {
    if (window.cgc?.isNative) window.cgc.version().then(setInfo).catch(() => {});
  }, []);
  if (!info) {
    return (
      <div className="row" style={{ gap: 6, marginTop: 12, fontSize: 11, color: 'var(--text-3)' }}>
        <Zap size={12} /> Running in a browser tab — install the native build for a standalone window.
      </div>
    );
  }
  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--stroke)', fontSize: 11.5 }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Native runtime</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {[
          ['Electron', info.electron],
          ['Chromium', info.chrome],
          ['Node', info.node],
          ['Platform', `${info.platform}/${info.arch}`],
        ].map(([k, v]) => (
          <div key={k}>
            <div className="muted">{k}</div>
            <div className="mono">{v}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Settings → Desktop → Effects. The same list Plasma's System Settings shows,
 * with a one-line "what you will actually see" under each, because an effects
 * switch that the user cannot picture is a switch nobody turns on.
 *
 * Each tile carries a live mini-preview: clicking it replays that effect on the
 * tile itself, so the value of the switch is visible before the window closes.
 */
const EFFECTS = [
  {
    key: 'openClose',
    name: 'Scale',
    icon: Square,
    desc: 'New windows grow out of their own frame; closing ones shrink away.',
  },
  {
    key: 'minimize',
    name: 'Genie',
    icon: Minimize2,
    desc: 'A window flies down into its dock icon and comes back from it.',
  },
  {
    key: 'slide',
    name: 'Slide',
    icon: Layers,
    desc: 'Switching workspace slides the desktop instead of cutting to it.',
  },
  {
    key: 'dim',
    name: 'Dim inactive',
    icon: Moon,
    desc: 'Windows in the background step back so the focused one reads first.',
  },
  {
    key: 'clickRipple',
    name: 'Mouse click',
    icon: MousePointerClick,
    desc: 'A ring spreads from the pointer on every click — handy in screen shares.',
  },
  {
    key: 'dockBounce',
    name: 'Launcher feedback',
    icon: Zap,
    desc: 'A dock icon bounces the moment you launch it.',
  },
];

function EffectsPanel() {
  const os = useOS();
  const { prefs } = os;
  const fx = prefs.fx || {};
  const off = prefs.reduceMotion;
  const set = (key, value) => os.setPref({ fx: { ...(prefs.fx || {}), [key]: value } });

  const preview = (key, el) => {
    if (!el || off || !canAnimate()) return;
    try {
      if (key === 'openClose' || key === 'dockBounce' || key === 'slide') {
        el.animate(
          [
            { transform: 'translateY(0) scale(1)', opacity: 1 },
            { transform: 'translateY(-6px) scale(1.03)', opacity: 0.95, offset: 0.4 },
            { transform: 'translateY(0) scale(1)', opacity: 1 },
          ],
          { duration: 420, easing: 'cubic-bezier(0.3, 1.3, 0.4, 1)' },
        );
      } else if (key === 'dim') {
        el.animate(
          [{ filter: 'brightness(1)' }, { filter: 'brightness(0.72) saturate(0.8)' }, { filter: 'brightness(1)' }],
          { duration: 700, easing: 'ease-in-out' },
        );
      } else {
        const r = el.getBoundingClientRect();
        spawnClickRipple(r.x + r.width / 2, r.y + r.height / 2);
      }
    } catch {
      /* ignore */
    }
  };

  return (
    <>
      <h2 style={{ ...h2, marginTop: 22 }}>Desktop effects</h2>
      <div className="fx-grid">
        {EFFECTS.map((e) => {
          const Icon = e.icon;
          const on = !!fx[e.key] && !off;
          return (
            <div
              key={e.key}
              data-fx={e.key}
              className={clsx('fx-card', on && 'on', off && 'blocked')}
              onClick={(ev) => preview(e.key, ev.currentTarget)}
            >
              <div className="fx-card-head">
                <span className="fx-badge">
                  <Icon size={14} />
                </span>
                <b>{e.name}</b>
                <Switch
                  checked={!!fx[e.key]}
                  onChange={(v) => {
                    set(e.key, v);
                    if (v) preview(e.key, document.querySelector(`.fx-card[data-fx="${e.key}"]`));
                  }}
                  label={`${e.name} effect`}
                />
              </div>
              <p>{e.desc}</p>
              {off && <small className="fx-off">Off — “Reduce animations” is on.</small>}
            </div>
          );
        })}
      </div>
      <div className="muted" style={{ fontSize: 11.5, marginTop: 8, lineHeight: 1.55 }}>
        These are real KWin-style effects, not CSS hover states: windows are scaled and translated on
        the compositor, so a smoke test in this repo asserts a window actually animates while it
        opens. Click a tile to replay its effect.
      </div>
    </>
  );
}

/** GNOME/COSMIC-style desktop preferences. */
function DesktopSection() {
  const os = useOS();
  const { prefs } = os;
  const [native, setNative] = React.useState(null);
  React.useEffect(() => {
    if (window.cgc?.isNative) window.cgc.version().then(setNative).catch(() => {});
  }, []);

  return (
    <>
      <h2 style={h2}>Desktop shell</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 10, maxWidth: 560 }}>
        {[
          {
            id: 'gnome',
            name: 'GNOME / COSMIC',
            desc: 'Top panel, Activities, workspaces, dock, lock screen',
            swatch: 'linear-gradient(150deg,#1c2230,#2d3a52)',
          },
          {
            id: 'windows',
            name: 'Windows 11',
            desc: 'Bottom taskbar, start menu, tray flyouts',
            swatch: 'linear-gradient(150deg,#0b3d91,#4cc2ff)',
          },
        ].map((shell) => (
          <button
            key={shell.id}
            onClick={() => os.setPref({ shell: shell.id })}
            style={{
              textAlign: 'left',
              border: prefs.shell === shell.id ? '2px solid var(--accent)' : '1px solid var(--stroke)',
              borderRadius: 10,
              padding: 3,
              background: 'var(--surface-2)',
            }}
          >
            <div style={{ height: 62, borderRadius: 7, background: shell.swatch, position: 'relative', overflow: 'hidden' }}>
              {shell.id === 'gnome' ? (
                <>
                  <span style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 7, background: 'rgba(255,255,255,.22)' }} />
                  <span style={{ position: 'absolute', left: 4, top: 14, bottom: 6, width: 8, borderRadius: 4, background: 'rgba(255,255,255,.24)' }} />
                  <span style={{ position: 'absolute', left: 18, top: 16, right: 8, height: 34, borderRadius: 4, background: 'rgba(255,255,255,.16)' }} />
                </>
              ) : (
                <>
                  <span style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 7, background: 'rgba(255,255,255,.24)' }} />
                  <span style={{ position: 'absolute', left: 18, top: 12, right: 8, height: 34, borderRadius: 4, background: 'rgba(255,255,255,.16)' }} />
                </>
              )}
            </div>
            <div style={{ padding: '7px 8px 6px' }}>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{shell.name}</div>
              <div className="muted" style={{ fontSize: 10.5, lineHeight: 1.45 }}>
                {shell.desc}
              </div>
            </div>
          </button>
        ))}
      </div>

      <h2 style={{ ...h2, marginTop: 22 }}>Workspaces</h2>
      <Segmented
        value={String(prefs.workspaces)}
        onChange={(v) => os.setPref({ workspaces: Number(v) })}
        options={[1, 2, 3, 4, 6].map((n) => ({ value: String(n), label: String(n) }))}
      />
      <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
        Switch with <b>Super + 1…6</b>, or drag window thumbnails between workspaces in Activities.
      </div>

      <h2 style={{ ...h2, marginTop: 22 }}>Dock</h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 460 }}>
        <div className="row" style={{ gap: 8, justifyContent: 'space-between' }}>
          <span style={{ fontSize: 12.5 }}>Position</span>
          <Segmented
            value={prefs.dockPosition}
            onChange={(v) => os.setPref({ dockPosition: v })}
            options={[
              { value: 'left', label: 'Left' },
              { value: 'bottom', label: 'Bottom' },
            ]}
          />
        </div>
        <label className="row" style={{ gap: 10 }}>
          <Switch checked={prefs.dockAutoHide} onChange={(v) => os.setPref({ dockAutoHide: v })} label="Auto hide dock" />
          <span style={{ fontSize: 12.5 }}>Auto-hide the dock</span>
        </label>
        <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
          The dock sits on the bottom edge like a KDE Plasma panel. Maximised windows and desktop icons
          stop above it, and <b>Super + T</b> arranges every open window in a grid.
        </div>

        <EffectsPanel />
        <label className="row" style={{ gap: 10 }}>
          <Switch checked={prefs.showSeconds} onChange={(v) => os.setPref({ showSeconds: v })} label="Clock seconds" />
          <span style={{ fontSize: 12.5 }}>Show seconds in the top bar clock</span>
        </label>
      </div>

      <h2 style={{ ...h2, marginTop: 22 }}>Session</h2>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn" onClick={os.lock}>
          <Moon size={13} /> Lock screen
        </button>
        <button className="btn" onClick={() => os.setOverview(true)}>
          <Monitor size={13} /> Activities
        </button>
        {native && (
          <button className="btn" onClick={() => window.cgc?.toggleFullscreen()}>
            <Monitor size={13} /> Toggle fullscreen
          </button>
        )}
      </div>

    </>
  );
}
