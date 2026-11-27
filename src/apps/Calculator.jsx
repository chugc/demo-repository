import React, { useCallback, useEffect, useState } from 'react';
import { useOS } from '../store.jsx';

const KEYS = [
  ['%', 'CE', 'C', '⌫'],
  ['1/x', 'x²', '√x', '÷'],
  ['7', '8', '9', '×'],
  ['4', '5', '6', '−'],
  ['1', '2', '3', '+'],
  ['±', '0', '.', '='],
];

export default function Calculator({ win }) {
  const { updateWindow, focused } = useOS();
  const active = focused === win.id;
  const [display, setDisplay] = useState('0');
  const [acc, setAcc] = useState(null);
  const [op, setOp] = useState(null);
  const [fresh, setFresh] = useState(true);
  const [history, setHistory] = useState([]);

  const apply = (a, b, o) => {
    switch (o) {
      case '+':
        return a + b;
      case '−':
        return a - b;
      case '×':
        return a * b;
      case '÷':
        return b === 0 ? NaN : a / b;
      default:
        return b;
    }
  };

  const press = useCallback(
    (k) => {
      const num = Number(display);
      if (/^\d$/.test(k)) {
        setDisplay(fresh || display === '0' ? k : display + k);
        setFresh(false);
        return;
      }
      if (k === '.') {
        if (fresh) {
          setDisplay('0.');
          setFresh(false);
        } else if (!display.includes('.')) setDisplay(display + '.');
        return;
      }
      if (['+', '−', '×', '÷'].includes(k)) {
        if (acc !== null && op && !fresh) {
          const res = apply(acc, num, op);
          setAcc(res);
          setDisplay(String(Number(res.toFixed(10))));
        } else {
          setAcc(num);
        }
        setOp(k);
        setFresh(true);
        return;
      }
      if (k === '=') {
        if (acc !== null && op) {
          const res = apply(acc, num, op);
          setHistory((h) => [`${acc} ${op} ${num} = ${Number(res.toFixed(10))}`, ...h].slice(0, 12));
          setDisplay(Number.isFinite(res) ? String(Number(res.toFixed(10))) : 'Cannot divide by zero');
          setAcc(null);
          setOp(null);
          setFresh(true);
        }
        return;
      }
      if (k === 'C') {
        setDisplay('0');
        setAcc(null);
        setOp(null);
        setFresh(true);
        return;
      }
      if (k === 'CE') {
        setDisplay('0');
        setFresh(true);
        return;
      }
      if (k === '⌫') {
        setDisplay((d) => (d.length > 1 ? d.slice(0, -1) : '0'));
        return;
      }
      if (k === '±') {
        setDisplay((d) => (d.startsWith('-') ? d.slice(1) : `-${d}`));
        return;
      }
      if (k === '%') {
        setDisplay(String(Number((num / 100).toFixed(10))));
        setFresh(true);
        return;
      }
      if (k === '1/x') {
        setDisplay(num === 0 ? 'Cannot divide by zero' : String(Number((1 / num).toFixed(10))));
        setFresh(true);
        return;
      }
      if (k === 'x²') {
        setDisplay(String(Number((num * num).toFixed(10))));
        setFresh(true);
        return;
      }
      if (k === '√x') {
        setDisplay(num < 0 ? 'Invalid input' : String(Number(Math.sqrt(num).toFixed(10))));
        setFresh(true);
      }
    },
    [display, acc, op, fresh],
  );

  // Typing everywhere on the desktop must not drive the calculator: only the
  // focused window reacts, and never while another field has the caret.
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const map = { '/': '÷', '*': '×', '-': '−', '+': '+', Enter: '=', Backspace: '⌫', Escape: 'C' };
      if (/^[0-9.]$/.test(e.key)) press(e.key);
      else if (map[e.key]) press(map[e.key]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press, active]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--surface-2)' }}>
      <div style={{ padding: '14px 18px 6px', flex: 'none' }}>
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', minHeight: 16 }}>
          {acc !== null ? `${acc} ${op || ''}` : 'Standard'}
        </div>
        <div
          className="mono"
          style={{
            fontSize: display.length > 12 ? 26 : 36,
            fontWeight: 600,
            textAlign: 'right',
            letterSpacing: '-0.02em',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {display}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 3, padding: '0 10px 10px', flex: 'none' }}>
        {KEYS.flat().map((k) => {
          const isOp = ['+', '−', '×', '÷'].includes(k);
          const isEq = k === '=';
          return (
            <button
              key={k}
              onClick={() => press(k)}
              style={{
                height: 44,
                borderRadius: 6,
                fontSize: k.length > 1 ? 13 : 16,
                fontWeight: 500,
                background: isEq ? 'var(--accent)' : isOp ? 'var(--surface-3)' : 'var(--surface)',
                color: isEq ? '#fff' : 'var(--text)',
                border: '1px solid var(--stroke)',
                boxShadow: '0 1px 1px rgba(0,0,0,.05)',
              }}
            >
              {k}
            </button>
          );
        })}
      </div>

      <div style={{ flex: 1, minHeight: 0, borderTop: '1px solid var(--stroke)', overflow: 'auto', padding: '8px 14px' }}>
        <div className="section-title" style={{ marginBottom: 6 }}>
          History
        </div>
        {history.length === 0 && <div className="muted" style={{ fontSize: 12 }}>No calculations yet.</div>}
        {history.map((h, i) => (
          <div key={i} className="mono" style={{ fontSize: 12, color: 'var(--text-2)', padding: '3px 0' }}>
            {h}
          </div>
        ))}
      </div>
    </div>
  );
}
