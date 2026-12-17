import { ACTION, TRIGGER, decidePrompt, firstName, localDay, remindAt, showPostponedNote } from './updatePrompt';

const at = (hour, minute = 0, day = 17) => new Date(2026, 11, day, hour, minute).getTime();
const today = '2026-12-17';
const decide = (trigger, memory = {}, extra = {}) => decidePrompt({ available: true, required: false, attending: false, trigger, today, now: at(10), memory, ...extra });

test('the full card only follows a successful check-in, once per day', () => {
  expect(decide(TRIGGER.APP_OPEN)).toBe(ACTION.BADGE);
  expect(decide(TRIGGER.RESUME)).toBe(ACTION.BADGE);
  expect(decide(TRIGGER.ATTENDANCE_SUCCESS)).toBe(ACTION.CARD);
  expect(decide(TRIGGER.ATTENDANCE_SUCCESS, { lastCardDay: today })).toBe(ACTION.BADGE);
  expect(decide(TRIGGER.ATTENDANCE_SUCCESS, {}, { available: false })).toBe(ACTION.NONE);
});

test('never during attendance; required updates may open on app start', () => {
  expect(decide(TRIGGER.ATTENDANCE_SUCCESS, {}, { attending: true })).toBe(ACTION.BADGE);
  expect(decide(TRIGGER.APP_OPEN, {}, { required: true, attending: true })).toBe(ACTION.BADGE);
  expect(decide(TRIGGER.APP_OPEN, {}, { required: true })).toBe(ACTION.CARD);
  expect(decide(TRIGGER.RESUME, {}, { required: true })).toBe(ACTION.BADGE);
});

test('remind me later waits for the chosen time, then a gentle banner', () => {
  const tonight = remindAt('tonight', at(10));
  expect(tonight).toBe(at(19));
  const memory = { remindAt: tonight, postponed: 1 };
  expect(decide(TRIGGER.ATTENDANCE_SUCCESS, memory, { now: at(18) })).toBe(ACTION.BADGE);
  expect(decide(TRIGGER.APP_OPEN, memory, { now: at(19, 5) })).toBe(ACTION.WAITING_BANNER);
  expect(decide(TRIGGER.ATTENDANCE_SUCCESS, memory, { now: at(19, 5) })).toBe(ACTION.CARD);
  expect(remindAt('tonight', at(20))).toBe(at(21, 30));
  expect(remindAt('morning', at(10))).toBe(at(9, 0, 18));
  expect(remindAt('morning', at(0, 30))).toBe(at(9));
});

test('helpers', () => {
  expect(showPostponedNote({ postponed: 2 })).toBe(false);
  expect(showPostponedNote({ postponed: 3 })).toBe(true);
  expect(firstName(' Ravi  Kumar')).toBe('Ravi');
  expect(firstName('R')).toBe('');
  expect(localDay(at(10))).toBe(today);
});
