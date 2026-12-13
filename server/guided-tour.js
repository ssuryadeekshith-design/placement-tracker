const { HttpError } = require('./security');

const steps = {
    employee: {
        profile: ['Your profile', 'This is you. Check that your name and email are correct.'],
        'check-in': ['Mark attendance', 'Tap here once every day when you reach the office. Turn on precise location for attendance.'],
        'check-in-wifi': ['Mark attendance (office Wi-Fi)', 'Tap here when you reach the office and allow precise location. Connect to approved office Wi-Fi where HR requires it.'],
        'check-in-web': ['Mark attendance (website)', 'Mark attendance in the Android or iPhone app on your registered phone. You can review your history on this website.'],
        confirmation: ['Attendance confirmation', 'The blue circle and tick confirm attendance, with the saved date and time below. If you see “Pending sync”, wait for the server to confirm.'],
        history: ['Attendance history', 'See check-in and check-out times in History. In Calendar, green means present, red means absent and amber means half day.'],
        'session-check-in': ['Session check-in', 'Choose an open session and accept the attendance statement. Use Verify Phone & Mark Attendance from the office.'],
        'session-history': ['Session attendance history', 'See your recorded check-ins and their times here.'],
        help: ['Replay the tour', 'You can watch this guide again anytime from here.'],
        'office-help': ['Trouble marking attendance?', 'Location is checked only when you mark attendance. If a check fails, allow precise location, move inside the office, and connect to approved Wi-Fi where HR requires it.'],
        'location-help': ['Trouble marking attendance? (Location only)', 'Location is checked only when you mark attendance. Allow precise location in Settings and retry from inside the office.'],
        'check-out': ['Mark check-out', 'After check-in, use Mark check-out on your registered phone when you leave. Confirm early check-out if the app asks.'],
        'correction': ['Request a correction', 'Open History and select the date that needs correcting. Explain the issue and send it to HR.'],
    },
    hr: {
        today: ['Today’s attendance', 'See who has arrived and at what time, and who is yet to come.'],
        summary: ['Attendance totals', 'See total employees, Present, Late, Half day, Not arrived yet and On leave. “Not arrived yet” means there is no check-in yet.'],
        register: ['Monthly register', 'Green means present, red means absent and amber means half day. Blue means leave, and grey means holiday or weekly off.'],
        cell: ['Review a day', 'Open a cell to see times, verification and edits. To change a closed month, choose Edit closed record so the change is audited.'],
        month: ['Select a month', 'Switch between months. A new month table opens automatically on the 1st.'],
        export: ['Download Excel', 'Download the monthly attendance report as an Excel file.'],
        employees: ['Employee directory', 'Add or deactivate employees here. Preview an Excel or CSV import and fix invalid or duplicate emails before saving.'],
        requests: ['Correction requests', 'Open Requests to review an employee’s correction. Select a decision and save it.'],
        approvals: ['Registration approvals', 'Check pending employee applications against the directory. Approve a matching verified account or return a reason for rejection.'],
        reports: ['Closed monthly reports', 'Open Monthly Reports to download closed months. You can also export a date range or one employee’s attendance.'],
        settings: ['Calendar and office rules', 'Set holidays and weekly offs in Settings. Open Attendance settings to manage shifts, office boundaries, Wi-Fi rules and phone resets.'],
        'session-reports': ['Attendance reports', 'Choose a date or session to review the original check-ins and export the report.'],
    },
    viewer: {
        reports: ['Attendance reports', 'Choose a date or session to review attendance records. Use the report’s download option to keep a copy.'],
        help: ['Replay the tour', 'You can watch this guide again anytime from here.'],
    },
};

const roleFor = user => user.role === 'committee' ? 'hr' : user.role === 'attendance-viewer' ? 'viewer' : 'employee';
const outcomes = ['completed', 'skipped'];
const progressFor = (record, role) => ({
    status: record?.status || 'new',
    step: record?.role === role ? record.step : null,
});
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function tourContent(role, settings) {
    return Object.fromEntries(Object.entries(steps[role]).map(([id, [title, fallback]]) =>
        [id, { title, text: settings?.text?.[role]?.[id] || fallback }]));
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
