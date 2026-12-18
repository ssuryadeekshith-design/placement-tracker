import { useGuidedTour } from './GuidedTour';
import GuidedTourSettings from './GuidedTourSettings';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CalendarDays, ChevronLeft, ChevronRight, ClipboardCheck, Download, FileSpreadsheet, LayoutDashboard, Megaphone, Plus, Search, Settings, Users, X } from 'lucide-react';
import HrMessages from './HrMessages';
import api from './api';
import { auth } from './firebase';
import { hrNative, isAndroidHr } from './hrNative';
import ProfilePhoto from './ProfilePhoto';
import HrAttendanceHistory from './HrAttendanceHistory';
import useUnsavedChanges from './useUnsavedChanges';
import './HrAttendance.css';

const base = '/hr/attendance';
const legend = { P: 'Present', L: 'Late', HD: 'Half Day', A: 'Absent', LV: 'Leave', H: 'Holiday', WO: 'Weekly Off' };
const editStatuses = ['Present', 'Half Day', 'Absent', 'Leave', 'Holiday'];
const totals = [['present', 'Present'], ['halfDay', 'Half days'], ['absent', 'Absent'], ['leave', 'Leaves'], ['late', 'Late']];
const tabs = [['today', 'Today', LayoutDashboard], ['register', 'Register', CalendarDays], ['employees', 'Employees', Users], ['requests', 'Requests', ClipboardCheck], ['reports', 'Monthly Reports', FileSpreadsheet], ['messages', 'Messages', Megaphone], ['settings', 'Settings', Settings]];
const dayLabel = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const shortDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const timeLabel = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
const time = value => value ? timeLabel.format(new Date(value)) : '—';
const duration = seconds => seconds == null ? '—' : `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} m`;
const problem = error => error.response?.data?.error || error.message || 'The attendance service could not be reached.';
const get = path => api.get(base + path).then(result => result.data);

function Avatar({ employee }) {
  const initials = (employee.fullName || '').split(/\s+/).slice(0, 2).map(value => value[0]).join('').toUpperCase();
  return employee.photo ? <img className="hr-avatar" src={employee.photo} alt="" /> : <span className="hr-avatar" aria-hidden="true">{initials}</span>;
}

function Badge({ code, children }) {
  return <span className={`hr-badge hr-code-${code || 'none'}`}>{children || code}</span>;
}

function Dialog({ title, children, onClose, busy }) {
  const ref = useRef(null);
  useEffect(() => { const dialog = ref.current; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className="hr-dialog" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="hr-dialog-heading"><h2>{title}</h2><button type="button" className="hr-icon" aria-label="Close dialog" onClick={onClose} disabled={busy}><X size={20} /></button></div>
    {children}
  </dialog>;
}

function useLiveRegister(month, refresh) {
  useEffect(() => {
    const cancellation = new AbortController();
    let timer;
    let reconnects = 0;
    const update = () => { if (!document.hidden) refresh(); };
    const schedule = delay => { if (!cancellation.signal.aborted) timer = setTimeout(connect, delay); };
    async function connect() {
      try {
        const token = isAndroidHr ? await hrNative('token') : await auth?.currentUser?.getIdToken();
        if (!token) throw new Error('Waiting for sign-in');
        const response = await fetch(`${api.defaults.baseURL}${base}/updates${month ? `?month=${encodeURIComponent(month)}` : ''}`, {
          headers: { Authorization: `Bearer ${token}` }, credentials: 'include', signal: cancellation.signal,
        });
        if (!response.ok || !response.body?.getReader) throw new Error('Live connection interrupted');
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let buffer = '';
        while (!cancellation.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const messages = buffer.split('\n\n');
          buffer = messages.pop();
          if (messages.some(message => message === 'data: changed')) { reconnects = 0; update(); }
        }
        if (++reconnects > 1) update();
        schedule(reconnects > 1 ? 10000 : 1200);
      } catch {
        if (!cancellation.signal.aborted) { update(); schedule(10000); }
      }
    }
    connect();
    document.addEventListener('visibilitychange', update);
    return () => { cancellation.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', update); };
  }, [month, refresh]);
}

function Today({ data, onCell, onRead, onReports, onHistory }) {
  const [search, setSearch] = useState(''), [department, setDepartment] = useState('');
  const scores = data.employees;
  const arrived = row => Boolean(row.checkIn) || ['P', 'L', 'HD'].includes(row.code);
  const awaiting = row => !arrived(row) && !['A', 'LV', 'H', 'WO'].includes(row.code);
  const counts = [
    ['Total employees', scores.length], ['Present', scores.filter(row => ['P', 'L'].includes(row.code)).length],
    ['Late', scores.filter(row => row.code === 'L').length], ['Half day', scores.filter(row => row.code === 'HD').length],
    ['Not arrived yet', scores.filter(awaiting).length], ['On leave', scores.filter(row => row.code === 'LV').length],
  ];
  const filtered = scores.filter(row => (!department || row.department === department) && row.fullName.toLowerCase().includes(search.trim().toLowerCase()));
  const departments = [...new Set(scores.map(row => row.department).filter(Boolean))].sort();
  const lists = [
    ['Arrived', filtered.filter(arrived), true, 'No check-ins for this view.'],
    ['Yet to arrive', filtered.filter(awaiting), false, 'No employees are waiting to check in.'],
  ];
  return <>
    <div className="hr-section-title"><div><h2>Today’s attendance</h2><p>{dayLabel.format(new Date(data.date))} · India time</p></div>
      <button type="button" onClick={onHistory}>View everyone’s attendance</button>
    </div>
    {data.notices.map(notice => <aside className="hr-notice" key={notice.month}>
      <Bell size={18} aria-hidden="true" /><span>{notice.message}</span><button type="button" onClick={onReports}>View reports</button>
      <button type="button" className="hr-icon" aria-label="Dismiss notification" onClick={() => onRead(notice.month)}><X size={17} /></button>
    </aside>)}
    <div className="hr-metrics" data-tour="hr-summary">{counts.map(([label, count], index) => <div className={`hr-metric hr-metric-${index}`} key={label}><span>{label}</span><strong>{count}</strong></div>)}</div>
    <div className="hr-toolbar">
      <label className="hr-search"><Search size={17} aria-hidden="true" /><input placeholder="Search by name" aria-label="Search by name" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <select aria-label="Department" value={department} onChange={event => setDepartment(event.target.value)}><option value="">All departments</option>{departments.map(item => <option key={item}>{item}</option>)}</select>
    </div>
    <div className="hr-today-lists">{lists.map(([label, rows, checkedIn, empty]) => <section className="hr-panel" key={label}>
      <div className="hr-panel-heading"><h3>{label}</h3><span>{rows.length}</span></div>
      {rows.length === 0 && <p className="hr-empty">{empty}</p>}
      <ul>{rows.map(row => <li key={row.employeeId}><Avatar employee={row} /><div className="hr-person"><strong>{row.fullName}</strong><small>{row.department || row.employeeId}</small></div>
        <div className="hr-arrival"><strong>{checkedIn ? time(row.checkIn) : row.shiftStart}</strong>{checkedIn && <Badge code={row.code}>{row.code === 'P' ? 'On time' : row.status}</Badge>}</div>
        {checkedIn && row.code !== 'HD' && <button type="button" onClick={() => onCell(row, row, 'Half Day')} aria-label={`Mark as Half Day for ${row.fullName}`}>Mark as Half Day</button>}
      </li>)}</ul>
    </section>)}</div>
  </>;
}

function MonthControl({ selected, months, onSelect }) {
  const index = months.findIndex(item => item.month === selected);
  return <div className="hr-month-control">
    <button type="button" className="hr-icon" aria-label="Previous month" disabled={index < 0 || index === months.length - 1} onClick={() => onSelect(months[index + 1].month)}><ChevronLeft size={20} /></button>
    <select data-tour="hr-month" aria-label="Attendance month" value={selected} onChange={event => onSelect(event.target.value)}>{months.map(option => <option key={option.month} value={option.month}>{option.title}</option>)}</select>
    <button type="button" className="hr-icon" aria-label="Next month" disabled={index < 1} onClick={() => onSelect(months[index - 1].month)}><ChevronRight size={20} /></button>
  </div>;
}

function Register({ sheet, onCell }) {
  return <>
    <div className="hr-legend" aria-label="Attendance status legend">{Object.entries(legend).map(([code, label]) => <span key={code}><Badge code={code} />{label}</span>)}</div>
    <div className="hr-grid-scroll" tabIndex={0} aria-label="Scrollable attendance register">
      <table className="hr-grid">
        <thead><tr><th scope="col">Employee</th>{sheet.dates.map(date => <th className="hr-day" scope="col" key={date} title={date}>{shortDay.format(new Date(date))}</th>)}
          {totals.map(([key, label]) => <th scope="col" className="hr-total" key={key}>{label}</th>)}</tr></thead>
        <tbody>{sheet.rows.map((employee, index) => <tr key={employee.employeeId}>
          <th scope="row"><div className="hr-grid-person"><Avatar employee={employee} /><span><strong title={employee.fullName}>{employee.fullName}</strong><small title={employee.email}>{employee.email || employee.employeeId}</small></span></div></th>
          {employee.cells.map(cell => <td key={cell.date}><button type="button" className={`hr-cell hr-code-${cell.code || 'none'}`} disabled={cell.date > sheet.today}
            data-tour={index === 0 && cell.date === (sheet.dates.includes(sheet.today) ? sheet.today : sheet.dates.at(-1)) && cell.date <= sheet.today ? 'hr-cell' : undefined}
            aria-label={`${employee.fullName}, ${cell.date}, ${cell.status || 'Unrecorded'}${cell.editedAt ? ', edited' : ''}`}
            title={`${cell.status || 'Unrecorded'} · In ${time(cell.checkIn)} · Out ${time(cell.checkOut)} · ${duration(cell.workedSeconds)}${cell.verification ? ` · ${cell.verification}` : ''}${cell.editedBy ? ` · Edited by ${cell.editedBy}` : ''}`}
            onClick={() => onCell(employee, cell)}>{cell.code}{cell.editedAt && <i className="hr-edit-dot" aria-hidden="true" />}</button></td>)}
          {totals.map(([key]) => <td key={key} className="hr-total">{employee.totals[key]}</td>)}
        </tr>)}</tbody>
        <tfoot><tr><th scope="row">Daily present</th>{sheet.dailyTotals.map((count, index) => <td key={sheet.dates[index]}>{sheet.dates[index] <= sheet.today ? count : ''}</td>)}
          {totals.map(([key]) => <td key={key} />)}</tr></tfoot>
      </table>
      {!sheet.rows.length && <p className="hr-empty">No employees are listed for this month.</p>}
    </div>
  </>;
}

function CellEditor({ edit, close, submit, busy, error }) {
  const { employee, cell, initial, closed } = edit;
  const savedStatus = editStatuses.includes(cell.status) ? cell.status : 'Present';
  const [status, setStatus] = useState(initial || savedStatus);
  const [note, setNote] = useState(cell.note || ''), [editing, setEditing] = useState(!closed);
  useUnsavedChanges(editing && (busy || status !== savedStatus || note !== (cell.note || '')));
  return <Dialog title={employee.fullName} onClose={close} busy={busy}>
    <p>{dayLabel.format(new Date(cell.date))} · {cell.status || 'Unrecorded'}</p>
    <dl className="hr-cell-details">{[['Check-in', time(cell.checkIn)], ['Check-out', time(cell.checkOut)], ['Hours worked', duration(cell.workedSeconds)],
      ['Check-in verified via', cell.verification || '—'], ['Check-out verified via', cell.checkoutVerification || '—'],
      ...(cell.editedAt ? [['Edited by', cell.editedBy || 'HR'], ['Edited at', `${shortDay.format(new Date(cell.editedAt))} · ${time(cell.editedAt)}`]] : []),
      ...(cell.note ? [['Note', cell.note]] : [])].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {error && <p className="hr-error" role="alert">{error}</p>}
    {editing ? <form className="hr-form" onSubmit={event => { event.preventDefault(); submit({ status, note, editClosed: closed }); }}>
      <label>Status<select value={status} onChange={event => setStatus(event.target.value)}>{editStatuses.map(value => <option key={value}>{value}</option>)}</select></label>
      {status !== 'Half Day' && <button type="button" onClick={() => setStatus('Half Day')}>Mark as Half Day</button>}
      <label>Note <span>(optional)</span><textarea maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></label>
      <button type="submit" className="hr-primary" disabled={busy}>{busy ? 'Saving…' : 'Save attendance status'}</button>
    </form> : <button type="button" onClick={() => setEditing(true)}>Edit closed record</button>}
  </Dialog>;
}

function Employees({ roster, onChanged }) {
  const [query, setQuery] = useState(''), [editor, setEditor] = useState(null), [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editorDirty, setEditorDirty] = useState(false);
  const importInput = useRef(null);
  useUnsavedChanges(Boolean(file) || Boolean(editor && (editorDirty || busy)));
  const blank = { employeeId: '', fullName: '', email: '', department: '', designation: '', active: true };
  const filtered = roster.filter(row => [row.fullName, row.email, row.employeeId, row.department].some(value => value.toLowerCase().includes(query.trim().toLowerCase())));
  async function run(action) {
    setError(''); setNotice(''); setBusy(true);
    try { await action(); } catch (failure) { setError(problem(failure)); } finally { setBusy(false); }
  }
  const upload = mode => {
    const form = new FormData();
    form.set('file', file);
    return api.post(`${base}/import/${mode}`, form);
  };
  function discardImport() {
    setFile(null); setPreview(null);
    importInput.current.value = '';
  }
  function closeEditor() { setEditor(null); setEditorDirty(false); }
  return <>
    <div className="hr-section-title"><div><h2>Employee directory</h2><p>{roster.filter(row => row.active).length} active employees</p></div><button type="button" className="hr-primary" onClick={() => { setError(''); setEditor({ ...blank, adding: true }); }}><Plus size={17} /> Add employee</button></div>
    {notice && <p role="status" className="hr-notice">{notice}</p>}
    {!editor && error && <p role="alert" className="hr-error">{error}</p>}
    <details className="hr-panel hr-import"><summary>Import Excel or CSV</summary>
      <p>Employee ID, Name, Email, Department, Designation, Shift Start</p>
      <label>Employee file<input ref={importInput} type="file" accept=".xlsx,.csv" disabled={busy} onChange={event => { setFile(event.target.files[0]); setPreview(null); setError(''); }} /></label>
      <button disabled={!file || busy} type="button" onClick={() => run(async () => setPreview((await upload('preview')).data))}>Preview import</button>
      {file && <button disabled={busy} type="button" onClick={() => { discardImport(); setError(''); }}>Discard import</button>}
      {preview && <><div className="hr-data-scroll"><table className="hr-data"><thead><tr>{['Row', 'ID', 'Name', 'Email', 'Department', 'Designation', 'Shift', 'Check'].map(label => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>{preview.rows.map(row => <tr key={row.row}><td>{row.row}</td><td>{row.employeeId}</td><td>{row.fullName}</td><td>{row.email}</td><td>{row.department}</td><td>{row.designation}</td><td>{row.shiftStart}</td><td>{row.errors.join(' ') || 'Ready'}</td></tr>)}</tbody></table></div>
        <button className="hr-primary" type="button" disabled={!preview.valid || busy} onClick={() => run(async () => {
          const { data } = await upload('commit'); discardImport(); setNotice(`${data.saved} employees saved.`); onChanged();
        })}>Save {preview.rows.length} employees</button></>}
    </details>
    <div className="hr-toolbar"><label className="hr-search"><Search size={17} /><input placeholder="Search employees" aria-label="Search employees" value={query} onChange={event => setQuery(event.target.value)} /></label></div>
    <div className="hr-directory">{filtered.map(employee => <article className="hr-panel" key={employee.employeeId}>
      <Avatar employee={employee} /><div className="hr-person"><strong>{employee.fullName}</strong><small>{employee.employeeId} · {employee.department || employee.designation || '—'}</small><small>{employee.email || 'Email pending'}</small></div>
      <Badge code={employee.active ? 'P' : 'H'}>{employee.active ? 'Active' : 'Inactive'}</Badge>
      <button type="button" aria-label={`Edit ${employee.fullName}`} onClick={() => { setError(''); setEditor(employee); }}>Edit</button>
    </article>)}</div>
    {editor && <Dialog title={editor.adding ? 'Add employee' : 'Edit employee'} onClose={closeEditor} busy={busy}>
      {error && <p role="alert" className="hr-error">{error}</p>}
      <form className="hr-form" onChange={event => {
        const values = new FormData(event.currentTarget);
        setEditorDirty(Boolean(values.get('photo')?.name) || [...values].some(([key, value]) => key !== 'photo' && value !== String(editor[key] ?? '')));
      }} onSubmit={event => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(event.currentTarget));
        run(async () => {
          const photo = editor.photoDraft;
          const payload = { ...values, active: values.active === 'true', photo };
          if (editor.adding) await api.post(`${base}/employees`, payload);
          else await api.patch(`${base}/employees/${editor.employeeId}`, payload);
          closeEditor(); setNotice('Employee saved.'); onChanged();
        });
      }}>
        <label>Employee ID<input name="employeeId" required maxLength={32} defaultValue={editor.employeeId} readOnly={!editor.adding} /></label>
        <label>Full name<input name="fullName" required maxLength={120} defaultValue={editor.fullName} /></label>
        <label>Email<input name="email" type="email" defaultValue={editor.email} /></label>
        <label>Department<input name="department" maxLength={120} defaultValue={editor.department} /></label>
        <label>Designation<input name="designation" maxLength={120} defaultValue={editor.designation} /></label>
        {!editor.adding && <label>Shift start<input name="shiftStart" type="time" defaultValue={editor.shiftStart || ''} /></label>}
        <ProfilePhoto photo={editor.photoDraft === undefined ? editor.photo : editor.photoDraft} disabled={busy}
          onChange={photoDraft => setEditor(current => ({ ...current, photoDraft }))} />
        <label>Status<select name="active" defaultValue={String(editor.active)}><option value="true">Active</option><option value="false">Inactive</option></select></label>
        <button className="hr-primary" disabled={busy}>Save employee</button>
      </form>
    </Dialog>}
  </>;
}

function Requests({ requests, onChanged }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [drafts, setDrafts] = useState({});
  const hasDraft = requests.some(({ id }) => drafts[id]);
  useUnsavedChanges(busy || hasDraft);
  return <><div className="hr-section-title"><h2>Correction requests</h2></div>
    {error && <p role="alert" className="hr-error">{error}</p>}
    {!requests.length && <p className="hr-empty">No correction requests are pending.</p>}
    <div className="hr-request-list">{requests.map(request => <article key={request.id} className="hr-panel">
      <h3>{request.fullName || request.email}</h3><p>{request.date}</p><p>{request.reason}</p>
      <form className="hr-form" onChange={event => {
        const { resolution, checkIn, checkOut } = Object.fromEntries(new FormData(event.currentTarget));
        setDrafts(current => ({ ...current, [request.id]: resolution !== 'approve' || Boolean(checkIn || checkOut) }));
      }} onSubmit={async event => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(event.currentTarget));
        setBusy(true); setError('');
        try {
          await api.patch(`/workday/admin/corrections/${request.id}`, values);
          setDrafts(current => ({ ...current, [request.id]: false })); onChanged();
        }
        catch (failure) { setError(problem(failure)); } finally { setBusy(false); }
      }}>
        <label>Decision<select name="resolution"><option value="approve">Approve corrected hours</option><option value="leave">Approve as leave</option><option value="reject">Reject request</option></select></label>
        <label>Check-in (IST)<input name="checkIn" type="time" /></label>
        <label>Check-out (IST)<input name="checkOut" type="time" /></label>
        <button type="submit" className="hr-primary" disabled={busy}>Save decision</button>
      </form>
    </article>)}</div>
  </>;
}

function CalendarSettings({ schedule, onChanged }) {
  const [workDays, setDays] = useState(schedule.workDays), [holidays, setHolidays] = useState(schedule.holidays), [date, setDate] = useState('');
  const [status, setStatus] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(schedule);
  const unsaved = workDays.length !== saved.workDays.length || workDays.some(day => !saved.workDays.includes(day)) ||
    holidays.length !== saved.holidays.length || holidays.some(day => !saved.holidays.includes(day));
  useUnsavedChanges(busy || unsaved);
  return <form className="hr-panel hr-calendar hr-form" onSubmit={async event => {
    event.preventDefault(); setError(''); setStatus(''); setBusy(true);
    try {
      await api.put(`${base}/calendar`, { workDays, holidays });
      setSaved({ workDays, holidays }); setStatus('Calendar saved.'); onChanged();
    }
    catch (failure) { setError(problem(failure)); } finally { setBusy(false); }
  }}>
    <h3>Holidays and weekly offs</h3>
    <fieldset><legend>Weekly days off</legend><div>{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, index) =>
      <label key={day}><input type="checkbox" checked={!workDays.includes(index)} onChange={event => setDays(event.target.checked ? workDays.filter(value => value !== index) : [...workDays, index])} />{day}</label>)}</div></fieldset>
    <label>Add a holiday<input aria-label="Holiday date" type="date" value={date} onChange={event => setDate(event.target.value)} /></label>
    <button type="button" disabled={!date || holidays.includes(date)} onClick={() => { setHolidays([...holidays, date].sort()); setDate(''); }}>Add holiday</button>
    <ul>{holidays.map(holiday => <li key={holiday}>{holiday} <button type="button" className="hr-icon" aria-label={`Remove holiday ${holiday}`} onClick={() => setHolidays(holidays.filter(value => value !== holiday))}><X size={16} /></button></li>)}</ul>
    {error && <p className="hr-error" role="alert">{error}</p>}{status && <p role="status">{status}</p>}
    <button className="hr-primary" disabled={busy}>Save calendar</button>
  </form>;
}

async function download(params) {
  const query = new URLSearchParams(params).toString();
  if (isAndroidHr) { await hrNative('export', query); return; }
  const response = await api.get(`${base}/export?${query}`, { responseType: 'blob' });
  const filename = /filename="([^"]+\.xlsx)"/.exec(response.headers['content-disposition'] || '')?.[1] || 'Attendance.xlsx';
  const href = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = href; link.download = filename;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}

function Reports({ months, sheet, roster, onDownload, busy, today }) {
  const [choice, setChoice] = useState(''), [custom, setCustom] = useState(false);
  const month = months.some(item => item.month === choice) ? choice : sheet?.month || months[0]?.month || '';
  return <>
    <div className="hr-section-title"><h2>Monthly reports</h2></div>
    <div className="hr-report-list">{months.filter(item => item.closed).map(item => <div key={item.month} className="hr-panel"><FileSpreadsheet size={23} /><div><strong>{item.title}</strong><small>{item.ready ? 'Closed · Report ready' : 'Closed'}</small></div>
      <button type="button" disabled={busy} onClick={() => onDownload({ month: item.month })}><Download size={17} /> Download Excel</button></div>)}</div>
    <form className="hr-panel hr-form hr-export" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const fields = custom ? { from: form.get('from'), to: form.get('to') } : { month };
      if (form.get('employeeId')) fields.employeeId = form.get('employeeId');
      onDownload(fields);
    }}>
      <h3>Export attendance</h3>
      <label>Period<select value={custom ? 'range' : 'month'} onChange={event => setCustom(event.target.value === 'range')}><option value="month">Month</option><option value="range">Custom date range</option></select></label>
      {custom ? <><label>From<input name="from" type="date" required max={today} /></label><label>To<input name="to" type="date" required max={today} /></label></> :
        <label>Month<select value={month} onChange={event => setChoice(event.target.value)}>{months.map(item => <option key={item.month} value={item.month}>{item.title}</option>)}</select></label>}
      <label>Employee<select name="employeeId"><option value="">All employees</option>{roster.map(employee => <option key={employee.employeeId} value={employee.employeeId}>{employee.fullName} · {employee.employeeId}</option>)}</select></label>
      <button className="hr-primary" disabled={busy || (!custom && !month)}><Download size={17} /> Download Excel</button>
    </form>
  </>;
}

export default function HrAttendance({ children }) {
  const tourView = useGuidedTour()?.view;
  const [tab, setTab] = useState('today'), [month, setMonth] = useState('');
  const [view, setView] = useState(null), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  useEffect(() => { if (tourView) { setTab(tourView); setError(''); } }, [tourView]);
  useEffect(() => {
    if (!isAndroidHr) return;
    function goBack(event) {
      if (event.defaultPrevented) return;
      const dialog = document.querySelector('dialog.hr-dialog[open]');
      if (dialog) {
        event.preventDefault();
        dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      } else if (tab !== 'today') {
        event.preventDefault();
        setTab('today'); setError('');
      }
    }
    window.addEventListener('attendance-native-back', goBack);
    return () => window.removeEventListener('attendance-native-back', goBack);
  }, [tab]);
  const [edit, setEdit] = useState(null), [editError, setEditError] = useState(''), [busy, setBusy] = useState(false);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useLiveRegister(month, refresh);
  useEffect(() => {
    if (tab === 'history') return;
    let active = true;
    async function load() {
      if (tab === 'today') return get('/today');
      if (tab === 'employees') return get('/employees');
      if (tab === 'requests') return api.get('/workday/admin').then(response => response.data.corrections);
      if (tab === 'settings') return get('/calendar');
      if (tab === 'messages') return {};
      const selector = await get('/months');
      const selected = month && selector.months.some(item => item.month === month) ? month : selector.current;
      if (tab === 'reports') return { ...selector, roster: await get('/employees') };
      return { ...selector, sheet: await get(`/register/${selected}`) };
    }
    load().then(data => { if (active) { setView({ tab, month, data }); setError(''); } })
      .catch(failure => {
        if (!active) return;
        if ([401, 403].includes(failure.response?.status)) { setView(null); setEdit(null); }
        setError(problem(failure));
      });
    return () => { active = false; };
  }, [tab, month, revision]);

  const data = view?.tab === tab && (tab !== 'register' || view.month === month) ? view.data : null;
  function showCell(employee, cell, initial) {
    setEdit({ employee, cell, initial, closed: tab === 'register' && data.sheet.status === 'Closed' }); setEditError('');
  }
  async function saveCell(values) {
    setBusy(true); setEditError('');
    try {
      await api.patch(`${base}/cell/${edit.employee.employeeId}/${edit.cell.date}`, values);
      setEdit(null); refresh();
    } catch (failure) { setEditError(problem(failure)); }
    finally { setBusy(false); }
  }
  async function exportExcel(params) {
    setBusy(true); setError('');
    try { await download(params); } catch (failure) {
      const body = failure.response?.data;
      if (body instanceof Blob) {
        try { const details = JSON.parse(await body.text()); setError(details.error || problem(failure)); }
        catch { setError(problem(failure)); }
      } else setError(problem(failure));
    } finally { setBusy(false); }
  }
  return <section className="hr-workspace" aria-label="HR attendance workspace" data-tour-screen="hr" data-tour-view={tab} data-tour-ready={Boolean(data || error)}>
    <nav className="hr-tabs" aria-label="HR workspace tabs">{tabs.map(([key, label, Icon]) => <button type="button" data-tour={`hr-${key}`} key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => { setTab(key); setError(''); }}><Icon size={17} aria-hidden="true" />{label}</button>)}</nav>
    {error && <div className="hr-error" role="alert">{error} <button type="button" onClick={refresh}>Retry</button></div>}
    {!data && !error && tab !== 'history' && <p className="hr-empty" role="status">Loading attendance…</p>}
    {tab === 'history' && <HrAttendanceHistory revision={revision} onBack={() => setTab('today')} />}
    {data && tab === 'today' && <Today data={data} onCell={showCell} onRead={async id => {
      try { await api.post(`${base}/notices/${id}/read`, {}); refresh(); } catch (failure) { setError(problem(failure)); }
    }} onReports={() => setTab('reports')} onHistory={() => setTab('history')} />}
    {data && tab === 'register' && <>
      <div className="hr-section-title"><div><h2>{data.sheet.title}</h2><p>Attendance register · {data.sheet.status}</p></div><div className="hr-actions">
        <MonthControl selected={data.sheet.month} months={data.months} onSelect={setMonth} /><button type="button" className="hr-primary" data-tour="hr-export" disabled={busy} onClick={() => exportExcel({ month: data.sheet.month })}><Download size={17} /> Download Excel</button>
      </div></div>
      <Register sheet={data.sheet} onCell={showCell} />
    </>}
    {data && tab === 'employees' && <Employees roster={data} onChanged={refresh} />}
    {data && tab === 'requests' && <Requests requests={data} onChanged={refresh} />}
    {data && tab === 'reports' && <Reports months={data.months} sheet={month ? { month } : null} roster={data.roster} today={new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })} onDownload={exportExcel} busy={busy} />}
    {data && tab === 'messages' && <HrMessages />}
    {data && tab === 'settings' && <><div className="hr-section-title"><h2>Settings</h2></div><CalendarSettings schedule={data} onChanged={refresh} /><GuidedTourSettings />{children}</>}
    {edit && <CellEditor edit={edit} busy={busy} error={editError} close={() => setEdit(null)} submit={saveCell} />}
  </section>;
}
