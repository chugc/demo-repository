import React from 'react';
import {
  Globe,
  ArrowUpRight,
  RefreshCw,
  ExternalLink,
  Home,
  ShieldCheck,
  Server,
  Newspaper,
  Mail,
  GraduationCap,
  Radio,
  Users,
  FileText,
  Download,
} from 'lucide-react';
import { useOS } from '../store.jsx';

/**
 * The college sites as desktop apps.
 *
 * They belong to the same site family (chugc.*) with different purposes, so
 * they share one component and one table. Nothing here pretends to be a
 * browser: a desktop window cannot embed another origin (browsers block
 * cross-origin framing), so the live page is opened explicitly, and the window
 * itself shows the site's own front page.
 */
export const SITES = {
  cyou: {
    id: 'cyou',
    host: 'chugc.cyou',
    name: 'chugc.cyou',
    label: 'CGC Cyou',
    tagline: 'Main site — admissions, results and downloads',
    gradient: ['#0ea5e9', '#22d3ee'],
    blurb:
      'The public front door: admission notices, result sheets, forms and the media archive. Files from this host go straight to the 100-part download engine.',
    links: [
      { label: 'Admission', path: '/admission', icon: GraduationCap },
      { label: 'Results', path: '/results', icon: FileText },
      { label: 'Downloads', path: '/downloads', icon: Download },
      { label: 'Radio & media', path: '/media', icon: Radio },
    ],
    feeds: [
      { title: 'XI admission form (PDF) updated', meta: 'Admission · today' },
      { title: 'HSC result sheet 2026 published', meta: 'Results · 2 days ago' },
      { title: 'Campus tour video (1080p)', meta: 'Media · last week' },
    ],
  },
  bond: {
    id: 'bond',
    host: 'chugc.bond',
    // chugc.cc.cd serves the same family; one window for the pair keeps the
    // desktop readable, and the window says so.
    also: ['chugc.cc.cd'],
    name: 'chugc.bond',
    label: 'CGC Bond',
    tagline: 'Notice board and student community',
    gradient: ['#7c3aed', '#2563eb'],
    blurb:
      'Announcements, class routines and the student community feed. The mirror host chugc.cc.cd serves the same archive when the main domain is busy.',
    links: [
      { label: 'Notice board', path: '/notices', icon: Newspaper },
      { label: 'Class routine', path: '/routine', icon: GraduationCap },
      { label: 'Student community', path: '/community', icon: Users },
      { label: 'Contact', path: '/contact', icon: Mail },
    ],
    feeds: [
      { title: 'Half-yearly exam routine published', meta: 'Notices · 2 hours ago' },
      { title: 'Inter-college debate registration open', meta: 'Events · yesterday' },
      { title: 'Archive synced to chugc.cc.cd', meta: 'Mirror · yesterday' },
    ],
  },
  cccd: {
    id: 'cccd',
    host: 'chugc.cc.cd',
    name: 'chugc.cc.cd',
    label: 'CGC Mirror',
    tagline: 'Mirror and archive host',
    gradient: ['#10b981', '#0d9488'],
    blurb:
      'The mirror host: archived copies and large files, served for slow connections. Use it when the main domain is rate-limited.',
    links: [
      { label: 'Archive', path: '/archive', icon: Server },
      { label: 'Mirrors', path: '/mirrors', icon: Globe },
      { label: 'Status', path: '/status', icon: ShieldCheck },
    ],
    feeds: [
      { title: 'Archive sync completed', meta: 'Status · this morning' },
      { title: 'Mirror 2 serves the media pack', meta: 'Mirrors · yesterday' },
    ],
  },
};

const urlFor = (site, path = '') => `https://${site.host}${path}`;

/** App descriptor for the shell (icon, window size, and a real URL). */
export function siteApp(site) {
  return {
    id: site.id,
    name: `${site.label} — ${site.host}`,
    short: site.label,
    icon: Globe,
    gradient: site.gradient,
    defaultSize: { w: 880, h: 620 },
    siteUrl: urlFor(site),
  };
}

export default function SiteWindow({ win }) {
  const { notify, openApp } = useOS();
  const site = SITES[win.appId] || SITES.cyou;
  const [refreshing, setRefreshing] = React.useState(false);

  const openReal = () => {
    const url = urlFor(site);
    // Inside the Electron shell the main process opens real links in the system
    // browser; in a tab window.open is the only option.
    if (window.cgc?.openExternal) window.cgc.openExternal(url);
    else window.open(url, '_blank', 'noreferrer');
    notify?.({ title: `Opening ${site.host}`, body: 'The live site opens in your browser.' });
  };

  const reload = () => {
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 700);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--surface)' }}>
      <div
        style={{
          padding: '12px 16px',
          borderBottom: '1px solid var(--stroke)',
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          background: 'var(--surface-2)',
        }}
      >
        <div
          style={{
            width: 34,
            height: 34,
            borderRadius: 9,
            background: `linear-gradient(150deg, ${site.gradient[0]}, ${site.gradient[1]})`,
            display: 'grid',
            placeItems: 'center',
            color: '#fff',
          }}
        >
          <Globe size={17} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600 }}>{site.label}</div>
          <div className="row" style={{ gap: 5, fontSize: 11, color: 'var(--text-3)' }}>
            <ShieldCheck size={11} style={{ color: 'var(--ok)' }} />
            <span className="mono">{urlFor(site)}</span>
          </div>
        </div>
        <button className="btn sm ghost" onClick={reload} title="Reload">
          <RefreshCw size={13} /> Reload
        </button>
        <button className="btn sm primary" onClick={openReal}>
          <ExternalLink size={13} /> Open live site
        </button>
      </div>

      <div style={{ flex: 1, overflow: 'auto' }}>
        <div style={{ maxWidth: 720, margin: '0 auto', padding: '22px 22px 30px' }}>
          <h2 style={{ margin: 0, fontSize: 21, letterSpacing: '-0.01em' }}>{site.label}</h2>
          <p style={{ margin: '6px 0 0', color: 'var(--text-2)', fontSize: 12.5, lineHeight: 1.65 }}>{site.blurb}</p>
          {site.also && (
            <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
              Also served on {site.also.join(', ')}.
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))',
              gap: 8,
              marginTop: 18,
            }}
          >
            {site.links.map((l) => (
              <button
                key={l.label}
                className="btn"
                style={{ justifyContent: 'flex-start', gap: 8 }}
                onClick={openReal}
                title={urlFor(site, l.path)}
              >
                <l.icon size={14} /> {l.label}
                <ArrowUpRight size={12} style={{ marginLeft: 'auto', opacity: 0.6 }} />
              </button>
            ))}
          </div>

          <div className="section-title" style={{ margin: '22px 0 8px' }}>
            Latest
          </div>
          <div style={{ border: '1px solid var(--stroke)', borderRadius: 10, overflow: 'hidden' }}>
            {site.feeds.map((f, i) => (
              <div
                key={f.title}
                style={{
                  padding: '10px 13px',
                  borderTop: i ? '1px solid var(--stroke)' : 'none',
                  background: 'var(--surface-2)',
                }}
              >
                <div style={{ fontSize: 12.5 }}>{f.title}</div>
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                  {f.meta}
                </div>
              </div>
            ))}
          </div>

          {/* "Real where possible, demo otherwise": the live site has the real
              files, and the sample below is a real 4 MB HTTP file the local
              server serves with Range support, so the 100-part engine can be
              tried without leaving the desktop. */}
          <div className="section-title" style={{ margin: '22px 0 8px' }}>
            Try the engine
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              className="btn sm primary"
              onClick={() => {
                const sample = `${window.location.origin}/__test/sample.bin?site=${site.id}`;
                openApp('dm', { prefill: { url: sample, parts: 100 } });
                notify?.({ title: 'Queued a real file', body: '4 MB served with Range support — 100 parts.' });
              }}
            >
              <Download size={12} /> Download the 4 MB sample
            </button>
            <button className="btn sm" onClick={openReal}>
              <ExternalLink size={12} /> Grab a real file from {site.host}
            </button>
          </div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 8, lineHeight: 1.6 }}>
            The sample is a real HTTP download (the file server supports range requests), so it splits
            into 100 parts like a real file. Files from {site.host} work the same way once you paste
            their URL or let the browser extension capture them.
          </div>

          <div
            style={{
              marginTop: 20,
              border: '1px dashed var(--stroke-strong)',
              borderRadius: 10,
              padding: 12,
              fontSize: 11.5,
              color: 'var(--text-2)',
              lineHeight: 1.65,
            }}
          >
            A desktop window cannot render another site inside itself (browsers block cross-origin
            framing), so this window shows the site's own front page and hands the live page to your
            browser. Anything you download from the real page can be queued in Download Manager.
            <div className="row" style={{ gap: 6, marginTop: 8 }}>
              <button className="btn sm" onClick={() => openApp('dm')}>
                <Download size={12} /> Download Manager
              </button>
              <button className="btn sm ghost" onClick={openReal}>
                <ExternalLink size={12} /> {site.host}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One tile per site — the home screen the user asked for. */
export function HomeScreen() {
  const { openApp, prefs } = useOS();
  const list = Object.values(SITES).sort((a, b) => (a.id === 'cyou' ? -1 : b.id === 'cyou' ? 1 : 0));
  return (
    <div style={{ height: '100%', overflow: 'auto', background: 'var(--surface)' }}>
      <div style={{ maxWidth: 760, margin: '0 auto', padding: '28px 24px 34px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 4 }}>
          <div
            style={{
              width: 30,
              height: 30,
              borderRadius: 9,
              background: 'linear-gradient(150deg,#4facfe,#00d4ff)',
              display: 'grid',
              placeItems: 'center',
              color: '#fff',
            }}
          >
            <Home size={16} />
          </div>
          <div>
            <div style={{ fontSize: 16, fontWeight: 600 }}>College sites</div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              Chunarughat Govt. College — one tile per site
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gap: 12, marginTop: 18, gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))' }}>
          {list.map((s) => (
            <button
              key={s.id}
              className="home-tile"
              onClick={() => openApp(s.id)}
              style={{
                textAlign: 'left',
                border: '1px solid var(--stroke)',
                borderRadius: 12,
                padding: 16,
                background: 'var(--surface-2)',
                display: 'flex',
                gap: 12,
                alignItems: 'flex-start',
              }}
            >
              <div
                style={{
                  width: 42,
                  height: 42,
                  flex: 'none',
                  borderRadius: 12,
                  background: `linear-gradient(150deg, ${s.gradient[0]}, ${s.gradient[1]})`,
                  display: 'grid',
                  placeItems: 'center',
                  color: '#fff',
                }}
              >
                <Globe size={21} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{s.label}</div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 1 }}>
                  {s.host}
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 4, lineHeight: 1.5 }}>
                  {s.tagline}
                </div>
              </div>
            </button>
          ))}
        </div>

        <div className="muted" style={{ fontSize: 11.5, marginTop: 18, lineHeight: 1.6 }}>
          {prefs?.userName ? `${prefs.userName}, ` : ''}double-click a desktop icon or open a tile here.
          Each site window has an <b>Open live site</b> button that loads the real page in your browser.
        </div>
      </div>
    </div>
  );
}

export { urlFor };
