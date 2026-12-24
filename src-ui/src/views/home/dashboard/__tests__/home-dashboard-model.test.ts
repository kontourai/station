import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import type {
  UsageCoverage,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { describe, expect, test } from 'vitest';
import {
  automationsWithRuns,
  axisCeiling,
  coverageNote,
  observedEngines,
  projectTaskRows,
  tokenDays,
  UNSPLIT_SERIES,
  usageCost,
  usageTokens,
} from '../home-dashboard-model';

const row = (day: string, extra: Partial<UsageRollupRow> = {}) =>
  ({
    key: `day:${day}`,
    day,
    stationId: 'local',
    provider: 'claude',
    pricingStatus: 'unpriced',
    receiptCount: 1,
    ...extra,
  }) as UsageRollupRow;
const window = { from: '2026-12-20', to: '2026-12-22' };
const coverage = (extra: Partial<UsageCoverage> = {}): UsageCoverage => ({
  stationId: 'local',
  state: 'complete',
  window,
  ...extra,
});

describe('usage totals', () => {
  test('tokens nothing reported stay absent rather than zero', () => {
    expect(usageTokens([row('2026-12-20')])).toBeUndefined();
    expect(
      usageTokens([
        row('2026-12-20', { inputTokens: 10 }),
        row('2026-12-21', { outputTokens: 5 }),
      ]),
    ).toBe(15);
  });

  const split = [
    {
      provider: 'claude',
      rows: [
        row('2026-12-20', {
          inputTokens: 10,
          reportedCostBuckets: [
            { currency: 'USD', amount: 1 },
            { currency: 'EUR', amount: 2 },
          ],
          // The same turns, priced by Station as well.
          estimatedCostBuckets: [
            { currency: 'USD', amount: 100, pricingSnapshotId: 'p' },
          ],
        }),
      ],
    },
    {
      provider: 'bedrock',
      rows: [
        row('2026-12-21', {
          inputTokens: 5,
          estimatedCostBuckets: [
            { currency: 'USD', amount: 9, pricingSnapshotId: 'p' },
          ],
        }),
      ],
    },
    { provider: 'codex', rows: [row('2026-12-21', { inputTokens: 5 })] },
  ];

  test('one cost per currency, never the same turns twice', () => {
    expect(usageCost(split, true)).toEqual({
      costs: [
        { currency: 'USD', amount: 10 },
        { currency: 'EUR', amount: 2 },
      ],
      without: ['codex'],
    });
  });

  test('without estimates an engine only Station prices has no cost', () => {
    expect(usageCost(split, false)).toEqual({
      costs: [
        { currency: 'USD', amount: 1 },
        { currency: 'EUR', amount: 2 },
      ],
      without: ['station', 'codex'],
    });
  });
});

describe('coverage note', () => {
  test('a complete read says nothing', () => {
    expect(
      coverageNote([
        coverage({ observedTurnCount: 4, usageReportedTurnCount: 4 }),
      ]),
    ).toBeNull();
  });
  test('turns that reported no usage are counted', () => {
    expect(
      coverageNote([
        coverage({
          state: 'partial',
          observedTurnCount: 52,
          usageReportedTurnCount: 41,
        }),
      ]),
    ).toBe('From 41 of 52 turns');
  });
  test('a partial read without counts still says so, and no source is unknown', () => {
    expect(coverageNote([coverage({ state: 'offline' })])).toBe(
      'Some usage is missing',
    );
    expect(coverageNote([])).toBe('Usage coverage is unknown');
  });
  test('a window nothing ran in is not a gap', () => {
    expect(
      coverageNote([
        coverage({
          state: 'unknown',
          observedTurnCount: 0,
          usageReportedTurnCount: 0,
        }),
      ]),
    ).toBeNull();
  });
});

test('engines are those observed in the window, most turns first', () => {
  const providers = [
    { provider: 'claude', observedTurnCount: 2 },
    { provider: 'codex', observedTurnCount: 7 },
    { provider: 'ollama', observedTurnCount: 0 },
    { provider: 'not-an-engine', observedTurnCount: 9 },
  ].map((one) => ({ state: 'complete' as const, window, ...one }));
  expect(observedEngines([coverage({ providers })])).toEqual([
    'codex',
    'claude',
  ]);
});

describe('tokens by day', () => {
  test('a day with no record is kept apart from one that reported no tokens', () => {
    const days = tokenDays(
      {
        window,
        rows: [row('2026-12-20', { inputTokens: 7 }), row('2026-12-22')],
      },
      [],
    );
    expect(days).toEqual([
      {
        date: '2026-12-20',
        recorded: true,
        tokens: 7,
        parts: [{ series: UNSPLIT_SERIES, tokens: 7 }],
      },
      { date: '2026-12-21', recorded: false, parts: [] },
      { date: '2026-12-22', recorded: true, parts: [] },
    ]);
  });

  test('Station’s own providers are one series, and the rest is not hidden', () => {
    const [day] = tokenDays(
      { window, rows: [row('2026-12-20', { inputTokens: 100 })] },
      [
        { provider: 'claude', rows: [row('2026-12-20', { inputTokens: 60 })] },
        { provider: 'ollama', rows: [row('2026-12-20', { inputTokens: 20 })] },
        { provider: 'bedrock', rows: [row('2026-12-20', { inputTokens: 5 })] },
      ],
    );
    expect(day.tokens).toBe(100);
    expect(day.parts).toEqual([
      { series: 'claude', tokens: 60 },
      { series: 'station', tokens: 25 },
      { series: UNSPLIT_SERIES, tokens: 15 },
    ]);
  });
});

test.each([
  [0, 1],
  [3, 4],
  [4_600_000, 5_000_000],
  [1_000, 1_000],
  [1_001, 2_000],
])('the axis for a peak of %i ends at %i', (peak, ceiling) => {
  expect(axisCeiling(peak)).toBe(ceiling);
});

describe('Tasks by Project', () => {
  const task = (id: string, projectId: string, extra = {}) =>
    ({
      id,
      projectId,
      title: id,
      status: 'todo',
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
      ...extra,
    }) as TaskListRecord;

  test('files by lane, leaves canceled out and counts done apart', () => {
    const rows = projectTaskRows(
      [
        task('a', 'web'),
        task('b', 'web', { status: 'blocked' }),
        task('c', 'web', { status: 'done' }),
        task('d', 'web', { status: 'canceled' }),
        task('e', 'gone', { sessionId: 'run' }),
      ],
      [
        {
          threadId: 'run',
          provider: 'codex',
          status: 'running',
          lifecycleState: 'running',
          hasActiveTurn: true,
          createdAt: '2026-12-20T00:00:00Z',
          updatedAt: '2026-12-20T00:00:00Z',
          answerability: { answerable: true },
        } as OrchestrationSessionSummary,
      ],
      [{ slug: 'web', name: 'Web' }],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        slug: 'web',
        name: 'Web',
        open: 2,
        done: 1,
        states: expect.objectContaining({ needs_you: 1, backlog: 1 }),
      }),
      expect.objectContaining({
        slug: undefined,
        name: 'Project unavailable',
        open: 1,
        states: expect.objectContaining({ running: 1 }),
      }),
    ]);
  });
});

test('automations without a recorded run are left out, and a failing one leads', () => {
  const job = (name: string, outcomes?: string[]) =>
    ({
      name,
      provider: 'built-in',
      ...(outcomes ? { recentOutcomes: { outcomes, more: false } } : {}),
    }) as unknown as SchedulerJob;
  expect(
    automationsWithRuns([
      job('fine', ['failed', 'worked']),
      job('never', []),
      job('hidden'),
      job('failing', ['worked', 'failed']),
    ]).map(({ name }) => name),
  ).toEqual(['failing', 'fine']);
});
