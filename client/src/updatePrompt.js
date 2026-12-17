// Same timing rules as the Android app (UpdatePrompt.kt): attendance first, the full card at most once a day,
// required updates may open right after the app starts, and "Remind me later" waits for the chosen time.

export const TRIGGER = { APP_OPEN: 'app-open', ATTENDANCE_SUCCESS: 'attendance-success', RESUME: 'resume' };
export const ACTION = { CARD: 'card', WAITING_BANNER: 'waiting-banner', BADGE: 'badge', NONE: 'none' };

export function decidePrompt({ available, required, attending, trigger, today, now, memory = {} }) {
  if (!available) return ACTION.NONE;
  if (attending) return ACTION.BADGE;
  if (required) return trigger === TRIGGER.RESUME ? ACTION.BADGE : ACTION.CARD;
  const remindAt = memory.remindAt || 0;
  const remindDue = remindAt > 0 && now >= remindAt;
  if (trigger === TRIGGER.ATTENDANCE_SUCCESS && memory.lastCardDay !== today && (!remindAt || remindDue)) return ACTION.CARD;
  if (remindDue) return ACTION.WAITING_BANNER;
  return ACTION.BADGE;
}

/** "Tonight" = 7 PM, 9:30 PM if it's already evening, else two hours from now. "Tomorrow morning" = 9 AM. */
export function remindAt(choice, now) {
  const at = new Date(now);
  const minutes = at.getHours() * 60 + at.getMinutes();
  if (choice === 'tonight') {
    if (minutes < 19 * 60) { at.setHours(19, 0, 0, 0); return at.getTime(); }
    if (minutes < 21 * 60 + 30) { at.setHours(21, 30, 0, 0); return at.getTime(); }
    return now + 2 * 3600_000;
  }
  if (at.getHours() >= 5) at.setDate(at.getDate() + 1);
  at.setHours(9, 0, 0, 0);
  return at.getTime();
}

export const showPostponedNote = memory => (memory?.postponed || 0) >= 3;

export function firstName(fullName) {
  const first = String(fullName || '').trim().split(/\s+/)[0] || '';
  return first.length >= 2 && first.length <= 24 && /\p{L}/u.test(first) ? first : '';
}

export function localDay(now) {
  const at = new Date(now);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

// Shared highlight targets (also used on Android) → the web app's tour anchors.
export const WEB_TOUR_TARGETS = {
  profile: 'employee-profile', 'profile-settings': 'employee-settings', 'check-in': 'employee-mark',
  confirmation: 'employee-confirmation', history: 'employee-history', reports: 'hr-export', approvals: 'hr-approvals',
};
