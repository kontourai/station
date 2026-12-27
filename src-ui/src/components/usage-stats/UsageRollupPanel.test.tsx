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
            usageReportedTurnCount: 0 as number | undefined,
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
        inputTokens: 12,
        outputTokens: 8,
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
  test('a disclosure that already names Usage keeps coverage without a second heading', () => {
    render(<UsageRollupPanel embedded />);
    expect(
      screen.queryByRole('heading', { name: 'Usage across Stations' }),
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Coverage incomplete' }),
    ).toBeTruthy();
  });

  test('explains mixed money and source gaps without rendering them as zero', () => {
    render(<UsageRollupPanel />);
    expect(screen.queryByRole('table', { name: 'Tokens & costs' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Codex 20 tokens' }));
    expect(screen.getByRole('tooltip').textContent).toContain(
      'Input 12 · Output 8',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Tokens & costs', expanded: false }),
    );
    expect(screen.getByRole('table', { name: 'Tokens & costs' })).toBeTruthy();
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
    const dialog = screen.getByRole('dialog', { name: 'Source coverage' });
    const details = within(dialog);
    for (const text of [
      'Codex',
      'Offline',
      'Stale',
      '0 / 2',
      '2 / 3',
      '100 usage records omitted',
    ])
      expect(details.getByText(text)).toBeTruthy();
    const station = details.getByRole('meter', {
      name: 'Turns reported by local',
    });
    expect(station.getAttribute('value')).toBe('2');
    expect(station.getAttribute('max')).toBe('3');
    expect(
      details
        .getByRole('meter', { name: 'Turns reported by Codex' })
        .getAttribute('value'),
    ).toBe('0');
    const observed = dialog.querySelector('time');
    expect(observed?.dateTime).toBe('2026-08-25T12:00:00.000Z');
    expect(observed?.textContent).toMatch(/[0-9]/);
    expect(observed?.textContent).not.toBe(observed?.dateTime);
    expect(dialog.querySelectorAll('time')).toHaveLength(1);
    expect(details.getByText(/UTC/).textContent).toMatch(/19.*25/);
    expect(dialog.textContent).not.toContain('2026-08-');
  });

  test('coverage never invents a percentage for a missing count or no observed turns', () => {
    const savedCoverage = result.data.coverage;
    const source = savedCoverage[0]!;
    result.data.coverage = [
      {
        ...source,
        observedTurnCount: 0,
        usageReportedTurnCount: 0,
        droppedReceiptCount: 1,
        providers: [
          { ...source.providers[0]!, usageReportedTurnCount: undefined },
        ],
      },
    ];
    try {
      render(<UsageRollupPanel />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Coverage incomplete' }),
      );
      const details = within(
        screen.getByRole('dialog', { name: 'Source coverage' }),
      );
      expect(details.queryByRole('meter')).toBeNull();
      expect(details.getByText('0 / 0')).toBeTruthy();
      expect(details.getByText('— / 2')).toBeTruthy();
      expect(details.getByText('1 usage record omitted')).toBeTruthy();
    } finally {
      result.data.coverage = savedCoverage;
    }
  });

  test('keeps partial pricing visible beside an available estimate and its source', () => {
    const row = result.data.rows[1]!;
    const status = row.pricingStatus;
    row.pricingStatus = 'partial';
    try {
      render(<UsageRollupPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Tokens & costs' }));
      expect(
        screen.getByRole('cell', {
          name: /Partially priced · .*est\. .*catalog-usd/,
        }),
      ).toBeTruthy();
    } finally {
      row.pricingStatus = status;
    }
  });

  test('offers encoded conversation and Task drilldown links', () => {
    render(<UsageRollupPanel />);
    fireEvent.click(screen.getByRole('button', { name: /View receipts/ }));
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
      expect(
        screen.getByRole('button', { name: 'Codex 20 tokens' }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Coverage unknown' }));
      expect(
        screen.getByText('Sources did not report coverage for this period'),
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
        screen.queryByRole('button', { name: /View receipts/ }),
      ).toBeNull();
      expect(screen.queryByRole('table')).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Tokens & costs' }),
      ).toBeNull();
      expect(
        screen.getByText('Usage was not reported for this period'),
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
      fireEvent.click(screen.getByRole('button', { name: 'Tokens & costs' }));
      expect(screen.getByText('Mixed: 1.0000 USD, 2.0000 EUR')).toBeTruthy();
      expect(screen.getByText('This page has no usage records')).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /View receipts/ }),
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Next receipts' }));
      expect(screen.getByRole('button', { name: 'First page' })).toBeTruthy();
      fireEvent.click(screen.getByRole('radio', { name: '7 days' }));
      expect(screen.queryByRole('button', { name: 'First page' })).toBeNull();
    } finally {
      result.data = saved;
    }
  });

  test('labels each grouping by its group identity rather than a receipt provider', () => {
    const originalRows = result.data.rows;
    result.data.rows = [
      { ...originalRows[0], key: 'day:2026-08-25' },
      { ...originalRows[0], key: 'day:unattributed' },
    ];
    try {
      render(<UsageRollupPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Group, Provider' }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Day' }));
      fireEvent.click(screen.getByRole('button', { name: 'Tokens & costs' }));
      // The table names a row as the chart above it does.
      expect(screen.getByRole('button', { name: /^Aug 25 / })).toBeTruthy();
      const table = screen.getByRole('table', { name: 'Tokens & costs' });
      expect(
        within(table)
          .getAllByRole('rowheader')
          .map((row) => row.textContent),
      ).toEqual(['Aug 25', 'Unattributed']);
    } finally {
      result.data.rows = originalRows;
    }
  });

  test('a model row gives its exact ID on request, and only where the name hides it', () => {
    const originalRows = result.data.rows;
    result.data.rows = ['acme-large', 'vendor/plain.v2', 'unattributed'].map(
      (id) => ({ ...originalRows[0], key: `model:${id}` }),
    );
    try {
      render(<UsageRollupPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Group, Provider' }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model' }));
      fireEvent.click(screen.getByRole('button', { name: 'Tokens & costs' }));
      expect(
        screen.getAllByRole('button', { name: /^More about/ }),
      ).toHaveLength(1);
      fireEvent.click(
        screen.getByRole('button', { name: 'More about Acme Large' }),
      );
      expect(screen.getByRole('tooltip').textContent).toBe(
        'Model ID: acme-large',
      );
    } finally {
      result.data.rows = originalRows;
    }
  });

  test('keeps small reported amounts distinct from zero across groups, Tasks and retail receipts', () => {
    const saved = result.data;
    const data = structuredClone(saved);
    const amounts = data.rows[0]!.reportedCostBuckets!;
    amounts[0]!.amount = 0.0000012;
    amounts[1]!.amount = 0;
    data.taskOutcomes[0]!.reportedCostBuckets[0]!.amount = 0.000004;
    data.receipts[0]!.retailEquivalent.amount = 0.0000002;
    result.data = data;
    try {
      render(<UsageRollupPanel />);
      expect(screen.getByText('0.000004 USD')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Tokens & costs' }));
      expect(screen.getByText('Mixed: 0.0000012 USD, 0.0000 EUR')).toBeTruthy();
      fireEvent.click(
        screen.getByRole('button', { name: 'View receipts (1)' }),
      );
      expect(screen.getByText('2e-7 USD est. (available)')).toBeTruthy();
    } finally {
      result.data = saved;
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
  const created = screen
    .getByRole('rowheader', { name: /task one/ })
    .querySelector('time');
  expect(created?.dateTime).toBe('2026-08-01T00:00:00.000Z');
  expect(created?.textContent).toMatch(/[0-9]/);
  expect(created?.textContent).not.toBe(created?.dateTime);
  expect(screen.getByText('0.0000 USD')).toBeTruthy();
  expect(
    screen.getByText(/Result quality is not independently evaluated/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Tokens & costs' }));
  expect(
    screen.getByText(
      /Check your provider account for actual charges, subscription fees and quota use/,
    ),
  ).toBeTruthy();
  expect(screen.queryByText('Subscription fee allocation')).toBeNull();
  expect(screen.queryByText('Not configured')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'View receipts (1)' }));
  const receipts = within(
    screen.getByRole('dialog', { name: 'Usage receipts' }),
  );
  expect(
    receipts.getByText('Published-rate retail').nextElementSibling?.textContent,
  ).toBe('2.350000 USD est. (available)');
  expect(
    receipts.getByText('Reported cost').nextElementSibling?.textContent,
  ).toMatch(/0/);
  expect(
    receipts.getByText('Output tokens').nextElementSibling?.textContent,
  ).toBe('—');
  fireEvent.click(receipts.getByRole('button', { name: 'Rate source' }));
  expect(receipts.getByText('https://provider.example/pricing')).toBeTruthy();
  expect(receipts.getByText('tariff-1')).toBeTruthy();
  expect(receipts.getByText('provider-direct')).toBeTruthy();
  expect(receipts.getByText(/Receipts show engine usage/)).toBeTruthy();
  expect(receipts.queryByText(/Account charge: Not reported/)).toBeNull();
});
