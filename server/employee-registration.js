const { employeeIdValid, findListedEmployee, listedEmployee } = require('./hr-attendance');
const { validAttendancePhoto } = require('./workday-attendance');
const { employeeAuthStatus } = require('./employee-auth-status');
const { bootstrapHr } = require('./hr-bootstrap');
const { importEmployeeEmails } = require('./employee-email-import');
const { HttpError, normalizeEmail } = require('./security');
const { appVersionOf } = require('./app-version');
const data = snapshot => snapshot.exists ? snapshot.data() : null;
const idValid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

function registerEmployeeRoutes({ app, db, auth, config, now, interactiveRoute, committee, asyncRoute, limit }) {
    const applicant = asyncRoute(async (req, res, next) => {
        const match = /^Bearer ([^\s]+)$/.exec(req.headers.authorization || '');
        if (!match) throw new HttpError(401, 'Sign in and verify your work email first.');
        let identity;
        try { identity = await auth.verifyIdToken(match[1], true); } catch { throw new HttpError(401, 'Please sign in again.'); }
        if (!identity.email_verified || !idValid(identity.uid)) throw new HttpError(403, 'Verify your work email first.');
        const email = normalizeEmail(identity.email);
        if (!/^[^\s/@]+@shikshavertex\.in$/.test(email)) throw new HttpError(403, 'Use your verified @shikshavertex.in work email.');
        req.identity = identity; req.email = email; next();
    });
    app.get('/api/registration/status', applicant, asyncRoute(async (req, res) => {
        await bootstrapHr({ identity: req.identity, db, auth, config, now });
        const [allowedSnap, requestSnap] = await Promise.all([db.collection('AllowedEmails').doc(req.email).get(), db.collection('RegistrationRequests').doc(req.identity.uid).get()]);
        const allowed = data(allowedSnap); const request = data(requestSnap);
        const listed = config.workdayAttendance && !(req.identity.committee || allowed?.uid) ? await findListedEmployee(db, req.email) : null;
        const approved = (!config.workdayAttendance || req.identity.committee || allowed?.uid || (listed && (!listed.uid || listed.uid === req.identity.uid))) && allowed?.enabled === true && (!allowed.uid || allowed.uid === req.identity.uid);
        res.json({ approved: Boolean(approved), requireWorkdayProfile: config.workdayAttendance === true, status: approved ? 'approved' : allowed && (!allowed.enabled || (allowed.uid && allowed.uid !== req.identity.uid)) ? 'access-unavailable' : config.workdayAttendance && !listed && !allowed?.uid ? 'not-listed' : request?.status || 'not-requested', requestedName: request?.fullName || '', reason: request?.reason || null });
    }));
    app.post('/api/registration/request', applicant, asyncRoute(async (req, res) => {
        limit(`registration:${req.identity.uid}`, 10);
        const { fullName, employeeId, photo } = req.body;
        const claimedId = typeof employeeId === 'string' ? employeeId.trim().toUpperCase() : '';
        if (config.workdayAttendance && (!employeeIdValid(claimedId) || !validAttendancePhoto(photo))) throw new HttpError(400, 'Enter your roster employee ID and choose a profile photo.');
        if (photo != null && !validAttendancePhoto(photo)) throw new HttpError(400, 'Choose a cropped JPEG profile photo.');
        if (typeof fullName !== 'string' || fullName.trim().length < 2 || fullName.length > 120) throw new HttpError(400, 'Enter your full name as it appears in the employee roster.');
        const ref = db.collection('RegistrationRequests').doc(req.identity.uid);
        let status;
        await db.runTransaction(async transaction => {
            const [allowedSnap, existingSnap] = await Promise.all([transaction.get(db.collection('AllowedEmails').doc(req.email)), transaction.get(ref)]);
            const allowed = data(allowedSnap); const existing = data(existingSnap);
            if (allowed && (allowed.enabled !== true || (allowed.uid && allowed.uid !== req.identity.uid))) throw new HttpError(403, 'Account access needs HR recovery. A new request cannot undo a revocation.');
            if (config.workdayAttendance && !allowed?.uid) {
                const employee = await findListedEmployee(db, req.email, transaction);
                if (!employee || employee.employeeId !== claimedId || (employee.uid && employee.uid !== req.identity.uid)) throw new HttpError(403, 'Your verified email and employee ID must match an active employee in the HR directory.');
            }
            if (allowed?.enabled) { status = 'approved'; return; }
            if (existing) {
                if (existing.email !== req.email) throw new HttpError(403, 'Email changes need HR assistance.');
                status = existing.status; return;
            }
            status = 'pending';
            transaction.create(ref, { uid: req.identity.uid, email: req.email, fullName: fullName.trim(), status, requestedAt: new Date(now()).toISOString(), emailVerified: true, ...(config.workdayAttendance ? { claimedEmployeeId: claimedId } : {}), ...(photo ? { attendancePhoto: photo } : {}) });
        });
        res.json({ status });
    }));
    app.get('/api/employees', ...interactiveRoute, committee, asyncRoute(async (req, res) => {
        const snapshot = await db.collection('Employees').get();
        const employees = snapshot.docs.map(doc => ({ employeeId: doc.id, ...doc.data() }));
        const statuses = await employeeAuthStatus(employees, auth);
        const users = new Map((await db.collection('Users').get()).docs.map(doc => [doc.id, doc.data()]));
        res.json(employees.map(employee => ({ ...employee, authStatus: statuses.get(employee.employeeId), appVersion: employee.uid ? appVersionOf(users.get(employee.uid)) : null })).sort((a, b) => a.fullName.localeCompare(b.fullName)));
    }));
    app.get('/api/registration-requests', ...interactiveRoute, committee, asyncRoute(async (req, res) => {
        const snapshot = await db.collection('RegistrationRequests').where('status', '==', 'pending').get();
        res.json(snapshot.docs.map(doc => { const { attendancePhoto, ...request } = doc.data(); return { id: doc.id, ...request }; }));
    }));
    app.post('/api/employees/registration-emails', ...interactiveRoute, committee, asyncRoute(async (req, res) => {
        limit(`employee-email-import:${req.identity.uid}`, 10);
        res.json(await importEmployeeEmails({ db, body: req.body, actor: req.identity.uid, now }));
    }));
    app.post('/api/registration-requests/:uid/approve', ...interactiveRoute, committee, asyncRoute(async (req, res) => {
        const uid = req.params.uid; const employeeId = req.body.employeeId;
        if (!idValid(uid) || !employeeIdValid(employeeId)) throw new HttpError(400, 'Select a valid employee profile.');
        const ref = db.collection('RegistrationRequests').doc(uid);
        await db.runTransaction(async transaction => {
            const request = data(await transaction.get(ref));
            if (!request || request.status !== 'pending') throw new HttpError(409, 'This request is no longer pending.');
            if (request.claimedEmployeeId && request.claimedEmployeeId !== employeeId) throw new HttpError(409, 'The selected roster profile does not match the employee ID submitted with this request.');
            const employeeRef = db.collection('Employees').doc(employeeId);
            const emailRef = db.collection('AllowedEmails').doc(request.email);
            const userRef = db.collection('Users').doc(uid);
            const [employeeSnap, allowedSnap, userSnap] = await Promise.all([transaction.get(employeeRef), transaction.get(emailRef), transaction.get(userRef)]);
            const employee = data(employeeSnap); const allowed = data(allowedSnap); const user = data(userSnap);
            if (!employee || employee.active !== true) throw new HttpError(400, 'Choose an active employee from the directory.');
            if (config.workdayAttendance && !listedEmployee(employee, request.email)) throw new HttpError(409, 'Add this email to the active employee profile before approval.');
            if (employee.registrationEmail && employee.registrationEmail !== request.email) throw new HttpError(409, 'This email does not match the official registration email for the selected employee. HR must review the identity.');
            if ((employee.uid && employee.uid !== uid) || (employee.email && employee.email !== request.email) || (user?.employeeId && user.employeeId !== employeeId)) throw new HttpError(409, 'Employee identity is already linked. Verify the person before changing any binding.');
            if (allowed && (allowed.enabled !== true || (allowed.uid && allowed.uid !== uid))) throw new HttpError(409, 'Existing email access requires a separate recovery review.');
            const timestamp = new Date(now()).toISOString();
            transaction.set(emailRef, { email: request.email, uid, employeeId, enabled: true, approvedBy: req.identity.uid, approvedAt: timestamp }, { merge: true });
            transaction.set(employeeRef, { uid, email: request.email, ...(request.attendancePhoto ? { attendancePhoto: request.attendancePhoto } : {}) }, { merge: true });
            transaction.set(userRef, { uid, email: request.email, employeeId, fullName: employee.fullName, designation: employee.designation, department: employee.department, team: employee.team, ...(request.attendancePhoto ? { attendancePhoto: request.attendancePhoto } : {}), ...(!user ? { createdAt: timestamp } : {}) }, { merge: true });
            transaction.set(ref, { status: 'approved', attendancePhoto: null, employeeId, reviewedBy: req.identity.uid, reviewedAt: timestamp }, { merge: true });
        });
        res.json({ approved: true });
    }));
    app.post('/api/registration-requests/:uid/reject', ...interactiveRoute, committee, asyncRoute(async (req, res) => {
        const { uid } = req.params; const { reason } = req.body;
        if (!idValid(uid) || typeof reason !== 'string' || reason.trim().length < 5 || reason.length > 300) throw new HttpError(400, 'A rejection reason of 5–300 characters is required.');
        const ref = db.collection('RegistrationRequests').doc(uid);
        await db.runTransaction(async transaction => {
            const request = data(await transaction.get(ref));
            if (!request || request.status !== 'pending') throw new HttpError(409, 'This request is no longer pending.');
            transaction.set(ref, { status: 'rejected', reason: reason.trim(), reviewedBy: req.identity.uid, reviewedAt: new Date(now()).toISOString() }, { merge: true });
        });
        res.json({ rejected: true });
    }));
}
module.exports = { registerEmployeeRoutes };
