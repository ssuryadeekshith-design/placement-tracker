const variables = ['REACT_APP_FIREBASE_API_KEY', 'REACT_APP_FIREBASE_AUTH_DOMAIN', 'REACT_APP_FIREBASE_PROJECT_ID'];
let saved;
jest.mock('firebase/app', () => ({ initializeApp: jest.fn(() => ({ name: 'fixture' })) }));
jest.mock('firebase/auth', () => ({ getAuth: jest.fn(() => ({ fixture: true })), initializeAuth: jest.fn(() => ({ fixture: 'native' })), indexedDBLocalPersistence: class IndexedDB {}, browserLocalPersistence: class BrowserLocal {} }));
beforeEach(() => { saved = variables.map(key => process.env[key]); variables.forEach(key => delete process.env[key]); jest.resetModules(); });
afterEach(() => variables.forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; }));

test('the hosted portal uses the supplied public Firebase project when no overrides exist', () => {
  const { firebaseConfigured } = require('./firebase');
  const { initializeApp } = require('firebase/app');
  expect(firebaseConfigured).toBe(true);
  expect(initializeApp).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'placementtracker-a1a87', authDomain: 'placementtracker-a1a87.firebaseapp.com' }));
});
test('partial overrides never mix an API key with a different project', () => {
  process.env.REACT_APP_FIREBASE_PROJECT_ID = 'another-project';
  const { firebaseConfigured } = require('./firebase');
  const { initializeApp } = require('firebase/app');
  expect(firebaseConfigured).toBe(false);
  expect(initializeApp).not.toHaveBeenCalled();
});


test('the iPhone workspace reads, writes and removes persisted Firebase state through its native vault', async () => {
  const postMessage = jest.fn().mockResolvedValueOnce({ uid: 'employee' }).mockResolvedValue(null);
  window.shikshavertexKeychainAuth = true;
  window.webkit = { messageHandlers: { attendance: { postMessage } } };
  try {
    const { firebaseConfigured } = require('./firebase');
    const { initializeAuth, getAuth } = require('firebase/auth');
    expect(firebaseConfigured).toBe(true);
    expect(getAuth).not.toHaveBeenCalled();
    const [Vault] = initializeAuth.mock.calls[0][1].persistence;
    const vault = new Vault();
    const key = 'firebase:authUser:fixture';
    expect(await vault._get(key)).toEqual({ uid: 'employee' });
    await vault._set(key, { uid: 'employee' });
    await vault._remove(key);
    expect(postMessage.mock.calls.map(([request]) => request.operation)).toEqual(['get', 'set', 'remove']);
    expect(postMessage).toHaveBeenCalledWith({ action: 'authVault', operation: 'set', key, value: { uid: 'employee' } });
  } finally {
    delete window.shikshavertexKeychainAuth;
    delete window.webkit;
  }
});
