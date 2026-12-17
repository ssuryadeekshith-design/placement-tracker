import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import api from './api';
import packageInfo from '../package.json';
import updateCopy from './update-copy/updates.json';
import { ACTION, TRIGGER, WEB_TOUR_TARGETS, decidePrompt, firstName, localDay, remindAt, showPostponedNote } from './updatePrompt';
import './AppUpdates.css';

const UpdateContext = createContext(null);
const webVersion = packageInfo.version;
const attendanceActivity = new Set();
const successListeners = new Set();

// Location, biometric prompts, and saving all belong to the same submission.
export function startAttendanceForUpdate() {
  const ticket = Symbol();
  attendanceActivity.add(ticket);
  return () => attendanceActivity.delete(ticket);
}

/** Call right after a successful check-in. The update card may follow once the tick has played (2 s later). */
export function celebrateAttendanceForUpdate() {
  successListeners.forEach(listener => listener());
}

/** Tell the update card who is signed in, for "Hey Ravi" and HR-only highlights. */
export function useUpdateIdentity(fullName, hr) {
  const updates = useContext(UpdateContext);
  const setIdentity = updates?.setIdentity;
  useEffect(() => { setIdentity?.(fullName || hr ? { fullName: fullName || '', hr: Boolean(hr) } : null); }, [setIdentity, fullName, hr]);
}

/** True while an update is waiting: show a small blue dot on Profile and settings. */
export function useUpdateBadge() {
  return Boolean(useContext(UpdateContext)?.badge);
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
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
const memoryKey = version => `attendance-update-ios-${version}`;
const readMemory = version => { try { return JSON.parse(read('localStorage', memoryKey(version)) || '{}'); } catch { return {}; } };
const writeMemory = (version, memory) => write('localStorage', memoryKey(version), JSON.stringify(memory));

export function UpdateProvider({ children }) {
  const ios = typeof apple()?.postMessage === 'function';
  const [build] = useState(() => webBuild(Array.from(document.scripts, script => script.src)));
  const [metadata, setMetadata] = useState(null);
  const [available, setAvailable] = useState(null);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState(null);
  const [identity, setIdentity] = useState(null);
  const [highlights, setHighlights] = useState(null);
  const [waiting, setWaiting] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  const [tour, setTour] = useState(null);
  const checking = useRef(null);
  const timer = useRef(null);
  const opened = useRef(false);
  const language = (metadata?.language || navigator.language || 'en').slice(0, 2).toLowerCase();
  const t = useCallback((key, values) => {
    const params = typeof values === 'string' || values === undefined ? { version: values || '' } : values;
    return Object.entries(params).reduce((line, [name, value]) => line.replaceAll(`{${name}}`, value ?? ''),
      (updateCopy[language] || updateCopy.en)[key] ?? updateCopy.en[key] ?? key);
  }, [language]);
  const named = (key, name) => name ? t(key, { name }) : t(`${key}NoName`);
  const installed = ios ? metadata?.version : build ? webVersion + ' · ' + build : webVersion;
  const report = useCallback((event, version) => {
    if (!ios || !version) return;
    api.post?.('/app-updates/events', { platform: 'ios', version, event })?.catch?.(() => {});
  }, [ios]);
  const loadHighlights = useCallback(async version => {
    const lang = ['en', 'kn', 'hi'].includes(language) ? language : 'en';
    try {
      const { data } = await api.get(`/app-updates/highlights?platform=ios&version=${encodeURIComponent(version)}&lang=${lang}`);
      const items = (Array.isArray(data?.highlights) ? data.highlights : []).filter(item => item?.text).slice(0, 4);
      return items.length ? items : [{ icon: '✨', text: t('whatsNewEmpty') }];
    } catch { return [{ icon: '✨', text: t('whatsNewEmpty') }]; }
  }, [language, t]);

  const check = useCallback(async () => {
    if (checking.current) return checking.current;
    const request = (async () => {
      if (ios) {
        const info = await apple().postMessage({ action: 'appUpdateInfo' });
        setMetadata(info);
        if (info?.upgraded) { setNotice('current'); setCelebrating(true); report('updated', info.version); }
        const { data } = await api.get('/app-updates/ios');
        const iosUpdate = /^\d{5,20}$/.test(data?.appId) && newerVersion(data.version, info?.version) ? data : null;
        setAvailable(iosUpdate);
        return { found: Boolean(iosUpdate), configured: Boolean(data?.appId), update: iosUpdate };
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
  }, [ios, build, report]);

  const openCard = useCallback(async update => {
    if (!update || attendanceActivity.size) return;
    writeMemory(update.version, { ...readMemory(update.version), lastCardDay: localDay(Date.now()) });
    report('seen', update.version);
    setHighlights(await loadHighlights(update.version));
    setDialog('card');
  }, [loadHighlights, report]);

  // The App Store card follows the same timing rules as Android.
  const prompt = useCallback((trigger, update = available) => {
    if (!ios || !update?.version) { setWaiting(false); return; }
    const memory = readMemory(update.version);
    const action = decidePrompt({ available: true, required: update.required === true, attending: attendanceActivity.size > 0,
      trigger, today: localDay(Date.now()), now: Date.now(), memory });
    setWaiting(action === ACTION.WAITING_BANNER);
    if (action === ACTION.CARD) openCard(update);
  }, [ios, available, openCard]);

  useEffect(() => {
    if (build && read('sessionStorage', 'attendance-web-updated') === build) {
      write('sessionStorage', 'attendance-web-updated', null);
      setNotice('current');
    }
    let live = true;
    function background() {
      if (!live || document.hidden) return;
      check().then(result => {
        if (!live || !result?.update) return;
        prompt(opened.current ? TRIGGER.RESUME : TRIGGER.APP_OPEN, result.update);
        opened.current = true;
      }).catch(() => {});
    }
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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [check, build]);

  useEffect(() => {
    let wait;
    const listener = () => { window.clearTimeout(wait); wait = window.setTimeout(() => prompt(TRIGGER.ATTENDANCE_SUCCESS), 2400); };
    successListeners.add(listener);
    return () => { successListeners.delete(listener); window.clearTimeout(wait); };
  }, [prompt]);

  useEffect(() => {
    if (notice !== 'current') return;
    const hide = window.setTimeout(() => setNotice(''), 8000);
    return () => window.clearTimeout(hide);
  }, [notice]);

  // Celebrate a finished iPhone update once we know who is signed in.
  useEffect(() => {
    if (!celebrating || !identity || !metadata?.version) return;
    let live = true;
    loadHighlights(metadata.version).then(items => { if (live) { setHighlights(items); setDialog('celebrate'); } });
    return () => { live = false; };
  }, [celebrating, identity, metadata, loadHighlights]);

  async function refresh() {
    setNotice('checking');
    try {
      const result = await check();
      if (result.found) { setNotice(''); if (ios) openCard(result.update); }
      else setNotice(ios && !result.configured ? 'storeUnavailable' : 'current');
    } catch { setNotice('unavailable'); }
  }

  function apply() {
    if (attendanceActivity.size) { setNotice('wait'); return; }
    if (ios) {
      if (!available) return;
      report('update_now', available.version);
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

  function later(choice) {
    if (!available || available.required) return;
    const memory = readMemory(available.version);
    writeMemory(available.version, { ...memory, remindAt: remindAt(choice, Date.now()), postponed: (memory.postponed || 0) + 1 });
    report(`later_${choice === 'tonight' ? 'tonight' : 'morning'}`, available.version);
    setWaiting(false);
    setDialog(null);
  }

  async function whatsNew() {
    if (!ios || !metadata?.version) return;
    setHighlights(await loadHighlights(metadata.version));
    setDialog('whats-new');
  }

  function startTour() {
    const steps = (highlights || []).filter(item => WEB_TOUR_TARGETS[item.tourTarget]).slice(0, 3);
    setDialog(null);
    setCelebrating(false);
    if (steps.length) setTour({ steps, index: 0 });
  }

  const visible = Boolean(available);
  const memory = available?.version ? readMemory(available.version) : {};
  const name = firstName(identity?.fullName);
  const closeSheet = () => { setDialog(null); if (dialog === 'celebrate') setCelebrating(false); };
  return <UpdateContext.Provider value={{ ios, t, installed, notice, visible, waiting, badge: ios && visible, setIdentity, refresh, whatsNew,
    postponedNote: ios && available && !available.required && showPostponedNote(memory),
    apply: ios ? () => { setNotice(''); openCard(available); } : apply }}>
    {children}
    {dialog === 'updating' && <UpdateDialog title={t('updating')} busy close={() => {}}><progress aria-label={t('updating')} /></UpdateDialog>}
    {dialog === 'card' && available && <UpdateSheet label={named(available.required ? 'cardRequiredHeadline' : 'cardHeadline', name)} close={closeSheet}>
      <Rocket />
      <h2>{named(available.required ? 'cardRequiredHeadline' : 'cardHeadline', name)}</h2>
      <p className="update-meta">{t('cardMetaNoSize', { version: available.version })}</p>
      <Highlights title={t('whatsNew')} items={highlights} />
      {available.required ? <p className="update-note">{t('requiredNote')}</p> : showPostponedNote(memory) && <p className="update-note">{t('postponedNote')}</p>}
      {notice === 'wait' && <p role="status" className="update-note">{t('wait')}</p>}
      <button type="button" className="update-shine" onClick={apply}>{t('updateNow')}</button>
      <p className="update-store-note">{t('appStoreNote')}</p>
      {!available.required && <RemindLater t={t} choose={later} />}
    </UpdateSheet>}
    {dialog === 'celebrate' && <UpdateSheet label={named('celebrate', name)} close={closeSheet}>
      <Confetti />
      <h2>{named('celebrate', name)}</h2>
      <p className="update-meta">{t('current', metadata?.version)}</p>
      {(highlights || []).some(item => WEB_TOUR_TARGETS[item.tourTarget]) ? <>
        <p>{t('tourOffer')}</p>
        <button type="button" className="update-shine" onClick={startTour}>{t('tourStart')}</button>
        <button type="button" className="update-link" onClick={closeSheet}>{t('skip')}</button>
      </> : <>
        <Highlights title={t('whatsNew')} items={highlights} />
        <button type="button" className="update-shine" onClick={closeSheet}>{t('close')}</button>
      </>}
    </UpdateSheet>}
    {dialog === 'whats-new' && <UpdateSheet label={t('whatsNew')} close={closeSheet}>
      <h2>{t('whatsNew')}</h2>
      <p className="update-meta">{t('version', metadata?.version)}</p>
      <ul className="update-list">{(highlights || []).map((item, index) => <li key={index}><span aria-hidden="true">{item.icon}</span>{item.text}</li>)}</ul>
      <button type="button" className="update-shine" onClick={closeSheet}>{t('close')}</button>
    </UpdateSheet>}
    {tour && <WhatsNewTour tour={tour} setTour={setTour} t={t} />}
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

/** Bottom sheet that slides up (static when Reduce motion is on). Closing is always allowed. */
function UpdateSheet({ label, close, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const modal = ref.current;
    modal.showModal();
    return () => modal.close();
  }, []);
  return <dialog ref={ref} className="update-sheet" aria-label={label}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === ref.current) close(); }}>
    <div className="update-sheet-body"><span className="update-grabber" aria-hidden="true" />{children}</div>
  </dialog>;
}

function Rocket() {
  return <svg className="update-rocket" viewBox="0 0 120 120" aria-hidden="true" focusable="false">
    <g className="update-sparkles">{[[20, 70], [100, 64], [30, 98], [92, 96], [60, 108], [14, 90], [106, 86]].map(([x, y], index) =>
      <path key={index} d={`M${x} ${y - 5}Q${x} ${y} ${x + 5} ${y}Q${x} ${y} ${x} ${y + 5}Q${x} ${y} ${x - 5} ${y}Q${x} ${y} ${x} ${y - 5}Z`}
        fill={['#2563eb', '#facc15', '#f472b6'][index % 3]} />)}</g>
    <g className="update-rocket-body">
      <path className="update-flame" d="M52 84Q60 112 68 84Z" fill="#fb923c" /><path className="update-flame" d="M56 84Q60 102 64 84Z" fill="#facc15" />
      <path d="M48 62L36 86L48 80ZM72 62L84 86L72 80Z" fill="var(--update-blue-deep)" />
      <path d="M60 22C76 36 74 66 71 84H49C46 66 44 36 60 22Z" fill="var(--update-blue)" />
      <circle cx="60" cy="50" r="7.5" fill="#fff" /><circle cx="60" cy="50" r="4.5" fill="var(--update-blue-deep)" />
    </g>
  </svg>;
}

function Highlights({ title, items }) {
  if (!items?.length) return null;
  return <section className="update-highlights" aria-label={title}>
    <h3>{title}</h3>
    <ul className={items.length === 1 ? 'single' : ''}>{items.map((item, index) =>
      <li key={index}><span className="update-highlight-icon" aria-hidden="true">{item.icon}</span><span>{item.text}</span></li>)}</ul>
  </section>;
}

function RemindLater({ t, choose }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" className="update-link" onClick={() => setOpen(true)}>{t('remindLater')}</button>;
  return <div className="update-remind" role="group" aria-label={t('remindTitle')}>
    <p>{t('remindTitle')}</p>
    <div><button type="button" onClick={() => choose('tonight')} autoFocus>{t('remindTonight')}</button>
      <button type="button" onClick={() => choose('morning')}>{t('remindMorning')}</button></div>
  </div>;
}

function Confetti() {
  if (reduceMotion()) return null;
  const colors = ['#2563eb', '#facc15', '#f472b6', '#34d399', '#fb923c'];
  return <div className="update-confetti" aria-hidden="true">{Array.from({ length: 40 }, (_, index) =>
    <i key={index} style={{ left: `${(index * 37) % 100}%`, background: colors[index % colors.length], animationDelay: `${(index % 8) * 60}ms`,
      '--drift': `${((index * 53) % 60) - 30}px` }} />)}</div>;
}

/** 2–3 step spotlight on the real buttons that changed. Skip any time. */
function WhatsNewTour({ tour, setTour, t }) {
  const step = tour.steps[tour.index];
  const target = step && document.querySelector(`[data-tour="${WEB_TOUR_TARGETS[step.tourTarget]}"]`);
  useEffect(() => {
    if (!step) return undefined;
    if (!target) { setTour(current => current && (current.index + 1 < current.steps.length ? { ...current, index: current.index + 1 } : null)); return undefined; }
    target.classList.add('update-spotlight');
    target.scrollIntoView?.({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
    return () => target.classList.remove('update-spotlight');
  }, [step, target, setTour]);
  if (!step || !target) return null;
  const last = tour.index >= tour.steps.length - 1;
  return <aside className="update-tour" role="dialog" aria-label={t('whatsNew')}>
    <small>{t('whatsNew')} · {t('tourStep', { step: tour.index + 1, total: tour.steps.length })}</small>
    <p><span aria-hidden="true">{step.icon} </span>{step.text}</p>
    <div><button type="button" className="update-link" onClick={() => setTour(null)}>{t('skip')}</button>
      <button type="button" className="update-shine small" onClick={() => setTour(last ? null : { ...tour, index: tour.index + 1 })}>{t(last ? 'tourDone' : 'tourNext')}</button></div>
  </aside>;
}

export function AppUpdateBanner() {
  const updates = useContext(UpdateContext);
  if (!updates) return null;
  const { ios, t, installed, visible, notice, apply, waiting, postponedNote } = updates;
  if (!visible && !['current', 'wait'].includes(notice)) return null;
  return <aside className="app-update-banner" aria-label={t('settings')}>
    <div role="status">{visible && <>{t(ios ? (waiting ? 'waitingBanner' : 'slimBanner') : 'webAvailable')}{postponedNote && <small>{t('postponedNote')}</small>}</>}
      {notice && ['current', 'wait'].includes(notice) && <p>{t(notice, installed)}</p>}</div>
    {visible && <button type="button" className="app-update-primary" onClick={apply}>{t(ios ? 'update' : 'refresh')}</button>}
  </aside>;
}

export function AppUpdateSettings() {
  const updates = useContext(UpdateContext);
  if (!updates) return null;
  const { ios, t, installed, notice, refresh, whatsNew } = updates;
  return <div className="app-update-settings">
    {installed && <small>{t('version', installed)}</small>}
    <button type="button" onClick={refresh} disabled={notice === 'checking'}>{t('settings')}</button>
    {ios && <button type="button" onClick={whatsNew}>{t('whatsNew')}</button>}
    {notice && !['current', 'wait'].includes(notice) && <p role="status">{t(notice, installed)}</p>}
  </div>;
}
