// @vitest-environment jsdom

import { AGENT_AUDIENCE_VERSION } from '@kontourai/station-contracts/agent';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { resolveViewFromPath } from '../app-shell/routing';
import { PageFrame } from '../components/page-frame';
import type { AgentData } from '../contexts/AgentsContext';
import {
  NavigationProvider,
  useNavigation,
} from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { AgentsView } from '../views/AgentsView';

const state = vi.hoisted(() => ({
  authority: {
    apiBase: 'http://station.test',
    authorityKey: 'operator-fixture',
    isCurrent: () => true,
  },
  agents: [] as AgentData[],
  defaultAgent: undefined as string | undefined,
  create: vi.fn(),
  enrich: vi.fn(),
  providerReady: true,
  providerError: false,
  providerFetching: false,
  refreshProviders: vi.fn(),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useAgentQuery: () => ({ refetch: vi.fn() }),
  useAgentToolsQuery: () => ({ data: [] }),
  useAgentsQuery: () => ({ data: state.agents, isSuccess: true }),
  useModelPickerCatalogQuery: () => ({ data: undefined }),
  useEngineConnectionsQuery: () => ({
    data: [
      {
        id: 'claude',
        type: 'claude',
        kind: 'agent',
        name: 'Claude Code',
        status: 'ready',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: {
          engineId: 'claude',
          models: [{ id: 'fixture-model', name: 'Fixture Model' }],
        },
      },
      {
        id: 'codex',
        type: 'codex',
        kind: 'agent',
        name: 'Codex',
        status: 'ready',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { engineId: 'codex' },
      },
    ],
  }),
  useModelConnectionsQuery: () => ({
    refetch: state.refreshProviders,
    isError: state.providerError,
    isFetching: state.providerFetching,
    data: [
      {
        id: 'fixture-provider',
        kind: 'model',
        type: 'openai-compat',
        name: 'Fixture Provider',
        enabled: true,
        status: state.providerReady ? 'ready' : 'error',
        capabilities: ['llm'],
        config: {},
      },
    ],
  }),
  useIntegrationsQuery: () => ({ data: [] }),
  useSkillsQuery: () => ({ data: [] }),
  useMaterializeEngineAgentMutation: () => ({ isPending: false }),
  useCreateAgentDetailedMutation: () => ({ mutateAsync: state.create }),
  useUpdateAgentMutation: () => ({ mutateAsync: vi.fn() }),
  useDeleteAgentMutation: () => ({ mutateAsync: vi.fn() }),
  useProjectsQuery: () => ({ data: [] }),
  useCredentialRecoveryQuery: () => ({
    data: { profiles: [{ ref: 'fixture-account', label: 'Fixture account' }] },
  }),
  isAgentToolsActivatingError: () => false,
}));
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => ({
    newChatDefault: state.defaultAgent
      ? { agent: state.defaultAgent, reason: 'chosen' }
      : undefined,
    defaultLLMProvider: 'fixture-provider',
  }),
}));
vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<object>()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => state.authority,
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
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({}),
}));
vi.mock('../hooks/useAIEnrich', () => ({
  useAIEnrich: () => ({ enrich: state.enrich, isEnriching: false }),
}));
vi.mock('../views/agent-editor/AgentOverview', () => ({
  AgentOverview: () => <p>Agent overview</p>,
  AgentProjectAvailability: () => null,
  audienceWords: () => 'Only you',
}));
vi.mock('../components/icons/AgentIcon', async (original) => ({
  ...(await original<typeof import('../components/icons/AgentIcon')>()),
  AgentIcon: () => null,
}));

function RoutedEditor() {
  const path = useNavigation((target) => target.pathname);
  return (
    <PageFrame spec={{ title: 'Agents' }} routeIdentity={path}>
      <AgentsView
        agents={state.agents}
        availableModels={[]}
        onNavigate={() => undefined}
        route={resolveViewFromPath(path)}
      />
    </PageFrame>
  );
}

function mount(path = '/agents/new') {
  navigationStore.navigate(path);
  render(
    <NavigationProvider>
      <RoutedEditor />
    </NavigationProvider>,
  );
}

beforeEach(() => {
  state.providerReady = true;
  state.providerError = false;
  state.providerFetching = false;
  state.refreshProviders.mockClear();
  state.enrich.mockReset();
  state.agents = [
    {
      slug: agentId('reviewer'),
      name: 'Reviewer',
      engineId: 'claude',
      available: true,
      execution: {
        agentConnectionId: engineConnectionId('claude'),
        modelId: 'fixture-model',
      },
    },
    {
      slug: agentId('writer'),
      name: 'Writer',
      engineId: 'codex',
      available: true,
      execution: { agentConnectionId: engineConnectionId('codex') },
    },
  ];
  state.defaultAgent = undefined;
  state.create
    .mockReset()
    .mockImplementation((draft) =>
      Promise.resolve({ data: { slug: draft.slug } }),
    );
});
afterEach(cleanup);

test('only Name is required, and an empty name is shown in red, not by a disabled button', async () => {
  mount();
  const dialog = screen.getByRole('dialog', { name: 'New agent' });
  const create = within(dialog).getByRole('button', { name: 'Create' });
  const name = within(dialog).getByLabelText('Name');
  expect((create as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(create);
  expect(name.getAttribute('aria-invalid')).toBe('true');
  expect(within(dialog).getByRole('alert').textContent).toBe(
    'Give the agent a name.',
  );
  expect(state.create).not.toHaveBeenCalled();
  fireEvent.change(name, { target: { value: 'Daily notes' } });
  fireEvent.click(create);
  await waitFor(() =>
    expect(state.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: 'Daily notes',
        slug: 'daily-notes',
        prompt: '',
      }),
    ),
  );
  await waitFor(() =>
    expect(window.location.pathname).toBe('/agents/daily-notes'),
  );
});

test('Runs on starts as the new-chat default, and falls back to the first runnable agent when none is stored', () => {
  state.defaultAgent = 'writer';
  mount();
  expect(screen.getByText(/Same as new chats · Codex/)).toBeTruthy();
  cleanup();
  state.defaultAgent = undefined;
  mount();
  expect(screen.queryByText(/Same as new chats/)).toBeNull();
  expect(
    within(screen.getByRole('dialog', { name: 'New agent' })).getByText(
      /Claude Code · Claude subscription · Fixture Model/,
    ),
  ).toBeTruthy();
});

test('switching to a copy drops an outstanding draft for the blank agent', async () => {
  let resolveDraft!: (text: string) => void;
  const pending = new Promise<string>((resolve) => {
    resolveDraft = resolve;
  });
  state.agents[0].prompt = 'Review my work';
  state.enrich.mockReturnValueOnce(pending);
  mount();
  const dialog = within(screen.getByRole('dialog', { name: 'New agent' }));
  fireEvent.change(dialog.getByLabelText('Name'), {
    target: { value: 'Notes' },
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Draft it for me' }));
  expect(state.enrich).toHaveBeenCalledTimes(1);
  fireEvent.click(dialog.getByRole('button', { name: 'Copy an agent' }));
  fireEvent.change(dialog.getByLabelText('Agent to copy'), {
    target: { value: 'reviewer' },
  });
  const instructions = dialog.getByLabelText('What should it do?');
  await act(async () => resolveDraft('Draft for Notes'));
  expect(instructions).toHaveProperty('value', 'Review my work');
});

test('a late default does not replace an engine chosen before typing the name', () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  const engine = screen.getByLabelText('Engine');
  fireEvent.change(engine, { target: { value: '' } });
  state.defaultAgent = 'writer';
  fireEvent.change(screen.getByLabelText('Model'), {
    target: { value: 'local' },
  });
  expect(engine).toHaveProperty('value', '');
  expect(screen.getByLabelText('Model')).toHaveProperty('value', 'local');
});

test('a pending Create locks the submitted draft until a refusal releases it', async () => {
  let refuse!: (reason: Error) => void;
  const pending = new Promise<never>((_, reject) => {
    refuse = reject;
  });
  state.create.mockReturnValueOnce(pending);
  mount();
  const name = screen.getByLabelText('Name');
  fireEvent.change(name, { target: { value: 'Notes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  expect(state.create).toHaveBeenCalledTimes(1);
  for (const control of [
    name,
    screen.getByLabelText('What should it do?'),
    screen.getByRole('button', { name: 'Copy an agent' }),
  ])
    expect(control).toHaveProperty('disabled', true);
  await act(async () => refuse(new Error('Name is in use')));
  expect(name).toHaveProperty('disabled', false);
  expect(name).toHaveProperty('value', 'Notes');
});

test('Start from Blank or Copy an agent', () => {
  mount();
  const dialog = screen.getByRole('dialog', { name: 'New agent' });
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Copy an agent' }),
  );
  fireEvent.change(within(dialog).getByLabelText('Agent to copy'), {
    target: { value: 'reviewer' },
  });
  expect(
    (within(dialog).getByLabelText('Name') as HTMLInputElement).value,
  ).toBe('Reviewer copy');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Blank' }));
  expect(within(dialog).queryByLabelText('Agent to copy')).toBeNull();
});

test.each([false, true])(
  'a refused Create reopens Runs on for repair (failed refresh with cached ready provider: %s)',
  (failed) => {
    state.providerReady = failed;
    state.providerError = failed;
    mount();
    const dialog = within(screen.getByRole('dialog', { name: 'New agent' }));
    fireEvent.change(dialog.getByLabelText('Name'), {
      target: { value: 'Notes' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Change' }));
    fireEvent.change(dialog.getByLabelText('Engine'), {
      target: { value: '' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Done' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Create' }));
    expect(state.create).not.toHaveBeenCalled();
    if (failed) {
      expect(dialog.getByRole('alert').textContent).toContain(
        'Could not check readiness',
      );
    } else {
      expect(
        dialog.getByRole('button', { name: 'Fix Fixture Provider' }),
      ).toBeTruthy();
    }
    const refresh = dialog.getByRole('button', { name: 'Refresh providers' });
    expect(document.activeElement).toBe(refresh);
    fireEvent.click(refresh);
    expect(state.refreshProviders).toHaveBeenCalledTimes(1);
    expect(state.create).not.toHaveBeenCalled();
  },
);

test('a refusal takes focus even while providers are still loading', () => {
  state.providerReady = false;
  state.providerFetching = true;
  mount();
  const dialog = within(screen.getByRole('dialog', { name: 'New agent' }));
  fireEvent.change(dialog.getByLabelText('Name'), {
    target: { value: 'Notes' },
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Change' }));
  fireEvent.change(dialog.getByLabelText('Engine'), { target: { value: '' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Done' }));
  dialog.getByLabelText('Name').focus();
  fireEvent.click(dialog.getByRole('button', { name: 'Create' }));
  const refresh = dialog.getByRole('button', { name: /Refresh providers/ });
  expect(refresh).toHaveProperty('disabled', true);
  // Focus is what scrolls the message into view, and a disabled button has none.
  expect(document.activeElement?.contains(refresh)).toBe(true);
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement?.contains(dialog.getByLabelText('Name'))).toBe(
    false,
  );
  expect(state.create).not.toHaveBeenCalled();
});

test("Change opens the Runs on fields with Use the engine's account", () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  expect(screen.getByLabelText('Engine')).toBeTruthy();
  expect(
    screen.getByRole('option', { name: "Use the engine's account" }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Engine'), { target: { value: '' } });
  expect(screen.getByLabelText(/provider/i)).toBeTruthy();
});

test('Copy to customize opens New agent with that agent chosen and creates a copy', async () => {
  state.agents.push({
    slug: agentId('station'),
    name: 'Station Assistant',
    engineId: 'station',
    available: true,
    toolsConfig: {
      mcpServers: ['station-control', 'station-docs', 'station-knowledge'],
      autoApprove: ['mcp/station-control/*'],
      unattendedAutoApprove: ['*'],
    },
  });
  mount('/agents');
  fireEvent.click(
    screen.getAllByRole('button', { name: 'Copy to customize' })[0],
  );
  const dialog = await screen.findByRole('dialog', { name: 'New agent' });
  expect(
    (within(dialog).getByLabelText('Agent to copy') as HTMLSelectElement).value,
  ).toBe('station');
  expect(
    (within(dialog).getByLabelText('Name') as HTMLInputElement).value,
  ).toBe('Station Assistant copy');
  expect(
    within(dialog).getByText(/Station Control, Knowledge, Docs/),
  ).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText('Name'), {
    target: { value: 'Station Assistant copy' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
  await waitFor(() =>
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({
        execution: expect.objectContaining({ approvalMode: 'ask' }),
        slug: 'station-copy',
      }),
    ),
  );
  const payload = state.create.mock.calls[0][0];
  expect(payload.tools?.mcpServers ?? []).toEqual([]);
  expect(payload.tools?.autoApprove ?? []).toEqual([]);
  expect(payload.tools?.unattendedAutoApprove ?? []).toEqual([]);
});

test('a member Agent copy asks on the new engine and leaves the source grants intact', async () => {
  const source: AgentData = {
    ...state.agents[0]!,
    project: 'clients',
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-permission',
      permission: 'discuss',
    },
    execution: {
      agentConnectionId: engineConnectionId('claude'),
      approvalMode: 'never',
    },
    toolsConfig: {
      mcpServers: ['reports'],
      available: ['*'],
      autoApprove: ['mcp/reports/*', 'mcp/reports/write'],
      askBeforeUse: ['mcp/reports/remove'],
      unattendedAutoApprove: ['mcp/reports/list'],
    },
  };
  state.agents[0] = source;
  const original = structuredClone(source);
  mount();
  const dialog = screen.getByRole('dialog', { name: 'New agent' });
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Copy an agent' }),
  );
  fireEvent.change(within(dialog).getByLabelText('Agent to copy'), {
    target: { value: 'reviewer' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Change' }));
  fireEvent.change(within(dialog).getByLabelText('Engine'), {
    target: { value: '' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
  await waitFor(() => expect(state.create).toHaveBeenCalledOnce());
  const [payload] = state.create.mock.calls[0];
  expect(payload.execution).toMatchObject({ approvalMode: 'ask' });
  expect(payload.execution.agentConnectionId).toBeUndefined();
  expect(payload.project).toBeUndefined();
  expect(payload.audience).toBeUndefined();
  expect(payload.tools.mcpServers).toEqual(['reports']);
  expect(payload.tools.askBeforeUse).toEqual([
    'mcp/reports/remove',
    'mcp/reports/*',
  ]);
  expect(payload.tools.autoApprove ?? []).toEqual([]);
  expect(payload.tools.unattendedAutoApprove ?? []).toEqual([]);
  expect(source).toEqual(original);
});
