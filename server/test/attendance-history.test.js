const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { exportAttendanceHistory, flattenDay } = require('../attendance-history');
const { createFakeFirestore } = require('./fake-firestore');

test('arrival rows preserve original employee check-ins and exclude HR-only entries', () => {
    const employee = { name: 'Asha', email: 'asha@example.org', employeeId: 'SV1' };
    const rows = flattenDay({ date: '2026-11-04', rows: [{ ...employee, checkIns: [
        { timestamp: '2026-11-04T05:30:00Z', originalCheckIn: '2026-11-04T05:45:00Z', method: 'committee' },
        { timestamp: '2026-11-04T06:00:00Z', method: 'committee' },
        { timestamp: '2026-11-04T07:00:00Z', method: 'self' },
    ] }] }, [{ ...employee, cells: [{ status: 'Half Day' }] }]);
    assert.deepEqual(rows.map(row => row.arrivedAt), ['2026-11-04T05:45:00Z', null, '2026-11-04T07:00:00Z']);
    assert.ok(rows.every(row => row.status === 'Half Day'));
});

test('history workbook includes all saved dates, HR statuses, and no device or location data', async () => {
    const email = 'asha@example.org';
    const db = createFakeFirestore({
        'Users/asha': { email, fullName: '=Asha & Employee' },
        'Events/legacy': { title: 'Legacy check-in', date: '2025-04-02' },
        'AttendanceLogs/first': { uid: 'asha', email, eventId: 'legacy', method: 'self', timestamp: '2025-04-02T04:30:00Z', location: { latitude: 12.9 } },
        'AttendanceLogs/last': { uid: 'asha', email, workDate: '2026-11-04', employeeId: 'SV1', timestamp: '2026-11-04T05:30:00Z',
            signedInAt: '2026-10-29T12:00:00Z', originalCheckIn: '2026-11-04T05:45:00Z', halfDayLeave: 'afternoon', workedSeconds: 14400 },
    });
    const register = { register: async () => ({ rows: [{ employeeId: 'SV1', email, fullName: 'Asha', cells: [
        { date: '2026-11-03', status: 'Leave', editedBy: 'HR', note: 'Approved' },
        { date: '2026-11-04', status: 'Half Day', editedBy: 'HR' },
        { date: '2026-11-05', status: 'Holiday' },
    ] }] }) };
    const bytes = await exportAttendanceHistory({ db, register, now: () => Date.parse('2026-11-04T12:00:00Z') });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes);
    const sheet = workbook.getWorksheet('Attendance History');
    assert.equal(sheet.rowCount, 4);
    assert.deepEqual([2, 3, 4].map(row => sheet.getCell(`A${row}`).value), ['2026-11-04', '2026-11-03', '2025-04-02']);
    assert.equal(sheet.getCell('H2').value, '2026-10-29 17:30:00');
    assert.equal(sheet.getCell('I2').value, '11:15:00');
    assert.equal(sheet.getCell('J2').value, 4);
    assert.equal(sheet.getCell('K2').value, 'afternoon');
    assert.equal(sheet.getCell('E3').value, 'Leave');
    assert.equal(sheet.getCell('O3').value, 'Approved');
    assert.equal(sheet.getCell('C4').value, '=Asha & Employee');
    assert.equal(sheet.getCell('F4').value, '10:00:00');
    assert.ok(!JSON.stringify(sheet.getSheetValues()).includes('latitude'));
});
