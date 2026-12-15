const { randomUUID } = require('node:crypto');
const { HttpError, indiaDate, normalizeEmail } = require('./security');
const { registerWorkbook } = require('./register-workbook');

const dayMs = 86400000;
const data = snapshot => snapshot.exists ? snapshot.data() : null;
const monthOf = day => day.slice(0, 7);
const iso = time => new Date(time).toISOString();
const officeDate = value => value && Number.isFinite(Date.parse(value)) ? indiaDate(Date.parse(value)) : null;
const dateValid = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && iso(Date.parse(date)).slice(0, 10) === date;
const statusCodes = { Present: 'P', Late: 'L', 'Half Day': 'HD', Absent: 'A', Leave: 'LV', Holiday: 'H', 'Weekly Off': 'WO' };
const editable = ['Present', 'Half Day', 'Absent', 'Leave', 'Holiday'];
const monthRef = (db, month) => db.collection('AttendanceMonths').doc(month);
const cellRef = (db, employeeId, date) => monthRef(db, monthOf(date)).collection('Overrides').doc(`${date}-${employeeId}`);
const markMonthChanged = (tx, db, date, fields = {}) => tx.set(monthRef(db, monthOf(date)), { ...fields, version: randomUUID() }, { merge: true });
const logQuery = (db, from, to) => db.collection('AttendanceLogs').where('workDate', '>=', from).where('workDate', '<=', to);
const titleOf = month => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01`));

function datesOf(month) {
    const days = [];
    for (let time = Date.parse(`${month}-01`); iso(time).startsWith(month); time += dayMs) days.push(iso(time).slice(0, 10));
    return days;
}

function stepMonth(month, offset = 1) {
    const time = new Date(`${month}-01T00:00:00Z`);
    time.setUTCMonth(time.getUTCMonth() + offset);
    return monthOf(time.toISOString());
}

function employeeImage(employee, includePhoto = true) {
    return {
        employeeId: employee.employeeId, fullName: employee.fullName || employee.employeeId,
        email: employee.registrationEmail || employee.email || '', department: employee.department || '',
        designation: employee.designation || '', ...(includePhoto ? { photo: employee.attendancePhoto || null } : {}),
        shiftStart: employee.shiftStart || null, uid: employee.uid || null, active: employee.active === true,
        activeFrom: employee.activeFrom || officeDate(employee.createdAt),
        inactiveFrom: employee.inactiveFrom || (employee.active === false ? officeDate(employee.updatedAt) : null),
    };
}

function monthMember(employee, dates) {
    return (!employee.activeFrom || employee.activeFrom <= dates.at(-1)) &&
        (employee.active || (employee.inactiveFrom && employee.inactiveFrom >= dates[0]));
}

function scheduleOf(policy) {
    return { shiftStart: policy?.shiftStart || '11:00', workDays: policy?.workDays || [1, 2, 3, 4, 5, 6],
        holidays: policy?.holidays || [], absenceFrom: policy?.absenceFrom || null };
}

function calendarStatus(date, policy) {
    if (policy.holidays.includes(date)) return 'Holiday';
    if (!policy.workDays.includes(new Date(date).getUTCDay())) return 'Weekly Off';
    return null;
}

function recordStatus(log, override, fallback) {
    return override?.status || (log?.halfDayLeave ? 'Half Day' : log?.dayStatus || (log?.timestamp ? 'Present' : fallback));
}

function readCell(date, log, override, fallback) {
    const status = recordStatus(log, override, fallback);
    const checkIn = log?.timestamp || null;
    const checkOut = log?.departureTime || null;
    const elapsed = Date.parse(checkOut) - Date.parse(checkIn);
    const verification = wifi => wifi?.verification === 'approved-bssid' ? 'Location + Wi-Fi' : 'Location';
    return {
        date, status: status || null, code: statusCodes[status] || '', checkIn, checkOut,
        workedSeconds: log?.workedSeconds ?? (Number.isFinite(elapsed) && elapsed >= 0 ? Math.floor(elapsed / 1000) : null),
        verification: log?.locationVerified === true ? verification(log.wifi) : null,
        checkoutVerification: checkOut && log?.checkoutVerifiedAt === checkOut ? verification(log.checkoutWifi) : null,
        editedBy: override?.editedBy || log?.hrEditedBy || null, editedAt: override?.updatedAt || log?.hrUpdatedAt || null,
        note: override?.note || log?.hrEditNote || '',
    };
}

function totalsFor(cells) {
    const totals = { present: 0, late: 0, halfDay: 0, absent: 0, leave: 0, attendancePercent: null };
    for (const { code } of cells) {
        if (code === 'P' || code === 'L') totals.present++;
        if (code === 'L') totals.late++;
        if (code === 'HD') totals.halfDay++;
        if (code === 'A') totals.absent++;
        if (code === 'LV') totals.leave++;
    }
    const eligible = totals.present + totals.halfDay + totals.absent;
    if (eligible) totals.attendancePercent = Math.round(1000 * (totals.present + totals.halfDay / 2) / eligible) / 10;
    return totals;
}

function indexLogs(snapshot, directory) {
    const byUid = new Map(directory.filter(e => e.uid).map(e => [e.uid, e.employeeId]));
    const byEmail = new Map(directory.filter(e => e.email).map(e => [normalizeEmail(e.email), e.employeeId]));
    const byDay = new Map();
    for (const doc of snapshot.docs) {
        const log = doc.data();
        const id = log.employeeId || byUid.get(log.uid) || byEmail.get(normalizeEmail(log.email));
        if (!id) continue;
        const key = `${log.workDate}-${id}`;
        const existing = byDay.get(key);
        const existingTime = existing?.timestamp ? Date.parse(existing.timestamp) : Infinity;
        if (!existing || Date.parse(log.timestamp) < existingTime) byDay.set(key, log);
    }
    return byDay;
}

function createAttendanceRegister({ db, now }) {
    const policies = db.collection('System').doc('workday-attendance');
    const directory = db.collection('Employees');
    const months = db.collection('AttendanceMonths');
    let sync;
    let syncedDay;

    async function initialize(month) {
        const ref = monthRef(db, month);
        const existing = data(await ref.get());
        if (existing?.initializedAt) return existing;
        const dates = datesOf(month);
        return db.runTransaction(async tx => {
            const current = data(await tx.get(ref));
            if (current?.initializedAt) return current;
            const [employees, settings] = await Promise.all([tx.get(directory), tx.get(policies)]);
            // Monthly snapshots preserve membership. Read the current photo separately so
            // a full roster of larger pictures does not inflate the Firestore transaction.
            const members = employees.docs.map(doc => employeeImage({ ...doc.data(), employeeId: doc.id }, false))
                .filter(employee => monthMember(employee, dates));
            const schedule = scheduleOf(data(settings));
            const record = { month, title: titleOf(month), initializedAt: iso(now()), status: 'Open',
                version: current?.version || randomUUID(), schedule };
            tx.set(ref, record);
            for (const employee of members) tx.set(ref.collection('Roster').doc(employee.employeeId), employee);
            return record;
        });
    }

    async function register(month, day) {
        const today = indiaDate(now());
        if (!dateValid(`${month}-01`) || month > monthOf(today)) throw new HttpError(400, 'Choose a month up through the current month.');
        const meta = await initialize(month);
        const monthDates = datesOf(month), dates = day ? [day] : monthDates, ref = monthRef(db, month);
        const [roster, employees, logs, overrides, settings] = await Promise.all([
            ref.collection('Roster').get(), directory.get(), logQuery(db, dates[0], dates.at(-1)).get(),
            ref.collection('Overrides').get(), policies.get(),
        ]);
        const directoryPhotos = new Map(employees.docs.filter(doc => doc.data().attendancePhoto !== undefined).map(doc => [doc.id, doc.data().attendancePhoto]));
        const currentDirectory = new Map(employees.docs.map(doc => [doc.id, employeeImage({ ...doc.data(), employeeId: doc.id })]));
        const memberList = new Map(roster.docs.map(doc => [doc.id, doc.data()]));
        const closed = month < monthOf(today);
        if (!closed) {
            for (const employee of currentDirectory.values()) {
                if (monthMember(employee, monthDates)) memberList.set(employee.employeeId, { ...employee, photo: employee.photo ?? memberList.get(employee.employeeId)?.photo ?? null });
            }
        }
        const missingPhotos = [...memberList.values()].filter(employee => employee.uid && !employee.photo && !directoryPhotos.has(employee.employeeId));
        const legacyPhotos = new Map(await Promise.all(missingPhotos.map(async employee => {
            const user = await db.collection('Users').doc(employee.uid).get();
            return [employee.uid, data(user)?.attendancePhoto || null];
        })));
        const attendance = indexLogs(logs, [...memberList.values(), ...currentDirectory.values()]);
        const overridesByCell = new Map(overrides.docs.map(doc => [doc.id, doc.data()]));
        const policy = closed ? meta.schedule : scheduleOf(data(settings));
        const rows = Array.from(memberList.values(), employee => {
            const cells = dates.map(date => {
                const key = `${date}-${employee.employeeId}`;
                const employed = (!employee.activeFrom || date >= employee.activeFrom) && (!employee.inactiveFrom || date < employee.inactiveFrom);
                const baseline = employed ? calendarStatus(date, policy) ||
                    (date < today && date >= (policy.absenceFrom || officeDate(meta.initializedAt)) ? 'Absent' : null) : null;
                return readCell(date, attendance.get(key), overridesByCell.get(key), baseline);
            });
            const { uid, ...publicEmployee } = employee;
            // Keep historical attendance intact and display the current photo for the same profile.
            const current = currentDirectory.get(employee.employeeId);
            const samePerson = uid && current?.uid === uid || !uid && current?.email && current.email === employee.email;
            const photo = samePerson && directoryPhotos.has(employee.employeeId) ? directoryPhotos.get(employee.employeeId) : employee.photo ?? legacyPhotos.get(uid) ?? null;
            return { ...publicEmployee, photo, shiftStart: employee.shiftStart || policy.shiftStart, cells, totals: totalsFor(cells) };
        }).sort((a, b) => a.fullName.localeCompare(b.fullName) || a.employeeId.localeCompare(b.employeeId));
        return { month, title: meta.title, status: closed ? 'Closed' : 'Open', today, dates, rows, schedule: policy, version: meta.version,
            dailyTotals: dates.map((_, index) => rows.filter(row => ['P', 'L', 'HD'].includes(row.cells[index].code)).length) };
    }

    async function close(month) {
        const ref = monthRef(db, month);
        const metadata = await initialize(month);
        if (metadata.status === 'Closed' && metadata.archive?.version === metadata.version) return metadata.archive;
        const sheet = await register(month);
        if (sheet.status !== 'Closed') return null;
        const workbook = await registerWorkbook(sheet);
        // A single atomic pointer publishes an archive only after every part has saved.
        const generation = randomUUID();
        const parts = [];
        for (let start = 0; start < workbook.length; start += 600000) parts.push(workbook.subarray(start, start + 600000));
        const artifacts = ref.collection('ReportParts');
        await Promise.all(parts.map((bytes, index) => artifacts.doc(`${generation}-${index}`).set({ bytes })));
        const totals = sheet.rows.reduce((result, row) => {
            for (const key of ['present', 'late', 'halfDay', 'absent', 'leave']) result[key] += row.totals[key];
            return result;
        }, { present: 0, late: 0, halfDay: 0, absent: 0, leave: 0 });
        const days = totals.present + totals.halfDay + totals.absent;
        totals.attendancePercent = days ? Math.round(1000 * (totals.present + totals.halfDay / 2) / days) / 10 : null;
        const archive = { generation, version: sheet.version, parts: parts.length, generatedAt: iso(now()), totals };
        const result = await db.runTransaction(async tx => {
            const latest = data(await tx.get(ref));
            if (latest?.version !== sheet.version || latest.archive?.version === sheet.version) return null;
            tx.set(ref, { status: 'Closed', schedule: sheet.schedule, archive, closedAt: latest.closedAt || iso(now()) }, { merge: true });
            if (latest.status !== 'Closed') {
                const next = stepMonth(month);
                tx.set(db.collection('AttendanceMonthNotices').doc(month), { month, publishedAt: iso(now()),
                    message: `${sheet.title} attendance is closed. Report ready to download. ${titleOf(next)} table has started.` });
            }
            return archive;
        });
        if (!result) {
            await Promise.all(parts.map((_, index) => artifacts.doc(`${generation}-${index}`).delete()));
            return null;
        }
        // Previous generations are retained for downloads already in progress.
        return result;
    }

    async function synchronize() {
        if (sync) return sync;
        sync = (async () => {
            const today = indiaDate(now()), current = monthOf(today);
            const [known, oldest] = await Promise.all([months.get(), db.collection('AttendanceLogs').orderBy('workDate').limit(1).get()]);
            const found = known.docs.map(doc => doc.id).filter(month => dateValid(`${month}-01`) && month <= current);
            const oldestDay = oldest.docs[0]?.data().workDate;
            if (dateValid(oldestDay) && oldestDay <= today) found.push(monthOf(oldestDay));
            await initialize(current);
            // Catch up across any downtime and revisit amended archives.
            for (let month = [...found, current].sort()[0]; month < current; month = stepMonth(month)) await close(month);
            syncedDay = today;
        })().finally(() => { sync = null; });
        return sync;
    }

    async function catchUp() {
        if (syncedDay !== indiaDate(now())) await synchronize();
    }

    function onOpen() {
        void catchUp().catch(() => console.error('Monthly attendance rollover will retry.'));
    }

    async function download(month) {
        const version = (await initialize(month)).version;
        const meta = data(await monthRef(db, month).get());
        const archive = meta?.archive?.version === version ? meta.archive : await close(month);
        if (!archive) return registerWorkbook(await register(month));
        const ref = monthRef(db, month).collection('ReportParts');
        const chunks = await Promise.all(Array.from({ length: archive.parts }, (_, index) => ref.doc(`${archive.generation}-${index}`).get()));
        return Buffer.concat(chunks.map(chunk => Buffer.from(chunk.data().bytes)));
    }

    async function notices(uid) {
        const [published, read] = await Promise.all([
            db.collection('AttendanceMonthNotices').orderBy('publishedAt', 'desc').limit(24).get(),
            db.collection('AttendanceMonthNoticeReads').doc(uid).collection('Months').get(),
        ]);
        const acknowledged = new Set(read.docs.map(doc => doc.id));
        return published.docs.filter(doc => !acknowledged.has(doc.id)).map(doc => doc.data());
    }

    return { register, close, initialize, synchronize, catchUp, onOpen, download, notices };
}

module.exports = { createAttendanceRegister, dateValid, datesOf, monthOf, stepMonth, cellRef, monthRef, markMonthChanged,
    logQuery, employeeImage, monthMember, calendarStatus, scheduleOf, readCell, recordStatus, totalsFor, editable, titleOf };
