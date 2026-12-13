const test = require('node:test');
const assert = require('node:assert/strict');
const { amendAttendance } = require('../attendance-amendments');
const { attendanceReport } = require('../attendance-viewers');
const { createFakeFirestore } = require('./fake-firestore');
const timestamp = '2026-11-04T06:00:00.000Z';
const departureTime = '2026-11-04T09:00:00.000Z';
const now = () => Date.parse('2026-11-04T12:00:00Z');
function fixture() {
    const db = createFakeFirestore({ 'Events/day': { title: 'Day', date: '2026-11-04' },
        'AttendanceLogs/log': { eventId: 'day', uid: 'employee', email: 'employee@shikshavertex.in', timestamp, method: 'self', verification: { secret: 'keep' } } });
    return { db, id: 'log', now, operator: { uid: 'hr', email: 'hr@shikshavertex.in' } };
}
test('departure and both leave sessions preserve original evidence and atomically record audit history', async () => {
    const f = fixture();
    for (const halfDayLeave of ['morning', 'afternoon', null]) await amendAttendance({ ...f, body: { departureTime, halfDayLeave, reason: 'HR correction' } });
    const log = (await f.db.collection('AttendanceLogs').doc('log').get()).data();
    assert.equal(log.timestamp, timestamp); assert.deepEqual(log.verification, { secret: 'keep' });
    const audits = (await f.db.collection('AttendanceAudit').get()).docs.map(d => d.data());
    assert.equal(audits.length, 3); assert.equal(audits[1].before.halfDayLeave, 'morning');
    assert.equal(audits[1].after.halfDayLeave, 'afternoon'); assert.equal(audits[0].operatorUid, 'hr');
    assert.equal(audits[0].originalCheckIn, timestamp);
    const report = await attendanceReport({ db: f.db, date: '2026-11-04', now });
    assert.equal(report.rows[0].checkIns[0].departureTime, departureTime);
    assert.equal(report.rows[0].checkIns[0].timestamp, timestamp);
});
test('bad dates, future times, wrong days, unsupported edits and missing reasons cannot write or audit', async () => {
    for (const body of [{ departureTime: 'bad' }, { departureTime: '2026-11-04T05:00:00Z' }, { departureTime: '2026-11-04T13:00:00Z' }, { departureTime: '2026-11-03T09:00:00Z' }, { halfDayLeave: 'full' }, { timestamp }, { departureTime, reason: '' }]) {
        const f = fixture();
        await assert.rejects(amendAttendance({ ...f, body: { reason: 'Correction', ...body } }), e => e.status === 400);
        assert.equal((await f.db.collection('AttendanceAudit').get()).docs.length, 0);
        assert.equal((await f.db.collection('AttendanceLogs').doc('log').get()).data().departureTime, undefined);
    }
});
