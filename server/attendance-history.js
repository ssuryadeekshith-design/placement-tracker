const ExcelJS = require('exceljs');
const { attendanceReport } = require('./attendance-viewers');
const { dateValid, monthOf } = require('./attendance-register');
const { durationSeconds, workdayVerification } = require('./workday-attendance');
const { indiaDate, normalizeEmail } = require('./security');

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const time = value => Number.isFinite(Date.parse(value)) ? clock.format(Date.parse(value)) : '';
const employeeName = email => email.split('@')[0].split(/[^a-z\d]+/i).filter(Boolean).map(part => part[0].toUpperCase() + part.slice(1)).join(' ');
const checkInStatus = record => record.halfDayLeave ? 'Half Day' : record.dayStatus || (record.timestamp ? 'Present' : '');
const rosterStatus = (cell, recorded) => cell?.status === 'Absent' && recorded && !cell.editedBy ? null : cell?.status;
const employeeFields = (user = {}, log = {}) => {
    const email = normalizeEmail(log.email || user.email);
    return { employeeId: log.employeeId || user.employeeId || '', name: log.fullName || user.fullName || employeeName(email) || 'Name unavailable', email };
};

function flattenDay(report, roster = []) {
    const byId = new Map(roster.map(employee => [employee.employeeId, employee]));
    const byEmail = new Map(roster.map(employee => [normalizeEmail(employee.email), employee]));
    const matched = new Set();
    const rows = [];
    for (const row of report.rows) {
        const employee = (row.employeeId && byId.get(row.employeeId)) || (row.email && byEmail.get(normalizeEmail(row.email)));
        if (employee) matched.add(employee.employeeId);
        const cell = employee?.cells[0];
        const identity = employeeFields({ ...employee, ...row, fullName: row.name || employee?.fullName }, { employeeId: employee?.employeeId });
        if (!row.checkIns.length && cell?.checkIn) {
            rows.push({ ...identity, status: cell.status || 'Present', checkIn: cell.checkIn, checkOut: cell.checkOut, arrivedAt: null });
        } else if (!row.checkIns.length) {
            rows.push({ ...identity, status: cell?.status || 'Not marked yet', checkIn: null, checkOut: null, arrivedAt: null });
        }
        for (const record of row.checkIns) {
            rows.push({ ...identity, name: record.fullName || identity.name,
                status: rosterStatus(cell, record.timestamp) || checkInStatus(record) || 'Not marked yet',
                checkIn: record.timestamp || null, checkOut: record.departureTime || null,
                arrivedAt: record.originalCheckIn || (record.method !== 'committee' ? record.timestamp : null) || null });
        }
    }
    for (const employee of roster) {
        if (matched.has(employee.employeeId)) continue;
        const cell = employee.cells[0];
        if (!cell.status && (employee.activeFrom > report.date || (employee.inactiveFrom && employee.inactiveFrom <= report.date))) continue;
        rows.push({ ...employeeFields(employee), status: cell.status || 'Not marked yet', checkIn: cell.checkIn, checkOut: cell.checkOut, arrivedAt: null });
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email) || (a.checkIn || '').localeCompare(b.checkIn || ''));
}

async function attendanceHistoryDay({ db, register, date, now }) {
    const report = await attendanceReport({ db, date, now });
    const roster = register ? (await register.register(monthOf(date), date)).rows : [];
    return { date, generatedAt: report.generatedAt, rows: flattenDay(report, roster) };
}

async function exportAttendanceHistory({ db, register, now }) {
    const [logs, users, events, months] = await Promise.all([
        db.collection('AttendanceLogs').get(), db.collection('Users').get(), db.collection('Events').get(),
        register ? db.collection('AttendanceMonths').get() : null,
    ]);
    const byUid = new Map(users.docs.map(doc => [doc.id, doc.data()]));
    const byEvent = new Map(events.docs.map(doc => [doc.id, doc.data()]));
    const today = indiaDate(now());
    const records = [];
    const modernMonths = new Set((months?.docs || []).map(doc => doc.id));
    for (const doc of logs.docs) {
        const log = doc.data();
        if (!log.uid) continue;
        const event = byEvent.get(log.eventId);
        const date = log.workDate || event?.date || (Number.isFinite(Date.parse(log.timestamp)) && indiaDate(Date.parse(log.timestamp)));
        if (!dateValid(date) || date > today) continue;
        if (log.workDate) modernMonths.add(monthOf(date));
        records.push({ date, ...employeeFields(byUid.get(log.uid), log), status: checkInStatus(log), event: event?.title || '',
            checkIn: log.timestamp, checkOut: log.departureTime, signedInAt: log.signedInAt,
            originalCheckIn: log.originalCheckIn || log.timestamp, halfDayLeave: log.halfDayLeave,
            workedSeconds: log.workedSeconds ?? durationSeconds(log.timestamp, log.departureTime),
            verification: workdayVerification(log).checkInVerification || (log.locationVerified ? 'Location' : ''),
            editedBy: log.hrEditedBy, note: log.hrEditNote || log.reason, modern: Boolean(log.workDate) });
    }
    if (register) {
        const lookup = new Map(), legacyDates = new Set();
        for (const record of records) {
            const keys = [record.employeeId, record.email].filter(Boolean).map(value => `${record.date}:${value}`);
            for (const key of keys) {
                if (record.modern) lookup.set(key, record);
                else if (record.checkIn) legacyDates.add(key);
            }
        }
        for (const month of [...modernMonths].filter(value => typeof value === 'string' && dateValid(`${value}-01`) && value <= monthOf(today)).sort()) {
            const { rows } = await register.register(month);
            for (const employee of rows) for (const cell of employee.cells) {
                if (!cell.status || cell.date > today) continue;
                const keys = [`${cell.date}:${employee.employeeId}`, `${cell.date}:${normalizeEmail(employee.email)}`];
                const saved = lookup.get(keys[0]) || lookup.get(keys[1]);
                if (saved) {
                    saved.status = cell.status;
                    saved.editedBy = cell.editedBy || saved.editedBy;
                    saved.note = cell.note || saved.note;
                } else if (rosterStatus(cell, keys.some(key => legacyDates.has(key)))) {
                    records.push({ ...employeeFields(employee), date: cell.date, status: cell.status, checkIn: cell.checkIn,
                        checkOut: cell.checkOut, workedSeconds: cell.workedSeconds, editedBy: cell.editedBy, note: cell.note, verification: cell.verification });
                }
            }
        }
    }
    records.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name) || time(a.checkIn).localeCompare(time(b.checkIn)));
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Attendance History', { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = [
        ['Date', 14], ['Employee ID', 16], ['Employee', 27], ['Email', 39], ['Status', 18], ['Check-in (IST)', 18],
        ['Check-out (IST)', 18], ['Sign-in timestamp (IST)', 25], ['Original check-in (IST)', 24], ['Hours worked', 15],
        ['Half-day leave', 16], ['Session', 25], ['Verification', 22], ['Edited by HR', 23], ['Note', 45],
    ].map(([header, width]) => ({ header, width }));
    sheet.getRow(1).font = { bold: true };
    for (const record of records) {
        sheet.addRow([record.date, record.employeeId, record.name, record.email, record.status, time(record.checkIn), time(record.checkOut),
            Number.isFinite(Date.parse(record.signedInAt)) ? `${indiaDate(Date.parse(record.signedInAt))} ${time(record.signedInAt)}` : '',
            time(record.originalCheckIn), Number.isFinite(record.workedSeconds) ? record.workedSeconds / 3600 : null,
            record.halfDayLeave, record.event, record.verification, record.editedBy, record.note]);
    }
    sheet.getColumn(10).numFmt = '0.00';
    sheet.autoFilter = { from: 'A1', to: `O${sheet.rowCount}` };
    return book.xlsx.writeBuffer();
}

module.exports = { attendanceHistoryDay, exportAttendanceHistory, flattenDay };
