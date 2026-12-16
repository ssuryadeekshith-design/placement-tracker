// Records which version of the employee app each signed-in account is using,
// so HR can see who still needs to update. Saving is best effort: it never blocks a request.
const REFRESH_MS = 6 * 60 * 60 * 1000;
const NAME = /^\d{1,4}(?:\.\d{1,4}){0,3}$/;

function readAppVersion(headers = {}) {
    const code = Number(headers['x-app-version']);
    const name = String(headers['x-app-version-name'] || '');
    if (!Number.isInteger(code) || code < 1 || code > 2100000000 || !NAME.test(name)) return null;
    return { code, name };
}

async function recordAppVersion({ db, uid, user, headers, now }) {
    const version = readAppVersion(headers);
    if (!version) return false;
    const seenAt = Date.parse(user?.appVersionSeenAt || '') || 0;
    if (user?.appVersionCode === version.code && user?.appVersionName === version.name && now() - seenAt < REFRESH_MS) return false;
    try {
        await db.collection('Users').doc(uid).set({
            appPlatform: 'android', appVersionCode: version.code, appVersionName: version.name,
            appVersionSeenAt: new Date(now()).toISOString(),
        }, { merge: true });
        return true;
    } catch {
        return false;
    }
}

function appVersionOf(user) {
    if (!user || !Number.isInteger(user.appVersionCode)) return null;
    return { platform: user.appPlatform || 'android', versionCode: user.appVersionCode, versionName: user.appVersionName || '', seenAt: user.appVersionSeenAt || null };
}

module.exports = { readAppVersion, recordAppVersion, appVersionOf, REFRESH_MS };
