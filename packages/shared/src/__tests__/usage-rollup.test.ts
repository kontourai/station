import type { UsageReceipt } from '@kontourai/station-contracts/usage-rollup';
import { describe, expect, test } from 'vitest';
import { foldUsageReceipts } from '../usage-rollup.js';

const window = { from: '2026-08-01', to: '2026-08-30' };
const receipt = (overrides: Partial<UsageReceipt> = {}): UsageReceipt => ({
  id: 'r1',
  stationId: 'local',
  provider: 'claude',
  occurredAt: '2026-08-10T00:00:00.000Z',
  observedAt: '2026-08-10T00:00:00.000Z',
  inputTokens: 10,
  outputTokens: 2,
  pricing: { status: 'unpriced' },
  ...overrides,
});

describe('foldUsageReceipts (station#4135)', () => {
  test.each(['model', 'project', 'conversation', 'task'] as const)(
    'keeps real %s ids distinct from the missing bucket',
    (groupBy) => {
      const receipts = [undefined, 'unattributed', '"unattributed"'].map(
        (id, i) =>
          receipt({
            id: String(i),
            model: id,
            projectSlug: id,
            taskId: id,
            conversationId: id,
          }),
      );
      const result = foldUsageReceipts({
        ...window,
        receipts,
        groupBy,
        coverage: [],
      });
      expect(result.rows.map((row) => row.receiptCount)).toEqual([1, 1, 1]);
    },
  );
  test('uses UTC instants for replacement, inclusive boundaries, ordering and day grouping', () => {
    const result = foldUsageReceipts({
      ...window,
      groupBy: 'day',
      coverage: [],
      receipts: [
        receipt({ id: 'end', observedAt: '2026-08-30T23:59:59Z' }),
        receipt({ id: 'start', observedAt: '2026-07-31T22:00:00-02:00' }),
        receipt({
          id: 'start',
          observedAt: '2026-08-01T01:00:00+02:00',
          inputTokens: 80,
        }),
        receipt({ id: 'outside', observedAt: '2026-08-30T23:00:00-02:00' }),
      ],
    });
    expect(result.rows.map((row) => [row.day, row.inputTokens])).toEqual([
      ['2026-08-01', 10],
      ['2026-08-30', 10],
    ]);
    expect(result.receipts.map((row) => row.id)).toEqual(['start', 'end']);
  });
  test('keeps local label sequence out of every public projection', () => {
    const result = foldUsageReceipts({
      ...window,
      coverage: [],
      receipts: [{ ...receipt(), agentNameSourceSequence: 42 }],
    });
    expect(result.receipts).toEqual([receipt()]);
    expect(result.aggregateReceipts).toEqual([receipt()]);
  });

  test('agent grouping keeps an Agent called unattributed separate from missing attribution', () => {
    const rows = foldUsageReceipts({
      ...window,
      groupBy: 'agent',
      receipts: [
        receipt({ id: 'a', agentId: 'unattributed' }),
        receipt({ id: 'b', inputTokens: 30 }),
        receipt({ id: 'c', agentId: 'unattributed', inputTokens: 7 }),
      ],
      coverage: [],
    }).rows;
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'agent:"unattributed"',
          agentId: 'unattributed',
          inputTokens: 17,
          receiptCount: 2,
        }),
        expect.objectContaining({
          key: 'agent:unattributed',
          agentName: 'Unattributed',
          inputTokens: 30,
          receiptCount: 1,
        }),
      ]),
    );
  });

  test('deduplicates replay and replaces a cumulative correction by observed time', () => {
    const result = foldUsageReceipts({
      ...window,
      receipts: [
        receipt(),
        receipt(),
        receipt({ inputTokens: 25, observedAt: '2026-08-11T00:00:00.000Z' }),
        receipt({ inputTokens: 10, observedAt: '2026-08-10T00:00:00.000Z' }),
      ],
      coverage: [],
    });
    expect(result.rows[0]?.inputTokens).toBe(25);
    expect(result.rows[0]?.receiptCount).toBe(1);
  });

  test('excludes unknown-time legacy receipts from ordinary observation windows', () => {
    const result = foldUsageReceipts({
      ...window,
      receipts: [
        receipt({
          id: 'late',
          occurredAt: undefined,
          observedAt: undefined,
          inputTokens: undefined,
          outputTokens: Number.NaN,
        }),
        receipt({ id: 'skew', occurredAt: '2026-07-30T23:59:00.000Z' }),
      ],
      coverage: [],
    });
    expect(result.receipts.map((item) => item.id)).toEqual(['skew']);
    expect(result.rows[0]?.inputTokens).toBe(10);
  });

  test('keeps model switches separate and refuses mixed currency/snapshot sums', () => {
    const result = foldUsageReceipts({
      ...window,
      receipts: [
        receipt({
          id: 'a',
          model: 'one',
          reportedCost: { amount: 1, currency: 'USD' },
          estimatedCost: {
            amount: 1,
            currency: 'USD',
            pricingSnapshotId: 'p1',
            pricingSnapshotObservedAt: '2026-08-01T00:00:00.000Z',
          },
        }),
        receipt({
          id: 'b',
          model: 'two',
          reportedCost: { amount: 1, currency: 'EUR' },
          estimatedCost: {
            amount: 1,
            currency: 'USD',
            pricingSnapshotId: 'p2',
            pricingSnapshotObservedAt: '2026-08-02T00:00:00.000Z',
          },
        }),
        receipt({
          id: 'c',
          model: 'one',
          reportedCost: { amount: 1, currency: 'USD' },
          estimatedCost: {
            amount: 1,
            currency: 'USD',
            pricingSnapshotId: 'p1',
            pricingSnapshotObservedAt: '2026-08-01T00:00:00.000Z',
          },
        }),
      ],
      coverage: [],
      groupBy: 'provider',
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.reportedCost).toBeUndefined();
    expect(result.rows[0]?.estimatedCost).toBeUndefined();
    expect(result.rows[0]?.reportedCostBuckets).toEqual([
      { amount: 2, currency: 'USD' },
      { amount: 1, currency: 'EUR' },
    ]);
    expect(result.rows[0]?.estimatedCostBuckets).toHaveLength(2);
  });

  test('keeps a partially priced receipt visible without converting it to zero', () => {
    const result = foldUsageReceipts({
      ...window,
      receipts: [
        receipt({ pricing: { status: 'partial', pricingSnapshotId: 'p' } }),
      ],
      coverage: [],
    });
    expect(result.rows[0]).toMatchObject({ pricingStatus: 'partial' });
    expect(result.rows[0]?.estimatedCost).toBeUndefined();
  });

  test('keeps a source page in observation/id order without applying a second offset', () => {
    const result = foldUsageReceipts({
      ...window,
      receipts: [
        receipt({ id: 'a' }),
        receipt({ id: 'b' }),
        receipt({ id: 'c' }),
      ],
      coverage: [],
      pageSize: 2,
    });
    expect(result.receipts.map((item) => item.id)).toEqual(['a', 'b']);
    expect(result.nextCursor).toBeUndefined();
  });

  test('keeps full-window totals independent of the receipt drilldown page', () => {
    const all = [
      receipt({ id: 'first', inputTokens: 10 }),
      receipt({
        id: 'second',
        inputTokens: 20,
        observedAt: '2026-08-11T00:00:00.000Z',
      }),
    ];
    const first = foldUsageReceipts({
      ...window,
      receipts: [all[0]!],
      aggregateReceipts: all,
      coverage: [],
    });
    const second = foldUsageReceipts({
      ...window,
      receipts: [all[1]!],
      aggregateReceipts: all,
      coverage: [],
    });
    expect(first.rows[0]?.inputTokens).toBe(30);
    expect(second.rows[0]?.inputTokens).toBe(30);
    expect(second.receipts.map((item) => item.id)).toEqual(['second']);
  });

  test('uses Station observation time for day grouping under provider clock skew', () => {
    const result = foldUsageReceipts({
      ...window,
      groupBy: 'day',
      receipts: [
        receipt({
          occurredAt: '2026-07-31T23:59:59.000Z',
          observedAt: '2026-08-01T00:00:01.000Z',
        }),
      ],
      coverage: [],
    });
    expect(result.rows[0]?.day).toBe('2026-08-01');
  });
});

test('a provider-cost receipt encountered first does not mark its priced token companion as unpriced', () => {
  const value = foldUsageReceipts({
    ...window,
    groupBy: 'provider',
    coverage: [],
    receipts: [
      receipt({
        id: 'a-cost',
        inputTokens: undefined,
        outputTokens: undefined,
        reportedCost: { amount: 1, currency: 'USD' },
      }),
      receipt({
        id: 'b-tokens',
        pricing: { status: 'priced', pricingSnapshotId: 'p1' },
        estimatedCost: {
          amount: 0.02,
          currency: 'USD',
          pricingSnapshotId: 'p1',
        },
      }),
    ],
  });
  expect(value.rows[0].pricingStatus).toBe('priced');
});

test('the interactive rollup retains its separate 500-receipt coverage cap', () => {
  const value = foldUsageReceipts({
    ...window,
    receipts: Array.from({ length: 503 }, (_, i) =>
      receipt({ id: `receipt-${i}`, inputTokens: 1 }),
    ),
    coverage: [{ stationId: 'local', state: 'unknown', window }],
  });
  expect(value.rows[0].inputTokens).toBe(500);
  expect(value.coverage[0]).toMatchObject({
    state: 'partial',
    droppedReceiptCount: 3,
  });
});

test('cumulative restatements retain separate reasoning and invalidate retail when route or category evidence changes', () => {
  const route = {
    id: 'direct',
    modelRevision: 'r1',
    tariffId: 't1',
    provenance: {
      authority: 'host-observed' as const,
      sourceRef: 'dispatch:1',
    },
  };
  const old = receipt({
    provider: 'codex',
    model: 'model',
    reasoningTokens: 3,
    route,
    retailEquivalent: {
      state: 'available',
      amount: 1,
      currency: 'USD',
      basis: {
        routeId: 'direct',
        modelRevision: 'r1',
        tariffId: 't1',
        sourceUrl: 'https://provider.example/pricing',
        sourceArtifactId: 'source',
        reviewedAt: '2026-08-01T00:00:00.000Z',
        effectiveAt: '2026-08-01T00:00:00.000Z',
        validUntil: '2026-08-30T00:00:00.000Z',
        cacheInput: 'disjoint',
        reasoning: 'included-in-output',
      },
    },
  });
  const partial = receipt({
    ...old,
    observedAt: '2026-08-11T00:00:00.000Z',
    inputTokens: 20,
    outputTokens: undefined,
    reasoningTokens: undefined,
  });
  const result = foldUsageReceipts({
    ...window,
    receipts: [old, partial],
    coverage: [],
  });
  expect(result.aggregateReceipts?.[0]).toMatchObject({
    inputTokens: 20,
    outputTokens: 2,
    reasoningTokens: 3,
  });
  expect(result.aggregateReceipts?.[0]?.retailEquivalent).toBeUndefined();
  expect(result.rows[0]).toMatchObject({
    inputTokens: 20,
    outputTokens: 2,
    reasoningTokens: 3,
  });
  const changedRoute = foldUsageReceipts({
    ...window,
    receipts: [
      old,
      {
        ...old,
        observedAt: '2026-08-11T00:00:00.000Z',
        route: { ...route, tariffId: 't2' },
      },
    ],
    coverage: [],
  });
  expect(changedRoute.aggregateReceipts?.[0]?.retailEquivalent).toBeUndefined();
});
