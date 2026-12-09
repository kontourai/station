// @vitest-environment jsdom

import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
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
  useAgentsQuery: () => ({ data: [fixture.agent], isSuccess: true }),
  useEngineConnectionsQuery: () => ({ data: [] }),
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
  useAIEnrich: () => ({ enrich: vi.fn(), isEnriching: false }),
}));
vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<object>()),
  useHostRequestAuthorityScope: () => undefined,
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
  fixture.update.mockReset().mockResolvedValue({});
  navigationStore.navigate('/agents/writer');
});
afterEach(cleanup);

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

test('edits on two tabs are saved together in one update, and switching tabs does not ask to discard', async () => {
  renderEditor();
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
  fireEvent.click(screen.getByRole('button', { name: /Save changes$/ }));
  await waitFor(() =>
    expect(fixture.update).toHaveBeenCalledExactlyOnceWith('writer', {
      prompt: 'Revised instructions',
      description: 'Revised description',
    }),
  );
  expect(window.location.pathname).toBe('/agents/writer/advanced');
});
