import { expect, test } from 'vitest';
import { commitAge } from '../station-branches';

const HOUR = 3600;
const DAY = 24 * HOUR;

// What `git log --format=%cr` says for the same ages.
test.each([
  [1, '1 second ago'],
  [89, '89 seconds ago'],
  [90, '2 minutes ago'],
  [2 * HOUR, '2 hours ago'],
  [36 * HOUR, '2 days ago'],
  [13 * DAY, '13 days ago'],
  [14 * DAY, '2 weeks ago'],
  [70 * DAY, '2 months ago'],
  [400 * DAY, '1 year, 1 month ago'],
  [2200 * DAY, '6 years ago'],
])('a commit made %i seconds ago reads as in Git', (seconds, words) => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  const at = new Date(now - seconds * 1000).toISOString();
  expect(commitAge(at, now)).toBe(words);
});

test('without a time nothing is said', () => {
  expect(commitAge(undefined)).toBe('');
});
