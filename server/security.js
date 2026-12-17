const crypto = require('node:crypto');

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const normalizeEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const hmac = (value, secret) => crypto.createHmac('sha256', secret).update(value).digest('hex');
const safeEqual = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
};

function readDevice(req, secret) {
    const raw = (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith('placement_device='));
    if (!raw) return null;
    const parts = raw.slice('placement_device='.length).split('.');
    const [token, signature] = parts;
    if (parts.length !== 2 || !/^[a-f0-9]{64}$/.test(token || '') || !/^[a-f0-9]{64}$/.test(signature || '') || !safeEqual(signature, hmac(token, secret))) {
        throw new HttpError(403, 'Browser binding is invalid. Contact the committee for help.');
    }
    return token;
}

function distanceMeters(fromLat, fromLng, toLat, toLng) {
    const rad = angle => angle * Math.PI / 180;
    const a = Math.sin(rad(toLat - fromLat) / 2) ** 2 + Math.cos(rad(fromLat)) * Math.cos(rad(toLat)) * Math.sin(rad(toLng - fromLng) / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

// Indoor phone GPS often lands 20-40 m from where someone really is, so check-in accepts an estimated
// position within 50 m of the office pin, from a reading no less precise than 30 m.
const ATTENDANCE_RADIUS_METERS = 50;
const ATTENDANCE_MAX_ACCURACY_METERS = 30;
function attendanceVenue(venue) {
    return { ...venue, radiusMeters: Math.min(venue.radiusMeters, ATTENDANCE_RADIUS_METERS),
        maxAccuracyMeters: Math.min(venue.maxAccuracyMeters ?? ATTENDANCE_MAX_ACCURACY_METERS, ATTENDANCE_MAX_ACCURACY_METERS) };
}

function checkLocation(location, venue, now, maxAgeMs = 60000) {
    if (!venue.configured || !Number.isFinite(venue.latitude) || !Number.isFinite(venue.longitude)) {
        throw new HttpError(503, 'The venue pin has not been configured. Contact the committee.');
    }
    const { latitude, longitude, accuracyMeters, capturedAt } = location || {};
    if (![latitude, longitude, accuracyMeters, capturedAt].every(value => typeof value === 'number' && Number.isFinite(value)) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180 || accuracyMeters <= 0) {
        throw new HttpError(400, 'A fresh location with latitude, longitude, accuracy and capture time is required.');
    }
    if (capturedAt < now - maxAgeMs || capturedAt > now + 5000) throw new HttpError(400, 'Location has expired. Get a fresh location and try again.');
    if (accuracyMeters > venue.maxAccuracyMeters) throw new HttpError(400, `Location is on, but the reading is only accurate to about ${Math.ceil(accuracyMeters)} m. Enable precise location and try again from inside the office.`);
    const distance = distanceMeters(latitude, longitude, venue.latitude, venue.longitude);
    // The reading's uncertainty may be no wider than the venue radius, and its estimated position must be inside it.
    if (accuracyMeters > venue.radiusMeters) throw new HttpError(403, `Location is on, but the reading is only accurate to about ${Math.ceil(accuracyMeters)} m. Try again from inside the office.`);
    if (distance > venue.radiusMeters) throw new HttpError(403, `You’re ${Math.round(distance)} m away from the office. Move inside the check-in area and try again.`);
    return { latitude, longitude, accuracyMeters, capturedAt: new Date(capturedAt).toISOString(), distanceMeters: Math.round(distance) };
}

const indiaDate = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
function checkEvent(event, now) {
    if (!event || event.checkInOpen !== true || event.date !== indiaDate(now)) throw new HttpError(403, 'Check-in is closed for this event. It must be open and scheduled for today (India time).');
}

module.exports = { HttpError, digest, normalizeEmail, hmac, safeEqual, readDevice, checkLocation, attendanceVenue, checkEvent, distanceMeters, indiaDate, ATTENDANCE_RADIUS_METERS, ATTENDANCE_MAX_ACCURACY_METERS };
