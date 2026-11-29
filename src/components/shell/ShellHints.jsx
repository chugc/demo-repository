import React, { useEffect, useState } from 'react';
import { Keyboard, X } from 'lucide-react';

const HINTS = [
  ['Super / Meta', 'Activities overview'],
  ['Super + 1…4', 'Switch workspace'],
  ['Super + ← / →', 'Tile window left / right'],
  ['Super + ↑', 'Maximise'],
  ['Super + T', 'Arrange all windows'],
  ['Alt + Tab', 'Cycle windows'],
  ['Super + L', 'Lock screen'],
  ['Ctrl + Shift + D', 'Download Manager'],
];

/** A dismissible cheat-sheet, shown once per session on the fresh desktop. */
export default function ShellHints({ onClose }) {
  const [leaving, setLeaving] = useState(false);

  // It floats above windows, so get out of the way on its own.
  useEffect(() => {
    const fade = setTimeout(() => setLeaving(true), 9000);
    const gone = setTimeout(onClose, 9600);
    return () => {
      clearTimeout(fade);
      clearTimeout(gone);
    };
  }, [onClose]);

  const dismiss = () => {
    setLeaving(true);
    setTimeout(onClose, 220);
  };

  return (
    <div
      className={`shell-hints ${leaving ? 'leaving' : ''}`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="hints-head">
        <Keyboard size={14} />
        <b>Keyboard shortcuts</b>
        <button className="icon-btn" onClick={dismiss} title="Dismiss">
          <X size={13} />
        </button>
      </div>
      <div className="hints-list">
        {HINTS.map(([keys, label]) => (
          <div key={keys} className="hint-row">
            <kbd>{keys}</kbd>
            <span>{label}</span>
          </div>
        ))}
      </div>
      <div className="hints-foot">
        Everything runs locally in this app — try the Download Manager first.
      </div>
    </div>
  );
}
