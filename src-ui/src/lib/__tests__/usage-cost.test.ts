import type { UsageRollupRow } from '@kontourai/station-contracts/usage-rollup';
import { describe, expect, test } from 'vitest';
import { aboutCost, usageCost } from '../usage-cost';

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

describe('what usage cost', () => {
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
      without: ['Codex'],
      partly: [],
    });
  });

  test('without estimates an engine only Station prices has no cost', () => {
    expect(usageCost(split, false)).toEqual({
      costs: [
        { currency: 'USD', amount: 1 },
        { currency: 'EUR', amount: 2 },
      ],
      without: ['Station', 'Codex'],
      partly: [],
    });
  });

  test('an engine with a cost on some days only is named as partly in it', () => {
    const day = (date: string, amount?: number) =>
      row(date, {
        inputTokens: 5,
        ...(amount && { reportedCost: { currency: 'USD', amount } }),
      });
    expect(
      usageCost(
        [
          {
            provider: 'claude',
            rows: [day('2026-12-20', 3), day('2026-12-21')],
          },
        ],
        true,
      ),
    ).toEqual({
      costs: [{ currency: 'USD', amount: 3 }],
      without: [],
      partly: ['Claude Code'],
    });
  });

  test('is said as about so much, in whole amounts from ten', () => {
    expect(aboutCost([])).toBeUndefined();
    expect(aboutCost([{ currency: 'USD', amount: 77.65 }])).toBe('about $78');
    expect(
      aboutCost([
        { currency: 'USD', amount: 4.5 },
        { currency: 'credits', amount: 12 },
      ]),
    ).toBe('about $4.50 and 12 credits');
  });
});
