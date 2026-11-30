import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  X,
  RotateCcw,
  Trash2,
  FolderOpen,
  Plus,
  Search,
  Link2,
  Download as DownloadIcon,
  ChevronDown,
  ChevronUp,
  Gauge,
  Server,
  Clock,
  CheckCircle2,
  AlertTriangle,
  ListFilter,
  ArrowDownToLine,
  Zap,
  Copy,
  FileText,
  Settings2,
  Loader2,
  Globe,
  Radar,
  Save,
  ExternalLink,
  Puzzle,
} from 'lucide-react';
import { useOS } from '../store.jsx';
import { useDownloads } from '../lib/useDownloads.js';
import { MAX_CONNECTIONS, MIN_CONNECTIONS } from '../lib/downloadEngine.js';
import { detectLinks } from '../lib/linkDetector.js';
import {
  resolveMedia,
  isPlatformUrl,
  mediaRuntime,
  installExtractor,
  startMediaJob,
  humanSize,
  humanDuration,
} from '../lib/mediaJobs.js';
import { vfs, fileBlobUrl, downloadBlob } from '../lib/vfs.js';
import { FileTypeBadge, SpeedGraph, Segmented, Switch, Check, Pill } from '../components/ui.jsx';
import {
  clsx,
  formatBytes,
  formatSpeed,
  formatDuration,
  categoryOf,
  CATEGORIES,
  fileNameFromUrl,
  timeAgo,
} from '../lib/utils.js';

const VIEWS = [
  { id: 'all', label: 'All downloads' },
  { id: 'active', label: 'Active' },
  { id: 'queued', label: 'Queued' },
  { id: 'complete', label: 'Completed' },
  { id: 'error', label: 'Failed' },
];

const STATUS_META = {
  queued: { label: 'Queued', tone: 'gray' },
  connecting: { label: 'Connecting', tone: 'blue' },
  running: { label: 'Downloading', tone: 'blue' },
  paused: { label: 'Paused', tone: 'amber' },
  complete: { label: 'Completed', tone: 'green' },
  error: { label: 'Failed', tone: 'red' },
};

export default function DownloadManager({ win }) {
  const os = useOS();
  const dl = useDownloads();
  const [view, setView] = useState('all');
  const [category, setCategory] = useState(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState([]);
  const [dialog, setDialog] = useState(null);

  // View → Browser extension (Ctrl+Shift+E) in the installed app. The menu item
  // exists because without it the panel can only be found by scrolling the
  // sidebar, which is the same "invisible extension" problem again.
  useEffect(() => {
    const off = globalThis.window?.cgc?.onMenuCommand?.((action) => {
      if (action === 'extension') setDialog({ mode: 'extension' });
    });
    return () => off?.();
  }, []);
  const [expanded, setExpanded] = useState(null);
  const prefilled = useRef(false);

  const { tasks, settings } = dl;

  // Escape closes whatever dialog is open, like every other GTK dialog.
  useEffect(() => {
    if (!dialog) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setDialog(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog]);

  // Opened from the extension on a YouTube/Facebook page: start the detector at
  // that URL instead of making the user paste it again.
  useEffect(() => {
    if (!win.props?.detectFor) return;
    setDialog({ mode: 'detect', seed: win.props.detectFor });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.props?.detectFor]);

  // Files handed over by the browser extension: show them with the quality and
  // part count the extension used, so the user sees what was captured.
  useEffect(() => {
    const items = win.props?.handoff;
    if (!Array.isArray(items) || !items.length || prefilled.current) return;
    prefilled.current = true;
    setDialog({
      mode: 'handoff',
      items,
      parts: win.props?.handoffParts || settings.connections,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.props?.handoff]);

  useEffect(() => {
    if (win.props?.prefill && !prefilled.current) {
      prefilled.current = true;
      setDialog({
        mode: 'new',
        url: win.props.prefill.url,
        name: fileNameFromUrl(win.props.prefill.url),
        ...(win.props.prefill.parts ? { parts: win.props.prefill.parts } : {}),
      });
    }
  }, [win.props?.prefill]);

  // Turn newly finished tasks into files in the virtual Downloads folder, and
  // re-link files that are already on disk after a page reload.
  const reconciled = useRef(new Set());
  const mountedAt = useRef(Date.now());
  useEffect(() => {
    let changed = false;
    tasks.forEach((t) => {
      if (reconciled.current.has(t.id)) return;
      if (t.status !== 'complete') return;
      reconciled.current.add(t.id);
      const existing = t.fileId
        ? vfs.files().find((f) => f.id === t.fileId)
        : vfs.files().find((f) => f.source === t.url);
      if (existing) {
        if (t.fileId !== existing.id) {
          dl.setTaskFileId(t.id, existing.id);
          changed = true;
        }
        return;
      }
      const file = vfs.add({
        name: t.name,
        folder: t.folder || 'Downloads',
        size: t.size,
        ext: t.ext,
        category: t.category,
        source: t.url,
        content: `Downloaded from ${t.url}\nFinished ${new Date(t.completedAt || Date.now()).toLocaleString()}\nSegments: ${t.connections}\nAverage speed: ${formatSpeed(t.size / Math.max(1, t.elapsed))}`,
      });
      dl.setTaskFileId(t.id, file.id);
      changed = true;
      // Don't spam notifications for downloads that finished before this window
      // existed (seeded demo files, or files restored from a previous session).
      if (t.seeded || (t.completedAt || 0) < mountedAt.current) return;
      os.notify({
        title: 'Download complete',
        body: `${t.name} · ${formatBytes(t.size)} · ${formatDuration(t.elapsed)}`,
        tone: 'success',
        action: { label: 'Open folder', run: () => os.openApp('files', { folder: 'Downloads' }) },
      });
    });
  }, [tasks, os, dl]);

  const counts = useMemo(() => {
    const c = { all: tasks.length, active: 0, queued: 0, complete: 0, error: 0 };
    tasks.forEach((t) => {
      if (['running', 'connecting'].includes(t.status)) c.active++;
      else if (t.status === 'paused') c.queued++;
      else if (t.status === 'queued') c.queued++;
      else if (t.status === 'complete') c.complete++;
      else if (t.status === 'error') c.error++;
    });
    return c;
  }, [tasks]);

  const filtered = useMemo(() => {
    let list = tasks;
    if (view === 'active') list = list.filter((t) => ['running', 'connecting'].includes(t.status));
    if (view === 'queued') list = list.filter((t) => ['queued', 'paused'].includes(t.status));
    if (view === 'complete') list = list.filter((t) => t.status === 'complete');
    if (view === 'error') list = list.filter((t) => t.status === 'error');
    if (category) list = list.filter((t) => t.category === category);
    if (query) {
      const q = query.toLowerCase();
      list = list.filter((t) => t.name.toLowerCase().includes(q) || t.url.toLowerCase().includes(q));
    }
    return list;
  }, [tasks, view, category, query]);

  const totalSize = tasks.reduce((s, t) => s + t.size, 0);
  const downloadedSize = tasks.reduce((s, t) => s + t.downloaded, 0);
  const graphData = useMemo(() => {
    const active = tasks.filter((t) => t.status === 'running');
    if (!active.length) return [];
    const len = Math.max(...active.map((t) => t.history?.length || 0));
    return Array.from({ length: len }, (_, i) => ({
      speed: active.reduce((sum, t) => sum + (t.history?.[i]?.speed || 0), 0),
    }));
  }, [tasks]);

  const toggleSelect = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const bulk = (action) => {
    selected.forEach((id) => {
      if (action === 'pause') dl.pauseTask(id);
      if (action === 'resume') dl.resumeTask(id);
      if (action === 'retry') dl.retryTask(id);
    });
    if (action === 'remove') {
      selected.forEach((id) => removeTask(id));
      setSelected([]);
    }
  };

  const removeTask = (id) => {
    const task = tasks.find((t) => t.id === id);
    const fileId = task?.fileId;
    dl.removeTask(id);
    if (fileId) vfs.remove(fileId);
    setSelected((sel) => sel.filter((x) => x !== id));
  };

  /**
   * A finished real download is a Blob in memory (the browser already saved one
   * copy when it completed). This button is the "save it again / save it
   * somewhere else" path, plus the native shell's Downloads folder.
   */
  const saveReal = async (task) => {
    const blob = dl.taskBlob(task.id);
    if (!blob) {
      return os.notify({ title: 'Nothing to save', body: 'The file data is gone — download it again.' });
    }
    if (window.cgc?.saveFile) {
      const buf = await blob.arrayBuffer();
      const res = await window.cgc.saveFile({ name: task.name, buffer: buf, type: blob.type });
      if (res?.ok) {
        os.notify({ title: 'Saved', body: res.path });
        return;
      }
      return os.notify({ title: 'Could not save', body: res?.error || 'unknown error' });
    }
    const url = URL.createObjectURL(blob);
    downloadBlob(url, task.name);
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    os.notify({ title: 'Saved to your device', body: `${task.name} · ${formatBytes(blob.size)}` });
  };

  const openFile = (task) => {
    if (task.real) return saveReal(task);
    const file = vfs.files().find((f) => f.id === task.fileId);
    if (!file) return os.notify({ title: 'File missing', body: 'The downloaded file was removed from storage.' });
    downloadBlob(fileBlobUrl(file), file.name);
    os.notify({ title: 'Saved to your device', body: file.name });
  };

  return (
    <div className="dm">
      <aside className="dm-side">
        <div className="dm-side-head">
          <div
            style={{
              width: 22,
              height: 22,
              borderRadius: 6,
              background: 'linear-gradient(150deg,#1fb6a6,#0f7dde)',
              display: 'grid',
              placeItems: 'center',
              color: '#fff',
            }}
          >
            <DownloadIcon size={13} />
          </div>
          <span>Download Manager</span>
        </div>
        <div className="dm-nav">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              className={clsx('dm-nav-item', view === v.id && !category && 'active')}
              onClick={() => {
                setView(v.id);
                setCategory(null);
              }}
            >
              {v.id === 'all' && <ArrowDownToLine size={14} />}
              {v.id === 'active' && <Zap size={14} />}
              {v.id === 'queued' && <Clock size={14} />}
              {v.id === 'complete' && <CheckCircle2 size={14} />}
              {v.id === 'error' && <AlertTriangle size={14} />}
              <span className="label">{v.label}</span>
              <span className="count">{counts[v.id]}</span>
            </button>
          ))}

          <div className="dm-nav-label">Categories</div>
          {CATEGORIES.map((c) => {
            const n = tasks.filter((t) => t.category === c.id).length;
            return (
              <button
                key={c.id}
                className={clsx('dm-nav-item', category === c.id && 'active')}
                onClick={() => setCategory(category === c.id ? null : c.id)}
              >
                <span
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: 3,
                    background: CATEGORY_COLORS[c.id] || '#94a3b8',
                    flex: 'none',
                  }}
                />
                <span className="label">{c.label}</span>
                <span className="count">{n}</span>
              </button>
            );
          })}

          <div className="dm-nav-label">Tools</div>
          <button className="dm-nav-item" onClick={() => setDialog({ mode: 'new' })}>
            <Plus size={14} /> <span className="label">New download</span>
          </button>
          <button className="dm-nav-item" onClick={() => setDialog({ mode: 'detect' })}>
            <Radar size={14} /> <span className="label">Link detector</span>
          </button>
          <button className="dm-nav-item" onClick={() => setDialog({ mode: 'batch' })}>
            <ListFilter size={14} /> <span className="label">Batch import</span>
          </button>
          {/* Only the installed app ships a browser extension, so the entry
              does not exist in the web build — a dead menu item is worse than
              none. Electron has no toolbar, so this panel is where the
              extension becomes visible at all. */}
          {!!globalThis.window?.cgc?.extensionInfo && (
            <button className="dm-nav-item" onClick={() => setDialog({ mode: 'extension' })}>
              <Puzzle size={14} /> <span className="label">Browser extension</span>
            </button>
          )}
          <button className="dm-nav-item" onClick={() => setDialog({ mode: 'options' })}>
            <Settings2 size={14} /> <span className="label">Options</span>
          </button>
        </div>
        <div style={{ marginTop: 'auto', padding: 10 }}>
          <div
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--stroke)',
              borderRadius: 8,
              padding: 10,
              fontSize: 11,
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
              <span className="muted">Total traffic</span>
              <b className="mono">{formatBytes(downloadedSize)}</b>
            </div>
            <div style={{ height: 4, background: 'var(--surface-3)', borderRadius: 2, overflow: 'hidden' }}>
              <div
                style={{
                  height: '100%',
                  width: `${totalSize ? (downloadedSize / totalSize) * 100 : 0}%`,
                  background: 'var(--accent-2)',
                }}
              />
            </div>
            <div className="muted" style={{ marginTop: 5, fontSize: 10.5 }}>
              {formatBytes(totalSize)} known in {tasks.length} tasks
            </div>
          </div>
        </div>
      </aside>

      <div className="dm-main">
        <div className="dm-toolbar">
          <div className="dm-search">
            <Search size={13} className="muted" />
            <input placeholder="Search downloads" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <button className="btn sm primary" onClick={() => setDialog({ mode: 'new' })}>
            <Plus size={14} /> New download
          </button>
          <button
            className="btn sm"
            disabled={!selected.length}
            onClick={() => bulk('pause')}
            title="Pause selected"
          >
            <Pause size={13} /> Pause
          </button>
          <button className="btn sm" disabled={!selected.length} onClick={() => bulk('resume')}>
            <Play size={13} /> Resume
          </button>
          <button className="btn sm" disabled={selected.length !== 1} onClick={() => setExpanded('details')}>
            <Server size={13} /> Details
          </button>
          <div className="spacer" />
          {counts.active > 0 && (
            <button className="btn sm" onClick={() => tasks.filter((t) => t.status === 'running').forEach((t) => dl.pauseTask(t.id))}>
              <Pause size={13} /> Stop all
            </button>
          )}
          <button
            className="btn sm"
            onClick={() => tasks.filter((t) => t.status === 'queued' || t.status === 'paused').forEach((t) => dl.resumeTask(t.id))}
            disabled={!counts.queued}
          >
            <Play size={13} /> Start queue
          </button>
        </div>

        <div className="dm-stats">
          <div className="dm-stat">
            <small>Speed</small>
            <strong className="mono" style={{ color: counts.active ? 'var(--accent-2)' : undefined }}>
              {formatSpeed(dl.totalSpeed)}
            </strong>
          </div>
          <div className="dm-stat">
            <small>Active</small>
            <strong className="mono">
              {counts.active}/{settings.maxConcurrent}
            </strong>
          </div>
          <div className="dm-stat">
            <small>Connections / task</small>
            <strong className="mono">{settings.connections}</strong>
          </div>
          <div className="dm-stat">
            <small>Speed limit</small>
            <strong className="mono">{settings.speedLimit ? formatSpeed(settings.speedLimit) : 'Unlimited'}</strong>
          </div>
          <div className="dm-stat" style={{ minWidth: 200, flex: 1, maxWidth: 320 }}>
            <small>Network activity</small>
            <SpeedGraph data={graphData} width={300} height={30} />
          </div>
          <div className="dm-stat">
            <small>Completed</small>
            <strong className="mono">{counts.complete}</strong>
          </div>
        </div>

        <div className="dm-list">
          {filtered.length === 0 ? (
            <div className="dm-empty">
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: 14,
                  display: 'grid',
                  placeItems: 'center',
                  background: 'var(--surface-3)',
                }}
              >
                <DownloadIcon size={24} />
              </div>
              <strong style={{ color: 'var(--text-2)' }}>Nothing here yet</strong>
              <div style={{ fontSize: 12, maxWidth: 340 }}>
                Add a URL, or open <b>CGC Browser</b> and click a download to see the manager intercept it.
              </div>
              <div className="row" style={{ marginTop: 6 }}>
                <button className="btn sm primary" onClick={() => setDialog({ mode: 'new' })}>
                  <Plus size={13} /> New download
                </button>
                <button className="btn sm" onClick={() => os.openApp('browser', { forceNew: false })}>
                  Open browser
                </button>
              </div>
            </div>
          ) : (
            filtered.map((task) => (
              <DownloadRow
                key={task.id}
                task={task}
                selected={selected.includes(task.id)}
                onSelect={() => toggleSelect(task.id)}
                expanded={expanded === task.id}
                onExpand={() => setExpanded(expanded === task.id ? null : task.id)}
                onPause={() => dl.pauseTask(task.id)}
                onResume={() => dl.resumeTask(task.id)}
                onRetry={() => dl.retryTask(task.id)}
                onRemove={() => removeTask(task.id)}
                onOpen={() => openFile(task)}
                onRename={(name) => dl.renameTask(task.id, name)}
                onOptions={() => setDialog({ mode: 'task', task })}
              />
            ))
          )}
        </div>

        <div className="dm-statusbar">
          <span>{filtered.length} item(s)</span>
          {selected.length > 0 && <span>{selected.length} selected</span>}
          <div className="spacer" />
          <span className="row" style={{ gap: 5 }}>
            <Server size={11} /> {dl.SERVERS.find((s) => s.id === settings.server)?.label}
          </span>
          <span className="row" style={{ gap: 5 }}>
            <Gauge size={11} /> {settings.connections} segments
          </span>
          <button className="row" style={{ gap: 4, color: 'var(--text-2)' }} onClick={() => setDialog({ mode: 'options' })}>
            <Settings2 size={11} /> Options
          </button>
        </div>
      </div>

      {dialog?.mode === 'new' && (
        <NewDownloadDialog
          initialUrl={dialog.url}
          initialName={dialog.name}
          initialParts={dialog.parts}
          settings={settings}
          onClose={() => setDialog(null)}
          onAdd={({ urls, connections, folder, startNow, size }) => {
            urls.forEach((u) => dl.addTask({ url: u, connections, folder, size, startImmediately: startNow }));
            setDialog(null);
            if (urls.length) os.notify({ title: 'Added to Download Manager', body: `${urls.length} download(s) queued` });
          }}
          onMedia={(url) => setDialog({ mode: 'detect', seed: url })}
        />
      )}

      {dialog?.mode === 'handoff' && (
        <HandoffDialog
          items={dialog.items}
          parts={dialog.parts}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            setView('all');
          }}
        />
      )}

      {dialog?.mode === 'detect' && (
        <LinkDetectorDialog
          seed={dialog.seed}
          onClose={() => setDialog(null)}
          onQueue={(picks, parts) => {
            picks.forEach((item) => dl.addTask({ url: item.url, name: item.name, connections: parts, startImmediately: true }));
            setDialog(null);
            os.notify({ title: 'Links queued', body: `${picks.length} file(s) · ${parts} parts` });
          }}
        />
      )}

      {dialog?.mode === 'batch' && (
        <BatchDialog
          onClose={() => setDialog(null)}
          onAdd={(urls) => {
            urls.forEach((u) => dl.addTask({ url: u, startImmediately: true }));
            setDialog(null);
            os.notify({ title: 'Batch added', body: `${urls.length} URLs queued` });
          }}
        />
      )}

      {dialog?.mode === 'extension' && <ExtensionDialog onClose={() => setDialog(null)} os={os} />}

      {dialog?.mode === 'options' && (
        <OptionsDialog
          settings={settings}
          servers={dl.SERVERS}
          onClose={() => setDialog(null)}
          onChange={(patch) => dl.updateSettings(patch)}
          onClear={() => {
            dl.clearCompleted();
            setDialog(null);
          }}
          onReset={() => {
            dl.resetAll();
            setDialog(null);
          }}
        />
      )}

      {dialog?.mode === 'task' && dialog.task && (
        <TaskOptionsDialog
          task={dialog.task}
          servers={dl.SERVERS}
          settings={settings}
          onClose={() => setDialog(null)}
          onSave={({ connections, server, folder }) => {
            dl.patchTask(dialog.task.id, { folder });
            // Changing connections re-splits the remaining bytes (kept data is
            // preserved), so it must go through the engine, not a plain patch.
            dl.setTaskConnections(dialog.task.id, connections);
            if (server) dl.updateSettings({ server });
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}

const CATEGORY_COLORS = {
  video: '#fb7185',
  music: '#f472b6',
  programs: '#38bdf8',
  documents: '#fbbf24',
  compressed: '#a78bfa',
  images: '#34d399',
  other: '#94a3b8',
};

function DownloadRow({ task, selected, onSelect, expanded, onExpand, onPause, onResume, onRetry, onRemove, onOpen, onRename, onOptions }) {
  const pct = task.size ? (task.downloaded / task.size) * 100 : 0;
  const meta = STATUS_META[task.status] || STATUS_META.queued;
  const remaining = task.speed > 0 ? (task.size - task.downloaded) / task.speed : Infinity;
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(task.name);

  return (
    <div className={clsx('dm-row', selected && 'selected')} onDoubleClick={onOpen}>
      <div style={{ display: 'flex', alignItems: 'flex-start', paddingTop: 2 }}>
        <button onClick={onSelect} aria-label="Select">
          <Check checked={selected} onChange={onSelect} />
        </button>
      </div>
      <FileTypeBadge ext={task.ext} category={task.category} size={34} />
      <div className="body">
        <div className="row" style={{ gap: 8 }}>
          {renaming ? (
            <input
              className="input"
              style={{ height: 24, fontSize: 12.5, flex: 1 }}
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => {
                if (draft.trim()) onRename(draft.trim());
                setRenaming(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') {
                  setDraft(task.name);
                  setRenaming(false);
                }
              }}
            />
          ) : (
            <div className="name" title={task.name} onDoubleClick={() => setRenaming(true)}>
              {task.name}
            </div>
          )}
          <Pill tone={meta.tone}>{meta.label}</Pill>
        </div>
        <div className="url">{task.url}</div>

        <div
          className={clsx('seg-line', task.status)}
          title={`${pct.toFixed(1)}% · ${task.segments?.length || 0} segments`}
        >
          <div className="fill" style={{ width: `${task.status === 'complete' ? 100 : pct}%` }} />
          {task.segments?.length > 1 &&
            task.segments.slice(1).map((seg) => (
              <span
                key={`div-${seg.id}`}
                className="divider"
                style={{ left: `${(seg.start / task.size) * 100}%` }}
              />
            ))}
        </div>

        <div className="dm-meta">
          <span className="mono" style={{ fontWeight: 600 }}>
            {pct.toFixed(1)}%
          </span>
          <span className="mono">
            {formatBytes(task.downloaded)} / {formatBytes(task.size)}
          </span>
          {['running', 'connecting'].includes(task.status) && (
            <>
              <span className="mono" style={{ color: 'var(--accent-2)', fontWeight: 600 }}>
                {formatSpeed(task.speed)}
              </span>
              <span className="muted">ETA {formatDuration(remaining)}</span>
              <span
                className="muted"
                title={
                  task.activeParts && task.activeParts < task.connections
                    ? `${task.connections} requested — the server/browser opened ${task.activeParts}`
                    : `${task.connections} connections`
                }
              >
                {task.activeParts && task.activeParts < task.connections
                  ? `${task.activeParts}/${task.connections} conn`
                  : `${task.connections} conn`}
              </span>
            </>
          )}
          {task.status === 'paused' && <span className="muted">Paused · {formatBytes(task.size - task.downloaded)} left</span>}
          {task.status === 'queued' && <span className="muted">Waiting for a free slot</span>}
          {task.status === 'complete' && task.real && (
            <span
              className="muted"
              title={
                task.activeParts < task.connections
                  ? `You asked for ${task.connections} parts; the browser opened ${task.activeParts} at a time.`
                  : `Fetched over ${task.activeParts || task.connections} parallel parts.`
              }
            >
              {task.activeParts && task.activeParts < task.connections
                ? `${task.activeParts} of ${task.connections} parts`
                : `${task.activeParts || task.connections} parts`}
            </span>
          )}
          {task.status === 'complete' && (
            <span className="muted">
              Finished {timeAgo(task.completedAt)} · avg {formatSpeed(task.size / Math.max(1, task.elapsed))}
            </span>
          )}
          {task.status === 'error' && <span style={{ color: 'var(--bad)' }}>{task.errorMessage || 'Transfer failed'}</span>}
          <div className="grow" />
          <span className="muted">{task.folder}</span>
        </div>

        {expanded && (
          <div className="dm-detail">
            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <span className="section-title">Connections ({task.segments?.length || 0})</span>
                <span className="muted" style={{ fontSize: 10.5 }}>
                  {task.resumeCount} resume(s) · peak {formatSpeed(task.peakSpeed || 0)}
                </span>
              </div>
              <div className="seg-grid">
                {(task.segments || []).map((seg) => {
                  const len = seg.end - seg.start;
                  const p = len ? (seg.done / len) * 100 : 0;
                  return (
                    <div className="seg-tile" key={seg.id}>
                      <b>
                        #{seg.id + 1} · {p.toFixed(0)}%
                      </b>
                      <div className="track">
                        <i style={{ width: `${p}%` }} />
                      </div>
                      <div style={{ marginTop: 3, fontSize: 9.5, opacity: 0.75 }} className="mono">
                        {formatBytes(seg.start)}–{formatBytes(seg.end)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div>
              <div className="section-title" style={{ marginBottom: 6 }}>
                Speed history
              </div>
              <SpeedGraph data={task.history || []} width={230} height={64} />
              <div className="muted mono" style={{ fontSize: 10.5, marginTop: 6 }}>
                {formatBytes(task.size)} · {task.activeParts || task.connections} live segments of {task.connections} requested · created {timeAgo(task.createdAt)}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="dm-actions">
        {['running', 'connecting'].includes(task.status) && (
          <button className="icon-btn" title="Pause" onClick={onPause}>
            <Pause size={15} />
          </button>
        )}
        {['paused', 'queued'].includes(task.status) && (
          <button className="icon-btn" title="Resume" onClick={onResume}>
            <Play size={15} />
          </button>
        )}
        {task.status === 'error' && (
          <button className="icon-btn" title="Retry" onClick={onRetry}>
            <RotateCcw size={14} />
          </button>
        )}
        {task.status === 'complete' && (
          <button className="icon-btn" title={task.real ? 'Save again…' : 'Open file'} onClick={onOpen}>
            {task.real ? <Save size={14} /> : <FileText size={14} />}
          </button>
        )}
        <button className="icon-btn" title="Options" onClick={onOptions}>
          <Settings2 size={14} />
        </button>
        <button className="icon-btn" title={expanded ? 'Hide details' : 'Show details'} onClick={onExpand}>
          {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        <button className="icon-btn danger" title="Remove" onClick={onRemove}>
          <X size={15} />
        </button>
      </div>
    </div>
  );
}

/**
 * "Captured from your browser" — the extension already queued the tasks, so this
 * is a receipt: what came in, at which quality, over how many parts, with a jump
 * to the list. It never re-adds anything.
 */
function HandoffDialog({ items, parts, onClose, onDone }) {
  return (
    <div className="dm-dialog-backdrop" onMouseDown={onClose}>
      <div className="dm-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dm-dialog-head">
          <div
            style={{
              width: 30, height: 30, borderRadius: 8,
              background: 'linear-gradient(150deg,#4facfe,#2b7fd4)',
              display: 'grid', placeItems: 'center', color: '#fff',
            }}
          >
            <Globe size={16} />
          </div>
          <div>
            <strong>Captured from your browser</strong>
            <div className="muted" style={{ fontSize: 11.5 }}>
              {items.length} item{items.length === 1 ? '' : 's'} · {parts} parts each — already downloading
            </div>
          </div>
          <button className="btn ghost icon sm" style={{ marginLeft: 'auto' }} onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="dm-dialog-body">
          <div className="dm-capture-list">
            {items.map((item) => (
              <div key={item.url} className="dm-capture-row">
                <span className={`dm-kind ${item.kind || 'file'}`}>{item.kind || 'file'}</span>
                <div style={{ minWidth: 0 }}>
                  <div className="dm-capture-name" title={item.url}>
                    {item.name || fileNameFromUrl(item.url)}
                  </div>
                  <div className="muted" style={{ fontSize: 10.5 }}>
                    {item.quality ? `${item.quality} · ` : ''}
                    {item.pageUrl ? `from ${item.pageUrl.replace(/^https?:\/\//, '').slice(0, 48)}` : 'direct link'}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            Change the part count for any of them from its row → Options. The IDM-style cap is 100.
          </div>
        </div>
        <div className="dm-dialog-foot">
          <button className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn primary" onClick={onDone}>
            Show downloads
          </button>
        </div>
      </div>
    </div>
  );
}

function NewDownloadDialog({ initialUrl = '', initialName = '', initialParts, settings, onClose, onAdd, onMedia }) {
  const [urls, setUrls] = useState(initialUrl);
  const [connections, setConnections] = useState(initialParts || settings.connections);
  const [folder, setFolder] = useState('Downloads');
  const [startNow, setStartNow] = useState(true);
  const [size, setSize] = useState(null);

  const list = urls
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const valid = list.filter((u) => /^https?:\/\//i.test(u));
  // YouTube / Facebook / Instagram links cannot be fetched by the plain HTTP
  // engine: the media sits behind signed URLs and CORS. Sending them to it
  // produced an opaque "HTTP 0" error, so they are routed to the link detector,
  // which has a real extractor behind it.
  const platform = valid.filter((u) => isPlatformUrl(u));
  const plain = valid.filter((u) => !isPlatformUrl(u));

  return (
    <div className="dm-dialog-backdrop" onMouseDown={onClose}>
      <div className="dm-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dm-dialog-head">
          <div style={{ width: 30, height: 30, borderRadius: 8, background: 'linear-gradient(150deg,#1fb6a6,#0f7dde)', display: 'grid', placeItems: 'center', color: '#fff' }}>
            <Link2 size={16} />
          </div>
          <div>
            <strong>Add new download</strong>
            <div className="muted" style={{ fontSize: 11.5 }}>
              One URL per line · segments are fetched in parallel
            </div>
          </div>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="dm-dialog-body">
          <div className="field">
            <label>Address</label>
            <textarea
              className="input"
              rows={3}
              autoFocus
              placeholder={'https://media.cgc.edu.bd/movies/sintel-4k-trailer.mp4'}
              value={urls}
              onChange={(e) => setUrls(e.target.value)}
            />
            {!!list.length && (
              <div style={{ fontSize: 11, color: valid.length === list.length ? 'var(--ok)' : 'var(--warn)' }}>
                {valid.length === list.length
                  ? `${list.length} valid URL(s)${list.length === 1 ? ` · ${initialName || fileNameFromUrl(valid[0])}` : ''}`
                  : `${list.length - valid.length} line(s) will be skipped`}
              </div>
            )}
            {!!platform.length && (
              <div className="dm-note" style={{ marginTop: 6, flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>
                <span className="row" style={{ gap: 6, fontSize: 11.5 }}>
                  <AlertTriangle size={13} />
                  {platform.length === 1 ? 'This is a video page.' : `${platform.length} of these are video pages.`} The download engine cannot fetch
                  them directly — a browser tab is not allowed to.
                </span>
                <button
                  className="btn ghost sm"
                  onClick={() => onMedia(platform[0])}
                  style={{ marginTop: 2 }}
                >
                  <Search size={12} /> Open in the link detector (downloads through the extractor)
                </button>
                {!!plain.length && (
                  <span className="muted" style={{ fontSize: 10.5 }}>
                    The other {plain.length} link(s) will download normally.
                  </span>
                )}
              </div>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="field">
              <label>Save to</label>
              <select className="input" value={folder} onChange={(e) => setFolder(e.target.value)}>
                {['Downloads', 'Documents', 'Music', 'Videos', 'Pictures'].map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Size (auto-detected from the server)</label>
              <button
                className="input"
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => setSize(size ? null : Math.round((20 + Math.random() * 200) * 1024 * 1024))}
              >
                {size ? formatBytes(size) : 'Auto-detect from URL'}
              </button>
            </div>
          </div>

          <div className="field">
            <label className="row" style={{ justifyContent: 'space-between' }}>
              <span>Connections (segments)</span>
              <b className="mono">{connections}</b>
            </label>
            <input
              className="range"
              type="range"
              min={MIN_CONNECTIONS}
              max={MAX_CONNECTIONS}
              value={connections}
              onChange={(e) => setConnections(Number(e.target.value))}
            />
            <div className="row" style={{ gap: 4, marginTop: 2 }}>
              {[1, 8, 16, 32, 64, MAX_CONNECTIONS].map((n) => (
                <button
                  key={n}
                  className={`btn ghost sm ${connections === n ? 'active' : ''}`}
                  style={{ padding: '1px 7px', fontSize: 11 }}
                  onClick={() => setConnections(n)}
                >
                  {n}
                </button>
              ))}
              <span className="muted" style={{ fontSize: 10.5, marginLeft: 'auto' }}>
                max {MAX_CONNECTIONS}
              </span>
            </div>
            <div className="row" style={{ gap: 3 }}>
              {connections > 32 && <span style={{ fontSize: 10.5, color: 'var(--warn)' }}>Above 32 the server is the bottleneck — IDM's cap is 100.</span>}
            </div>
          </div>

          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <Switch checked={startNow} onChange={setStartNow} label="Start immediately" />
            <div>
              <div style={{ fontSize: 12.5 }}>Start immediately</div>
              <div className="muted" style={{ fontSize: 11 }}>
                Otherwise it waits in the queue
              </div>
            </div>
          </label>
        </div>
        <div className="dm-dialog-foot">
          <div className="muted" style={{ fontSize: 11 }}>
            {settings.maxConcurrent} concurrent task(s) allowed
          </div>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!plain.length && !platform.length}
            onClick={() =>
              plain.length
                ? onAdd({ urls: plain, connections, folder, startNow, size })
                : onMedia(platform[0])
            }
          >
            <DownloadIcon size={14} /> {plain.length ? 'Start download' : 'Get this video'}
          </button>
        </div>
      </div>
    </div>
  );
}


/**
 * Link detector / media downloader.
 *
 * Two very different jobs behind one dialog, because from the user's side they
 * are the same question — "give me the file behind this link":
 *
 *   • a **normal page or file** → the page is read and every file on it is
 *     listed, exactly as before;
 *   • **YouTube / Facebook / Instagram / TikTok** → the page is handed to a real
 *     extractor (yt-dlp: inside the app on Windows, the local bridge in a
 *     browser). A browser tab cannot fetch those bytes itself — signed URLs,
 *     po-tokens, CORS — so "supported" has to mean this, not a help message
 *     telling the user to go and run a second terminal.
 *
 * The offers list is what the extractor can actually produce: "Best video ·
 * 1080p (merged)" first, then the ready-to-play progressive streams, then video
 * only (needs an audio track muxed) and audio only. Picking one starts the
 * download; in the native app it runs to completion in the main process, in the
 * browser the direct offer is queued in the normal engine.
 */
function LinkDetectorDialog({ onClose, onQueue, seed = '' }) {
  const [input, setInput] = useState(seed);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [parts, setParts] = useState(8);
  const [runtime, setRuntime] = useState(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupLine, setSetupLine] = useState('');
  const [progress, setProgress] = useState(null);
  const [chosen, setChosen] = useState(null);
  const native = !!globalThis.window?.cgc?.mediaResolve;

  const refreshRuntime = () => mediaRuntime().then(setRuntime);
  useEffect(() => {
    refreshRuntime();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async () => {
    const url = input.trim();
    if (!url) return;
    setBusy(true);
    setResult(null);
    setProgress(null);
    setChosen(null);
    try {
      if (isPlatformUrl(url)) {
        const res = await resolveMedia(url);
        setResult(
          res.ok
            ? { kind: 'media', ...res }
            : { kind: 'media', ok: false, error: res.message || res.error, hint: res.hint, needsSetup: res.needsSetup, preview: res.preview },
        );
        if (res.ok) {
          const best = res.offers.find((o) => o.muxed) || res.offers[0];
          setChosen(best?.format || 'bv*+ba/b');
        }
      } else {
        const res = await detectLinks(url);
        setResult({ kind: 'links', ...res });
      }
    } catch (err) {
      setResult({ kind: 'media', ok: false, error: err.message });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (seed && !result && !busy) run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  const setup = async () => {
    setSetupBusy(true);
    setSetupLine('Contacting github.com…');
    try {
      const res = await installExtractor((e) => {
        if (e.phase === 'download') setSetupLine(e.total ? `Downloading yt-dlp… ${e.percent}% (${humanSize(e.received)} / ${humanSize(e.total)})` : 'Downloading yt-dlp…');
        else if (e.line) setSetupLine(e.line);
      });
      if (res?.ok) {
        setSetupLine('yt-dlp is ready.');
        await refreshRuntime();
        await run();
      } else {
        setSetupLine(res?.error || 'Could not download yt-dlp.');
      }
    } finally {
      setSetupBusy(false);
    }
  };

  const offers = result?.ok && result.kind === 'media' ? result.offers : [];
  const picked = offers.find((o) => o.format === chosen) || null;

  const download = async () => {
    if (!result?.ok) return;
    if (result.kind === 'links') {
      onQueue([{ url: input.trim(), name: fileNameFromUrl(input.trim()) }], parts);
      return;
    }
    if (!picked) return;

    // Native: yt-dlp does the whole job (muxing included) and reports progress.
    if (native) {
      setProgress({ percent: 0, phase: 'starting', received: 0, total: picked.size || 0 });
      const job = await startMediaJob({
        url: result.pageUrl || input.trim(),
        format: picked.format,
        title: result.title,
        parts,
        onEvent: (e) => setProgress(e),
      });
      if (!job.ok) {
        setProgress({ phase: 'error', message: job.message || job.error });
        return;
      }
      const final = await job.done;
      setProgress({ phase: final.ok ? 'done' : 'error', percent: final.ok ? 100 : 0, path: final.path, message: final.error });
      if (final.ok) onQueue([], 0, { media: true, title: result.title, path: final.path });
      return;
    }
    // Browser: the bridge resolves; a direct offer can go through the engine.
    if (picked.url && !picked.muxed && !picked.videoOnly) {
      onQueue([{ url: picked.url, name: `${result.title || 'media'}.${picked.ext}` }], parts);
      return;
    }
    setProgress({
      phase: 'error',
      message: 'This option needs the extractor to download it (separate audio + video). The Windows app does that by itself; in a browser, use the local bridge (npm run bridge).',
    });
  };

  return (
    <div className="dm-dialog-backdrop" onMouseDown={onClose}>
      <div className="dm-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dm-dialog-head">
          <div style={{ width: 30, height: 30, borderRadius: 8, background: 'linear-gradient(150deg,#a78bfa,#4facfe)', display: 'grid', placeItems: 'center', color: '#fff' }}>
            <Search size={16} />
          </div>
          <div>
            <strong>Link detector</strong>
            <div className="muted" style={{ fontSize: 11.5 }}>
              Pages, direct files, and YouTube / Facebook / Instagram video
            </div>
          </div>
          <button className="btn ghost icon sm" style={{ marginLeft: 'auto' }} onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="dm-dialog-body">
          <div className="field">
            <label>Page or file URL</label>
            <div className="row" style={{ gap: 6 }}>
              <input
                className="input"
                autoFocus
                placeholder="https://www.youtube.com/watch?v=…"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && run()}
              />
              <button className="btn primary" onClick={run} disabled={busy || !input.trim()}>
                {busy ? <Loader2 size={14} className="spin" /> : <Search size={14} />} {busy ? 'Reading…' : 'Detect'}
              </button>
            </div>
          </div>

          {/* What this build can actually do, said plainly. */}
          <div className="dm-resolver-strip">
            <span className={`dm-dot ${runtime?.ready ? 'on' : 'off'}`} />
            <span className="muted" style={{ fontSize: 11 }}>
              {runtime === null
                ? 'checking the extractor…'
                : runtime.ready
                  ? `yt-dlp ${runtime.version || ''} ready${runtime.ffmpeg ? ' · ffmpeg found (1080p+ can be merged)' : ' · no ffmpeg (1080p+ video cannot be merged)'}`
                  : runtime.mode === 'native'
                    ? 'yt-dlp is not installed yet — one click sets it up, no admin rights'
                    : 'Browser build: video download needs the local bridge (npm run bridge)'}
            </span>
            {runtime?.mode === 'native' && !runtime.ready && (
              <button className="btn primary sm" style={{ marginLeft: 'auto' }} disabled={setupBusy} onClick={setup}>
                {setupBusy ? <Loader2 size={12} className="spin" /> : null} Set up automatically
              </button>
            )}
            {runtime?.mode === 'native' && runtime.ready && (
              <button
                className="btn ghost sm"
                style={{ marginLeft: 'auto' }}
                onClick={async () => {
                  setSetupLine('Updating yt-dlp…');
                  const r = await globalThis.window.cgc.mediaUpdate();
                  setSetupLine(r.output || (r.ok ? 'Up to date.' : 'Update failed.'));
                  await refreshRuntime();
                }}
              >
                Update extractor
              </button>
            )}
          </div>
          {setupLine && (
            <div className="muted" style={{ fontSize: 10.5, padding: '0 2px 4px' }}>
              {setupLine}
            </div>
          )}

          {result && !result.ok && (
            <div className="dm-note error" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>
              <span className="row" style={{ gap: 6 }}>
                <AlertTriangle size={13} /> {result.error}
              </span>
              {result.hint && <span className="muted" style={{ fontSize: 10.5 }}>{result.hint}</span>}
              {result.preview?.title && (
                <span className="muted" style={{ fontSize: 10.5 }}>Found on the page: “{result.preview.title}”</span>
              )}
            </div>
          )}

          {result?.ok && result.kind === 'links' && !!result.links.length && (
            <div className="dm-note">
              {result.direct ? 'That is already a direct file.' : `Read through ${result.via}.`} {result.links.length} download link
              {result.links.length === 1 ? '' : 's'} found.
            </div>
          )}

          {result?.ok && result.kind === 'media' && (
            <>
              <div className="dm-media-head">
                {result.thumbnail ? <img className="dm-media-thumb" src={result.thumbnail} alt="" /> : <div className="dm-media-thumb" />}
                <div style={{ minWidth: 0 }}>
                  <div className="dm-media-title" title={result.title}>
                    {result.title || input.trim()}
                  </div>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {[humanDuration(result.duration), `${offers.length} format(s)`, result.via === 'app' ? 'extractor built in' : 'via local bridge'].filter(Boolean).join(' · ')}
                  </div>
                </div>
              </div>
              <div className="dm-media-offers">
                {offers.map((offer) => (
                  <label key={offer.format || offer.url} className={`dm-offer ${chosen === offer.format ? 'on' : ''}`}>
                    <input type="radio" name="cgc-offer" checked={chosen === offer.format} onChange={() => setChosen(offer.format)} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="dm-offer-label">{offer.label}</div>
                      <div className="muted" style={{ fontSize: 10.5 }}>
                        {[offer.quality, offer.ext, offer.size ? humanSize(offer.size) : ''].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <span className="dm-offer-kind">{offer.kind}</span>
                  </label>
                ))}
              </div>
            </>
          )}

          {!!progress && (
            <div className="dm-note" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
              <div className="row" style={{ gap: 6 }}>
                {progress.phase === 'error' ? <AlertTriangle size={13} /> : progress.phase === 'done' ? <CheckCircle2 size={13} /> : <Loader2 size={13} className="spin" />}
                <span style={{ fontSize: 11.5 }}>
                  {progress.phase === 'starting'
                    ? 'Asking the site for the stream…'
                    : progress.phase === 'merging'
                      ? 'Merging video + audio…'
                      : progress.phase === 'done'
                        ? `Saved to ${progress.path || 'Downloads'}`
                        : progress.phase === 'error'
                          ? progress.message
                          : `${Math.round(progress.percent || 0)}% · ${humanSize(progress.received)}${progress.total ? ` / ${humanSize(progress.total)}` : ''}${progress.speed ? ` · ${formatBytes(progress.speed)}/s` : ''}`}
                </span>
              </div>
              {(progress.phase === 'downloading' || progress.phase === 'merging') && (
                <div className="dm-meter">
                  <i style={{ width: `${Math.round(progress.percent || 0)}%` }} />
                </div>
              )}
            </div>
          )}

          {result?.ok && result.kind === 'links' && !!result.links.length && (
            <div className="dm-detect-list">
              {result.links.map((link) => (
                <label key={link.url} className="dm-detect-row">
                  <input type="checkbox" defaultChecked onChange={() => {}} />
                  <FileTypeBadge ext={fileNameFromUrl(link.url).split('.').pop() || ''} size={26} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="dm-detect-name" title={link.url}>
                      {fileNameFromUrl(link.url)}
                    </div>
                    <div className="muted" style={{ fontSize: 10.5 }}>
                      {link.source} · {link.url.replace(/^https?:\/\//, '').slice(0, 58)}
                    </div>
                  </div>
                </label>
              ))}
            </div>
          )}

          {!!offers.length && (
            <div className="field">
              <label className="row" style={{ justifyContent: 'space-between' }}>
                <span>Parts per file</span>
                <b className="mono">{parts}</b>
              </label>
              <input
                className="range"
                type="range"
                min={MIN_CONNECTIONS}
                max={MAX_CONNECTIONS}
                value={parts}
                onChange={(e) => setParts(Number(e.target.value))}
              />
              <div className="muted" style={{ fontSize: 10.5 }}>
                Used when the site serves a plain file. YouTube streams come through the extractor, which chooses its own segments.
              </div>
            </div>
          )}
        </div>

        <div className="dm-dialog-foot">
          <span className="muted" style={{ fontSize: 11, marginRight: 'auto' }}>
            {native ? 'Runs on this machine — no third-party downloader site.' : 'Only the URL you paste is sent to your own bridge.'}
          </span>
          <button className="btn" onClick={onClose}>
            Close
          </button>
          {result?.ok && (
            <button
              className="btn primary"
              disabled={!!progress && (progress.phase === 'downloading' || progress.phase === 'starting' || progress.phase === 'merging')}
              onClick={download}
            >
              <DownloadIcon size={14} /> {result.kind === 'media' ? 'Download video' : 'Download file'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}


/**
 * The browser extension, made visible.
 *
 * Electron loads the extension into its session but has no toolbar, so in the
 * installed app there was no icon, nothing to click, and no way to tell whether
 * it had loaded — it looked like the extension simply was not there.
 *
 * This panel answers the three questions that case raises, with buttons:
 * is it loaded, where is it, and how do I use it in Chrome. The folder is
 * copied into Downloads first, because "load unpacked" needs a path the user
 * can actually navigate to (the one inside Program Files is awkward and may
 * need admin rights to read).
 */
function ExtensionDialog({ onClose, os }) {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState('');
  const [exportPath, setExportPath] = useState('');
  const [note, setNote] = useState('');
  const cgc = globalThis.window?.cgc;

  useEffect(() => {
    if (cgc?.extensionInfo) cgc.extensionInfo().then(setInfo).catch(() => setInfo({ error: 'could not read the extension state' }));
  }, [cgc]);

  const ext = info?.extension || null;
  const loaded = !!ext?.ok;

  const copy = async () => {
    setBusy('copy');
    try {
      const res = await cgc.extensionExport();
      if (res.ok) {
        setExportPath(res.path);
        setNote('Copied. Chrome → chrome://extensions → Developer mode → Load unpacked → pick this folder.');
        os?.notify?.({ title: 'Extension folder copied', body: res.path });
      } else setNote(res.error || 'could not copy the folder');
    } finally {
      setBusy('');
    }
  };

  const openFolder = async () => {
    setBusy('folder');
    try {
      const res = await cgc.extensionOpenFolder();
      setNote(res.ok ? `Opened ${res.path}` : res.error || 'could not open the folder');
    } finally {
      setBusy('');
    }
  };

  const openChrome = async (which) => {
    setBusy(which);
    try {
      const res = await cgc.extensionOpenChrome(which);
      setNote(
        res.ok
          ? `Opened ${which}’s extensions page. Turn on Developer mode, choose “Load unpacked”, then select the copied folder.`
          : `Open ${which} yourself and go to ${res.url} — Windows does not let an app open that page directly.`,
      );
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="dm-dialog-backdrop" onMouseDown={onClose}>
      <div className="dm-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dm-dialog-head">
          <div style={{ width: 30, height: 30, borderRadius: 8, background: 'linear-gradient(150deg,#f59e0b,#ef4444)', display: 'grid', placeItems: 'center', color: '#fff' }}>
            <Puzzle size={16} />
          </div>
          <div>
            <strong>Browser extension</strong>
            <div className="muted" style={{ fontSize: 11.5 }}>
              Catches videos and files on any page and sends them here
            </div>
          </div>
          <button className="btn ghost icon sm" style={{ marginLeft: 'auto' }} onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="dm-dialog-body">
          <div className={`dm-ext-state ${loaded ? 'on' : 'off'}`}>
            <span className={`dm-dot ${loaded ? 'on' : 'off'}`} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                {!info
                  ? 'Checking…'
                  : loaded
                    ? `${ext.name || 'CGC Downloader'} ${ext.version || ''} is loaded`
                    : 'Not loaded in this app'}
              </div>
              <div className="muted" style={{ fontSize: 11 }}>
                {loaded
                  ? 'Downloads started from the extension arrive in this list. It has no toolbar icon — Electron has no toolbar — so this panel is where it lives.'
                  : ext?.reason || 'The app could not load it; the folder can still be used in Chrome below.'}
              </div>
            </div>
          </div>

          {!loaded && info && (
            <div className="dm-ext-steps" style={{ marginTop: -2 }}>
              <div className="dm-ext-step">
                <b>!</b>
                <div>
                  <div>Why it may be missing</div>
                  <div className="muted" style={{ fontSize: 10.5 }}>
                    Some Electron builds refuse unpacked extensions. The app logs the exact reason to
                    {' '}<span className="mono">extension.log</span> in its data folder; the Chrome copy below always works.
                  </div>
                </div>
              </div>
            </div>
          )}

          {loaded && ext?.id && (
            <div className="field">
              <label>Extension id</label>
              <div className="row" style={{ gap: 6 }}>
                <input className="input mono" readOnly value={ext.id} onFocus={(e) => e.target.select()} />
                <button className="btn ghost sm" onClick={() => navigator.clipboard?.writeText(ext.id)} title="Copy">
                  <Copy size={13} />
                </button>
              </div>
            </div>
          )}

          <div className="dm-ext-steps">
            <div className="dm-ext-step">
              <b>1</b>
              <div>
                <div>Use it inside Chrome or Edge where its icon appears</div>
                <div className="muted" style={{ fontSize: 10.5 }}>
                  The same files, the same 100 parts — the extension hands them to this app when it is running.
                </div>
                <div className="row" style={{ gap: 6, marginTop: 6 }}>
                  <button className="btn sm" disabled={busy === 'copy'} onClick={copy}>
                    {busy === 'copy' ? <Loader2 size={12} className="spin" /> : <FolderOpen size={12} />} Copy folder to Downloads
                  </button>
                  <button className="btn ghost sm" disabled={busy === 'folder'} onClick={openFolder}>
                    Open the app’s copy
                  </button>
                </div>
              </div>
            </div>
            <div className="dm-ext-step">
              <b>2</b>
              <div>
                <div>Load it once</div>
                <div className="muted" style={{ fontSize: 10.5 }}>
                  chrome://extensions → Developer mode → Load unpacked → the copied folder.
                </div>
                <div className="row" style={{ gap: 6, marginTop: 6 }}>
                  <button className="btn sm" disabled={busy === 'chrome'} onClick={() => openChrome('chrome')}>
                    <Globe size={12} /> Open Chrome extensions
                  </button>
                  <button className="btn ghost sm" disabled={busy === 'edge'} onClick={() => openChrome('edge')}>
                    Edge
                  </button>
                </div>
              </div>
            </div>
          </div>

          {exportPath && (
            <div className="dm-note" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
              <span style={{ fontSize: 11 }}>Copied to</span>
              <span className="mono" style={{ fontSize: 10.5, wordBreak: 'break-all' }}>{exportPath}</span>
            </div>
          )}
          {note && <div className="dm-note" style={{ fontSize: 11 }}>{note}</div>}

          <div className="muted" style={{ fontSize: 10.5 }}>
            YouTube and Facebook pages are the one thing the extension cannot fetch itself — it hands them to
            this app, which runs the extractor. See Link detector.
          </div>
        </div>

        <div className="dm-dialog-foot">
          <span className="muted" style={{ fontSize: 11, marginRight: 'auto' }}>
            {loaded ? 'Ready — nothing else to install here.' : 'The Chrome copy is a one-minute, one-time install.'}
          </span>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

function BatchDialog({ onClose, onAdd }) {
  const [text, setText] = useState(
    'https://media.cgc.edu.bd/movies/sintel-4k-trailer.mp4\nhttps://files.cgc.edu.bd/type/inter-font-family.pdf\nhttps://dev.cgc.edu.bd/sdk/cgc-sdk-1.4.0.zip',
  );
  const urls = text
    .split('\n')
    .map((s) => s.trim())
    .filter((u) => /^https?:\/\//i.test(u));
  return (
    <div className="dm-dialog-backdrop" onMouseDown={onClose}>
      <div className="dm-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dm-dialog-head">
          <ListFilter size={16} />
          <strong>Batch import</strong>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="dm-dialog-body">
          <div className="field">
            <label>URLs</label>
            <textarea className="input" rows={7} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {urls.length} valid URL(s) detected. Each will run as its own task.
          </div>
        </div>
        <div className="dm-dialog-foot">
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!urls.length} onClick={() => onAdd(urls)}>
            Import {urls.length} URL(s)
          </button>
        </div>
      </div>
    </div>
  );
}

function TaskOptionsDialog({ task, servers, settings, onClose, onSave }) {
  const [connections, setConnections] = useState(task.connections);
  const [server, setServer] = useState(settings.server);
  const [folder, setFolder] = useState(task.folder);
  return (
    <div className="dm-dialog-backdrop" onMouseDown={onClose}>
      <div className="dm-dialog" onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(480px,100%)' }}>
        <div className="dm-dialog-head">
          <Settings2 size={16} />
          <strong>Task options</strong>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="dm-dialog-body">
          <div style={{ fontSize: 12.5, fontWeight: 500, wordBreak: 'break-all' }}>{task.name}</div>
          <div className="field">
            <label className="row" style={{ justifyContent: 'space-between' }}>
              <span>Connections</span>
              <b className="mono">{connections}</b>
            </label>
            <input className="range" type="range" min={MIN_CONNECTIONS} max={MAX_CONNECTIONS} value={connections} onChange={(e) => setConnections(Number(e.target.value))} />
            <span className="muted" style={{ fontSize: 11 }}>
              Re-splits the bytes still to fetch across {connections} part{connections === 1 ? '' : 's'} — already-downloaded data is kept.
            </span>
          </div>
          <div className="field">
            <label>Preferred mirror</label>
            <select className="input" value={server} onChange={(e) => setServer(e.target.value)}>
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Destination folder</label>
            <select className="input" value={folder} onChange={(e) => setFolder(e.target.value)}>
              {['Downloads', 'Documents', 'Music', 'Videos', 'Pictures'].map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="dm-dialog-foot">
          <button
            className="btn ghost"
            onClick={() => {
              navigator.clipboard?.writeText(task.url);
            }}
          >
            <Copy size={13} /> Copy URL
          </button>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={() => onSave({ connections, server, folder })}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

function OptionsDialog({ settings, servers, onClose, onChange, onClear, onReset }) {
  const [local, setLocal] = useState(settings);
  const set = (patch) => {
    setLocal((l) => ({ ...l, ...patch }));
    onChange(patch);
  };
  return (
    <div className="dm-dialog-backdrop" onMouseDown={onClose}>
      <div className="dm-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dm-dialog-head">
          <Settings2 size={16} />
          <strong>Download Manager options</strong>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="dm-dialog-body">
          <div className="field">
            <label className="row" style={{ justifyContent: 'space-between' }}>
              <span>Connections per download</span>
              <b className="mono">{local.connections}</b>
            </label>
            <input
              className="range"
              type="range"
              min={MIN_CONNECTIONS}
              max={MAX_CONNECTIONS}
              value={local.connections}
              onChange={(e) => set({ connections: Number(e.target.value) })}
            />
            <span className="muted" style={{ fontSize: 11 }}>
              Applied to new downloads. Change a running task from its own options.
            </span>
          </div>
          <div className="field">
            <label className="row" style={{ justifyContent: 'space-between' }}>
              <span>Speed limit</span>
              <b className="mono">{local.speedLimit ? formatSpeed(local.speedLimit) : 'Unlimited'}</b>
            </label>
            <input
              className="range"
              type="range"
              min={0}
              max={12}
              step={0.5}
              value={local.speedLimit / (1024 * 1024)}
              onChange={(e) => set({ speedLimit: Number(e.target.value) * 1024 * 1024 })}
            />
          </div>
          <div className="row" style={{ gap: 12 }}>
            <div className="field" style={{ flex: 1 }}>
              <label>Max concurrent tasks</label>
              <select
                className="input"
                value={local.maxConcurrent}
                onChange={(e) => set({ maxConcurrent: Number(e.target.value) })}
              >
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label>Preferred mirror</label>
              <select className="input" value={local.server} onChange={(e) => set({ server: e.target.value })}>
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--stroke)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[
              ['autoRetry', 'Auto-retry failed downloads', 'Retry up to 3 times with a fresh segmentation'],
              ['soundOnComplete', 'Play a sound on completion', 'Two-tone chime'],
              ['startInQueue', 'Add files to the queue without starting', 'Useful for overnight batches'],
            ].map(([key, title, sub]) => (
              <label key={key} className="row" style={{ gap: 10, cursor: 'pointer', alignItems: 'flex-start' }}>
                <Switch checked={local[key]} onChange={(v) => set({ [key]: v })} label={title} />
                <div>
                  <div style={{ fontSize: 12.5 }}>{title}</div>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {sub}
                  </div>
                </div>
              </label>
            ))}
          </div>
        </div>
        <div className="dm-dialog-foot">
          <button className="btn ghost" onClick={onClear}>
            <Trash2 size={13} /> Clear completed
          </button>
          <button className="btn ghost" onClick={onReset}>
            Reset demo data
          </button>
          <div className="spacer" />
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
