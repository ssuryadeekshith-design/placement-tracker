import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CircleHelp, Lightbulb, X } from 'lucide-react';
import { indiaDay } from './AttendanceHistory';
import { readTourValue, storeTourValue, useTourSession } from './tourSession';
import bundledTour from './guide-content/attendance-guide.json';
import './GuidedTour.css';

const TourContext = createContext(null);
export const useGuidedTour = () => useContext(TourContext);

const hrSteps = [
  { id: 'today', target: 'hr-today', view: 'today' },
  { id: 'summary', target: 'hr-summary', view: 'today' },
  { id: 'register', target: 'hr-register', view: 'register' },
  { id: 'cell', target: 'hr-cell', view: 'register' },
  { id: 'month', target: 'hr-month', view: 'register' },
  { id: 'export', target: 'hr-export', view: 'register' },
  { id: 'employees', target: 'hr-employees', view: 'employees' },
];
const hrExtras = [
  { id: 'requests', target: 'hr-requests', view: 'requests' },
  { id: 'approvals', target: 'hr-approvals', view: 'settings' },
  { id: 'reports', target: 'hr-reports', view: 'reports' },
  { id: 'settings', target: 'hr-settings', view: 'settings' },
];
const employeeSteps = [
  { id: 'profile', target: 'employee-profile', view: 'today' },
  { id: 'profile-photo', target: 'employee-settings', view: 'today' },
  { id: 'passkey', target: 'employee-settings', view: 'today' },
  { id: 'check-in', target: 'employee-mark', view: 'today' },
  { id: 'confirmation', target: 'employee-confirmation', view: 'today' },
  { id: 'history', target: 'employee-history', view: 'today' },
  { id: 'help', target: 'tour-dock', view: 'today' },
];
const employeeExtras = [
  { id: 'office-help', target: 'employee-profile', view: 'today' },
  { id: 'check-out', target: 'employee-checkout', fallback: 'employee-profile', view: 'today' },
  { id: 'correction', target: 'employee-correction', view: 'history' },
];

function plan(role, workday, dock) {
  if (role === 'hr') {
    return workday ? { type: 'hr', main: hrSteps, extras: hrExtras } : { type: 'legacy', main: [
      { id: 'session-reports', target: 'all-attendance', heading: true },
      { id: 'employees', target: 'hr-directory', heading: true },
    ], extras: [] };
  }
  if (role === 'viewer') return { type: 'legacy', main: [
    { id: 'reports', target: 'all-attendance', heading: true },
    ...(dock ? [{ id: 'help', target: 'tour-dock' }] : []),
  ], extras: [] };
  if (!workday) return { type: 'legacy', main: [
    { id: 'profile', target: 'legacy-profile' },
    { id: 'check-in', target: 'legacy-mark', heading: true },
    { id: 'session-history', target: 'my-history', heading: true },
    ...(dock ? [{ id: 'help', target: 'tour-dock' }] : []),
  ], extras: [] };
  return { type: 'employee', main: employeeSteps.filter(item => item.id !== 'help' || dock), extras: employeeExtras };
}

function findTarget(root, key, heading) {
  if (!key) return null;
  return [...root.querySelectorAll(`[data-tour="${key}"], [id="${key}"]`)]
    .map(node => heading ? node.querySelector('h2') || node : node)
    .find(node => node.getClientRects().length > 0) || null;
}

function useSpotlight(root, step, type, omit) {
  const [placement, setPlacement] = useState(null);
  useEffect(() => {
    if (!step || !root.current) return undefined;
    const host = root.current;
    let target = null;
    let frame, missing;
    let viewport = "";
    function update() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const area = type === 'legacy' ? null : host.querySelector(`[data-tour-screen="${type}"]`);
        const ready = !step.view || (area?.dataset.tourView === step.view && area?.dataset.tourReady === 'true');
        const found = ready ? findTarget(host, step.target, step.heading) || findTarget(host, step.fallback) : null;
        if (!found) {
          setPlacement(null);
          if (!ready) { clearTimeout(missing); missing = undefined; }
          if (ready && !missing) missing = setTimeout(() => omit(step.id), 400);
          return;
        }
        clearTimeout(missing);
        missing = undefined;
        const size = `${window.innerWidth}x${window.innerHeight}`;
        if (target !== found || viewport !== size) {
          target = found;
          viewport = size;
          target.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'instant' });
        }
        const rect = target.getBoundingClientRect();
        const border = 5;
        const screen = host.querySelector('.tour-screen')?.getBoundingClientRect();
        const scrollArea = target.closest('.hr-grid-scroll')?.getBoundingClientRect();
        const right = Math.min(window.innerWidth - 3, screen?.right ?? Infinity, scrollArea?.right ?? Infinity, rect.right + border);
        const bottom = Math.min(window.innerHeight - 3, target.closest('.tour-dock') ? Infinity : screen?.bottom ?? Infinity,
          scrollArea?.bottom ?? Infinity, rect.bottom + border);
        const left = Math.max(3, screen?.left ?? 0, scrollArea?.left ?? 0, rect.left - border);
        const top = Math.max(3, screen?.top ?? 0, scrollArea?.top ?? 0, rect.top - border);
        const copy = target.closest('[data-tour-copy]')?.dataset.tourCopy;
        const example = target.dataset.tourExample === 'true';
        setPlacement(right > left && bottom > top ? { id: step.id, left, top, right, bottom, copy, example } : null);
      });
    }
    const observer = new MutationObserver(update);
    observer.observe(host, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['data-tour', 'data-tour-view', 'data-tour-ready', 'data-tour-example', 'data-tour-copy', 'open'] });
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    update();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(missing);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [root, step, type, omit]);
  return placement?.id === step?.id ? placement : null;
}

function panelPosition(rect) {
  if (!rect || rect.bottom <= rect.top || rect.right <= rect.left) return {};
  const width = Math.min(380, window.innerWidth - 24);
  const center = (rect.left + rect.right) / 2;
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, center - width / 2));
  const above = rect.top - 24;
  const below = window.innerHeight - rect.bottom - 24;
  const pointUp = below >= 235 || below >= above;
  const space = pointUp ? below : above;
  if (space < 112) return {};
  return { left, width, maxHeight: space, '--tour-arrow-x': `${Math.min(width - 22, Math.max(22, center - left))}px`,
    ...(pointUp ? { top: rect.bottom + 12 } : { bottom: window.innerHeight - rect.top + 12 }) };
}

function TourOverlay({ root, run, type, texts, extras, omit, onMove, onPause, onFinish }) {
  const step = run.items[run.index];
  const rect = useSpotlight(root, step, type, omit);
  const spotlit = Boolean(rect);
  const heading = useRef(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [step?.id, spotlit]);
  useEffect(() => {
    function dismiss(event) {
      if (event.defaultPrevented) return;
      event.preventDefault();
      onPause();
    }
    function onKey(event) {
      if (event.key === 'Escape') dismiss(event);
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('attendance-native-back', dismiss, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('attendance-native-back', dismiss, true);
    };
  }, [onPause]);

  const copy = texts[rect?.copy] || texts[step?.id];
  const box = panelPosition(rect);
  const direction = box.top !== undefined ? 'tour-below' : box.bottom !== undefined ? 'tour-above' : 'tour-centred';
  return createPortal(<div className="tour-layer">
    {rect
      ? <div aria-hidden="true" data-highlight-step={step.id} className={`tour-highlight${step.id === 'confirmation' ? ' tour-ring' : ''}`} style={{ top: rect.top, left: rect.left, width: rect.right - rect.left, height: rect.bottom - rect.top }} />
      : <div className="tour-shade" aria-hidden="true" />}
    <section role="dialog" aria-labelledby="guided-tour-title" aria-describedby={step ? 'guided-tour-copy' : undefined} key={step?.id || "finish"} className={`tour-dialog ${direction}`} style={box}>
      <div className="tour-dialog-body">
        <div className="tour-dialog-top">
          <span className="tour-count">{run.guideName}{step ? ` · ${run.index + 1} of ${run.items.length}` : ''}</span>
          <button type="button" className="tour-icon" onClick={onPause} aria-label="Pause tour"><X size={17} aria-hidden="true" /></button>
        </div>
        <h2 id="guided-tour-title" ref={heading} tabIndex={-1}>{step ? (rect ? texts[step.id]?.title || 'Guided tour' : 'Finding the guide target…') : 'Guide complete'}</h2>
        {step && <p id="guided-tour-copy">{rect ? copy?.text : 'The guide will highlight this control when it is visible.'}</p>}
        {rect?.example && <div className="tour-example"><span className="tour-example-tick"><Check size={17} aria-hidden="true" /></span><div><strong>Example · Attendance marked</strong><small>4 Nov · 9:02 AM IST</small></div></div>}
        {!step && !run.optional && extras.length > 0 && <div className="tour-extras" aria-label="Optional guides">
          {extras.map(item => <button key={item.id} type="button" onClick={() => onFinish('completed', item)}>{texts[item.id]?.title}</button>)}
        </div>}
        <div className="tour-controls">
          <button type="button" disabled={run.index === 0} onClick={() => onMove(-1)}>Back</button>
          {step && <button type="button" onClick={() => onFinish('skipped')}>Skip tour</button>}
          {step ? <button type="button" className="tour-primary" onClick={() => onMove(1)}>Next</button>
            : <button type="button" className="tour-primary" onClick={() => onFinish('completed')}>Finish</button>}
        </div>
      </div>
    </section>
  </div>, document.body);
}

export function ReplayTourButton({ label = 'Replay tour' }) {
  const guide = useGuidedTour();
  if (!guide?.available) return null;
  return <button type="button" className="tour-replay" onClick={() => guide.open(true)}>{label}</button>;
}

export default function GuidedTour({ user, workday, replayOnOpen = false, children }) {
  const { data, progress, fresh, refresh, save, claim } = useTourSession(user);
  const [run, setRun] = useState(null);
  const hideKey = `guided-tour:${user?.uid}:hidden-on`;
  const [hideDay, setHideDay] = useState(() => readTourValue(hideKey));
  const [day, setDay] = useState(() => indiaDay(Date.now()));
  const root = useRef(null);
  const origin = useRef(null);
  const auto = useRef(false);
  const engaged = useRef(false);
  const role = user?.role === 'committee' ? 'hr' : user?.role === 'attendance-viewer' ? 'viewer' : 'employee';
  const guideName = role === 'hr' ? 'HR guide' : 'Attendance guide';
  const dock = Boolean(user && data?.bottomTab !== false);
  const currentPlan = plan(role, workday, dock);
  const texts = { ...bundledTour[role], ...data?.steps };
  const { type, main, extras } = currentPlan;
  const first = main[0]?.id;

  useEffect(() => {
    if (!replayOnOpen || !user || !first || auto.current) return;
    auto.current = true;
    engaged.current = true;
    setRun({ items: main, index: 0, track: false, guideName });
  }, [replayOnOpen, user, first, main, guideName]);

  useEffect(() => {
    if (!user) return undefined;
    const tick = () => setDay(indiaDay(Date.now()));
    const timer = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [user]);

  useEffect(() => {
    if (!fresh || !first || progress?.status !== 'new' || auto.current) return;
    auto.current = true;
    claim(first).then(started => {
      if (!started || engaged.current) return;
      setRun({ items: main, index: 0, track: true, guideName });
    }).catch(() => {});
  }, [fresh, first, progress?.status, claim, main, guideName]);

  const pause = useCallback((restore = true) => {
    setRun(null);
    if (restore) requestAnimationFrame(() => {
      const target = origin.current?.isConnected ? origin.current : root.current?.querySelector('.tour-dock button');
      target?.focus({ preventScroll: true });
    });
  }, []);

  function open(replay = false) {
    engaged.current = true;
    origin.current = document.activeElement;
    if (!user || !main.length) return;
    const track = !replay && ['new', 'in-progress'].includes(progress?.status || 'new');
    const found = track ? main.findIndex(item => item.id === progress?.step) : -1;
    const index = Math.max(0, found);
    if (track) save('progress', main[index].id);
    setRun({ items: main, index, track, guideName });
  }

  useEffect(() => {
    // A newly disabled tab may disappear during a user's current walkthrough.
    if (!dock) setRun(active => active && active.items.some(step => step.id === 'help')
      ? { ...active, items: active.items.filter(step => step.id !== 'help') } : active);
  }, [dock]);

  function move(direction) {
    const index = Math.min(run.items.length, Math.max(0, run.index + direction));
    if (run.track && run.items[index]) save('progress', run.items[index].id);
    setRun({ ...run, index });
  }

  const omit = useCallback(id => {
    setRun(active => active?.items[active.index]?.id === id
      ? { ...active, items: active.items.filter(item => item.id !== id) } : active);
  }, []);

  function finish(action, optional) {
    if (run.track) save(action, run.items[Math.min(run.index, run.items.length - 1)]?.id || null);
    if (optional) setRun({ items: [optional], index: 0, track: false, optional: true, guideName });
    else pause();
  }

  function interact(event) {
    if (event.target.closest?.('[data-tour-attendance-action]')) engaged.current = true;
    if (run && event.target.closest?.('button, a, input, summary, select, textarea, form')) {
      engaged.current = true;
      pause(false);
    }
  }

  const active = run?.items[run.index];
  return <TourContext.Provider value={{ available: Boolean(user), open, refresh, view: active?.view, type, step: active?.id }}>
    <div ref={root} className={dock ? 'tour-layout tour-layout-docked' : 'tour-layout'}>
      <div className="tour-screen" onClickCapture={interact} onSubmitCapture={interact}>{children}</div>
      {dock && <aside className="tour-dock" aria-label="Guided tour">
        {hideDay === day ? <button data-tour="tour-dock" type="button" className="tour-icon tour-mini" onClick={() => open()} aria-label="Open guided tour"><CircleHelp size={21} aria-hidden="true" /></button>
          : <div className="tour-launcher">
            <Lightbulb size={17} aria-hidden="true" /><span>{guideName}</span>
            <button data-tour="tour-dock" type="button" className="tour-primary" onClick={() => open()}>{progress?.status === 'in-progress' ? 'Resume tour' : 'Show me'}</button>
            <button type="button" className="tour-icon" aria-label="Hide for today" title="Hide for today" onClick={() => { storeTourValue(hideKey, day); setHideDay(day); }}><X size={16} aria-hidden="true" /></button>
          </div>}
      </aside>}
      {run && <TourOverlay root={root} run={run} type={type} texts={texts} extras={extras} omit={omit} onMove={move} onPause={() => pause()} onFinish={finish} />}
    </div>
  </TourContext.Provider>;
}
