import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AttendanceAmendment from './AttendanceAmendment';
import api from './api';
jest.mock('./api', () => ({ patch: jest.fn() }));
test('HR departure entry converts India time and refreshes only after saving', async () => {
  api.patch.mockResolvedValue({ data: { success: true } }); const onSaved = jest.fn();
  render(<AttendanceAmendment record={{ id: 'record' }} date="2026-11-04" onSaved={onSaved} />);
  fireEvent.change(screen.getByLabelText('Departure time (India)'), { target: { value: '16:30' } });
  fireEvent.change(screen.getByLabelText('Half-day leave'), { target: { value: 'afternoon' } });
  fireEvent.change(screen.getByLabelText('Reason for HR update'), { target: { value: 'Approved leave' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Save HR update' }).closest('form'));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith('/attendance/record', { departureTime: '2026-11-04T11:00:00.000Z', halfDayLeave: 'afternoon', reason: 'Approved leave' });
});
