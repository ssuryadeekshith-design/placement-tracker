import { useEffect, useState } from 'react';
import api from './api';
import { hrNative, isAndroidHr } from './hrNative';
import useUnsavedChanges from './useUnsavedChanges';
import './WorkdayAttendance.css';

const split = value => value.split(/[\s,]+/).filter(Boolean);
const officeTemplate = id => ({ id, name: '', latitude: '', longitude: '', radiusMeters: 100, maxAccuracyMeters: 50, requireWifi: true, bssids: '', allowedIps: '' });
const errorText = error => error.response?.data?.error || error.message || 'Could not save the change.';
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function WorkdayAdmin({ onChanged, settingsOnly = false }) {
  const [policy, setPolicy] = useState(null), [requests, setRequests] = useState([]), [integrity, setIntegrity] = useState([]), [employees, setEmployees] = useState([]);
  const [phone, setPhone] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [savedPolicy, setSavedPolicy] = useState(null);
  useUnsavedChanges(policy !== savedPolicy && JSON.stringify(policy) !== JSON.stringify(savedPolicy));
  async function load() {
    const [{ data }, roster] = await Promise.all([api.get('/workday/admin'), api.get('/students')]);
    const nextPolicy = { ...data.policy, holidays: data.policy.holidays.join(', '), offices: data.policy.offices.map(office => ({
      ...office, requireWifi: office.requireWifi !== false, bssids: office.bssids.join(', '), allowedIps: office.allowedIps.join(', '),
    })) };
    setPolicy(nextPolicy); setSavedPolicy(nextPolicy);
    setRequests(data.corrections); setIntegrity(data.integrity); setEmployees(roster.data.filter(row => row.attendanceEligible));
  }
  useEffect(() => { load().catch(e => setError(errorText(e))); }, []);
  async function run(action, success) {
    setBusy(true); setError(''); setNotice('');
    try { await action(); setNotice(success); onChanged?.(); await load(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  const set = (key, value) => setPolicy(current => ({ ...current, [key]: value }));
  const edit = (index, key, value) => setPolicy(current => ({ ...current, offices: current.offices.map((office, i) => index === i ? { ...office, [key]: value } : office) }));
  // Inside the Android app, HR can add the router of the Wi-Fi the phone is connected to right now.
  async function addCurrentWifi(index) {
    setError(''); setNotice('');
    try {
      const wifi = await hrNative('officeWifi');
      const bssid = String(wifi?.bssid || '').toLowerCase();
      if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(bssid)) throw new Error('Android did not share this Wi-Fi router’s address. Turn on Location and try again.');
      const current = split(policy.offices[index].bssids).map(value => value.toLowerCase());
      if (current.includes(bssid)) { setNotice(`${wifi.ssid || 'This Wi-Fi'} (${bssid}) is already approved.`); return; }
      edit(index, 'bssids', [...current, bssid].join(', '));
      setNotice(`Added ${wifi.ssid || 'this Wi-Fi'} (${bssid}). Tap Save attendance policy to keep it. Offices with several routers or 2.4 GHz and 5 GHz bands have one address each: add them the same way from different spots.`);
    } catch (e) { setError(errorText(e)); }
  }
  function save(event) {
    event.preventDefault();
    const offices = policy.offices.map(office => ({ ...office, latitude: Number(office.latitude), longitude: Number(office.longitude), radiusMeters: Number(office.radiusMeters),
      maxAccuracyMeters: Number(office.maxAccuracyMeters), bssids: split(office.bssids), allowedIps: split(office.allowedIps) }));
    run(async () => {
      await api.put('/workday/admin/policy', { ...policy, holidays: split(policy.holidays), offices });
      setSavedPolicy(policy);
    }, 'Attendance policy saved.');
  }
  return <section className="workday-admin" id="workday-settings"><h2>Attendance settings</h2>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {policy ? <details><summary>Offices, shift hours and holidays</summary><form onSubmit={save}>
      <label>Shift starts (India time)<input type="time" required disabled={busy} value={policy.shiftStart} onChange={e => set('shiftStart', e.target.value)} /></label>
      <label>Shift ends (India time)<input type="time" required disabled={busy} value={policy.shiftEnd} onChange={e => set('shiftEnd', e.target.value)} /></label>
      <fieldset><legend>Scheduled workdays</legend>{weekdays.map((day, i) => <label key={day}><input type="checkbox" checked={policy.workDays.includes(i)} disabled={busy} onChange={e => set('workDays', e.target.checked ? [...policy.workDays, i] : policy.workDays.filter(d => d !== i))} />{day} </label>)}</fieldset>
      <label>Holiday dates (YYYY-MM-DD)<textarea disabled={busy} value={policy.holidays} onChange={e => set('holidays', e.target.value)} /></label>
      {policy.offices.map((office, i) => {
        const savedOffice = savedPolicy?.offices.find(site => site.id === office.id);
        return <fieldset key={office.id}><legend>{office.name || 'New office'}</legend>
        {savedOffice && <p><a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${savedOffice.latitude},${savedOffice.longitude}`)}`}
          target="_blank" rel="noopener noreferrer">Open saved office pin in Maps</a></p>}
        {Object.entries({ name:'Office name', latitude:'Latitude', longitude:'Longitude', radiusMeters:'Geofence radius (m)', maxAccuracyMeters:'Maximum GPS uncertainty (m)' }).map(([key, label]) => (
          <label key={key}>{label}<input required type={key === 'name' ? 'text' : 'number'} step="any" disabled={busy} value={office[key]} onChange={e => edit(i, key, e.target.value)} /></label>
        ))}
        <label className="office-wifi-toggle">
          <input type="checkbox" role="switch" checked={office.requireWifi} disabled={busy} onChange={e => edit(i, 'requireWifi', e.target.checked)} />
          Require office Wi-Fi for attendance <span aria-hidden="true">{office.requireWifi ? 'On' : 'Off'}</span>
        </label>
        <p className="field-help">{office.requireWifi ? 'Attendance requires a location inside the geofence and an approved Wi-Fi connection.' : 'Attendance requires a location inside the geofence. A matching BSSID adds Wi-Fi proof when available.'}</p>
        <label>Approved BSSIDs<input required={office.requireWifi} disabled={busy} value={office.bssids} onChange={e => edit(i, 'bssids', e.target.value)} /></label>
        {isAndroidHr ? <button type="button" className="secondary" disabled={busy} onClick={() => addCurrentWifi(i)}>Add the Wi-Fi this phone is connected to</button>
          : <p className="field-help">To add the office Wi-Fi, open HR Control in the Android app while connected to it at the office.</p>}
        {office.requireWifi && <label>Approved public IPs (optional)<input disabled={busy} value={office.allowedIps} onChange={e => edit(i, 'allowedIps', e.target.value)} /></label>}
        {policy.offices.length > 1 && <button type="button" disabled={busy} onClick={() => set('offices', policy.offices.filter((_, n) => n !== i))}>Remove office</button>}
      </fieldset>;
      })}
      <button type="button" disabled={busy} onClick={() => set('offices', [...policy.offices, officeTemplate(crypto.randomUUID())])}>Add office</button><button type="submit" disabled={busy}>Save attendance policy</button>
    </form></details> : <button type="button" onClick={() => load().catch(e => setError(errorText(e)))}>Reload settings</button>}
    <details><summary>Reset an attendance phone</summary><form onSubmit={event => { event.preventDefault(); if (window.confirm('Reset this employee’s attendance phone? They will need to register their replacement phone.')) run(() => api.post('/workday/admin/reset-phone', { uid: phone }), 'Phone reset. The employee can register a replacement.'); }}>
      <label>Employee<select value={phone} required disabled={busy} onChange={e => setPhone(e.target.value)}><option value="">Select employee</option>{employees.map(employee => <option key={employee.uid} value={employee.uid}>{employee.fullName || employee.email}</option>)}</select></label><button type="submit" disabled={busy || !phone}>Reset phone binding</button>
    </form></details>
    {!settingsOnly && <details><summary>Correction requests ({requests.length})</summary>
      {requests.map(request => <article key={request.id}><h3>{request.fullName || request.email} · {request.date}</h3><p>{request.reason}</p>
        <form onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); run(() => api.patch(`/workday/admin/corrections/${request.id}`, Object.fromEntries(values)), 'Correction reviewed.'); }}>
          <label>Decision<select name="resolution" disabled={busy}><option value="approve">Approve corrected hours</option><option value="leave">Record leave</option><option value="reject">Reject</option></select></label>
          <label>Check-in (IST)<input name="checkIn" type="time" disabled={busy} /></label><label>Check-out (IST)<input name="checkOut" type="time" disabled={busy} /></label><button disabled={busy} type="submit">Save decision</button>
        </form></article>)}
    </details>}
    <details><summary>Device integrity alerts ({integrity.length})</summary>{integrity.map((alert, index) => <p key={`${alert.updatedAt}-${index}`}>{alert.operatorEmail} · {alert.signal === 'mock-location' ? 'Simulated location' : 'Modified device signal'} · {new Date(alert.updatedAt).toLocaleString('en-IN', { timeZone:'Asia/Kolkata' })} IST</p>)}</details>
  </section>;
}
