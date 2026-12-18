const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyOfficeWifi } = require('../workday-attendance');

test('Wi-Fi required with no approved router is a settings problem (409), not an outage', () => {
  const office = { requireWifi: true, bssids: [], allowedIps: [] };
  assert.throws(() => verifyOfficeWifi({ transport: 'wifi', bssid: 'aa:bb:cc:dd:ee:ff', observedAt: 1000 }, office, 1000, 1000, '1.2.3.4'),
    error => error.status === 409 && /HR has not added the office Wi-Fi/.test(error.message));
});

test('location-only offices accept check-in without Wi-Fi proof', () => {
  assert.equal(verifyOfficeWifi(null, { requireWifi: false, bssids: [], allowedIps: [] }, 1000, 1000, '1.2.3.4'), null);
});
