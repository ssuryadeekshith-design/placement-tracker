import { useState } from 'react';
import api from './api';
import { ReplayTourButton, useGuidedTour } from './GuidedTour';
import useUnsavedChanges from './useUnsavedChanges';

const roleNames = { employee: 'Employee', hr: 'HR', viewer: 'Attendance viewer' };

export default function GuidedTourSettings() {
  const guide = useGuidedTour();
  const [config, setConfig] = useState(null);
  const [bottomTab, setBottomTab] = useState(true);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useUnsavedChanges(Boolean(config && (bottomTab !== config.settings.bottomTab || Object.entries(draft).some(([role, entries]) =>
    Object.entries(entries).some(([id, value]) => value !== config.settings.steps[role][id].text)))));

  async function load(totalsOnly = false) {
    setBusy(true); setError('');
    try {
      const { data } = await api.get('/tour/admin');
      if (totalsOnly) setConfig(current => ({ ...current, stats: data.stats }));
      else { setConfig(data); setBottomTab(data.settings.bottomTab); setDraft({}); }
    } catch (failure) { setError(failure.response?.data?.error || 'Could not load tour settings.'); }
    finally { setBusy(false); }
  }

  async function save(event) {
    event.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      const { data: settings } = await api.put('/tour/admin', { bottomTab, text: draft });
      setConfig(current => ({ ...current, settings })); setDraft({}); setNotice('Tour settings saved.');
      guide?.refresh().catch(() => {});
    } catch (failure) { setError(failure.response?.data?.error || 'Could not save tour settings.'); }
    finally { setBusy(false); }
  }

  return <details className="hr-panel hr-import tour-settings" onToggle={event => {
    if (event.currentTarget.open && !config && !busy) load();
  }}>
    <summary>Guided tour</summary>
    <ReplayTourButton />
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {config ? <>
      <p>Completed {config.stats.completed} · Skipped {config.stats.skipped}</p>
      <button type="button" disabled={busy} onClick={() => load(true)}>Refresh tour totals</button>
      <form onSubmit={save}>
        <label><input type="checkbox" checked={bottomTab} onChange={event => setBottomTab(event.target.checked)} disabled={busy} /> Show the guided tour tab</label>
        {Object.entries(config.settings.steps).map(([role, entries]) => <details key={role}>
          <summary>{roleNames[role]} steps</summary>
          {Object.entries(entries).map(([id, step]) => <label key={id}>{step.title}
            <textarea required maxLength={240} disabled={busy} value={draft[role]?.[id] ?? step.text}
              onChange={event => setDraft(current => ({ ...current, [role]: { ...current[role], [id]: event.target.value } }))} />
          </label>)}
        </details>)}
        <button type="submit" disabled={busy}>Save tour settings</button>
      </form>
    </> : busy ? <p role="status">Loading tour settings…</p> : <button type="button" onClick={() => load()}>Load tour settings</button>}
  </details>;
}
