import { useEffect, useId, useState } from 'react';
import { Download } from 'lucide-react';
import api from './api';
import { isAndroidHr, hrNative } from './hrNative';
import { attendanceDateNumber, attendanceToday } from './attendanceReport';
import './AttendanceDashboard.css';
import './HrAttendanceHistory.css';

const dayLabel = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', dateStyle: 'full' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', timeStyle: 'medium', hourCycle: 'h23' });
const time = value => Number.isFinite(Date.parse(value)) ? clock.format(Date.parse(value)) : '—';
const fileName = 'Shikshavertex_Attendance_History.xlsx';

export function attendanceArrivals(rows) {
  const seen = new Set();
  return rows.filter(row => Number.isFinite(Date.parse(row.arrivedAt))).sort((a, b) =>
    Date.parse(a.arrivedAt) - Date.parse(b.arrivedAt) || a.name.localeCompare(b.name) || a.email.localeCompare(b.email),
  ).filter(row => {
    const key = row.email.toLowerCase() || row.employeeId || row.name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export default function HrAttendanceHistory({ revision = 0, onBack }) {
  const titleId = useId();
  const [selected, setSelected] = useState('');
  const [today, setToday] = useState(attendanceToday);
  const [report, setReport] = useState(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const [failure, setFailure] = useState(null);
  const [downloadError, setDownloadError] = useState('');
  const [exporting, setExporting] = useState(false);
  const date = selected || today;
  const currentReport = report?.date === date ? report : null;
  const problem = failure?.date === date ? failure : null;
  const caption = dayLabel.format(attendanceDateNumber(date));

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function load() {
      if (pending || document.hidden) return;
      const current = attendanceToday();
      setToday(current);
      if (!selected && current !== date) return;
      pending = true;
      try {
        const { data } = await api.get('/attendance-history', { params: { date }, signal: controller.signal });
        if (controller.signal.aborted) return;
        if (data.date !== date || !Array.isArray(data.rows) || data.rows.some(row =>
          !row || !['name', 'email', 'employeeId', 'status'].every(key => typeof row[key] === 'string'))) {
          throw new Error('The selected date could not be verified.');
        }
        setReport(data);
        setFailure(null);
      } catch (error) {
        if (controller.signal.aborted) return;
        const denied = [401, 403].includes(error.response?.status);
        if (denied) setReport(null);
        setFailure({ date, denied, message: error.response?.data?.error || 'Attendance could not refresh. Try again.' });
      } finally { pending = false; }
    }
    load();
    const timer = !selected ? setInterval(load, 30000) : undefined;
    document.addEventListener('visibilitychange', load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [date, selected, revision, refreshCount]);

  async function download() {
    setExporting(true);
    setDownloadError('');
    try {
      if (isAndroidHr) { await hrNative('historyExport'); return; }
      const { data } = await api.get('/attendance-history/export', { responseType: 'blob' });
      const url = URL.createObjectURL(data);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
      setDownloadError([401, 403].includes(error.response?.status) ? 'HR access is required to download the workbook.' : 'The Excel download could not start. Try again.');
    } finally { setExporting(false); }
  }

  const rows = currentReport?.rows || [];
  const arrivals = attendanceArrivals(rows);
  return <section className="card hr-attendance-history" aria-labelledby={titleId}>
    {onBack && <button type="button" className="secondary" onClick={onBack}>Back to Today</button>}
    <div className="hr-history-heading"><h2 id={titleId}>Everyone’s attendance</h2><p>Choose a date to view attendance history. Times are in India Standard Time.</p></div>
    <div className="hr-history-actions">
      <label>Attendance date<input type="date" max={today} value={date} onChange={event => {
        const value = event.target.value;
        if (Number.isFinite(attendanceDateNumber(value)) && value <= attendanceToday()) setSelected(value === attendanceToday() ? '' : value);
      }} /></label>
      <button type="button" className="secondary" onClick={() => { setSelected(''); setRefreshCount(count => count + 1); }}>Today</button>
      <button type="button" className="secondary" onClick={() => setRefreshCount(count => count + 1)}>Refresh attendance</button>
    </div>
    {problem && <p role="alert">{problem.message}{currentReport && ' Showing the last loaded records.'}</p>}
    {!problem && !currentReport && <p role="status">Loading attendance…</p>}
    {currentReport && <div className="report-table-wrap" role="region" aria-label="Attendance table" tabIndex={0}>
      <table className="report-table hr-history-table">
        <caption>{caption}</caption>
        <thead><tr><th scope="col">Employee</th><th scope="col">Status</th><th scope="col">Check-in</th><th scope="col">Check-out</th></tr></thead>
        <tbody>{rows.length ? rows.map((row, index) => <tr key={`${row.email}:${row.employeeId}:${index}`}>
          <th scope="row">{row.name}{row.employeeId && <span>{row.employeeId}</span>}</th><td>{row.status}</td>
          <td>{time(row.checkIn)}</td><td>{time(row.checkOut)}</td>
        </tr>) : <tr><td colSpan={4}>No attendance records for this date.</td></tr>}</tbody>
      </table>
    </div>}
    <div className="hr-history-actions">
      <button type="button" className="primary hr-primary" disabled={exporting || problem?.denied} onClick={download}>
        <Download size={17} aria-hidden="true" /> {exporting ? 'Preparing Excel…' : 'Download this Excel sheet'}
      </button>
      <p>Includes all recorded dates.</p>
    </div>
    {downloadError && <p role="alert">{downloadError}</p>}
    <div className="hr-history-arrivals">
      <h3>Arrival order · {caption}</h3>
      <p>First employee check-in, earliest first. Today’s list refreshes automatically.</p>
      {currentReport && (arrivals.length ? <ol>{arrivals.map(row => <li key={row.email || row.employeeId || row.name}><strong>{row.name}</strong><time dateTime={row.arrivedAt}>{time(row.arrivedAt)}</time></li>)}</ol>
        : <p>No employee check-ins recorded for this date.</p>)}
    </div>
  </section>;
}
