import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  Home,
  Star,
  Plus,
  Download,
  ShieldCheck,
  X,
  Lock,
  Music2,
  FileCode2,
  Film,
  Package,
  FileText,
  Image as ImageIcon,
  Sparkles,
} from 'lucide-react';
import { useOS } from '../store.jsx';
import { clsx } from '../lib/utils.js';

const SITES = [
  { id: 'home', url: 'arena://newtab', title: 'New tab' },
  { id: 'files', url: 'https://files.arenaos.dev/', title: 'Arena Files' },
  { id: 'media', url: 'https://media.arenaos.dev/', title: 'Media Library' },
  { id: 'dev', url: 'https://dev.arenaos.dev/', title: 'Dev Hub' },
];

const CATALOG = {
  files: {
    host: 'files.arenaos.dev',
    heading: 'Arena Files',
    blurb: 'Public mirrors for docs, fonts and assets. Click a download link and watch Download Manager take over.',
    icon: Package,
    items: [
      { name: 'arena-os-icons.zip', size: '12.4 MB', url: 'https://files.arenaos.dev/assets/arena-os-icons.zip' },
      { name: 'inter-font-family.pdf', size: '3.4 MB', url: 'https://files.arenaos.dev/type/inter-font-family.pdf' },
      { name: 'wallpaper-pack-4k.zip', size: '184 MB', url: 'https://files.arenaos.dev/walls/wallpaper-pack-4k.zip' },
      { name: 'source-map-tools.tar.gz', size: '7.1 MB', url: 'https://files.arenaos.dev/tools/source-map-tools.tar.gz' },
    ],
  },
  media: {
    host: 'media.arenaos.dev',
    heading: 'Media Library',
    blurb: 'Sample media used by the demo. Big files, perfect for testing 8 connections at once.',
    icon: Film,
    items: [
      { name: 'sintel-4k-trailer.mp4', size: '412 MB', url: 'https://media.arenaos.dev/movies/sintel-4k-trailer.mp4' },
      { name: 'tears-of-steel-1080p.mkv', size: '1.2 GB', url: 'https://media.arenaos.dev/movies/tears-of-steel-1080p.mkv' },
      { name: 'lofi-loop-01.mp3', size: '9.8 MB', url: 'https://media.arenaos.dev/audio/lofi-loop-01.mp3' },
      { name: 'ambient-bloom.flac', size: '48 MB', url: 'https://media.arenaos.dev/audio/ambient-bloom.flac' },
    ],
  },
  dev: {
    host: 'dev.arenaos.dev',
    heading: 'Dev Hub',
    blurb: 'Toolchain builds and sample datasets.',
    icon: FileCode2,
    items: [
      { name: 'node-runtime-linux-x64.tar.gz', size: '52 MB', url: 'https://dev.arenaos.dev/toolchain/node-runtime-linux-x64.tar.gz' },
      { name: 'arena-sdk-1.4.0.zip', size: '22 MB', url: 'https://dev.arenaos.dev/sdk/arena-sdk-1.4.0.zip' },
      { name: 'sample-database.sqlite', size: '88 MB', url: 'https://dev.arenaos.dev/data/sample-database.sqlite' },
      { name: 'release-notes.pdf', size: '640 KB', url: 'https://dev.arenaos.dev/docs/release-notes.pdf' },
    ],
  },
};

export default function Browser({ win }) {
  const { notify, openApp } = useOS();
  const [tabs, setTabs] = useState([{ id: 't1', title: 'New tab', url: 'arena://newtab' }]);
  const [activeId, setActiveId] = useState('t1');
  const [address, setAddress] = useState('arena://newtab');
  const [grabbed, setGrabbed] = useState(null);
  const seq = useRef(1);

  const active = tabs.find((t) => t.id === activeId) || tabs[0];
  const site = useMemo(() => {
    if (active.url === 'arena://newtab') return { id: 'home' };
    const entry = Object.entries(CATALOG).find(([, v]) => active.url.includes(v.host));
    return entry ? { id: entry[0], ...entry[1] } : { id: 'home' };
  }, [active.url]);

  const navigate = (url) => {
    const normalized = url.startsWith('arena://') || url.startsWith('http') ? url : `https://${url}`;
    setAddress(normalized);
    setTabs((ts) => ts.map((t) => (t.id === activeId ? { ...t, url: normalized, title: titleFor(normalized) } : t)));
  };

  const titleFor = (url) => {
    if (url === 'arena://newtab') return 'New tab';
    const entry = Object.values(CATALOG).find((c) => url.includes(c.host));
    return entry ? entry.heading : new URL(url).hostname;
  };

  const newTab = () => {
    seq.current += 1;
    const id = `t${seq.current}`;
    setTabs((ts) => [...ts, { id, title: 'New tab', url: 'arena://newtab' }]);
    setActiveId(id);
    setAddress('arena://newtab');
  };

  const closeTab = (id) => {
    setTabs((ts) => {
      const next = ts.filter((t) => t.id !== id);
      if (!next.length) return [{ id: 't1', title: 'New tab', url: 'arena://newtab' }];
      if (id === activeId) setActiveId(next[next.length - 1].id);
      return next;
    });
  };

  const switchTab = (t) => {
    setActiveId(t.id);
    setAddress(t.url);
  };

  const handleGrab = (item) => {
    setGrabbed(item);
  };

  const confirmGrab = (useDM) => {
    if (!grabbed) return;
    if (useDM) {
      openApp('dm', { prefill: { url: grabbed.url } });
      notify({
        title: 'Sent to Download Manager',
        body: `${grabbed.name} · ${grabbed.size}`,
        icon: Download,
      });
    } else {
      notify({ title: 'Saved to Downloads', body: `${grabbed.name} via browser` });
    }
    setGrabbed(null);
  };

  const catalog = CATALOG[site.id];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--surface)' }}>
      {/* tab strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: '6px 6px 0',
          background: 'var(--surface-2)',
          borderBottom: '1px solid var(--stroke)',
          flex: 'none',
        }}
      >
        {tabs.map((t) => (
          <div
            key={t.id}
            onClick={() => switchTab(t)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              height: 30,
              padding: '0 8px 0 10px',
              borderRadius: '7px 7px 0 0',
              fontSize: 11.5,
              maxWidth: 190,
              minWidth: 110,
              background: t.id === activeId ? 'var(--surface)' : 'transparent',
              border: t.id === activeId ? '1px solid var(--stroke)' : '1px solid transparent',
              borderBottom: 'none',
              cursor: 'default',
            }}
          >
            <div style={{ width: 12, height: 12, borderRadius: 3, background: 'linear-gradient(140deg,#4facfe,#00d4ff)', flex: 'none' }} />
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                closeTab(t.id);
              }}
              style={{ color: 'var(--text-3)', display: 'grid', placeItems: 'center' }}
            >
              <X size={12} />
            </button>
          </div>
        ))}
        <button className="btn ghost icon sm" onClick={newTab} title="New tab">
          <Plus size={14} />
        </button>
      </div>

      {/* toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: '6px 8px',
          borderBottom: '1px solid var(--stroke)',
          background: 'var(--surface)',
          flex: 'none',
        }}
      >
        <button className="btn ghost icon sm" onClick={() => navigate('arena://newtab')} title="Back">
          <ArrowLeft size={15} />
        </button>
        <button className="btn ghost icon sm" title="Forward">
          <ArrowRight size={15} />
        </button>
        <button className="btn ghost icon sm" onClick={() => navigate(active.url)} title="Reload">
          <RotateCw size={14} />
        </button>
        <button className="btn ghost icon sm" onClick={() => navigate('arena://newtab')} title="Home">
          <Home size={14} />
        </button>
        <form
          style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            navigate(address);
          }}
        >
          <div
            style={{
              flex: 1,
              height: 30,
              borderRadius: 15,
              border: '1px solid var(--stroke-strong)',
              background: 'var(--surface-2)',
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              padding: '0 12px',
            }}
          >
            <Lock size={12} className="muted" />
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              spellCheck={false}
              style={{ flex: 1, border: 0, outline: 0, background: 'none', fontSize: 12 }}
            />
            <ShieldCheck size={13} style={{ color: 'var(--ok)' }} />
          </div>
        </form>
        <button className="btn ghost icon sm" title="Bookmark">
          <Star size={14} />
        </button>
        <button className="btn sm primary" onClick={() => openApp('dm')}>
          <Download size={13} /> Downloads
        </button>
      </div>

      {/* page */}
      <div style={{ flex: 1, overflow: 'auto', background: 'var(--surface)' }}>
        {site.id === 'home' ? (
          <NewTab onOpen={(id) => navigate(SITES.find((s) => s.id === id).url)} />
        ) : (
          <div style={{ padding: '26px 30px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
              <catalog.icon size={20} style={{ color: 'var(--accent)' }} />
              <h2 style={{ margin: 0, fontSize: 20, letterSpacing: '-0.01em' }}>{catalog.heading}</h2>
            </div>
            <p style={{ margin: '0 0 18px', color: 'var(--text-2)', fontSize: 12.5, maxWidth: 620 }}>{catalog.blurb}</p>
            <div
              style={{
                border: '1px solid var(--stroke)',
                borderRadius: 10,
                overflow: 'hidden',
                maxWidth: 780,
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 100px 130px',
                  gap: 10,
                  padding: '8px 14px',
                  background: 'var(--surface-2)',
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--text-3)',
                  textTransform: 'uppercase',
                  letterSpacing: '.04em',
                }}
              >
                <span>File</span>
                <span>Size</span>
                <span />
              </div>
              {catalog.items.map((item, i) => (
                <div
                  key={item.name}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 100px 130px',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 14px',
                    borderTop: i ? '1px solid var(--stroke)' : 'none',
                    fontSize: 12.5,
                  }}
                >
                  <span className="row" style={{ gap: 8 }}>
                    <FileTypeIcon name={item.name} />
                    {item.name}
                  </span>
                  <span className="muted mono">{item.size}</span>
                  <button
                    className="btn sm"
                    onClick={() => handleGrab(item)}
                    onDoubleClick={() => openApp('dm', { prefill: { url: item.url } })}
                  >
                    <Download size={13} /> Download
                  </button>
                </div>
              ))}
            </div>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 12 }}>
              Hint: double-click a Download button to skip the dialog.
            </div>
          </div>
        )}
      </div>

      {grabbed && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'rgba(10,14,22,.45)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 20,
            padding: 20,
          }}
          onClick={() => setGrabbed(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(430px, 100%)',
              background: 'var(--mica-strong)',
              backdropFilter: 'blur(30px)',
              border: '1px solid var(--stroke-strong)',
              borderRadius: 12,
              boxShadow: 'var(--shadow-menu)',
              padding: 18,
            }}
          >
            <div className="row" style={{ gap: 10, marginBottom: 10 }}>
              <div style={{ width: 34, height: 34, borderRadius: 9, background: 'linear-gradient(150deg,#1fb6a6,#0f7dde)', display: 'grid', placeItems: 'center', color: '#fff' }}>
                <Download size={17} />
              </div>
              <div>
                <div style={{ fontWeight: 600 }}>Download this file?</div>
                <div className="muted" style={{ fontSize: 11.5 }}>Intercepted by Arena Download Assistant</div>
              </div>
            </div>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--stroke)', borderRadius: 8, padding: 10, marginBottom: 12 }}>
              <div style={{ fontSize: 12.5, fontWeight: 500, wordBreak: 'break-all' }}>{grabbed.name}</div>
              <div className="muted mono" style={{ fontSize: 11, marginTop: 3 }}>{grabbed.size} · 8 connections · resume supported</div>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" onClick={() => setGrabbed(null)}>Cancel</button>
              <button className="btn" onClick={() => confirmGrab(false)}>Browser download</button>
              <button className="btn primary" onClick={() => confirmGrab(true)}>
                <Download size={13} /> Use Download Manager
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function FileTypeIcon({ name }) {
  const ext = name.split('.').pop().toLowerCase();
  const map = {
    zip: [Package, '#a78bfa'],
    gz: [Package, '#a78bfa'],
    pdf: [FileText, '#f97316'],
    mp4: [Film, '#f43f5e'],
    mkv: [Film, '#f43f5e'],
    mp3: [Music2, '#ec4899'],
    flac: [Music2, '#ec4899'],
    png: [ImageIcon, '#10b981'],
    jpg: [ImageIcon, '#10b981'],
    sqlite: [FileCode2, '#38bdf8'],
  };
  const [Icon, color] = map[ext] || [FileText, '#94a3b8'];
  return <Icon size={14} style={{ color }} />;
}

function NewTab({ onOpen }) {
  return (
    <div style={{ padding: '40px 30px', maxWidth: 760, margin: '0 auto' }}>
      <div style={{ textAlign: 'center', marginBottom: 26 }}>
        <div
          style={{
            width: 56,
            height: 56,
            borderRadius: 16,
            margin: '0 auto 12px',
            background: 'linear-gradient(150deg,#4facfe,#00d4ff)',
            display: 'grid',
            placeItems: 'center',
            color: '#fff',
            boxShadow: '0 10px 24px rgba(30,140,255,.35)',
          }}
        >
          <Sparkles size={26} />
        </div>
        <h2 style={{ margin: 0, fontSize: 19, letterSpacing: '-0.01em' }}>Where do you want to go?</h2>
        <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
          Try one of these demo sites to trigger a download.
        </p>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10 }}>
        {[
          { id: 'files', label: 'Arena Files', sub: 'Docs, fonts, assets', icon: Package, color: '#a78bfa' },
          { id: 'media', label: 'Media Library', sub: 'Movies and audio', icon: Film, color: '#fb7185' },
          { id: 'dev', label: 'Dev Hub', sub: 'Toolchain builds', icon: FileCode2, color: '#38bdf8' },
        ].map((s) => (
          <button
            key={s.id}
            onClick={() => onOpen(s.id)}
            style={{
              border: '1px solid var(--stroke)',
              background: 'var(--surface-2)',
              borderRadius: 10,
              padding: 14,
              textAlign: 'left',
            }}
          >
            <s.icon size={18} style={{ color: s.color }} />
            <div style={{ fontWeight: 600, fontSize: 12.5, marginTop: 8 }}>{s.label}</div>
            <div className="muted" style={{ fontSize: 11.5 }}>{s.sub}</div>
          </button>
        ))}
      </div>
      <div
        style={{
          marginTop: 22,
          border: '1px dashed var(--stroke-strong)',
          borderRadius: 10,
          padding: 14,
          fontSize: 12,
          color: 'var(--text-2)',
        }}
      >
        Nothing here is a real website — the downloads are simulated locally, so your connection stays untouched.
      </div>
    </div>
  );
}
