import React, { useEffect, useRef, useState } from 'react';
import { Plus, Trash2, StickyNote } from 'lucide-react';
import { clsx } from '../lib/utils.js';

const KEY = 'cgc.notes.v1';
const COLORS = ['#ffe58a', '#ffc9c9', '#c8f7c5', '#bcd9ff', '#e2ccff', '#ffd8b0'];

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (Array.isArray(saved) && saved.length) return saved;
  } catch {
    /* fall through to seed */
  }
  return [
    {
      id: 'n1',
      color: COLORS[0],
      text: 'Chunarughat Govt. College demo\n\n• Try the Download Manager\n• Drag windows by their title bar\n• Right-click the desktop for wallpapers',
      updatedAt: Date.now(),
    },
  ];
}

export default function StickyNotes() {
  const [notes, setNotes] = useState(load);
  const [active, setActive] = useState(notes[0]?.id);
  const timer = useRef(null);

  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      localStorage.setItem(KEY, JSON.stringify(notes));
    }, 250);
    return () => clearTimeout(timer.current);
  }, [notes]);

  const note = notes.find((n) => n.id === active) || notes[0];

  const add = () => {
    const id = `n${Date.now()}`;
    setNotes((ns) => [{ id, color: COLORS[ns.length % COLORS.length], text: '', updatedAt: Date.now() }, ...ns]);
    setActive(id);
  };

  const update = (patch) => {
    setNotes((ns) => ns.map((n) => (n.id === note.id ? { ...n, ...patch, updatedAt: Date.now() } : n)));
  };

  const remove = (id) => {
    setNotes((ns) => {
      const next = ns.filter((n) => n.id !== id);
      if (id === active) setActive(next[0]?.id);
      return next;
    });
  };

  return (
    <div style={{ display: 'flex', height: '100%', background: 'var(--surface)' }}>
      <div style={{ width: 78, background: 'var(--surface-2)', borderRight: '1px solid var(--stroke)', padding: 8, overflowY: 'auto' }}>
        <button className="btn sm" style={{ width: '100%', marginBottom: 8 }} onClick={add}>
          <Plus size={14} />
        </button>
        {notes.map((n) => (
          <button
            key={n.id}
            onClick={() => setActive(n.id)}
            style={{
              width: '100%',
              height: 62,
              borderRadius: 6,
              marginBottom: 6,
              background: n.color,
              border: active === n.id ? '2px solid var(--accent)' : '1px solid rgba(0,0,0,.12)',
              padding: 6,
              textAlign: 'left',
              fontSize: 9,
              color: '#3a3220',
              overflow: 'hidden',
            }}
          >
            {(n.text || 'Empty note').slice(0, 60)}
          </button>
        ))}
      </div>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        {note ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 10px', borderBottom: '1px solid var(--stroke)' }}>
              <button className="btn sm ghost" onClick={add}>
                <Plus size={14} /> New note
              </button>
              <button className="btn sm ghost" onClick={() => remove(note.id)}>
                <Trash2 size={14} /> Delete
              </button>
              <div className="spacer" />
              <div className="row" style={{ gap: 5 }}>
                {COLORS.map((c) => (
                  <button
                    key={c}
                    onClick={() => update({ color: c })}
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: '50%',
                      background: c,
                      border: note.color === c ? '2px solid var(--accent)' : '1px solid rgba(0,0,0,.18)',
                    }}
                  />
                ))}
              </div>
            </div>
            <textarea
              value={note.text}
              onChange={(e) => update({ text: e.target.value })}
              placeholder="Write something…"
              style={{
                flex: 1,
                border: 0,
                outline: 0,
                resize: 'none',
                padding: '18px 20px',
                background: note.color,
                color: '#332c1c',
                fontSize: 14,
                lineHeight: 1.65,
                fontWeight: 500,
                fontFamily: "'Segoe Print', 'Bradley Hand', 'Comic Sans MS', var(--font)",
              }}
            />
            <div style={{ padding: '5px 12px', borderTop: '1px solid var(--stroke)', fontSize: 10.5, color: 'var(--text-3)', background: 'var(--surface-2)' }}>
              Autosaved · {new Date(note.updatedAt).toLocaleTimeString()}
            </div>
          </>
        ) : (
          <div className="empty">
            <StickyNote size={26} />
            <strong>No notes</strong>
            <button className="btn sm primary" onClick={add}>
              <Plus size={13} /> Create one
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
