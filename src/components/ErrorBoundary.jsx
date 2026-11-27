import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

/**
 * A crashed app must never take the desktop with it. Each window gets its own
 * boundary with a friendly recovery card.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // eslint-disable-next-line no-console
    console.error(`[${this.props.name || 'app'}] crashed:`, error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty" style={{ gap: 12 }}>
        <div
          style={{
            width: 46,
            height: 46,
            borderRadius: 12,
            display: 'grid',
            placeItems: 'center',
            background: 'color-mix(in srgb, var(--bad) 14%, transparent)',
            color: 'var(--bad)',
          }}
        >
          <AlertTriangle size={22} />
        </div>
        <strong>{this.props.name || 'This app'} stopped responding</strong>
        <p style={{ margin: 0, fontSize: 12, maxWidth: 380, lineHeight: 1.6 }}>
          {String(this.state.error?.message || this.state.error)}
        </p>
        <div className="row">
          <button
            className="btn sm primary"
            onClick={() => this.setState({ error: null })}
          >
            <RotateCcw size={13} /> Reload app
          </button>
          <button
            className="btn sm"
            onClick={() => window.location.reload()}
          >
            Restart desktop
          </button>
        </div>
      </div>
    );
  }
}
