import { act, fireEvent, render, screen, within } from '@testing-library/react';
import api from './api';
import { AppUpdateBanner, AppUpdateSettings, celebrateAttendanceForUpdate, newerVersion, startAttendanceForUpdate, UpdateProvider,
  useUpdateBadge, useUpdateIdentity, webBuild } from './AppUpdates';

jest.mock('./api', () => ({ get: jest.fn(), post: jest.fn(() => Promise.resolve({})) }));

function Signed({ name = 'Ravi Kumar', hr = false }) {
  useUpdateIdentity(name, hr);
  return useUpdateBadge() ? <span>badge-dot</span> : null;
}
function ui(props) {
  return <UpdateProvider><Signed {...props} /><AppUpdateBanner /><AppUpdateSettings /></UpdateProvider>;
}
function iphone({ installed = '1.2', language = 'en', upgraded = false } = {}) {
  const postMessage = jest.fn(async ({ action }) => action === 'appUpdateInfo' ? { version: installed, language, upgraded } : null);
  window.webkit = { messageHandlers: { attendance: { postMessage } } };
  return postMessage;
}
function server({ store = { appId: '12345678', version: '1.3', required: false }, highlights = [] } = {}) {
  api.get.mockImplementation(path => Promise.resolve({ data: path.startsWith('/app-updates/highlights') ? { highlights } : store }));
}
const events = () => api.post.mock.calls.map(([, body]) => body.event);

beforeEach(() => {
  jest.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
});

afterEach(() => { delete window.webkit; jest.useRealTimers(); });

test('compares store versions numerically and understands CRA assets', () => {
  expect(newerVersion('1.10', '1.9.8')).toBe(true);
  expect(newerVersion('1.2', '1.2.0')).toBe(false);
  expect(newerVersion('1.2', '1.2.1')).toBe(false);
  expect(newerVersion('1.3-rc', '1.2')).toBe(false);
  expect(webBuild(['/app.js', 'https://attendance.example/static/js/main.012345ab.js'])).toBe('012345ab');
});

test('an optional update stays quiet on app open: only the slim banner and the blue dot', async () => {
  iphone();
  server();
  render(ui());
  expect(await screen.findByText('Something new is ready ✨')).toBeVisible();
  expect(screen.getByText('badge-dot')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('the friendly card appears 2 s after attendance succeeds, once a day, with personal headline and highlights', async () => {
  iphone();
  server({ highlights: [{ icon: '⚡', text: 'Mark attendance 2x faster' }, { icon: '🛠️', text: 'Fixed the location issue some of you had' }] });
  render(ui());
  await screen.findByText('Something new is ready ✨');
  jest.useFakeTimers();
  act(() => celebrateAttendanceForUpdate());
  act(() => { jest.advanceTimersByTime(2000); });
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => { jest.advanceTimersByTime(500); });
  jest.useRealTimers();
  const card = await screen.findByRole('dialog', { name: 'Hey Ravi, something new is ready for you! 🎉' });
  expect(within(card).getByText('Version 1.3')).toBeVisible();
  expect(within(card).getByText('Mark attendance 2x faster')).toBeVisible();
  expect(within(card).getByRole('button', { name: 'Update now ✨' })).toBeVisible();
  expect(within(card).getByText('Opens the App Store to finish updating.')).toBeVisible();
  expect(events()).toContain('seen');
  fireEvent.click(within(card).getByRole('button', { name: 'Remind me later' }));
  fireEvent.click(within(card).getByRole('button', { name: 'Tonight' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(events()).toContain('later_tonight');
  const memory = JSON.parse(localStorage.getItem('attendance-update-ios-1.3'));
  expect(memory.postponed).toBe(1);
  expect(memory.remindAt).toBeGreaterThan(Date.now());
  // Already shown today: another check-in today does not reopen it.
  jest.useFakeTimers();
  act(() => celebrateAttendanceForUpdate());
  await act(async () => { jest.advanceTimersByTime(3000); });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a required update opens right after the app starts, has no Later, and waits for attendance before the App Store', async () => {
  const postMessage = iphone();
  server({ store: { appId: '12345678', version: '1.3', required: true } });
  render(ui());
  const card = await screen.findByRole('dialog', { name: 'Hey Ravi, an important update is ready 🛠️' });
  expect(within(card).queryByRole('button', { name: 'Remind me later' })).toBeNull();
  expect(within(card).getByText('This update is needed to keep attendance working.')).toBeVisible();
  const finish = startAttendanceForUpdate();
  try {
    fireEvent.click(within(card).getByRole('button', { name: 'Update now ✨' }));
    expect(within(card).getByText(/attendance is being marked/)).toBeVisible();
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'openAppStore' }));
  } finally { finish(); }
  fireEvent.click(within(card).getByRole('button', { name: 'Update now ✨' }));
  expect(postMessage).toHaveBeenCalledWith({ action: 'openAppStore', appId: '12345678' });
  expect(events()).toContain('update_now');
});

test('after three postponements a gentle note appears; the banner reminds at the chosen time', async () => {
  localStorage.setItem('attendance-update-ios-1.3', JSON.stringify({ postponed: 3, remindAt: Date.now() - 1000, lastCardDay: '2000-01-01' }));
  iphone();
  server();
  render(ui());
  expect(await screen.findByText('Your update is still waiting 🎁')).toBeVisible();
  expect(screen.getByText('Updating keeps attendance working smoothly.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Update', exact: true }));
  const card = await screen.findByRole('dialog', { name: /something new is ready/ });
  expect(within(card).getByText('Updating keeps attendance working smoothly.')).toBeVisible();
});

test('after updating: celebration with the first name, then an optional What\'s new tour with Skip', async () => {
  iphone({ installed: '1.3', upgraded: true });
  server({ store: null, highlights: [{ icon: '📅', text: 'New calendar view for your history', tourTarget: 'history' }] });
  render(<><button data-tour="employee-history">History</button>{ui()}</>);
  const party = await screen.findByRole('dialog', { name: "You're all updated, Ravi! 🎉" });
  expect(events()).toContain('updated');
  fireEvent.click(within(party).getByRole('button', { name: 'Show me' }));
  const tour = await screen.findByRole('dialog', { name: "What's new" });
  expect(within(tour).getByText('New calendar view for your history')).toBeVisible();
  expect(screen.getByRole('button', { name: 'History' })).toHaveClass('update-spotlight');
  fireEvent.click(within(tour).getByRole('button', { name: 'Done' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: 'History' })).not.toHaveClass('update-spotlight');
});

test("Settings has What's new any time, in the app language", async () => {
  iphone({ installed: '1.3', language: 'kn' });
  server({ store: null, highlights: [{ icon: '⚡', text: 'ವೇಗದ ಹಾಜರಾತಿ' }] });
  render(ui());
  fireEvent.click(await screen.findByRole('button', { name: 'ಹೊಸದೇನು' }));
  const sheet = await screen.findByRole('dialog', { name: 'ಹೊಸದೇನು' });
  expect(within(sheet).getByText('ವೇಗದ ಹಾಜರಾತಿ')).toBeVisible();
  expect(api.get).toHaveBeenCalledWith('/app-updates/highlights?platform=ios&version=1.3&lang=kn');
});
