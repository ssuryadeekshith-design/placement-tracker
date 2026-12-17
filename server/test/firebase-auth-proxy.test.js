const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { registerFirebaseAuthProxy } = require('../firebase-auth-proxy');

async function serve(t, fetchImpl, authDomain = 'placementtracker-a1a87.firebaseapp.com') {
  const app = express();
  registerFirebaseAuthProxy(app, { authDomain, fetchImpl });
  app.get('/{*path}', (_req, res) => res.send('website'));
  const server = app.listen(0);
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('email action pages are served from our own domain', async t => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(url);
    return new Response(url.includes('init.json') ? '{"apiKey":"x"}' : '<html>reset</html>',
      { status: 200, headers: { 'content-type': url.includes('init.json') ? 'application/json' : 'text/html', 'set-cookie': 'leak=1' } });
  };
  const base = await serve(t, fetchImpl);
  const page = await fetch(`${base}/__/auth/action?mode=resetPassword&oobCode=abc&apiKey=k`);
  assert.equal(page.status, 200);
  assert.equal(await page.text(), '<html>reset</html>');
  assert.equal(page.headers.get('set-cookie'), null, 'Firebase cookies are not passed on');
  assert.equal(calls[0], 'https://placementtracker-a1a87.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=abc&apiKey=k');
  const init = await fetch(`${base}/__/firebase/init.json`);
  assert.equal(init.headers.get('content-type'), 'application/json');
  assert.equal((await fetch(`${base}/somewhere`)).status, 200, 'other pages are untouched');
  assert.equal(await (await fetch(`${base}/somewhere`)).text(), 'website');
});

test('only Firebase page paths are passed through, and failures are friendly', async t => {
  let called = 0;
  const base = await serve(t, async () => { called++; throw new Error('down'); });
  const failed = await fetch(`${base}/__/auth/handler`);
  assert.equal(failed.status, 502);
  assert.match(await failed.text(), /temporarily unavailable/);
  assert.equal((await fetch(`${base}/__/auth/action`, { method: 'POST' })).status, 404);
  assert.equal(called, 1);
});

test('an unexpected auth domain disables the pass-through', async t => {
  const base = await serve(t, async () => { throw new Error('should not be called'); }, 'evil.example.com');
  assert.equal(await (await fetch(`${base}/__/auth/action`)).text(), 'website');
});
