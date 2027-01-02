// @vitest-environment jsdom

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { PageFrame } from '../components/page-frame';
import type { AgentData } from '../contexts/AgentsContext';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { AgentsListPage } from '../views/agent-editor/AgentsListPage';

import { HiddenWarnings } from '../views/settings/HiddenWarnings';

const state = vi.hoisted(() => ({
  query: {
    data: undefined as AgentData[] | undefined,
    isSuccess: true,
    isLoading: false,
    dataUpdatedAt: 1,
    isError: false,
    catalogState: undefined as 'reconciling' | undefined,
    refetch: vi.fn(),
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => state.query,
  useEngineConnectionsQuery: () => ({
    data: [
      {
        id: 'fixture-claude',
        name: 'Fixture Claude',
        kind: 'agent',
        type: 'claude',
        status: 'ready',
        enabled: true,
        config: { engineId: 'claude' },
        capabilities: ['agent-runtime'],
        prerequisites: [],
      },
    ],
  }),
  useModelConnectionsQuery: () => ({
    data: [
      {
        id: 'provider',
        name: 'Fixture provider',
        type: 'openai-compat',
        kind: 'model',
        config: {},
        enabled: true,
        status: 'ready',
        capabilities: ['llm'],
      },
    ],
  }),
  useIntegrationsQuery: () => ({
    data: [{ id: 'calendar', displayName: 'Calendar', enabled: false }],
  }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({}),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => null,
}));
vi.mock('../hooks/useACPConnections', () => ({
  useUnregisteredACPConnections: () => ({}),
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));
vi.mock('../hooks/useManagedEngines', () => ({
  useManagedEngineStateFor: () => () => undefined,
}));

const station: AgentData = {
  slug: agentId('station'),
  name: 'Station Assistant',
  available: true,
};
const writer: AgentData = {
  slug: agentId('writer'),
  name: 'Writer',
  model: 'Fixture model',
};

function renderList(agents: AgentData[] = []) {
  return render(
    <PageFrame spec={{ title: 'Agents' }} routeIdentity="agents">
      <AgentsListPage agents={agents} onNew={vi.fn()} onCopy={vi.fn()} />
    </PageFrame>,
  );
}

beforeEach(() => {
  Object.assign(state.query, {
    data: undefined,
    isSuccess: true,
    isError: false,
    dataUpdatedAt: 1,
    catalogState: undefined,
  });
  state.query.refetch.mockClear();
});
afterEach(cleanup);

test('says what an agent is, in one line under the title', () => {
  renderList();
  const heading = screen.getByRole('heading', { level: 1, name: 'Agents' });
  expect(heading.nextElementSibling?.textContent).toBe(
    'An agent is instructions, skills and tools, running on an engine, provider, account and model.',
  );
});

test('lists your agents first, each with what it runs on', () => {
  renderList([
    station,
    writer,
    { slug: agentId('a-reviewer'), name: 'A reviewer' },
  ]);
  const yourAgents = screen.getByRole('region', { name: 'Your agents' });
  const readyMade = screen.getByRole('region', { name: 'Ready-made' });
  expect(
    yourAgents.compareDocumentPosition(readyMade) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    within(yourAgents)
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual(['A reviewer', 'Writer']);
  const route = within(yourAgents)
    .getByRole('link', { name: 'Writer' })
    .closest('.page-row') as HTMLElement;
  for (const label of ['Station', 'Fixture provider', 'Fixture model'])
    expect(within(route).getByText(label)).toBeTruthy();
  expect(
    within(route)
      .getByText('Fixture model')
      .querySelector('.brand-icon:not([data-brand-key]) svg'),
  ).toBeTruthy();
  expect(
    within(readyMade)
      .getByRole('link', { name: 'Station Assistant' })
      .getAttribute('href'),
  ).toBe('/agents/station');
});

test('a reconciling catalog keeps the row and withholds stale readiness', () => {
  state.query.catalogState = 'reconciling';
  renderList([writer]);
  expect(screen.getByRole('link', { name: 'Writer' })).toBeTruthy();
  expect(screen.queryByText('Ready', { exact: true })).toBeNull();
});

test('a failed refresh keeps stale rows with one retry', () => {
  state.query.isError = true;
  state.query.isSuccess = false;
  renderList([writer]);
  expect(screen.getByRole('link', { name: 'Writer' })).toBeTruthy();
  expect(screen.getByText("Couldn't refresh agents")).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(state.query.refetch).toHaveBeenCalledOnce();
});

test('a failed first read offers retry and waits for an answer before showing the empty state', () => {
  state.query.isError = true;
  state.query.isSuccess = false;
  renderList();
  expect(screen.queryByText('No agents of your own yet')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(state.query.refetch).toHaveBeenCalledOnce();
});

test('Runs on shows the external engine without an ignored legacy model', () => {
  renderList([
    {
      ...writer,
      engineId: 'claude',
      model: 'Inactive legacy model',
      execution: { agentConnectionId: engineConnectionId('fixture-claude') },
    },
  ]);
  const row = screen
    .getByRole('link', { name: 'Writer' })
    .closest('.page-row') as HTMLElement;
  expect(
    within(row)
      .getByText('Fixture Claude')
      .querySelector('[data-brand-key="claude"]'),
  ).toBeTruthy();
  expect(within(row).getByText('Claude subscription')).toBeTruthy();
  expect(within(row).queryByText(/Inactive legacy model/)).toBeNull();
});

test('restores a hidden refresh warning when the retained Agents read changes', () => {
  state.query.isError = true;
  state.query.isSuccess = false;
  const ui = () => (
    <HiddenWarningsPreviewContext.Provider value={true}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'agents-warning-test',
          observation: null,
        }}
      >
        <PageFrame spec={{ title: 'Agents' }} routeIdentity="agents">
          <AgentsListPage agents={[writer]} onNew={vi.fn()} onCopy={vi.fn()} />
        </PageFrame>
        <HiddenWarnings />
      </AuthorityPersistenceContext.Provider>
    </HiddenWarningsPreviewContext.Provider>
  );
  const { rerender } = render(ui());
  fireEvent.click(
    screen.getByRole('button', { name: 'Hide until it changes' }),
  );
  expect(screen.queryByText("Couldn't refresh agents")).toBeNull();
  const showAgain = { name: 'Show again: Agents could not be refreshed' };
  expect(screen.getByRole('button', showAgain)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Writer' })).toBeTruthy();
  state.query.dataUpdatedAt += 1;
  rerender(ui());
  expect(screen.getByText("Couldn't refresh agents")).toBeTruthy();
  expect(screen.queryByRole('button', showAgain)).toBeNull();
});

test('keeps supplied app artwork and shows an explicit brand only once per row', () => {
  renderList([
    {
      ...writer,
      engineId: 'acp',
      engineDisplayName: 'Local editor',
      icon: '✍️',
      engineIcon: '🔧',
    },
    {
      ...writer,
      slug: agentId('checker'),
      name: 'Checker',
      engineId: 'claude',
      icon: 'brand:claude',
      execution: {
        agentConnectionId: engineConnectionId('fixture-claude'),
        modelId: 'claude-sonnet-4-6',
      },
    },
  ]);
  const row = screen
    .getByRole('link', { name: 'Writer' })
    .closest('.page-row') as HTMLElement;
  expect(within(row).getByText('✍️')).toBeTruthy();
  expect(within(row).getByText('Local editor').textContent).toContain('🔧');
  const checker = screen
    .getByRole('link', { name: 'Checker' })
    .closest('.page-row') as HTMLElement;
  expect(checker.querySelectorAll('[data-brand-key="claude"]')).toHaveLength(1);
  expect(
    checker.querySelector('.page-row__icon [data-brand-key="claude"]'),
  ).toBeTruthy();
});

test('uses the short description unless there are issues and never substitutes instructions', () => {
  renderList([
    { ...writer, description: '  Reviews changes.  ' },
    {
      slug: agentId('reviewer'),
      name: 'Reviewer',
      description: 'Hidden while blocked',
      available: false,
      unavailableReason: 'Connect the engine.',
      toolsConfig: { mcpServers: ['calendar'] },
    },
    {
      slug: agentId('planner'),
      name: 'Planner',
      description: ' ',
      prompt: 'Private instructions',
    },
  ]);
  expect(screen.getByText('Reviews changes.').textContent).toBe(
    'Reviews changes.',
  );
  expect(
    screen.queryByText(/Hidden while blocked|Private instructions/),
  ).toBeNull();
  expect(screen.getByText('Connect the engine.')).toBeTruthy();
  expect(screen.getByText('Calendar is turned off')).toBeTruthy();
});
