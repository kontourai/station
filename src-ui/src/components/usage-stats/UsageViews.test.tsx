/** @vitest-environment jsdom */

import { defaultStorage } from '@kontourai/station-connect';
import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import type {
  EngineAccounts,
  EngineAccountUsage,
} from '@kontourai/station-contracts/engine-accounts';
import type {
  UsageRollupGroupBy,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import { orchestrationQueries } from '@kontourai/station-sdk';
import type { UsageRollupQuery } from '@kontourai/station-sdk/usage-rollup-query';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { peerRecordSummary } from '../../__tests__/fixtures/peer-delegation-record';
import { setShowEstimatedCosts } from '../../lib/cost-formatting';
import {
  ChatDetailsUsage,
  SharedChatUsage,
} from '../conversation-stats/ContextPercentage';
import { UsageViews } from './UsageViews';
import { defaultUsageView } from './usage-view-model';

const fixture = vi.hoisted(() => ({
  observation: null as AuthorityObservation | null,
  agentEnabled: true,
  fleet: false,
  authorityKey: 'anderson',
  partial: false,
  modelIds: ['gpt-6'],
  useMuse: false,
  enginesLoading: false,
  accountMode: 'unavailable' as
    | 'unavailable'
    | 'matched'
    | 'unmatched'
    | 'opted-out',
  planReads: vi.fn(),
  projectsStatus: 'ready' as 'ready' | 'loading' | 'error',
  retryProjects: vi.fn(),
  queries: [] as UsageRollupQuery[],
  splitQueries: [] as UsageRollupQuery[],
}));

const groupKeys: Record<UsageRollupGroupBy, string> = {
  day: '2026-12-09',
  model: 'gpt-6',
  provider: 'codex',
  project: 'station',
  agent: '"reviewer"',
  station: 'anderson',
  conversation: 'chat-1',
  task: 'task-1',
  connection: '"primary"',
  modelConnection: '"model-connection"',
};
function results(query: UsageRollupQuery) {
  const group = query.groupBy ?? 'provider';
  const provider = query.provider ?? 'codex';
  const split =
    Boolean(query.provider) &&
    group !== 'connection' &&
    query.credentialProfileRef === undefined;
  const connectionId =
    fixture.accountMode !== 'unavailable' ? 'primary' : undefined;
  const row: UsageRollupRow = {
    key: `${group}:${groupKeys[group]}`,
    stationId: 'anderson',
    provider,
    ...(group === 'project' ? { projectSlug: 'station' } : {}),
    ...(group === 'connection' ? { connectionId } : {}),
    ...(group === 'agent'
      ? { agentId: 'reviewer', agentName: 'Build reviewer' }
      : {}),
    inputTokens: split ? (provider === 'claude' ? 4 : 8) : 12,
    outputTokens: split ? (provider === 'claude' ? 3 : 5) : 8,
    reportedCost: { amount: 0.25, currency: 'USD' },
    estimatedCost: {
      amount: 0.45,
      currency: 'USD',
      pricingSnapshotId: 'published',
    },
    pricingStatus: 'priced',
    receiptCount:
      split ||
      (query.credentialProfileRef && fixture.accountMode === 'unmatched')
        ? 1
        : 2,
  };
  if (fixture.partial && group === 'provider') {
    delete row.inputTokens;
    delete row.outputTokens;
    delete row.reportedCost;
    delete row.estimatedCost;
  }
  return {
    rows:
      group === 'model'
        ? fixture.modelIds.map((id) => ({ ...row, key: `model:${id}` }))
        : [row],
    coverage: [
      {
        state: fixture.partial ? 'partial' : 'complete',
        providers: [
          { provider: 'claude' },
          { provider: fixture.useMuse ? 'muse' : 'codex' },
        ],
      },
    ],
  };
}

vi.mock('@kontourai/station-sdk/usage-rollup-query', () => ({
  useUsageRollupQuery(query: UsageRollupQuery) {
    fixture.queries.push(query);
    if (query.groupBy === 'provider' && fixture.enginesLoading)
      return { isLoading: true };
    if (query.groupBy === 'project' && fixture.projectsStatus !== 'ready') {
      return fixture.projectsStatus === 'loading'
        ? { isLoading: true }
        : {
            error: new Error('Project usage unavailable'),
            refetch: fixture.retryProjects,
          };
    }
    return { isSuccess: true, data: results(query) };
  },
  async fetchUsageRollup(query: UsageRollupQuery) {
    fixture.splitQueries.push(query);
    return results(query);
  },
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery() {
    const data: EngineAccounts = {
      engine: 'codex',
      activeProfileRef: 'work',
      accounts: [
        {
          ref: 'work',
          label: 'Work',
          authState: 'authenticated',
          login: 'device-code',
          providerAllowance: {
            accountKey: 'account',
            provider: 'OpenAI',
            notice: 'Provider allowance',
            noticeRevision: '1',
            enabled: fixture.accountMode !== 'opted-out',
          },
        },
      ],
    };
    return { isSuccess: true, data };
  },
  useEngineAccountUsageQuery(
    id: string,
    ref: string | null,
    _scope: unknown,
    enabled: boolean,
  ) {
    if (enabled) fixture.planReads(id, ref);
    const data: EngineAccountUsage = {
      status: 'ok',
      fetchedAt: '2026-12-09T00:00:00Z',
      planLabel: 'Pro',
      windows: [],
      exhausted: false,
    };
    return { isSuccess: enabled, data };
  },
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({
    data: [
      { id: 'usage-by-agent', enabled: fixture.agentEnabled },
      { id: 'station-fleet-dashboard', enabled: fixture.fleet },
    ],
  }),
  useConversationUsageTreeQuery: () => ({}),
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: fixture.authorityKey,
    isCurrent: () => true,
  }),
}));
vi.mock('../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Anderson',
}));
vi.mock('../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ slug: 'station', name: 'Station' }] }),
}));
vi.mock('../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ observation: fixture.observation }),
}));
vi.mock('../../contexts/StatsContext', () => ({
  useStats: () => ({
    stats: {
      modelId: 'qwen',
      turns: 2,
      toolCalls: 1,
      totalTokens: 300,
      estimatedCost: 0.95,
      reportedCosts: [{ amount: 0.075, unit: 'credit' }],
      measurement: { source: 'station-memory' },
    },
    refetch: vi.fn(),
  }),
}));

function renderViews() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    ...render(<UsageViews />, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    }),
    client,
  };
}

function change(label: string, value: string) {
  fireEvent.click(
    screen.getByRole('button', { name: new RegExp(`^${label}, `) }),
  );
  fireEvent.click(screen.getByRole('menuitemradio', { name: value }));
}

beforeEach(() => {
  localStorage.clear();
  fixture.observation = {
    schemaVersion: 'station.authority-observation/v1',
    environmentId: 'anderson',
    principal: { kind: 'human', id: 'human:account:alice' },
    grant: { kind: 'operator' },
  };
  setShowEstimatedCosts(true);
  fixture.agentEnabled = true;
  fixture.fleet = false;
  fixture.authorityKey = 'anderson';
  fixture.partial = false;
  fixture.modelIds = ['gpt-6'];
  fixture.useMuse = false;
  fixture.enginesLoading = false;
  fixture.accountMode = 'unavailable';
  fixture.planReads.mockClear();
  fixture.projectsStatus = 'ready';
  fixture.retryProjects.mockClear();
  fixture.queries.length = 0;
  fixture.splitQueries.length = 0;
});

test('delegated runs count dispatches by destination and latest outcome, scoped to the reader and period', () => {
  fixture.fleet = true;
  const page = renderViews();
  const sessionKey = (authorityKey: string) =>
    orchestrationQueries.sessions({
      apiBase: 'http://station.test',
      authorityKey,
    }).queryKey;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const peer = peerRecordSummary().delegation;
  const run = (
    threadId: string,
    environmentName: string,
    createdAt = yesterday,
  ) =>
    peerRecordSummary({
      threadId,
      createdAt,
      updatedAt: createdAt,
      delegation: { ...peer, environmentId: threadId, environmentName },
      lifecycleState: 'completed',
    });
  page.client.setQueryData(sessionKey('anderson'), [
    run('peer-a', 'studio'),
    run('peer-b', 'studio', tenDaysAgo),
    run('peer-c', 'This Station'),
    peerRecordSummary({
      threadId: 'continued',
      delegation: { taskId: peer.taskId },
      createdAt: yesterday,
      updatedAt: yesterday,
      lifecycleState: 'failed',
    }),
    peerRecordSummary({
      threadId: 'first',
      delegation: { taskId: peer.taskId },
      createdAt: tenDaysAgo,
      updatedAt: tenDaysAgo,
      lifecycleState: 'idle',
    }),
    peerRecordSummary({
      threadId: 'ordinary',
      delegation: undefined,
      createdAt: yesterday,
    }),
  ]);
  page.client.setQueryData(sessionKey('other'), []);
  fireEvent.click(screen.getByRole('tab', { name: 'Delegated runs' }));
  expect(
    screen.getByRole('heading', { name: '4 delegated runs' }),
  ).toBeTruthy();
  const chart = screen.getByRole('list', { name: 'Delegated runs by station' });
  for (const name of [
    'This Station 1 run',
    'Remote · This Station 1 run',
    'studio 1 run',
    'studio (2) 1 run',
  ]) {
    expect(within(chart).getByRole('button', { name })).toBeTruthy();
  }
  expect(screen.queryByText(/reported tokens/)).toBeNull();
  change('Runs on', 'This Station');
  change('Group by', 'Outcome');
  expect(screen.getByText(/original outcome/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Failed 1 run' })).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: '7 days' }));
  expect(
    screen.getByText('Nothing in this period matches “This Station”'),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
  expect(screen.getByRole('button', { name: 'Completed 2 runs' })).toBeTruthy();
  change('Group by', 'Day');
  expect(
    screen.getByRole('button', { name: `${yesterday.slice(0, 10)} 2 runs` }),
  ).toBeTruthy();
  fixture.authorityKey = 'other';
  page.rerender(<UsageViews />);
  fireEvent.click(screen.getByRole('tab', { name: 'Delegated runs' }));
  expect(screen.getByText('Tasks you delegate will appear here.')).toBeTruthy();
  expect(screen.queryByText(/studio/)).toBeNull();
  fixture.fleet = false;
  page.rerender(<UsageViews />);
  expect(screen.queryByRole('tab', { name: 'Delegated runs' })).toBeNull();
  expect(
    screen.getByRole('tab', { name: 'By day', selected: true }),
  ).toBeTruthy();
});

test('a saved view survives re-pairing by the same person and stays private to their Station', () => {
  defaultStorage.set(
    'station-usage-views:v1|env=anderson|principal=human:human%3Aaccount%3Aalice|grant=device:old:scopes=old',
    JSON.stringify([
      { id: 'saved-legacy', name: 'Old view', ...defaultUsageView },
    ]),
  );
  const first = renderViews();
  expect(screen.getByRole('tab', { name: 'Old view' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'New view' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'View name' }), {
    target: { value: 'My view' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
  first.unmount();
  const owner = fixture.observation!;
  fixture.observation = {
    ...owner,
    grant: { kind: 'device', deviceId: 'new', grantedScopes: ['read'] },
  };
  const paired = renderViews();
  expect(screen.getByRole('tab', { name: 'Old view' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'My view' })).toBeTruthy();
  paired.unmount();
  fixture.observation = {
    ...owner,
    principal: { kind: 'human', id: 'human:account:bob' },
  };
  const otherPerson = renderViews();
  expect(screen.queryByRole('tab', { name: 'My view' })).toBeNull();
  otherPerson.unmount();
  fixture.observation = { ...owner, environmentId: 'different-station' };
  renderViews();
  expect(screen.queryByRole('tab', { name: 'My view' })).toBeNull();
});

test('each preset loads its grouping and displays its recorded identity', () => {
  renderViews();
  for (const [name, groupBy, label] of [
    ['By day', 'day', 'Dec 9'],
    ['By model', 'model', 'GPT 6'],
    ['By provider', 'provider', 'Codex'],
    ['By project', 'project', 'station'],
    ['By agent', 'agent', 'Build reviewer'],
  ] as const) {
    fireEvent.click(screen.getByRole('tab', { name }));
    expect(screen.getByRole('tab', { name, selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: label })).toBeTruthy();
    expect(fixture.queries).toContainEqual(
      expect.objectContaining({ groupBy, localOnly: true }),
    );
  }
});

test('two models that read alike stay apart in usage by model', () => {
  fixture.modelIds = ['gpt-5.5', 'gpt-5-5', 'gpt-6'];
  renderViews();
  fireEvent.click(screen.getByRole('tab', { name: 'By model' }));
  for (const name of ['GPT 5.5 (gpt-5.5)', 'GPT 5.5 (gpt-5-5)', 'GPT 6'])
    expect(screen.getByRole('button', { name })).toBeTruthy();
  // In the table, a name that hides the exact ID gives it on request.
  change('Chart', 'Table');
  expect(screen.getAllByRole('button', { name: /^More about/ })).toHaveLength(
    1,
  );
  fireEvent.click(screen.getByRole('button', { name: 'More about GPT 6' }));
  expect(screen.getByRole('tooltip').textContent).toBe('Model ID: gpt-6');
});

test('turning off the server preview hides the Agent preset and grouping', () => {
  const view = renderViews();
  fireEvent.click(screen.getByRole('tab', { name: 'By agent' }));
  fixture.agentEnabled = false;
  fixture.queries.length = 0;
  view.rerender(<UsageViews />);
  expect(screen.queryByRole('tab', { name: 'By agent' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Over, Day' }));
  expect(
    screen.getByRole('menuitemradio', { name: 'Day', checked: true }),
  ).toBeTruthy();
  expect(screen.queryByRole('menuitemradio', { name: 'Agent' })).toBeNull();
  expect(
    screen.getByRole('tab', { name: 'By day', selected: true }),
  ).toBeTruthy();
  expect(fixture.queries.length).toBeGreaterThan(0);
  expect(
    fixture.queries.every((query) =>
      ['day', 'project', 'provider', 'connection'].includes(
        query.groupBy ?? '',
      ),
    ),
  ).toBe(true);
});

const savedViewsKey =
  'station-usage-views:v1|env=anderson|principal=human:human%3Aaccount%3Aalice';
const savedAgentView = {
  id: 'saved-agents',
  name: 'Agent spend',
  days: 7,
  groupBy: 'agent',
  measure: 'reportedCost',
  splitBy: '',
  projectSlug: '',
  chart: 'table',
};

test('an edited Agent tab falls back to By day when its preview turns off while open', () => {
  const view = renderViews();
  fireEvent.click(screen.getByRole('tab', { name: 'By agent' }));
  change('Over', 'Model');
  fixture.agentEnabled = false;
  view.rerender(<UsageViews />);
  expect(screen.queryByRole('tab', { name: 'By agent' })).toBeNull();
  const selected = screen.getByRole('tab', { selected: true });
  expect(selected.textContent).toBe('By day');
  expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(
    selected.id,
  );
  fixture.agentEnabled = true;
  view.rerender(<UsageViews />);
  expect(
    screen.getByRole('tab', { name: 'By agent', selected: true }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Over, Model' })).toBeTruthy();
});

test('a saved Agent tab stays stored while its preview is off and returns when it is on', () => {
  defaultStorage.set(savedViewsKey, JSON.stringify([savedAgentView]));
  fixture.agentEnabled = false;
  const view = renderViews();
  expect(screen.queryByRole('tab', { name: 'Agent spend' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New view' }));
  change('Over', 'Model');
  fireEvent.change(screen.getByRole('textbox', { name: 'View name' }), {
    target: { value: 'Models' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
  expect(
    screen.getByRole('tab', { name: 'Models', selected: true }),
  ).toBeTruthy();
  expect(JSON.parse(defaultStorage.get(savedViewsKey) ?? '[]')).toEqual([
    savedAgentView,
    expect.objectContaining({ name: 'Models', groupBy: 'model' }),
  ]);
  expect(fixture.queries.some((query) => query.groupBy === 'agent')).toBe(
    false,
  );
  fixture.agentEnabled = true;
  view.rerender(<UsageViews />);
  fireEvent.click(screen.getByRole('tab', { name: 'Agent spend' }));
  expect(fixture.queries).toContainEqual(
    expect.objectContaining({ days: 7, groupBy: 'agent', localOnly: true }),
  );
});

test('an edited saved Agent tab falls back to By day when its preview turns off while open', () => {
  defaultStorage.set(savedViewsKey, JSON.stringify([savedAgentView]));
  const view = renderViews();
  fireEvent.click(screen.getByRole('tab', { name: 'Agent spend' }));
  change('Over', 'Model');
  fixture.agentEnabled = false;
  view.rerender(<UsageViews />);
  expect(screen.getByRole('tab', { selected: true }).textContent).toBe(
    'By day',
  );
  expect(
    screen.queryByRole('button', { name: 'Save changes to view' }),
  ).toBeNull();
});

test('saves a configured view and reopens it as a tab after remount', async () => {
  const first = renderViews();
  fireEvent.click(screen.getByRole('button', { name: 'New view' }));
  fireEvent.click(screen.getByRole('radio', { name: '30 days' }));
  change('Show', 'Output tokens');
  change('Over', 'Model');
  change('Split by', 'Engine');
  change('Filter', 'Station');
  change('Chart', 'Table');
  fireEvent.change(screen.getByRole('textbox', { name: 'View name' }), {
    target: { value: 'Station output' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
  expect(
    screen.getByRole('tab', { name: 'Station output', selected: true }),
  ).toBeTruthy();
  first.unmount();
  renderViews();
  fireEvent.click(screen.getByRole('tab', { name: 'Station output' }));
  const table = await screen.findByRole('table', {
    name: 'Output tokens by model',
  });
  expect(
    await within(table).findByRole('row', {
      name: /GPT 6 .*Claude Code.*3 tokens/,
    }),
  ).toBeTruthy();
  expect(
    within(table).getByRole('row', { name: /GPT 6 .*Codex.*5 tokens/ }),
  ).toBeTruthy();
  expect(fixture.splitQueries.slice(-2)).toEqual([
    expect.objectContaining({
      days: 30,
      groupBy: 'model',
      projectSlug: 'station',
      provider: 'claude',
    }),
    expect.objectContaining({
      days: 30,
      groupBy: 'model',
      projectSlug: 'station',
      provider: 'codex',
    }),
  ]);
});

test('bar tooltip leads with the measured value on pointer and keyboard and the table shows the same value', () => {
  renderViews();
  const bar = screen.getByRole('button', { name: 'Dec 9' });
  fireEvent.mouseEnter(bar);
  expect(screen.getByRole('tooltip').textContent).toMatch(/^20 tokens · Dec 9/);
  fireEvent.mouseLeave(bar);
  expect(screen.queryByRole('tooltip')).toBeNull();
  act(() => bar.focus());
  expect(screen.getByRole('tooltip').textContent).toMatch(/^20 tokens/);
  fireEvent.keyDown(bar, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  change('Chart', 'Table');
  const table = screen.getByRole('table', { name: 'Tokens by day' });
  expect(within(table).getByRole('cell', { name: '20 tokens' })).toBeTruthy();
});

test('Usage preference updates already mounted chat Details and Usage, keeping reported cost', async () => {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <UsageViews />
      <SharedChatUsage
        source={{
          agentSlug: 'reviewer',
          conversationId: 'chat-1',
          apiBase: 'http://station.test',
        }}
        readTarget={null}
      >
        <ChatDetailsUsage />
      </SharedChatUsage>
    </QueryClientProvider>,
  );
  change('Chart', 'Table');
  const table = within(screen.getByRole('table', { name: 'Tokens by day' }));
  const toggle = screen.getByRole('switch', {
    name: 'Show estimated costs',
    checked: true,
  });
  expect(table.getByText('$0.2500 · $0.4500 est.')).toBeTruthy();
  expect(
    await screen.findByText(/0\.075 credits.*\$0\.9500 est\./),
  ).toBeTruthy();
  fireEvent.click(toggle);
  expect(screen.queryByText(/\$0\.(4500|9500)/)).toBeNull();
  expect(table.getByText('$0.2500')).toBeTruthy();
  expect(screen.getByText(/0\.075 credits/)).toBeTruthy();
  fireEvent.click(toggle);
  expect(table.getByText('$0.2500 · $0.4500 est.')).toBeTruthy();
  expect(screen.getByText(/\$0\.9500 est\./)).toBeTruthy();
});

test('Usage shows the local summary and cost provenance for each engine', async () => {
  renderViews();
  expect(screen.getByText('Recorded on Anderson.')).toBeTruthy();
  expect(
    screen.getByText('Busiest project').nextElementSibling?.textContent,
  ).toBe('Station');
  expect(
    screen.getByText('Tokens, 14 days').nextElementSibling?.textContent,
  ).toBe('20');
  expect(
    screen.getByText('Cost, 14 days').nextElementSibling?.textContent,
  ).toBe('$0.2500 · $0.4500 est.');
  expect(
    screen.getByText('All reported tokens on outside engines'),
  ).toBeTruthy();
  expect(screen.getByText('100% of reported tokens')).toBeTruthy();
  expect(
    screen.getByText('Reported cost · Station estimate at API prices'),
  ).toBeTruthy();
  const breakdown = within(
    screen.getByRole('table', {
      name: 'Outside engines, by engine and provider',
    }),
  );
  expect(breakdown.getByRole('rowheader', { name: 'Codex' })).toBeTruthy();
  expect(
    breakdown.getByText('Reported by Codex · Station estimate · API prices'),
  ).toBeTruthy();
  expect(screen.getByText('Show estimates')).toBeTruthy();
  expect(
    screen
      .getByRole('link', { name: 'Privacy & sharing › Usage numbers' })
      .getAttribute('href'),
  ).toBe('/settings?view=usage-numbers&highlight=usage-telemetry');
  expect(screen.getByRole('button', { name: 'Split by, None' })).toBeTruthy();
  change('Split by', 'Engine');
  expect(
    screen.getByRole('button', { name: 'Chart, Stacked bars' }),
  ).toBeTruthy();
  expect(await screen.findByRole('list', { name: 'Engines' })).toBeTruthy();
  change('Chart', 'Table');
  const table = within(
    await screen.findByRole('table', { name: 'Tokens by day' }),
  );
  expect(table.getByRole('columnheader', { name: 'Cost source' })).toBeTruthy();
  expect(
    table.getByText('Reported by Claude Code · Station estimate · API prices'),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('switch', { name: 'Show estimated costs' }));
  expect(table.getByText('Reported by Claude Code')).toBeTruthy();
  expect(table.queryByText(/Station estimate/)).toBeNull();
  expect(breakdown.queryByText(/Station estimate/)).toBeNull();
  expect(
    screen.queryByText('Reported cost · Station estimate at API prices'),
  ).toBeNull();
});

test('the busiest project tile shows progress and retries a project-rollup failure', () => {
  fixture.projectsStatus = 'loading';
  const view = renderViews();
  expect(
    screen.getByRole('status', { name: 'Loading project usage' }),
  ).toBeTruthy();
  expect(
    screen.getByText('Busiest project').nextElementSibling?.textContent,
  ).not.toContain('Not reported');
  fixture.projectsStatus = 'error';
  view.rerender(<UsageViews />);
  expect(screen.getByText('Project usage is unavailable')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(fixture.retryProjects).toHaveBeenCalledOnce();
  fixture.projectsStatus = 'ready';
  view.rerender(<UsageViews />);
  expect(
    screen.getByText('Busiest project').nextElementSibling?.textContent,
  ).toBe('Station');
});

test('partial outside-engine records preserve missing tokens and costs', () => {
  fixture.partial = true;
  renderViews();
  expect(screen.getByText('Usage coverage is incomplete.')).toBeTruthy();
  expect(screen.getByText('Engine share unavailable')).toBeTruthy();
  const breakdown = within(
    screen.getByRole('table', {
      name: 'Outside engines, by engine and provider',
    }),
  );
  expect(breakdown.getAllByRole('cell', { name: 'Not reported' })).toHaveLength(
    2,
  );
});

test('a current subscription uses the attributed, opted-in account', async () => {
  fixture.accountMode = 'matched';
  renderViews();
  const breakdown = within(
    screen.getByRole('table', {
      name: 'Outside engines, by engine and provider',
    }),
  );
  expect(
    await breakdown.findByRole('cell', { name: 'OpenAI · Pro' }),
  ).toBeTruthy();
  expect(fixture.planReads).toHaveBeenCalledWith('primary', 'work');
  expect(fixture.splitQueries).toContainEqual(
    expect.objectContaining({
      connectionId: 'primary',
      credentialProfileRef: 'work',
      localOnly: true,
    }),
  );
});

test.each(['unmatched', 'opted-out'] as const)(
  'a %s account supplies no current subscription',
  async (mode) => {
    fixture.accountMode = mode;
    const { client } = renderViews();
    const breakdown = within(
      screen.getByRole('table', {
        name: 'Outside engines, by engine and provider',
      }),
    );
    const attribution = () =>
      client.getQueryCache().find({
        queryKey: ['usage-engine-account-attribution'],
        exact: false,
      })?.state;
    if (mode === 'unmatched') {
      await waitFor(() => expect(attribution()?.status).toBe('success'));
    } else {
      expect(attribution()?.fetchStatus).toBe('idle');
      expect(fixture.splitQueries).not.toContainEqual(
        expect.objectContaining({ credentialProfileRef: 'work' }),
      );
    }
    expect(breakdown.queryByRole('cell', { name: 'OpenAI · Pro' })).toBeNull();
    expect(fixture.planReads).not.toHaveBeenCalled();
  },
);

test('reserves the unavailable message until the engine rollup settles', () => {
  fixture.enginesLoading = true;
  renderViews();
  expect(screen.getByText('Loading engine share…')).toBeTruthy();
  expect(screen.queryByText('Engine share unavailable')).toBeNull();
});

test('Claude and Muse bars use the identities shown in the legend', async () => {
  fixture.useMuse = true;
  renderViews();
  change('Split by', 'Engine');
  const legend = await screen.findByRole('list', { name: 'Engines' });
  const plot = screen.getByRole('list', { name: 'Tokens by day' });
  expect(
    within(legend)
      .getByText('Claude Code')
      .querySelector('[data-series="claude"]'),
  ).toBeTruthy();
  expect(
    within(legend).getByText('Muse Code').querySelector('[data-series="muse"]'),
  ).toBeTruthy();
  expect(plot.querySelector('[data-series="claude"]')).toBeTruthy();
  expect(plot.querySelector('[data-series="muse"]')).toBeTruthy();
});
