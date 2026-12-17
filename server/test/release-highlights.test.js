const test = require('node:test');
const assert = require('node:assert/strict');
const { validHighlights, highlightsFor, summarize } = require('../release-highlights');

const item = (audience, en, extra = {}) => ({ icon: '⚡', ...extra, audience, text: { en, ...extra.text } });

test('highlights are validated: icon, English line, audience, tour target and at most 4 per audience', () => {
  const saved = validHighlights([item('employee', '  Mark attendance   2x faster ', { text: { kn: 'ಹಾಜರಾತಿ ವೇಗ' } }), item('hr', 'Faster Excel download', { tourTarget: 'reports' })]);
  assert.equal(saved[0].text.en, 'Mark attendance 2x faster');
  assert.equal(saved[0].text.kn, 'ಹಾಜರಾತಿ ವೇಗ');
  assert.equal(saved[1].tourTarget, 'reports');
  assert.throws(() => validHighlights([item('employee', 'ok line', { icon: '' })]), /icon/);
  assert.throws(() => validHighlights([item('employee', '')]), /English/);
  assert.throws(() => validHighlights([item('managers', 'Something')]), /who sees it/);
  assert.throws(() => validHighlights([item('employee', 'Something', { tourTarget: 'settings-secret' })]), /screen area/);
  assert.throws(() => validHighlights([1, 2, 3, 4, 5].map(n => item('employee', `Benefit ${n}`))), /at most 4/);
  assert.throws(() => validHighlights([...[1, 2, 3].map(n => item('hr', `HR ${n}`)), item('everyone', 'Both'), item('hr', 'One more')]), /HR can see at most 4/);
});

test('employees see employee + everyone highlights, HR sees HR + everyone, in their language with English fallback', () => {
  const list = [item('employee', 'Faster check-in', { text: { hi: 'तेज़ चेक-इन' } }), item('hr', 'Faster Excel download'), item('everyone', 'Fixed the location issue')];
  assert.deepEqual(highlightsFor(list, { hr: false, language: 'hi' }).map(h => h.text), ['तेज़ चेक-इन', 'Fixed the location issue']);
  assert.deepEqual(highlightsFor(list, { hr: true, language: 'kn' }).map(h => h.text), ['Faster Excel download', 'Fixed the location issue']);
});

test('stats count saw, updated right away, postponed and updated', () => {
  assert.deepEqual(summarize([
    { seenAt: 'x', rightAway: true, postponed: 0, updatedAt: 'y' },
    { seenAt: 'x', postponed: 2, updatedAt: 'y' },
    { seenAt: 'x', postponed: 1 },
    {},
  ]), { sawCard: 3, updatedRightAway: 1, postponed: 2, postponedThenUpdated: 1, updated: 2 });
});
