import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bell, CalendarHeart, ChevronLeft, ChevronRight, Megaphone, Send } from 'lucide-react';
import api from './api';
import './HrMessages.css';

const KINDS = [['holiday', 'Holiday', CalendarHeart], ['announcement', 'Announcement', Megaphone], ['reminder', 'Reminder', Bell]];
const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const blank = { kind: 'holiday', date: '', title: '', body: '', audience: 'everyone', departments: [], markHoliday: true, titleEdited: false, bodyEdited: false };

const problem = failure => failure.response?.data?.error || failure.message || 'Something went wrong. Try again.';
const at = date => new Date(`${date}T12:00:00+05:30`);
export const longDate = date => at(date).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
const shortDate = date => at(date).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const monthOf = date => date.slice(0, 7);
const shiftMonth = (month, by) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + by, 1)); return d.toISOString().slice(0, 7); };
const phones = count => `${count} ${count === 1 ? 'phone' : 'phones'}`;
const pushNote = push => !push || push.unavailable ? '' : push.error ? ' Phone notifications could not be sent; employees still see it in the app.'
  : push.sent ? ` Notification delivered to ${phones(push.sent)}.` : ' No phones are registered for notifications yet; employees see it in the app.';
const kindLabel = kind => KINDS.find(([key]) => key === kind)?.[1] || 'Message';

function suggestion(kind, date) {
  if (kind === 'holiday' && date) return { title: `Holiday on ${shortDate(date)}`, body: `The office will be closed on ${longDate(date)}. Enjoy the day off!` };
  if (kind === 'reminder' && date) return { title: `Reminder for ${shortDate(date)}`, body: '' };
  return { title: '', body: '' };
}

function MessageCalendar({ month, onMonth, selected, onSelect, today, holidays, dated }) {
  const [year, number] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, number - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const title = new Date(Date.UTC(year, number - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return <div className="hr-message-calendar">
    <div className="hr-message-calendar-head">
      <button type="button" aria-label="Previous month" disabled={month <= monthOf(today)} onClick={() => onMonth(shiftMonth(month, -1))}><ChevronLeft size={18} /></button>
      <strong aria-live="polite">{title}</strong>
      <button type="button" aria-label="Next month" onClick={() => onMonth(shiftMonth(month, 1))}><ChevronRight size={18} /></button>
    </div>
    <div className="hr-message-grid" role="grid" aria-label={`Choose a date in ${title}`}>
      {WEEK.map(day => <span key={day} className="hr-message-weekday" aria-hidden="true">{day}</span>)}
      {cells.map((date, index) => date
        ? <button type="button" key={date} role="gridcell" aria-selected={date === selected} aria-label={`${longDate(date)}${holidays.includes(date) ? ', office holiday' : ''}${dated.has(date) ? ', has a message' : ''}`}
            disabled={date < today} className={[date === today && 'is-today', holidays.includes(date) && 'is-holiday', dated.has(date) && 'has-message'].filter(Boolean).join(' ')}
            onClick={() => onSelect(date === selected ? '' : date)}>{Number(date.slice(8))}</button>
        : <span key={`gap-${index}`} />)}
    </div>
    <p className="hr-message-legend"><span className="dot holiday" /> Office holiday <span className="dot message" /> Has a message</p>
  </div>;
}

export function MessagePreview({ message }) {
  const Icon = KINDS.find(([key]) => key === message.kind)?.[2] || Megaphone;
  return <article className={`employee-message kind-${message.kind}`}>
    <span className="employee-message-icon" aria-hidden="true"><Icon size={20} /></span>
    <div><small>{kindLabel(message.kind)}{message.date ? ` · ${longDate(message.date)}` : ''}</small>
      <h4>{message.title || 'Your title'}</h4><p>{message.body || 'Your message to employees.'}</p></div>
  </article>;
}

export default function HrMessages() {
  const [data, setData] = useState(null), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [form, setForm] = useState(blank), [month, setMonth] = useState(''), [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false), [withdrawing, setWithdrawing] = useState(null);
  const load = useCallback(async () => {
    const [messages, schedule, employees] = await Promise.all([api.get('/messages/admin'), api.get('/hr/attendance/calendar'), api.get('/hr/attendance/employees')]);
    setData({ ...messages.data, schedule: schedule.data, employees: employees.data.filter(employee => employee.active) });
    setMonth(current => current || monthOf(messages.data.today));
  }, []);
  useEffect(() => { load().catch(failure => setError(problem(failure))); }, [load]);

  const departments = useMemo(() => [...new Set((data?.employees || []).map(e => e.department.trim()).filter(Boolean))].sort(), [data]);
  const recipients = useMemo(() => {
    if (!data) return 0;
    if (form.audience === 'everyone') return data.employees.length;
    const chosen = form.departments.map(d => d.toLowerCase());
    return data.employees.filter(e => chosen.includes(e.department.trim().toLowerCase())).length;
  }, [data, form.audience, form.departments]);
  if (!data) return error ? <div className="hr-error" role="alert">{error}</div> : <p className="hr-empty" role="status">Loading messages…</p>;

  const holidays = data.schedule.holidays || [];
  const dated = new Set(data.messages.filter(m => m.date && !m.withdrawnAt).map(m => m.date));
  const alreadyHoliday = form.date && holidays.includes(form.date);
  const willMarkHoliday = form.kind === 'holiday' && form.markHoliday && form.date && !alreadyHoliday;
  function change(patch) {
    setConfirming(false); setNotice(''); setError('');
    setForm(current => {
      const next = { ...current, ...patch };
      const hint = suggestion(next.kind, next.date);
      if (!next.titleEdited) next.title = hint.title;
      if (!next.bodyEdited) next.body = hint.body;
      return next;
    });
  }
  function review(event) {
    event.preventDefault(); setError(''); setNotice('');
    if (form.kind === 'holiday' && !form.date) return setError('Choose the holiday date in the calendar.');
    if (form.title.trim().length < 3) return setError('Write a short title.');
    if (form.body.trim().length < 3) return setError('Write the message for employees.');
    if (form.audience === 'departments' && !form.departments.length) return setError('Choose at least one department, or send it to everyone.');
    setConfirming(true);
  }
  async function send() {
    setBusy(true); setError('');
    try {
      if (willMarkHoliday) {
        await api.put('/hr/attendance/calendar', { workDays: data.schedule.workDays, holidays: [...holidays, form.date].sort() });
      }
      const { data: saved } = await api.post('/messages/admin', { kind: form.kind, title: form.title, body: form.body, date: form.date || null,
        departments: form.audience === 'departments' ? form.departments : [] });
      setNotice(`Message sent to ${recipients} ${recipients === 1 ? 'employee' : 'employees'}.${pushNote(saved?.push)}${willMarkHoliday ? ` ${shortDate(form.date)} is now an office holiday in attendance.` : ''}`);
      setForm(blank); setConfirming(false);
      await load();
    } catch (failure) { setError(problem(failure)); } finally { setBusy(false); }
  }
  async function withdraw(id) {
    setBusy(true); setError('');
    try { await api.delete(`/messages/admin/${id}`); setWithdrawing(null); setNotice('Message withdrawn. Employees no longer see it.'); await load(); }
    catch (failure) { setError(problem(failure)); } finally { setBusy(false); }
  }

  return <div className="hr-messages">
    <div className="hr-section-title"><div><h2>Messages to employees</h2><p>Tell everyone about a holiday, an event or a reminder. It appears on their home screen and as a notification on their Android phone.</p></div></div>
    <form className="hr-panel hr-form hr-message-form" onSubmit={review} noValidate>
      <fieldset className="hr-message-kinds"><legend>What kind of message?</legend>
        {KINDS.map(([key, label, Icon]) => <label key={key} className={form.kind === key ? 'is-selected' : ''}>
          <input type="radio" name="message-kind" value={key} checked={form.kind === key} onChange={() => change({ kind: key })} /><Icon size={18} aria-hidden="true" />{label}</label>)}
      </fieldset>
      <div className="hr-message-columns">
        <div>
          <p className="hr-message-step">{form.kind === 'holiday' ? 'Choose the holiday date' : 'Choose a date (optional)'}</p>
          <MessageCalendar month={month} onMonth={setMonth} selected={form.date} onSelect={date => change({ date })} today={data.today} holidays={holidays} dated={dated} />
          <p className="hr-message-chosen" aria-live="polite">{form.date ? <>Selected: <strong>{longDate(form.date)}</strong>{form.kind !== 'holiday' && <button type="button" className="text-button" onClick={() => change({ date: '' })}>No date</button>}</> : form.kind === 'holiday' ? 'Tap a date in the calendar.' : 'No date: employees see it for 14 days.'}</p>
          {form.kind === 'holiday' && form.date && (alreadyHoliday
            ? <p className="field-help">This date is already an office holiday in attendance.</p>
            : <label className="hr-message-check"><input type="checkbox" checked={form.markHoliday} onChange={event => change({ markHoliday: event.target.checked })} />
                <span>Also mark this date as an office holiday in attendance, so nobody is marked absent.</span></label>)}
        </div>
        <div>
          <label>Title<input value={form.title} maxLength={80} onChange={event => change({ title: event.target.value, titleEdited: true })} placeholder="Holiday on Fri, 25 Dec" /></label>
          <label>Message<textarea rows={4} value={form.body} maxLength={600} onChange={event => change({ body: event.target.value, bodyEdited: true })} placeholder="The office will be closed on…" /></label>
          <small className="field-help">{form.body.length}/600</small>
          <fieldset className="hr-message-audience"><legend>Who should see it?</legend>
            <label><input type="radio" name="audience" checked={form.audience === 'everyone'} onChange={() => change({ audience: 'everyone' })} />Everyone ({data.employees.length})</label>
            <label><input type="radio" name="audience" disabled={!departments.length} checked={form.audience === 'departments'} onChange={() => change({ audience: 'departments' })} />Selected departments</label>
            {form.audience === 'departments' && <div className="hr-message-departments">{departments.map(department =>
              <label key={department}><input type="checkbox" checked={form.departments.includes(department)} onChange={event => change({ departments: event.target.checked ? [...form.departments, department] : form.departments.filter(d => d !== department) })} />{department}</label>)}</div>}
          </fieldset>
          <p className="hr-message-step">Preview</p>
          <MessagePreview message={form} />
        </div>
      </div>
      {error && <div className="hr-error" role="alert">{error}</div>}
      {notice && <p className="hr-notice" role="status">{notice}</p>}
      {confirming
        ? <div className="hr-message-confirm" role="group" aria-label="Confirm sending">
            <p>Send this {kindLabel(form.kind).toLowerCase()} message to <strong>{recipients} {recipients === 1 ? 'employee' : 'employees'}</strong>{willMarkHoliday && <> and mark <strong>{longDate(form.date)}</strong> as an office holiday in attendance</>}?</p>
            <div className="hr-actions"><button type="button" className="hr-primary" disabled={busy} onClick={send}><Send size={17} aria-hidden="true" /> {busy ? 'Sending…' : 'Yes, send'}</button><button type="button" disabled={busy} onClick={() => setConfirming(false)}>Go back</button></div>
          </div>
        : <div className="hr-actions"><button className="hr-primary" disabled={busy}><Send size={17} aria-hidden="true" /> Send message</button></div>}
    </form>

    <section className="hr-panel hr-message-sent" aria-labelledby="sent-messages"><h3 id="sent-messages">Sent messages</h3>
      {!data.messages.length && <p className="hr-empty">No messages yet.</p>}
      <ul>{data.messages.map(message => {
        const status = message.withdrawnAt ? 'Withdrawn' : message.showUntil < data.today ? 'Ended' : 'Showing';
        return <li key={message.id}>
          <div><small>{kindLabel(message.kind)}{message.date ? ` · ${longDate(message.date)}` : ''} · <span className={`hr-message-status ${status.toLowerCase()}`}>{status}</span></small>
            <strong>{message.title}</strong><p>{message.body}</p>
            <small>{message.departments?.length ? message.departments.join(', ') : 'Everyone'} · Sent {new Date(message.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}{message.createdByName ? ` by ${message.createdByName}` : ''} {message.push?.sent ? ` · Notified ${phones(message.push.sent)}` : ''} · Read by {message.readCount}</small></div>
          {status === 'Showing' && (withdrawing === message.id
            ? <div className="hr-actions"><button type="button" className="hr-danger" disabled={busy} onClick={() => withdraw(message.id)}>Yes, withdraw</button><button type="button" onClick={() => setWithdrawing(null)}>Keep</button></div>
            : <button type="button" onClick={() => setWithdrawing(message.id)}>Withdraw</button>)}
        </li>;
      })}</ul>
    </section>
  </div>;
}
