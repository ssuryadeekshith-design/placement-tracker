import { fireEvent, render, screen } from '@testing-library/react';
import HelpChat from './HelpChat';
test('help is available before sign-in and answers every onboarding topic', () => {
  render(<HelpChat />);
  fireEvent.click(screen.getByRole('button', { name: 'Need help? Chat with guide' }));
  for (const topic of ['Registration', 'Email verification', 'HR approval', 'Check-in', 'Attendance history']) fireEvent.click(screen.getByRole('button', { name: topic }));
  expect(screen.getByRole('log')).toHaveTextContent('Firebase verification email');
  expect(screen.getByRole('log')).toHaveTextContent('Shikshavertex_5G');
  expect(screen.getByRole('log')).toHaveTextContent('morning or afternoon half-day leave');
});
