import type {
  UsageCoverage,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import { describe, expect, test } from 'vitest';
import {
  axisCeiling,
  coverageNote,
  observedEngines,
  tokenDays,
  UNSPLIT_SERIES,
  usageTokens,
} from '../usage-days';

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

test.each([7, 14, 30])('a read of %i days is that many columns', (count) => {
  const from = new Date(
    Date.parse('2026-12-22T00:00:00Z') - (count - 1) * 86_400_000,
  );
  const days = tokenDays(
    {
      window: { from: from.toISOString().slice(0, 10), to: '2026-12-22' },
      rows: [],
    },
    [],
  );
  expect(days).toHaveLength(count);
  expect(days.at(-1)?.date).toBe('2026-12-22');
});
