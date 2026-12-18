import { fireEvent, render, screen } from '@testing-library/react';
import api from './api';
import WorkdayAdmin from './WorkdayAdmin';
import { hrNative } from './hrNative';

jest.mock('./api', () => ({ get: jest.fn(), put: jest.fn(() => Promise.resolve({ data: {} })) }));
jest.mock('./hrNative', () => ({ isAndroidHr: true, hrNative: jest.fn() }));

const policy = { shiftStart: '11:00', shiftEnd: '20:00', workDays: [1, 2, 3, 4, 5, 6], holidays: [],
  offices: [{ id: 'blr', name: 'Bengaluru office', latitude: 12.91, longitude: 77.62, radiusMeters: 100, maxAccuracyMeters: 50,
    requireWifi: false, bssids: [], allowedIps: [] }] };

beforeEach(() => {
  jest.clearAllMocks();
  api.get.mockImplementation(path => Promise.resolve({ data: path === '/workday/admin' ? { policy, corrections: [], integrity: [] } : [] }));
});

test('HR adds the Wi-Fi the Android phone is connected to, then saves it', async () => {
  hrNative.mockResolvedValue({ ssid: 'Shikshavertex_5G', bssid: 'AA:BB:CC:DD:EE:01' });
  render(<WorkdayAdmin settingsOnly />);
  fireEvent.click(await screen.findByText('Offices, shift hours and holidays'));
  fireEvent.click(screen.getByRole('button', { name: 'Add the Wi-Fi this phone is connected to' }));
  expect(await screen.findByText(/Added Shikshavertex_5G \(aa:bb:cc:dd:ee:01\)/)).toBeInTheDocument();
  expect(hrNative).toHaveBeenCalledWith('officeWifi');
  expect(screen.getByLabelText('Approved BSSIDs')).toHaveValue('aa:bb:cc:dd:ee:01');
  fireEvent.click(screen.getByRole('button', { name: 'Add the Wi-Fi this phone is connected to' }));
  expect(await screen.findByText(/already approved/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save attendance policy' }));
  expect(await screen.findByText('Attendance policy saved.')).toBeInTheDocument();
  expect(api.put.mock.calls[0][1].offices[0].bssids).toEqual(['aa:bb:cc:dd:ee:01']);
});

test('a phone that does not share the router address gets a clear message', async () => {
  hrNative.mockResolvedValue({ ssid: 'Shikshavertex_5G', bssid: '' });
  render(<WorkdayAdmin settingsOnly />);
  fireEvent.click(await screen.findByText('Offices, shift hours and holidays'));
  fireEvent.click(screen.getByRole('button', { name: 'Add the Wi-Fi this phone is connected to' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/Turn on Location/);
});
