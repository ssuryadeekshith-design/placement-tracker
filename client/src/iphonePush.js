import api from './api';
import { hasAppleAttendance } from './appleAttendance';

// In the iPhone app, HR messages also arrive as notifications. The app hands over its Apple push
// token and the web page links it to the signed-in account (and unlinks it on log out).
const UPLOADED = 'hr-push-uploaded', TOKEN = 'hr-push-token';
const read = key => { try { return window.localStorage.getItem(key); } catch { return null; } };
const write = (key, value) => { try { value ? window.localStorage.setItem(key, value) : window.localStorage.removeItem(key); } catch { /* private mode */ } };

export async function registerIphonePush(uid) {
  if (!uid || !hasAppleAttendance()) return false;
  try {
    const reply = await window.webkit.messageHandlers.attendance.postMessage({ action: 'pushToken' });
    if (!reply?.token) return false;
    if (read(UPLOADED) === `${uid}:${reply.token}`) return true;
    await api.post('/messages/devices', { token: reply.token, platform: 'ios', environment: reply.environment });
    write(UPLOADED, `${uid}:${reply.token}`); write(TOKEN, reply.token);
    return true;
  } catch { return false; } // Older app version, or notifications turned off: messages still show in the app.
}

export async function unregisterIphonePush() {
  const token = read(TOKEN);
  write(UPLOADED, null); write(TOKEN, null);
  if (!token) return;
  try { await api.post('/messages/devices/remove', { token }); } catch { /* best effort */ }
}
