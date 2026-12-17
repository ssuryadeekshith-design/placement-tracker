// Serves Firebase's email action pages (password reset, email verification) from our own domain,
// so links in emails can say https://attendance.shikshavertex.in/__/auth/action instead of the
// Firebase project address. Firebase documents this pass-through setup for custom auth domains.
const PATHS = /^\/__\/(?:auth|firebase)\/[A-Za-z0-9._/-]*$/;
const PASS_HEADERS = ['content-type', 'cache-control', 'content-security-policy', 'x-content-type-options'];

function registerFirebaseAuthProxy(app, { authDomain, fetchImpl = globalThis.fetch, timeoutMs = 10000 }) {
    if (!authDomain || !/^[a-z0-9-]+\.(?:firebaseapp\.com|web\.app)$/.test(authDomain)) return;
    app.get(['/__/auth/{*path}', '/__/firebase/{*path}'], async (req, res) => {
        const path = req.path;
        if (!PATHS.test(path) || path.includes('..')) return res.status(404).end();
        const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
        try {
            const upstream = await fetchImpl(`https://${authDomain}${path}${query}`, {
                redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { accept: req.get('accept') || '*/*' },
            });
            res.status(upstream.status);
            for (const name of PASS_HEADERS) { const value = upstream.headers.get(name); if (value) res.setHeader(name, value); }
            const location = upstream.headers.get('location');
            if (location) res.setHeader('location', location.replace(`https://${authDomain}`, ''));
            res.send(Buffer.from(await upstream.arrayBuffer()));
        } catch {
            res.status(502).type('text/plain').send('The sign-in page is temporarily unavailable. Try again shortly.');
        }
    });
}

module.exports = { registerFirebaseAuthProxy };
