// Messages that HR sends to employees, such as "Friday 25 December is a holiday".
// A message can be about a calendar date and can go to everyone or to chosen departments.
// Employees see it on their home screen (Android, iPhone and web) until the date has passed.
const { HttpError, digest, indiaDate } = require('./security');

const KINDS = new Set(['holiday', 'announcement', 'reminder']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UNDATED_DAYS = 14;
const MAX_READS = 300;
const TOKEN = /^[\w:.\-]{20,4096}$/;
// Firebase answers with these codes for phones that uninstalled the app or reset their token.
const STALE_TOKEN = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument']);
const KIND_LABEL = { holiday: 'Holiday', announcement: 'Announcement', reminder: 'Reminder' };

const clean = (value, max) => typeof value === 'string' ? value.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) : '';
const validDate = value => DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

function readMessage(body, today) {
    const kind = String(body?.kind || 'announcement');
    const title = clean(body?.title, 80);
    const text = clean(body?.body, 600);
    const date = body?.date ? String(body.date) : null;
    const departments = Array.isArray(body?.departments) ? [...new Set(body.departments.map(item => clean(item, 120)).filter(Boolean))] : [];
    if (!KINDS.has(kind)) throw new HttpError(400, 'Choose Holiday, Announcement or Reminder.');
    if (title.length < 3) throw new HttpError(400, 'Write a short title (at least 3 characters).');
    if (text.length < 3) throw new HttpError(400, 'Write the message for employees.');
    if (date && !validDate(date)) throw new HttpError(400, 'Choose a valid date in the calendar.');
    if (date && date < today) throw new HttpError(400, 'Choose today or a later date.');
    if (kind === 'holiday' && !date) throw new HttpError(400, 'Choose the holiday date in the calendar.');
    if (departments.length > 30) throw new HttpError(400, 'Choose up to 30 departments, or send it to everyone.');
    return { kind, title, body: text, date, departments, showUntil: date || addDays(today, UNDATED_DAYS) };
}

// Whether an employee should still see this message today.
function visibleTo(message, user, today) {
    if (message.withdrawnAt || message.showUntil < today) return false;
    if (!message.departments?.length) return true;
    const department = String(user?.department || '').trim().toLowerCase();
    return message.departments.some(item => item.toLowerCase() === department);
}

const forEmployee = (message, read) => ({ id: message.id, kind: message.kind, title: message.title, body: message.body,
    date: message.date || null, sentAt: message.createdAt, read: read.has(message.id) });

async function messagesFor(db, uid, user, now) {
    const today = indiaDate(now());
    const [messages, reads, listed] = await Promise.all([db.collection('HrMessages').get(), db.collection('HrMessageReads').doc(uid).get(),
        user?.employeeId ? db.collection('Employees').doc(String(user.employeeId)).get() : null]);
    const read = new Set(reads.exists ? reads.data().ids || [] : []);
    // HR keeps departments up to date in the employee directory, so prefer it over the copy made at registration.
    const department = (listed?.exists && listed.data().department) || user?.department || '';
    return messages.docs.map(doc => doc.data()).filter(message => visibleTo(message, { department }, today))
        .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, 20).map(message => forEmployee(message, read));
}

// Sends the message as a phone notification to every registered phone in its audience.
// Data-only and high priority, so the app shows it in its own "Messages from HR" channel even when closed.
async function pushMessage({ db, messaging, apns, message, now }) {
    if (!messaging && !apns) return { sent: 0, failed: 0, phones: 0, unavailable: true };
    const [tokens, directory, users] = await Promise.all([db.collection('PushTokens').get(), db.collection('Employees').get(),
        message.departments.length ? db.collection('Users').get() : null]);
    const employees = new Map(directory.docs.map(doc => doc.data()).filter(item => item.uid).map(item => [item.uid, item]));
    const userDepartments = new Map((users?.docs || []).map(doc => [doc.id, doc.data().department]));
    const wanted = new Set(message.departments.map(item => item.toLowerCase()));
    const targets = tokens.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(device => {
        const employee = employees.get(device.uid);
        if (employee && employee.active === false) return false;
        if (!wanted.size) return true;
        return wanted.has(String(employee?.department || userDepartments.get(device.uid) || '').trim().toLowerCase());
    });
    const label = KIND_LABEL[message.kind] || 'Message';
    const data = { type: 'hr-message', id: message.id, kind: message.kind, title: message.title, body: message.body, date: message.date || '',
        heading: `${label} from HR` };
    const ttl = Math.max(3600000, Math.min(28 * 86400000, Date.parse(`${message.showUntil}T23:59:59+05:30`) - now()));
    let sent = 0, failed = 0;
    const forget = device => db.collection('PushTokens').doc(device.id).delete();
    const iphones = targets.filter(device => device.platform === 'ios');
    if (iphones.length && apns) {
        const expiresAt = Math.floor((now() + ttl) / 1000);
        const results = await apns.send(iphones, { aps: { alert: { title: message.title, subtitle: data.heading, body: message.body }, sound: 'default',
            'thread-id': 'hr-messages' }, type: 'hr-message', id: message.id }, expiresAt);
        results.forEach(result => { if (result?.ok) sent += 1; else failed += 1; });
        await Promise.all(results.map((result, index) => result?.stale ? forget(iphones[index]) : null));
    }
    const androids = messaging ? targets.filter(device => device.platform !== 'ios') : [];
    for (let start = 0; start < androids.length; start += 500) {
        const batch = androids.slice(start, start + 500);
        try {
            const result = await messaging.sendEachForMulticast({ tokens: batch.map(device => device.token), data, android: { priority: 'high', ttl } });
            sent += result.successCount; failed += result.failureCount;
            await Promise.all(result.responses.map((response, index) => !response.success && STALE_TOKEN.has(response.error?.code)
                ? forget(batch[index]) : null));
        } catch (error) {
            failed += batch.length;
            console.error('HR message notification failed:', error.code || error.message);
        }
    }
    const phones = (messaging ? targets.filter(device => device.platform !== 'ios').length : 0) + (apns ? iphones.length : 0);
    return { sent, failed, phones };
}

function registerHrMessages({ app, db, now, protectedRoute, employeeRoute, committee, asyncRoute, limit, messaging, apns }) {
    const messages = () => db.collection('HrMessages');

    app.get('/api/messages', employeeRoute, asyncRoute(async (req, res) => {
        limit(`messages:${req.identity.uid}`, 60);
        res.json({ messages: await messagesFor(db, req.identity.uid, req.user, now) });
    }));

    app.post('/api/messages/read', employeeRoute, asyncRoute(async (req, res) => {
        limit(`messages-read:${req.identity.uid}`, 60);
        const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(id => /^[A-Za-z0-9_-]{1,64}$/.test(id)).slice(0, 50) : [];
        if (!ids.length) throw new HttpError(400, 'Choose the messages you have read.');
        const ref = db.collection('HrMessageReads').doc(req.identity.uid);
        await db.runTransaction(async transaction => {
            const snapshot = await transaction.get(ref);
            const previous = snapshot.exists ? snapshot.data().ids || [] : [];
            transaction.set(ref, { ids: [...new Set([...previous, ...ids])].slice(-MAX_READS), updatedAt: new Date(now()).toISOString() });
        });
        res.json({ read: ids });
    }));

    // Each phone registers its notification token after sign-in; one token belongs to one account.
    app.post('/api/messages/devices', protectedRoute, asyncRoute(async (req, res) => {
        limit(`push-token:${req.identity.uid}`, 20);
        const token = String(req.body?.token || '');
        const platform = req.body?.platform === 'ios' ? 'ios' : 'android';
        if (!TOKEN.test(token) || (platform === 'ios' && !/^[0-9a-f]{64,200}$/.test(token))) throw new HttpError(400, 'This phone could not register for notifications.');
        // iPhone test builds use Apple's sandbox; TestFlight and App Store builds use production.
        const environment = platform === 'ios' && req.body?.environment === 'sandbox' ? 'sandbox' : 'production';
        await db.collection('PushTokens').doc(digest(token)).set({ uid: req.identity.uid, token, platform, ...(platform === 'ios' ? { environment } : {}),
            updatedAt: new Date(now()).toISOString() });
        res.json({ registered: true });
    }));

    app.post('/api/messages/devices/remove', protectedRoute, asyncRoute(async (req, res) => {
        const token = String(req.body?.token || '');
        if (TOKEN.test(token)) {
            const ref = db.collection('PushTokens').doc(digest(token));
            const snapshot = await ref.get();
            if (snapshot.exists && snapshot.data().uid === req.identity.uid) await ref.delete();
        }
        res.json({ removed: true });
    }));

    app.get('/api/messages/admin', protectedRoute, committee, asyncRoute(async (_req, res) => {
        const [sent, reads] = await Promise.all([messages().get(), db.collection('HrMessageReads').get()]);
        const readCount = new Map();
        for (const doc of reads.docs) for (const id of doc.data().ids || []) readCount.set(id, (readCount.get(id) || 0) + 1);
        const list = sent.docs.map(doc => doc.data()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
            .slice(0, 100).map(message => ({ ...message, readCount: readCount.get(message.id) || 0 }));
        res.json({ messages: list, today: indiaDate(now()) });
    }));

    app.post('/api/messages/admin', protectedRoute, committee, asyncRoute(async (req, res) => {
        limit(`messages-send:${req.identity.uid}`, 30);
        const message = readMessage(req.body, indiaDate(now()));
        const ref = messages().doc();
        const record = { id: ref.id, ...message, createdAt: new Date(now()).toISOString(), createdBy: req.email || null,
            createdByName: req.user?.fullName || null, withdrawnAt: null };
        await ref.set(record);
        const push = await pushMessage({ db, messaging, apns, message: record, now }).catch(error => {
            console.error('HR message notification failed:', error.message);
            return { sent: 0, failed: 0, phones: 0, error: true };
        });
        await ref.set({ ...record, push });
        res.status(201).json({ ...record, push });
    }));

    app.delete('/api/messages/admin/:id', protectedRoute, committee, asyncRoute(async (req, res) => {
        const ref = messages().doc(String(req.params.id));
        const snapshot = await ref.get();
        if (!snapshot.exists) throw new HttpError(404, 'This message no longer exists.');
        const record = { ...snapshot.data(), withdrawnAt: new Date(now()).toISOString(), withdrawnBy: req.email || null };
        await ref.set(record);
        res.json(record);
    }));
}

module.exports = { registerHrMessages, messagesFor, readMessage, visibleTo, pushMessage };
