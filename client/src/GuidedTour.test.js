import { fireEvent, render, screen } from '@testing-library/react';
import GuidedTour, { ReplayTourButton } from './GuidedTour';
import api from './api';

jest.mock('./api', () => ({ get: jest.fn(), post: jest.fn() }));

beforeEach(() => {
  jest.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{ left: 20, top: 20, width: 50, height: 50 }]);
  jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 20, top: 20, right: 70, bottom: 70, width: 50, height: 50 });
  localStorage.clear();
  jest.clearAllMocks();
  api.get.mockImplementation(() => new Promise(() => {}));
});

afterEach(() => jest.restoreAllMocks());

test('employee replay opens with no tour response and explains photo setup and biometrics', async () => {
  render(<GuidedTour user={{ uid: 'employee', role: 'student' }} workday><ReplayTourButton /><div data-tour-screen="employee" data-tour-view="today" data-tour-ready="true"><div data-tour="employee-profile" /><button data-tour="employee-settings">Profile and settings</button></div></GuidedTour>);
  fireEvent.click(screen.getByRole('button', { name: 'Replay tour' }));
  expect(await screen.findByRole('heading', { name: 'Your profile' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(await screen.findByRole('heading', { name: 'Add a profile photo' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(await screen.findByRole('heading', { name: 'Set up biometrics' })).toBeInTheDocument();
  expect(screen.getByText(/Use a fingerprint already saved on your Android phone/)).toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
});

test('HR can replay its guide and move through the instructions with the server unavailable', async () => {
  render(<GuidedTour user={{ uid: 'hr', role: 'committee', canViewLiveAttendance: true }} workday><ReplayTourButton /><div data-tour-screen="hr" data-tour-view="today" data-tour-ready="true"><button data-tour="hr-today">Today</button><div data-tour="hr-summary" /></div></GuidedTour>);
  fireEvent.click(screen.getByRole('button', { name: 'Replay tour' }));
  expect(await screen.findByRole('heading', { name: 'Today’s attendance' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(await screen.findByRole('heading', { name: 'Attendance totals' })).toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
});
