import { useId, useState } from 'react';
import api from './api';

export default function AttendanceDelete({ record, employee, onDeleted }) {
  const id = useId();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function remove(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.delete(`/attendance/${encodeURIComponent(record.id)}`, {
        data: { reason, expectedTimestamp: typeof record.timestamp === 'string' ? record.timestamp : null },
      });
    } catch (failure) {
      setError(failure.response?.data?.error || 'Could not confirm deletion. Refresh attendance before trying again.');
      setBusy(false);
      return;
    }
    onDeleted(record.id);
  }

  if (!confirming) return <button type="button" className="secondary" onClick={() => setConfirming(true)}>Delete check-in</button>;
  return <form className="attendance-delete" onSubmit={remove}>
    <p>Delete the check-in for {employee} from attendance history and reports? HR’s reason will be kept in the audit log.</p>
    <label htmlFor={id}>Reason for deleting check-in</label>
    <input id={id} value={reason} required minLength={5} maxLength={500} disabled={busy} onChange={event => setReason(event.target.value)} />
    <button type="submit" disabled={busy}>{busy ? 'Deleting…' : 'Confirm deletion'}</button>
    <button type="button" disabled={busy} onClick={() => { setConfirming(false); setError(''); setReason(''); }}>Cancel</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}
