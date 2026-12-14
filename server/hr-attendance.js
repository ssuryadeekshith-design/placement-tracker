const multer = require('multer');
const xlsx = require('xlsx');
const ExcelJS = require('exceljs');
const { HttpError, indiaDate, normalizeEmail } = require('./security');
const { defaults, validAttendancePhoto } = require('./workday-attendance');
const liveAttendanceEmails = new Set([
    'hr@shikshavertex.in', 'hr_abhimanyu@shikshavertex.in', 'hr_kowshik@shikshavertex.in', 'surya_deekshith@shikshavertex.in',
]);
const canViewLiveAttendance = (identity, email) => identity.committee === true && liveAttendanceEmails.has(email);
const { registerWorkbook } = require('./register-workbook');
const {
    createAttendanceRegister, dateValid, monthOf, stepMonth, cellRef, monthRef, markMonthChanged,
    logQuery, employeeImage, readCell, calendarStatus, scheduleOf, totalsFor, editable, titleOf,
} = require('./attendance-register');

const data = snapshot => snapshot.exists ? snapshot.data() : null;
const employeeIdValid = id => typeof id === 'string' && /^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(id);
const companyEmail = email => {
    const [mailbox, domain, extra] = email.split('@');
    return domain === 'shikshavertex.in' && !extra && mailbox.length <= 64 &&
        /^[a-z0-9!#$%&'*+_=`{|}~^?+-]+(?:\.[a-z0-9!#$%&'*+_=`{|}~^?+-]+)*$/.test(mailbox);
};
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0, parts: 2 } }).single('file');
const headers = ['employee id', 'name', 'email', 'department', 'designation', 'shift start'];
const clock = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function listedEmployee(employee, email) {
    return employee?.active === true && normalizeEmail(employee.registrationEmail || employee.email) === email;
}

async function findListedEmployee(db, email, reader = { get: ref => ref.get() }) {
    const [official, bound] = await Promise.all(['registrationEmail', 'email'].map(field =>
        reader.get(db.collection('Employees').where(field, '==', email))));
    const matches = new Map([...official.docs, ...bound.docs].filter(doc => listedEmployee(doc.data(), email)).map(doc => [doc.id, doc.data()]));
    if (matches.size !== 1) return null;
    const [[employeeId, employee]] = matches;
    return { ...employee, employeeId };
}

function localClock(value) {
    if (typeof value === 'number' && value >= 0 && value < 1) {
        const minutes = Math.round(value * 1440) % 1440;
        return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    }
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(11, 16);
    if (typeof value !== 'string') return value;
    const match = /^(\d{1,2}):(\d{2})(?::00)?\s*(AM|PM)?$/i.exec(value.trim());
    if (!match) return value;
    let hour = Number(match[1]);
    if (match[3]) {
        if (hour < 1 || hour > 12) return value;
        hour = hour % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0);
    }
    return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

async function importRows(file) {
    if (!file) throw new HttpError(400, 'Choose a CSV or Excel (.xlsx) file.');
    let rows;
    try {
        if (/\.csv$/i.test(file.originalname)) {
            const csv = file.buffer.toString('utf8').replace(/^\uFEFF/, '');
            if (csv.includes('\0')) throw new Error('Invalid CSV');
            const book = xlsx.read(csv, { type: 'string', raw: true, sheetRows: 102, sheets: 0, PRN: false });
            rows = xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, blankrows: false });
        } else if (/\.xlsx$/i.test(file.originalname)) {
            const book = new ExcelJS.Workbook();
            await book.xlsx.load(file.buffer);
            rows = [];
            book.worksheets[0]?.eachRow((row, index) => {
                if (rows.length < 102) rows.push({ index, values: row.values.slice(1, 51) });
            });
            rows = rows.map(row => row.values);
        } else throw new HttpError(400, 'Choose a CSV or Excel (.xlsx) file.');
    } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, 'This file could not be read. Save it as CSV or .xlsx and try again.');
    }
    const columns = rows.shift()?.map(value => String(value).trim().toLowerCase()) || [];
    if (headers.some(header => columns.indexOf(header) < 0 || columns.indexOf(header) !== columns.lastIndexOf(header))) {
        throw new HttpError(400, 'Use the columns Employee ID, Name, Email, Department, Designation and Shift Start.');
    }
    if (!rows.length || rows.length > 100) throw new HttpError(400, 'Upload 1–100 employees at a time.');
    return rows.map(row => Object.fromEntries(['employeeId', 'fullName', 'email', 'department', 'designation', 'shiftStart']
        .map((key, index) => [key, row[columns.indexOf(headers[index])] ?? ''])));
}

function validateRows(rows, existing, { importing = false } = {}) {
    const seenIds = new Set(), seenEmails = new Set();
    const owners = new Map();
    for (const [id, employee] of existing) {
        for (const email of [employee.email, employee.registrationEmail]) if (email) owners.set(normalizeEmail(email), id);
    }
    return rows.map((input, index) => {
        const string = key => typeof input[key] === 'string' ? input[key].trim() : '';
        const employeeId = String(input.employeeId ?? '').trim().toUpperCase();
        const fullName = string('fullName'), email = normalizeEmail(input.email);
        const department = string('department'), designation = string('designation');
        const shiftStart = input.shiftStart ? localClock(input.shiftStart) : null;
        const previous = existing.get(employeeId);
        const active = importing ? previous?.active !== false : input.active;
        const photo = input.photo;
        const errors = [];
        if (!employeeIdValid(employeeId)) errors.push('Use a valid employee ID.');
        if (fullName.length < 2 || fullName.length > 120) errors.push('Name must have 2–120 characters.');
        if (!companyEmail(email) && (email || importing || active)) errors.push('Enter a valid @shikshavertex.in email.');
        if (department.length > 120 || designation.length > 120) errors.push('Department and designation can have up to 120 characters.');
        if (shiftStart !== null && !clock(shiftStart)) errors.push('Use a valid shift start time.');
        if (typeof active !== 'boolean') errors.push('Choose Active or Inactive.');
        if (photo !== undefined && photo !== null && !validAttendancePhoto(photo)) errors.push('Choose a valid JPEG photo.');
        if (seenIds.has(employeeId)) errors.push('Duplicate employee ID in this file.');
        if (email && seenEmails.has(email)) errors.push('Duplicate email in this file.');
        if (email && owners.has(email) && owners.get(email) !== employeeId) errors.push('That email belongs to another employee.');
        if (previous?.uid && normalizeEmail(previous.email || previous.registrationEmail) !== email) errors.push('This email is linked to a signed-in account. Contact an account administrator to change it.');
        seenIds.add(employeeId);
        if (email) seenEmails.add(email);
        return { row: index + 2, employeeId, fullName, email, department, designation, shiftStart, active, ...(photo !== undefined ? { photo } : {}), errors };
    });
}

function entries(snapshot) {
    return new Map(snapshot.docs.map(doc => [doc.id, doc.data()]));
}

function registerHrAttendance({ app, db, config, now, route, committee, asyncRoute, limit }) {
    const register = createAttendanceRegister({ db, now });
    const hr = [...route, committee];
    const api = '/api/hr/attendance';
    const directory = db.collection('Employees');
    const settings = db.collection('System').doc('workday-attendance');
    const actor = req => req.user.fullName || req.email;
    const today = () => indiaDate(now());
    function validMonth(month) {
        if (typeof month !== 'string' || !dateValid(`${month}-01`) || month > monthOf(today())) throw new HttpError(400, 'Choose a month up through the current month.');
        return month;
    }

    app.get(`${api}/today`, ...hr, asyncRoute(async (req, res) => {
        if (!canViewLiveAttendance(req.identity, req.email)) throw new HttpError(403, 'Live attendance access is required.');
        register.onOpen();
        const day = today();
        const data = await register.register(monthOf(day));
        const index = data.dates.indexOf(day);
        const employees = data.rows.filter(row => row.active && (!row.activeFrom || row.activeFrom <= day))
            .map(({ cells, totals, ...employee }) => ({ ...employee, ...cells[index] }));
        employees.sort((a, b) => Number(Boolean(b.checkIn)) - Number(Boolean(a.checkIn)) || (a.checkIn || '').localeCompare(b.checkIn || '') || a.fullName.localeCompare(b.fullName));
        res.json({ date: day, employees, notices: await register.notices(req.identity.uid) });
    }));
    app.get(`${api}/months`, ...hr, asyncRoute(async (req, res) => {
        register.onOpen();
        const current = monthOf(today());
        const [known, oldest] = await Promise.all([db.collection('AttendanceMonths').get(), db.collection('AttendanceLogs').orderBy('workDate').limit(1).get()]);
        const firstLog = oldest.docs[0]?.data().workDate;
        const first = [current, ...known.docs.map(doc => doc.id).filter(month => dateValid(`${month}-01`)),
            ...(dateValid(firstLog) ? [monthOf(firstLog)] : [])].sort()[0];
        const existing = entries(known);
        const months = [];
        for (let month = current; month >= first; month = stepMonth(month, -1)) {
            const meta = existing.get(month);
            months.push({ month, title: titleOf(month), closed: month < current, ready: Boolean(meta?.archive && meta.archive.version === meta.version) });
        }
        res.json({ current, months });
    }));
    app.get(`${api}/register/:month`, ...hr, asyncRoute(async (req, res) => {
        const { version, schedule, ...view } = await register.register(validMonth(req.params.month));
        res.json(view);
    }));

    app.get(`${api}/updates`, ...hr, asyncRoute(async (req, res) => {
        const month = validMonth(req.query.month || monthOf(today()));
        // Authorization is checked on every connection. Only invalidations leave Firestore.
        const current = monthOf(today());
        const listeners = [
            monthRef(db, month), monthRef(db, current), settings, directory,
            db.collection('AttendanceCorrections').where('status', '==', 'pending'),
            db.collection('AttendanceMonthNotices').orderBy('publishedAt', 'desc').limit(1),
        ];
        res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no', 'Cache-Control': 'no-cache, no-store' });
        res.flushHeaders();
        res.write(': connected\n\n');
        let subscriptions = [], pending;
        const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000);
        const end = setTimeout(() => res.end(), 55000);
        const invalidate = () => {
            if (pending || res.destroyed) return;
            pending = setTimeout(() => { pending = null; res.write('data: changed\n\n'); }, 250);
        };
        res.on('close', () => {
            subscriptions.forEach(stop => stop());
            clearInterval(heartbeat);
            clearTimeout(end);
            clearTimeout(pending);
        });
        if (typeof listeners[0].onSnapshot !== 'function') { res.end(); return; }
        subscriptions = listeners.map(ref => ref.onSnapshot(invalidate, () => res.end()));
    }));

    app.get(`${api}/employees`, ...hr, asyncRoute(async (req, res) => {
        const snapshot = await directory.get();
        res.json(snapshot.docs.map(doc => employeeImage({ ...doc.data(), employeeId: doc.id })).sort((a, b) => a.fullName.localeCompare(b.fullName)));
    }));

    async function saveEmployees(req, rows, mode) {
        const day = today(), month = monthOf(day);
        await register.catchUp();
        await register.initialize(month);
        return db.runTransaction(async tx => {
            const rosterVersion = db.collection('System').doc('employee-roster');
            await tx.get(rosterVersion);
            const existing = entries(await tx.get(directory));
            const checked = validateRows(rows, existing, { importing: mode === 'import' });
            if (checked.some(row => row.errors.length)) throw new HttpError(409, checked.find(row => row.errors.length).errors.join(' '));
            if (mode === 'add' && existing.has(checked[0].employeeId)) throw new HttpError(409, 'This employee ID already exists.');
            if (mode === 'edit' && !existing.has(checked[0].employeeId)) throw new HttpError(404, 'Employee not found.');
            const changes = await Promise.all(checked.map(async row => {
                const before = existing.get(row.employeeId);
                const access = before?.uid && row.email ? db.collection('AllowedEmails').doc(row.email) : null;
                const approved = access ? data(await tx.get(access)) : null;
                const saved = employeeImage({ ...before, employeeId: row.employeeId });
                const after = {
                    employeeId: row.employeeId, fullName: row.fullName, registrationEmail: row.email || null,
                    department: row.department, designation: row.designation, shiftStart: row.shiftStart, active: row.active,
                    activeFrom: saved.activeFrom || day, inactiveFrom: row.active ? null : saved.inactiveFrom || day,
                    ...(row.photo !== undefined ? { attendancePhoto: row.photo } : {}),
                    updatedAt: new Date(now()).toISOString(), updatedBy: req.identity.uid,
                };
                return { row, before, after, access, approved };
            }));
            for (const { row, before, after, access, approved } of changes) {
                tx.set(directory.doc(row.employeeId), after, { merge: true });
                tx.set(monthRef(db, month).collection('Roster').doc(row.employeeId), employeeImage({ ...before, ...after }, false));
                if (before?.uid) {
                    tx.set(db.collection('Users').doc(before.uid), {
                        fullName: row.fullName, department: row.department, designation: row.designation,
                        ...(row.photo !== undefined ? { attendancePhoto: row.photo } : {}),
                    }, { merge: true });
                    if (approved?.uid === before.uid && ((!row.active && approved.enabled) || (row.active && approved.disabledByDirectory))) {
                        tx.set(access, { enabled: row.active, disabledByDirectory: !row.active }, { merge: true });
                    }
                }
            }
            tx.set(rosterVersion, { updatedAt: new Date(now()).toISOString() });
            markMonthChanged(tx, db, day);
            return { saved: checked.length };
        });
    }

    app.post(`${api}/employees`, ...hr, asyncRoute(async (req, res) => {
        res.status(201).json(await saveEmployees(req, [req.body], 'add'));
    }));
    app.patch(`${api}/employees/:id`, ...hr, asyncRoute(async (req, res) => {
        if (!employeeIdValid(req.params.id)) throw new HttpError(400, 'Choose a valid employee ID.');
        res.json(await saveEmployees(req, [{ ...req.body, employeeId: req.params.id }], 'edit'));
    }));
    app.post(`${api}/import/:mode`, ...hr, (req, res, next) => {
        limit(`hr-roster-upload:${req.identity.uid}`, 15);
        upload(req, res, error => next(error ? new HttpError(400, 'Upload a single .csv or .xlsx file up to 2 MB.') : undefined));
    }, asyncRoute(async (req, res) => {
        const rows = await importRows(req.file);
        if (req.params.mode === 'preview') {
            const checked = validateRows(rows, entries(await directory.get()), { importing: true });
            res.json({ rows: checked, valid: checked.every(row => row.errors.length === 0) });
        } else if (req.params.mode === 'commit') res.json(await saveEmployees(req, rows, 'import'));
        else throw new HttpError(404, 'Choose preview or commit.');
    }));

    app.patch(`${api}/cell/:employeeId/:date`, ...hr, asyncRoute(async (req, res) => {
        const { employeeId, date } = req.params, { status, note = '', editClosed } = req.body;
        if (!employeeIdValid(employeeId) || !dateValid(date) || date > today() || !editable.includes(status) || typeof note !== 'string' || note.length > 500) {
            throw new HttpError(400, 'Choose an employee, a date up to today, and an attendance status. Notes allow up to 500 characters.');
        }
        const month = monthOf(date);
        if (month !== monthOf(today()) && editClosed !== true) throw new HttpError(409, 'Confirm editing this closed month.');
        await register.initialize(month);
        const ref = cellRef(db, employeeId, date);
        await db.runTransaction(async tx => {
            const [employeeSnap, rosterSnap, overrideSnap, policySnap, monthSnap, logs] = await Promise.all([
                tx.get(directory.doc(employeeId)), tx.get(monthRef(db, month).collection('Roster').doc(employeeId)), tx.get(ref),
                tx.get(settings), tx.get(monthRef(db, month)), tx.get(logQuery(db, date, date)),
            ]);
            const employee = data(rosterSnap) || (month === monthOf(today()) ? data(employeeSnap) : null);
            if (!employee) throw new HttpError(404, 'This employee is not in the selected month.');
            const uid = data(employeeSnap)?.uid || employee.uid;
            const email = normalizeEmail(data(employeeSnap)?.registrationEmail || employee.email);
            const log = logs.docs.map(doc => doc.data()).find(log => log.employeeId === employeeId || (uid && log.uid === uid) || (email && log.email === email));
            const meta = data(monthSnap);
            const policy = month < monthOf(today()) ? meta.schedule : scheduleOf(data(policySnap));
            const fallback = calendarStatus(date, policy) || (date < today() && date >= (policy.absenceFrom || indiaDate(Date.parse(meta.initializedAt))) ? 'Absent' : null);
            const before = readCell(date, log, data(overrideSnap), fallback);
            const after = { employeeId, date, status, note: note.trim(), editedBy: actor(req), updatedAt: new Date(now()).toISOString() };
            tx.set(ref, after);
            markMonthChanged(tx, db, date);
            tx.create(db.collection('AttendanceAudit').doc(), { action: 'register-status', date, employeeId, uid: uid || null,
                operatorUid: req.identity.uid, operatorEmail: req.email, operatorName: actor(req), updatedAt: after.updatedAt,
                before, after: readCell(date, log, after, fallback), note: after.note, originalCheckIn: log?.originalCheckIn || log?.timestamp || null });
        });
        if (month < monthOf(today())) void register.close(month).catch(() => console.error('Monthly report will be regenerated on download.'));
        res.json({ saved: true });
    }));

    app.get(`${api}/calendar`, ...hr, asyncRoute(async (req, res) => res.json(scheduleOf(data(await settings.get())))));
    app.put(`${api}/calendar`, ...hr, asyncRoute(async (req, res) => {
        const { holidays, workDays } = req.body, day = today();
        if (!Array.isArray(holidays) || holidays.length > 366 || !holidays.every(dateValid) ||
            !Array.isArray(workDays) || !workDays.length || !workDays.every(day => Number.isInteger(day) && day >= 0 && day <= 6)) {
            throw new HttpError(400, 'Choose valid holiday dates and at least one workday.');
        }
        await register.catchUp();
        await register.initialize(monthOf(day));
        await db.runTransaction(async tx => {
            const before = data(await tx.get(settings)) || defaults(config);
            const after = { ...before, holidays: [...new Set(holidays)].sort(), workDays: [...new Set(workDays)].sort(), absenceFrom: before.absenceFrom || day };
            tx.set(settings, after);
            markMonthChanged(tx, db, day, { schedule: scheduleOf(after) });
            tx.create(db.collection('AttendanceAudit').doc(), { action: 'attendance-calendar', before: scheduleOf(before), after: scheduleOf(after),
                operatorUid: req.identity.uid, operatorEmail: req.email, operatorName: actor(req), updatedAt: new Date(now()).toISOString() });
        });
        res.json(scheduleOf(data(await settings.get())));
    }));
    app.post(`${api}/notices/:month/read`, ...hr, asyncRoute(async (req, res) => {
        const month = validMonth(req.params.month);
        await db.collection('AttendanceMonthNoticeReads').doc(req.identity.uid).collection('Months').doc(month).set({ readAt: new Date(now()).toISOString() });
        res.json({ read: true });
    }));

    app.get(`${api}/export`, ...hr, asyncRoute(async (req, res) => {
        limit(`hr-register-export:${req.identity.uid}`, 12);
        const { month, from, to, employeeId } = req.query;
        let bytes, label;
        if (month && !from && !to && !employeeId) {
            const selected = validMonth(month);
            bytes = selected < monthOf(today()) ? await register.download(selected) : await registerWorkbook(await register.register(selected));
            label = titleOf(selected).replace(' ', '_');
        } else {
            const selected = month ? validMonth(month) : null;
            const start = from || (selected && `${selected}-01`);
            const end = to || (selected && new Date(Date.parse(`${stepMonth(selected)}-01`) - 86400000).toISOString().slice(0, 10));
            if (!dateValid(start) || !dateValid(end) || start > end || (to && end > today()) || monthOf(end) > monthOf(today()) || Date.parse(end) - Date.parse(start) > 365 * 86400000 ||
                (employeeId !== undefined && !employeeIdValid(employeeId))) throw new HttpError(400, 'Choose a date range of up to one year and a valid employee.');
            const merged = new Map(), dates = [];
            for (let month = monthOf(start); month <= monthOf(end); month = stepMonth(month)) {
                const sheet = await register.register(month);
                dates.push(...sheet.dates.filter(date => date >= start && date <= end));
                for (const row of sheet.rows) {
                    if (employeeId && row.employeeId !== employeeId) continue;
                    const previous = merged.get(row.employeeId);
                    merged.set(row.employeeId, { ...row, cells: [...(previous?.cells || []), ...row.cells.filter(cell => cell.date >= start && cell.date <= end)] });
                }
            }
            const rows = [...merged.values()].map(row => {
                const byDate = new Map(row.cells.map(cell => [cell.date, cell]));
                const cells = dates.map(date => byDate.get(date) || readCell(date));
                return { ...row, cells, totals: totalsFor(cells) };
            });
            bytes = await registerWorkbook({ dates, rows, dailyTotals: dates.map((_, index) => rows.filter(row => ['P', 'L', 'HD'].includes(row.cells[index].code)).length) });
            label = selected ? titleOf(selected).replace(' ', '_') : `${start}_${end}`;
            if (employeeId) label += `_${employeeId}`;
        }
        res.type(mime).attachment(`Attendance_${label}.xlsx`).send(bytes);
    }));

    return register;
}

module.exports = { registerHrAttendance, findListedEmployee, listedEmployee, employeeIdValid, canViewLiveAttendance };
