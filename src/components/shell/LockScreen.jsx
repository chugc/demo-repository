import React, { useEffect, useState } from 'react';
import { Lock, ArrowRight, Power, RotateCcw, User } from 'lucide-react';
import { useOS } from '../../store.jsx';
import { clock, clockSeconds, dateLong } from '../../lib/utils.js';

export default function LockScreen() {
  const { prefs, unlock } = useOS();
  const [now, setNow] = useState(new Date());
  const [password, setPassword] = useState('');
  const [shake, setShake] = useState(false);
  const [hint, setHint] = useState('Press Enter, or type anything');

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const submit = (e) => {
    e.preventDefault();
    // A demo lock — any input (or none) unlocks, exactly like a screensaver.
    unlock();
  };

  return (
    <div className={`lockscreen ${prefs.wallpaper ? `wp-${prefs.wallpaper}` : ''}`}>
      <div className="lock-veil" />
      <div className="lock-center">
        <div className="lock-time mono">{clockSeconds(now).replace(/\s?[AP]M/, '')}</div>
        <div className="lock-date">{dateLong(now)}</div>
      </div>

      <form className={`lock-panel ${shake ? 'shake' : ''}`} onSubmit={submit}>
        <div className="avatar" style={{ width: 54, height: 54, fontSize: 20 }}>
          {prefs.userName.slice(0, 1).toUpperCase()}
        </div>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{prefs.userName}</div>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {hint}
          </div>
        </div>
        <div className="lock-input">
          <Lock size={14} className="muted" />
          <input
            autoFocus
            type="password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button type="submit" className="lock-submit" title="Unlock">
            <ArrowRight size={15} />
          </button>
        </div>
        <div className="lock-actions">
          <button type="button" className="lock-action" onClick={unlock} title="Log in">
            <User size={13} /> Log in
          </button>
          <button
            type="button"
            className="lock-action"
            onClick={() => window.location.reload()}
            title="Restart session"
          >
            <RotateCcw size={13} /> Restart
          </button>
          <button
            type="button"
            className="lock-action danger"
            onClick={() => {
              if (confirm('Shut down and clear demo data?')) {
                localStorage.clear();
                window.location.reload();
              }
            }}
            title="Shut down"
          >
            <Power size={13} /> Power off
          </button>
        </div>
      </form>
    </div>
  );
}
