/** @vitest-environment jsdom */

import type {
  AnalyticsSavedView,
  AnalyticsViewDefinition,
} from '@kontourai/station-contracts/analytics-views';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import type { PrivateInsightsQuery } from '@kontourai/station-sdk/private-insights-query';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { setShowEstimatedCosts } from '../../lib/cost-formatting';

const state = vi.hoisted(() => ({
  scope: {
    apiBase: 'https://station.example.test',
    authorityKey: 'alice',
    isCurrent: (): boolean => true,
  },
  duplicate: false,
  realResults: false,
  views: [] as AnalyticsSavedView[],
  mutation: vi.fn(),
  queries: vi.fn(),
}));
const sourceId = '11234567-89ab-4cde-8fab-0123456789ab';
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => state.scope,
}));
vi.mock(
  '@kontourai/station-sdk/private-insights-query',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-sdk/private-insights-query')
      >();
    return {
      ...fixtureHooks,
      usePrivateInsightsResult: (
        ...args: Parameters<typeof actual.usePrivateInsightsResult>
      ) => {
        const read: (...input: typeof args) => unknown = state.realResults
          ? actual.usePrivateInsightsResult
          : fixtureHooks.usePrivateInsightsResult;
        return read(...args);
      },
    };
  },
);
const fixtureHooks = vi.hoisted(() => ({
  usePrivateOutcomesResult: () => ({
    data: {
      observedTurns: 3,
      coverage: { retentionDays: 7 },
      rows: [{ key: 'codex', completed: 1, aborted: 1, failed: 1 }],
    },
    error: null,
  }),
  usePrivateInsightsInventory: () => ({
    sources: {
      data: [
        {
          id: sourceId,
          stationId: 'source-a',
          origin: 'https://source-a.example.test',
          ready: true,
          retainedCopy: true,
        },
        ...(state.duplicate
          ? [
              {
                id: '41234567-89ab-4cde-8fab-0123456789ab',
                stationId: 'source-a',
                origin: 'https://mirror.example.test',
                ready: true,
                retainedCopy: true,
              },
            ]
          : []),
      ],
      error: null,
      isFetching: false,
    },
    views: { data: state.views, error: null, isFetching: false },
  }),
  useSavedAnalyticsViewMutation: () => ({
    mutateAsync: state.mutation,
    isPending: false,
  }),
  usePrivateInsightsSyncWindow: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  exportSavedAnalyticsView: vi.fn(),
  usePrivateInsightsResult: (
    scope: unknown,
    id: string,
    input: unknown,
    selection: string,
  ) => {
    state.queries(id, input, selection);
    return {
      error: null,
      data: scope
        ? {
            phase: 'ready',
            indexId: 'index',
            validUntil: new Date(Date.now() + 100000).toISOString(),
            receivedAt: new Date().toISOString(),
            retainedCopy: true,
            asOf: { freshness: 'at-captured-source-head' },
            summary: {
              id: 'summary',
              phase: 'ready',
              scanned: 2,
              rows: [
                {
                  key: 'model:claude-opus-5.5',
                  stationId: 'source-a',
                  provider: 'claude',
                  inputTokens: 0,
                  pricingStatus: 'unpriced',
                  receiptCount: 1,
                  reportedCostBuckets: [
                    { amount: 1, currency: 'USD' },
                    { amount: 2, currency: 'EUR' },
                  ],
                  estimatedCost: {
                    amount: 3,
                    currency: 'USD',
                    pricingSnapshotId: 'fixture',
                  },
                },
                {
                  key: 'model:claude-opus-5-5',
                  stationId: 'source-a',
                  provider: 'claude',
                  pricingStatus: 'unpriced',
                  receiptCount: 1,
                },
              ],
            },
            receipts: [],
          }
        : undefined,
      historical: undefined,
    };
  },
}));

vi.mock('./AnalyticsSourceSetup', () => ({ AnalyticsSourceSetup: () => null }));
vi.mock('@kontourai/station-sdk', () => ({
  useInsightsQuery: () => ({ data: undefined }),
}));

import { InsightsDashboard } from './InsightsDashboard';
import { PersonalInsights } from './PersonalInsights';

afterEach(() => {
  cleanup();
  setShowEstimatedCosts(true);
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  state.duplicate = false;
  state.realResults = false;
  state.views = [];
  state.mutation.mockReset();
  state.queries.mockReset();
  state.scope = {
    apiBase: 'https://station.example.test',
    authorityKey: 'alice',
    isCurrent: (): boolean => true,
  };
});

const settle = (ms = 20) => act(() => vi.advanceTimersByTimeAsync(ms));

function privatePage(
  input: PrivateInsightsQuery,
  receipts: object[],
  phase: 'indexing' | 'ready' = 'ready',
) {
  return Response.json({
    data: {
      protocol: 'station-private-usage-receipts/v1',
      indexId: '31234567-89ab-4cde-8fab-0123456789ab',
      phase,
      validUntil: new Date(Date.now() + 3600000).toISOString(),
      afterGlobalSequence: phase === 'ready' ? 10 : 4,
      highWater: 10,
      sourceAuthority: 'not-verified-by-storage',
      coverage: 'retained-observations-only',
      receipts,
      ...(input.mode === 'summary'
        ? {
            summary: {
              id: '41234567-89ab-4cde-8fab-0123456789ab',
              groupBy: input.groupBy,
              phase: 'ready',
              scanned: 0,
              rows: [],
            },
          }
        : {}),
      recipientId: sourceId,
      asOf: {
        stationId: 'source-a',
        streamEpoch: 'epoch-a',
        highWater: 10,
        sourceRevision: 0,
        observedSourceHighWater: 10,
        freshness: 'at-captured-source-head',
      },
    },
  });
}

/** Opens the receipts of a saved view, answered through the real query hook. */
async function openReceipts(answer: (input: PrivateInsightsQuery) => Response) {
  vi.useFakeTimers({ now: new Date('2026-12-15T12:00:00.000Z') });
  state.realResults = true;
  state.views = [
    {
      id: '21234567-89ab-4cde-8fab-0123456789ab',
      revision: 1,
      definition: {
        title: 'Cost',
        sources: [{ recipientId: sourceId }],
        range: { kind: 'relative', days: 7 },
        groupBy: 'model',
        measure: 'reportedCost',
        timeZone: 'UTC',
      },
      updatedAt: new Date().toISOString(),
    },
  ];
  setClientCredentialResolver(() => ({
    origin: state.scope.apiBase,
    requestAuthority: state.scope,
  }));
  vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith(`/recipient-candidates/${sourceId}`))
      return Response.json({
        data: {
          sourceIntent: {
            sourceStationId: 'source-a',
            retention: { mode: 'retained-copy' },
          },
          candidate: { claims: { recipientId: sourceId } },
          phase: 'credential-stored',
        },
      });
    if (!String(url).endsWith('/query'))
      throw new Error(`Unexpected private test request: ${url}`);
    const input: PrivateInsightsQuery = JSON.parse(String(init?.body));
    return input.mode === 'summary' ? privatePage(input, []) : answer(input);
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PersonalInsights />
    </QueryClientProvider>,
  );
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'View receipts' }));
  await settle();
}

test('receipts stay pending while history is indexed, then an empty period says so instead of showing bare headings', async () => {
  let phase: 'indexing' | 'ready' = 'indexing';
  await openReceipts((input) => privatePage(input, [], phase));
  const empty = 'Nothing reported for this period';
  expect(
    screen.getByRole('status', { name: 'Preparing captured history…' }),
  ).toBeTruthy();
  expect(screen.queryByText(empty)).toBeNull();
  expect(screen.queryByRole('columnheader')).toBeNull();
  phase = 'ready';
  await settle(2100);
  expect(screen.getByText(empty)).toBeTruthy();
  expect(screen.queryByRole('columnheader')).toBeNull();
  expect(
    screen.queryByRole('status', { name: 'Preparing captured history…' }),
  ).toBeNull();
});

test('a receipt read that failed on the service recovers with Retry and keeps a known zero apart from a missing amount', async () => {
  let failing = true;
  const receipt = {
    stationId: 'source-a',
    provider: 'claude',
    observedAt: '2026-12-14T12:00:00.000Z',
    pricing: { status: 'unpriced' },
  };
  await openReceipts((input) =>
    failing
      ? Response.json({ error: { code: 'unavailable' } }, { status: 503 })
      : privatePage(input, [
          {
            ...receipt,
            id: 'measured',
            model: 'model-one',
            inputTokens: 0,
            reportedCost: { amount: 2, currency: 'EUR' },
          },
          { ...receipt, id: 'missing' },
        ]),
  );
  const alert = within(screen.getByRole('alert'));
  expect(alert.getByText("Couldn't load receipts")).toBeTruthy();
  fireEvent.click(alert.getByRole('button', { name: 'Retry' }));
  await settle();
  expect(screen.getByText("Couldn't load receipts")).toBeTruthy();
  failing = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  const table = within(screen.getByRole('region', { name: 'Receipts' }));
  expect(
    table.getAllByRole('columnheader').map((cell) => cell.textContent),
  ).toEqual(['Conversation', 'Task', 'Model', 'Input', 'Reported']);
  const [, measured, missing] = table.getAllByRole('row').map((row) =>
    within(row)
      .queryAllByRole('cell')
      .map((cell) => cell.textContent),
  );
  expect(measured).toEqual([
    'Unknown',
    'Unknown',
    'model-one',
    '0',
    '2\u00a0EUR',
  ]);
  expect(missing).toEqual(['Unknown', 'Unknown', 'Unattributed', '—', '—']);
});

test('a refused receipt read names the recovery and offers no Retry that cannot succeed', async () => {
  await openReceipts(() =>
    Response.json(
      { error: { code: 'private_usage_sync_required' } },
      { status: 409 },
    ),
  );
  const alert = within(screen.getByRole('alert'));
  expect(
    alert.getByText('Sync this source before querying the selected window.'),
  ).toBeTruthy();
  expect(alert.queryByRole('button')).toBeNull();
});

test('leaving Personal views asks only that editor and keeps the draft on Cancel', async () => {
  const first = within(render(<InsightsDashboard />).container);
  const other = within(render(<InsightsDashboard />).container);
  for (const [editor, name] of [
    [first, 'Review'],
    [other, 'Separate'],
  ] as const) {
    fireEvent.click(editor.getByRole('tab', { name: 'Personal views' }));
    fireEvent.change(editor.getByLabelText('View name'), {
      target: { value: name },
    });
  }
  const usage = first.getByRole('tab', { name: 'Usage' });
  fireEvent.click(usage);
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(first.getByLabelText('View name')).toHaveProperty('value', 'Review');
  fireEvent.click(usage);
  fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(usage.getAttribute('aria-selected')).toBe('true'));
  expect(first.queryByLabelText('View name')).toBeNull();
  expect(other.getByLabelText('View name')).toHaveProperty('value', 'Separate');
});

test('a saved estimate measure marks its amounts and hides them when this device turns estimates off', async () => {
  state.views = [
    {
      id: '21234567-89ab-4cde-8fab-0123456789ab',
      revision: 1,
      definition: {
        title: 'Estimates',
        sources: [{ recipientId: sourceId }],
        range: { kind: 'relative', days: 7 },
        groupBy: 'model',
        measure: 'estimatedCost',
        timeZone: 'UTC',
      },
      updatedAt: new Date().toISOString(),
    },
  ];
  render(<PersonalInsights />);
  await screen.findByText('$3.0000 est.');
  act(() => setShowEstimatedCosts(false));
  expect(screen.queryByText('$3.0000 est.')).toBeNull();
  expect(screen.getByRole('option', { name: 'Estimated cost' })).toHaveProperty(
    'disabled',
    true,
  );
  act(() => setShowEstimatedCosts(true));
  await screen.findByText('$3.0000 est.');
});
test('the mounted view saves scoped controls, restores a server definition, and hides results until changed selections are applied', async () => {
  const webCrypto = globalThis.crypto;
  vi.stubGlobal('crypto', {
    getRandomValues: webCrypto.getRandomValues.bind(webCrypto),
    subtle: webCrypto.subtle,
  });
  const definition: AnalyticsViewDefinition = {
    title: 'Cost trend',
    sources: [{ recipientId: sourceId }],
    range: { kind: 'relative', days: 14 },
    groupBy: 'model',
    measure: 'reportedCost',
    timeZone: 'UTC',
  };
  const saved: AnalyticsSavedView = {
    id: '21234567-89ab-4cde-8fab-0123456789ab',
    revision: 1,
    definition,
    updatedAt: new Date().toISOString(),
  };
  state.mutation.mockResolvedValue(saved);
  const view = render(<PersonalInsights />);
  fireEvent.change(screen.getByLabelText('View name'), {
    target: { value: 'Cost trend' },
  });
  fireEvent.click(
    screen.getByRole('checkbox', { name: /source-a.example.test/ }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
  await waitFor(() =>
    expect(state.mutation).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'create', definition }),
    ),
  );
  const amounts = await screen.findByText('$1.0000 · 2.0000 EUR');
  expect(screen.getByText('Claude Opus 5.5 (claude-opus-5.5)')).toBeTruthy();
  expect(screen.getByText('Claude Opus 5.5 (claude-opus-5-5)')).toBeTruthy();
  // A narrow column may wrap between amounts, never inside one.
  expect(amounts.textContent).toBe('$1.0000 · 2.0000\u00a0EUR');
  expect(screen.getAllByText('—').length).toBeGreaterThan(0);
  // The legend names the glyph the table actually renders for a gap.
  expect(screen.getByText(/A dash \(—\) means not reported\./)).toBeTruthy();
  expect(screen.queryByText(/left blank/)).toBeNull();
  expect((screen.getByLabelText('Measure') as HTMLSelectElement).value).toBe(
    'reportedCost',
  );
  fireEvent.change(screen.getByLabelText('Group by'), {
    target: { value: 'day' },
  });
  expect(screen.queryByText('$1.0000 · 2.0000 EUR')).toBeNull();
  expect(
    screen.getByText('Apply the changed selection before displaying results.'),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Apply view' }));
  await screen.findByText('$1.0000 · 2.0000 EUR');
  expect(
    state.queries.mock.calls.some(([, input]) => input.groupBy === 'day'),
  ).toBe(true);
  view.unmount();
  state.views = [saved];
  render(<PersonalInsights />);
  await waitFor(() =>
    expect((screen.getByLabelText('View name') as HTMLInputElement).value).toBe(
      'Cost trend',
    ),
  );
  await screen.findByText('$1.0000 · 2.0000 EUR');
});
test('a changed principal or lost host authority does not retain another scope results', async () => {
  const definition: AnalyticsViewDefinition = {
    title: 'Alice private view',
    sources: [{ recipientId: sourceId }],
    range: { kind: 'relative', days: 7 },
    groupBy: 'model',
    measure: 'reportedCost',
    timeZone: 'UTC',
  };
  state.views = [
    {
      id: '21234567-89ab-4cde-8fab-0123456789ab',
      revision: 1,
      definition,
      updatedAt: new Date().toISOString(),
    },
  ];
  const view = render(<PersonalInsights />);
  await screen.findByText('$1.0000 · 2.0000 EUR');
  state.scope = { ...state.scope, authorityKey: 'bob' };
  state.duplicate = false;
  state.views = [];
  view.rerender(<PersonalInsights />);
  expect(screen.queryByText('$1.0000 · 2.0000 EUR')).toBeNull();
  await waitFor(() =>
    expect((screen.getByLabelText('View name') as HTMLInputElement).value).toBe(
      'Personal usage',
    ),
  );
  state.scope = { ...state.scope, isCurrent: () => false };
  view.rerender(<PersonalInsights />);
  expect(screen.queryByLabelText('View name')).toBeNull();
});

test('measure controls use contract values and keep a reported zero separate from missing measurements', async () => {
  const definition: AnalyticsViewDefinition = {
    title: 'Tokens',
    sources: [{ recipientId: sourceId }],
    range: { kind: 'relative', days: 7 },
    groupBy: 'model',
    measure: 'reportedCost',
    timeZone: 'UTC',
  };
  state.views = [
    {
      id: '21234567-89ab-4cde-8fab-0123456789ab',
      revision: 1,
      definition,
      updatedAt: new Date().toISOString(),
    },
  ];
  render(<PersonalInsights />);
  await screen.findByText('$1.0000 · 2.0000 EUR');
  fireEvent.change(screen.getByLabelText('Measure'), {
    target: { value: 'inputTokens' },
  });
  expect(screen.queryByText('$1.0000 · 2.0000 EUR')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Apply view' }));
  await screen.findByText('0');
  expect(screen.getAllByText('—').length).toBeGreaterThan(0);
  expect((screen.getByLabelText('Measure') as HTMLSelectElement).value).toBe(
    'inputTokens',
  );
});

test('selecting terminal outcomes applies a saved-compatible population without attribution filters and displays its denominator', async () => {
  render(<PersonalInsights />);
  fireEvent.change(screen.getByLabelText('Data population'), {
    target: { value: 'outcomes' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: /source-a/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply view' }));
  expect(
    await screen.findByText(/Observed turns \(denominator\): 3/),
  ).toBeTruthy();
  expect(screen.getByText(/counts are not full reliability/)).toBeTruthy();
  expect(screen.queryByLabelText('Provider attribution')).toBeNull();
});

test('an old combined saved view with duplicate source identity cannot preview totals and remains available for cleanup', async () => {
  state.duplicate = true;
  state.views = [
    {
      id: '21234567-89ab-4cde-8fab-0123456789ab',
      revision: 1,
      updatedAt: new Date().toISOString(),
      definition: {
        title: 'Old mirror total',
        sources: [
          { recipientId: sourceId },
          { recipientId: '41234567-89ab-4cde-8fab-0123456789ab' },
        ],
        range: { kind: 'relative', days: 14 },
        groupBy: 'model',
        measure: 'reportedCost',
        timeZone: 'UTC',
      },
    },
  ];
  render(<PersonalInsights />);
  expect(
    await screen.findByText(/This selection can't be applied/),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Apply view' })).toHaveProperty(
    'disabled',
    true,
  );
  expect(screen.queryByText('$1.0000 · 2.0000 EUR')).toBeNull();
  expect(screen.getByLabelText('Saved view')).toHaveProperty(
    'value',
    state.views[0].id,
  );
});
