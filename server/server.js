const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const cron = require('node-cron');
const { createApp } = require('./app');
const { createApns } = require('./apns');
const { loadConfig } = require('./config');
const { initializeFirebase } = require('./firebase');
const { seedEmployees } = require('./scripts/seed-employees');
const { seedAllowedEmails } = require('./scripts/seed-emails');
const { finalizeDailyReports } = require('./tracking');
const { indiaDate } = require('./security');

async function start() {
    const config = loadConfig();
    const { db, auth, messaging } = initializeFirebase();
    await seedAllowedEmails(db);
    await seedEmployees(db);
    // iPhone notifications are off until the APNs key from the Apple Developer account is configured.
    const apns = createApns({ keyId: process.env.APNS_KEY_ID, teamId: process.env.APNS_TEAM_ID, privateKey: process.env.APNS_PRIVATE_KEY,
        bundleId: process.env.APNS_BUNDLE_ID || 'in.shikshavertex.attendance' });
    const app = createApp({ db, auth, config, messaging, apns });
    // One origin supports secure browser binding cookies and location over HTTPS.
    const build = path.join(__dirname, '../client/build');
    if (fs.existsSync(path.join(build, 'index.html'))) {
        app.use(express.static(build, { setHeaders(res, file) {
            if (['asset-manifest.json', 'index.html'].includes(path.basename(file))) res.set('Cache-Control', 'no-cache');
        } }));
        app.get('/{*path}', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(build, 'index.html')));
    }
    const server = app.listen(config.port, () => {
        console.log(`Shikhavertex employee workspace listening on port ${config.port}. Venue configured: ${config.venue.configured}`);
    });
    // Final reports are created after 20:35 IST, with seven-day startup catch-up.
    // Idempotent writes allow an external scheduler or multiple replicas safely.
    const finished = new Set();
    let reporting = false;
    async function finalizeReports(catchUp = false) {
        if (reporting) return;
        reporting = true;
        try {
            for (let offset = catchUp ? 7 : 0; offset >= 0; offset--) {
                const date = indiaDate(Date.now() - offset * 86400000);
                if (finished.has(date)) continue;
                const result = await finalizeDailyReports({ db, config, now: Date.now, date });
                if (result.eligible && !result.truncated) finished.add(date);
            }
            if (finished.size > 10) finished.delete(finished.values().next().value);
        } catch { console.error('Daily report finalization unavailable; it will retry.'); }
        finally { reporting = false; }
    }
    void finalizeReports(true);
    const reportTimer = setInterval(() => { void finalizeReports(); }, 60000);
    reportTimer.unref();
    const monthly = app.locals.attendanceRegister;
    const rollover = monthly ? cron.schedule('0 0 1 * *', () => monthly.synchronize()
        .catch(() => console.error('Monthly attendance rollover will retry on app open.')), { timezone: 'Asia/Kolkata' }) : null;
    monthly?.onOpen();
    const stop = () => { clearInterval(reportTimer); rollover?.destroy(); server.close(() => process.exit(0)); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
}

if (require.main === module) start().catch(() => {
    console.error('Startup failed. Check Firebase credentials, Firestore access and environment configuration.');
    process.exitCode = 1;
});
module.exports = { start };
