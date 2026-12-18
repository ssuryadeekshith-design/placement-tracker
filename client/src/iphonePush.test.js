import api from './api';
import { registerIphonePush, unregisterIphonePush } from './iphonePush';

jest.mock('./api', () => ({ post: jest.fn(() => Promise.resolve({ data: {} })) }));
beforeEach(() => { jest.clearAllMocks(); window.localStorage.clear(); delete window.webkit; });

test('in the iPhone app the push token is linked once per account and unlinked on log out', async () => {
  const postMessage = jest.fn(async () => ({ token: 'ab'.repeat(32), environment: 'production' }));
  window.webkit = { messageHandlers: { attendance: { postMessage } } };
  expect(await registerIphonePush('u1')).toBe(true);
  expect(postMessage).toHaveBeenCalledWith({ action: 'pushToken' });
  expect(api.post).toHaveBeenCalledWith('/messages/devices', { token: 'ab'.repeat(32), platform: 'ios', environment: 'production' });
  await registerIphonePush('u1');
  expect(api.post).toHaveBeenCalledTimes(1);
  await unregisterIphonePush();
  expect(api.post).toHaveBeenLastCalledWith('/messages/devices/remove', { token: 'ab'.repeat(32) });
});

test('browsers and older iPhone app versions skip notifications quietly', async () => {
  expect(await registerIphonePush('u1')).toBe(false);
  window.webkit = { messageHandlers: { attendance: { postMessage: jest.fn(async () => { throw new Error('Unknown action'); }) } } };
  expect(await registerIphonePush('u1')).toBe(false);
  expect(api.post).not.toHaveBeenCalled();
});
