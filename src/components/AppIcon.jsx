import React from 'react';

export function AppIcon({ app, size = 32, radius, className = '', style }) {
  const Icon = app.icon;
  const [from, to] = app.gradient || ['#4facfe', '#00d4ff'];
  return (
    <div
      className={`app-icon ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: radius ?? Math.max(6, Math.round(size * 0.23)),
        background: `linear-gradient(150deg, ${from}, ${to})`,
        ...style,
      }}
    >
      <Icon size={Math.round(size * 0.55)} strokeWidth={2.2} />
    </div>
  );
}
