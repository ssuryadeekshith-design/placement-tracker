import { fireEvent, render, screen } from '@testing-library/react';
import GuidedTour, { ReplayTourButton } from './GuidedTour';
import api from './api';

jest.mock('./api', () => ({ get: jest.fn(), post: jest.fn() }));

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  api.get.mockImplementation(() => new Promise(() => {}));
});

test('employee replay opens with no tour response and explains photo setup and biometrics', () => {
  render(<GuidedTour user={{ uid: 'employee', role: 'student' }} workday><ReplayTourButton /></GuidedTour>);
  fireEvent.click(screen.getByRole('button', { name: 'Replay tour' }));
  expect(screen.getByRole('heading', { name: 'Your profile' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByRole('heading', { name: 'Add a profile photo' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByRole('heading', { name: 'Set up biometrics' })).toBeInTheDocument();
  expect(screen.getByText(/Use a fingerprint already saved on your Android phone/)).toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
});

test('HR can replay its guide and move through the instructions with the server unavailable', () => {
  render(<GuidedTour user={{ uid: 'hr', role: 'committee', canViewLiveAttendance: true }} workday><ReplayTourButton /></GuidedTour>);
  fireEvent.click(screen.getByRole('button', { name: 'Replay tour' }));
  expect(screen.getByRole('heading', { name: 'Today’s attendance' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByRole('heading', { name: 'Attendance totals' })).toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();
});
