import React, { useMemo, useState } from 'react';
import { Image as ImageIcon, Download, X, ChevronLeft, ChevronRight } from 'lucide-react';
import { useOS } from '../store.jsx';
import { vfs, downloadBlob } from '../lib/vfs.js';
import { formatBytes } from '../lib/utils.js';

// Pure CSS "photos" keep the bundle tiny and always available offline.
const GRADIENTS = [
  ['#0f2027', '#2c5364', '#00c9a7'],
  ['#42275a', '#734b6d', '#ff9a9e'],
  ['#243b55', '#141e30', '#4facfe'],
  ['#1e130c', '#9a8478', '#f7c873'],
  ['#134e5e', '#71b280', '#f5f7fa'],
  ['#2b1055', '#7597de', '#c471ed'],
  ['#232526', '#414345', '#f3a183'],
  ['#0b486b', '#f56217', '#ffd86f'],
  ['#3a1c71', '#d76d77', '#ffaf7b'],
];

export default function Photos({ win }) {
  const { notify } = useOS();
  const photos = useMemo(() => {
    const stored = vfs.files().filter((f) => ['images', 'photo'].includes(f.category) || /\.(png|jpe?g|webp|gif)$/i.test(f.name));
    const generated = GRADIENTS.map((g, i) => ({
      id: `gen-${i}`,
      name: ['Bloom', 'Dune', 'Tide', 'Canyon', 'Forest', 'Nebula', 'Slate', 'Ember', 'Aurora'][i] + '.jpg',
      size: 1_400_000 + i * 240_000,
      gradient: g,
      generated: true,
    }));
    return [...generated, ...stored];
  }, []);

  const initial = win.props?.fileId ? photos.findIndex((p) => p.id === win.props.fileId) : 0;
  const [index, setIndex] = useState(Math.max(0, initial));
  const [zoom, setZoom] = useState(false);
  const active = photos[index];

  const save = () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">${active.gradient
      .map((c, i) => `<stop offset="${i / (active.gradient.length - 1)}" stop-color="${c}"/>`)
      .join('')}</linearGradient></defs><rect width="1600" height="1000" fill="url(#g)"/></svg>`;
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    downloadBlob(URL.createObjectURL(blob), active.name.replace(/\.jpg$/, '.svg'));
    notify({ title: 'Photo saved', body: active.name });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#0d1014' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', borderBottom: '1px solid rgba(255,255,255,.08)', color: '#e6eaf0', flex: 'none' }}>
        <ImageIcon size={15} />
        <span style={{ fontSize: 12.5, fontWeight: 500 }}>{active?.name || 'No photo'}</span>
        <span style={{ fontSize: 11, opacity: 0.55 }}>{active?.size ? formatBytes(active.size) : ''}</span>
        <div style={{ flex: 1 }} />
        <button className="btn sm" style={{ background: 'rgba(255,255,255,.08)', borderColor: 'rgba(255,255,255,.16)', color: '#e6eaf0' }} onClick={save}>
          <Download size={13} /> Save
        </button>
        <button className="icon-btn" style={{ color: '#cfd6e0' }} onClick={() => setZoom((z) => !z)} title="Zoom">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="7" />
            <path d="m21 21-4.3-4.3M8 11h6" />
          </svg>
        </button>
      </div>

      <div style={{ flex: 1, position: 'relative', display: 'grid', placeItems: 'center', overflow: 'hidden', padding: 18 }}>
        {active && (
          <div
            style={{
              width: zoom ? '100%' : 'min(76%, 620px)',
              aspectRatio: '16 / 10',
              borderRadius: 10,
              background: `linear-gradient(155deg, ${active.gradient.join(', ')})`,
              boxShadow: '0 20px 50px rgba(0,0,0,.5)',
              transition: 'width .25s ease',
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                position: 'absolute',
                inset: 0,
                background: 'radial-gradient(70% 60% at 30% 20%, rgba(255,255,255,.24), transparent 65%)',
              }}
            />
          </div>
        )}
        {index > 0 && (
          <button
            className="icon-btn"
            style={{ position: 'absolute', left: 8, color: '#fff', background: 'rgba(255,255,255,.12)', width: 34, height: 34 }}
            onClick={() => setIndex((i) => i - 1)}
          >
            <ChevronLeft size={18} />
          </button>
        )}
        {index < photos.length - 1 && (
          <button
            className="icon-btn"
            style={{ position: 'absolute', right: 8, color: '#fff', background: 'rgba(255,255,255,.12)', width: 34, height: 34 }}
            onClick={() => setIndex((i) => i + 1)}
          >
            <ChevronRight size={18} />
          </button>
        )}
      </div>

      <div style={{ height: 78, display: 'flex', gap: 6, padding: '8px 12px', overflowX: 'auto', borderTop: '1px solid rgba(255,255,255,.08)', flex: 'none' }}>
        {photos.map((p, i) => (
          <button
            key={p.id}
            onClick={() => setIndex(i)}
            style={{
              width: 84,
              height: 54,
              borderRadius: 6,
              flex: 'none',
              background: `linear-gradient(150deg, ${p.gradient.join(', ')})`,
              border: i === index ? '2px solid #fff' : '2px solid transparent',
              opacity: i === index ? 1 : 0.72,
            }}
          />
        ))}
      </div>
    </div>
  );
}
