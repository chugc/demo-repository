import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, SkipBack, SkipForward, Volume2, Music4, Shuffle, Repeat } from 'lucide-react';
import { clsx } from '../lib/utils.js';

const TRACKS = [
  { id: 1, title: 'Aurora Drift', artist: 'Nova Fields', album: 'Night Shapes', duration: 214, hue: ['#6d5dfc', '#38bdf8'] },
  { id: 2, title: 'Glass Harbour', artist: 'Mira Okada', album: 'Coastline', duration: 187, hue: ['#f472b6', '#fbbf24'] },
  { id: 3, title: 'Slow Compiler', artist: 'Null Pointer', album: 'Build Errors', duration: 241, hue: ['#34d399', '#0ea5e9'] },
  { id: 4, title: 'Midnight Ferry', artist: 'Kite & Co', album: 'Blue Hour', duration: 198, hue: ['#a78bfa', '#ec4899'] },
  { id: 5, title: 'Segment Eight', artist: 'Download Club', album: 'Parallel', duration: 226, hue: ['#22d3ee', '#2dd4bf'] },
];

function fmt(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function Music() {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [vol, setVol] = useState(72);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState(true);
  const [level, setLevel] = useState(Array(18).fill(6));
  const raf = useRef(null);
  const last = useRef(0);

  const track = TRACKS[index];

  useEffect(() => {
    if (!playing) return;
    last.current = performance.now();
    const step = (now) => {
      const dt = (now - last.current) / 1000;
      last.current = now;
      setPos((p) => {
        const next = p + dt;
        if (next >= track.duration) {
          if (repeat) return 0;
          setPlaying(false);
          return track.duration;
        }
        return next;
      });
      setLevel((l) => l.map(() => 4 + Math.random() * (playing ? 30 : 4)));
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, track.duration, repeat]);

  const skip = (dir) => {
    let next = index + dir;
    if (shuffle) next = Math.floor(Math.random() * TRACKS.length);
    if (next < 0) next = TRACKS.length - 1;
    if (next >= TRACKS.length) next = 0;
    setIndex(next);
    setPos(0);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--surface)' }}>
      <div style={{ padding: 18, display: 'flex', gap: 16, alignItems: 'center', flex: 'none' }}>
        <div
          style={{
            width: 96,
            height: 96,
            borderRadius: 12,
            background: `linear-gradient(150deg, ${track.hue[0]}, ${track.hue[1]})`,
            display: 'grid',
            placeItems: 'center',
            color: 'rgba(255,255,255,.9)',
            flex: 'none',
            boxShadow: '0 12px 26px rgba(0,0,0,.22)',
          }}
        >
          <Music4 size={34} />
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 17, fontWeight: 600, letterSpacing: '-0.01em' }}>{track.title}</div>
          <div style={{ color: 'var(--text-2)', fontSize: 12.5, marginTop: 2 }}>{track.artist}</div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
            {track.album} · 2026
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2.5, height: 44, padding: '0 18px', flex: 'none' }}>
        {level.map((h, i) => (
          <div
            key={i}
            style={{
              flex: 1,
              height: `${h}px`,
              borderRadius: 2,
              background: playing ? `linear-gradient(180deg, ${track.hue[1]}, ${track.hue[0]})` : 'var(--surface-3)',
              transition: 'height .12s linear',
            }}
          />
        ))}
      </div>

      <div style={{ padding: '0 18px', marginTop: 14, flex: 'none' }}>
        <div
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const pct = (e.clientX - rect.left) / rect.width;
            setPos(pct * track.duration);
          }}
          style={{ height: 5, background: 'var(--surface-3)', borderRadius: 3, cursor: 'pointer', position: 'relative' }}
        >
          <div
            style={{
              width: `${(pos / track.duration) * 100}%`,
              height: '100%',
              borderRadius: 3,
              background: 'var(--accent)',
              position: 'relative',
            }}
          >
            <span
              style={{
                position: 'absolute',
                right: -6,
                top: -4,
                width: 13,
                height: 13,
                borderRadius: '50%',
                background: 'var(--accent)',
                border: '2px solid var(--surface)',
              }}
            />
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', fontSize: 10.5, marginTop: 5, color: 'var(--text-3)' }}>
          <span className="mono">{fmt(pos)}</span>
          <span className="mono">{fmt(track.duration)}</span>
        </div>

        <div className="row" style={{ justifyContent: 'center', gap: 10, marginTop: 8 }}>
          <button className={clsx('icon-btn', shuffle && 'active')} onClick={() => setShuffle((s) => !s)} title="Shuffle" style={{ color: shuffle ? 'var(--accent)' : undefined }}>
            <Shuffle size={15} />
          </button>
          <button className="icon-btn" onClick={() => skip(-1)}>
            <SkipBack size={18} />
          </button>
          <button
            onClick={() => setPlaying((p) => !p)}
            style={{
              width: 46,
              height: 46,
              borderRadius: '50%',
              background: 'var(--accent)',
              color: '#fff',
              display: 'grid',
              placeItems: 'center',
              boxShadow: '0 6px 16px color-mix(in srgb, var(--accent) 45%, transparent)',
            }}
          >
            {playing ? <Pause size={20} /> : <Play size={20} style={{ marginLeft: 2 }} />}
          </button>
          <button className="icon-btn" onClick={() => skip(1)}>
            <SkipForward size={18} />
          </button>
          <button className="icon-btn" onClick={() => setRepeat((r) => !r)} title="Repeat" style={{ color: repeat ? 'var(--accent)' : undefined }}>
            <Repeat size={15} />
          </button>
        </div>

        <div className="row" style={{ gap: 8, marginTop: 10, marginBottom: 10 }}>
          <Volume2 size={14} className="muted" />
          <input className="range" type="range" min={0} max={100} value={vol} onChange={(e) => setVol(Number(e.target.value))} />
          <span className="mono muted" style={{ fontSize: 10.5, width: 26 }}>
            {vol}%
          </span>
        </div>
      </div>

      <div style={{ flex: 1, overflow: 'auto', borderTop: '1px solid var(--stroke)' }}>
        <div className="section-title" style={{ padding: '10px 18px 6px' }}>
          Up next
        </div>
        {TRACKS.map((t, i) => (
          <button
            key={t.id}
            onClick={() => {
              setIndex(i);
              setPos(0);
              setPlaying(true);
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              width: '100%',
              padding: '8px 18px',
              textAlign: 'left',
              background: i === index ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : 'transparent',
            }}
          >
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: 6,
                background: `linear-gradient(150deg, ${t.hue[0]}, ${t.hue[1]})`,
                flex: 'none',
              }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: i === index ? 600 : 500, color: i === index ? 'var(--accent)' : 'var(--text)' }}>
                {t.title}
              </div>
              <div className="muted" style={{ fontSize: 11 }}>
                {t.artist}
              </div>
            </div>
            <span className="mono muted" style={{ fontSize: 11 }}>
              {fmt(t.duration)}
            </span>
          </button>
        ))}
        <div className="muted" style={{ fontSize: 11, padding: '10px 18px 18px' }}>
          Silent demo player — no audio is streamed.
        </div>
      </div>
    </div>
  );
}
