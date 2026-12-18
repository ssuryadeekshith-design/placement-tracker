const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createFakeFirestore } = require('./fake-firestore');
const { createApp } = require('../app');
const { loadConfig } = require('../config');
const { digest, readDevice } = require('../security');

const START = Date.parse('2026-11-04T06:00:00Z');
const ALICE = 'supriti_m@shikshavertex.in';
const BOB = 'cbhavitha@shikshavertex.in';
const COMMITTEE = 'committee@example.org';
const employeeRoster = require('../employees.json');

async function fixture(t, extra = {}, venueOverrides = {}, access = { required: false }, configOverrides = {}) {
  let clock = START;
  const db = createFakeFirestore({
    [`AllowedEmails/${ALICE}`]: { enabled: true, email: ALICE },
    [`AllowedEmails/${BOB}`]: { enabled: true, email: BOB },
    [`AllowedEmails/${COMMITTEE}`]: { enabled: true, email: COMMITTEE },
    'Events/current': { title: 'Placement preparation', date: '2026-11-04', isMandatory: true, checkInOpen: true },
    'Events/closed': { title: 'Closed event', date: '2026-11-04', isMandatory: false, checkInOpen: false },
    'Events/old': { title: 'Past event', date: '2026-11-03', isMandatory: true, checkInOpen: true },
    ...(configOverrides.workdayAttendance ? {
      'Employees/SV997': { active: true, fullName: 'Supriti', registrationEmail: ALICE },
      'Employees/SV998': { active: true, fullName: 'Bavitha', registrationEmail: BOB },
    } : {}),
    ...extra,
  });
  const tokens = {
    alice: { uid: 'alice', email: ALICE, email_verified: true, name: 'Supriti' },
    hr: { uid: 'hr', email: 'hr@shikshavertex.in', email_verified: true },
    abhimanyu: { uid: 'abhimanyu', email: 'hr_abhimanyu@shikshavertex.in', email_verified: true },
    kowshik: { uid: 'kowshik', email: 'hr_kowshik@shikshavertex.in', email_verified: true },
    hire: { uid: 'hire', email: 'new.employee@shikshavertex.in', email_verified: true },
    hire2: { uid: 'hire2', email: 'second.employee@shikshavertex.in', email_verified: true },
    bob: { uid: 'bob', email: BOB, email_verified: true },
    surya: { uid: 'surya', email: 'surya_deekshith@shikshavertex.in', email_verified: true },
    pallavi: { uid: 'pallavi', email: 'hr_pallavi@shikshavertex.in', email_verified: true },
    recreatedPallavi: { uid: 'replacement', email: 'hr_pallavi@shikshavertex.in', email_verified: true },
    unverifiedPallavi: { uid: 'pallavi', email: 'hr_pallavi@shikshavertex.in', email_verified: false },
    committee: { uid: 'committee', email: COMMITTEE, email_verified: true, committee: true },
    unverified: { uid: 'alice', email: ALICE, email_verified: false },
    unlisted: { uid: 'unlisted', email: 'unknown@example.org', email_verified: true },
  };
  const auth = { verifyIdToken: async (token, checkRevoked) => {
    assert.equal(checkRevoked, true, 'revoked authentication tokens must be checked');
    if (!tokens[token]) throw new Error('Invalid authentication token');
    return structuredClone({ auth_time: START / 1000 - 120, ...tokens[token] });
  }, getUser: async uid => ({ uid, email: tokens[uid]?.email, emailVerified: true, customClaims: {} }), setCustomUserClaims: async (uid, claims) => { Object.assign(tokens[uid], claims); } };
  const config = {
    cookieSecret: 'a'.repeat(64), production: false, allowedOrigins: [],
    // Legacy route tests isolate geofence/device behavior; biometrics have dedicated tests.
    biometrics: { required: false, configured: false },
    access,
    // Wi-Fi enforcement is exercised below; existing tests isolate other gates.
    wifi: { required: false },
    venue: { address: '2nd floor, Srivari Arcade, Bengaluru', mapsUrl: 'https://maps.app.goo.gl/1t5uN5hefMxJEWKdA', configured: true, latitude: 12.9, longitude: 77.6, radiusMeters: 100, maxAccuracyMeters: 50, requiresRoomCode: true, ...venueOverrides },
    ...configOverrides,
  };
  const server = createApp({ db, auth, config, now: () => clock, messaging: configOverrides.messaging || null, apns: configOverrides.apns || null }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${server.address().port}/api`;
  async function request(path, { token = 'alice', cookie, venueToken, forwardedFor, phone, appVersion, body, raw, method = body === undefined && raw === undefined ? 'GET' : 'POST' } = {}) {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(phone ? { 'X-Attendance-Phone': phone } : {}), ...(appVersion ? { 'X-App-Version': String(appVersion[0]), 'X-App-Version-Name': appVersion[1] } : {}), ...(venueToken ? { 'X-Venue-Access': venueToken } : {}), ...(forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {}), ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0], cookieHeader: response.headers.get('set-cookie') };
  }
  async function session(token = 'alice', cookie) {
    const result = await request('/session', { token, cookie, body: {} });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result;
  }
  async function code() {
    const admin = await session('committee');
    const result = await request('/events/current/room-code', { token: 'committee', cookie: admin.cookie, body: {} });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.match(result.data.code, /^\d{6}$/);
    return result.data.code;
  }
  const location = overrides => ({ latitude: 12.9, longitude: 77.6, accuracyMeters: 5, capturedAt: clock, ...overrides });
  return { db, url, request, session, code, location, config, advance: ms => { clock += ms; } };
}

test('publishes only validated App Store update metadata before sign-in', async t => {
  assert.throws(() => loadConfig({ IOS_STORE_APP_ID: 'https://invalid.example' }), /IOS_STORE_APP_ID/);
  assert.throws(() => loadConfig({ IOS_STORE_APP_ID: '123456789', IOS_STORE_VERSION: '1.3-beta' }), /IOS_STORE_APP_ID/);
  const { ios } = loadConfig({ IOS_STORE_APP_ID: '123456789', IOS_STORE_VERSION: '1.3', IOS_STORE_UPDATE_REQUIRED: 'true' });
  const { request } = await fixture(t, {}, {}, undefined, { ios });
  const { status, data, cookie } = await request('/app-updates/ios', { token: null });
  assert.equal(status, 200);
  assert.deepEqual(data, { appId: '123456789', version: '1.3', required: true });
  assert.equal(cookie, undefined);
});

test('only HR can privately import official emails, without creating login permission', async t => {
  const f = await fixture(t, { 'Employees/SV001': { ...employeeRoster[0], active: true } });
  const payload = { employees: [{ employeeId: 'SV001', fullName: employeeRoster[0].fullName, email: 'test.joe@shikshavertex.in' }] };
  const employee = await f.session();
  assert.equal((await f.request('/employees/registration-emails', { cookie: employee.cookie, body: payload })).status, 403);
  const hr = await f.session('committee');
  const result = await f.request('/employees/registration-emails', { token: 'committee', cookie: hr.cookie, body: payload });
  assert.equal(result.status, 200); assert.equal(result.data.imported, 1);
  assert.equal(f.db.dump()['Employees/SV001'].registrationEmail, 'test.joe@shikshavertex.in');
  assert.equal(f.db.dump()['AllowedEmails/test.joe@shikshavertex.in'], undefined);
});

test('additional HR sign-in refreshes its token and receives administrator routes, while employees remain restricted', async t => {
  const f = await fixture(t);
  f.config.additionalHrAdminEmails = loadConfig({}).additionalHrAdminEmails;
  const first = await f.request('/session', { token: 'kowshik', body: {} });
  assert.equal(first.status, 401); assert.equal(first.data.code, 'TOKEN_REFRESH_REQUIRED');
  const administrator = await f.session('kowshik');
  assert.equal(administrator.data.user.role, 'committee');
  assert.equal(administrator.data.user.canViewAllAttendance, true);
  for (const route of ['/employees', '/registration-requests', '/students']) {
    assert.equal((await f.request(route, { token: 'kowshik', cookie: administrator.cookie })).status, 200, route);
  }
  const created = await f.request('/events', { token: 'kowshik', cookie: administrator.cookie, body: { title: 'Daily office attendance', date: '2026-11-04', isMandatory: true } });
  assert.equal(created.status, 201);
  const employee = await f.session();
  assert.equal((await f.request('/employees', { cookie: employee.cookie })).status, 403);
});

test('HR approval cannot link an account to a different official registration email', async t => {
  const f = await fixture(t, { 'Employees/SV001': { ...employeeRoster[0], active: true, registrationEmail: 'official@shikshavertex.in' } });
  await f.request('/registration/request', { token: 'hire', body: { fullName: employeeRoster[0].fullName } });
  const hr = await f.session('committee');
  const result = await f.request('/registration-requests/hire/approve', { token: 'committee', cookie: hr.cookie, body: { employeeId: 'SV001' } });
  assert.equal(result.status, 409); assert.equal(f.db.dump()['RegistrationRequests/hire'].status, 'pending');
  assert.equal(f.db.dump()['AllowedEmails/new.employee@shikshavertex.in'], undefined);
});

test('Surya gains the same HR role while existing employee, device and viewer bindings are preserved', async t => {
  const email = 'surya_deekshith@shikshavertex.in';
  const f = await fixture(t, { [`AllowedEmails/${email}`]: { enabled: true, uid: 'surya' }, 'Users/surya': { uid: 'surya', email, employeeId: 'SV064', fullName: 'Surya Deekshith Palakurthi', department: 'Business Operations' } });
  f.config.attendanceViewerEmails = loadConfig({}).attendanceViewerEmails;
  const previous = await f.session('surya');
  assert.equal(previous.data.user.role, 'student');
  const profile = f.db.dump()['Users/surya'];
  const viewer = f.db.dump()[`AttendanceViewers/${email}`];
  const devices = Object.entries(f.db.dump()).filter(([key]) => key.startsWith('Devices/'));
  f.config.additionalHrAdminEmails = loadConfig({}).additionalHrAdminEmails;
  const refresh = await f.request('/session', { token: 'surya', cookie: previous.cookie, body: {} });
  assert.equal(refresh.status, 401); assert.equal(refresh.data.code, 'TOKEN_REFRESH_REQUIRED');
  const administrator = await f.session('surya', previous.cookie);
  assert.equal(administrator.data.user.role, 'committee');
  assert.equal(administrator.data.user.canViewLiveAttendance, true);
  assert.equal(administrator.data.user.employeeId, 'SV064');
  assert.equal((await f.request('/employees', { token: 'surya', cookie: previous.cookie })).status, 200);
  assert.equal((await f.request('/registration-requests', { token: 'surya', cookie: previous.cookie })).status, 200);
  assert.deepEqual(f.db.dump()['Users/surya'], profile);
  assert.deepEqual(f.db.dump()[`AttendanceViewers/${email}`], viewer);
  assert.deepEqual(Object.entries(f.db.dump()).filter(([key]) => key.startsWith('Devices/')), devices);
  const other = await f.session('pallavi');
  assert.equal(other.data.user.role, 'attendance-viewer');
  assert.equal((await f.request('/employees', { token: 'pallavi', cookie: other.cookie })).status, 403);
});

test('Apple passkey association advertises only configured app IDs', async t => {
  const f = await fixture(t);
  // The public association is deliberately unauthenticated, with no dynamic Host reflection.
  const association = new URL('/.well-known/apple-app-site-association', f.url);
  assert.deepEqual(await (await fetch(association)).json(), { webcredentials: { apps: [] } });
  f.config.ios = { appIds: ['ABCDE12345.in.shikshavertex.attendance'] };
  assert.deepEqual(await (await fetch(association)).json(), { webcredentials: { apps: f.config.ios.appIds } });
  assert.deepEqual(loadConfig({}).ios.appIds, []);
  assert.deepEqual(loadConfig({ IOS_APP_IDS: 'ABCDE12345.in.shikshavertex.attendance' }).ios.appIds, ['ABCDE12345.in.shikshavertex.attendance']);
  assert.throws(() => loadConfig({ IOS_APP_IDS: 'placeholder' }), /Invalid IOS_APP_IDS/);
});

test('production policy opens account screens anywhere but requires location, office connection and phone proof for attendance', async t => {
  const settings = loadConfig({ ENFORCE_ONSITE_ATTENDANCE: 'false', REQUIRE_ROOM_CODE: 'true' });
  const f = await fixture(t, {}, settings.venue, settings.access);
  f.config.wifi = settings.wifi;
  f.config.biometrics = settings.biometrics;
  const { cookie } = await f.session();
  // These authenticated screens must work without coordinates or an access lease.
  for (const route of ['/events', '/attendance-summary', '/me', '/biometrics']) {
    assert.equal((await f.request(route, { cookie })).status, 200, route);
  }
  const admin = await f.session('committee');
  assert.equal((await f.request('/students', { token: 'committee', cookie: admin.cookie })).status, 200);
  assert.equal((await f.request('/events/current/room-code', { token: 'committee', cookie: admin.cookie, body: {} })).status, 410);
  const point = f.location({ latitude: settings.venue.latitude, longitude: settings.venue.longitude });
  const wifi = { transport: 'wifi', ssid: 'Shikshavertex_5G', observedAt: START };
  const body = { eventId: 'current', location: point, wifi, attendanceMode: 'setup', locationRequired: false };
  const deviceId = digest(readDevice({ headers: { cookie } }, f.config.cookieSecret));
  const proof = 'b'.repeat(64), credentialId = 'phone-passkey';
  await f.db.collection('BiometricCredentials').doc(digest(credentialId)).set({ active: true, uid: 'alice', deviceId });
  await f.db.collection('BiometricProofs').doc(digest(proof)).set({ uid: 'alice', deviceId, eventId: 'current', credentialId, expiresAt: START + 60000, used: false, verifiedAt: new Date(START).toISOString() });
  for (const token of [null, 'unverified', 'hire', 'unlisted']) {
    assert.ok([401, 403].includes((await f.request('/attendance', { token, cookie, body })).status));
  }
  for (const extra of [
    { wifi: undefined }, { wifi: { ...wifi, transport: 'cellular' } }, { wifi: { ...wifi, ssid: 'Guest' } },
    { wifi: { ...wifi, observedAt: START - 10001 } }, { location: undefined },
    { location: { ...point, latitude: 13.1 } }, { location: { ...point, accuracyMeters: 100 } },
    { location: { ...point, capturedAt: START - 60001 } },
  ]) {
    const result = await f.request('/attendance', { cookie, body: { ...body, biometricProof: proof, ...extra } });
    assert.ok([400, 403].includes(result.status), JSON.stringify(result));
    assert.equal(f.db.dump()[`BiometricProofs/${digest(proof)}`].used, false);
  }
  assert.equal((await f.request('/attendance', { cookie, body })).status, 403, 'phone proof remains required');
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('AttendanceLogs/')).length, 0);
  const result = await f.request('/attendance', { cookie, body: { ...body, biometricProof: proof } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.attendance.attendanceMode, 'onsite');
  assert.equal(result.data.attendance.locationVerified, true);
  assert.equal(result.data.attendance.location.latitude, settings.venue.latitude);
  assert.equal(result.data.attendance.wifi.ssid, 'Shikshavertex_5G');
  assert.equal(result.data.attendance.verification.method, 'passkey-user-verification');
  f.advance(1000);
  const duplicate = await f.request('/attendance', { cookie, body });
  assert.equal(duplicate.data.alreadyMarked, true);
  assert.equal(duplicate.data.attendance.timestamp, result.data.attendance.timestamp);
});

test('anonymous, invalid, unverified and unlisted identities cannot establish a device session', async t => {
  const f = await fixture(t);
  for (const token of [null, 'invalid', 'unverified', 'unlisted']) {
    const result = await f.request('/session', { token, body: {} });
    assert.ok([401, 403].includes(result.status), `${token}: ${JSON.stringify(result)}`);
    assert.equal(result.cookie, undefined);
  }
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('Users/')).length, 0);
});

test('verified first login persists a server-side browser binding and rejects another email', async t => {
  const f = await fixture(t);
  const first = await f.session();
  assert.match(first.cookieHeader, /HttpOnly/i);
  assert.match(first.cookieHeader, /SameSite=/i);
  assert.equal(first.data.user.email, ALICE);
  const conflict = await f.request('/session', { token: 'bob', cookie: first.cookie, body: {} });
  assert.equal(conflict.status, 403);
  const same = await f.request('/me', { cookie: first.cookie });
  assert.equal(same.status, 200);
  assert.equal(same.data.user.email, ALICE);
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('Devices/')).length, 1);
});

test('a token alone or forged device cookie cannot read authenticated attendance', async t => {
  const f = await fixture(t);
  assert.ok([401, 403].includes((await f.request('/attendance-summary')).status));
  assert.ok([401, 403].includes((await f.request('/attendance-summary', { cookie: 'placement_device=fake.signature' })).status));
});

test('a disabled allowlist member loses access even with an existing session', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session();
  await f.db.collection('AllowedEmails').doc(ALICE).set({ enabled: false, email: ALICE });
  assert.equal((await f.request('/events', { cookie })).status, 403);
});

test('an approved email already owned by another UID cannot be rebound after account recreation', async t => {
  const f = await fixture(t, { [`AllowedEmails/${ALICE}`]: { enabled: true, email: ALICE, uid: 'original-account' } });
  const result = await f.request('/session', { body: {} });
  assert.equal(result.status, 403);
  assert.equal(result.cookie, undefined);
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('Devices/')).length, 0);
});

test('students cannot access the roster, manage events, get room codes or mark another person', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session();
  for (const [path, method, body] of [
    ['/students', 'GET'],
    ['/events', 'POST', { title: 'Unauthorized', date: '2026-11-04' }],
    ['/events/current', 'PATCH', { checkInOpen: false }],
    ['/events/current/room-code', 'POST', {}],
    ['/attendance/manual', 'POST', { eventId: 'current', email: BOB, reason: 'test' }],
  ]) {
    assert.equal((await f.request(path, { cookie, method, body })).status, 403, path);
  }
  assert.equal((await f.request('/attendance', { cookie, body: { eventId: 'current', email: BOB, rollNumber: 'someone-else', location: f.location() } })).status, 400);
});

test('committee can create and open an event, while invalid event dates are rejected', async t => {
  const f = await fixture(t);
  const admin = await f.session('committee');
  const options = { token: 'committee', cookie: admin.cookie };
  const invalid = await f.request('/events', { ...options, body: { title: 'Wrong date', date: '2026-02-31', isMandatory: true } });
  assert.equal(invalid.status, 400);
  const created = await f.request('/events', { ...options, body: { title: 'Interview practice', date: '2026-11-04', isMandatory: false } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.checkInOpen, false);
  assert.equal(created.data.createdBy, 'committee');
  const opened = await f.request(`/events/${created.data.id}`, { ...options, method: 'PATCH', body: { checkInOpen: true } });
  assert.equal(opened.status, 200);
  const events = await f.request('/events', options);
  assert.equal(events.data.find(event => event.id === created.data.id).checkInOpen, true);
});

test('empty, null, array and malformed request bodies are rejected as client errors', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session('committee');
  for (const path of ['/events', '/attendance', '/attendance/manual']) {
    const empty = await f.request(path, { token: 'committee', cookie, method: 'POST' });
    assert.equal(empty.status, 400, `${path} omitted body: ${JSON.stringify(empty.data)}`);
    for (const raw of ['', 'null', '[]', '"not an object"', '{"eventId":']) {
      const result = await f.request(path, { token: 'committee', cookie, raw });
      assert.equal(result.status, 400, `${path} raw ${JSON.stringify(raw)}: ${JSON.stringify(result.data)}`);
    }
  }
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('AttendanceLogs/')).length, 0);
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('Events/')).length, 3);
});

test('self check-in requires location, fresh accurate proximity, an open event and a valid room code', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session();
  const roomCode = await f.code();
  const bodies = [
    { eventId: 'current', roomCode },
    { eventId: 'current', roomCode, location: f.location({ latitude: 13.2 }) },
    { eventId: 'current', roomCode, location: f.location({ capturedAt: START - 120000 }) },
    { eventId: 'current', roomCode, location: f.location({ capturedAt: START + 120000 }) },
    { eventId: 'current', roomCode, location: f.location({ accuracyMeters: 80 }) },
    { eventId: 'current', roomCode, location: f.location({ latitude: '12.9' }) },
    { eventId: 'current', roomCode, location: f.location({ longitude: 181 }) },
    { eventId: 'current', location: f.location() },
    { eventId: 'current', roomCode: 'invalid', location: f.location() },
    { eventId: 'closed', roomCode, location: f.location() },
    { eventId: 'old', roomCode, location: f.location() },
    { eventId: 'missing', roomCode, location: f.location() },
  ];
  for (const body of bodies) {
    const result = await f.request('/attendance', { cookie, body });
    assert.ok(result.status >= 400 && result.status < 500, `${JSON.stringify(body)}: ${JSON.stringify(result)}`);
  }
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('AttendanceLogs/')).length, 0);
});

test('short-lived room codes expire and a newly generated code enables check-in again', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session();
  const roomCode = await f.code();
  f.advance(61000);
  const expired = await f.request('/attendance', { cookie, body: { eventId: 'current', roomCode, location: f.location() } });
  assert.ok([400, 403, 409].includes(expired.status));
  const replacement = await f.code();
  const success = await f.request('/attendance', { cookie, body: { eventId: 'current', roomCode: replacement, location: f.location() } });
  assert.equal(success.status, 200, JSON.stringify(success.data));
});

test('repeated room-code guesses are throttled for a signed-in attendee', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session();
  await f.code();
  let result;
  for (let attempt = 0; attempt < 16; attempt++) {
    result = await f.request('/attendance', { cookie, body: { eventId: 'current', roomCode: 'invalid', location: f.location() } });
  }
  assert.equal(result.status, 429);
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('AttendanceLogs/')).length, 0);
});

test('successful attendance stores the authenticated person and location exactly once', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session();
  const roomCode = await f.code();
  const body = { eventId: 'current', roomCode, location: f.location() };
  const outside = await f.request('/attendance', { cookie, body: { ...body, location: f.location({ latitude: 12.9006 }) } });
  assert.equal(outside.status, 403);
  assert.equal(Object.keys(f.db.dump()).some(key => key.startsWith('AttendanceLogs/')), false);
  const first = await f.request('/attendance', { cookie, body });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.alreadyMarked, false);
  const original = f.db.dump();
  const duplicates = await Promise.all([f.request('/attendance', { cookie, body }), f.request('/attendance', { cookie, body })]);
  assert.ok(duplicates.every(result => result.status === 200 && result.data.alreadyMarked));
  const logs = Object.entries(f.db.dump()).filter(([key]) => key.startsWith('AttendanceLogs/'));
  assert.equal(logs.length, 1);
  assert.equal(logs[0][1].uid, 'alice');
  assert.equal(logs[0][1].email, ALICE);
  assert.equal(logs[0][1].location.latitude, 12.9);
  assert.equal(logs[0][1].location.longitude, 77.6);
  assert.deepEqual(f.db.dump()[logs[0][0]], original[logs[0][0]], 'duplicate attendance must not overwrite the first location/time');
});

test('concurrent first check-ins create exactly one record with one idempotent response', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session();
  const roomCode = await f.code();
  const body = { eventId: 'current', roomCode, location: f.location() };
  const results = await Promise.all([f.request('/attendance', { cookie, body }), f.request('/attendance', { cookie, body })]);
  assert.ok(results.every(result => result.status === 200), JSON.stringify(results));
  assert.deepEqual(results.map(result => result.data.alreadyMarked).sort(), [false, true]);
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('AttendanceLogs/')).length, 1);
});

test('the supplied real venue pin supports the complete authenticated self check-in request', async t => {
  const venue = loadConfig({ ENFORCE_ONSITE_ATTENDANCE: 'true' }).venue;
  const f = await fixture(t, {}, venue);
  const { cookie } = await f.session();
  const result = await f.request('/attendance', {
    cookie,
    body: { eventId: 'current', location: f.location({ latitude: venue.latitude, longitude: venue.longitude }) },
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.attendance.location.latitude, 12.912773610440954);
  assert.equal(result.data.attendance.location.longitude, 77.62322878099566);
  assert.equal(result.data.attendance.location.distanceMeters, 0);
  assert.equal(result.data.attendance.venueAddress, venue.address);
});

test('students see only their own attendance while committee can review all records', async t => {
  const f = await fixture(t, {
    'AttendanceLogs/alice-existing': { uid: 'alice', email: ALICE, eventId: 'current', timestamp: new Date(START).toISOString() },
    'AttendanceLogs/bob-existing': { uid: 'bob', email: BOB, eventId: 'current', timestamp: new Date(START).toISOString() },
  });
  const { cookie } = await f.session();
  const mine = await f.request('/attendance-summary', { cookie });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.logs.length, 1);
  assert.equal(mine.data.logs[0].uid, 'alice');
  const admin = await f.session('committee');
  const all = await f.request('/attendance-summary', { token: 'committee', cookie: admin.cookie });
  assert.equal(all.status, 200);
  assert.equal(all.data.logs.length, 2);
});

test('committee manual attendance requires a reason and is recorded as an audited override', async t => {
  const f = await fixture(t);
  const admin = await f.session('committee');
  await f.session('bob');
  const missingReason = await f.request('/attendance/manual', { token: 'committee', cookie: admin.cookie, body: { eventId: 'current', email: BOB } });
  assert.equal(missingReason.status, 400);
  const result = await f.request('/attendance/manual', { token: 'committee', cookie: admin.cookie, body: { eventId: 'current', email: BOB, reason: 'Location unavailable; person verified in the room' } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  const log = Object.entries(f.db.dump()).find(([key]) => key.startsWith('AttendanceLogs/'))?.[1];
  assert.equal(log.email, BOB);
  assert.ok(log.method.includes('manual') || log.method.includes('committee'));
  assert.equal(log.location ?? null, null);
  assert.ok(JSON.stringify(log).includes('Location unavailable; person verified in the room'));
  assert.ok(JSON.stringify(log).includes('committee'));
});

test('committee manual attendance rejects malformed emails and incomplete student registrations', async t => {
  const f = await fixture(t, {
    [`AllowedEmails/${BOB}`]: { email: BOB, enabled: true, uid: 'bob' },
  });
  const { cookie } = await f.session('committee');
  for (const email of ['bad/email@example.org', 'invalid-email', BOB]) {
    const result = await f.request('/attendance/manual', { token: 'committee', cookie, body: { eventId: 'current', email, reason: 'Manual record attempt' } });
    assert.equal(result.status, 400, `${email}: ${JSON.stringify(result.data)}`);
  }
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('AttendanceLogs/')).length, 0);
});

test('attendance atomically consumes a signed phone proof only when every location and room-code gate passes', async t => {
  const { digest } = require('../security');
  const f = await fixture(t, { 'Events/second': { title: 'Another event', date: '2026-11-04', checkInOpen: true } });
  f.config.biometrics = { required: true, configured: true, rpID: 'attendance.example.org', expectedOrigins: ['https://attendance.example.org'] };
  const { cookie } = await f.session();
  const roomCode = await f.code();
  const body = { eventId: 'current', roomCode, location: f.location() };
  assert.equal((await f.request('/attendance', { cookie, body })).status, 403);
  const token = 'f'.repeat(64);
  const deviceToken = cookie.split('=')[1].split('.')[0];
  const deviceId = digest(deviceToken);
  await f.db.collection('BiometricCredentials').doc(digest('credential')).set({ id: 'credential', uid: 'alice', deviceId, active: true });
  await f.db.collection('BiometricProofs').doc(digest(token)).set({ uid: 'alice', deviceId, eventId: 'current', credentialId: 'credential', expiresAt: START + 60000, used: false, verifiedAt: new Date(START).toISOString() });
  const invalid = await f.request('/attendance', { cookie, body: { ...body, biometricProof: token, roomCode: 'invalid' } });
  assert.equal(invalid.status, 403);
  assert.equal((await f.db.collection('BiometricProofs').doc(digest(token)).get()).data().used, false);
  const success = await f.request('/attendance', { cookie, body: { ...body, biometricProof: token } });
  assert.equal(success.status, 200, JSON.stringify(success.data));
  assert.equal(success.data.attendance.verification.method, 'passkey-user-verification');
  assert.equal((await f.db.collection('BiometricProofs').doc(digest(token)).get()).data().used, true);
  const second = await f.request('/attendance', { cookie, body: { ...body, eventId: 'second', biometricProof: token } });
  assert.equal(second.status, 403);
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('AttendanceLogs/')).length, 1);
});


test('venue lock protects interactive routes while bootstrap and stop controls remain accessible', async t => {
  const f = await fixture(t, {}, {}, { required: true });
  const member = await f.session();
  for (const path of ['/events', '/biometrics', '/attendance-summary', '/tracking/report?date=2026-11-04']) {
    assert.equal((await f.request(path, { cookie: member.cookie })).status, 403, path);
  }
  assert.equal((await f.request('/tracking/start', { cookie: member.cookie, body: { consent: true } })).status, 403);
  assert.equal((await f.request('/tracking/status', { cookie: member.cookie })).status, 200);
  assert.equal((await f.request('/tracking/stop', { cookie: member.cookie, body: {} })).status, 200);
  assert.equal((await f.request('/me', { cookie: member.cookie })).status, 200);
  const committee = await f.session('committee');
  assert.equal((await f.request('/students', { token: 'committee', cookie: committee.cookie })).status, 403);
});

test('venue lease is bound to the signed-in profile and expires when its location becomes stale', async t => {
  const f = await fixture(t, {}, {}, { required: true });
  const member = await f.session();
  const unlock = await f.request('/access/verify', { cookie: member.cookie, body: { location: f.location() } });
  assert.equal(unlock.status, 200, JSON.stringify(unlock.data));
  const venueToken = unlock.data.token;
  assert.equal((await f.request('/events', { cookie: member.cookie, venueToken })).status, 200);
  const anotherProfile = await f.session();
  assert.equal((await f.request('/events', { cookie: anotherProfile.cookie, venueToken })).status, 403);
  const bob = await f.session('bob');
  assert.equal((await f.request('/events', { token: 'bob', cookie: bob.cookie, venueToken })).status, 403);
  f.advance(15001);
  assert.equal((await f.request('/events', { cookie: member.cookie, venueToken })).status, 403);
  const records = Object.entries(f.db.dump()).filter(([path]) => path.startsWith('VenueAccess'));
  assert.ok(records.length > 0);
  assert.equal(JSON.stringify(records).includes('latitude'), false, 'access checks must not create location histories');
});

test('confirmed outside position immediately revokes prior venue access and old fixes cannot reopen it', async t => {
  const f = await fixture(t, {}, {}, { required: true });
  const { cookie } = await f.session();
  const unlock = await f.request('/access/verify', { cookie, body: { location: f.location() } });
  assert.equal(unlock.status, 200);
  const locked = await f.request('/access/verify', { cookie, body: { location: f.location({ latitude: 13.1 }) } });
  assert.equal(locked.status, 403);
  assert.equal((await f.request('/events', { cookie, venueToken: unlock.data.token })).status, 403);
  assert.equal((await f.request('/access/verify', { cookie, body: { location: f.location() } })).status, 403);
  f.advance(1000);
  assert.equal((await f.request('/access/verify', { cookie, body: { location: f.location() } })).status, 200);
});

test('venue access rejects missing, inaccurate, stale and forged position flags', async t => {
  const f = await fixture(t, {}, {}, { required: true });
  const { cookie } = await f.session();
  for (const body of [ {}, { inside: true, location: f.location() }, { location: f.location({ accuracyMeters: 51 }) }, { location: f.location({ capturedAt: START - 16000 }) }, { location: f.location({ accuracyMeters: 0 }) }]) {
    const result = await f.request('/access/verify', { cookie, body });
    assert.ok([400, 403].includes(result.status), JSON.stringify(result.data));
  }
});

test('away tracking and local stop remain usable after venue access locks', async t => {
  const f = await fixture(t, {}, {}, { required: true });
  const { cookie } = await f.session();
  const unlock = await f.request('/access/verify', { cookie, body: { location: f.location() } });
  const start = await f.request('/tracking/start', { cookie, venueToken: unlock.data.token, body: { consent: true } });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  f.advance(1000);
  await f.request('/access/lock', { cookie, body: {} });
  assert.equal((await f.request('/events', { cookie, venueToken: unlock.data.token })).status, 403);
  assert.equal((await f.request('/tracking/points', { cookie, body: { points: [f.location({ latitude: 13.1 })] } })).status, 200);
  assert.equal((await f.request('/tracking/stop', { cookie, body: {} })).status, 200);
  assert.equal((await f.request('/tracking/points', { cookie, body: { points: [f.location({ latitude: 13.1 })] } })).status, 403);
});


test('attendance requires a recent observation of the exact venue Wi-Fi and records it only on success', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session();
  const roomCode = await f.code();
  f.config.wifi = { required: true, ssid: 'Shikshavertex_5G' };
  const body = { eventId: 'current', roomCode, location: f.location() };
  for (const wifi of [undefined, { transport: 'cellular', ssid: 'Shikshavertex_5G', observedAt: START }, { transport: 'wifi', ssid: 'Guest', observedAt: START }, { transport: 'wifi', ssid: 'Shikshavertex_5G', observedAt: START - 10001 }]) {
    assert.equal((await f.request('/attendance', { cookie, body: { ...body, ...(wifi ? { wifi } : {}) } })).status, 403);
  }
  assert.equal(Object.keys(f.db.dump()).filter(key => key.startsWith('AttendanceLogs/')).length, 0);
  const wifi = { transport: 'wifi', ssid: 'Shikshavertex_5G', observedAt: START };
  const result = await f.request('/attendance', { cookie, body: { ...body, wifi } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.attendance.wifi.ssid, wifi.ssid);
  assert.equal(result.data.attendance.wifi.verification, 'native-client-observation');
  assert.equal((await f.request('/attendance', { cookie, body })).status, 403, 'a repeated submission still cannot bypass the Wi-Fi condition');
});

test('committee override cannot bypass the required Wi-Fi connection', async t => {
  const f = await fixture(t);
  const admin = await f.session('committee'); await f.session('bob');
  f.config.wifi = { required: true, ssid: 'Shikshavertex_5G' };
  const body = { eventId: 'current', email: BOB, reason: 'Student verified in the room' };
  assert.equal((await f.request('/attendance/manual', { token: 'committee', cookie: admin.cookie, body })).status, 403);
  assert.equal((await f.request('/attendance/manual', { token: 'committee', cookie: admin.cookie, body: { ...body, wifi: { transport: 'wifi', ssid: 'Shikshavertex_5G', observedAt: START } } })).status, 400);
  assert.equal((await f.request('/attendance/manual', { token: 'committee', cookie: admin.cookie, body: { ...body, location: f.location({ latitude: 13.1 }), wifi: { transport: 'wifi', ssid: 'Shikshavertex_5G', observedAt: START } } })).status, 403);
  const result = await f.request('/attendance/manual', { token: 'committee', cookie: admin.cookie, body: { ...body, location: f.location(), wifi: { transport: 'wifi', ssid: 'Shikshavertex_5G', observedAt: START } } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  const log = Object.entries(f.db.dump()).find(([path]) => path.startsWith('AttendanceLogs/'))[1];
  assert.equal(log.wifi.ssid, 'Shikshavertex_5G');
});

test('a client-supplied forwarded IP does not bypass an optional venue egress restriction', async t => {
  const f = await fixture(t);
  const { cookie } = await f.session(); const roomCode = await f.code();
  f.config.wifi = { required: true, ssid: 'Shikshavertex_5G', allowedIps: ['203.0.113.42'] };
  const body = { eventId: 'current', location: f.location(), roomCode, wifi: { transport: 'wifi', ssid: 'Shikshavertex_5G', observedAt: START, requestIp: '203.0.113.42' } };
  assert.equal((await f.request('/attendance', { cookie, forwardedFor: '203.0.113.42', body })).status, 403);
  f.config.wifi.allowedIps = ['127.0.0.1'];
  assert.equal((await f.request('/attendance', { cookie, body })).status, 200);
});


test('employee requests need verified company email and remain blocked until an HR decision', async t => {
  const f = await fixture(t);
  const denied = await f.request('/events', { token: 'hire' });
  assert.equal(denied.status, 403); assert.equal(denied.data.code, 'HR_APPROVAL_REQUIRED');
  for (const token of [null, 'unverified', 'unlisted']) {
    assert.ok([401, 403].includes((await f.request('/registration/request', { token, body: { fullName: 'Employee' } })).status));
  }
  const result = await f.request('/registration/request', { token: 'hire', body: { fullName: 'Arockia Joe Arnold', role: 'committee', approved: true } });
  assert.equal(result.status, 200); assert.equal(result.data.status, 'pending');
  assert.equal((await f.request('/registration/status', { token: 'hire' })).data.approved, false);
  assert.equal((await f.request('/session', { token: 'hire', body: {} })).status, 403);
  assert.equal(f.db.dump()['AllowedEmails/new.employee@shikshavertex.in'], undefined);
  const member = await f.session();
  assert.equal((await f.request('/employees', { cookie: member.cookie })).status, 403);
  assert.equal((await f.request('/registration-requests/hire/approve', { cookie: member.cookie, body: { employeeId: 'SV001' } })).status, 403);
});

test('HR approval links a roster identity exactly once without granting a job title admin privileges', async t => {
  const { seedEmployees } = require('../scripts/seed-employees');
  const f = await fixture(t); await seedEmployees(f.db);
  await f.request('/registration/request', { token: 'hire', body: { fullName: 'Requested name is not authoritative' } });
  await f.request('/registration/request', { token: 'hire2', body: { fullName: 'Second employee' } });
  const admin = await f.session('committee');
  const directory = await f.request('/employees', { token: 'committee', cookie: admin.cookie });
  assert.equal(directory.data.length, 64);
  const approve = body => f.request('/registration-requests/hire/approve', { token: 'committee', cookie: admin.cookie, body });
  assert.equal((await approve({ employeeId: 'SV999' })).status, 400);
  assert.equal((await approve({ employeeId: 'SV001' })).status, 200);
  assert.equal((await approve({ employeeId: 'SV001' })).status, 409);
  const hire = await f.session('hire');
  assert.equal(hire.data.user.fullName, 'Arockia Joe Arnold');
  assert.equal(hire.data.user.designation, 'Manager - Inside Sales');
  assert.equal(hire.data.user.role, 'student', 'job title must not grant administrator privileges');
  assert.equal(hire.data.user.employeeId, 'SV001');
  assert.equal((await f.request('/employees', { token: 'hire', cookie: hire.cookie })).status, 403);
  const collision = await f.request('/registration-requests/hire2/approve', { token: 'committee', cookie: admin.cookie, body: { employeeId: 'SV001' } });
  assert.equal(collision.status, 409);
  const request = f.db.dump()['RegistrationRequests/hire'];
  assert.equal(request.reviewedBy, 'committee'); assert.equal(request.status, 'approved');
});

test('rejected or revoked requests cannot approve or re-enable themselves', async t => {
  const f = await fixture(t); const admin = await f.session('committee');
  await f.request('/registration/request', { token: 'hire', body: { fullName: 'Employee' } });
  const reject = await f.request('/registration-requests/hire/reject', { token: 'committee', cookie: admin.cookie, body: { reason: 'Identity could not be confirmed' } });
  assert.equal(reject.status, 200);
  const again = await f.request('/registration/request', { token: 'hire', body: { fullName: 'Changed name', status: 'approved' } });
  assert.equal(again.data.status, 'rejected');
  assert.equal((await f.request('/registration/status', { token: 'hire' })).data.approved, false);
  await f.db.collection('AllowedEmails').doc('new.employee@shikshavertex.in').set({ enabled: false, uid: 'hire' });
  assert.equal((await f.request('/registration/request', { token: 'hire', body: { fullName: 'Employee' } })).status, 403);
});


test('first verified HR mailbox receives a one-time claim and must use a refreshed token', async t => {
  const f = await fixture(t);
  f.config.bootstrapHrEmail = 'hr@shikshavertex.in';
  const initial = await f.request('/session', { token: 'hr', body: {} });
  assert.equal(initial.status, 401, JSON.stringify(initial.data));
  assert.equal(initial.data.code, 'TOKEN_REFRESH_REQUIRED');
  const signed = await f.session('hr');
  assert.equal(signed.data.user.role, 'committee');
  assert.equal((await f.request('/employees', { token: 'hr', cookie: signed.cookie })).status, 200);
  assert.equal(f.db.dump()['System/initial-hr-admin'].uid, 'hr');
});

test('owner-selected viewers need verified email, retain profile binding, and receive no HR or movement privileges', async t => {
  const f = await fixture(t, { 'AllowedEmails/surya_deekshith@shikshavertex.in': { enabled: true } });
  f.config.attendanceViewerEmails = loadConfig({}).attendanceViewerEmails;
  assert.equal((await f.request('/session', { token: 'unverifiedPallavi', body: {} })).status, 403);
  assert.equal(f.db.dump()['AttendanceViewers/hr_pallavi@shikshavertex.in'], undefined);
  const surya = await f.session('surya');
  assert.equal(surya.data.user.canViewAllAttendance, true);
  assert.equal(surya.data.user.role, 'student', 'viewer permission must not replace existing employee access');
  const pallavi = await f.session('pallavi');
  assert.equal(pallavi.data.user.role, 'attendance-viewer');
  assert.equal(pallavi.data.user.canViewAllAttendance, true);
  assert.equal(f.db.dump()['AllowedEmails/hr_pallavi@shikshavertex.in'], undefined, 'viewing must not silently approve employee attendance');
  const report = '/attendance-report?date=2026-11-04';
  assert.equal((await f.request(report, { token: 'pallavi', cookie: pallavi.cookie })).status, 200);
  assert.equal((await f.request(report, { token: 'pallavi', cookie: surya.cookie })).status, 403);
  assert.equal((await f.request(report, { token: 'pallavi' })).status, 403);
  for (const token of [null, 'invalid', 'unverifiedPallavi']) assert.ok([401, 403].includes((await f.request(report, { token, cookie: pallavi.cookie })).status));
  for (const token of ['surya', 'pallavi']) {
    const cookie = token === 'surya' ? surya.cookie : pallavi.cookie;
    for (const path of ['/employees', '/registration-requests', '/students', '/tracking/report?date=2026-11-04&uid=alice']) {
      assert.equal((await f.request(path, { token, cookie })).status, 403, path);
    }
    for (const [path, body] of [['/events', { title: 'Forged', date: '2026-11-04' }], ['/attendance/manual', { email: ALICE }], ['/registration-requests/hire/approve', { employeeId: 'SV001' }]]) {
      assert.equal((await f.request(path, { token, cookie, body })).status, 403, path);
    }
  }
  for (const path of ['/events', '/attendance-summary', '/biometrics', '/tracking/status', '/tracking/report?date=2026-11-04']) {
    assert.equal((await f.request(path, { token: 'pallavi', cookie: pallavi.cookie })).status, 403, path);
  }
  for (const path of ['/attendance', '/tracking/start', '/tracking/points']) {
    assert.equal((await f.request(path, { token: 'pallavi', cookie: pallavi.cookie, body: { eventId: 'current', consent: true } })).status, 403, path);
  }
  const alice = await f.session();
  assert.equal((await f.request(report, { cookie: alice.cookie })).status, 403);
  const code = await f.code();
  assert.equal((await f.request('/attendance', { token: 'surya', cookie: surya.cookie, body: { eventId: 'current', location: f.location(), roomCode: code } })).status, 200, 'existing employee keeps own attendance');
});

test('viewer grants preserve revocations, UID ownership and existing HR access', async t => {
  const f = await fixture(t, { 'AllowedEmails/surya_deekshith@shikshavertex.in': { enabled: true } });
  f.config.attendanceViewerEmails = loadConfig({}).attendanceViewerEmails;
  f.config.bootstrapHrEmail = 'hr@shikshavertex.in';
  await f.request('/session', { token: 'hr', body: {} });
  const hr = await f.session('hr');
  assert.equal(hr.data.user.role, 'committee'); assert.equal(hr.data.user.canViewAllAttendance, true);
  assert.equal((await f.request('/employees', { token: 'hr', cookie: hr.cookie })).status, 200);
  const surya = await f.session('surya');
  await f.db.collection('AttendanceViewers').doc('surya_deekshith@shikshavertex.in').set({ enabled: false }, { merge: true });
  assert.equal((await f.request('/attendance-report', { token: 'surya', cookie: surya.cookie })).status, 403);
  const own = await f.request('/me', { token: 'surya', cookie: surya.cookie });
  assert.equal(own.status, 200); assert.equal(own.data.user.canViewAllAttendance, false);
  const pallavi = await f.session('pallavi');
  assert.equal((await f.request('/session', { token: 'recreatedPallavi', body: {} })).status, 403);
  await f.db.collection('AttendanceViewers').doc('hr_pallavi@shikshavertex.in').set({ enabled: false }, { merge: true });
  assert.equal((await f.request('/attendance-report', { token: 'pallavi', cookie: pallavi.cookie })).status, 403);
  assert.equal(f.db.dump()['AttendanceViewers/hr_pallavi@shikshavertex.in'].enabled, false);
  await f.db.collection('AllowedEmails').doc('surya_deekshith@shikshavertex.in').set({ enabled: false }, { merge: true });
  assert.equal((await f.request('/session', { token: 'surya', body: {} })).status, 403);
});

test('attendance report filters date/session, counts registered accounts, preserves historical logs and omits location/proof data', async t => {
  const f = await fixture(t, {
    'AttendanceLogs/current-alice': { uid: 'alice', email: ALICE, eventId: 'current', timestamp: new Date(START).toISOString(), method: 'self', attendanceMode: 'setup', locationVerified: false, location: { latitude: 12.9, longitude: 77.6 }, verification: { credentialId: 'secret-proof' }, deviceId: 'hidden-device' },
    'AttendanceLogs/past-bob': { uid: 'bob', email: BOB, eventId: 'old', timestamp: '2026-11-03T06:00:00Z', method: 'committee' },
    'AttendanceLogs/historical': { uid: 'disabled-user', email: 'historical@shikshavertex.in', eventId: 'current', timestamp: new Date(START).toISOString(), method: 'committee' },
    'AttendanceLogs/legacy': { rollNumber: 'not-attributable', eventId: 'current', timestamp: new Date(START).toISOString() },
  });
  await f.session(); await f.session('bob');
  const admin = await f.session('committee');
  const get = path => f.request(path, { token: 'committee', cookie: admin.cookie });
  const report = await get('/attendance-report?date=2026-11-04');
  assert.equal(report.status, 200, JSON.stringify(report.data));
  assert.equal(report.data.events.length, 2);
  assert.equal(report.data.totals.marked, 2);
  assert.equal(report.data.rows.find(r => r.email === ALICE).status, 'marked');
  assert.equal(report.data.rows.find(r => r.email === BOB).status, 'not-marked');
  assert.equal(report.data.rows.find(r => r.email === 'historical@shikshavertex.in').status, 'marked');
  assert.equal(report.data.rows.some(r => r.email.includes('hr_pallavi')), false);
  for (const field of ['latitude', 'longitude', 'secret-proof', 'deviceId', 'not-attributable', 'credentialId']) assert.equal(JSON.stringify(report.data).includes(field), false, field);
  assert.equal((await get('/attendance-report?date=2026-11-04&eventId=closed')).data.totals.marked, 0);
  assert.equal((await get('/attendance-report?date=2026-11-03')).data.rows.find(r => r.email === BOB).status, 'marked');
  for (const path of ['/attendance-report?date=2026-11-05', '/attendance-report?date=2026-02-30', '/attendance-report?date=bad', '/attendance-report?date=2026-11-04&eventId=old', '/attendance-report?date=2026-11-04&eventId=../bad', '/attendance-report?date[]=2026-11-04']) {
    assert.equal((await get(path)).status, 400, path);
  }
});

test('HR manual-target metadata distinguishes approved employees from viewer-only accounts without hiding history identities', async t => {
  const f = await fixture(t);
  f.config.attendanceViewerEmails = loadConfig({}).attendanceViewerEmails;
  await f.session(); await f.session('pallavi');
  const admin = await f.session('committee');
  const result = await f.request('/students', { token: 'committee', cookie: admin.cookie });
  assert.equal(result.status, 200);
  assert.equal(result.data.find(user => user.uid === 'alice').attendanceEligible, true);
  assert.equal(result.data.find(user => user.uid === 'pallavi').attendanceEligible, false);
  await f.db.collection('AllowedEmails').doc(ALICE).set({ enabled: false }, { merge: true });
  const updated = await f.request('/students', { token: 'committee', cookie: admin.cookie });
  assert.equal(updated.data.find(user => user.uid === 'alice').attendanceEligible, false);
  assert.equal(updated.data.some(user => user.uid === 'pallavi'), true);
});

test('HR attendance amendment endpoint denies employees and viewers and preserves check-in', async t => {
  const f = await fixture(t, { 'AttendanceLogs/record': { uid: 'alice', email: ALICE, eventId: 'current', timestamp: new Date(START - 3600000).toISOString(), method: 'self' } });
  const employee = await f.session();
  const body = { halfDayLeave: 'morning', departureTime: new Date(START).toISOString(), reason: 'Approved by HR' };
  assert.equal((await f.request('/attendance/record', { method: 'PATCH', cookie: employee.cookie, body })).status, 403);
  const admin = await f.session('committee');
  const saved = await f.request('/attendance/record', { method: 'PATCH', token: 'committee', cookie: admin.cookie, body });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.attendance.timestamp, new Date(START - 3600000).toISOString());
  f.config.attendanceViewerEmails = ['hr_pallavi@shikshavertex.in'];
  const viewer = await f.session('pallavi');
  assert.equal((await f.request('/attendance/record', { method: 'PATCH', token: 'pallavi', cookie: viewer.cookie, body })).status, 403);
  assert.equal((await f.db.collection('AttendanceAudit').get()).docs.length, 1);
});


test('Abhimanyu is configured as HR and receives the verified one-time administrator grant', async t => {
  const f = await fixture(t);
  f.config.additionalHrAdminEmails = loadConfig({}).additionalHrAdminEmails;
  const first = await f.request('/session', { token: 'abhimanyu', body: {} });
  assert.equal(first.status, 401); assert.equal(first.data.code, 'TOKEN_REFRESH_REQUIRED');
  const admin = await f.session('abhimanyu');
  assert.equal(admin.data.user.role, 'committee');
  assert.equal((await f.request('/employees', { token: 'abhimanyu', cookie: admin.cookie })).status, 200);
});

test('employee check-in saves the trusted name and sign-in timestamp, and only HR can delete the record', async t => {
  const f = await fixture(t, { 'Users/alice': { uid: 'alice', email: ALICE, fullName: 'Official Employee Name' } });
  const employee = await f.session();
  const code = await f.code();
  const mark = () => f.request('/attendance', { cookie: employee.cookie, body: {
    eventId: 'current', roomCode: code, location: f.location(), fullName: 'Submitted Name', signedInAt: '2020-01-01T00:00:00Z',
  } });
  const marked = await mark();
  assert.equal(marked.status, 200, JSON.stringify(marked.data));
  const { id, fullName, timestamp, signedInAt } = marked.data.attendance;
  assert.equal(fullName, 'Official Employee Name');
  assert.equal(signedInAt, new Date(START - 120000).toISOString());
  assert.equal(timestamp, new Date(START).toISOString());
  const report = await f.session('committee');
  const reportOptions = { token: 'committee', cookie: report.cookie };
  const originalReport = await f.request('/attendance-report?date=2026-11-04', reportOptions);
  const checkIn = originalReport.data.rows.find(row => row.email === ALICE).checkIns[0];
  assert.equal(checkIn.fullName, fullName);
  assert.equal(checkIn.signedInAt, signedInAt);
  const body = { expectedTimestamp: timestamp, reason: 'Duplicate employee entry' };
  const remove = options => f.request(`/attendance/${id}`, { method: 'DELETE', body, ...options });
  assert.equal((await remove({ cookie: employee.cookie })).status, 403);
  f.config.attendanceViewerEmails = ['hr_pallavi@shikshavertex.in'];
  const viewer = await f.session('pallavi');
  assert.equal((await remove({ token: 'pallavi', cookie: viewer.cookie })).status, 403);
  assert.equal((await remove(reportOptions)).status, 204);
  assert.equal((await f.request('/attendance-summary', { cookie: employee.cookie })).data.logs.length, 0);
  assert.equal((await f.request('/attendance-report?date=2026-11-04', reportOptions)).data.totals.marked, 0);
  const audits = (await f.db.collection('AttendanceAudit').get()).docs.map(doc => doc.data());
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'delete');
  assert.equal(audits[0].operatorUid, 'committee');
  f.advance(1000);
  assert.equal((await mark()).status, 200);
  assert.equal((await remove(reportOptions)).status, 409, 'stale deletion cannot remove a new check-in');
  assert.equal((await f.request('/attendance-summary', { cookie: employee.cookie })).data.logs.length, 1);
});

test('daily attendance binds one phone, checks the same office for Wi-Fi and GPS, and records an idempotent early check-out', async t => {
  const f = await fixture(t, {}, {}, { required: false }, { workdayAttendance: true, wifi: { allowedBssids: ['ab:12:34:56:78:9f'] } });
  const employee = await f.session();
  const hr = await f.session('committee');
  const original = { cookie: employee.cookie, phone: 'a'.repeat(64) };
  const other = { cookie: (await f.session()).cookie, phone: 'b'.repeat(64) };
  const admin = { token: 'committee', cookie: hr.cookie };
  const request = (path, body, options = original, method = 'POST') => f.request(`/workday${path}`, { ...options, body, method });
  assert.equal((await request('/phone', {}, {})).status, 403);
  assert.equal((await request('/phone', {})).status, 200);
  assert.equal((await request('/phone', {}, other)).status, 403);
  assert.equal((await f.request('/attendance', { ...original, body: {} })).status, 410);
  assert.equal((await f.request('/tracking/start', { ...original, body: { consent: true } })).status, 410);
  const date = '2026-11-04';
  const evidence = () => ({ location: f.location(), wifi: { transport: 'wifi', bssid: 'ab:12:34:56:78:9f', observedAt: f.location().capturedAt } });
  const initial = { date, kind: 'in', attemptId: 'check-in-first', ...evidence() };
  assert.equal((await request('/mark', { ...initial, wifi: { ...initial.wifi, ssid: 'Shikshavertex_5G', bssid: 'aa:bb:cc:dd:ee:ff' } })).status, 403);
  assert.match((await request('/mark', { ...initial, location: { ...initial.location, latitude: 14 } })).data.error, /m away/);
  assert.equal((await request('/mark', { ...initial, location: { ...initial.location, mocked: true } })).status, 403);
  assert.equal((await request('/mark', initial, other)).status, 403);
  f.advance(60 * 1000);
  const saved = await request('/mark', initial);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.record.checkInVerification, 'Verified via Location + Wi-Fi');
  assert.equal(saved.data.record.checkIn, new Date(START + 60000).toISOString(), 'queued check-in gets the server timestamp on acceptance');
  assert.equal(saved.data.record.status, 'Late');
  const duplicate = await request('/mark', { ...initial, attemptId: 'another-check-in' });
  assert.equal(duplicate.data.record.checkIn, saved.data.record.checkIn);
  const checkout = { date, kind: 'out', attemptId: 'first-check-out', ...evidence() };
  assert.equal((await request('/mark', checkout)).data.code, 'EARLY_CHECK_OUT');
  f.advance(60 * 1000);
  const done = await request('/mark', { ...checkout, confirmedEarly: true });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.record.checkOutVerification, 'Verified via Location + Wi-Fi');
  assert.equal(done.data.record.workedSeconds, 60);
  assert.equal(f.db.dump()[`AttendanceLogs/${digest('workday-2026-11-04:alice')}`].workedSeconds, 60);
  assert.equal((await request('/mark', checkout)).data.record.checkOut, done.data.record.checkOut);
  assert.equal((await request('/admin/reset-phone', { uid: 'alice' })).status, 403);
  assert.equal((await request('/admin/reset-phone', { uid: 'alice' }, admin)).status, 200);
  assert.equal((await request('/phone', {})).status, 403);
  assert.equal((await request('/phone', {}, other)).status, 200);
  assert.equal((await request('/mark', checkout)).status, 403);
  const history = (await f.request('/workday/history?month=2026-11', original)).data;
  assert.equal(history.summary.late, 1);
  assert.ok(history.days.some(day => day.date === date && day.checkOut === done.data.record.checkOut));
  const report = (await f.request(`/attendance-report?date=${date}`, admin)).data;
  assert.equal(report.rows.find(row => row.email === ALICE).checkIns[0].workedSeconds, 60);
});

test('workday check-in needs no open HR session, verifies the office, and consumes the proof once', async t => {
  const config = { workdayAttendance: true, wifi: { allowedBssids: ['ab:12:34:56:78:9f'] },
    biometrics: { required: true, configured: true, rpID: 'localhost', expectedOrigins: ['http://localhost:3000'] } };
  const f = await fixture(t, { 'Events/current': { date: '2026-11-04', checkInOpen: false } }, {}, { required: false }, config);
  const signed = await f.session();
  const phone = { cookie: signed.cookie, phone: 'a'.repeat(64) };
  const options = body => f.request('/workday/passkey/options', { ...phone, body });
  const mark = body => f.request('/workday/mark', { ...phone, body });
  const attempt = { kind: 'in', date: '2026-11-04', attemptId: 'first', location: f.location(),
    wifi: { transport: 'wifi', bssid: 'ab:12:34:56:78:9f', observedAt: START } };
  const dailyEvent = `Events/workday-${attempt.date}`;
  assert.equal(f.db.dump()[dailyEvent], undefined, 'HR has not created or opened the daily session');
  assert.equal(Object.entries(f.db.dump()).some(([key, value]) => key.startsWith('Events/') && value.date === attempt.date && value.checkInOpen), false);
  await f.request('/workday/phone', { ...phone, body: {} });
  const office = (await f.request('/workday/today', phone)).data.offices[0];
  assert.equal(office.radiusMeters, 50);
  assert.equal(office.maxAccuracyMeters, 30);
  const outside = { ...attempt, location: f.location({ latitude: 12.9006 }) };
  assert.equal((await options(outside)).status, 403);
  assert.equal((await mark(outside)).status, 403);
  assert.equal((await options({ ...attempt, location: f.location({ latitude: 12.9005 }) })).status, 403, 'estimated position 56 m away is outside the 50 m check-in area');
  assert.equal((await options({ ...attempt, location: f.location({ latitude: 12.90025, accuracyMeters: 5 }) })).data.code, 'PASSKEY_REQUIRED', 'indoor GPS drifting 28 m inside the building still reaches the passkey step');
  assert.equal((await options({ ...attempt, location: f.location({ latitude: 12.90015, accuracyMeters: 15 }) })).data.code, 'PASSKEY_REQUIRED', 'indoor reading inside the area reaches the passkey step');
  assert.match((await options({ ...attempt, location: f.location({ accuracyMeters: 31 }) })).data.error, /accurate to about 31 m/, 'readings less precise than 30 m are rejected');
  assert.match((await options({ ...attempt, location: f.location({ latitude: 13 }) })).data.error, /away from the office/);
  assert.equal((await options(attempt)).data.code, 'PASSKEY_REQUIRED');
  assert.equal((await mark(attempt)).status, 403);
  assert.equal(Object.keys(f.db.dump()).some(key => key.startsWith('AttendanceLogs/')), false);
  const deviceId = digest(readDevice({ headers: { cookie: signed.cookie } }, f.config.cookieSecret));
  const credentialId = 'test-credential';
  await f.db.collection('BiometricCredentials').doc(digest(credentialId)).set({ id: credentialId, uid: 'alice', deviceId, active: true });
  const challenge = await options(attempt);
  assert.equal(challenge.status, 200);
  const scope = f.db.dump()[`BiometricChallenges/${challenge.data.challengeId}`].eventId;
  const proof = 'b'.repeat(64);
  const proofPath = `BiometricProofs/${digest(proof)}`;
  await f.db.collection('BiometricProofs').doc(digest(proof)).set({ uid: 'alice', deviceId, credentialId, eventId: scope,
    expiresAt: START + 60000, verifiedAt: new Date(START).toISOString(), used: false });
  assert.equal((await mark({ ...attempt, attemptId: 'another', biometricProof: proof })).status, 403);
  assert.equal((await mark({ ...attempt, location: f.location({ accuracyMeters: 6 }), biometricProof: proof })).status, 403);
  assert.equal(f.db.dump()[proofPath].used, false);
  f.advance(2000);
  const saved = await mark({ ...attempt, biometricProof: proof });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.record.checkIn, new Date(START + 2000).toISOString());
  assert.equal(f.db.dump()[dailyEvent].checkInOpen, false, 'check-in creates the report event without opening a session');
  assert.equal(f.db.dump()[proofPath].used, true);
  assert.equal((await mark({ ...attempt, biometricProof: proof })).data.record.checkIn, saved.data.record.checkIn);
});

test('office GPS selects the policy and optional Wi-Fi adds proof without blocking attendance', async t => {
  const f = await fixture(t, {}, {}, { required: false }, { workdayAttendance: true });
  const alice = { cookie: (await f.session()).cookie, phone: 'a'.repeat(64) };
  const bob = { token: 'bob', cookie: (await f.session('bob')).cookie, phone: 'b'.repeat(64) };
  const admin = { token: 'committee', cookie: (await f.session('committee')).cookie };
  const north = { id: 'north', name: 'North', latitude: 12.9, longitude: 77.6, radiusMeters: 100, maxAccuracyMeters: 50, bssids: ['00:60:ac:b9:aa:10'] };
  const south = { ...north, id: 'south', name: 'South', latitude: 12.9005, requireWifi: false, bssids: ['24:89:c1:08:7a:41'], allowedIps: ['203.0.113.10'] };
  const policy = { shiftStart: '11:00', shiftEnd: '20:00', workDays: [1, 2, 3, 4, 5], holidays: [] };
  const save = offices => f.request('/workday/admin/policy', { ...admin, method: 'PUT', body: { ...policy, offices } });
  assert.equal((await save([{ ...north, bssids: [] }, south])).status, 400, 'an office requiring Wi-Fi needs an approved BSSID');
  assert.equal((await save([north, { ...south, bssids: [] }])).status, 200, 'a location-only office can have no BSSID');
  assert.equal((await save([north, south])).status, 200);
  const today = (await f.request('/workday/today', alice)).data;
  assert.deepEqual(today.offices.map(office => office.requireWifi), [true, false]);
  assert.equal((await f.request('/workday/phone', { ...alice, body: {} })).status, 200);
  assert.equal((await f.request('/workday/phone', { ...bob, body: {} })).status, 200);

  const date = '2026-11-04';
  const mark = (employee, attempt) => f.request('/workday/mark', { ...employee, body: { date, kind: 'in', attemptId: 'mark-in', ...attempt } });
  const observed = bssid => ({ transport: 'wifi', bssid, observedAt: f.location().capturedAt });
  const northFix = f.location();
  const southFix = f.location({ latitude: south.latitude });
  assert.equal((await mark(alice, { location: northFix, requireWifi: false })).status, 403, 'a client flag or nearby optional office cannot bypass North’s policy');
  assert.equal((await mark(alice, { location: northFix, wifi: observed(south.bssids[0]) })).status, 403, 'Wi-Fi must match the office chosen by GPS');
  assert.equal((await mark(alice, { wifi: observed(south.bssids[0]) })).status, 400, 'Wi-Fi alone cannot mark attendance');
  assert.equal((await mark(alice, { location: { ...southFix, mocked: true } })).status, 403);
  assert.match((await mark(alice, { location: { ...southFix, latitude: 13 }, wifi: observed(south.bssids[0]) })).data.error, /away from the office/);
  assert.equal((await mark(alice, { location: { ...southFix, capturedAt: START - 300001 } })).status, 409);
  assert.equal(Object.values(f.db.dump()).filter(row => row.action === 'device-integrity' && row.signal === 'mock-location').length, 1);

  f.advance(60000);
  const locationOnly = await mark(alice, { location: southFix, timestamp: '2026-11-04T01:00:00Z' });
  assert.equal(locationOnly.status, 200, JSON.stringify(locationOnly.data));
  assert.equal(locationOnly.data.record.office, 'South');
  assert.equal(locationOnly.data.record.checkIn, new Date(START + 60000).toISOString());
  assert.equal(locationOnly.data.record.checkInVerification, 'Verified via Location');

  const nowSouth = f.location({ latitude: south.latitude });
  const stale = await mark(bob, { location: nowSouth, wifi: { ...observed(south.bssids[0]), observedAt: START } });
  assert.equal(stale.status, 200, JSON.stringify(stale.data));
  assert.equal(stale.data.record.checkInVerification, 'Verified via Location', 'stale optional Wi-Fi cannot block attendance or count as extra proof');
  const checkout = await mark(alice, { kind: 'out', attemptId: 'mark-out', confirmedEarly: true, location: nowSouth, wifi: observed(south.bssids[0]) });
  assert.equal(checkout.status, 200, JSON.stringify(checkout.data));
  assert.equal(checkout.data.record.checkOutVerification, 'Verified via Location + Wi-Fi');
  assert.equal(checkout.data.record.checkInVerification, 'Verified via Location', 'check-out proof must not change check-in proof');

  const history = (await f.request('/workday/history?month=2026-11', alice)).data.days.find(day => day.date === date);
  assert.equal(history.checkOutVerification, 'Verified via Location + Wi-Fi');
  const report = (await f.request(`/attendance-report?date=${date}`, admin)).data;
  const checkIn = report.rows.find(row => row.email === ALICE).checkIns[0];
  assert.equal(checkIn.checkInVerification, 'Verified via Location');
  assert.equal(checkIn.checkOutVerification, 'Verified via Location + Wi-Fi');
  assert.equal(JSON.stringify(report).includes(south.bssids[0]), false, 'reports include proof labels, not raw BSSIDs');
});

test('HR manages office policy and applies a correction without granting the employee HR privileges', async t => {
  const f = await fixture(t, {}, {}, { required: false }, { workdayAttendance: true, wifi: { allowedBssids: [] } });
  const alice = { cookie: (await f.session()).cookie };
  const admin = { cookie: (await f.session('committee')).cookie, token: 'committee' };
  const policy = { shiftStart: '11:00', shiftEnd: '20:00', workDays: [1, 2, 3, 4, 5], holidays: ['2026-11-03'], offices: [
    { id: 'south', name: 'South', latitude: 12.9, longitude: 77.6, radiusMeters: 100, maxAccuracyMeters: 50, bssids: ['24:89:C1:08:7A:41'] },
    { id: 'north', name: 'North', latitude: 13, longitude: 77.6, radiusMeters: 80, maxAccuracyMeters: 45, bssids: ['00:60:AC:B9:AA:10'] },
  ] };
  assert.equal((await f.request('/workday/admin/policy', { ...alice, method: 'PUT', body: policy })).status, 403);
  assert.equal((await f.request('/workday/admin/policy', { ...admin, method: 'PUT', body: policy })).status, 200);
  const { data } = await f.request('/workday/today', alice);
  assert.equal(data.offices[1].bssids[0], '00:60:ac:b9:aa:10');
  assert.equal(data.offices[1].allowedIps, undefined);
  assert.equal((await f.request('/workday/corrections', { ...alice, body: { date: '2026-11-04', reason: 'Pending confirmation from supervisor' } })).status, 201);
  const { data: review } = await f.request('/workday/admin', admin);
  const id = review.corrections[0].id;
  const correction = { resolution: 'approve', checkIn: '09:00', checkOut: '11:00' };
  assert.equal((await f.request(`/workday/admin/corrections/${id}`, { ...alice, method: 'PATCH', body: correction })).status, 403);
  assert.equal((await f.request(`/workday/admin/corrections/${id}`, { ...admin, method: 'PATCH', body: correction })).status, 200);
  const history = (await f.request('/workday/history?month=2026-11', alice)).data;
  assert.equal(history.days.find(day => day.date === '2026-11-03').status, 'Holiday');
  assert.equal(history.days.find(day => day.date === '2026-11-04').workedSeconds, 7200);
});

test('daily registration checks the roster ID and moves the photo into the employee’s private profile on approval', async t => {
  const f = await fixture(t, { 'Employees/SV001': { ...employeeRoster[0], active: true, registrationEmail: 'new.employee@shikshavertex.in' }, 'Employees/SV002': { ...employeeRoster[1], active: true } }, {}, { required: false }, { workdayAttendance: true });
  const body = { fullName: employeeRoster[0].fullName, employeeId: 'SV001', photo: 'data:image/jpeg;base64,/9j/2Q==' };
  assert.equal((await f.request('/registration/request', { token: 'hire', body: { ...body, employeeId: '' } })).status, 400);
  assert.equal((await f.request('/registration/request', { token: 'hire2', body })).status, 403);
  assert.equal((await f.request('/registration/request', { token: 'hire', body: { ...body, employeeId: 'SV002' } })).status, 403);
  assert.equal((await f.request('/registration/request', { token: 'hire', body })).status, 200);
  const cookie = (await f.session('committee')).cookie;
  const admins = { token: 'committee', cookie };
  const pending = await f.request('/registration-requests', admins);
  assert.equal(pending.data[0].claimedEmployeeId, 'SV001');
  assert.equal(pending.data[0].attendancePhoto, undefined);
  const approve = employeeId => f.request('/registration-requests/hire/approve', { ...admins, body: { employeeId } });
  assert.equal((await approve('SV002')).status, 409);
  assert.equal((await approve('SV001')).status, 200);
  const employeeCookie = (await f.session('hire')).cookie;
  const today = await f.request('/workday/today', { token: 'hire', cookie: employeeCookie });
  assert.equal(today.data.photo, body.photo);
  const other = await f.request('/workday/today', admins);
  assert.equal(other.data.photo, null);
});

test('personal history distinguishes saved entries from generated calendar days', async t => {
  const f = await fixture(t, {
    'Users/alice': { email: ALICE, employeeId: 'SV997', createdAt: '2026-09-01T00:00:00Z' },
    'System/workday-attendance': { absenceFrom: '2026-09-01', offices: [], workDays: [1, 2, 3, 4, 5, 6], holidays: [] },
    'AttendanceLogs/archive': { uid: 'alice', workDate: '2026-09-05', timestamp: '2026-09-05T06:00:00Z' },
    'AttendanceLogs/other-employee': { uid: 'bob', workDate: '2026-10-05', timestamp: '2026-10-05T06:00:00Z' },
  }, {}, { required: false }, { workdayAttendance: true });
  const alice = { cookie: (await f.session()).cookie };
  const history = async month => {
    const result = await f.request(`/workday/history?month=${month}`, alice);
    assert.equal(result.status, 200);
    return result.data;
  };
  const october = await history('2026-10');
  assert.ok(october.days.some(day => day.status === 'Holiday' || day.status === 'Absent'));
  assert.equal(october.hasAttendanceData, false);
  assert.equal((await history('2026-09')).hasAttendanceData, true);
  await f.db.collection('AttendanceMonths').doc('2026-10').collection('Overrides').doc('2026-10-05-SV997')
    .set({ employeeId: 'SV997', date: '2026-10-05', status: 'Absent' });
  assert.equal((await history('2026-10')).hasAttendanceData, true);
});

test('the shared HR register preserves evidence and employee data across month rollover and exports styled workbooks', async t => {
  const ExcelJS = require('exceljs');
  const f = await fixture(t, {}, {}, { required: false }, { workdayAttendance: true, wifi: { allowedBssids: [] } });
  const admin = { token: 'committee', cookie: (await f.session('committee')).cookie };
  const alice = { cookie: (await f.session()).cookie };
  const hr = '/hr/attendance';
  const update = (path, body) => f.request(hr + path, { ...admin, body, method: 'PATCH' });
  f.config.bootstrapHrEmail = 'hr@shikshavertex.in';
  f.config.additionalHrAdminEmails = loadConfig({}).additionalHrAdminEmails;
  const liveAccess = {};
  for (const token of ['hr', 'abhimanyu', 'kowshik', 'surya']) {
    assert.equal((await f.request('/session', { token, body: {} })).status, 401);
    const authorized = await f.session(token);
    assert.equal(authorized.data.user.canViewLiveAttendance, true);
    liveAccess[token] = { token, cookie: authorized.cookie };
    assert.equal((await f.request(hr + '/today', liveAccess[token])).status, 200);
  }
  assert.equal((await f.request(hr + '/today', admin)).status, 403);
  assert.equal((await f.request(hr + '/today', alice)).status, 403);
  assert.equal((await f.request(hr + '/export?month=2026-11', alice)).status, 403);
  assert.equal((await f.request(hr + '/register/2026-12', admin)).status, 400);
  const upload = async (mode, content, filename = 'employees.csv') => {
    const form = new FormData();
    form.set('file', new Blob([content]), filename);
    return fetch(f.url + hr + '/import/' + mode, { method: 'POST', body: form,
      headers: { Authorization: 'Bearer committee', Cookie: admin.cookie } });
  };
  const headers = 'Employee ID,Name,Email,Department,Designation,Shift Start\n';
  const duplicates = headers + 'OPS-001,New Operator,ops@shikshavertex.in,Operations,Associate,11:25\nOPS-002,Second Operator,ops@shikshavertex.in,Operations,Associate,11:30';
  const failedPreview = await upload('preview', duplicates);
  assert.equal(failedPreview.status, 200);
  assert.equal((await failedPreview.json()).valid, false);
  assert.equal((await upload('commit', duplicates)).status, 409);
  assert.equal(f.db.dump()['Employees/OPS-001'], undefined);
  const rows = headers + 'OPS-001,New Operator,ops@shikshavertex.in,Operations,Associate,11:25';
  const preview = await upload('preview', rows);
  assert.equal((await preview.json()).valid, true);
  assert.equal(f.db.dump()['Employees/OPS-001'], undefined);
  assert.equal((await upload('commit', rows)).status, 200);
  const uploadBook = new ExcelJS.Workbook();
  const uploadSheet = uploadBook.addWorksheet('Employees');
  uploadSheet.addRow(headers.trim().split(','));
  uploadSheet.addRow(['OPS-002', 'Second Operator', 'second.ops@shikshavertex.in', 'Operations', 'Associate', 11.5 / 24]);
  const excelPreview = await upload('preview', await uploadBook.xlsx.writeBuffer(), 'employees.xlsx');
  const previewData = await excelPreview.json();
  assert.equal(previewData.valid, true);
  assert.equal(previewData.rows[0].shiftStart, '11:30');

  const date = '2026-11-04', attendanceId = digest(`workday-${date}:alice`);
  await f.db.collection('AttendanceLogs').doc(attendanceId).set({ uid: 'alice', employeeId: 'SV997', eventId: `workday-${date}`, email: ALICE, workDate: date,
    timestamp: '2026-11-04T05:25:00.000Z', departureTime: '2026-11-04T13:30:00.000Z', dayStatus: 'Present', locationVerified: true, wifi: { verification: 'approved-bssid' } });
  let today = (await f.request(hr + '/today', liveAccess.hr)).data;
  assert.equal(today.employees.find(employee => employee.employeeId === 'OPS-001').shiftStart, '11:25');
  assert.equal(today.employees[0].code, 'P');
  assert.equal((await update('/cell/SV997/' + date, { status: 'Half Day', note: 'Medical appointment' })).status, 200);
  assert.equal((await f.request('/workday/history?month=2026-11', alice)).data.days.find(day => day.date === date).status, 'Half Day');
  const snapshot = (await f.request(hr + '/register/2026-11', admin)).data;
  assert.equal(snapshot.dates.length, 30);
  const worked = snapshot.rows.find(employee => employee.employeeId === 'SV997').cells.find(cell => cell.date === date);
  assert.deepEqual([worked.code, worked.checkIn, worked.verification, worked.note], ['HD', '2026-11-04T05:25:00.000Z', 'Location + Wi-Fi', 'Medical appointment']);
  assert.equal(f.db.dump()['AttendanceLogs/' + attendanceId].timestamp, worked.checkIn);
  const edit = Object.values(f.db.dump()).find(row => row.action === 'register-status');
  assert.deepEqual([edit.before.code, edit.after.code, edit.operatorUid, edit.note], ['P', 'HD', 'committee', 'Medical appointment']);
  const roster = (await f.request(hr + '/employees', admin)).data;
  assert.equal((await update('/employees/OPS-001', { ...roster.find(employee => employee.employeeId === 'OPS-001'), active: false })).status, 200);

  // Pass the first midnight in India without invoking the scheduled job.
  f.advance(Date.parse('2026-11-30T18:30:00.000Z') - START);
  const current = (await f.request(hr + '/register/2026-12', admin)).data;
  assert.equal(current.dates.length, 31);
  assert.equal(current.rows.some(row => row.employeeId === 'OPS-001'), false);
  assert.ok(current.rows[0].cells.some(cell => cell.code === 'WO'));
  assert.equal(current.rows[0].cells[0].code, '');
  await f.session('committee', admin.cookie);
  assert.equal((await update('/cell/SV997/' + date, { status: 'Leave' })).status, 409);
  const response = await fetch(f.url + hr + '/export?month=2026-11', { headers: { Authorization: 'Bearer committee', Cookie: admin.cookie } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /Attendance_November_2026.xlsx/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(await response.arrayBuffer()));
  assert.deepEqual(book.worksheets.map(sheet => sheet.name), ['Register', 'Details', 'Summary']);
  let cell;
  book.getWorksheet('Register').eachRow(row => { if (row.getCell(1).value === 'SV997') cell = row.getCell(8); });
  assert.equal(cell.value, 'HD');
  assert.equal(cell.fill.fgColor.argb, 'FFFEF3C7');
  assert.ok(book.getWorksheet('Summary').getColumn(1).values.includes('OPS-001'));
  today = (await f.request(hr + '/today', liveAccess.hr)).data;
  assert.ok(today.notices.some(notice => notice.message.includes('December 2026 table has started')));
  assert.equal((await update('/cell/SV997/' + date, { status: 'Leave', editClosed: true })).status, 200);
  const single = await fetch(f.url + hr + '/export?from=2026-11-04&to=2026-12-01&employeeId=SV997', { headers: { Authorization: 'Bearer committee', Cookie: admin.cookie } });
  assert.equal(single.status, 200);
  await book.xlsx.load(Buffer.from(await single.arrayBuffer()));
  assert.equal(book.getWorksheet('Summary').getColumn(1).values.filter(Boolean).length, 2);
  assert.equal(book.getWorksheet('Register').getCell('E2').value, 'LV');
  f.advance(Date.parse('2026-12-31T18:30:00.000Z') - Date.parse('2026-11-30T18:30:00.000Z'));
  assert.equal((await f.request(hr + '/register/2027-01', admin)).data.title, 'January 2027');
});

test('guided tours are claimed once per account and settings and totals are restricted to HR', async t => {
  const f = await fixture(t);
  const alice = await f.session('alice');
  const secondDevice = await f.session('alice');
  const hr = { token: 'committee', cookie: (await f.session('committee')).cookie };
  const getTour = options => f.request('/tour', options);
  const progress = (cookie, action, step, account = 'alice') => f.request('/tour/progress', {
    cookie, body: { account, action, step },
  });

  assert.equal((await f.request('/tour')).status, 403);
  assert.equal((await f.request('/tour', { token: 'hire' })).status, 403);
  const initial = await getTour({ cookie: alice.cookie });
  assert.equal(initial.data.role, 'employee');
  assert.equal(initial.data.bottomTab, true);
  assert.equal(initial.data.steps.register, undefined);
  assert.equal(initial.data.progress.status, 'new');
  assert.equal((await getTour(hr)).data.role, 'hr');

  const claims = await Promise.all([progress(alice.cookie, 'start', 'profile'), progress(secondDevice.cookie, 'start', 'profile')]);
  assert.equal(claims.filter(result => result.data.started).length, 1);
  assert.equal((await progress(alice.cookie, 'progress', 'cell')).status, 400);
  assert.equal((await progress(alice.cookie, 'progress', 'history', 'bob')).status, 400);
  await progress(alice.cookie, 'progress', 'history');
  assert.deepEqual((await getTour({ cookie: secondDevice.cookie })).data.progress, { status: 'in-progress', step: 'history' });
  await progress(secondDevice.cookie, 'completed', 'history');
  await progress(alice.cookie, 'skipped', 'profile');
  assert.deepEqual((await getTour({ cookie: alice.cookie })).data.progress, { status: 'completed', step: 'history' });

  const bob = await f.session('bob');
  await f.request('/tour/progress', { token: 'bob', cookie: bob.cookie, body: { account: 'bob', action: 'skipped', step: 'profile' } });
  assert.equal((await f.request('/tour/admin', { cookie: alice.cookie })).status, 403);
  const settings = { bottomTab: false, text: { employee: { profile: 'Review your name and work email.' } } };
  const update = options => f.request('/tour/admin', { ...options, method: 'PUT', body: settings });
  assert.equal((await update({ cookie: alice.cookie })).status, 403);
  assert.equal((await update(hr)).status, 200);
  const next = await getTour({ cookie: alice.cookie });
  assert.equal(next.data.bottomTab, false);
  assert.equal(next.data.steps.profile.text, settings.text.employee.profile);
  assert.equal(next.data.progress.status, 'completed');
  assert.deepEqual((await f.request('/tour/admin', hr)).data.stats, { completed: 1, skipped: 1 });
  assert.equal((await f.request('/tour/admin', { ...hr, method: 'PUT', body: { ...settings, text: { hr: { invented: 'Unsupported' } } } })).status, 400);
  assert.equal(Object.keys(f.db.dump()).some(key => key.startsWith('AttendanceLogs/')), false);
});

test('tour traffic has its own limit and cannot exhaust attendance requests for the office connection', async t => {
  const f = await fixture(t);
  for (let index = 0; index < 240; index++) {
    assert.equal((await f.request('/tour', { token: null })).status, 401);
  }
  assert.equal((await f.request('/tour', { token: null })).status, 429);
  const { cookie } = await f.session();
  assert.equal((await f.request('/events', { cookie })).status, 200);
});

test('only designated HR can read everyone’s history or download the workbook', async t => {
  const f = await fixture(t, {
    'Users/alice': { fullName: 'Supriti', email: ALICE },
    [`AllowedEmails/${ALICE}`]: { email: ALICE, enabled: true, uid: 'alice' },
    'AttendanceLogs/history': { uid: 'alice', email: ALICE, eventId: 'current', method: 'self', timestamp: '2026-11-04T05:30:00Z' },
  });
  f.config.bootstrapHrEmail = 'hr@shikshavertex.in';
  assert.equal((await f.request('/session', { token: 'hr', body: {} })).data.code, 'TOKEN_REFRESH_REQUIRED');
  const employee = await f.session('alice');
  const otherCommittee = await f.session('committee');
  const hr = await f.session('hr');
  for (const path of ['/attendance-history', '/attendance-history/export']) {
    assert.equal((await f.request(path, { token: 'alice', cookie: employee.cookie })).status, 403);
    assert.equal((await f.request(path, { token: 'committee', cookie: otherCommittee.cookie })).status, 403);
  }
  const history = await f.request('/attendance-history', { token: 'hr', cookie: hr.cookie });
  assert.equal(history.status, 200);
  assert.equal(history.data.rows.find(row => row.email === ALICE).arrivedAt, '2026-11-04T05:30:00Z');
  assert.equal((await f.request('/attendance-history/export', { token: 'hr', cookie: hr.cookie })).status, 200);
});


test('the Android app reports its version and HR sees who has not updated', async t => {
  const f = await fixture(t, { 'Users/alice': { uid: 'alice', email: ALICE, fullName: 'Supriti', employeeId: 'SV997' },
    'Employees/SV997': { active: true, fullName: 'Supriti', uid: 'alice', email: ALICE },
    'Employees/SV998': { active: true, fullName: 'Bavitha', registrationEmail: BOB } });
  const employee = await f.session();
  assert.equal((await f.request('/employees', { cookie: employee.cookie })).status, 403);
  assert.equal(f.db.dump()['Users/alice'].appVersionCode, undefined, 'a browser without the header records nothing');
  await f.request('/attendance-history', { cookie: employee.cookie, appVersion: [38, '1.36'] });
  const saved = f.db.dump()['Users/alice'];
  assert.equal(saved.appVersionCode, 38); assert.equal(saved.appVersionName, '1.36'); assert.equal(saved.appPlatform, 'android');
  assert.equal(saved.fullName, 'Supriti', 'other profile fields are kept');
  await f.request('/attendance-history', { cookie: employee.cookie, appVersion: ['nonsense', '<b>'] });
  assert.equal(f.db.dump()['Users/alice'].appVersionCode, 38, 'malformed headers are ignored');
  await f.request('/attendance-history', { cookie: employee.cookie, appVersion: [39, '1.37'] });
  assert.equal(f.db.dump()['Users/alice'].appVersionName, '1.37');
  const admin = await f.session('committee');
  const listed = await f.request('/employees', { token: 'committee', cookie: admin.cookie });
  assert.equal(listed.status, 200, JSON.stringify(listed.data));
  const byId = Object.fromEntries(listed.data.map(e => [e.employeeId, e]));
  assert.equal(byId.SV997.appVersion.versionName, '1.37');
  assert.equal(byId.SV997.appVersion.versionCode, 39);
  assert.equal(byId.SV998.appVersion, null, 'never reported');
});

test('HR writes release highlights, employees and HR see their own, and update choices are counted', async t => {
  const f = await fixture(t);
  const employee = await f.session();
  const admin = await f.session('committee');
  const highlights = [
    { icon: '⚡', audience: 'employee', text: { en: 'Mark attendance 2x faster', kn: 'ಎರಡು ಪಟ್ಟು ವೇಗದ ಹಾಜರಾತಿ' } },
    { icon: '📊', audience: 'hr', text: { en: 'Faster Excel download' }, tourTarget: 'reports' },
    { icon: '🛠️', audience: 'everyone', text: { en: 'Fixed the location issue some of you had' } },
  ];
  assert.equal((await f.request('/app-updates/admin/highlights', { cookie: employee.cookie, method: 'PUT', body: { platform: 'android', version: '1.40', highlights } })).status, 403, 'employees cannot write highlights');
  const saved = await f.request('/app-updates/admin/highlights', { token: 'committee', cookie: admin.cookie, method: 'PUT', body: { platform: 'android', version: '1.40', highlights } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const mine = await f.request('/app-updates/highlights?platform=android&version=1.40&lang=kn', { cookie: employee.cookie });
  assert.deepEqual(mine.data.highlights.map(h => h.text), ['ಎರಡು ಪಟ್ಟು ವೇಗದ ಹಾಜರಾತಿ', 'Fixed the location issue some of you had']);
  const hr = await f.request('/app-updates/highlights?platform=android&version=1.40', { token: 'committee', cookie: admin.cookie });
  assert.deepEqual(hr.data.highlights.map(h => h.text), ['Faster Excel download', 'Fixed the location issue some of you had']);
  assert.equal(hr.data.highlights[0].tourTarget, 'reports');
  assert.deepEqual((await f.request('/app-updates/highlights?platform=android&version=9.9', { cookie: employee.cookie })).data.highlights, []);
  assert.equal((await f.request('/app-updates/highlights?platform=windows&version=1.40', { cookie: employee.cookie })).status, 400);

  const event = (who, cookie, name) => f.request('/app-updates/events', { token: who, cookie, body: { platform: 'android', version: '1.40', event: name } });
  assert.equal((await event('alice', employee.cookie, 'seen')).status, 204);
  await event('alice', employee.cookie, 'later_tonight');
  await event('alice', employee.cookie, 'update_now');
  await event('alice', employee.cookie, 'updated');
  await event('committee', admin.cookie, 'seen');
  await event('committee', admin.cookie, 'update_now');
  assert.equal((await event('alice', employee.cookie, 'hack')).status, 400);
  assert.equal((await f.request('/app-updates/admin/stats?platform=android&version=1.40', { cookie: employee.cookie })).status, 403);
  const stats = await f.request('/app-updates/admin/stats?platform=android&version=1.40', { token: 'committee', cookie: admin.cookie });
  assert.deepEqual(stats.data, { platform: 'android', version: '1.40', sawCard: 2, updatedRightAway: 1, postponed: 1, postponedThenUpdated: 1, updated: 1 });
  const listed = await f.request('/app-updates/admin/highlights', { token: 'committee', cookie: admin.cookie });
  assert.equal(listed.data.releases[0].version, '1.40');
  assert.ok(listed.data.tourTargets.includes('history'));
});

test('the Android app has a short download address on our own site', async t => {
  const f = await fixture(t);
  for (const path of ['/download/android', '/download/android.apk']) {
    const response = await fetch(`${f.url.replace(/\/api$/, '')}${path}`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.match(response.headers.get('location'), /^https:\/\/github\.com\/ssuryadeekshith-design\/.+\/releases\/latest\/download\/Shikhavertex-employee-workspace\.apk$/);
  }
});

test('HR sends a dated holiday message; employees see it until the date, can mark it read, and HR can withdraw it', async t => {
  const f = await fixture(t, {}, {}, { required: false }, { workdayAttendance: true, wifi: { allowedBssids: [] } });
  const alice = { cookie: (await f.session()).cookie };
  const bob = { token: 'bob', cookie: (await f.session('bob')).cookie };
  const admin = { cookie: (await f.session('committee')).cookie, token: 'committee' };
  const holiday = { kind: 'holiday', date: '2026-11-14', title: 'Office closed on Saturday', body: 'Saturday 14 November is a holiday for Children’s Day.' };
  assert.equal((await f.request('/messages/admin', { ...alice, body: holiday })).status, 403, 'employees cannot send messages');
  assert.equal((await f.request('/messages/admin', { ...admin, body: { ...holiday, date: '2026-11-01' } })).status, 400, 'past dates are refused');
  assert.equal((await f.request('/messages/admin', { ...admin, body: { ...holiday, date: null } })).status, 400, 'a holiday needs a date');
  const sent = await f.request('/messages/admin', { ...admin, body: holiday });
  assert.equal(sent.status, 201);
  await f.db.collection('Users').doc('bob').set({ ...(await f.db.collection('Users').doc('bob').get()).data(), department: 'Sales' });
  const teamOnly = await f.request('/messages/admin', { ...admin, body: { kind: 'announcement', title: 'Sales meeting', body: 'Monthly review at 4 pm.', departments: ['sales'] } });
  assert.equal(teamOnly.status, 201);

  const today = (await f.request('/workday/today', alice)).data;
  assert.deepEqual(today.messages.map(m => [m.title, m.date, m.read]), [['Office closed on Saturday', '2026-11-14', false]], 'Sales-only message is hidden from other departments');
  const bobs = (await f.request('/messages', bob)).data.messages;
  assert.deepEqual(bobs.map(m => m.title).sort(), ['Office closed on Saturday', 'Sales meeting']);

  assert.equal((await f.request('/messages/read', { ...alice, body: { ids: [sent.data.id] } })).status, 200);
  assert.equal((await f.request('/workday/today', alice)).data.messages[0].read, true);
  const admin1 = (await f.request('/messages/admin', admin)).data.messages;
  assert.equal(admin1.find(m => m.id === sent.data.id).readCount, 1);

  f.advance(11 * 86400000); // 15 November: the holiday has passed
  assert.deepEqual((await f.request('/messages', bob)).data.messages.map(m => m.title), ['Sales meeting'], 'dated messages disappear after their date');
  assert.equal((await f.request(`/messages/admin/${teamOnly.data.id}`, { ...admin, method: 'DELETE' })).status, 200);
  assert.deepEqual((await f.request('/messages', bob)).data.messages, [], 'withdrawn messages disappear');
});

test('a new HR message is pushed as a notification to the phones of its audience; stale phones are forgotten', async t => {
  const pushes = [];
  const messaging = { sendEachForMulticast: async request => {
    pushes.push(request);
    return { successCount: request.tokens.filter(token => !token.startsWith('gone')).length, failureCount: request.tokens.filter(token => token.startsWith('gone')).length,
      responses: request.tokens.map(token => token.startsWith('gone') ? { success: false, error: { code: 'messaging/registration-token-not-registered' } } : { success: true }) };
  } };
  const f = await fixture(t, {}, {}, { required: false }, { workdayAttendance: true, wifi: { allowedBssids: [] }, messaging });
  const alice = { cookie: (await f.session()).cookie };
  const bob = { token: 'bob', cookie: (await f.session('bob')).cookie };
  const admin = { cookie: (await f.session('committee')).cookie, token: 'committee' };
  const aliceToken = 'alice-phone-token-1234567890', bobToken = 'bob-phone-token-1234567890', goneToken = 'gone-phone-token-1234567890';
  assert.equal((await f.request('/messages/devices', { ...alice, body: { token: 'short' } })).status, 400);
  for (const [who, token] of [[alice, aliceToken], [bob, bobToken], [alice, goneToken]]) {
    assert.equal((await f.request('/messages/devices', { ...who, body: { token, platform: 'android' } })).status, 200);
  }
  const holiday = await f.request('/messages/admin', { ...admin, body: { kind: 'holiday', date: '2026-11-14', title: 'Office closed on Saturday', body: 'Enjoy the long weekend.' } });
  assert.deepEqual(holiday.data.push, { sent: 2, failed: 1, phones: 3 });
  assert.deepEqual(pushes[0].tokens.sort(), [aliceToken, bobToken, goneToken].sort());
  assert.deepEqual(pushes[0].data, { type: 'hr-message', id: holiday.data.id, kind: 'holiday', title: 'Office closed on Saturday', body: 'Enjoy the long weekend.',
    date: '2026-11-14', heading: 'Holiday from HR' });
  assert.equal(pushes[0].android.priority, 'high');
  assert.equal((await f.db.collection('PushTokens').get()).docs.length, 2, 'the uninstalled phone is removed');

  await f.db.collection('Users').doc('bob').set({ ...(await f.db.collection('Users').doc('bob').get()).data(), department: 'Sales' });
  await f.request('/messages/admin', { ...admin, body: { kind: 'announcement', title: 'Sales meeting', body: 'Monthly review at 4 pm.', departments: ['Sales'] } });
  assert.deepEqual(pushes[1].tokens, [bobToken], 'department messages only reach that department');

  assert.equal((await f.request('/messages/devices/remove', { ...bob, body: { token: aliceToken } })).status, 200);
  assert.equal((await f.db.collection('PushTokens').get()).docs.length, 2, 'one account cannot remove another account’s phone');
  await f.request('/messages/devices/remove', { ...alice, body: { token: aliceToken } });
  assert.equal((await f.db.collection('PushTokens').get()).docs.length, 1, 'signing out stops notifications on that phone');
});

test('iPhones registered for notifications get HR messages through Apple push; deleted apps are forgotten', async t => {
  const sends = [];
  const apns = { send: async (devices, notification) => { sends.push({ devices, notification }); return devices.map(d => d.token.startsWith('dead') ? { ok: false, stale: true } : { ok: true }); } };
  const f = await fixture(t, {}, {}, { required: false }, { workdayAttendance: true, wifi: { allowedBssids: [] }, apns });
  const alice = { cookie: (await f.session()).cookie };
  const admin = { cookie: (await f.session('committee')).cookie, token: 'committee' };
  const live = 'a'.repeat(64), dead = 'dead' + 'b'.repeat(60);
  assert.equal((await f.request('/messages/devices', { ...alice, body: { token: 'not-hex-token-1234567890', platform: 'ios' } })).status, 400);
  await f.request('/messages/devices', { ...alice, body: { token: live, platform: 'ios', environment: 'sandbox' } });
  await f.request('/messages/devices', { ...alice, body: { token: dead, platform: 'ios' } });
  await f.request('/messages/devices', { ...alice, body: { token: 'android-only-token-1234567890', platform: 'android' } });
  const sent = await f.request('/messages/admin', { ...admin, body: { kind: 'reminder', title: 'Submit timesheets', body: 'Please submit by Friday.' } });
  assert.deepEqual(sent.data.push, { sent: 1, failed: 1, phones: 2 }, 'without Firebase messaging only iPhones are counted');
  assert.deepEqual(sends[0].devices.map(d => [d.token, d.environment]).sort(), [[live, 'sandbox'], [dead, 'production']]);
  assert.deepEqual(sends[0].notification.aps.alert, { title: 'Submit timesheets', subtitle: 'Reminder from HR', body: 'Please submit by Friday.' });
  const left = (await f.db.collection('PushTokens').get()).docs.map(doc => doc.data().token).sort();
  assert.deepEqual(left, [live, 'android-only-token-1234567890']);
});
