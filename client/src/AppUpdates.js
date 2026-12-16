import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import api from './api';
import packageInfo from '../package.json';
import updateCopy from './update-copy/updates.json';
import './AppUpdates.css';

const UpdateContext = createContext(null);
const webVersion = packageInfo.version;
const attendanceActivity = new Set();

// Location, biometric prompts, and saving all belong to the same submission.
export function startAttendanceForUpdate() {
  const ticket = Symbol();
  attendanceActivity.add(ticket);
  return () => attendanceActivity.delete(ticket);
}

export function newerVersion(latest, current) {
  const parse = value => typeof value === 'string' && /^\d{1,6}(?:\.\d{1,6}){1,2}$/.test(value) ? value.split('.').map(Number) : null;
  const next = parse(latest), installed = parse(current);
  if (!next || !installed) return false;
  for (let index = 0; index < 3; index++) {
    const difference = (next[index] || 0) - (installed[index] || 0);
    if (difference) return difference > 0;
  }
  return false;
}

export function webBuild(sources) {
  for (const path of sources) {
    const match = typeof path === 'string' && /(?:^|\/)static\/js\/main\.([a-f0-9]{8,64})\.js(?:$|\?)/i.exec(path);
    if (match) return match[1];
  }
  return null;
}

const apple = () => window.webkit?.messageHandlers?.attendance;
const read = (storage, key) => { try { return window[storage].getItem(key); } catch { return null; } };
const write = (storage, key, value) => {
  try {
    if (value === null) window[storage].removeItem(key);
    else window[storage].setItem(key, value);
  } catch { /* The banner still works when private storage is disabled. */ }
};

export function UpdateProvider({ children }) {
  const ios = typeof apple()?.postMessage === 'function';
  const [build] = useState(() => webBuild(Array.from(document.scripts, script => script.src)));
  const [metadata, setMetadata] = useState(null);
  const [available, setAvailable] = useState(null);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState(null);
  const [deferred, setDeferred] = useState(() => read('sessionStorage', 'attendance-store-deferred'));
  const checking = useRef(null);
  const timer = useRef(null);
  const language = (metadata?.language || navigator.language || 'en').slice(0, 2).toLowerCase();
  function t(key, version) {
    return (updateCopy[language] || updateCopy.en)[key].replace('{version}', version || '');
  }
  const installed = ios ? metadata?.version : build ? webVersion + ' · ' + build : webVersion;
  const check = useCallback(async () => {
    if (checking.current) return checking.current;
    const request = (async () => {
      if (ios) {
        const info = await apple().postMessage({ action: 'appUpdateInfo' });
        setMetadata(info);
        if (info?.upgraded) setNotice('current');
        const { data } = await api.get('/app-updates/ios');
        const iosUpdate = /^\d{5,20}$/.test(data?.appId) && newerVersion(data.version, info?.version) ? data : null;
        setAvailable(iosUpdate);
        return { found: Boolean(iosUpdate), configured: Boolean(data?.appId) };
      }
      if (!build) return { found: false };
      const response = await fetch('/asset-manifest.json', { cache: 'no-store', signal: AbortSignal.timeout?.(10000) });
      if (!response.ok) throw new Error('Update check unavailable');
      const data = await response.json();
      const next = webBuild([data?.files?.['main.js'], ...(Array.isArray(data?.entrypoints) ? data.entrypoints : [])]);
      if (!next) throw new Error('Update manifest unavailable');
      setAvailable(next !== build ? { build: next } : null);
      return { found: next !== build };
    })();
    checking.current = request;
    try { return await request; }
    finally { if (checking.current === request) checking.current = null; }
  }, [ios, build]);

  useEffect(() => {
    if (build && read('sessionStorage', 'attendance-web-updated') === build) {
      write('sessionStorage', 'attendance-web-updated', null);
      setNotice('current');
    }
    let live = true;
    function background() { if (live && !document.hidden) check().catch(() => {}); }
    background();
    const interval = window.setInterval(background, 60_000);
    document.addEventListener('visibilitychange', background);
    window.addEventListener('online', background);
    return () => {
      live = false;
      window.clearInterval(interval);
      window.clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', background);
      window.removeEventListener('online', background);
    };
  }, [check, build]);

  useEffect(() => {
    if (notice !== 'current') return;
    const hide = window.setTimeout(() => setNotice(''), 8000);
    return () => window.clearTimeout(hide);
  }, [notice]);

  async function refresh() {
    setNotice('checking');
    try {
      const result = await check();
      if (result.found) { setDeferred(null); setNotice(''); if (ios) setDialog('details'); }
      else setNotice(ios && !result.configured ? 'storeUnavailable' : 'current');
    } catch { setNotice('unavailable'); }
  }

  function apply() {
    if (attendanceActivity.size) { setNotice('wait'); return; }
    if (ios) {
      if (!available) return;
      apple().postMessage({ action: 'openAppStore', appId: available.appId })
        .then(() => { setDialog(null); setNotice(''); }).catch(() => setNotice('unavailable'));
      return;
    }
    if (!available || dialog === 'updating') return;
    setDialog('updating');
    timer.current = window.setTimeout(() => {
      if (attendanceActivity.size) { setDialog(null); setNotice('wait'); return; }
      write('sessionStorage', 'attendance-web-updated', available.build);
      window.location.reload();
      // A browser may let a user cancel leaving a page with an unsaved draft.
      timer.current = window.setTimeout(() => {
        write('sessionStorage', 'attendance-web-updated', null);
        setDialog(null);
      }, 1800);
    }, 420);
  }

  function defer() {
    if (available && !available.required) {
      setDeferred(available.version);
      write('sessionStorage', 'attendance-store-deferred', available.version);
    }
    setDialog(null);
  }

  const visible = Boolean(available && (!ios || available.required || deferred !== available.version));
  return <UpdateContext.Provider value={{ ios, t, installed, notice, visible, refresh, apply: ios ? () => { setNotice(''); setDialog('details'); } : apply }}>
    {children}
    {dialog && <UpdateDialog title={t(dialog)} busy={dialog === 'updating'} close={defer}>
      {dialog === 'updating' ? <progress aria-label={t('updating')} /> : available && <>
        <p>{t('version', available.version)}</p><strong>{t('news')}</strong><ul><li>{t('defaultNotes')}</li></ul>
        {notice && <p role="status">{t(notice, installed)}</p>}
        <div className="app-update-actions">{!available.required && <button type="button" onClick={defer}>{t('later')}</button>}
          <button type="button" className="app-update-primary" onClick={apply}>{t('now')}</button></div>
      </>}
    </UpdateDialog>}
  </UpdateContext.Provider>;
}

function UpdateDialog({ title, busy, children, close }) {
  const ref = useRef(null);
  useEffect(() => {
    const modal = ref.current;
    modal.showModal();
    return () => modal.close();
  }, []);
  return <dialog ref={ref} className="app-update-dialog" aria-label={title} onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2>{title}</h2>{children}
  </dialog>;
}

export function AppUpdateBanner() {
  const updates = useContext(UpdateContext);
  if (!updates) return null;
  const { ios, t, installed, visible, notice, apply } = updates;
  if (!visible && !['current', 'wait'].includes(notice)) return null;
  return <aside className="app-update-banner" aria-label={t('settings')}>
    <div role="status">{visible && t(ios ? 'available' : 'webAvailable')}{notice && ['current', 'wait'].includes(notice) && <p>{t(notice, installed)}</p>}</div>
    {visible && <button type="button" className="app-update-primary" onClick={apply}>{t(ios ? 'update' : 'refresh')}</button>}
  </aside>;
}

export function AppUpdateSettings() {
  const updates = useContext(UpdateContext);
  if (!updates) return null;
  const { t, installed, notice, refresh } = updates;
  return <div className="app-update-settings">
    {installed && <small>{t('version', installed)}</small>}
    <button type="button" onClick={refresh} disabled={notice === 'checking'}>{t('settings')}</button>
    {notice && !['current', 'wait'].includes(notice) && <p role="status">{t(notice, installed)}</p>}
  </div>;
}
