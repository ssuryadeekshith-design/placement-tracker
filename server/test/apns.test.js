const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createApns } = require('../apns');

test('APNs is off without a key, and signs ES256 requests per environment when configured', async () => {
  assert.equal(createApns({}), null);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const requests = [];
  const connect = host => {
    const client = new EventEmitter(); client.close = () => {};
    client.request = headers => {
      const request = new EventEmitter();
      Object.assign(request, { setEncoding() {}, setTimeout() {}, close() {}, end(body) {
        requests.push({ host, headers, body: JSON.parse(body) });
        setImmediate(() => {
          const gone = headers[':path'].includes('dead');
          request.emit('response', { ':status': gone ? 410 : 200 });
          if (gone) request.emit('data', JSON.stringify({ reason: 'Unregistered' }));
          request.emit('end');
        });
      } });
      return request;
    };
    return client;
  };
  const apns = createApns({ keyId: 'KEY123', teamId: 'TEAM45', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), connect });
  const results = await apns.send([{ token: 'abc', environment: 'sandbox' }, { token: 'dead1' }], { aps: { alert: { title: 'Hi' } } }, 123);
  assert.deepEqual(results.map(r => [r.ok, r.stale]), [[true, false], [false, true]]);
  assert.deepEqual(requests.map(r => r.host).sort(), ['https://api.push.apple.com', 'https://api.sandbox.push.apple.com']);
  const { headers } = requests[0];
  assert.equal(headers['apns-topic'], 'in.shikshavertex.attendance');
  assert.equal(headers['apns-push-type'], 'alert');
  const [head, claims, signature] = headers.authorization.slice(7).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: 'KEY123' });
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).iss, 'TEAM45');
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
});
