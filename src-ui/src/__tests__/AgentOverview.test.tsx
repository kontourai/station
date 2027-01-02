// @vitest-environment jsdom

import { AGENT_AUDIENCE_VERSION } from '@kontourai/station-contracts/agent';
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
import type { AgentData } from '../contexts/AgentsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { AgentOverview } from '../views/agent-editor/AgentOverview';
import { formFromAgent } from '../views/agent-editor/agentsViewUtils';

const screens = vi.hoisted(() => ({
  engine: 'claude',
  permitted: true,
  libraryError: false,
  proxy: undefined as string | undefined,
  projects: [
    { id: 'all', slug: 'all', name: 'Unrestricted' },
    { id: 'none', slug: 'none', name: 'Restricted', agents: [] },
    { id: 'selected', slug: 'selected', name: 'Listed', agents: ['writer'] },
  ],
  jobs: [
    {
      name: 'named',
      displayName: 'Morning review',
      agent: 'writer',
      schedule: { kind: 'every', everyMs: 86400000 },
    },
    {
      name: 'elsewhere',
      displayName: 'Existing chat',
      agent: 'writer',
      target: { kind: 'conversation', conversationId: 'chat' },
      schedule: { kind: 'every', everyMs: 86400000 },
    },
  ],
  useUsage: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({
    data: [
      {
        id: 'fixture-engine',
        name: screens.engine === 'claude' ? 'Claude Code' : screens.engine,
        type: screens.engine,
        prerequisites: [{ id: 'fixture-auth', status: 'installed' }],
        config: { engineId: screens.engine, proxyConnectionId: screens.proxy },
      },
    ],
  }),
  useIntegrationsQuery: () => ({
    data: [{ kind: 'mcp', id: 'reports', displayName: 'Reports' }],
  }),
  useModelConnectionsQuery: () => ({
    data: [
      {
        id: 'proxy',
        name: 'Fixture proxy',
        kind: 'model',
        type: 'openai-compat',
        config: {},
        enabled: true,
        capabilities: ['llm'],
      },
    ],
  }),
}));
vi.mock('@kontourai/station-sdk/tool-library', () => ({
  useToolLibrary: () => ({
    isError: screens.libraryError,
    data: {
      sources: [
        {
          kind: 'integration',
          id: 'reports',
          name: 'Reports',
          installed: true,
          permitted: screens.permitted,
          instanceId: 'current',
        },
      ],
    },
  }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({
    data: {
      activeProfileRef: 'default',
      accounts: [
        { ref: 'default', label: 'Default' },
        {
          ref: 'fixture',
          label: 'Fixture account',
          authState: 'authenticated',
        },
      ],
    },
  }),
  useEngineAccountUsageQuery: (...arguments_: unknown[]) =>
    screens.useUsage(...arguments_),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test',
  }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => null }));
vi.mock('../contexts/ProjectsContext', () => ({
  useScopedProjectsQuery: () => ({ data: screens.projects }),
}));
vi.mock('../hooks/useScheduler', () => ({
  useSchedulerJobs: () => ({ data: screens.jobs }),
}));

const writer: AgentData = {
  slug: agentId('writer'),
  name: 'Writer',
  prompt: 'Check the draft.',
  skills: ['style-guide'],
  execution: {
    agentConnectionId: engineConnectionId('fixture-engine'),
    modelId: 'Fixture model',
    credentialProfileRef: 'fixture',
  },
};

function mount(agent = writer) {
  return render(
    <NavigationProvider>
      <AgentOverview
        agent={agent}
        form={formFromAgent(agent)}
        skills={[{ name: 'style-guide' }]}
        tabs={['overview', 'instructions', 'skills', 'tools', 'runs-on']}
      />
    </NavigationProvider>,
  );
}
beforeEach(() => {
  screens.engine = 'claude';
  screens.permitted = true;
  screens.libraryError = false;
  screens.proxy = undefined;
  screens.useUsage
    .mockReset()
    .mockImplementation((_engine, _ref, _scope, enabled) =>
      enabled
        ? {
            data: {
              status: 'ok',
              windows: [
                { label: 'Session', usedPercent: 99 },
                {
                  id: 'seven-day',
                  scope: 'account',
                  label: '7-day limit',
                  usedPercent: 31,
                },
                {
                  id: 'seven-day-opus',
                  label: 'Opus · weekly',
                  usedPercent: 97,
                },
              ],
            },
          }
        : {},
    );
});
afterEach(cleanup);

test('draws what the agent is made of once, each part linking to its tab', () => {
  mount();
  const diagram = screen
    .getByRole('heading', { name: 'What Writer is made of' })
    .closest('section')!;
  expect(within(diagram).getByText('Check the draft.')).toBeTruthy();
  expect(
    within(diagram)
      .getAllByRole('link')
      .map((part) => part.getAttribute('href')),
  ).toEqual([
    '/agents/writer/instructions',
    '/agents/writer/skills',
    '/skills/style-guide',
    '/agents/writer/tools',
    '/agents/writer/runs-on',
  ]);
});

test.each(['current', 'replaced', 'denied', 'failed'])(
  'links only the permitted installation of a tool server (%s)',
  (condition) => {
    screens.permitted = condition !== 'denied';
    screens.libraryError = condition === 'failed';
    mount({
      ...writer,
      toolsConfig: {
        mcpServers: ['reports'],
        mcpServerInstances: {
          reports: condition === 'replaced' ? 'old' : 'current',
        },
      },
    });
    const link = screen.queryByRole('link', { name: 'Reports' });
    if (condition === 'current')
      expect(link?.getAttribute('href')).toBe('/customize/tools/reports');
    else expect(link).toBeNull();
    expect(screen.getByRole('link', { name: 'Tools' })).toBeTruthy();
  },
);

test('Runs on shows engine, provider, account and model, and an allowance only for Claude and Codex subscriptions', () => {
  const view = mount();
  expect(
    screen
      .getByRole('link', { name: 'Claude subscription' })
      .getAttribute('href'),
  ).toBe('/customize/providers/signed-in/fixture-engine');
  expect(
    screen.getByRole('link', { name: 'Claude Code' }).getAttribute('href'),
  ).toBe('/customize/engines/fixture-engine');
  expect(screen.getByText('Fixture model')).toBeTruthy();
  expect(
    screen.getByText('69% left this week on Fixture account'),
  ).toBeTruthy();
  view.unmount();
  screens.engine = 'muse';
  mount();
  expect(screen.queryByText(/left this week/)).toBeNull();
});

test("Where it's used lists the automations that name this agent, where it's available and who can use it", () => {
  const view = mount();
  expect(screen.getByText('Available · all global agents')).toBeTruthy();
  expect(
    screen.getByText('Available · selected in project settings'),
  ).toBeTruthy();
  expect(screen.getByText('Unavailable in this project')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'Morning review' }).getAttribute('href'),
  ).toBe('/automations/named');
  expect(screen.queryByText('Existing chat')).toBeNull();
  expect(screen.getByText('Only you')).toBeTruthy();
  view.unmount();

  mount({
    ...writer,
    project: 'none',
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-roles',
      roles: ['viewer', 'owner'],
    },
  });
  const own = screen.getByText('Restricted').closest<HTMLElement>('.page-row')!;
  expect(within(own).getByText('Available in its own project')).toBeTruthy();
  expect(
    screen.getByText(
      'People with these roles in its project: viewer and owner',
    ),
  ).toBeTruthy();
  fireEvent.click(within(own).getByRole('link', { name: 'Project settings' }));
  expect(navigationStore.getSnapshot().pathname).toBe(
    '/projects/none/settings',
  );
  expect(window.location.search).toBe('?section=agents');
});

test('ordinary Codex weekly allowance excludes the tighter Code Review window', () => {
  screens.engine = 'codex';
  screens.useUsage.mockReturnValue({
    data: {
      status: 'ok',
      windows: [
        {
          id: 'secondary',
          scope: 'account',
          label: 'Weekly limit',
          durationSeconds: 604800,
          usedPercent: 29,
        },
        {
          id: 'code-review-secondary',
          label: 'Code review · weekly',
          durationSeconds: 604800,
          usedPercent: 96,
        },
      ],
    },
  });
  const view = mount();
  expect(
    screen.getByText('71% left this week on Fixture account'),
  ).toBeTruthy();
  view.unmount();
  screens.useUsage.mockReturnValue({
    data: {
      status: 'ok',
      windows: [
        {
          id: 'code-review-secondary',
          label: 'Code review · weekly',
          durationSeconds: 604800,
          usedPercent: 96,
        },
      ],
    },
  });
  mount();
  expect(screen.queryByText(/left this week/)).toBeNull();
});

test('an explicitly bound Station engine uses Station default instructions when the draft is empty', () => {
  screens.engine = 'station';
  mount({ ...writer, prompt: '' });
  expect(
    screen.getByText("None yet. Uses Station's default instructions."),
  ).toBeTruthy();
});

test('a failed refresh hides the previous allowance', () => {
  screens.useUsage.mockReturnValue({
    isError: true,
    data: {
      status: 'ok',
      windows: [{ id: 'seven-day', scope: 'account', usedPercent: 0 }],
    },
  });
  mount();
  expect(screen.queryByRole('meter')).toBeNull();
  expect(screen.queryByText(/left this week/)).toBeNull();
});

test('a proxy route cannot use a cached subscription allowance', () => {
  screens.proxy = 'proxy';
  screens.useUsage.mockReturnValue({
    data: {
      status: 'ok',
      windows: [
        {
          id: 'seven-day',
          scope: 'account',
          label: '7-day limit',
          usedPercent: 31,
        },
      ],
    },
  });
  mount();
  expect(screen.getByText('Fixture proxy', { exact: true })).toBeTruthy();
  expect(screens.useUsage.mock.lastCall?.[3]).toBe(false);
  expect(screen.queryByText(/left this week/)).toBeNull();
});

test('Runs on hides an ignored legacy external model in the Overview draft', () => {
  mount({
    ...writer,
    model: 'Inactive legacy model',
    execution: {
      ...writer.execution,
      modelId: undefined,
    },
  });
  expect(
    screen.getAllByText('Claude Code', { exact: true }).length,
  ).toBeGreaterThan(0);
  expect(screen.queryAllByText(/Inactive legacy model/)).toHaveLength(0);
});
