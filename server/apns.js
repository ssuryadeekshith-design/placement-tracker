// Sends notifications straight to Apple's push service (APNs) for the iPhone app.
// Needs an APNs key (.p8) from the Apple Developer account: APNS_KEY_ID, APNS_TEAM_ID and APNS_PRIVATE_KEY.
const http2 = require('node:http2');
const crypto = require('node:crypto');

const HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
// Apple answers with these when the app was deleted or the token belongs elsewhere.
const STALE = new Set(['BadDeviceToken', 'DeviceTokenNotForTopic', 'Unregistered']);
const base64url = value => Buffer.from(JSON.stringify(value)).toString('base64url');

function createApns({ keyId, teamId, privateKey, bundleId = 'in.shikshavertex.attendance', connect = http2.connect } = {}) {
    if (!keyId || !teamId || !privateKey) return null;
    const key = crypto.createPrivateKey(String(privateKey).replace(/\\n/g, '\n'));
    let jwt = '', issued = 0;
    function bearer() {
        const now = Math.floor(Date.now() / 1000);
        if (jwt && now - issued < 50 * 60) return jwt; // Apple accepts a token for up to an hour.
        const unsigned = `${base64url({ alg: 'ES256', kid: keyId })}.${base64url({ iss: teamId, iat: now })}`;
        const signature = crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
        jwt = `${unsigned}.${signature}`; issued = now;
        return jwt;
    }
    function post(client, token, body, expiresAt) {
        return new Promise(resolve => {
            const request = client.request({ ':method': 'POST', ':path': `/3/device/${token}`, authorization: `bearer ${bearer()}`,
                'apns-topic': bundleId, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': String(expiresAt) });
            let status = 0, text = '';
            request.setEncoding('utf8');
            request.on('response', headers => { status = Number(headers[':status']); });
            request.on('data', chunk => { text += chunk; });
            request.on('end', () => {
                let reason = '';
                try { reason = text ? JSON.parse(text).reason || '' : ''; } catch { reason = ''; }
                resolve({ ok: status === 200, stale: status === 410 || STALE.has(reason), reason });
            });
            request.on('error', error => resolve({ ok: false, stale: false, reason: error.message }));
            request.setTimeout(10000, () => request.close(http2.constants.NGHTTP2_CANCEL));
            request.end(JSON.stringify(body));
        });
    }
    /** devices: [{ token, environment }]; returns one result per device, in order. */
    async function send(devices, notification, expiresAt) {
        const results = new Array(devices.length);
        for (const environment of Object.keys(HOSTS)) {
            const group = devices.map((device, index) => ({ device, index })).filter(({ device }) => (device.environment || 'production') === environment);
            if (!group.length) continue;
            const client = connect(HOSTS[environment]);
            client.on('error', () => {});
            try {
                for (const { device, index } of group) results[index] = await post(client, device.token, notification, expiresAt);
            } finally { client.close(); }
        }
        return results;
    }
    return { send };
}

module.exports = { createApns };
