import { AppUpdateSettings, celebrateAttendanceForUpdate, startAttendanceForUpdate, useUpdateBadge } from './AppUpdates';
import ProfilePhoto, { useProfilePhotoUpload } from './ProfilePhoto';
import { useCallback, useEffect, useState } from 'react';
import { Check, Clock } from 'lucide-react';
import { startAuthentication } from '@simplewebauthn/browser';
import api from './api';
import EmployeeMessages from './EmployeeMessages';
import { registerIphonePush } from './iphonePush';
import { auth } from './firebase';
import { attendanceCsvText, downloadAttendanceCsv } from './attendanceReport';
import { indiaDay, shiftMonth } from './AttendanceHistory';
import { ReplayTourButton, useGuidedTour } from './GuidedTour';
import PhoneVerification, { useAttendanceVerification } from './PhoneVerification';
import useUnsavedChanges from './useUnsavedChanges';
import './WorkdayAttendance.css';

const zone = 'Asia/Kolkata';
function employeeName({ email = '', fullName }) {
  const mailbox = email.includes('@') ? email.split('@', 1)[0].split('+', 1)[0] : '';
  const words = mailbox.split(/[^\p{L}\p{M}\p{N}]+/u).filter(word => /\p{L}/u.test(word));
  return words.map(word => word.toLowerCase().replace(/^./u, initial => initial.toUpperCase())).join(' ') || fullName?.trim() || 'Employee';
}
const format = (value, options) => value ? new Intl.DateTimeFormat('en-IN', { timeZone: zone, ...options }).format(new Date(value)) : '—';
const dateLabel = value => format(value, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const timeLabel = value => format(value, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
const statusLabel = day => `${day.status}${day.halfDayLeave ? ` · ${day.halfDayLeave === 'morning' ? 'Morning' : 'Afternoon'} half-day leave` : ''}`;
const hours = seconds => Number.isFinite(seconds) ? `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m` : '—';
const bridge = () => window.webkit?.messageHandlers?.attendance;
const message = e => e.response?.data?.error || e.message || 'Please try again.';
const ignoreNotice = () => {};
async function native(action, fields = {}) {
  const reply = await bridge().postMessage({ action, ...fields, idToken: await auth.currentUser.getIdToken() });
  if (reply?.status >= 400) throw Object.assign(new Error(reply.data?.error || 'Attendance could not be saved.'), { response: { data: reply.data } });
  return reply?.data;
}

export default function WorkdayAttendance({ user, onRecorded, onLogOut }) {
  const guide = useGuidedTour();
  const tourView = guide?.type === 'employee' ? guide.view : null;
  const [today, setToday] = useState(null), [now, setNow] = useState(Date.now);
  const [view, setView] = useState('today'), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { if (tourView) setView(tourView); }, [tourView]);
  const [step, setStep] = useState(''), [pending, setPending] = useState(false), [celebrate, setCelebrate] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const updateBadge = useUpdateBadge();
  const [reminder, setReminder] = useState(() => localStorage.getItem('workday-reminder') || '');
  const [sound, setSound] = useState(() => localStorage.getItem('workday-sound') !== 'off');
  const verification = useAttendanceVerification({ setError, setBusy, setNotice: ignoreNotice, enabled: Boolean(bridge()) });
  const [needsPasskey, setNeedsPasskey] = useState(false);
  const load = useCallback(async () => setToday({ ...(await api.get('/workday/today')).data, receivedAt: Date.now() }), []);
  const refresh = useCallback(() => load().catch(e => setError(message(e))), [load]);
  useEffect(() => { if (today && user?.uid) registerIphonePush(user.uid); }, [Boolean(today), user?.uid]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [refresh]);
  const currentDay = indiaDay(now);
  useEffect(() => { refresh(); }, [currentDay, refresh]);
  useEffect(() => {
    function progress(event) { setStep(event.detail); }
    window.addEventListener('workday-progress', progress);
    return () => window.removeEventListener('workday-progress', progress);
  }, []);
  useEffect(() => {
    if (!bridge()) return;
    const assertion = options => startAuthentication({ optionsJSON: options });
    window.shikshavertexPasskey = assertion;
    return () => { if (window.shikshavertexPasskey === assertion) delete window.shikshavertexPasskey; };
  }, []);
  useEffect(() => {
    if (!bridge()) return;
    let ongoing = false;
    async function sync() {
      if (ongoing || busy || document.hidden) return;
      ongoing = true;
      try {
        const result = await native('syncWorkday', { uid: user.uid });
        setPending(result?.pending === true);
        if (result?.record) { await load(); setCelebrate(true); onRecorded?.(); }
      } catch (e) { if (e.response) { setPending(false); setError(message(e)); } }
      finally { ongoing = false; }
    }
    sync();
    window.addEventListener('online', sync);
    document.addEventListener('visibilitychange', sync);
    const interval = setInterval(sync, 15000);
    return () => { window.removeEventListener('online', sync); document.removeEventListener('visibilitychange', sync); clearInterval(interval); };
  }, [busy, load, user.uid, onRecorded]);

  async function saveReminder() {
    try { await native('workdayReminder', { time: reminder }); localStorage.setItem('workday-reminder', reminder); }
    catch (failure) { setError(message(failure)); }
  }
  const record = today?.record;
  const offset = today ? today.serverTime - (today.receivedAt || today.serverTime) : 0;
  const serverClock = now + offset;
  const kind = record?.checkIn ? 'out' : 'in';
  const officeWifi = today?.offices?.some(office => office.requireWifi !== false);
  async function mark(confirmedEarly = false) {
    if (!bridge() || !today || busy) return;
    const clock = format(serverClock, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    if (kind === 'out' && !confirmedEarly && clock >= '11:00' && clock < '20:00') {
      native('checkoutAlert').catch(() => {});
      setConfirm(true);
      return;
    }
    const finishAttendance = startAttendanceForUpdate();
    setConfirm(false); setBusy(true); setError(''); setStep('Checking location...');
    try {
      const result = await native('markWorkday', { kind, date: today.date, uid: user.uid, offices: today.offices, confirmedEarly, sound });
      setPending(result?.pending === true);
      if (result?.record) { setToday(current => ({ ...current, record: result.record })); setCelebrate(true); onRecorded?.(); celebrateAttendanceForUpdate(); }
    } catch (e) {
      if (e.response?.data?.code === 'EARLY_CHECK_OUT') { native('checkoutAlert').catch(() => {}); setConfirm(true); }
      else { setNeedsPasskey(e.response?.data?.code === 'PASSKEY_REQUIRED'); setError(message(e)); }
    } finally { finishAttendance(); setBusy(false); setStep(''); }
  }
  const { photoBusy, photoNotice, failedPhoto, savePhoto } = useProfilePhotoUpload(photo => {
    setToday(current => current && ({ ...current, photo }));
  });
  const photoPicker = fallback => <ProfilePhoto photo={today?.photo} fallback={fallback} onChange={savePhoto}
    disabled={!today || busy} busy={photoBusy} announceUpload={false} />;
  const photoStatus = photoNotice && <p role={failedPhoto === undefined ? 'status' : 'alert'}>{photoNotice}{failedPhoto !== undefined &&
    <button type="button" onClick={() => savePhoto(failedPhoto)}>Try again</button>}</p>;
  return <div className="workday-shell" id="my-check-in" data-tour-screen="employee" data-tour-view={view} data-tour-ready={view === 'history' || Boolean(today || error)}>
    <nav className="workday-tabs" aria-label="Personal attendance tabs">
      <button type="button" aria-pressed={view === 'today'} onClick={() => setView('today')}>Today</button>
      <button type="button" data-tour="employee-history" aria-pressed={view === 'history'} onClick={() => setView('history')}>History</button>
    </nav>
    {view === 'today' ? <section className="workday-home">
      <div data-tour="employee-profile" data-tour-copy={guide?.step === 'office-help' && !officeWifi ? "location-help" : undefined}>
        <div className={`workday-avatar ${celebrate ? 'workday-animate' : ''}`}>
          {photoPicker("/shikshavertex-192.png")}
          {(record?.checkIn || guide?.step === 'confirmation') && <span data-tour="employee-confirmation" data-tour-example={!record?.checkIn} aria-label={record?.checkIn ? 'Attendance marked' : 'Example attendance tick'}><Check size={19} /></span>}
        </div>
        {photoBusy && <p role="status">Uploading profile picture…</p>}{photoStatus}
        <h2>{employeeName(user)}</h2>
        <p className="workday-email" dir="ltr">{user.email}</p>
        {user.employeeId && <p>{user.employeeId}</p>}
      </div>
      <div className="workday-clock"><span>{dateLabel(serverClock)}</span><strong>{timeLabel(serverClock)}</strong><small>India time</small></div>
      <EmployeeMessages messages={today?.messages} />
      {record?.checkIn && <div className="workday-result" role="status"><strong>Attendance marked</strong><p>{dateLabel(record.checkIn)} · {timeLabel(record.checkIn)}</p><span className="workday-status" data-status={record.status}>{record.status === 'Present' ? 'On time' : record.status}</span>
        {record.checkInVerification && <p>Check-in: {record.checkInVerification}</p>}
        {record.halfDayLeave && <p>{record.halfDayLeave === 'morning' ? 'Morning' : 'Afternoon'} half-day leave</p>}
        {record.checkOut && <p>Checked out {timeLabel(record.checkOut)} · {hours(record.workedSeconds)} worked</p>}
        {record.checkOutVerification && <p>Check-out: {record.checkOutVerification}</p>}</div>}
      {record?.status === 'Leave' && !record.checkIn && <p role="status">Leave recorded for today.</p>}
      {pending && <p className="workday-notice" role="status">Pending sync. Your saved attempt will retry while the app is open.</p>}
      {step && <p className="workday-notice" role="status"><Clock size={16} /> {step}</p>}
      {error && <div className="workday-notice" role="alert"><p>{error}</p><button type="button" onClick={refresh}>Refresh attendance</button>{bridge() && /wi-fi|location/i.test(error) && <button type="button" onClick={() => native('officeSettings').catch(() => {})}>{/wi-fi/i.test(error) ? 'Connect to office Wi-Fi' : 'Open location settings'}</button>}</div>}
      {!today && !error && <p role="status">Loading today’s attendance…</p>}
      {today && !record?.checkOut && record?.status !== 'Leave' && (bridge() ? <button type="button" className="workday-primary" data-tour-attendance-action data-tour={kind === 'out' ? 'employee-checkout' : 'employee-mark'} data-tour-copy={kind === 'in' && officeWifi ? 'check-in-wifi' : undefined} disabled={busy || pending} onClick={() => mark()}>{kind === 'out' ? 'Mark check-out' : 'Tap here to mark your attendance today'}</button> : <p className="workday-notice" data-tour="employee-mark" data-tour-copy="check-in-web">Use the Android or iPhone app on your registered phone to mark attendance.</p>)}
      <details className="workday-settings" open={needsPasskey || undefined}><summary data-tour="employee-settings">Profile and settings{updateBadge && <span className="update-dot" role="img" aria-label="Update available" />}</summary><ReplayTourButton /><AppUpdateSettings />{bridge() && <PhoneVerification verification={verification} busy={busy} />}{photoPicker()}
        {bridge() && <label><input type="checkbox" checked={sound} onChange={event => { setSound(event.target.checked); localStorage.setItem('workday-sound', event.target.checked ? 'on' : 'off'); }} /> Play attendance success sound</label>}
        {bridge() && <><label>Daily reminder (India time)<input type="time" value={reminder} onChange={event => setReminder(event.target.value)} /></label><button type="button" onClick={saveReminder}>Save reminder</button></>}
        {onLogOut && <button type="button" disabled={busy} onClick={onLogOut}>Log out</button>}
      </details>
      {confirm && <div className="workday-overlay" onKeyDown={event => { if (event.key === 'Escape') setConfirm(false); }}>
        <section role="alertdialog" aria-modal="true" aria-labelledby="early-title" aria-describedby="early-message"><h3 id="early-title">Early Check-Out?</h3>
          <p id="early-message">Standard office hours are 11:00 AM to 8:00 PM. Are you sure you want to check out now?</p>
          <div><button type="button" autoFocus onClick={() => setConfirm(false)}>Cancel</button><button type="button" className="workday-primary" onClick={() => mark(true)}>Yes, Check Out</button></div></section>
      </div>}
    </section> : <WorkdayHistory user={user} photo={today?.photo} />}
  </div>;
}

function WorkdayHistory({ user, photo }) {
  const date = indiaDay(Date.now());
  const currentMonth = date.slice(0, 7);
  const [month, setMonth] = useState(currentMonth), [history, setHistory] = useState(null), [layout, setLayout] = useState('list');
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [correction, setCorrection] = useState({ date, reason: '' });
  useUnsavedChanges(Boolean(correction.reason));
  useEffect(() => {
    let current = true; setHistory(null); setError('');
    api.get(`/workday/history?month=${encodeURIComponent(month)}`).then(({ data }) => { if (current) setHistory(data); }).catch(e => { if (current) setError(message(e)); });
    return () => { current = false; };
  }, [month]);
  const hasAttendanceData = history && (history.hasAttendanceData ?? history.days.some(day =>
    Boolean(day.checkIn || day.checkOut) || ['Present', 'Late', 'Half Day', 'Leave'].includes(day.status)));
  function selectMonth(value) {
    if (!/^\d{4}-\d{2}$/.test(value) || value > currentMonth || value === month) return;
    setHistory(null); setError(''); setMonth(value);
  }
  const csv = () => downloadAttendanceCsv(attendanceCsvText([
    ['date', 'check_in_utc', 'check_out_utc', 'worked_seconds', 'status', 'half_day_leave', 'signed_in_utc', 'check_in_verification', 'check_out_verification'],
    ...history.days.map(day => [day.date, day.checkIn, day.checkOut, day.workedSeconds, day.status, day.halfDayLeave, day.signedInAt, day.checkInVerification, day.checkOutVerification]),
  ]), `attendance-${month}.csv`);
  async function requestCorrection(event) {
    event.preventDefault(); setError(''); setNotice('');
    try { await api.post('/workday/corrections', correction); setCorrection({ ...correction, reason: '' }); setNotice('Correction sent to HR.'); }
    catch (e) { setError(message(e)); }
  }
  return <section id="my-history" className="workday-history">{photo && <img className="profile-history-photo" src={photo} alt="" />}<h2>Attendance history</h2>
    <div className="workday-history-controls"><label>Month<input type="month" value={month} max={currentMonth} onChange={event => selectMonth(event.target.value)} /></label>
      <button type="button" onClick={() => selectMonth(shiftMonth(month, -1))}>Previous month</button>
      {month < currentMonth && <button type="button" onClick={() => selectMonth(currentMonth)}>This month</button>}
      <button type="button" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}>List</button><button type="button" aria-pressed={layout === 'calendar'} onClick={() => setLayout('calendar')}>Calendar</button>
      <button type="button" onClick={csv} disabled={!hasAttendanceData}>Download CSV</button><button type="button" onClick={() => bridge() ? native('printWorkday').catch(e => setError(message(e))) : window.print()} disabled={!hasAttendanceData}>Print / save PDF</button></div>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!history && !error && <p role="status">Loading attendance history…</p>}
    {history && !hasAttendanceData && <p role="status">No data</p>}
    {hasAttendanceData && <div className="workday-print"><h3>{user.fullName || user.email} · {month}</h3>
      <dl className="workday-summary"><div><dt>Present</dt><dd>{history.summary.present}</dd></div><div><dt>Late</dt><dd>{history.summary.late}</dd></div><div><dt>Absent</dt><dd>{history.summary.absent}</dd></div><div><dt>Average check-in</dt><dd>{history.summary.averageCheckIn || '—'}</dd></div></dl>
      {layout === 'calendar' && <div className="workday-calendar" aria-label="Attendance calendar">
        {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day => <strong key={day}>{day}</strong>)}
        {Array.from({ length: new Date(`${month}-01T00:00:00Z`).getUTCDay() }, (_, index) => <span key={`empty-${index}`} />)}
        {history.days.map(day => <div key={day.date} className="workday-status" data-status={day.halfDayLeave ? 'Half Day' : day.status}><strong>{Number(day.date.slice(-2))}</strong><small>{day.status}{day.halfDayLeave && ' · ½ leave'}</small></div>)}
      </div>}
      <div className={`workday-table ${layout === 'calendar' ? 'print-only' : ''}`}><table><thead><tr>{['Date', 'Check-in', 'Check-out', 'Worked', 'Status'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead><tbody>{history.days.map(day => <tr key={day.date}>
        <td>{day.date}</td><td>{timeLabel(day.checkIn)}{day.checkInVerification && <small>{day.checkInVerification}</small>}</td>
        <td>{timeLabel(day.checkOut)}{day.checkOutVerification && <small>{day.checkOutVerification}</small>}</td>
        <td>{hours(day.workedSeconds)}</td><td>{statusLabel(day)}</td>
      </tr>)}</tbody></table></div>
    </div>}
    <details><summary data-tour="employee-correction">Request an attendance correction</summary><form className="workday-correction" onSubmit={requestCorrection}><label>Date<input type="date" required max={date} value={correction.date} onChange={event => setCorrection({ ...correction, date: event.target.value })} /></label>
      <label>What needs correcting?<textarea required minLength={5} maxLength={500} value={correction.reason} onChange={event => setCorrection({ ...correction, reason: event.target.value })} /></label><button type="submit">Send to HR</button></form></details>
  </section>;
}
