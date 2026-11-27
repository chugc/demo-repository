import React, { useEffect, useMemo, useState } from 'react';
import { Save, FilePlus2, Download, WrapText, Trash2 } from 'lucide-react';
import { useOS } from '../store.jsx';
import { vfs, fileBlobUrl, downloadBlob } from '../lib/vfs.js';
import { clsx } from '../lib/utils.js';

export default function Notepad({ win }) {
  const { notify, updateWindow } = useOS();
  const initial = useMemo(() => {
    const file = win.props?.fileId ? vfs.files().find((f) => f.id === win.props.fileId) : null;
    return file || { id: null, name: 'Untitled.txt', content: '' };
  }, [win.props?.fileId]);

  const [name, setName] = useState(initial.name);
  const [text, setText] = useState(initial.content || '');
  const [fileId, setFileId] = useState(initial.id);
  const [dirty, setDirty] = useState(false);
  const [wrap, setWrap] = useState(true);

  useEffect(() => {
    updateWindow(win.id, { title: `${dirty ? '• ' : ''}${name} — Notepad` });
  }, [name, dirty, win.id, updateWindow]);

  useEffect(() => {
    if (win.props?.fileId) {
      const f = vfs.files().find((x) => x.id === win.props.fileId);
      if (f) {
        setName(f.name);
        setText(f.content || '');
        setFileId(f.id);
        setDirty(false);
      }
    }
  }, [win.props?.fileId]);

  const save = () => {
    const size = new Blob([text]).size;
    if (fileId) {
      vfs.rename(fileId, name);
      // vfs has no update-content helper; write through rename + re-add fallback.
      const existing = vfs.snapshot().files.find((f) => f.id === fileId);
      if (existing) {
        existing.content = text;
        existing.size = size;
        localStorage.setItem('arenaos.fs.v1', JSON.stringify(vfs.snapshot()));
      }
    } else {
      const created = vfs.add({ name, folder: 'Documents', size, ext: 'txt', content: text, icon: 'txt' });
      setFileId(created.id);
    }
    setDirty(false);
    notify({ title: 'Saved', body: `${name} written to Documents` });
  };

  const download = () => {
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    downloadBlob(url, name);
    notify({ title: 'Download started', body: name });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--surface)' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: '6px 8px',
          borderBottom: '1px solid var(--stroke)',
          flex: 'none',
        }}
      >
        <button className="btn sm ghost" onClick={() => { setFileId(null); setName('Untitled.txt'); setText(''); setDirty(false); }}>
          <FilePlus2 size={14} /> New
        </button>
        <button className="btn sm ghost" onClick={save}>
          <Save size={14} /> Save
        </button>
        <button className="btn sm ghost" onClick={download}>
          <Download size={14} /> Export
        </button>
        <div className="spacer" />
        <button
          className={clsx('btn sm', wrap && 'primary')}
          onClick={() => setWrap((w) => !w)}
          title="Word wrap"
        >
          <WrapText size={14} /> Wrap
        </button>
      </div>

      <input
        className="input"
        style={{ margin: 8, border: '1px solid var(--stroke)', background: 'var(--surface-2)' }}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setDirty(true);
        }}
      />

      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setDirty(true);
        }}
        placeholder="Start typing…"
        spellCheck={false}
        style={{
          flex: 1,
          resize: 'none',
          border: 0,
          outline: 0,
          background: 'var(--surface)',
          color: 'var(--text)',
          padding: '4px 16px 16px',
          fontSize: 13.5,
          lineHeight: 1.7,
          fontFamily: "'Cascadia Code', 'SFMono-Regular', Consolas, monospace",
          whiteSpace: wrap ? 'pre-wrap' : 'pre',
          overflowWrap: wrap ? 'anywhere' : 'normal',
        }}
      />

      <div
        style={{
          borderTop: '1px solid var(--stroke)',
          padding: '5px 12px',
          display: 'flex',
          gap: 14,
          fontSize: 11,
          color: 'var(--text-3)',
          background: 'var(--surface-2)',
          flex: 'none',
        }}
      >
        <span>{text.length} chars</span>
        <span>{text ? text.split(/\s+/).filter(Boolean).length : 0} words</span>
        <span className="mono">Ln {text.split('\n').length}</span>
        <div className="spacer" />
        <span>{dirty ? 'Unsaved changes' : 'Saved'}</span>
      </div>
    </div>
  );
}
