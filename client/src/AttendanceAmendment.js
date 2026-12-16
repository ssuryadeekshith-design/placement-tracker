import { useId, useState } from 'react';
import api from './api';
import useUnsavedChanges from './useUnsavedChanges';

export default function AttendanceAmendment({ record, date, onSaved }) {
  const id = useId();
  const [saved, setSaved] = useState(() => ({
    departure: record.departureTime ? new Date(Date.parse(record.departureTime) + 19800000).toISOString().slice(11, 16) : '',
    leave: record.halfDayLeave || '',
  }));
  const [departure, setDeparture] = useState(saved.departure);
  const [leave, setLeave] = useState(saved.leave);
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useUnsavedChanges(busy || departure !== saved.departure || leave !== saved.leave || Boolean(reason));
  async function save(event) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError('');
    try {
      await api.patch(`/attendance/${encodeURIComponent(record.id)}`, { departureTime: departure ? new Date(`${date}T${departure}:00+05:30`).toISOString() : null, halfDayLeave: leave || null, reason });
      setSaved({ departure, leave }); setReason('');
      await onSaved();
    } catch (failure) { setError(failure.response?.data?.error || 'Could not save attendance changes. Refresh and retry.'); }
    finally { setBusy(false); }
  }
  return <details><summary>HR: update departure / half-day leave</summary><form onSubmit={save}>
    <p>Original check-in is preserved. Every save records your HR identity and reason.</p>
    <label htmlFor={`${id}-departure`}>Departure time (India)</label><input id={`${id}-departure`} type="time" value={departure} disabled={busy} onChange={e => setDeparture(e.target.value)} />
    <label htmlFor={`${id}-leave`}>Half-day leave</label><select id={`${id}-leave`} value={leave} disabled={busy} onChange={e => setLeave(e.target.value)}><option value="">No half-day leave</option><option value="morning">Morning half-day leave</option><option value="afternoon">Afternoon half-day leave</option></select>
    <label htmlFor={`${id}-reason`}>Reason for HR update</label><input id={`${id}-reason`} required minLength={5} maxLength={500} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} />
    <p>Clear departure to remove it, or select no half-day leave to correct a previous entry.</p><button disabled={busy} type="submit">{busy ? 'Saving…' : 'Save HR update'}</button>{error && <p role="alert">{error}</p>}
  </form></details>;
}
