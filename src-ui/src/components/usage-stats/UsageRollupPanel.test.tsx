/** @vitest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

const result = vi.hoisted(() => ({
  data: {
    coverage: [
      {
        stationId: 'local',
        state: 'partial',
        observedThrough: '2026-08-25T12:00:00.000Z',
        observedTurnCount: 3,
        usageReportedTurnCount: 2,
        droppedReceiptCount: 100,
        droppedReceiptWindow: { from: '2026-08-19', to: '2026-08-25' },
        window: { from: '2026-08-19', to: '2026-08-25' },
        providers: [
          {
            provider: 'codex',
            state: 'offline',
            freshness: 'stale',
            observedTurnCount: 2,
            usageReportedTurnCount: 0,
            window: { from: '2026-08-19', to: '2026-08-25' },
          },
        ],
      },
    ],
    rows: [
      {
        key: 'provider:codex',
        stationId: 'local',
        provider: 'codex',
        pricingStatus: 'partial',
        receiptCount: 2,
        reportedCostBuckets: [
          { amount: 1, currency: 'USD' },
          { amount: 2, currency: 'EUR' },
        ],
      },
      {
        key: 'provider:bedrock',
        stationId: 'local',
        provider: 'bedrock',
        pricingStatus: 'priced',
        receiptCount: 1,
        estimatedCost: {
          amount: 1,
          currency: 'USD',
          pricingSnapshotId: 'catalog-usd',
          pricingSnapshotObservedAt: '2026-08-25T12:00:00.000Z',
          pricingSnapshotSource: 'station.bedrock-model-catalog:us-west-2',
        },
      },
    ],
    taskOutcomes: [
      {
        stationId: 'local',
        taskId: 'task one',
        receiptCount: 1,
        state: 'available',
        taskCreatedAt: '2026-08-01T00:00:00.000Z',
        status: 'done',
        reportedCostBuckets: [{ amount: 0, currency: 'USD' }],
      },
    ],
    receipts: [
      {
        id: 'receipt',
        stationId: 'local',
        provider: 'codex',
        conversationId: 'conversation/one',
        taskId: 'task one',
        pricing: { status: 'unpriced' },
        reportedCost: { amount: 0, currency: 'USD' },
        retailEquivalent: {
          state: 'available',
          amount: 2.35,
          currency: 'USD',
          basis: {
            routeId: 'provider-direct',
            tariffId: 'tariff-1',
            sourceUrl: 'https://provider.example/pricing',
          },
        },
      },
    ],
  },
  isLoading: false,
  error: null as Error | null,
  refetch: vi.fn(),
}));

vi.mock('@kontourai/station-sdk/usage-rollup-query', () => ({
  useUsageRollupQuery: () => result,
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'local',
    isCurrent: () => true,
  }),
}));

import { UsageRollupPanel } from './UsageRollupPanel';

describe('UsageRollupPanel (station#4135)', () => {
  test('explains mixed money and source gaps without rendering them as zero', () => {
    render(<UsageRollupPanel />);
    // The header legend names the glyph a gap renders as.
    expect(
      screen.getByText(/A dash \(—\) means\s+not\s+reported\./),
    ).toBeTruthy();
    expect(screen.queryByText(/Blank values/)).toBeNull();
    expect(screen.getByText('Mixed: 1.0000 USD, 2.0000 EUR')).toBeTruthy();
    expect(screen.getByText('Partially priced')).toBeTruthy();
    expect(
      screen.getByText(
        /catalog-usd from station\.bedrock-model-catalog:us-west-2, captured/,
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Coverage incomplete' }),
    );
    expect(
      screen.getByRole('dialog', { name: 'Source coverage' }),
    ).toBeTruthy();
    expect(screen.getByText(/2\/3 turns reported usage/)).toBeTruthy();
    expect(
      screen.getByText(/100 receipts omitted for 2026-08-19 to 2026-08-25/),
    ).toBeTruthy();
    const provider = within(screen.getByRole('region', { name: 'codex' }));
    expect(provider.getByText('offline')).toBeTruthy();
    expect(
      provider.getByText(/2026-08-19 to 2026-08-25 · stale freshness/),
    ).toBeTruthy();
    expect(provider.getByText('0/2 turns reported usage')).toBeTruthy();
  });

  test('offers encoded conversation and Task drilldown links', () => {
    render(<UsageRollupPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Receipt drilldown/ }));
    expect(
      screen.getByRole('link', { name: 'Conversation' }).getAttribute('href'),
    ).toBe('/chat/conversation%2Fone');
    expect(
      screen.getByRole('link', { name: 'Task' }).getAttribute('href'),
    ).toBe('/tasks/task%20one');
  });

  test('missing coverage does not deny usage already reported in the window', () => {
    const savedCoverage = result.data.coverage;
    result.data.coverage = [];
    try {
      render(<UsageRollupPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Coverage unknown' }));
      expect(
        screen.getByText('No source coverage reported for this window'),
      ).toBeTruthy();
    } finally {
      result.data.coverage = savedCoverage;
    }
  });

  test('an empty window offers neither an empty table nor a blank receipt dialog', () => {
    const saved = result.data;
    result.data = {
      ...saved,
      rows: [],
      receipts: [],
      taskOutcomes: [],
    };
    try {
      render(<UsageRollupPanel />);
      expect(
        screen.queryByRole('button', { name: /Receipt drilldown/ }),
      ).toBeNull();
      expect(screen.queryByRole('table')).toBeNull();
      expect(
        screen.getByText('No usage reported for this window'),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'Coverage incomplete' }),
      ).toBeTruthy();
    } finally {
      result.data = saved;
    }
  });

  test('an empty receipt page keeps the full-window totals and paging controls', () => {
    const saved = result.data;
    const page = { ...saved, receipts: [], nextCursor: 'next' };
    result.data = page;
    try {
      render(<UsageRollupPanel />);
      expect(screen.getByText('Mixed: 1.0000 USD, 2.0000 EUR')).toBeTruthy();
      expect(screen.getByText('No receipts on this page')).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /Receipt drilldown/ }),
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Next receipts' }));
      expect(screen.getByRole('button', { name: 'First page' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '7 days' }));
      expect(screen.queryByRole('button', { name: 'First page' })).toBeNull();
    } finally {
      result.data = saved;
    }
  });

  test('labels each grouping by its group identity rather than a receipt provider', () => {
    const originalRows = result.data.rows;
    result.data.rows = [{ ...originalRows[0], key: 'day:2026-08-25' }];
    try {
      render(<UsageRollupPanel />);
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: 'day' },
      });
      expect(
        screen.getByRole('rowheader', { name: '2026-08-25' }),
      ).toBeTruthy();
      expect(screen.queryByRole('rowheader', { name: 'codex' })).toBeNull();
    } finally {
      result.data.rows = originalRows;
    }
  });

  test('does not claim cached complete coverage after a failed refetch', () => {
    const savedCoverage = result.data.coverage;
    result.data.coverage = [
      { ...savedCoverage[0], state: 'complete', providers: [] },
    ];
    result.error = new Error('offline');
    try {
      render(<UsageRollupPanel />);
      expect(
        screen.getByRole('button', { name: 'Coverage unavailable' }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(result.refetch).toHaveBeenCalledOnce();
    } finally {
      result.error = null;
      result.data.coverage = savedCoverage;
    }
  });
});

test('keeps Task workflow state, retail equivalent, engine cost and unknown account/quota dimensions separate', () => {
  render(<UsageRollupPanel />);
  expect(
    screen.getByRole('heading', { name: 'Task outcomes and recorded cost' }),
  ).toBeTruthy();
  expect(screen.getByText('Done')).toBeTruthy();
  expect(screen.getByText('0.0000 USD')).toBeTruthy();
  expect(
    screen.getByText(/Result quality is not independently evaluated/),
  ).toBeTruthy();
  fireEvent.click(screen.getByText('Cost and token details'));
  expect(screen.getByText('Account charges')).toBeTruthy();
  expect(screen.getByText('Subscription fee allocation')).toBeTruthy();
  expect(screen.getByText('Quota consumption')).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'Receipt drilldown (1)' }),
  );
  expect(screen.getByText(/Published-rate retail: 2.350000 USD/)).toBeTruthy();
  expect(screen.getByText(/Account charge: Not reported/)).toBeTruthy();
});
