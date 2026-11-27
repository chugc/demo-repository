import React from 'react';
import { X, CheckCircle2, Info, AlertTriangle } from 'lucide-react';
import { useOS } from '../store.jsx';

const ICONS = {
  success: [CheckCircle2, 'var(--ok)'],
  info: [Info, 'var(--accent)'],
  error: [AlertTriangle, 'var(--bad)'],
};

export default function Toasts() {
  const { toasts, dismissToast } = useOS();
  if (!toasts.length) return null;
  return (
    <div className="toast-stack">
      {toasts.map((t) => {
        const [Icon, color] = ICONS[t.tone] || ICONS.info;
        return (
          <div className="toast" key={t.id} onClick={() => t.action?.run?.()}>
            <Icon size={17} style={{ color, flex: 'none', marginTop: 1 }} />
            <div className="t-body">
              <strong>{t.title}</strong>
              {t.body && <p title={t.body}>{t.body}</p>}
              {t.action && (
                <button
                  className="btn sm"
                  style={{ marginTop: 8 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    t.action.run();
                    dismissToast(t.id);
                  }}
                >
                  {t.action.label}
                </button>
              )}
            </div>
            <button
              className="t-close"
              onClick={(e) => {
                e.stopPropagation();
                dismissToast(t.id);
              }}
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
