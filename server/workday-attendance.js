const { cellRef, markMonthChanged, monthRef, scheduleOf } = require('./attendance-register');
const { messagesFor } = require('./hr-messages');
const { HttpError, checkLocation, attendanceVenue, digest, distanceMeters, indiaDate, safeEqual } = require('./security');
const { normalizeIp } = require('./wifi-attendance');
const { readAttendanceProof } = require('./biometrics');

const clock = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const dateKey = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const secretPattern = /^[0-9a-f]{64}$/;
const bssidPattern = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const data = snapshot => snapshot.exists ? snapshot.data() : null;
const officeTime = ms => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
const atTime = (day, time) => Date.parse(`${day}T${time}:00+05:30`);
const iso = ms => new Date(ms).toISOString();
const eventId = day => `workday-${day}`;
const recordId = (uid, day) => digest(`${eventId(day)}:${uid}`);
const validAttendancePhoto = photo => typeof photo === 'string' && photo.length <= 270000 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(photo);
const maxEvidenceAge = 5 * 60 * 1000;
const requiresOfficeWifi = office => office?.requireWifi !== false;

function checkInScope({ date, attemptId, location, wifi }) {
    return `workday:${digest(JSON.stringify([date, attemptId, location.latitude, location.longitude,
        location.accuracyMeters, location.capturedAt, wifi?.transport, wifi?.bssid, wifi?.observedAt]))}`;
}

function validateAttempt({ kind, date, attemptId }) {
    if (!['in', 'out'].includes(kind) || !dateKey(date) || typeof attemptId !== 'string' || !idPattern.test(attemptId)) {
        throw new HttpError(400, 'Refresh the workday and try again.');
    }
}

function defaults(config) {
    return {
        shiftStart: '11:00', shiftEnd: '20:00', holidays: [], workDays: [1, 2, 3, 4, 5, 6],
        offices: config.venue.configured ? [{ id: 'main', name: 'Bengaluru office', latitude: config.venue.latitude,
            longitude: config.venue.longitude, radiusMeters: config.venue.radiusMeters, maxAccuracyMeters: config.venue.maxAccuracyMeters,
            requireWifi: true, bssids: config.wifi.allowedBssids || [], allowedIps: config.wifi.allowedIps || [] }] : [],
        absenceFrom: null,
    };
}

function validatePolicy(body, current, now) {
    const { shiftStart, shiftEnd, holidays, offices, workDays } = body;
    if (!clock(shiftStart) || !clock(shiftEnd) || shiftStart >= shiftEnd ||
        !Array.isArray(holidays) || holidays.length > 366 || !holidays.every(dateKey) ||
        !Array.isArray(workDays) || !workDays.length || workDays.some(day => !Number.isInteger(day) || day < 0 || day > 6) ||
        !Array.isArray(offices) || offices.length < 1 || offices.length > 20) {
        throw new HttpError(400, 'Provide valid shift hours, workdays, holiday dates and at least one office.');
    }
    const ids = new Set(), accessPoints = new Set();
    const verifiedOffices = offices.map(office => {
        const { id, name, latitude, longitude, radiusMeters, maxAccuracyMeters, bssids = [], allowedIps = [] } = office || {};
        const previous = current.offices.find(site => site.id === id);
        const requireWifi = office?.requireWifi === undefined ? requiresOfficeWifi(previous) : office.requireWifi;
        if (typeof id !== 'string' || !idPattern.test(id) || ids.has(id) || typeof name !== 'string' || !name.trim() || name.length > 120 ||
            ![latitude, longitude, radiusMeters, maxAccuracyMeters].every(Number.isFinite) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 ||
            radiusMeters < 10 || radiusMeters > 500 || maxAccuracyMeters < 1 || maxAccuracyMeters > 50 ||
            typeof requireWifi !== 'boolean' || !Array.isArray(bssids) || bssids.length > 50 ||
            !Array.isArray(allowedIps) || allowedIps.length > 40 || allowedIps.some(ip => !normalizeIp(ip))) {
            throw new HttpError(400, 'Each office needs a unique ID, name, valid geofence and Wi-Fi setting.');
        }
        if (requireWifi && !bssids.length) {
            throw new HttpError(400, `Add an approved BSSID for ${name.trim()} or turn off its Wi-Fi requirement.`);
        }
        ids.add(id);
        const approved = bssids.map(value => {
            const bssid = typeof value === 'string' ? value.trim().toLowerCase() : '';
            if (!bssidPattern.test(bssid) || ['00:00:00:00:00:00', '02:00:00:00:00:00', 'ff:ff:ff:ff:ff:ff'].includes(bssid) || accessPoints.has(bssid)) {
                throw new HttpError(400, 'Enter unique, valid router BSSIDs for each office.');
            }
            accessPoints.add(bssid);
            return bssid;
        });
        return { id, name: name.trim(), latitude, longitude, radiusMeters, maxAccuracyMeters, requireWifi, bssids: approved, allowedIps: allowedIps.map(normalizeIp) };
    });
    return { shiftStart, shiftEnd, holidays: [...new Set(holidays)], workDays: [...new Set(workDays)], offices: verifiedOffices, absenceFrom: current.absenceFrom || indiaDate(now()) };
}

function durationSeconds(checkIn, checkOut) {
    const elapsed = Date.parse(checkOut) - Date.parse(checkIn);
    return Number.isFinite(elapsed) && elapsed >= 0 ? Math.floor(elapsed / 1000) : null;
}

function locateOffice(location, offices, time) {
    if (!offices.length) throw new HttpError(503, 'HR must configure an office geofence before attendance can be marked.');
    const { latitude, longitude, capturedAt } = location || {};
    if (Number.isFinite(capturedAt) && (time - capturedAt > maxEvidenceAge || capturedAt > time + 5000)) {
        throw new HttpError(409, 'Your saved location check expired. Check your location again.');
    }
    const nearest = [...offices];
    if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
        const distance = office => distanceMeters(latitude, longitude, office.latitude, office.longitude);
        nearest.sort((a, b) => distance(a) - distance(b));
    }
    let closestError;
    for (const office of nearest) {
        try {
            return { office, fix: checkLocation(location, attendanceVenue({ ...office, configured: true }), time, maxEvidenceAge) };
        } catch (error) {
            if (!(error instanceof HttpError)) throw error;
            closestError ??= error;
        }
    }
    throw closestError;
}

function verifyOfficeWifi(wifi, office, capturedAt, time, ip) {
    const bssid = typeof wifi?.bssid === 'string' ? wifi.bssid.toLowerCase() : '';
    const matched = wifi?.transport === 'wifi' && office.bssids.includes(bssid);
    const fresh = Number.isFinite(wifi?.observedAt) && Math.abs(wifi.observedAt - capturedAt) <= 30000 &&
        time - wifi.observedAt <= maxEvidenceAge && wifi.observedAt <= time + 5000;
    if (office.requireWifi) {
        // A settings problem, not an outage: 409 keeps the app from showing "Connecting to the server".
        if (!office.bssids.length) throw new HttpError(409, 'Office Wi-Fi is required, but HR has not added the office Wi-Fi yet. Ask HR to add it in Settings.');
        if (!matched || (office.allowedIps?.length && !office.allowedIps.includes(normalizeIp(ip)))) {
            throw new HttpError(403, "You're not connected to the office Wi-Fi.");
        }
        if (!fresh) throw new HttpError(409, 'The office Wi-Fi check expired. Verify your location and Wi-Fi again.');
    }
    return matched && fresh ? { bssid, verification: 'approved-bssid' } : null;
}

function workdayVerification(log) {
    const label = wifi => wifi?.verification === 'approved-bssid' ? 'Verified via Location + Wi-Fi' : 'Verified via Location';
    return {
        checkInVerification: log.workDate && log.locationVerified === true ? label(log.wifi) : null,
        checkOutVerification: log.checkoutVerifiedAt && log.checkoutVerifiedAt === log.departureTime ? label(log.checkoutWifi) : null,
    };
}

function publicRecord(log, status) {
    if (!log && !status) return null;
    log ??= {};
    const departureTime = log.departureTime || null;
    return { checkIn: log.timestamp || null, checkOut: departureTime, signedInAt: log.signedInAt || null,
        workedSeconds: log.workedSeconds ?? durationSeconds(log.timestamp, departureTime),
        status: status || log.dayStatus || (log.halfDayLeave ? 'Leave' : 'Present'), halfDayLeave: log.halfDayLeave || null,
        office: log.officeName || null, ...workdayVerification(log) };
}

function registerProfilePhotoRoutes({ app, db, config, now, employeeRoute, asyncRoute, limit }) {
    app.get('/api/workday/photo', ...employeeRoute, asyncRoute(async (req, res) => {
        const user = await db.collection('Users').doc(req.identity.uid).get();
        res.json({ photo: data(user)?.attendancePhoto || null, configured: data(user)?.attendancePhoto !== undefined });
    }));
    app.put('/api/workday/photo', ...employeeRoute, asyncRoute(async (req, res) => {
        limit(`workday-photo:${req.identity.uid}`, 5);
        const { photo } = req.body;
        if (photo !== null && !validAttendancePhoto(photo)) {
            throw new HttpError(400, 'Upload a cropped JPEG profile photo.');
        }
        const employeeId = req.user.employeeId;
        const date = indiaDate(now());
        await db.runTransaction(async tx => {
            const employee = employeeId ? await tx.get(db.collection('Employees').doc(employeeId)) : null;
            tx.set(db.collection('Users').doc(req.identity.uid), { attendancePhoto: photo }, { merge: true });
            if (employee?.exists && employee.data().uid === req.identity.uid) {
                tx.set(employee.ref, { attendancePhoto: photo }, { merge: true });
            }
            if (config.workdayAttendance) markMonthChanged(tx, db, date);
        });
        res.json({ success: true });
    }));
}

function registerWorkdayRoutes({ app, db, config, now, interactiveRoute, committee, asyncRoute, limit }) {
    const route = [...interactiveRoute];
    const hr = [...route, committee];
    const settingsRef = db.collection('System').doc('workday-attendance');
    const phoneRef = uid => db.collection('AttendancePhones').doc(uid);
    const logRef = (uid, date) => db.collection('AttendanceLogs').doc(recordId(uid, date));
    function policyFrom(snapshot) {
        const policy = data(snapshot) || defaults(config);
        return { ...policy, offices: policy.offices.map(office => ({ ...office, requireWifi: requiresOfficeWifi(office) })) };
    }
    const settings = async () => policyFrom(await settingsRef.get());
    const auditRef = () => db.collection('AttendanceAudit').doc();
    const phoneDigest = req => {
        const credential = req.get('X-Attendance-Phone');
        if (typeof credential !== 'string' || !secretPattern.test(credential)) throw new HttpError(403, 'Use your registered attendance phone.');
        return digest(credential);
    };
    function assertPhone(phone, hash) {
        if (!phone || !safeEqual(phone.hash, hash)) throw new HttpError(403, 'This account uses another attendance phone. Ask HR to reset the binding.');
    }
    function audit(req, action, fields) {
        return { action, operatorUid: req.identity.uid, operatorEmail: req.email, updatedAt: iso(now()), ...fields };
    }
    async function rejectIntegritySignal(req, hash) {
        const signal = req.body.location?.mocked === true ? 'mock-location' : req.body.modifiedDevice === true ? 'modified-device' : null;
        if (!signal) return;
        assertPhone(data(await phoneRef(req.identity.uid).get()), hash);
        await db.collection('AttendanceIntegrity').doc().create(audit(req, 'device-integrity', { uid: req.identity.uid, signal }));
        throw new HttpError(403, 'A device integrity check failed. Attendance was blocked.');
    }
    app.post('/api/workday/phone', ...route, asyncRoute(async (req, res) => {
        limit(`workday-phone:${req.identity.uid}`, 15);
        const hash = phoneDigest(req);
        const ref = phoneRef(req.identity.uid);
        await db.runTransaction(async tx => {
            const existing = data(await tx.get(ref));
            if (existing?.hash) return assertPhone(existing, hash);
            if (existing?.revokedHashes?.includes(hash)) throw new HttpError(403, 'This attendance phone was reset by HR. Register the replacement phone.');
            tx.set(ref, { hash, registeredAt: iso(now()) }, { merge: true });
        });
        res.json({ registered: true });
    }));
    app.post('/api/workday/admin/reset-phone', ...hr, asyncRoute(async (req, res) => {
        const { uid } = req.body;
        if (typeof uid !== 'string' || !idPattern.test(uid)) throw new HttpError(400, 'Choose a registered employee.');
        const ref = phoneRef(uid), entry = auditRef();
        await db.runTransaction(async tx => {
            const phone = data(await tx.get(ref));
            if (!phone?.hash) throw new HttpError(404, 'This employee has no registered attendance phone.');
            tx.set(ref, { hash: null, revokedHashes: [...(phone.revokedHashes || []), phone.hash], resetAt: iso(now()) });
            tx.create(entry, audit(req, 'phone-reset', { uid }));
        });
        res.json({ success: true });
    }));
    app.get('/api/workday/today', ...route, asyncRoute(async (req, res) => {
        app.locals.attendanceRegister?.onOpen();
        const time = now(), date = indiaDate(time), uid = req.identity.uid;
        const employeeId = req.user.employeeId;
        const [policy, record, user, override] = await Promise.all([
            settings(), logRef(uid, date).get(), db.collection('Users').doc(uid).get(),
            employeeId ? cellRef(db, employeeId, date).get() : null,
        ]);
        // HR messages ride along with today's status, so every app shows them without extra requests.
        const messages = await messagesFor(db, uid, { ...req.user, ...data(user) }, now).catch(() => []);
        res.json({ date, serverTime: time, record: publicRecord(data(record), override?.data()?.status), photo: data(user)?.attendancePhoto || null,
            messages, shiftStart: policy.shiftStart, shiftEnd: policy.shiftEnd, holiday: policy.holidays.includes(date),
            offices: policy.offices.map(({ allowedIps, ...office }) => attendanceVenue(office)) });
    }));
    app.post('/api/workday/integrity', ...route, asyncRoute(async (req, res) => {
        limit(`workday-integrity:${req.identity.uid}`, 8);
        const hash = phoneDigest(req);
        assertPhone(data(await phoneRef(req.identity.uid).get()), hash);
        const { signal } = req.body;
        if (!['mock-location', 'modified-device'].includes(signal)) throw new HttpError(400, 'Unknown device signal.');
        await db.collection('AttendanceIntegrity').doc().create(audit(req, 'device-integrity', { uid: req.identity.uid, signal }));
        res.json({ success: true });
    }));
    app.post('/api/workday/mark', ...route, asyncRoute(async (req, res) => {
        const uid = req.identity.uid;
        limit(`workday-mark:${uid}`, 15);
        const hash = phoneDigest(req);
        const { kind, date, attemptId, confirmedEarly, wifi, location } = req.body;
        validateAttempt(req.body);
        await rejectIntegritySignal(req, hash);
        const ref = logRef(uid, date), event = db.collection('Events').doc(eventId(date));
        const result = await db.runTransaction(async tx => {
            const [phone, record, schedule, existingEvent, approved, employee, override] = await Promise.all([
                tx.get(phoneRef(uid)), tx.get(ref), tx.get(settingsRef), tx.get(event), tx.get(db.collection('AllowedEmails').doc(req.email)),
                req.user.employeeId ? tx.get(db.collection('Employees').doc(req.user.employeeId)) : null,
                req.user.employeeId ? tx.get(cellRef(db, req.user.employeeId, date)) : null,
            ]);
            assertPhone(data(phone), hash);
            if (approved.data()?.enabled !== true || approved.data()?.uid !== uid) throw new HttpError(403, 'Your attendance access has been revoked.');
            if (employee?.exists && employee.data().active !== true) throw new HttpError(403, 'This employee is inactive. Contact HR.');
            const status = override?.data()?.status;
            const existing = data(record);
            if (kind === 'in' && status === 'Leave' && !existing?.timestamp) throw new HttpError(409, 'HR has recorded leave for this day.');
            if (existing?.[kind === 'in' ? 'checkInAttemptId' : 'checkOutAttemptId'] === attemptId) return publicRecord(existing, status);
            const time = now();
            if (date !== indiaDate(time)) throw new HttpError(409, 'This attempt is for a previous day. Send a correction request to HR.');
            if (existing && kind === 'in') return publicRecord(existing, status);
            if (kind === 'out' && !existing?.timestamp) throw new HttpError(409, 'Mark check-in before checking out.');
            if (kind === 'out' && existing.departureTime) return publicRecord(existing, status);
            const policy = policyFrom(schedule);
            if (kind === 'out' && officeTime(time) >= '11:00' && officeTime(time) < '20:00' && confirmedEarly !== true) {
                const error = new HttpError(409, 'Confirm early check-out to continue.');
                error.publicCode = 'EARLY_CHECK_OUT';
                throw error;
            }
            const { office, fix } = locateOffice(location, policy.offices, time);
            const wifiProof = verifyOfficeWifi(wifi, office, location.capturedAt, time, req.ip);
            if (kind === 'out') {
                const departureTime = iso(time);
                const update = { departureTime, workedSeconds: durationSeconds(existing.timestamp, departureTime), checkOutAttemptId: attemptId,
                    checkoutOfficeId: office.id, checkoutDistanceMeters: fix.distanceMeters, checkoutVerifiedAt: departureTime, checkoutWifi: wifiProof };
                tx.update(ref, update);
                markMonthChanged(tx, db, date);
                return publicRecord({ ...existing, ...update }, status);
            }
            const proof = await readAttendanceProof(tx, req, checkInScope(req.body), db, config, time);
            const authTime = req.identity.auth_time;
            if (!Number.isSafeInteger(authTime) || authTime <= 0 || authTime > time / 1000 + 5) throw new HttpError(401, 'Sign in again to confirm your sign-in time.');
            const next = { eventId: event.id, uid, email: req.email, ...(req.user.employeeId ? { employeeId: req.user.employeeId } : {}), fullName: req.user.fullName || req.identity.name || null,
                timestamp: iso(time), signedInAt: iso(authTime * 1000), workDate: date, method: 'self', attendanceMode: 'onsite', locationVerified: true,
                officeId: office.id, officeName: office.name, distanceMeters: fix.distanceMeters,
                ...(wifiProof ? { wifi: wifiProof } : {}), ...(proof ? { verification: proof.evidence } : {}),
                dayStatus: time > atTime(date, employee?.data()?.shiftStart || policy.shiftStart) ? 'Late' : 'Present', checkInAttemptId: attemptId };
            if (!existingEvent.exists) tx.create(event, { date, title: 'Daily attendance', checkInOpen: false, isMandatory: true });
            if (proof) tx.set(proof.ref, { used: true, usedAt: iso(time) }, { merge: true });
            tx.create(ref, next);
            markMonthChanged(tx, db, date);
            return publicRecord(next, status);
        });
        res.json({ record: result, serverTime: now() });
    }));
    app.get('/api/workday/history', ...route, asyncRoute(async (req, res) => {
        const { month } = req.query;
        if (typeof month !== 'string' || !dateKey(`${month}-01`) || month > indiaDate(now()).slice(0, 7)) throw new HttpError(400, 'Choose a valid month up through the current month.');
        const uid = req.identity.uid;
        const [snapshot, policy, user] = await Promise.all([db.collection('AttendanceLogs').where('uid', '==', uid).get(), settings(), db.collection('Users').doc(uid).get()]);
        const today = indiaDate(now());
        const created = Date.parse(data(user)?.createdAt);
        const start = policy.absenceFrom && Number.isFinite(created) ? [policy.absenceFrom, indiaDate(created)].sort()[1] : null;
        const byDate = new Map();
        for (const doc of snapshot.docs) {
            const log = doc.data();
            const timestamp = Date.parse(log.timestamp);
            const day = log.workDate || (Number.isFinite(timestamp) && indiaDate(timestamp));
            if (!day || !day.startsWith(`${month}-`)) continue;
            const prior = byDate.get(day);
            if (!prior || log.workDate || (!prior.workDate && timestamp < Date.parse(prior.timestamp))) byDate.set(day, log);
        }
        const overrides = req.user.employeeId ? await monthRef(db, month).collection('Overrides').where('employeeId', '==', req.user.employeeId).get() : null;
        const statusByDate = new Map(overrides?.docs.map(doc => [doc.data().date, doc.data().status]));
        const days = [];
        for (let date = Date.parse(`${month}-01`); iso(date).startsWith(month); date += 86400000) {
            const day = iso(date).slice(0, 10);
            if (day > today) break;
            const holiday = policy.holidays.includes(day) || !policy.workDays.includes(new Date(date).getUTCDay());
            const actual = publicRecord(byDate.get(day));
            days.push({ date: day, ...(actual || { checkIn: null, checkOut: null, workedSeconds: null, status: holiday ? 'Holiday' : start && day >= start && day < today ? 'Absent' : 'Unrecorded' }), ...(statusByDate.has(day) ? { status: statusByDate.get(day) } : {}) });
        }
        const checkIns = days.filter(day => Number.isFinite(Date.parse(day.checkIn))).map(day => {
            const minutes = officeTime(Date.parse(day.checkIn)).split(':').map(Number);
            return minutes[0] * 60 + minutes[1];
        });
        const avg = checkIns.length ? Math.round(checkIns.reduce((sum, value) => sum + value, 0) / checkIns.length) : null;
        const hasAttendanceData = days.some(day => byDate.has(day.date) || statusByDate.has(day.date));
        res.json({ month, days, hasAttendanceData, summary: {
            present: days.filter(day => ['Present', 'Late'].includes(day.status)).length, late: days.filter(day => day.status === 'Late').length,
            absent: days.filter(day => day.status === 'Absent').length,
            averageCheckIn: avg === null ? null : `${String(Math.floor(avg / 60)).padStart(2, '0')}:${String(avg % 60).padStart(2, '0')}`,
        } });
    }));
    app.post('/api/workday/corrections', ...route, asyncRoute(async (req, res) => {
        const { date, reason } = req.body;
        if (!dateKey(date) || date > indiaDate(now()) || typeof reason !== 'string' || reason.trim().length < 5 || reason.length > 500) {
            throw new HttpError(400, 'Choose an attendance date and explain the correction in 5–500 characters.');
        }
        const uid = req.identity.uid;
        limit(`workday-correction:${uid}`, 10);
        const ref = db.collection('AttendanceCorrections').doc(digest(`${uid}:${date}`));
        await db.runTransaction(async tx => {
            if (data(await tx.get(ref))?.status === 'pending') throw new HttpError(409, 'A correction for this date is already with HR.');
            tx.set(ref, { uid, date, fullName: req.user.fullName, email: req.email, reason: reason.trim(), status: 'pending', requestedAt: iso(now()) });
        });
        res.status(201).json({ status: 'pending' });
    }));
    app.get('/api/workday/admin', ...hr, asyncRoute(async (req, res) => {
        const [policy, corrections, flags] = await Promise.all([
            settings(), db.collection('AttendanceCorrections').where('status', '==', 'pending').limit(100).get(),
            db.collection('AttendanceIntegrity').orderBy('updatedAt', 'desc').limit(50).get(),
        ]);
        res.json({ policy, corrections: corrections.docs.map(doc => ({ id: doc.id, ...doc.data() })), integrity: flags.docs.map(doc => doc.data()) });
    }));
    app.put('/api/workday/admin/policy', ...hr, asyncRoute(async (req, res) => {
        const entry = auditRef();
        const policy = await db.runTransaction(async tx => {
            const current = data(await tx.get(settingsRef)) || defaults(config);
            const next = validatePolicy(req.body, current, now);
            tx.set(settingsRef, next);
            markMonthChanged(tx, db, indiaDate(now()), { schedule: scheduleOf(next) });
            tx.create(entry, audit(req, 'workday-policy', { before: current, after: next }));
            return next;
        });
        res.json({ policy });
    }));
    app.patch('/api/workday/admin/corrections/:id', ...hr, asyncRoute(async (req, res) => {
        const { resolution, checkIn, checkOut } = req.body;
        if (!secretPattern.test(req.params.id) || !['approve', 'reject', 'leave'].includes(resolution)) throw new HttpError(400, 'Choose a pending correction and a decision.');
        const request = db.collection('AttendanceCorrections').doc(req.params.id), entry = auditRef();
        await db.runTransaction(async tx => {
            const correction = data(await tx.get(request));
            if (correction?.status !== 'pending') throw new HttpError(409, 'This request has already been resolved.');
            const { uid, date } = correction;
            const ref = logRef(uid, date), event = db.collection('Events').doc(eventId(date));
            const [record, savedEvent, policy, employeeUser] = await Promise.all([tx.get(ref), tx.get(event), tx.get(settingsRef), tx.get(db.collection('Users').doc(uid))]);
            const employeeId = data(employeeUser)?.employeeId;
            const employee = employeeId ? data(await tx.get(db.collection('Employees').doc(employeeId))) : null;
            const overrideRef = employeeId ? cellRef(db, employeeId, date) : null;
            const override = overrideRef ? data(await tx.get(overrideRef)) : null;
            const before = data(record);
            let after = before;
            if (resolution !== 'reject') {
                const leave = resolution === 'leave';
                if (!leave && (!clock(checkIn) || (checkOut && (!clock(checkOut) || checkOut < checkIn)) || atTime(date, checkIn) > now() || (checkOut && atTime(date, checkOut) > now()))) {
                    throw new HttpError(400, 'Enter valid India times. Check-out follows check-in and neither can be in the future.');
                }
                const timestamp = leave ? before?.timestamp || null : iso(atTime(date, checkIn));
                after = { eventId: event.id, uid, email: correction.email, fullName: correction.fullName, workDate: date,
                    timestamp, departureTime: leave ? before?.departureTime || null : checkOut ? iso(atTime(date, checkOut)) : null,
                    dayStatus: leave ? 'Leave' : checkIn > (employee?.shiftStart || policy.data()?.shiftStart || defaults(config).shiftStart) ? 'Late' : 'Present',
                    method: 'committee', locationVerified: false, hrUpdatedAt: iso(now()), hrEditedBy: req.user.fullName || req.email, hrEditNote: correction.reason,
                    ...(employeeId ? { employeeId } : {}) };
                after.workedSeconds = durationSeconds(after.timestamp, after.departureTime);
                if (!savedEvent.exists) tx.create(event, { date, title: 'Daily attendance', checkInOpen: false, isMandatory: true });
                // Retain any original verified time independently of the approved correction.
                tx.set(ref, { ...after, originalCheckIn: before?.originalCheckIn || before?.timestamp || null, halfDayLeave: null }, { merge: true });
                if (override) tx.delete(overrideRef);
                markMonthChanged(tx, db, date);
            }
            tx.update(request, { status: resolution === 'reject' ? 'rejected' : 'approved', resolution, resolvedAt: iso(now()), resolvedBy: req.identity.uid });
            tx.create(entry, audit(req, 'attendance-correction', { uid, date, reason: correction.reason, before: publicRecord(before), after: publicRecord(after), previousRegisterOverride: override }));
        });
        res.json({ success: true });
    }));
    return async req => {
        validateAttempt(req.body);
        const { kind, date, location, wifi } = req.body;
        if (kind !== 'in' || date !== indiaDate(now())) throw new HttpError(409, 'Refresh today’s attendance before checking in.');
        const hash = phoneDigest(req);
        const [phone, policy] = await Promise.all([phoneRef(req.identity.uid).get(), settings()]);
        assertPhone(data(phone), hash);
        await rejectIntegritySignal(req, hash);
        const time = now();
        const { office } = locateOffice(location, policy.offices, time);
        verifyOfficeWifi(wifi, office, location.capturedAt, time, req.ip);
        return checkInScope(req.body);
    };
}

module.exports = { registerWorkdayRoutes, registerProfilePhotoRoutes, validAttendancePhoto, durationSeconds, workdayVerification, defaults, verifyOfficeWifi };
