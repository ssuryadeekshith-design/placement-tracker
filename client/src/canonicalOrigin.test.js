import { canonicalRedirect } from './canonicalOrigin';

const old = 'https://placement-tracker-lyjf.onrender.com/history?day=2026-12-17#top';
const company = 'https://attendance.shikshavertex.in';

test('browsers on the Render address move to the company address, keeping the page', () => {
  expect(canonicalRedirect({ href: old, publicWebOrigin: company })).toBe('https://attendance.shikshavertex.in/history?day=2026-12-17#top');
});

test('nothing moves until the address is configured, inside the apps, or once already there', () => {
  expect(canonicalRedirect({ href: old, publicWebOrigin: null })).toBeNull();
  expect(canonicalRedirect({ href: old, publicWebOrigin: company, iosApp: true })).toBeNull();
  expect(canonicalRedirect({ href: old, publicWebOrigin: company, androidHr: true })).toBeNull();
  expect(canonicalRedirect({ href: `${company}/history`, publicWebOrigin: company })).toBeNull();
  expect(canonicalRedirect({ href: 'http://localhost:3000/', publicWebOrigin: company })).toBeNull();
  expect(canonicalRedirect({ href: old, publicWebOrigin: 'http://attendance.shikshavertex.in' })).toBeNull();
});
