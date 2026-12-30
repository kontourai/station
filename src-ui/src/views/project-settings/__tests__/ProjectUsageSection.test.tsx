/** @vitest-environment jsdom */
import type { UsageRollupRow } from '@kontourai/station-contracts/usage-rollup';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import { setShowEstimatedCosts } from '../../../lib/cost-formatting';

const host = vi.hoisted(() => ({
  apiBase: 'https://station.example.test',
  authorityKey: 'device-one',
  current: true,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: host.apiBase,
    authorityKey: host.authorityKey,
    isCurrent: () => host.current,
  }),
}));

import { ProjectUsageSection } from '../ProjectUsageSection';

type Answer = { status: number; body: unknown };
type Grouping = 'task' | 'model';

function row(key: string, fields: Partial<UsageRollupRow> = {}) {
  return {
    key,
    stationId: 'local',
    provider: 'claude',
    inputTokens: 1_000,
    outputTokens: 200,
    pricingStatus: 'unpriced',
    receiptCount: 1,
    ...fields,
  } satisfies UsageRollupRow;
}

function rollup(rows: UsageRollupRow[], state = 'partial'): Answer {
  const window = { from: '2026-10-19', to: '2026-11-17' };
  return {
    status: 200,
    body: {
      success: true,
      data: {
        window,
        rows,
        receipts: [],
        coverage: [{ stationId: 'local', state, window }],
      },
    },
  };
}

function failed(status: number): Answer {
  return { status, body: { success: false, error: 'Usage read failed' } };
}

/** Input plus output of the default row. */
const TOKENS = (1_200).toLocaleString();
const TASK = row('task:one', { taskId: 'aaaaaaaa-one' });
const MODEL = row('model:opus', { model: 'claude-opus-5-5' });

let answers: Record<Grouping, Answer>;
let client: QueryClient;

beforeEach(() => {
  host.current = true;
  answers = { task: rollup([TASK]), model: rollup([MODEL]) };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setShowEstimatedCosts(true);
  setClientCredentialResolver(() => ({
    origin: host.apiBase,
    requestAuthority: {
      apiBase: host.apiBase,
      authorityKey: host.authorityKey,
      isCurrent: () => true,
    },
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const query = url.searchParams;
      const grouping = query.get('groupBy');
      if (
        url.pathname !== '/api/analytics/usage-rollup' ||
        query.get('projectSlug') !== 'export' ||
        query.get('localOnly') !== '1' ||
        query.get('days') !== '30' ||
        (grouping !== 'task' && grouping !== 'model')
      )
        throw new Error(`Unexpected request: ${url}`);
      const { status, body } = answers[grouping];
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  client.clear();
  setClientCredentialResolver(undefined);
  setShowEstimatedCosts(true);
  vi.unstubAllGlobals();
});

function usage() {
  return (
    <QueryClientProvider client={client}>
      <NavigationProvider>
        <ProjectUsageSection slug="export" />
      </NavigationProvider>
    </QueryClientProvider>
  );
}

function mount() {
  return render(usage());
}

/** What the 30-second poll does. */
async function refresh() {
  await act(async () => {
    await client.refetchQueries();
  });
}

/** The row's Tokens and Cost cells, as read. */
function figuresOf(name: string) {
  return within(
    screen.getByRole('rowheader', { name }).closest('tr') as HTMLElement,
  )
    .getAllByRole('cell')
    .map((cell) => cell.textContent);
}

test('By model shows a readable name and keeps its exact ID on hover', async () => {
  answers.model = rollup([MODEL, row('model:unattributed')]);
  mount();
  const table = within(await screen.findByRole('table', { name: 'By model' }));
  expect(table.getByText('Claude Opus 5.5').title).toBe('claude-opus-5-5');
  expect(table.getByText('Model not reported').title).toBe('');
});

test('By model keeps distinct figures when two IDs have the same name', async () => {
  answers.model = rollup([
    MODEL,
    row('model:claude-opus-5.5', { model: 'claude-opus-5.5', inputTokens: 0 }),
  ]);
  mount();
  await screen.findByRole('table', { name: 'By model' });
  expect(figuresOf('Claude Opus 5.5 (claude-opus-5-5)')[0]).toBe(TOKENS);
  expect(figuresOf('Claude Opus 5.5 (claude-opus-5.5)')[0]).toBe('200');
});

describe('failed and refused reads', () => {
  test.each([
    [403, 'Station refused this device access.'],
    [401, 'Reconnect to Station.'],
    [500, undefined],
  ])(
    'a %i refresh replaces figures shown earlier until a retry succeeds',
    async (status, detail) => {
      mount();
      await screen.findByRole('table', { name: 'By model' });
      expect(screen.getAllByText(TOKENS).length).toBeGreaterThan(0);

      answers = { task: failed(status), model: failed(status) };
      await refresh();
      await screen.findByText("Couldn't load usage");
      if (detail) expect(screen.getByText(detail)).toBeTruthy();
      expect(screen.queryByText(TOKENS)).toBeNull();
      expect(screen.queryByRole('table')).toBeNull();

      answers = { task: rollup([TASK]), model: rollup([MODEL]) };
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await screen.findByRole('table', { name: 'By model' });
      expect(screen.getByRole('table', { name: 'By Task' })).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  test('a failed model read leaves the Task figures in place', async () => {
    answers.model = failed(500);
    mount();
    await screen.findByText("Couldn't load usage by model");
    expect(screen.getByRole('table', { name: 'By Task' })).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'By model' })).toBeNull();
  });

  test('a refused model read withholds older Task figures until a newer Task answer', async () => {
    mount();
    await screen.findByRole('table', { name: 'By model' });

    answers.model = failed(403);
    await act(async () => {
      await client.refetchQueries({
        predicate: ({ queryKey }) => queryKey.includes('model'),
      });
    });
    await screen.findByText("Couldn't load usage");
    expect(screen.queryByRole('table')).toBeNull();

    // Answer times have millisecond precision; the newer one must differ.
    const refusedAt = Date.now();
    await waitFor(() => expect(Date.now()).toBeGreaterThan(refusedAt));
    await act(async () => {
      await client.refetchQueries({
        predicate: ({ queryKey }) => queryKey.includes('task'),
      });
    });
    await screen.findByRole('table', { name: 'By Task' });
    expect(screen.getByText("Couldn't load usage by model")).toBeTruthy();
  });

  test('figures are withheld once the connection is no longer current', async () => {
    const view = mount();
    await screen.findByRole('table', { name: 'By Task' });
    host.current = false;
    view.rerender(usage());
    expect(
      screen.getByText('Connect to this Station to view usage'),
    ).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('records Station could not read are a failure, not an empty Project', async () => {
    answers = { task: rollup([], 'offline'), model: rollup([], 'offline') };
    mount();
    await screen.findByText("Couldn't load usage");
    expect(screen.queryByText('Nothing reported yet')).toBeNull();
  });
});

describe('what each figure means', () => {
  const usd = (amount: number, pricingSnapshotId: string) => ({
    amount,
    currency: 'USD',
    pricingSnapshotId,
  });

  test('unknown tokens stay unknown and a reported zero stays a number', async () => {
    const unknown = { inputTokens: undefined, outputTokens: undefined };
    answers.task = rollup([
      row('task:unattributed', unknown),
      TASK,
      row('task:two', {
        taskId: 'bbbbbbbb-two',
        inputTokens: 0,
        outputTokens: undefined,
        reportedCost: { amount: 0, currency: 'USD' },
      }),
    ]);
    mount();
    await screen.findByRole('table', { name: 'By model' });
    expect(figuresOf('Project chats')).toEqual([
      'Not reported',
      'Not reported',
    ]);
    expect(figuresOf('Task bbbbbbbb')).toEqual(['0', '$0.0000']);
    const total = (label: string) =>
      screen.getByText(label).nextElementSibling?.textContent;
    expect(total('Total tokens')).toBe(TOKENS);
    expect(total('Project chat tokens')).toBe('Not reported');
    expect(
      screen.getByText('Some usage may be missing, so totals may be low.'),
    ).toBeTruthy();
  });

  test('every amount stays visible by price and currency, never summed', async () => {
    answers.task = rollup([
      // One currency under two price snapshots.
      row('task:one', {
        taskId: 'aaaaaaaa-one',
        pricingStatus: 'partial',
        estimatedCostBuckets: [usd(1, 'may'), usd(2, 'june')],
      }),
      row('task:two', {
        taskId: 'bbbbbbbb-two',
        reportedCostBuckets: [
          { amount: 1, currency: 'USD' },
          { amount: 2, currency: 'EUR' },
        ],
      }),
    ]);
    mount();
    await screen.findByRole('table', { name: 'By model' });
    expect(figuresOf('Task aaaaaaaa')[1]).toBe('$1.0000 est. · $2.0000 est.');
    expect(figuresOf('Task bbbbbbbb')[1]).toBe('$1.0000 · 2.0000 EUR');
    expect(screen.queryByText(/mixed/i)).toBeNull();
    expect(
      screen.getByText('Some usage has no price, so estimates may be low.'),
    ).toBeTruthy();
  });

  test('turning estimates off hides them without calling them unreported', async () => {
    const estimate = {
      pricingStatus: 'priced',
      estimatedCost: usd(0.25, 'may'),
    } as const;
    const model = 'us.anthropic.claude-sonnet-5-5-20261001-v1:0-long-context';
    answers = {
      task: rollup(
        [
          row('task:unattributed', estimate),
          TASK,
          row('task:two', {
            ...estimate,
            taskId: 'bbbbbbbb-two',
            reportedCost: { amount: 0.5, currency: 'USD' },
          }),
        ],
        'complete',
      ),
      model: rollup([row('model:long', { model, ...estimate })], 'complete'),
    };
    mount();
    await screen.findByRole('table', { name: 'By model' });
    const costs = () =>
      ['Project chats', 'Task aaaaaaaa', 'Task bbbbbbbb', model].map(
        (name) => figuresOf(name)[1],
      );
    const shown = [
      '$0.2500 est.',
      'Not reported',
      '$0.5000 · $0.2500 est.',
      '$0.2500 est.',
    ];
    expect(costs()).toEqual(shown);
    expect(screen.queryByText(/may be (low|missing)/)).toBeNull();

    act(() => setShowEstimatedCosts(false));
    expect(costs()).toEqual(['Hidden', 'Not reported', '$0.5000', 'Hidden']);
    expect(screen.getByText(/^Estimated costs are hidden\./)).toBeTruthy();
    const name = 'Settings › Chat › Under each answer';
    expect(screen.getByRole('link', { name }).getAttribute('href')).toBe(
      '/settings?view=chat&highlight=under-each-answer',
    );

    act(() => setShowEstimatedCosts(true));
    expect(costs()).toEqual(shown);
    expect(screen.queryByText(/^Estimated costs are hidden\./)).toBeNull();
    expect(screen.queryByRole('link', { name })).toBeNull();
  });
});
