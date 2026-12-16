const test = require('node:test');
const assert = require('node:assert/strict');
const { readAppVersion, recordAppVersion, appVersionOf, REFRESH_MS } = require('../app-version');
const { createFakeFirestore } = require('./fake-firestore');

test('only well-formed version headers are accepted', () => {
  assert.deepEqual(readAppVersion({ 'x-app-version': '39', 'x-app-version-name': '1.37' }), { code: 39, name: '1.37' });
  for (const headers of [{}, { 'x-app-version': '39' }, { 'x-app-version': '0', 'x-app-version-name': '1.0' },
    { 'x-app-version': '3.5', 'x-app-version-name': '1.0' }, { 'x-app-version': '39', 'x-app-version-name': '1.37<script>' }]) {
    assert.equal(readAppVersion(headers), null);
  }
});

test('the same version is re-saved at most every few hours and a failed save never throws', async () => {
  const db = createFakeFirestore({ 'Users/u': { email: 'e@x' } }); let time = 1800000000000; const now = () => time;
  const headers = { 'x-app-version': '39', 'x-app-version-name': '1.37' };
  assert.equal(await recordAppVersion({ db, uid: 'u', user: {}, headers, now }), true);
  const user = db.dump()['Users/u'];
  assert.equal(user.email, 'e@x');
  assert.equal(await recordAppVersion({ db, uid: 'u', user, headers, now }), false);
  time += REFRESH_MS;
  assert.equal(await recordAppVersion({ db, uid: 'u', user, headers, now }), true);
  const broken = { collection: () => ({ doc: () => ({ set: async () => { throw new Error('offline'); } }) }) };
  assert.equal(await recordAppVersion({ db: broken, uid: 'u', user: {}, headers, now }), false);
  assert.equal(appVersionOf({}), null);
  assert.equal(appVersionOf(user).versionName, '1.37');
});
