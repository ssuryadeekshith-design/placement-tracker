const { HttpError } = require('./security');

const steps = require('../client/src/guide-content/attendance-guide.json');

const roleFor = user => user.role === 'committee' ? 'hr' : user.role === 'attendance-viewer' ? 'viewer' : 'employee';
const outcomes = ['completed', 'skipped'];
const progressFor = (record, role) => ({
    status: record?.status || 'new',
    step: record?.role === role ? record.step : null,
});
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function tourContent(role, settings) {
    return Object.fromEntries(Object.entries(steps[role]).map(([id, { title, text }]) =>
        [id, { title, text: settings?.text?.[role]?.[id] || text }]));
}

function validateSettings(body) {
    if (typeof body.bottomTab !== 'boolean' || !object(body.text)) throw new HttpError(400, 'Provide the tour tab setting and step text.');
    for (const [role, overrides] of Object.entries(body.text)) {
        if (!Object.hasOwn(steps, role) || !object(overrides)) throw new HttpError(400, 'Choose a valid tour role.');
        for (const [id, value] of Object.entries(overrides)) {
            if (!Object.hasOwn(steps[role], id) || typeof value !== 'string' || !value.trim() || value.length > 240) {
                throw new HttpError(400, 'Each tour step needs between 1 and 240 characters.');
            }
        }
    }
}

function registerGuidedTour({ app, db, now, protectedRoute, employeeRoute, committee, asyncRoute, limit }) {
    const settingsRef = db.collection('System').doc('guided-tour');
    const progress = db.collection('GuidedTourProgress');
    const adminRoute = [...employeeRoute, committee];

    app.get('/api/tour', ...protectedRoute, asyncRoute(async (req, res) => {
        const role = roleFor(req.user);
        const [settings, record] = await Promise.all([settingsRef.get(), progress.doc(req.identity.uid).get()]);
        res.json({ role, bottomTab: settings.data()?.bottomTab !== false, steps: tourContent(role, settings.data()), progress: progressFor(record.data(), role) });
    }));

    app.post('/api/tour/progress', ...protectedRoute, asyncRoute(async (req, res) => {
        const uid = req.identity.uid, role = roleFor(req.user);
        const { account, action, step } = req.body;
        limit(`tour:${uid}`, 90);
        if (account !== uid || !['start', 'progress', ...outcomes].includes(action) ||
            (step !== null && (typeof step !== 'string' || !Object.hasOwn(steps[role], step)))) {
            throw new HttpError(400, 'Choose a valid step for this account.');
        }
        const ref = progress.doc(uid);
        const result = await db.runTransaction(async tx => {
            const current = (await tx.get(ref)).data();
            if (outcomes.includes(current?.status) || (action === 'start' && current)) {
                return { started: false, progress: progressFor(current, role) };
            }
            const stamp = new Date(now()).toISOString();
            const next = { role, step, status: outcomes.includes(action) ? action : 'in-progress', updatedAt: stamp };
            if (!current) next.startedAt = stamp;
            if (outcomes.includes(action)) next.finishedAt = stamp;
            tx.set(ref, next, { merge: true });
            return { started: !current, progress: progressFor(next, role) };
        });
        res.json(result);
    }));

    app.get('/api/tour/admin', ...adminRoute, asyncRoute(async (req, res) => {
        limit(`tour-admin:${req.identity.uid}`, 30);
        const [settings, finished] = await Promise.all([settingsRef.get(), progress.where('status', 'in', outcomes).get()]);
        const stats = { completed: 0, skipped: 0 };
        for (const record of finished.docs) stats[record.get('status')]++;
        res.json({ settings: { bottomTab: settings.data()?.bottomTab !== false, steps: Object.fromEntries(Object.keys(steps).map(role => [role, tourContent(role, settings.data())])) }, stats });
    }));

    app.put('/api/tour/admin', ...adminRoute, asyncRoute(async (req, res) => {
        limit(`tour-admin:${req.identity.uid}`, 30);
        validateSettings(req.body);
        const { bottomTab, text } = req.body;
        const changes = Object.fromEntries(Object.entries(text).map(([role, entries]) =>
            [role, Object.fromEntries(Object.entries(entries).map(([id, value]) => [id, value.trim()]))]));
        const updated = await db.runTransaction(async tx => {
            const current = (await tx.get(settingsRef)).data()?.text || {};
            const next = Object.fromEntries(Object.keys(steps).map(role => [role, { ...current[role], ...changes[role] }]));
            tx.set(settingsRef, { bottomTab, text: next, updatedAt: new Date(now()).toISOString(), updatedBy: req.identity.uid });
            return next;
        });
        res.json({ bottomTab, steps: Object.fromEntries(Object.keys(steps).map(role => [role, tourContent(role, { text: updated })])) });
    }));
}

module.exports = { registerGuidedTour };
