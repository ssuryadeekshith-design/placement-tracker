import { fireEvent, render, screen, within } from '@testing-library/react';
import api from './api';
import ReleaseHighlightsAdmin from './ReleaseHighlightsAdmin';

jest.mock('./api', () => ({ get: jest.fn(), put: jest.fn() }));

beforeEach(() => jest.clearAllMocks());

test('HR writes employee and HR highlights per release and sees how people responded', async () => {
  api.get.mockImplementation(path => Promise.resolve({ data: path.startsWith('/app-updates/admin/stats')
    ? { platform: 'android', version: '1.40', sawCard: 12, updatedRightAway: 7, postponed: 4, postponedThenUpdated: 3, updated: 10 }
    : { releases: [], tourTargets: ['history', 'reports'] } }));
  api.put.mockImplementation((_path, body) => Promise.resolve({ data: { ...body, updatedAt: 'now' } }));
  render(<ReleaseHighlightsAdmin />);
  fireEvent.click(screen.getByText('App update highlights'));
  fireEvent.change(screen.getByLabelText('Version'), { target: { value: '1.40' } });
  const [first, second] = screen.getAllByRole('group', { name: /^Highlight/ });
  fireEvent.change(within(first).getByLabelText('Icon'), { target: { value: '📅' } });
  fireEvent.change(within(first).getByLabelText('English'), { target: { value: 'New calendar view for your history' } });
  fireEvent.change(within(first).getByLabelText('Kannada (optional)'), { target: { value: 'ಹೊಸ ಕ್ಯಾಲೆಂಡರ್ ನೋಟ' } });
  fireEvent.change(within(first).getByLabelText('Show in tour (optional)'), { target: { value: 'history' } });
  fireEvent.change(within(second).getByLabelText('Icon'), { target: { value: '📊' } });
  fireEvent.change(within(second).getByLabelText('English'), { target: { value: 'Faster Excel download' } });
  expect(screen.getByText(/Employees will see 1 highlight\(s\); HR will see 1/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Save highlights' }));
  expect(await screen.findByText(/Android 1.40 will show these highlights/)).toBeVisible();
  expect(api.put).toHaveBeenCalledWith('/app-updates/admin/highlights', { platform: 'android', version: '1.40', highlights: [
    { icon: '📅', audience: 'employee', text: { en: 'New calendar view for your history', kn: 'ಹೊಸ ಕ್ಯಾಲೆಂಡರ್ ನೋಟ', hi: '' }, tourTarget: 'history' },
    { icon: '📊', audience: 'hr', text: { en: 'Faster Excel download', kn: '', hi: '' }, tourTarget: null },
  ] });
  fireEvent.click(screen.getByRole('button', { name: 'Show update stats' }));
  const stats = await screen.findByLabelText('Update card results');
  expect(within(stats).getByText('Updated right away').nextSibling).toHaveTextContent('7');
  expect(within(stats).getByText('Postponed').nextSibling).toHaveTextContent('4');
});
