// "What's new" highlights that HR writes for each app release, and anonymous-by-default
// counts of how employees respond to the update card (saw it, updated right away, postponed).
const { HttpError } = require('./security');

const PLATFORMS = new Set(['android', 'ios']);
const AUDIENCES = new Set(['employee', 'hr', 'everyone']);
const LANGUAGES = ['en', 'kn', 'hi'];
const EVENTS = new Set(['seen', 'update_now', 'later_tonight', 'later_morning', 'updated']);
// Screen areas the in-app "What's new" tour can point at.
const TOUR_TARGETS = new Set(['profile', 'profile-settings', 'check-in', 'confirmation', 'history', 'reports', 'approvals']);
const MAX_PER_AUDIENCE = 4;
const VERSION = /^\d{1,4}(?:\.\d{1,4}){0,3}$/;
const ICON = /^[^\s<>]{1,8}$/u;

const releaseId = (platform, version) => `${platform}-${version}`;

function readRelease(source) {
    const platform = String(source?.platform || '');
    const version = String(source?.version || '');
    if (!PLATFORMS.has(platform)) throw new HttpError(400, 'Choose Android or iPhone.');
    if (!VERSION.test(version)) throw new HttpError(400, 'Enter a version such as 1.40.');
    return { platform, version };
}

function cleanText(value, max) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function validHighlights(list) {
    if (!Array.isArray(list) || list.length > MAX_PER_AUDIENCE * 3) throw new HttpError(400, 'Add up to 4 highlights for employees and 4 for HR.');
    const highlights = list.map((item, index) => {
        const icon = cleanText(item?.icon, 8);
        const audience = String(item?.audience || 'employee');
        const text = Object.fromEntries(LANGUAGES.map(language => [language, cleanText(item?.text?.[language], 90)]).filter(([, value]) => value));
        const tourTarget = item?.tourTarget ? String(item.tourTarget) : null;
        if (!ICON.test(icon)) throw new HttpError(400, `Highlight ${index + 1}: add one icon or emoji.`);
        if (!AUDIENCES.has(audience)) throw new HttpError(400, `Highlight ${index + 1}: choose who sees it.`);
        if (!text.en || text.en.length < 3) throw new HttpError(400, `Highlight ${index + 1}: write the English benefit line.`);
        if (tourTarget && !TOUR_TARGETS.has(tourTarget)) throw new HttpError(400, `Highlight ${index + 1}: choose a screen area from the list.`);
        return { icon, audience, text, tourTarget };
    });
    for (const audience of ['employee', 'hr']) {
        if (highlights.filter(item => item.audience === audience || item.audience === 'everyone').length > MAX_PER_AUDIENCE) {
            throw new HttpError(400, `${audience === 'hr' ? 'HR' : 'Employees'} can see at most 4 highlights. Remove one.`);
        }
    }
    return highlights;
}

// HR sees HR + everyone highlights; employees see employee + everyone highlights.
function highlightsFor(highlights, { hr, language }) {
    const audience = hr ? 'hr' : 'employee';
    return (highlights || []).filter(item => item.audience === audience || item.audience === 'everyone')
        .slice(0, MAX_PER_AUDIENCE)
        .map(item => ({ icon: item.icon, text: item.text?.[language] || item.text?.en || '', tourTarget: item.tourTarget || null }))
        .filter(item => item.text);
}

function summarize(records) {
    const totals = { sawCard: 0, updatedRightAway: 0, postponed: 0, postponedThenUpdated: 0, updated: 0 };
    for (const record of records) {
        if (record.seenAt) totals.sawCard += 1;
        if (record.rightAway) totals.updatedRightAway += 1;
        if (record.postponed > 0) totals.postponed += 1;
        if (record.postponed > 0 && record.updatedAt) totals.postponedThenUpdated += 1;
        if (record.updatedAt) totals.updated += 1;
    }
    return totals;
}

function registerReleaseHighlights({ app, db, now, protectedRoute, committee, asyncRoute, limit }) {
    const collection = () => db.collection('ReleaseHighlights');

    app.get('/api/app-updates/highlights', protectedRoute, asyncRoute(async (req, res) => {
        limit(`highlights:${req.identity.uid}`, 30);
        const { platform, version } = readRelease(req.query);
        const language = LANGUAGES.includes(req.query.lang) ? req.query.lang : 'en';
        const snapshot = await collection().doc(releaseId(platform, version)).get();
        const release = snapshot.exists ? snapshot.data() : null;
        res.json({ platform, version, highlights: highlightsFor(release?.highlights, { hr: req.identity.committee === true, language }) });
    }));

    app.get('/api/app-updates/admin/highlights', protectedRoute, committee, asyncRoute(async (_req, res) => {
        const snapshot = await collection().get();
        const releases = snapshot.docs.map(doc => doc.data())
            .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 40);
        res.json({ releases, tourTargets: [...TOUR_TARGETS] });
    }));

    app.put('/api/app-updates/admin/highlights', protectedRoute, committee, asyncRoute(async (req, res) => {
        limit(`highlights-save:${req.identity.uid}`, 20);
        const { platform, version } = readRelease(req.body);
        const highlights = validHighlights(req.body?.highlights);
        const record = { platform, version, highlights, updatedAt: new Date(now()).toISOString(), updatedBy: req.email || null };
        await collection().doc(releaseId(platform, version)).set(record);
        res.json(record);
    }));

    app.post('/api/app-updates/events', protectedRoute, asyncRoute(async (req, res) => {
        limit(`update-events:${req.identity.uid}`, 20);
        const { platform, version } = readRelease(req.body);
        const event = String(req.body?.event || '');
        if (!EVENTS.has(event)) throw new HttpError(400, 'Unknown update event.');
        const ref = db.collection('AppUpdateEvents').doc(`${releaseId(platform, version)}-${req.identity.uid}`);
        const at = new Date(now()).toISOString();
        await db.runTransaction(async transaction => {
            const snapshot = await transaction.get(ref);
            const record = snapshot.exists ? snapshot.data() : { platform, version, uid: req.identity.uid, postponed: 0, seenCount: 0 };
            if (event === 'seen') { record.seenAt = record.seenAt || at; record.seenCount = (record.seenCount || 0) + 1; }
            if (event === 'update_now') { record.choseUpdateAt = record.choseUpdateAt || at; if (!record.postponed) record.rightAway = true; }
            if (event.startsWith('later_')) { record.postponed = (record.postponed || 0) + 1; record.lastPostponedAt = at; record.remindChoice = event.slice(6); }
            if (event === 'updated') record.updatedAt = record.updatedAt || at;
            transaction.set(ref, record);
        });
        res.status(204).end();
    }));

    app.get('/api/app-updates/admin/stats', protectedRoute, committee, asyncRoute(async (req, res) => {
        const { platform, version } = readRelease(req.query);
        const snapshot = await db.collection('AppUpdateEvents').where('platform', '==', platform).where('version', '==', version).get();
        res.json({ platform, version, ...summarize(snapshot.docs.map(doc => doc.data())) });
    }));
}

module.exports = { registerReleaseHighlights, validHighlights, highlightsFor, summarize, TOUR_TARGETS };
