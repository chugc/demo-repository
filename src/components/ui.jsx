import React, { useEffect, useRef } from 'react';
import { clsx } from '../lib/utils.js';

export function Switch({ checked, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={clsx('switch', checked && 'on')}
      onClick={() => onChange(!checked)}
    />
  );
}

export function Check({ checked, onChange, label }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      className={clsx('check', checked && 'on')}
      onClick={() => onChange(!checked)}
    >
      {checked && (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4">
          <path d="M20 6 9 17l-5-5" />
        </svg>
      )}
    </button>
  );
}

export function Pill({ tone = 'gray', children }) {
  return <span className={clsx('pill', tone)}>{children}</span>;
}

export function Segmented({ options, value, onChange }) {
  return (
    <div
      className="segmented"
      style={{
        display: 'inline-flex',
        padding: 2,
        background: 'var(--surface-3)',
        borderRadius: 7,
        gap: 2,
      }}
    >
      {options.map((opt) => (
        <button
          key={opt.value}
          onClick={() => onChange(opt.value)}
          style={{
            height: 26,
            padding: '0 10px',
            borderRadius: 5,
            fontSize: 11.5,
            fontWeight: 500,
            background: value === opt.value ? 'var(--surface)' : 'transparent',
            boxShadow: value === opt.value ? '0 1px 3px rgba(0,0,0,.14)' : 'none',
            color: value === opt.value ? 'var(--text)' : 'var(--text-2)',
          }}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** A lightweight sparkline / area chart, no external chart library. */
export function SpeedGraph({ data = [], width = 240, height = 56, color = 'var(--accent-2)', grid = true }) {
  const max = Math.max(1, ...data.map((d) => d.speed || 0));
  const n = Math.max(2, data.length);
  const step = width / (n - 1);
  const points = data.map((d, i) => [i * step, height - (Math.max(0, d.speed || 0) / max) * (height - 4) - 2]);
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const area = points.length
    ? `${line} L${width},${height} L0,${height} Z`
    : `M0,${height} L${width},${height} Z`;
  const id = `grad-${Math.round(width)}-${Math.round(max)}`;

  return (
    <svg width={width} height={height} style={{ display: 'block', overflow: 'visible' }}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.42" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {grid &&
        [0.25, 0.5, 0.75].map((f) => (
          <line
            key={f}
            x1="0"
            x2={width}
            y1={height * f}
            y2={height * f}
            stroke="var(--stroke)"
            strokeDasharray="2 3"
          />
        ))}
      <path d={area} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      {points.length > 0 && (
        <circle cx={points[points.length - 1][0]} cy={points[points.length - 1][1]} r="2.4" fill={color} />
      )}
    </svg>
  );
}

export function useOutsideClick(ref, onOutside) {
  useEffect(() => {
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onOutside(e);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [ref, onOutside]);
}

export function FileTypeBadge({ ext = '', category = 'other', size = 40 }) {
  const map = {
    video: ['#f97362', '#c026d3'],
    music: ['#f472b6', '#db2777'],
    programs: ['#38bdf8', '#2563eb'],
    documents: ['#fbbf24', '#f97316'],
    compressed: ['#a78bfa', '#7c3aed'],
    images: ['#34d399', '#059669'],
    other: ['#94a3b8', '#64748b'],
  };
  const [from, to] = map[category] || map.other;
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: 8,
        background: `linear-gradient(150deg, ${from}, ${to})`,
        display: 'grid',
        placeItems: 'center',
        color: '#fff',
        fontSize: Math.max(8, size * 0.25),
        fontWeight: 700,
        letterSpacing: '-0.02em',
        textTransform: 'uppercase',
        flex: 'none',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,.28)',
      }}
    >
      {(ext || 'file').slice(0, 4)}
    </div>
  );
}

export function ScrollShadow({ children, style }) {
  const ref = useRef(null);
  return (
    <div ref={ref} style={{ overflow: 'auto', ...style }}>
      {children}
    </div>
  );
}
