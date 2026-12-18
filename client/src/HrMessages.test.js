import { fireEvent, render, screen, within } from '@testing-library/react';
import api from './api';
import HrMessages from './HrMessages';
import EmployeeMessages from './EmployeeMessages';

jest.mock('./api', () => ({ get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() }));

const employees = [
  { employeeId: 'E1', fullName: 'Anita', department: 'Sales', active: true },
  { employeeId: 'E2', fullName: 'Kiran', department: 'Tech', active: true },
  { employeeId: 'E3', fullName: 'Old', department: 'Tech', active: false },
];
let sent;
beforeEach(() => {
  jest.clearAllMocks();
  sent = [{ id: 'm1', kind: 'announcement', title: 'Team lunch', body: 'Friday at 1 pm.', date: null, departments: [], showUntil: '2026-12-30', createdAt: '2026-12-16T05:00:00Z', createdByName: 'Surya', readCount: 3, withdrawnAt: null }];
  api.get.mockImplementation(async path => ({ data: {
    '/messages/admin': { messages: sent, today: '2026-12-18' },
    '/hr/attendance/calendar': { workDays: [1, 2, 3, 4, 5, 6], holidays: ['2026-12-31'], shiftStart: '11:00' },
    '/hr/attendance/employees': employees,
  }[path] }));
  api.post.mockResolvedValue({ data: {} }); api.put.mockResolvedValue({ data: {} }); api.delete.mockResolvedValue({ data: {} });
});

test('HR picks a date in the calendar, previews a holiday message, confirms, and the date becomes a holiday', async () => {
  render(<HrMessages />);
  expect(await screen.findByText('Team lunch')).toBeInTheDocument();
  expect(screen.getByText(/Read by 3/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose the holiday date in the calendar.');
  expect(screen.getByRole('gridcell', { name: /Thursday, 17 December 2026/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('gridcell', { name: /Friday, 25 December 2026/ }));
  expect(screen.getByLabelText('Title')).toHaveValue('Holiday on Fri, 25 Dec');
  expect(screen.getByLabelText('Message')).toHaveValue('The office will be closed on Friday, 25 December 2026. Enjoy the day off!');
  expect(screen.getByRole('article')).toHaveTextContent('Holiday on Fri, 25 Dec');
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Christmas holiday' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  const confirm = screen.getByRole('group', { name: 'Confirm sending' });
  expect(confirm).toHaveTextContent('2 employees');
  expect(confirm).toHaveTextContent('mark Friday, 25 December 2026 as an office holiday');
  expect(api.post).not.toHaveBeenCalled();
  api.post.mockResolvedValueOnce({ data: { push: { sent: 2, failed: 0, phones: 2 } } });
  fireEvent.click(within(confirm).getByRole('button', { name: 'Yes, send' }));
  expect(await screen.findByText(/Message sent to 2 employees\. Notification delivered to 2 phones\./)).toBeInTheDocument();
  expect(api.put).toHaveBeenCalledWith('/hr/attendance/calendar', { workDays: [1, 2, 3, 4, 5, 6], holidays: ['2026-12-25', '2026-12-31'] });
  expect(api.post).toHaveBeenCalledWith('/messages/admin', { kind: 'holiday', title: 'Christmas holiday',
    body: 'The office will be closed on Friday, 25 December 2026. Enjoy the day off!', date: '2026-12-25', departments: [] });
});

test('an announcement can go to chosen departments without touching the attendance calendar', async () => {
  render(<HrMessages />);
  fireEvent.click(await screen.findByRole('radio', { name: 'Announcement' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Sales review' } });
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Monthly review at 4 pm.' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Selected departments' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Sales' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect(screen.getByRole('group', { name: 'Confirm sending' })).toHaveTextContent('1 employee?');
  api.post.mockResolvedValueOnce({ data: { push: { sent: 0, failed: 0, phones: 0 } } });
  fireEvent.click(screen.getByRole('button', { name: 'Yes, send' }));
  expect(await screen.findByText(/Message sent to 1 employee\. No phones are registered/)).toBeInTheDocument();
  expect(api.put).not.toHaveBeenCalled();
  expect(api.post.mock.calls[0][1]).toMatchObject({ kind: 'announcement', date: null, departments: ['Sales'] });
});

test('HR withdraws a message after confirming', async () => {
  render(<HrMessages />);
  fireEvent.click(await screen.findByRole('button', { name: 'Withdraw' }));
  expect(api.delete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Yes, withdraw' }));
  expect(await screen.findByText(/Message withdrawn/)).toBeInTheDocument();
  expect(api.delete).toHaveBeenCalledWith('/messages/admin/m1');
});

test('employees see new messages first and mark them read with Got it', async () => {
  render(<EmployeeMessages messages={[
    { id: 'a', kind: 'holiday', title: 'Christmas holiday', body: 'Office closed.', date: '2026-12-25', read: false },
    { id: 'b', kind: 'announcement', title: 'Team lunch', body: 'Friday at 1 pm.', date: null, read: true },
  ]} />);
  expect(screen.getByText(/Holiday from HR · Friday, 25 December 2026/)).toBeInTheDocument();
  expect(screen.getByText('Earlier messages (1)')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
  expect(api.post).toHaveBeenCalledWith('/messages/read', { ids: ['a'] });
  expect(screen.queryByRole('button', { name: 'Got it' })).not.toBeInTheDocument();
});
