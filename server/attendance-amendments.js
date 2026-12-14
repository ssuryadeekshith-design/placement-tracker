const { markMonthChanged } = require('./attendance-register');
const { durationSeconds } = require('./workday-attendance');
const { HttpError, indiaDate } = require('./security');

// Keep the original check-in and verification evidence immutable. The amendment
// and its before/after audit entry commit together, including concurrent edits.
async function amendAttendance({ db, id, body, operator, now }) {
    const keys = Object.keys(body);
    if (!keys.length || keys.some(key => !['departureTime', 'halfDayLeave', 'reason'].includes(key)) ||
        !keys.some(key => ['departureTime', 'halfDayLeave'].includes(key)) ||
        typeof body.reason !== 'string' || body.reason.trim().length < 5 || body.reason.length > 500) {
        throw new HttpError(400, 'Provide departure time or half-day leave and a reason of 5–500 characters.');
    }
    if ('halfDayLeave' in body && ![null, 'morning', 'afternoon'].includes(body.halfDayLeave)) throw new HttpError(400, 'Choose morning, afternoon or no half-day leave.');
    if ('departureTime' in body && body.departureTime !== null &&
        (typeof body.departureTime !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(body.departureTime) || !Number.isFinite(Date.parse(body.departureTime)))) {
        throw new HttpError(400, 'Provide a valid departure timestamp in UTC.');
    }
    const ref = db.collection('AttendanceLogs').doc(id);
    const audit = db.collection('AttendanceAudit').doc();
    return db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new HttpError(404, 'Attendance record not found.');
        const log = snap.data();
        const event = await tx.get(db.collection('Events').doc(log.eventId));
        if (!event.exists) throw new HttpError(404, 'Attendance session not found.');
        if (body.departureTime) {
            const departure = Date.parse(body.departureTime), checkIn = Date.parse(log.timestamp);
            if (!Number.isFinite(checkIn) || departure < checkIn || departure > now() || indiaDate(departure) !== event.data().date) {
                throw new HttpError(400, 'Departure must follow check-in, be on the session date in India, and not be in the future.');
            }
        }
        const before = { departureTime: log.departureTime || null, halfDayLeave: log.halfDayLeave || null };
        const after = { ...before };
        for (const key of ['departureTime', 'halfDayLeave']) if (key in body) after[key] = body[key];
        const updatedAt = new Date(now()).toISOString();
        const workedSeconds = durationSeconds(log.timestamp, after.departureTime);
        tx.set(ref, { ...after, workedSeconds, hrUpdatedAt: updatedAt, hrEditedBy: operator.fullName || operator.email, hrEditNote: body.reason.trim() }, { merge: true });
        if (log.workDate) markMonthChanged(tx, db, log.workDate);
        tx.create(audit, { attendanceId: id, eventId: log.eventId, uid: log.uid, originalCheckIn: log.timestamp,
            before, after, reason: body.reason.trim(), operatorUid: operator.uid, operatorEmail: operator.email, updatedAt });
        return { success: true, attendance: { id, ...log, ...after, workedSeconds, hrUpdatedAt: updatedAt } };
    });
}
async function deleteAttendance({ db, id, body, operator, now }) {
    const { reason, expectedTimestamp } = body;
    if (typeof reason !== 'string' || reason.trim().length < 5 || reason.length > 500 ||
        (expectedTimestamp !== null && (typeof expectedTimestamp !== 'string' || expectedTimestamp.length > 128))) {
        throw new HttpError(400, 'Select the original attendance record and provide a reason of 5–500 characters.');
    }
    const ref = db.collection('AttendanceLogs').doc(id);
    const audit = db.collection('AttendanceAudit').doc();
    await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new HttpError(404, 'Attendance record not found. Refresh attendance.');
        const log = snap.data();
        // New check-ins reuse the session/employee document ID. A stale request
        // must not remove a replacement check-in made after the original deletion.
        const timestamp = typeof log.timestamp === 'string' ? log.timestamp : null;
        if (timestamp !== expectedTimestamp) throw new HttpError(409, 'The attendance record changed. Refresh it before deleting.');
        tx.create(audit, {
            action: 'delete', attendanceId: id, eventId: log.eventId || null, uid: log.uid || null,
            originalCheckIn: log.timestamp ?? null, operatorUid: operator.uid, operatorEmail: operator.email,
            reason: reason.trim(), updatedAt: new Date(now()).toISOString(),
        });
        tx.delete(ref);
        if (log.workDate) markMonthChanged(tx, db, log.workDate);
    });
}
module.exports = { amendAttendance, deleteAttendance };
