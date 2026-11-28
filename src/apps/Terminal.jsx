import React, { useEffect, useRef, useState } from 'react';
import { useOS } from '../store.jsx';
import { APPS, APP_MAP } from '../lib/apps.js';
import { vfs } from '../lib/vfs.js';
import { formatBytes, sleep } from '../lib/utils.js';
import { useDownloads } from '../lib/useDownloads.js';
import { APP_VERSION, APP_TAGLINE } from '../lib/version.js';

const BANNER = [
  `CGC Download Manager ${APP_VERSION}  ·  ${APP_TAGLINE}`,
  'Type "help" for a list of commands.',
  '',
];

export default function Terminal({ win }) {
  const os = useOS();
  const dl = useDownloads();
  const [lines, setLines] = useState([
    ...BANNER.map((t) => ({ type: 'out', text: t })),
    { type: 'out', text: 'Tip: try `dl https://example.com/movie.mp4` to send something to Download Manager.' },
    { type: 'out', text: '' },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState([]);
  const [hIndex, setHIndex] = useState(-1);
  const scroller = useRef(null);
  const inputRef = useRef(null);
  const cwd = useRef('~');

  const push = (...entries) => setLines((l) => [...l, ...entries.map((e) => (typeof e === 'string' ? { type: 'out', text: e } : e))]);

  useEffect(() => {
    const el = scroller.current;
    if (el) {
      if (typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight });
      else el.scrollTop = el.scrollHeight;
    }
  }, [lines]);

  const prompt = `cgc@college ${cwd.current} $`;

  const commands = {
    help: () => [
      { type: 'out', text: 'Available commands:' },
      { type: 'dim', text: '  help                  this list' },
      { type: 'dim', text: '  ls [dir]              list files' },
      { type: 'dim', text: '  cat <file>            print a file' },
      { type: 'dim', text: '  open <app>            launch an app' },
      { type: 'dim', text: '  dl <url> [name]       add a download' },
      { type: 'dim', text: '  speed                 live download stats' },
      { type: 'dim', text: '  theme <dark|light>    change the theme' },
      { type: 'dim', text: '  wall <1-5>            change the wallpaper' },
      { type: 'dim', text: '  neofetch              system info' },
      { type: 'dim', text: '  clear                 clear the screen' },
    ],
    ls: (args) => {
      const dir = args[0];
      const files = dir ? vfs.files(dir.replace(/^~\/?/, '').replace(/\/$/, '')) : vfs.files();
      if (!files.length) return [{ type: 'dim', text: '(empty)' }];
      return files.map((f) => ({
        type: 'out',
        text: `${f.name.padEnd(30, ' ')} ${formatBytes(f.size).padStart(9, ' ')}  ${f.folder}`,
      }));
    },
    cat: (args) => {
      const name = args.join(' ');
      const file = vfs.files().find((f) => f.name.toLowerCase() === name.toLowerCase());
      if (!file) return [{ type: 'err', text: `cat: ${name}: no such file` }];
      return [{ type: 'out', text: file.content || `<binary file ${file.name}>` }];
    },
    open: (args) => {
      const target = args[0]?.toLowerCase();
      if (!target) return [{ type: 'err', text: 'open: which app?' }];
      const app = APPS.find((a) => a.id === target || a.name.toLowerCase().startsWith(target));
      if (!app) return [{ type: 'err', text: `open: unknown app "${target}". Try: files, notes, dm, music, settings` }];
      os.openApp(app.id);
      return [{ type: 'ok', text: `Launched ${app.name}.` }];
    },
    dl: (args) => {
      const url = args.find((a) => a.startsWith('http'));
      if (!url) return [{ type: 'err', text: 'dl: usage — dl https://example.com/file.zip' }];
      const name = args.find((a) => !a.startsWith('http'));
      const task = dl.addTask({ url, name, startImmediately: true });
      return [
        { type: 'ok', text: `Queued → Download Manager (${task}).` },
        { type: 'dim', text: '   Run `open dm` or click the taskbar speed badge to watch it.' },
      ];
    },
    speed: () => {
      if (!dl.runningTasks.length) return [{ type: 'dim', text: 'No active transfers.' }];
      return dl.runningTasks.map((t) => ({
        type: 'out',
        text: `${t.name}  ${((t.downloaded / t.size) * 100).toFixed(1)}%  ${formatBytes(t.speed)}/s`,
      }));
    },
    theme: (args) => {
      const mode = args[0];
      if (!['dark', 'light'].includes(mode)) return [{ type: 'err', text: 'theme: expected dark or light' }];
      os.setPref({ theme: mode });
      return [{ type: 'ok', text: `Theme set to ${mode}.` }];
    },
    wall: (args) => {
      const ids = ['photo', 'bloom', 'dusk', 'mint', 'graphite'];
      const n = Number(args[0]);
      if (!n || n < 1 || n > 5) return [{ type: 'err', text: 'wall: pick 1-5' }];
      os.setPref({ wallpaper: ids[n - 1] });
      return [{ type: 'ok', text: `Wallpaper ${n} applied.` }];
    },
    neofetch: () => [
      { type: 'accent', text: '       ▄▄▄▄▄▄▄        cgc@college' },
      { type: 'out', text: '     ▄█████████▄      ---------' },
      { type: 'out', text: `    █████████████     OS: CGC Download Manager ${APP_VERSION}` },
      { type: 'out', text: '    ███  ███  ███     Host: Browser Runtime' },
      { type: 'out', text: '    █████████████     Kernel: React 19' },
      { type: 'out', text: '     ▀█████████▀      Shell: cgc-sh' },
      { type: 'out', text: '       ▀▀▀▀▀▀▀        Downloads: ' + dl.tasks.length + ' tasks' },
    ],
    whoami: () => [{ type: 'out', text: os.prefs.userName.toLowerCase() }],
    date: () => [{ type: 'out', text: new Date().toString() }],
    echo: (args) => [{ type: 'out', text: args.join(' ') }],
    cd: (args) => {
      const target = args[0] || '~';
      const map = { '~': '~', '~/downloads': '~/Downloads', downloads: '~/Downloads', documents: '~/Documents', '~/documents': '~/Documents' };
      cwd.current = map[target.toLowerCase()] || cwd.current;
      return [];
    },
    clear: () => {
      setLines([]);
      return [];
    },
    sudo: () => [{ type: 'err', text: 'cgc is not in the sudoers file. This incident has been reported. 🚨' }],
    exit: () => {
      os.closeWindow(win.id);
      return [];
    },
    matrix: async () => {
      for (let i = 0; i < 6; i++) {
        await sleep(90);
        push({ type: 'ok', text: Array.from({ length: 46 }, () => (Math.random() > 0.5 ? '1' : '0')).join(' ') });
      }
      return [{ type: 'dim', text: 'Wake up, cgc…' }];
    },
  };

  const run = async (raw) => {
    const line = raw.trim();
    push({ type: 'cmd', text: `${prompt} ${raw}` });
    if (!line) return;
    setHistory((h) => [line, ...h]);
    setHIndex(-1);
    const [cmd, ...args] = line.split(/\s+/);
    const fn = commands[cmd.toLowerCase()];
    if (!fn) {
      push({ type: 'err', text: `cgc-sh: command not found: ${cmd}` });
      return;
    }
    setBusy(true);
    try {
      const out = await fn(args);
      if (Array.isArray(out) && out.length) push(...out);
    } catch (err) {
      push({ type: 'err', text: String(err.message || err) });
    } finally {
      setBusy(false);
    }
  };

  const colors = { out: '#d9e0ea', dim: 'rgba(217,224,234,.5)', err: '#ff8b8b', ok: '#6ee7b7', cmd: '#8ecbff', accent: '#c4b5fd' };

  return (
    <div
      style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#0c1118', color: '#d9e0ea' }}
      onClick={() => inputRef.current?.focus()}
    >
      <div
        ref={scroller}
        style={{
          flex: 1,
          overflow: 'auto',
          padding: '12px 14px',
          fontFamily: "'Cascadia Code', ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
          fontSize: 12.5,
          lineHeight: 1.55,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {lines.map((l, i) => (
          <div key={i} style={{ color: colors[l.type] || colors.out }}>
            {l.text || ' '}
          </div>
        ))}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#8ecbff' }}>
          <span style={{ flex: 'none' }}>{prompt}</span>
          <input
            ref={inputRef}
            autoFocus
            value={input}
            disabled={busy}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const value = input;
                setInput('');
                run(value);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                const next = Math.min(history.length - 1, hIndex + 1);
                setHIndex(next);
                setInput(history[next] || '');
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                const next = Math.max(-1, hIndex - 1);
                setHIndex(next);
                setInput(next === -1 ? '' : history[next] || '');
              }
            }}
            style={{
              flex: 1,
              background: 'transparent',
              border: 0,
              outline: 0,
              color: '#eaf2ff',
              fontFamily: 'inherit',
              fontSize: 'inherit',
            }}
          />
        </div>
      </div>
      <div
        style={{
          padding: '4px 12px',
          borderTop: '1px solid rgba(255,255,255,.08)',
          fontSize: 10.5,
          color: 'rgba(217,224,234,.45)',
          display: 'flex',
          gap: 14,
        }}
      >
        <span>browser edition</span>
        <span>{dl.runningTasks.length} transfer(s)</span>
        <div style={{ flex: 1 }} />
        <span>UTF-8</span>
      </div>
    </div>
  );
}
