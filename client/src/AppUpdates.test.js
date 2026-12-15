import { fireEvent, render, screen, within } from '@testing-library/react';
import api from './api';
import { AppUpdateBanner, AppUpdateSettings, newerVersion, startAttendanceForUpdate, UpdateProvider, webBuild } from './AppUpdates';

jest.mock('./api', () => ({ get: jest.fn() }));

function ui() {
  return <UpdateProvider><AppUpdateBanner /><AppUpdateSettings /></UpdateProvider>;
}

beforeEach(() => {
  jest.clearAllMocks();
  sessionStorage.clear();
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
});

afterEach(() => { delete window.webkit; });

test('compares store versions numerically and understands CRA assets', () => {
  expect(newerVersion('1.10', '1.9.8')).toBe(true);
  expect(newerVersion('1.2', '1.2.0')).toBe(false);
  expect(newerVersion('1.2', '1.2.1')).toBe(false);
  expect(newerVersion('1.3-rc', '1.2')).toBe(false);
  expect(webBuild(['/app.js', 'https://attendance.example/static/js/main.012345ab.js'])).toBe('012345ab');
});

test('shows the iPhone version, waits for attendance, and opens the store without a download dialog', async () => {
  const postMessage = jest.fn(async ({ action }) => action === 'appUpdateInfo' ? { version: '1.2', language: 'en' } : null);
  window.webkit = { messageHandlers: { attendance: { postMessage } } };
  api.get.mockResolvedValue({ data: { appId: '12345678', version: '1.3', required: true } });
  render(ui());
  expect(await screen.findByText('Version 1.2')).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: 'Update', exact: true }));
  const dialog = screen.getByRole('dialog', { name: 'Update available' });
  expect(within(dialog).queryByRole('button', { name: 'Later' })).toBeNull();
  const finish = startAttendanceForUpdate();
  try {
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update now' }));
    expect(within(dialog).getByText(/attendance is being marked/)).toBeVisible();
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'openAppStore' }));
  } finally { finish(); }
  fireEvent.click(within(dialog).getByRole('button', { name: 'Update now' }));
  expect(postMessage).toHaveBeenCalledWith({ action: 'openAppStore', appId: '12345678' });
  await screen.findByRole('button', { name: 'Check for updates' });
  expect(screen.queryByRole('progressbar')).toBeNull();
});

test('Later hides the optional iPhone update while settings can reopen it', async () => {
  window.webkit = { messageHandlers: { attendance: { postMessage: jest.fn(async () => ({ version: '1.2', language: 'en' })) } } };
  api.get.mockResolvedValue({ data: { appId: '12345678', version: '1.3', required: false } });
  render(ui());
  fireEvent.click(await screen.findByRole('button', { name: 'Update', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Later' }));
  expect(screen.queryByRole('button', { name: 'Update', exact: true })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
  expect(await screen.findByRole('dialog', { name: 'Update available' })).toBeVisible();
});
