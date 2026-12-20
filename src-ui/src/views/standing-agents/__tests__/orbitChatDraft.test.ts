import { expect, test } from 'vitest';
import {
  nextLocalOccurrence,
  orbitDraftFromChat,
  weeklyCron,
  weeklyUtcSchedule,
} from '../orbitChatDraft';

test('the draft is the first message as the brief and the later ones as notes', () => {
  expect(
    orbitDraftFromChat({
      chatTitle: '  Competitor pricing  ',
      requests: ['Compare prices.', 'Monthly only.', 'Every Monday?'],
    }),
  ).toEqual({
    name: 'Competitor pricing',
    brief: 'Compare prices.',
    notes: 'Monthly only.\n\nEvery Monday?',
  });
  expect(orbitDraftFromChat({ chatTitle: '', requests: [] })).toEqual({
    name: '',
    brief: '',
    notes: '',
  });
  const long = orbitDraftFromChat({
    chatTitle: 'n'.repeat(140),
    requests: ['b'.repeat(13_000), 'x'.repeat(9000)],
  });
  expect([long.name.length, long.brief.length, long.notes.length]).toEqual([
    100, 12_000, 8000,
  ]);
});

test('a weekly local time becomes UTC cron, moving the weekday when it crosses midnight', () => {
  // Denver in winter is seven hours behind UTC.
  expect(weeklyUtcSchedule(1, '09:00', 420)).toEqual({
    cron: '0 16 * * 1',
    day: 1,
    time: '16:00',
  });
  expect(weeklyUtcSchedule(6, '20:15', 420)).toEqual({
    cron: '15 3 * * 0',
    day: 0,
    time: '03:15',
  });
  // Sydney is ahead of UTC, so an early Sunday run is Saturday in UTC.
  expect(weeklyUtcSchedule(0, '02:00', -600)).toEqual({
    cron: '0 16 * * 6',
    day: 6,
    time: '16:00',
  });
  expect(weeklyUtcSchedule(3, '12:30', 0)?.cron).toBe('30 12 * * 3');
  expect(weeklyUtcSchedule(3, '25:00', 0)).toBeUndefined();
  expect(weeklyUtcSchedule(7, '09:00', 0)).toBeUndefined();
});

test('a weekly time in the routine’s own zone keeps its weekday', () => {
  expect(weeklyCron(1, '09:05')).toBe('5 9 * * 1');
  expect(weeklyCron(1, '')).toBeUndefined();
});

test('the next occurrence is this week’s when it is still ahead, else next week’s', () => {
  const wednesdayNoon = new Date(2026, 11, 16, 12, 0);
  const day = wednesdayNoon.getDay();
  const later = nextLocalOccurrence(day, '15:00', wednesdayNoon);
  expect(later && [later.getDate(), later.getHours()]).toEqual([16, 15]);
  const passed = nextLocalOccurrence(day, '09:00', wednesdayNoon);
  expect(passed?.getDate()).toBe(23);
  const monday = nextLocalOccurrence((day + 5) % 7, '09:00', wednesdayNoon);
  expect(monday?.getDate()).toBe(21);
  expect(nextLocalOccurrence(1, 'soon', wednesdayNoon)).toBeUndefined();
});
