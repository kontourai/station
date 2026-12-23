import { expect, it } from 'vitest';
import { describeStationHomeUpdateChoices } from '../station-home-update-copy.js';

const headings = (from: string, changedAt: string) => {
  const { choices } = describeStationHomeUpdateChoices({
    hold: {
      homeDir: '/h',
      instance: 's',
      installRoot: '/i',
      updateId: 'u',
      backupDir: '/b',
      state: 'needs-operator',
    },
    earlier: { from, homeSchemaVersion: 2, bytes: 1 },
    current: {
      changedAt,
      bytes: 1,
      homeSchemaVersion: 2,
      missing: { files: 0, bytes: 0 },
    },
    problems: {},
    keptDir: '/k',
  });
  return [choices.earlier.heading, choices.current.heading].map(
    (heading) => /(\d{1,2}:\d{2}(?::\d{2})?)/.exec(heading)?.[1],
  );
};

it('gives dates in the same minute their seconds, so they can be told apart', () => {
  const [earlier, current] = headings(
    '2026-12-23T06:36:05.000Z',
    '2026-12-23T06:36:41.000Z',
  );
  expect(earlier).toMatch(/:36:05$/);
  expect(current).toMatch(/:36:41$/);
  // Otherwise minutes are enough.
  for (const time of headings(
    '2026-12-23T06:36:05.000Z',
    '2026-12-23T07:12:41.000Z',
  ))
    expect(time).toMatch(/^\d{1,2}:\d{2}$/);
});
