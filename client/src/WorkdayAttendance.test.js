import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import WorkdayAttendance from './WorkdayAttendance';
import api from './api';

jest.mock('./api', () => ({ get: jest.fn() }));
jest.mock('./firebase', () => ({ auth: { currentUser: { getIdToken: async () => 'fixture-firebase-token' } } }));

const uid = 'employee-1';
const user = { uid, fullName: 'Alex Rao', email: 'alex@example.org', employeeId: 'SV001' };
const checkIn = '2026-11-04T06:01:00.000Z';
const checkOut = '2026-11-04T07:30:00.000Z';
const start = { record: { checkIn, status: 'Late' }, date: '2026-11-04', serverTime: Date.parse(checkOut), offices: [] };

afterEach(() => { delete window.webkit; jest.clearAllMocks(); });

test('shows the name from the work email below the logo', async () => {
  api.get.mockResolvedValue({ data: { ...start, record: null } });
  render(<WorkdayAttendance user={{ ...user, email: 'surya_deekshith-palakurthi@shikshavertex.in' }} />);
  expect(await screen.findByRole('heading', { name: 'Surya Deekshith Palakurthi' })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Shikshavertex logo' })).toBeInTheDocument();
});

test('previous months only show attendance when a saved record or HR decision exists', async () => {
  api.get.mockImplementation(async url => {
    if (url === '/workday/today') return { data: start };
    const month = url.split('=')[1];
    return { data: {
      month,
      hasAttendanceData: month === '2026-10',
      days: [{ date: `${month}-02`, status: month === '2026-10' ? 'Leave' : 'Holiday' }],
      summary: { present: 0, late: 0, absent: 0 },
    } };
  });
  jest.useFakeTimers().setSystemTime(new Date('2026-12-14T06:00:00Z'));
  try {
    render(<WorkdayAttendance user={user} />);
    await screen.findByText('Attendance marked');
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    await screen.findByText('No data');
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    await screen.findByText('No data');
    expect(screen.getByLabelText('Month')).toHaveValue('2026-11');
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Next month' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(await screen.findByRole('cell', { name: 'Leave' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'This month' }));
    expect(screen.getByLabelText('Month')).toHaveValue('2026-12');
    await screen.findByText('No data');
  } finally { jest.useRealTimers(); }
});

test('an existing check-in is shown and early check-out only submits after confirmation', async () => {
  api.get.mockResolvedValue({ data: start });
  const native = jest.fn(async ({ action }) => ({ status: 200, data: action === 'markWorkday' ? { record: { ...start.record, checkOut, workedSeconds: 5340 } } : { pending: false } }));
  window.webkit = { messageHandlers: { attendance: { postMessage: native } } };
  render(<WorkdayAttendance user={user} />);
  expect(await screen.findByText('Attendance marked')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /mark your attendance/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Mark check-out' }));
  expect(screen.getByRole('alertdialog', { name: 'Early Check-Out?' })).toBeInTheDocument();
  await waitFor(() => expect(native).toHaveBeenCalledWith(expect.objectContaining({ action: 'checkoutAlert' })));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(native.mock.calls.some(([body]) => body.action === 'markWorkday')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Mark check-out' }));
  fireEvent.click(screen.getByRole('button', { name: 'Yes, Check Out' }));
  expect(await screen.findByText(/1h 29m worked/)).toBeInTheDocument();
  expect(native).toHaveBeenCalledWith(expect.objectContaining({ action: 'markWorkday', kind: 'out', confirmedEarly: true }));
  expect(screen.queryByRole('button', { name: 'Mark check-out' })).not.toBeInTheDocument();
});
