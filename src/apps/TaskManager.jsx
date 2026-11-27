import React, { useEffect, useMemo, useState } from 'react';
import { Activity, X, Cpu, MemoryStick, Wifi, Zap } from 'lucide-react';
import { useOS } from '../store.jsx';
import { APP_MAP } from '../lib/apps.js';
import { useDownloads } from '../lib/useDownloads.js';
import { SpeedGraph } from '../components/ui.jsx';
import { clsx, formatBytes, formatSpeed, hashCode } from '../lib/utils.js';

export default function TaskManager() {
  const os = useOS();
  const dl = useDownloads();
  const [tab, setTab] = useState('processes');
  const [history, setHistory] = useState(Array.from({ length: 40 }, () => ({ speed: 1_200_000 + Math.random() * 4_000_000 })));
  const [mem, setMem] = useState(42);

  useEffect(() => {
    const t = setInterval(() => {
      setHistory((h) => [...h.slice(-59), { speed: dl.totalSpeed || 400_000 + Math.random() * 900_000 }]);
      setMem((m) => Math.min(88, Math.max(28, m + (Math.random() - 0.5) * 3)));
    }, 1000);
    return () => clearInterval(t);
  }, [dl.totalSpeed]);

  const processes = useMemo(() => {
    const wmBase = 180 + os.windows.length * 14;
    const rows = [
      { name: 'Arena Shell', pid: 4, cpu: 0.4, mem: 62, status: 'Running', group: 'System' },
      { name: 'Window Manager', pid: 918, cpu: 0.2 + os.windows.length * 0.12, mem: wmBase, status: 'Running', group: 'System' },
      { name: 'Download Engine', pid: 2044, cpu: dl.runningTasks.length * 2.4, mem: 88 + dl.tasks.length * 4, status: dl.runningTasks.length ? 'Running' : 'Idle', group: 'Background' },
      { name: 'File System Service', pid: 3310, cpu: 0.1, mem: 34, status: 'Running', group: 'System' },
    ];
    os.windows.forEach((w, i) => {
      const app = APP_MAP[w.appId];
      const seed = hashCode(w.id);
      rows.push({
        name: app?.name || 'Unknown',
        pid: 4000 + (seed % 5000),
        cpu: 0.3 + ((seed % 40) / 20),
        mem: 70 + (seed % 160),
        status: w.minimized ? 'Suspended' : 'Running',
        group: 'Apps',
        windowId: w.id,
        appId: w.appId,
      });
    });
    return rows;
  }, [os.windows, dl.runningTasks.length, dl.tasks.length]);

  const totalCpu = processes.reduce((s, p) => s + p.cpu, 0);
  const totalMem = processes.reduce((s, p) => s + p.mem, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--surface)' }}>
      <div style={{ display: 'flex', gap: 4, padding: '8px 10px 0', borderBottom: '1px solid var(--stroke)' }}>
        {[
          ['processes', 'Processes'],
          ['performance', 'Performance'],
        ].map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            style={{
              padding: '6px 12px 8px',
              fontSize: 12.5,
              fontWeight: 500,
              borderBottom: tab === id ? '2px solid var(--accent)' : '2px solid transparent',
              color: tab === id ? 'var(--text)' : 'var(--text-2)',
            }}
          >
            {label}
          </button>
        ))}
        <div className="spacer" />
        <div className="row muted" style={{ fontSize: 11, paddingRight: 4 }}>
          <Activity size={12} /> live
        </div>
      </div>

      {tab === 'processes' ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 76px 76px 82px 104px 34px',
              gap: 8,
              padding: '7px 14px',
              fontSize: 10.5,
              fontWeight: 600,
              color: 'var(--text-3)',
              textTransform: 'uppercase',
              letterSpacing: '.05em',
              borderBottom: '1px solid var(--stroke)',
            }}
          >
            <span>Name</span>
            <span>CPU</span>
            <span>Memory</span>
            <span>Status</span>
            <span>Group</span>
            <span />
          </div>
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {processes.map((p) => (
              <div
                key={`${p.pid}-${p.name}`}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 76px 76px 82px 104px 34px',
                  gap: 8,
                  alignItems: 'center',
                  padding: '6px 14px',
                  fontSize: 12,
                  borderBottom: '1px solid var(--stroke)',
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                <span className="mono" style={{ color: p.cpu > 4 ? 'var(--warn)' : 'var(--text-2)' }}>
                  {p.cpu.toFixed(1)}%
                </span>
                <span className="mono" style={{ color: 'var(--text-2)' }}>
                  {p.mem} MB
                </span>
                <span>
                  <span
                    style={{
                      fontSize: 10.5,
                      padding: '2px 7px',
                      borderRadius: 9,
                      background: p.status === 'Running' ? 'color-mix(in srgb, var(--ok) 15%, transparent)' : 'var(--surface-3)',
                      color: p.status === 'Running' ? 'var(--ok)' : 'var(--text-2)',
                    }}
                  >
                    {p.status}
                  </span>
                </span>
                <span className="muted" style={{ fontSize: 11 }}>{p.group}</span>
                <span>
                  {p.windowId && (
                    <button className="icon-btn danger" title="End task" onClick={() => os.closeWindow(p.windowId)}>
                      <X size={13} />
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
          <div className="dm-statusbar">
            <span>{processes.length} processes</span>
            <span className="mono">CPU {totalCpu.toFixed(1)}%</span>
            <span className="mono">RAM {(totalMem / 1024).toFixed(2)} GB</span>
            <div className="spacer" />
            <span>
              Uptime {Math.floor(performance.now() / 60000)} min · {os.windows.length} windows
            </span>
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', padding: 18, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, alignContent: 'start' }}>
          <div className="perf-card">
            <div className="row" style={{ gap: 7, marginBottom: 8 }}>
              <Wifi size={14} style={{ color: 'var(--accent)' }} /> Network throughput
            </div>
            <SpeedGraph data={history} width={300} height={78} />
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 8, fontSize: 11.5 }}>
              <span className="muted">Download</span>
              <b className="mono">{formatSpeed(dl.totalSpeed || 0)}</b>
            </div>
            <div className="row" style={{ justifyContent: 'space-between', fontSize: 11.5 }}>
              <span className="muted">Transferred</span>
              <b className="mono">{formatBytes(dl.totalDownloaded)}</b>
            </div>
          </div>
          <div className="perf-card">
            <div className="row" style={{ gap: 7, marginBottom: 8 }}>
              <MemoryStick size={14} style={{ color: '#a78bfa' }} /> Memory
            </div>
            <div style={{ fontSize: 26, fontWeight: 600 }} className="mono">
              {mem.toFixed(0)}%
            </div>
            <div className="qp-meter" style={{ height: 6 }}>
              <i style={{ width: `${mem}%`, background: '#a78bfa' }} />
            </div>
            <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>
              {(16 * (mem / 100)).toFixed(1)} GB of 16 GB in use
            </div>
          </div>
          <div className="perf-card">
            <div className="row" style={{ gap: 7, marginBottom: 8 }}>
              <Cpu size={14} style={{ color: '#34d399' }} /> CPU
            </div>
            <div style={{ fontSize: 26, fontWeight: 600 }} className="mono">
              {Math.min(99, totalCpu).toFixed(0)}%
            </div>
            <div className="qp-meter" style={{ height: 6 }}>
              <i style={{ width: `${Math.min(100, totalCpu)}%`, background: '#34d399' }} />
            </div>
            <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>
              Browser runtime · 8 threads
            </div>
          </div>
          <div className="perf-card">
            <div className="row" style={{ gap: 7, marginBottom: 8 }}>
              <Zap size={14} style={{ color: '#fbbf24' }} /> Download engine
            </div>
            <div style={{ fontSize: 12.5, lineHeight: 1.9 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="muted">Active tasks</span>
                <b>{dl.runningTasks.length}</b>
              </div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="muted">Segments live</span>
                <b>{dl.runningTasks.reduce((s, t) => s + t.connections, 0)}</b>
              </div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="muted">Queued</span>
                <b>{dl.tasks.filter((t) => t.status === 'queued' || t.status === 'paused').length}</b>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
