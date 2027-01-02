/**
 * @vitest-environment jsdom
 *
 * What one Automations row says, derived from the list read: the schedule as
 * a sentence, the next run, the status word, the flag and the outcome strip's
 * name.
 */
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { describe, expect, test } from 'vitest';
import { scheduleSentence } from '../lib/scheduleSentence';
import { attentionKindLabel } from '../utils/notificationLabels';
import {
  automationCreatedLabel,
  automationCreationLabels,
  automationFlag,
  automationStatus,
  nextRunText,
  outcomesSummary,
  ownChatMessage,
  statusClass,
  statusRank,
} from '../views/schedule/automationRow';

const job = (overrides: Partial<SchedulerJob>): SchedulerJob => ({
  name: 'digest',
  provider: 'built-in',
  prompt: 'x',
  enabled: true,
  ...overrides,
});

describe('scheduleSentence', () => {
  test.each([
    ['0 8 * * 1-5', 'Weekdays at 8:00 AM'],
    ['0 16 * * 1-5', 'Weekdays at 4:00 PM'],
    ['0 9 * * 1', 'Mondays at 9:00 AM'],
    ['0 14 * * 5', 'Fridays at 2:00 PM'],
    ['0 2 * * *', 'Every day at 2:00 AM'],
    ['30 10 * * 0,6', 'Weekends at 10:30 AM'],
  ])('%s reads "%s" in the reader’s own zone', (expr, sentence) => {
    expect(
      scheduleSentence(
        { kind: 'cron', expr, timezone: 'America/Denver' },
        'America/Denver',
      ),
    ).toBe(sentence);
  });

  test('names the rule’s zone when it is not the reader’s', () => {
    expect(
      scheduleSentence(
        { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'America/Denver' },
        'Europe/London',
      ),
    ).toBe('Weekdays at 8:00 AM, Denver time');
    expect(
      scheduleSentence({ kind: 'cron', expr: '0 8 * * 1-5' }, 'Europe/London'),
    ).toBe('Weekdays at 8:00 AM, UTC');
    // POSIX names invert the sign: Etc/GMT+5 is five hours behind UTC.
    expect(
      scheduleSentence(
        { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'Etc/GMT+5' },
        'Europe/London',
      ),
    ).toBe('Weekdays at 8:00 AM, UTC\u22125');
    expect(
      scheduleSentence(
        { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'Etc/GMT-3' },
        'Europe/London',
      ),
    ).toBe('Weekdays at 8:00 AM, UTC+3');
  });

  test('intervals and rules it cannot say plainly fall back honestly', () => {
    expect(
      scheduleSentence({ kind: 'every', everyMs: 2 * 3_600_000 }, 'UTC'),
    ).toBe('Every 2 hours');
    expect(
      scheduleSentence(
        { kind: 'cron', expr: '*/15 * * * *', timezone: 'UTC' },
        'UTC',
      ),
    ).toBe('Every 15 minutes');
  });
});

test('moving it into its own chat says from when, and what stays', () => {
  const says =
    'results and questions come into that chat. Its schedule, past runs and files stay.';
  expect(ownChatMessage(job({}))).toBe(`From the next run, ${says}`);
  expect(ownChatMessage(job({ enabled: false }))).toBe(
    `Once you resume it, ${says}`,
  );
});

describe('nextRunText', () => {
  const now = Date.parse('2026-11-21T12:00:00.000Z');
  test('a paused automation will not run', () => {
    expect(
      nextRunText(
        job({ enabled: false, nextRun: '2026-11-23T08:00:00.000Z' }),
        now,
      ),
    ).toBe("Won't run while paused");
  });
  test('an active one says when, and says unknown when the read has no next run', () => {
    expect(
      nextRunText(job({ nextRun: '2026-11-23T08:00:00.000Z' }), now),
    ).toMatch(/^Next: Mon/);
    expect(nextRunText(job({}), now)).toBe('Next run unknown');
    // The rule is read in its own zone and the next run on the reader's
    // clock: when those differ, the row says whose clock it is.
    const weekdays = job({
      nextRun: '2026-11-23T08:00:00.000Z',
      schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'UTC' },
    });
    expect(nextRunText(weekdays, now, 'America/Denver')).toMatch(
      /^Next: .*\d (AM|PM) your time$/,
    );
    expect(nextRunText(weekdays, now, 'UTC')).toMatch(/^Next: .*\d (AM|PM)$/);
    expect(
      nextRunText(job({ schedule: { kind: 'at', timeMs: now - 1000 } }), now),
    ).toBe('No more runs');
  });
});

describe('status and flag', () => {
  const now = Date.parse('2026-11-21T12:00:00.000Z');
  test('status is Active, Paused, Running or Done, in words', () => {
    expect(automationStatus(job({}), false, now)).toBe('Active');
    expect(automationStatus(job({ enabled: false }), false, now)).toBe(
      'Paused',
    );
    expect(automationStatus(job({}), true, now)).toBe('Running');
    // One that stopped at a tool says what the Inbox says, not "Active"; off or
    // running again, that comes first.
    const stoppedAtTool = {
      at: '2026-11-20T15:00:00.000Z',
      reason: 'Stopped.',
      runId: 'r-1',
    };
    expect(automationStatus(job({ stoppedAtTool }), false, now)).toBe(
      attentionKindLabel({ kind: 'automation-stopped' }),
    );
    expect(
      automationStatus(job({ stoppedAtTool, enabled: false }), false, now),
    ).toBe('Paused');
    expect(automationStatus(job({ stoppedAtTool }), true, now)).toBe('Running');
    // It waits for the person, so it stands above the ones that run.
    expect(statusRank(job({ stoppedAtTool }), now)).toBeLessThan(
      statusRank(job({}), now),
    );
    expect(statusRank(job({ stoppedAtTool, enabled: false }), now)).toBe(1);
  });

  test('a one-time automation that has had its run is Done, on or off', () => {
    const at = now - 3_600_000;
    const ran = {
      schedule: { kind: 'at' as const, timeMs: at },
      lastRun: new Date(at + 5_000).toISOString(),
      recentOutcomes: { outcomes: ['worked' as const], more: false },
    };
    // Kept after its run (on), and turned off by "remove it after it runs".
    expect(automationStatus(job(ran), false, now)).toBe('Done');
    expect(automationStatus(job({ ...ran, enabled: false }), false, now)).toBe(
      'Done',
    );
    expect(nextRunText(job({ ...ran, enabled: false }), now)).toMatch(/^Ran /);
    expect(statusRank(job(ran), now)).toBe(2);
    // Without outcomes the read cannot say its last row was a run.
    expect(nextRunText(job({ ...ran, recentOutcomes: undefined }), now)).toBe(
      'No more runs',
    );
    // A run by hand before its time leaves it waiting for that time.
    const early = {
      schedule: { kind: 'at' as const, timeMs: now + 3_600_000 },
      lastRun: new Date(now - 60_000).toISOString(),
      nextRun: new Date(now + 3_600_000).toISOString(),
    };
    expect(automationStatus(job(early), false, now)).toBe('Active');
    expect(nextRunText(job(early), now)).toMatch(/^Next: /);
    // Its time passed with no run at or after it: not finished.
    expect(
      automationStatus(
        job({
          schedule: { kind: 'at', timeMs: at },
          lastRun: new Date(at - 60_000).toISOString(),
        }),
        false,
        now,
      ),
    ).toBe('Active');
  });

  test('failures in a row are a flag; Station pausing itself replaces it', () => {
    expect(automationFlag(job({}))).toBeNull();
    expect(automationFlag(job({ consecutiveFailures: 1 }))).toBe(
      "Last run didn't work",
    );
    expect(automationFlag(job({ consecutiveFailures: 2 }))).toBe(
      "Last 2 runs didn't work",
    );
    expect(
      automationFlag(
        job({
          enabled: false,
          consecutiveFailures: 5,
          pausedItself: { failures: 5, at: '2026-11-21T02:00:00.000Z' },
        }),
      ),
    ).toBe("Paused itself after 5 runs that didn't work");
  });
});

test('a one-time automation whose run a restart cut off is not Done', () => {
  const at = Date.parse('2026-12-27T18:00:00.000Z');
  const once = (outcome: 'interrupted' | 'worked') =>
    job({
      schedule: { kind: 'at', timeMs: at },
      lastRun: new Date(at + 1_000).toISOString(),
      recentOutcomes: { outcomes: [outcome], more: false },
    });
  const now = at + 60_000;
  expect(automationStatus(once('interrupted'), false, now)).toBe('Interrupted');
  expect(automationFlag(once('interrupted'))).toBeNull();
  expect(automationStatus(once('worked'), false, now)).toBe('Done');
});

describe('outcomesSummary', () => {
  test('counts what the strip shows and says whether older runs exist', () => {
    expect(
      outcomesSummary(
        job({
          recentOutcomes: {
            outcomes: ['worked', 'failed', 'worked'],
            more: false,
          },
        }),
      ),
    ).toBe('All 3 runs: 2 worked, 1 failed');
    expect(
      outcomesSummary(
        job({
          recentOutcomes: { outcomes: Array(12).fill('worked'), more: true },
        }),
      ),
    ).toBe('Last 12 runs: 12 worked');
    expect(
      outcomesSummary(
        job({ recentOutcomes: { outcomes: ['skipped'], more: false } }),
      ),
    ).toBe('One run: 1 skipped');
    expect(
      outcomesSummary(
        job({
          recentOutcomes: { outcomes: ['interrupted', 'worked'], more: false },
        }),
      ),
    ).toBe('All 2 runs: 1 worked, 1 interrupted');
  });
  test('absent outcomes are unknown and an empty list is no runs', () => {
    expect(outcomesSummary(job({}))).toBe('Recent runs unknown');
    expect(
      outcomesSummary(job({ recentOutcomes: { outcomes: [], more: false } })),
    ).toBe('No runs yet');
  });
});

describe('automationCreationLabels', () => {
  const made = (name: string, createdAt: string) =>
    job({
      name: name.toLowerCase().replace(/\W+/g, '-'),
      displayName: name,
      createdAt,
    });
  const now = Date.parse('2026-12-05T12:00:00Z');

  test('a name nothing else shares carries no date', () => {
    const only = made('Digest', '2026-12-01T12:00:00Z');
    expect(automationCreationLabels([only], now).has(only)).toBe(false);
  });

  test('a missing or invalid date still counts as a shared name but gets no label', () => {
    const dated = made('  Digest ', '2026-12-01T12:00:00Z');
    const missing = job({ name: 'digest' });
    const invalid = made('Report', 'invalid');
    const report = made('REPORT', '2026-12-01T12:00:00Z');
    const labels = automationCreationLabels(
      [dated, missing, invalid, report],
      now,
    );
    expect(labels.get(dated)).toBe('Created Dec 1');
    expect(labels.get(report)).toBe('Created Dec 1');
    expect(labels.has(missing)).toBe(false);
    expect(labels.has(invalid)).toBe(false);
  });

  test('the same name on different days reads by day', () => {
    const a = made('Weekly brief', '2026-11-01T12:00:00Z');
    const b = made('weekly brief', '2026-11-20T12:00:00Z');
    const labels = automationCreationLabels([a, b], now);
    expect(labels.get(a)).toBe('Created Nov 1');
    expect(labels.get(b)).toBe('Created Nov 20');
  });

  test('the same name on the same day adds the time, so two rows differ', () => {
    const a = made('Audit', '2026-12-05T10:15:00Z');
    const b = made('Audit', '2026-12-05T15:42:00Z');
    const labels = automationCreationLabels([a, b], now);
    const first = labels.get(a);
    const second = labels.get(b);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^Created Dec 5, \d{1,2}:\d{2}/);
    expect(second).toMatch(/^Created Dec 5, \d{1,2}:\d{2}/);
  });

  test('two made in the same minute are told apart by the second', () => {
    const a = made('Audit', '2026-12-05T10:15:07Z');
    const b = made('Audit', '2026-12-05T10:15:41Z');
    const labels = automationCreationLabels([a, b], now);
    const first = labels.get(a);
    const second = labels.get(b);
    expect(first).not.toBe(second);
    // The second, and no ordinal: the seconds already tell them apart.
    expect(first).toMatch(/^Created Dec 5, \d{1,2}:15:07\s?[AP]M$/);
    expect(second).toMatch(/^Created Dec 5, \d{1,2}:15:41\s?[AP]M$/);
  });

  test('two made in the very same second are told apart by an ordinal, in creation order', () => {
    const a = made('Audit', '2026-12-05T10:15:07.200Z');
    const b = { ...a, name: 'audit-2' };
    const earlier = {
      ...a,
      name: 'audit-3',
      createdAt: '2026-12-05T10:15:07.100Z',
    };
    const otherProvider = { ...a, provider: 'cloud-scheduler' };
    const labels = automationCreationLabels(
      [b, a, otherProvider, earlier],
      now,
    );
    expect(labels.get(earlier)).toMatch(/ #1$/);
    expect(labels.get(a)).toMatch(/ #2$/);
    expect(labels.get(otherProvider)).toMatch(/ #3$/);
    expect(labels.get(b)).toMatch(/ #4$/);
  });

  test('precision is added only where the short labels collide', () => {
    const early = made('Audit', '2026-12-04T10:15:07Z');
    const a = made('Audit', '2026-12-05T10:15:00Z');
    const b = made('Audit', '2026-12-05T11:30:00Z');
    const labels = automationCreationLabels([early, a, b], now);
    expect(labels.get(early)).toBe('Created Dec 4');
    expect(labels.get(a)).toMatch(/^Created Dec 5, \d{1,2}:\d{2}\s?[AP]M$/);
  });

  test('one made in an earlier year adds the year, and nothing is ever relative', () => {
    const a = made('Audit', '2025-12-05T12:00:00Z');
    const b = made('Audit', '2026-12-04T12:00:00Z');
    const labels = automationCreationLabels([a, b], now);
    expect(labels.get(a)).toBe('Created Dec 5, 2025');
    expect(labels.get(b)).not.toMatch(/ago|today/i);
  });
});

describe('automationCreatedLabel', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');

  test("an automation's own page says its creation in the list's form, never relative", () => {
    expect(
      automationCreatedLabel(job({ createdAt: '2026-12-05T11:59:00Z' }), now),
    ).toBe('Created Dec 5');
    expect(
      automationCreatedLabel(job({ createdAt: '2025-03-02T12:00:00Z' }), now),
    ).toBe('Created Mar 2, 2025');
  });

  test('says nothing when Station recorded no usable creation time', () => {
    expect(
      automationCreatedLabel(job({ createdAt: 'not a date' }), now),
    ).toBeUndefined();
  });
});

describe('one that won’t run', () => {
  const now = Date.parse('2026-12-24T12:00:00.000Z');
  const row = (overrides: Partial<SchedulerJob>) =>
    ({
      name: 'digest',
      provider: 'built-in',
      prompt: 'x',
      enabled: true,
      schedule: { kind: 'every', everyMs: 60_000 },
      wontRun: 'another-person',
      ...overrides,
    }) as SchedulerJob;

  test('says so and why, below the ones that run', () => {
    expect(automationStatus(row({}), false, now)).toBe("Won't run");
    expect(statusClass("Won't run")).toBe('won-t-run');
    expect(nextRunText(row({}), now)).toBe('Somebody else set this up');
    expect(nextRunText(row({ wontRun: 'no-creator' }), now)).toBe(
      'Nobody is recorded for it',
    );
    expect(
      nextRunText(
        row({
          wontRun: 'no-creator',
          createdBy: { userId: 'human:tailscale-serve:bob@example.test' },
        }),
        now,
      ),
    ).toBe(
      'It was made under bob@example.test. Answer whose sign-in that is on Station’s computer first.',
    );
    expect(statusRank(row({}), now)).toBeGreaterThan(
      statusRank(row({ wontRun: undefined }), now),
    );
  });

  test('one that is paused is paused first', () => {
    expect(automationStatus(row({ enabled: false }), false, now)).toBe(
      'Paused',
    );
  });
});
