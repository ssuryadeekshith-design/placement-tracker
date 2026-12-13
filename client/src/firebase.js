import { initializeApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, indexedDBLocalPersistence, initializeAuth } from 'firebase/auth';
import publicConfig from './firebase-public.json';

const suppliedConfig = {
  apiKey: process.env.REACT_APP_FIREBASE_API_KEY,
  authDomain: process.env.REACT_APP_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.REACT_APP_FIREBASE_PROJECT_ID,
};

// This is public client metadata from the supplied Android Firebase configuration.
// An explicit partial override must fail closed rather than mix two projects.
const config = Object.values(suppliedConfig).some(Boolean) ? suppliedConfig : publicConfig;
// WKWebView uses the app's ThisDeviceOnly Keychain. Keep Firebase's existing
// migrations for employees signed in before the native storage upgrade.
class IosAuthPersistence {
  type = 'LOCAL';
  _shouldAllowMigration = true;
  _isAvailable = async () => true;
  _addListener() {} // The native workspace has one WebView.
  _removeListener() {}
  async _get(key) { return window.webkit.messageHandlers.attendance.postMessage({ action: 'authVault', operation: 'get', key }); }
  async _set(key, value) { await window.webkit.messageHandlers.attendance.postMessage({ action: 'authVault', operation: 'set', key, value }); }
  async _remove(key) { await window.webkit.messageHandlers.attendance.postMessage({ action: 'authVault', operation: 'remove', key }); }
}
let initializedAuth = null;
if (Object.values(config).every(Boolean)) {
  try {
    const app = initializeApp(config);
    initializedAuth = window.shikshavertexKeychainAuth === true ? initializeAuth(app, { persistence: [IosAuthPersistence, indexedDBLocalPersistence, browserLocalPersistence] }) : getAuth(app);
  }
  catch { /* Invalid deployment configuration should not crash the portal. */ }
}
export const auth = initializedAuth;
export const firebaseConfigured = Boolean(auth);
