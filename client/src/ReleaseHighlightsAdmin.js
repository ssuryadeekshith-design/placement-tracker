import { useEffect, useState } from 'react';
import api from './api';
import './ReleaseHighlightsAdmin.css';

const blank = audience => ({ icon: '✨', audience, text: { en: '', kn: '', hi: '' }, tourTarget: '' });
const targetLabels = {
  profile: 'Profile card', 'profile-settings': 'Profile and settings', 'check-in': 'Mark attendance button', confirmation: 'Attendance tick',
  history: 'Attendance history', reports: 'HR reports / Excel', approvals: 'HR approvals',
};
const errorText = error => error.response?.data?.error || error.message || 'Could not save the highlights.';
const audienceName = { employee: 'Employees', hr: 'HR', everyone: 'Everyone' };

/** HR writes the "What's new" lines for each release and sees how people respond to the update card. */
export default function ReleaseHighlightsAdmin() {
  const [platform, setPlatform] = useState('android');
  const [version, setVersion] = useState('');
  const [items, setItems] = useState([blank('employee'), blank('hr')]);
  const [releases, setReleases] = useState([]);
  const [targets, setTargets] = useState(Object.keys(targetLabels));
  const [stats, setStats] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    Promise.resolve().then(() => api.get('/app-updates/admin/highlights')).then(({ data } = {}) => {
      setReleases(Array.isArray(data?.releases) ? data.releases : []);
      if (Array.isArray(data?.tourTargets)) setTargets(data.tourTargets);
    }).catch(() => {});
  }, []);

  function open(release) {
    setPlatform(release.platform); setVersion(release.version);
    setItems(release.highlights.map(item => ({ ...item, text: { en: '', kn: '', hi: '', ...item.text }, tourTarget: item.tourTarget || '' })));
    setNotice(''); setError(''); setStats(null);
  }
  const change = (index, patch) => setItems(current => current.map((item, n) => n === index ? { ...item, ...patch } : item));
  const changeText = (index, language, value) => setItems(current => current.map((item, n) => n === index ? { ...item, text: { ...item.text, [language]: value } } : item));

  async function save(event) {
    event.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      const highlights = items.filter(item => item.text.en.trim()).map(item => ({ ...item, tourTarget: item.tourTarget || null }));
      const { data } = await api.put('/app-updates/admin/highlights', { platform, version: version.trim(), highlights });
      setReleases(current => [data, ...current.filter(release => !(release.platform === data.platform && release.version === data.version))]);
      setNotice(`Saved. ${platform === 'android' ? 'Android' : 'iPhone'} ${data.version} will show these highlights.`);
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  async function loadStats() {
    setError('');
    try { setStats((await api.get(`/app-updates/admin/stats?platform=${platform}&version=${encodeURIComponent(version.trim())}`)).data); }
    catch (failure) { setError(errorText(failure)); }
  }

  const count = audience => items.filter(item => item.text.en.trim() && (item.audience === audience || item.audience === 'everyone')).length;
  return <section className="release-highlights" id="release-highlights">
    <details><summary>App update highlights</summary>
      <p className="field-help">Write 2–4 short benefits for each release, as people will feel them, e.g. “⚡ Mark attendance 2x faster”.
        Employees only see employee highlights; HR sees HR highlights. Add Kannada and Hindi to show them in those languages.</p>
      {releases.length > 0 && <p className="release-list">Saved releases: {releases.map(release =>
        <button key={`${release.platform}-${release.version}`} type="button" className="secondary" onClick={() => open(release)}>
          {release.platform === 'android' ? 'Android' : 'iPhone'} {release.version}</button>)}</p>}
      <form onSubmit={save}>
        <div className="release-row">
          <label>App<select value={platform} onChange={event => setPlatform(event.target.value)} disabled={busy}>
            <option value="android">Android</option><option value="ios">iPhone</option></select></label>
          <label>Version<input required value={version} onChange={event => setVersion(event.target.value)} placeholder="1.40" pattern="\d{1,4}(\.\d{1,4}){0,3}" disabled={busy} /></label>
        </div>
        {items.map((item, index) => <fieldset key={index} className="highlight-editor">
          <legend>Highlight {index + 1}</legend>
          <div className="release-row">
            <label>Icon<input className="icon-input" required maxLength={8} value={item.icon} onChange={event => change(index, { icon: event.target.value })} disabled={busy} /></label>
            <label>Who sees it<select value={item.audience} onChange={event => change(index, { audience: event.target.value })} disabled={busy}>
              {Object.entries(audienceName).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label>Show in tour (optional)<select value={item.tourTarget} onChange={event => change(index, { tourTarget: event.target.value })} disabled={busy}>
              <option value="">No tour step</option>{targets.map(target => <option key={target} value={target}>{targetLabels[target] || target}</option>)}</select></label>
          </div>
          <label>English<input maxLength={90} value={item.text.en} onChange={event => changeText(index, 'en', event.target.value)} placeholder="New calendar view for your history" disabled={busy} /></label>
          <label>Kannada (optional)<input maxLength={90} lang="kn" value={item.text.kn} onChange={event => changeText(index, 'kn', event.target.value)} disabled={busy} /></label>
          <label>Hindi (optional)<input maxLength={90} lang="hi" value={item.text.hi} onChange={event => changeText(index, 'hi', event.target.value)} disabled={busy} /></label>
          <button type="button" className="secondary" onClick={() => setItems(current => current.filter((_, n) => n !== index))} disabled={busy}>Remove</button>
        </fieldset>)}
        <p className="field-help">Employees will see {count('employee')} highlight(s); HR will see {count('hr')}. Each can show at most 4.</p>
        <div className="release-row">
          <button type="button" className="secondary" onClick={() => setItems(current => [...current, blank('employee')])} disabled={busy || items.length >= 12}>Add highlight</button>
          <button type="submit" disabled={busy || !version.trim()}>Save highlights</button>
          <button type="button" className="secondary" onClick={loadStats} disabled={busy || !version.trim()}>Show update stats</button>
        </div>
      </form>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="alert error">{error}</p>}
      {stats && <dl className="update-stats" aria-label="Update card results">
        <div><dt>Saw the card</dt><dd>{stats.sawCard}</dd></div>
        <div><dt>Updated right away</dt><dd>{stats.updatedRightAway}</dd></div>
        <div><dt>Postponed</dt><dd>{stats.postponed}</dd></div>
        <div><dt>Updated after postponing</dt><dd>{stats.postponedThenUpdated}</dd></div>
        <div><dt>Now on this version</dt><dd>{stats.updated}</dd></div>
      </dl>}
    </details>
  </section>;
}
