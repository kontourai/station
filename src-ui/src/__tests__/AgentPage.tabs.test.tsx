// @vitest-environment jsdom

import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { resolveViewFromPath } from '../app-shell/routing';
import { PageFrame } from '../components/page-frame';
import {
  NavigationProvider,
  useNavigation,
} from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { AgentsView } from '../views/AgentsView';

const fixture = vi.hoisted(() => ({
  agent: {
    slug: 'writer',
    name: 'Writer',
    prompt: 'Initial instructions',
    available: true,
  },
  update: vi.fn(),
  catalog: 'ready' as
    | 'ready'
    | 'missing'
    | 'reconciling'
    | 'unavailable'
    | 'failed'
    | 'refreshing',
  retry: vi.fn(),
  engine: 'ready' as 'ready' | 'failed' | 'fetching' | 'missing' | 'degraded',
  bound: false,
  retryEngine: vi.fn(),
  retryPicker: vi.fn(),
  enrich: vi.fn(),
  authority: undefined as
    | undefined
    | { apiBase: string; authorityKey: string; isCurrent: () => boolean },
}));
vi.mock('@kontourai/station-sdk', () => ({
  useAgentQuery: () => ({
    data: fixture.agent,
    isSuccess: true,
    isFetchedAfterMount: true,
    dataUpdatedAt: 1,
    refetch: vi.fn(),
  }),
  useAgentToolsQuery: () => ({ data: [] }),
  useAgentsQuery: () => ({
    data:
      fixture.catalog === 'missing'
        ? []
        : [
            {
              ...fixture.agent,
              execution: fixture.bound
                ? { agentConnectionId: 'codex' }
                : undefined,
              available: fixture.catalog !== 'unavailable',
              unavailableReason:
                fixture.catalog === 'unavailable'
                  ? 'Provider disconnected.'
                  : undefined,
            },
          ],
    catalogState: fixture.catalog === 'reconciling' ? 'reconciling' : undefined,
    isSuccess: fixture.catalog !== 'failed',
    isError: fixture.catalog === 'failed',
    isFetching: fixture.catalog === 'refreshing',
    refetch: fixture.retry,
  }),
  useModelPickerCatalogQuery: () => ({
    isSuccess: true,
    refetch: fixture.retryPicker,
    data: {
      agentConnections: [
        {
          id: 'codex',
          kind: 'agent',
          enabled: true,
          status: 'ready',
          capabilities: ['agent-runtime'],
        },
      ],
    },
  }),
  useEngineConnectionsQuery: () => ({
    isSuccess: fixture.engine !== 'failed',
    isError: fixture.engine === 'failed',
    isFetching: fixture.engine === 'fetching',
    refetch: fixture.retryEngine,
    data:
      fixture.engine === 'missing'
        ? []
        : [
            {
              id: 'codex',
              kind: 'agent',
              type: 'codex',
              name: 'Codex',
              enabled: true,
              status: fixture.engine === 'degraded' ? 'degraded' : 'ready',
              capabilities: ['agent-runtime'],
              config: { engineId: 'codex' },
            },
          ],
  }),
  useModelConnectionsQuery: () => ({ data: [] }),
  useIntegrationsQuery: () => ({ data: [] }),
  useSkillsQuery: () => ({ data: [] }),
  useMaterializeEngineAgentMutation: () => ({ isPending: false }),
  useCreateAgentDetailedMutation: () => ({ mutateAsync: vi.fn() }),
  useUpdateAgentMutation: () => ({
    mutateAsync: ({ slug, agent }: { slug: string; agent: unknown }) =>
      fixture.update(slug, agent),
  }),
  useDeleteAgentMutation: () => ({ mutateAsync: vi.fn() }),
  useProjectsQuery: () => ({ data: [] }),
  useACPConnectionsQuery: () => ({ data: [] }),
  useCredentialRecoveryQuery: () => ({}),
  isAgentToolsActivatingError: () => false,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => null }));
vi.mock('../hooks/useAIEnrich', () => ({
  useAIEnrich: () => ({ enrich: fixture.enrich, isEnriching: false }),
}));
vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<object>()),
  useHostRequestAuthorityScope: () => fixture.authority,
}));
vi.mock('../views/agent-editor/AgentOverview', () => ({
  AgentOverview: () => <p>Agent overview</p>,
  AgentProjectAvailability: () => null,
  audienceWords: () => 'Only you',
}));
vi.mock('../components/icons/AgentIcon', () => ({
  AgentIcon: () => null,
}));

function RoutedEditor() {
  const path = useNavigation((state) => state.pathname);
  const route = resolveViewFromPath(path);
  return (
    <PageFrame spec={{ title: 'Agent' }} routeIdentity="agent-edit:writer">
      <AgentsView
        agents={[{ ...fixture.agent, slug: agentId(fixture.agent.slug) }]}
        availableModels={[]}
        onNavigate={() => undefined}
        route={route}
      />
    </PageFrame>
  );
}
function renderEditor() {
  return render(
    <NavigationProvider>
      <RoutedEditor />
    </NavigationProvider>,
  );
}

beforeEach(() => {
  fixture.authority = {
    apiBase: 'http://station.test',
    authorityKey: 'operator-fixture',
    isCurrent: () => true,
  };
  fixture.catalog = 'ready';
  fixture.engine = 'ready';
  fixture.bound = false;
  fixture.retryEngine.mockClear();
  fixture.retryPicker.mockClear();
  fixture.retry.mockClear();
  fixture.agent.available = true;
  fixture.enrich.mockReset();
  fixture.update.mockReset().mockResolvedValue({});
  navigationStore.navigate('/agents/writer');
});
afterEach(cleanup);

test('the stable catalog restores Chat after activation without replacing unsaved instructions', async () => {
  fixture.agent.available = false;
  fixture.catalog = 'reconciling';
  const view = renderEditor();
  fireEvent.click(await screen.findByRole('tab', { name: 'Instructions' }));
  fireEvent.change(screen.getByDisplayValue('Initial instructions'), {
    target: { value: 'New instructions' },
  });
  expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull();
  fixture.catalog = 'ready';
  view.rerender(
    <NavigationProvider>
      <RoutedEditor />
    </NavigationProvider>,
  );
  expect(screen.getByRole('button', { name: 'Chat' })).toBeTruthy();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(
    'Ready',
  );
  expect(screen.getByDisplayValue('New instructions')).toBeTruthy();
});

test.each([
  'missing',
  'reconciling',
  'refreshing',
  'failed',
  'unavailable',
] as const)(
  'a ready detail cannot offer Chat when the current catalog row is %s',
  async (state) => {
    fixture.catalog = state;
    renderEditor();
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull();
    expect(heading.textContent).not.toContain('Ready');
    if (state === 'unavailable')
      expect(screen.getByText(/Provider disconnected/)).toBeTruthy();
    if (state === 'failed') {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(fixture.retry).toHaveBeenCalledTimes(1);
    }
  },
);

test.each(['missing', 'degraded', 'fetching', 'failed'] as const)(
  'Chat waits for the bound engine when its inventory is %s',
  async (state) => {
    fixture.bound = true;
    fixture.engine = state;
    const view = renderEditor();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull();
    if (state === 'fetching') {
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    } else {
      const message = {
        missing: "This agent's engine isn't listed.",
        degraded: "This engine isn't ready for Chat.",
        failed: "Couldn't check the engine connection.",
      };
      expect(screen.getByText(message[state])).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(fixture.retryEngine).toHaveBeenCalledTimes(1);
      expect(fixture.retryPicker).toHaveBeenCalledTimes(1);
    }
    fixture.engine = 'ready';
    view.rerender(
      <NavigationProvider>
        <RoutedEditor />
      </NavigationProvider>,
    );
    expect(screen.getByRole('button', { name: 'Chat' })).toBeTruthy();
  },
);

test('the agent page has Overview, Instructions, Skills, Tools, Runs on, Permissions and Advanced as tabs that navigate', async () => {
  renderEditor();
  await screen.findByRole('tab', { name: 'Instructions' });
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
    'Overview',
    'Instructions',
    'Skills',
    'Tools',
    'Runs on',
    'Permissions',
    'Advanced',
  ]);
  fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
  expect(window.location.pathname).toBe('/agents/writer/advanced');
  expect(screen.getByLabelText('Agent ID')).toBeTruthy();
});

test('the inline name draft survives Escape and saves with edits on two tabs', async () => {
  renderEditor();
  fireEvent.click(await screen.findByRole('button', { name: 'Rename agent' }));
  const name = screen.getByRole('textbox', { name: 'Agent name' });
  fireEvent.change(name, { target: { value: 'Revised writer' } });
  fireEvent.keyDown(name, { key: 'Escape' });
  expect(screen.queryByRole('textbox', { name: 'Agent name' })).toBeNull();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(
    'Revised writer',
  );
  expect(fixture.update).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('tab', { name: 'Instructions' }));
  const instructions = screen.getByDisplayValue('Initial instructions');
  fireEvent.change(instructions, { target: { value: 'Revised instructions' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
  expect(
    screen.queryByText('You have unsaved changes. Discard them?'),
  ).toBeNull();
  expect(window.location.pathname).toBe('/agents/writer/advanced');
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Revised description' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(fixture.update).toHaveBeenCalledExactlyOnceWith('writer', {
      name: 'Revised writer',
      prompt: 'Revised instructions',
      description: 'Revised description',
    }),
  );
  expect(window.location.pathname).toBe('/agents/writer/advanced');
});

test('discarding an engine change restores the provider and advanced controls', async () => {
  renderEditor();
  fireEvent.click(await screen.findByRole('tab', { name: 'Runs on' }));
  expect(screen.getByLabelText('Provider')).toBeTruthy();
  const engine = screen.getByLabelText('Engine');
  fireEvent.change(engine, { target: { value: 'codex' } });
  expect(screen.queryByLabelText('Provider')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(screen.getByLabelText('Engine')).toHaveProperty('value', '');
  expect(screen.getByLabelText('Provider')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
  expect(screen.getByLabelText('Steps per turn')).toBeTruthy();
  expect(fixture.update).not.toHaveBeenCalled();
});

test('a late draft keeps newer instructions and a new request can still replace them', async () => {
  let resolveDraft!: (text: string) => void;
  const pending = new Promise<string>((resolve) => {
    resolveDraft = resolve;
  });
  fixture.enrich
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce('New draft');
  renderEditor();
  fireEvent.click(await screen.findByRole('tab', { name: 'Instructions' }));
  const draft = screen.getByRole('button', { name: 'Draft it for me' });
  const instructions = screen.getByDisplayValue('Initial instructions');
  fireEvent.click(draft);
  fireEvent.change(instructions, { target: { value: 'Keep this edit' } });
  await act(async () => resolveDraft('Stale draft'));
  expect(instructions).toHaveProperty('value', 'Keep this edit');
  fireEvent.click(draft);
  await screen.findByDisplayValue('New draft');
});

test('a dirty agent refuses to save after its Station authority expires', async () => {
  let current = true;
  fixture.authority = {
    apiBase: 'http://station.test',
    authorityKey: 'operator-fixture',
    isCurrent: () => current,
  };
  renderEditor();
  fireEvent.click(await screen.findByRole('tab', { name: 'Instructions' }));
  fireEvent.change(screen.getByDisplayValue('Initial instructions'), {
    target: { value: 'Edited' },
  });
  current = false;
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(
    screen.getByText('Your access changed. Reopen this agent.'),
  ).toBeTruthy();
  expect(fixture.update).not.toHaveBeenCalled();
});

test('shows the unsaved count; Discard restores the saved agent', async () => {
  renderEditor();
  fireEvent.click(await screen.findByRole('tab', { name: 'Instructions' }));
  fireEvent.change(screen.getByDisplayValue('Initial instructions'), {
    target: { value: 'Edited' },
  });
  fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Edited description' },
  });
  expect(screen.getByText('2 unsaved')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(screen.queryByText('2 unsaved')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Instructions' }));
  expect(screen.getByDisplayValue('Initial instructions')).toBeTruthy();
  expect(fixture.update).not.toHaveBeenCalled();
});
