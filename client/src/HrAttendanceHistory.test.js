import { act, render, screen, within } from '@testing-library/react';
import api from './api';
import HrAttendanceHistory from './HrAttendanceHistory';

jest.mock('./api', () => ({ get: jest.fn() }));

test('lists one arrival per employee after the full history download and refreshes it', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-14T07:00:00Z'));
  const row = (name, email, arrivedAt) => ({ name, email, arrivedAt, checkIn: arrivedAt, checkOut: null, employeeId: '', status: arrivedAt ? 'Present' : 'Not marked yet' });
  const amber = row('Amber', 'amber@example.org', '2026-12-14T05:35:00Z');
  const bela = row('Bela', 'bela@example.org', '2026-12-14T05:31:00Z');
  const laterBela = row('Bela', 'bela@example.org', '2026-12-14T05:32:00Z');
  const absent = row('Chandra', 'chandra@example.org', null);
  api.get.mockImplementation(async (path, { params }) => ({ data: {
    date: params.date, rows: api.get.mock.calls.length === 1 ? [amber, absent] : [amber, laterBela, absent, bela],
  } }));
  try {
    const { unmount } = render(<HrAttendanceHistory />);
    const table = await screen.findByRole('table');
    const button = screen.getByRole('button', { name: 'Download this Excel sheet' });
    const list = screen.getByRole('list');
    expect(within(table).getByRole('rowheader', { name: 'Chandra' })).toBeInTheDocument();
    expect(table.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);

    await act(async () => { jest.advanceTimersByTime(30000); });
    expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Bela11:01:00', 'Amber11:05:00']);
    expect(api.get.mock.calls[1][1].params.date).toBe('2026-12-14');
    unmount();
  } finally { jest.useRealTimers(); }
});
