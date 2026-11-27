import React, { useMemo, useState } from 'react';
import {
  Folder as FolderIcon,
  ChevronRight,
  ArrowUp,
  LayoutGrid,
  List,
  Search,
  Trash2,
  FolderOpen,
  Download,
  Upload,
  MoreHorizontal,
  HardDrive,
  Music4,
  Film,
  FileText,
  Image as ImageIcon,
  Plus,
} from 'lucide-react';
import { useOS } from '../store.jsx';
import { vfs, fileBlobUrl, downloadBlob } from '../lib/vfs.js';
import { FileTypeBadge } from '../components/ui.jsx';
import { clsx, formatBytes, categoryOf, extOf, shortDate } from '../lib/utils.js';

const SIDEBAR = [
  { id: 'Home', label: 'Home', icon: FolderIcon },
  { id: 'Downloads', label: 'Downloads', icon: Download },
  { id: 'Documents', label: 'Documents', icon: FileText },
  { id: 'Pictures', label: 'Pictures', icon: ImageIcon },
  { id: 'Music', label: 'Music', icon: Music4 },
  { id: 'Videos', label: 'Videos', icon: Film },
];

export default function FileExplorer({ win }) {
  const { openApp, notify } = useOS();
  const [folder, setFolder] = useState(win.props?.folder || 'Home');
  const [mode, setMode] = useState('list');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState(null);
  const [version, setVersion] = useState(0);

  const files = useMemo(() => {
    const list = folder === 'Home' ? vfs.files() : vfs.files(folder);
    return q ? list.filter((f) => f.name.toLowerCase().includes(q.toLowerCase())) : list;
  }, [folder, q, version]);

  const folders = ['Desktop', 'Downloads', 'Documents', 'Music', 'Pictures', 'Videos'];

  const refresh = () => setVersion((v) => v + 1);

  const remove = (id) => {
    vfs.remove(id);
    setSelected(null);
    refresh();
    notify({ title: 'Moved to Recycle Bin', body: 'Items stay gone for this demo session.' });
  };

  const save = (file) => {
    downloadBlob(fileBlobUrl(file), file.name);
    notify({ title: 'Saved copy', body: file.name });
  };

  const open = (file) => {
    const cat = categoryOf(file.name);
    if (cat === 'documents') openApp('notepad', { fileId: file.id });
    else if (cat === 'images') openApp('photos', { fileId: file.id });
    else if (cat === 'music') openApp('music', { fileId: file.id });
    else save(file);
  };

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0, background: 'var(--surface)' }}>
      <div
        style={{
          width: 186,
          flex: 'none',
          background: 'var(--surface-2)',
          borderRight: '1px solid var(--stroke)',
          padding: 8,
          overflowY: 'auto',
        }}
      >
        <div className="section-title" style={{ padding: '6px 8px' }}>
          This PC
        </div>
        {SIDEBAR.map((s) => (
          <button
            key={s.id}
            className={clsx('dm-nav-item', folder === s.id && 'active')}
            onClick={() => {
              setFolder(s.id);
              setSelected(null);
            }}
          >
            <s.icon size={14} />
            <span className="label">{s.label}</span>
          </button>
        ))}
        <div className="section-title" style={{ padding: '14px 8px 6px' }}>
          Drives
        </div>
        <div style={{ padding: '0 8px' }}>
          <div className="row" style={{ gap: 8, fontSize: 11.5 }}>
            <HardDrive size={14} className="muted" />
            <div style={{ flex: 1 }}>
              <div>Arena SSD</div>
              <div style={{ height: 4, background: 'var(--surface-3)', borderRadius: 2, marginTop: 4 }}>
                <div style={{ width: '22%', height: '100%', background: 'var(--accent)', borderRadius: 2 }} />
              </div>
              <div className="muted" style={{ fontSize: 10, marginTop: 3 }}>
                {formatBytes(vfs.usedBytes())} used of 512 GB
              </div>
            </div>
          </div>
        </div>
      </div>

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="dm-toolbar">
          <button className="btn sm ghost icon" title="Up">
            <ArrowUp size={15} />
          </button>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 2,
              height: 30,
              padding: '0 10px',
              border: '1px solid var(--stroke-strong)',
              borderRadius: 5,
              background: 'var(--surface-2)',
              flex: 1,
              fontSize: 12,
            }}
          >
            <span className="muted">This PC</span>
            <ChevronRight size={12} className="muted" />
            <span>{folder}</span>
          </div>
          <div className="dm-search">
            <Search size={13} className="muted" />
            <input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <button className={clsx('btn sm icon', mode === 'list' && 'primary')} onClick={() => setMode('list')}>
            <List size={14} />
          </button>
          <button className={clsx('btn sm icon', mode === 'grid' && 'primary')} onClick={() => setMode('grid')}>
            <LayoutGrid size={14} />
          </button>
          <button
            className="btn sm"
            onClick={() => {
              const name = prompt('New text file name', 'notes.txt');
              if (!name) return;
              vfs.add({
                name,
                folder: folder === 'Home' ? 'Documents' : folder,
                size: 128,
                ext: extOf(name),
                content: '',
              });
              refresh();
              notify({ title: 'File created', body: name });
            }}
          >
            <Plus size={13} /> New
          </button>
        </div>

        {folder === 'Home' && !q && (
          <div style={{ padding: '12px 14px 0' }}>
            <div className="section-title" style={{ marginBottom: 8 }}>
              Folders
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(104px,1fr))', gap: 6 }}>
              {folders.map((f) => (
                <button
                  key={f}
                  onClick={() => setFolder(f)}
                  style={{
                    border: '1px solid var(--stroke)',
                    background: 'var(--surface-2)',
                    borderRadius: 8,
                    padding: '10px 8px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11.5,
                  }}
                >
                  <FolderIcon size={24} style={{ color: '#f6b73c' }} fill="#f6b73c" fillOpacity={0.28} />
                  {f}
                </button>
              ))}
            </div>
          </div>
        )}

        <div style={{ flex: 1, overflow: 'auto', padding: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <div className="section-title">{files.length} item(s)</div>
            {selected && (
              <div className="row">
                <button className="btn sm" onClick={() => save(files.find((f) => f.id === selected))}>
                  <Download size={13} /> Save a copy
                </button>
                <button className="btn sm" onClick={() => remove(selected)}>
                  <Trash2 size={13} /> Delete
                </button>
              </div>
            )}
          </div>

          {files.length === 0 ? (
            <div className="empty">
              <FolderOpen size={26} />
              <strong>This folder is empty</strong>
              <div style={{ fontSize: 12 }}>Downloads from the Download Manager land in Downloads.</div>
            </div>
          ) : mode === 'list' ? (
            <div style={{ border: '1px solid var(--stroke)', borderRadius: 8, overflow: 'hidden' }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 90px 100px 110px',
                  gap: 8,
                  padding: '7px 12px',
                  background: 'var(--surface-2)',
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: 'var(--text-3)',
                  textTransform: 'uppercase',
                  letterSpacing: '.05em',
                }}
              >
                <span>Name</span>
                <span>Size</span>
                <span>Type</span>
                <span>Modified</span>
              </div>
              {files.map((f, i) => (
                <div
                  key={f.id}
                  onClick={() => setSelected(f.id)}
                  onDoubleClick={() => open(f)}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 90px 100px 110px',
                    gap: 8,
                    alignItems: 'center',
                    padding: '7px 12px',
                    fontSize: 12.5,
                    borderTop: i ? '1px solid var(--stroke)' : 'none',
                    background: selected === f.id ? 'color-mix(in srgb, var(--accent) 11%, transparent)' : 'transparent',
                    cursor: 'default',
                  }}
                >
                  <span className="row" style={{ gap: 8, minWidth: 0 }}>
                    <FileTypeBadge ext={f.ext || extOf(f.name)} category={f.category || categoryOf(f.name)} size={20} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                  </span>
                  <span className="muted mono">{formatBytes(f.size)}</span>
                  <span className="muted">{f.ext?.toUpperCase() || 'File'}</span>
                  <span className="muted">{shortDate(f.createdAt)}</span>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(108px,1fr))', gap: 8 }}>
              {files.map((f) => (
                <button
                  key={f.id}
                  onClick={() => setSelected(f.id)}
                  onDoubleClick={() => open(f)}
                  style={{
                    border: selected === f.id ? '1px solid var(--accent)' : '1px solid var(--stroke)',
                    background: 'var(--surface-2)',
                    borderRadius: 8,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 11.5,
                  }}
                >
                  <FileTypeBadge ext={f.ext || extOf(f.name)} category={f.category || categoryOf(f.name)} size={36} />
                  <span
                    style={{
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {f.name}
                  </span>
                  <span className="muted mono" style={{ fontSize: 10 }}>
                    {formatBytes(f.size)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="dm-statusbar">
          <span>{folder === 'Home' ? 'All locations' : folder}</span>
          <span>{files.length} item(s)</span>
          <div className="spacer" />
          <span className="row" style={{ gap: 4 }}>
            <Upload size={11} /> Drag and drop not available in the demo
          </span>
        </div>
      </div>
    </div>
  );
}
