/** @vitest-environment jsdom */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { StationHttpError } from '@kontourai/station-sdk/client';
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
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AddAppToProjectMenu from '../components/app-views/AddAppToProjectMenu';
import { ProjectSettingsView } from '../views/ProjectSettingsView';

const fixture = vi.hoisted(() => {
  const initial = {
    id: 'project-1',
    slug: 'dispatch',
    name: 'Dispatch',
    workingDirectory: '/example/dispatch',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  return {
    initial,
    project: { ...initial } as Record<string, unknown>,
    scope: {
      apiBase: 'https://station.test',
      authorityKey: 'operator',
      isCurrent: () => true,
    },
    previews: new Set<string>(),
    repository: null as object | null,
    repositoryError: false,
    sharing: 'unavailable',
    mobile: false,
    secondStation: false,
    apps: [] as { name: string; displayName: string }[],
    appsError: false,
    refetchApps: vi.fn(),
    applyView: vi.fn(),
    listViews: vi.fn(),
    capabilities: vi.fn(),
    catalog: [] as { id: string; plugin: string; enabled: boolean }[],
    externalEngine: false,
    layouts: [] as {
      id: string;
      slug: string;
      name: string;
      type: string;
      plugin?: string;
    }[],
    update: vi.fn(),
    read: vi.fn(),
    copies: vi.fn(),
    navigate: vi.fn(),
  };
});
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [{ slug: agentId('reviewer'), name: 'Reviewer' }],
}));
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => ({
    newChatDefault: { agent: agentId('reviewer') },
    defaultApprovalMode: 'ask',
  }),
}));
vi.mock('../hooks/useResolvedProjectChatDefault', () => ({
  useResolvedProjectChatDefault: () => ({
    externalEngine: fixture.externalEngine,
    engineLabel: fixture.externalEngine ? 'Outside engine' : 'Station',
    providerLabel: 'Provider',
    models: [{ id: 'custom-model', name: 'Shop Opus' }],
    engineConnectionId: fixture.externalEngine ? 'fixture-engine' : undefined,
    selection: {
      agentConnections: [
        { id: 'fixture-engine', name: 'Outside engine', config: {} },
      ],
      modelConnections: [],
    },
  }),
}));
vi.mock('../views/project-page/ProjectDefaultsCard', () => ({
  ProjectEngineAccount: ({
    children,
  }: {
    children: (account: string) => string;
  }) => <>{children('account@example.test')}</>,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => fixture.scope,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: fixture.navigate }),
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useScopedProjectQuery: () => ({
    data: fixture.project,
    isSuccess: true,
    refetch: vi.fn(),
  }),
  useScopedProjectsQuery: () => ({ data: [fixture.project], isSuccess: true }),
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibility: () => ({
    flags: fixture.previews,
    previewsLoading: false,
  }),
  useSurfaceVisibilityFlags: () => fixture.previews,
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => fixture.mobile }));
vi.mock('../hooks/useSecondStation', () => ({
  useSecondStation: () => fixture.secondStation,
}));
vi.mock('@kontourai/station-sdk/project-task-connections', () => ({
  useTaskConnectionOwner: () => ({ isError: true, error: { status: 403 } }),
  usePrepareTaskProject: () => ({}),
}));
vi.mock('@kontourai/station-sdk/project-room-coordinator', () => ({
  useProjectRoomCoordinatorCapability: () => ({ data: true }),
}));
vi.mock('@kontourai/station-sdk/project-access', () => ({
  useProjectSharingEnablement: () => ({ data: { enable: fixture.sharing } }),
  useProjectAccess: (_slug: string, scope?: object) => ({
    query: {
      data: scope
        ? {
            members: [
              { status: 'active' },
              { status: 'active' },
              { status: 'revoked' },
            ],
          }
        : undefined,
    },
  }),
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original()),
  getJson: async (url: string) =>
    Response.json({
      success: true,
      data: {
        content: url.endsWith('/rules-1/content')
          ? 'Review the queue every morning.'
          : 'Reference data',
      },
    }),
  readCopiedProjectChats: (...args: unknown[]) => fixture.copies(...args),
  getProject: (...args: unknown[]) => fixture.read(...args),
  listProjectLayouts: (...args: unknown[]) => fixture.listViews(...args),
  applyProjectLayout: (...args: unknown[]) => fixture.applyView(...args),
  readProjectSettingsCapabilities: () => fixture.capabilities(),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original()),
  useUpdateProjectMutation: () => ({ mutateAsync: fixture.update }),
  useProjectLayoutsQuery: () => ({ data: fixture.layouts, isSuccess: true }),
  usePluginsQuery: () => ({
    data: fixture.apps,
    isError: fixture.appsError,
    refetch: fixture.refetchApps,
  }),
  useAvailableProjectLayoutsQuery: () => ({
    data: fixture.catalog,
    refetch: vi.fn(),
  }),
  useGitStatusQuery: () => ({ data: { isRepo: true } }),
  usePullRequestContextQuery: () => ({
    data: fixture.repository,
    isError: fixture.repositoryError,
    refetch: vi.fn(),
  }),
  useProjectIconCandidatesQuery: () => ({ data: [] }),
  useProjectDeletionPreviewQuery: () => ({
    data: {
      removes: { layouts: 1, knowledgeDocuments: 2, schedules: 1 },
      stops: { runningSessions: 1 },
      keeps: { tasks: 2, sessions: 3 },
    },
  }),
  useProjectLifecycleMutation: () => ({}),
  useDeleteProjectMutation: () => ({}),
  useKnowledgeDocsQuery: () => ({
    data: [
      { id: 'background-doc', filename: 'background.md' },
      { id: 'rules-1', filename: 'project-rules.md' },
    ],
  }),
}));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => vi.fn(),
}));

const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});
beforeEach(() => {
  fixture.project = { ...fixture.initial };
  fixture.previews.clear();
  fixture.secondStation = false;
  fixture.repository = { available: false, cause: 'no-remote' };
  fixture.repositoryError = false;
  fixture.sharing = 'unavailable';
  fixture.mobile = false;
  fixture.externalEngine = false;
  fixture.layouts = [];
  fixture.apps = [];
  fixture.appsError = false;
  fixture.catalog = [];
  fixture.refetchApps.mockReset();
  fixture.copies
    .mockReset()
    .mockResolvedValue({ deletable: 2, continued: 0, needed: 0, shared: 0 });
  fixture.applyView.mockReset();
  fixture.listViews.mockReset();
  fixture.capabilities
    .mockReset()
    .mockResolvedValue({ instructions: true, views: true });
  fixture.update
    .mockReset()
    .mockImplementation(async ({ slug: _, requestScope: __, ...changes }) => ({
      ...fixture.project,
      ...changes,
    }));
  fixture.read.mockReset().mockImplementation(async () => fixture.project);
});

function renderWithQuery(child: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>{child}</QueryClientProvider>,
  );
}
function settings(section = '') {
  window.history.replaceState(
    {},
    '',
    `/projects/dispatch/settings${section ? `?section=${section}` : ''}`,
  );
  return renderWithQuery(<ProjectSettingsView slug="dispatch" />);
}
function rail() {
  return within(
    screen.getByRole('navigation', { name: 'Project settings sections' }),
  );
}

async function expectSectionFocus(key: string, name: string) {
  await waitFor(() => {
    const fields = screen.getByRole('group', { name });
    const title = document.getElementById(
      fields.getAttribute('aria-labelledby')!,
    );
    expect(title?.tagName).toBe('H2');
    expect(title?.textContent).toBe(name);
    expect(document.activeElement).toBe(title);
    const panels = document.querySelectorAll(`[id="section-${key}"]`);
    expect(panels).toHaveLength(1);
    expect(fields.contains(panels[0])).toBe(true);
  });
}

test('previews off: exactly General, Workspace, Chat defaults, Tools, Views, Memory and Usage', async () => {
  settings('general');
  // Memory and Usage are ordinary sections since Project coordination's
  // preview retired.
  expect(
    rail()
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual([
    'General',
    'Workspace',
    'Chat defaults',
    'Tools',
    'Views',
    'Memory',
    'Usage',
  ]);
  expect(
    await screen.findByRole('heading', { name: 'Instructions for agents' }),
  ).toBeTruthy();
});

test('with one Station, Task connections is not listed and its address says why', async () => {
  settings('task-connections');
  expect(rail().queryByRole('link', { name: 'Task connections' })).toBeNull();
  expect(
    await screen.findByText('Task connections need another Station'),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add a Station' })).toBeTruthy();
  expect(screen.queryByText('Owner access required')).toBeNull();
});

test('Task connections and Factory retain their own gated controls in project settings', async () => {
  const off = settings('task-connections');
  expect(rail().queryByRole('link', { name: 'Task connections' })).toBeNull();
  expect(screen.queryByText('Owner access required')).toBeNull();
  off.unmount();

  fixture.previews.add('open-factory-inspection');
  // A second Station brings it.
  fixture.secondStation = true;
  settings('task-connections');
  expect(await screen.findByText('Owner access required')).toBeTruthy();
  await expectSectionFocus('task-connections', 'Task connections');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Inspect factory.yaml' }),
  ).toBeNull();

  const factory = rail().getByRole('link', { name: 'Factory' });
  factory.focus();
  fireEvent.click(factory);
  expect(
    await screen.findByRole('button', { name: 'Inspect factory.yaml' }),
  ).toBeTruthy();
  expect(screen.queryByText('Owner access required')).toBeNull();
  await expectSectionFocus('open-factory', 'Factory');

  const connections = rail().getByRole('link', { name: 'Task connections' });
  connections.focus();
  fireEvent.click(connections);
  expect(await screen.findByText('Owner access required')).toBeTruthy();
  await expectSectionFocus('task-connections', 'Task connections');
  expect(
    screen.queryByRole('button', { name: 'Inspect factory.yaml' }),
  ).toBeNull();
  connections.focus();
  window.history.back();
  await expectSectionFocus('open-factory', 'Factory');
});

test('Factory inspection and rehearsal are unavailable until their previews are enabled', async () => {
  const inspection = settings('open-factory');
  expect(rail().queryByRole('link', { name: 'Factory' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Inspect factory.yaml' }),
  ).toBeNull();
  inspection.unmount();
  const runs = settings('open-factory-runs');
  expect(rail().queryByRole('link', { name: 'Factory runs' })).toBeNull();
  expect(screen.queryByText('Choose how stages run')).toBeNull();
  runs.unmount();

  fixture.previews.add('open-factory-runs');
  settings('open-factory-runs');
  expect(rail().getByRole('link', { name: 'Factory runs' })).toBeTruthy();
  expect(await screen.findByText('Choose how stages run')).toBeTruthy();
  await expectSectionFocus('open-factory-runs', 'Factory runs');
});

test('a phone deep link focuses the heading that labels Factory runs', async () => {
  fixture.mobile = true;
  fixture.previews.add('open-factory-runs');
  settings('open-factory-runs');
  await expectSectionFocus('open-factory-runs', 'Factory runs');
});

test('Pull requests is hidden while pending and reachable on failure or a supported remote', () => {
  fixture.repository = null;
  const mounted = settings('general');
  expect(rail().queryByRole('link', { name: 'Pull requests' })).toBeNull();
  fixture.repositoryError = true;
  mounted.rerender(
    <QueryClientProvider client={clients[0]}>
      <ProjectSettingsView slug="dispatch" />
    </QueryClientProvider>,
  );
  expect(rail().getByRole('link', { name: 'Pull requests' })).toBeTruthy();
  fixture.repositoryError = false;
  fixture.repository = { available: true, provider: 'gitlab' };
  mounted.rerender(
    <QueryClientProvider client={clients[0]}>
      <ProjectSettingsView slug="dispatch" />
    </QueryClientProvider>,
  );
  expect(rail().getByRole('link', { name: 'Pull requests' })).toBeTruthy();
});

test.each(['direct', 'operator-passkey', 'operator-sign-in', 'shared'])(
  'People is reachable when sharing is %s',
  (enable) => {
    fixture.sharing = enable === 'shared' ? 'unavailable' : enable;
    fixture.project.sharingEnabled = enable === 'shared';
    settings('general');
    expect(rail().getByRole('link', { name: 'People' })).toBeTruthy();
  },
);

test('the old Brief link opens General, and Memory opens with no preview to turn on', async () => {
  const mounted = settings('brief');
  expect(await screen.findByLabelText('Goal')).toBeTruthy();
  expect(window.location.search).toBe('?section=general');
  mounted.unmount();
  settings('memory');
  expect(await screen.findByRole('group', { name: 'Memory' })).toBeTruthy();
  expect(screen.queryByText(/is off/)).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Enable it in Feature previews' }),
  ).toBeNull();
});

test('the project icon button names its visible initials, like the New Project form', async () => {
  settings('general');
  await screen.findByRole('heading', { name: 'Name and icon' });
  const icon = screen.getByRole('button', { name: /^Choose project icon/ });
  // label-content-name-mismatch: the visible initials are part of the name.
  const visible = (icon.textContent ?? '').replace('Choose project icon', '');
  expect(visible.trim()).not.toBe('');
  expect(icon.getAttribute('aria-label')).toBeNull();
  expect(icon).toHaveProperty(
    'textContent',
    expect.stringContaining(visible.trim()),
  );
  const ids = (icon.getAttribute('aria-labelledby') ?? '').split(' ');
  expect(ids).toHaveLength(2);
  expect(
    ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' '),
  ).toContain(visible.trim());
});

test('General describes the display text, enforces the brief limits, and leaves what Delete does to its question', async () => {
  settings('general');
  expect(
    await screen.findByRole('heading', { name: 'Name and icon' }),
  ).toBeTruthy();
  expect(
    screen.getByText("Shown with the project in Station. Agents don't see it."),
  ).toBeTruthy();
  const goal = screen.getByRole('textbox', {
    name: 'Goal',
  }) as HTMLInputElement;
  const pasted = 'x'.repeat(201);
  fireEvent.change(goal, { target: { value: pasted } });
  expect(goal.value).toBe(pasted);
  expect(goal.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByText('Shorten the goal to 200 characters.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty(
    'disabled',
    true,
  );
  expect(
    (screen.getByLabelText('Instructions') as HTMLTextAreaElement).maxLength,
  ).toBe(16_000);
  expect(screen.getByText('0 / 16,000')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Delete…' })).toBeTruthy();
  for (const title of ['Gone for good', 'Stays', 'Stops'])
    expect(screen.queryByText(title)).toBeNull();
});

test('Copy them here only fills the draft until the operator saves', async () => {
  settings('general');
  fireEvent.click(
    await screen.findByRole('button', { name: 'Copy them here' }),
  );
  const instructions = screen.getByLabelText(
    'Instructions',
  ) as HTMLTextAreaElement;
  await waitFor(() =>
    expect(instructions.value).toBe(
      'Review the queue every morning.\n\nReference data',
    ),
  );
  expect(fixture.update).not.toHaveBeenCalled();
  fixture.read.mockResolvedValue({
    ...fixture.project,
    instructions: instructions.value,
    instructionsMigratedAt: '2026-01-01',
    legacyRulesResolution: 'copied',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(fixture.update).toHaveBeenCalledWith(
      expect.objectContaining({
        instructions: instructions.value,
        rulesAdopted: true,
      }),
    ),
  );
});

test('dismissing the legacy rules notice stops the old source only when the operator saves', async () => {
  fixture.project.instructionsMigratedAt = fixture.initial.createdAt;
  settings('general');
  expect(
    await screen.findByText(
      "Agents on Station's engine still get this project's rules from Knowledge › Rules & Steering.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /^Dismiss$/ }));
  expect(fixture.update).not.toHaveBeenCalled();
  fixture.read.mockResolvedValue({
    ...fixture.project,
    legacyRulesResolution: 'dismissed',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(fixture.update).toHaveBeenCalledWith({
      slug: 'dispatch',
      requestScope: fixture.scope,
      rulesDismissed: true,
    }),
  );
});

test('the draft discards edits and shows Saved after the fresh read matches', async () => {
  settings('general');
  const name = await screen.findByLabelText(/Name \*/);
  fireEvent.change(name, { target: { value: 'Draft' } });
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect((name as HTMLInputElement).value).toBe('Dispatch');
  fireEvent.change(name, { target: { value: 'Updated dispatch' } });
  let acknowledge: ((value: Record<string, unknown>) => void) | undefined;
  fixture.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(fixture.read).toHaveBeenCalled());
  expect(screen.queryByText('Saved')).toBeNull();
  acknowledge?.({ ...fixture.project, name: 'Updated dispatch' });
  expect(await screen.findByText('Saved')).toBeTruthy();
});

test('a proven refusal shows Not saved and keeps the draft', async () => {
  settings('general');
  const name = await screen.findByLabelText(/Name \*/);
  fireEvent.change(name, { target: { value: 'Draft' } });
  fixture.update.mockRejectedValue(
    new StationHttpError(403, 'Project settings are locked.', {
      persisted: false,
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Not saved')).toBeTruthy();
  expect((name as HTMLInputElement).value).toBe('Draft');
});

test('Pull requests waits for Save', async () => {
  fixture.previews.add('pull-request-agent-feedback');
  fixture.repository = {
    available: true,
    provider: 'github',
    automation: { feedback: true },
  };
  settings('pull-requests');
  fireEvent.click(
    await screen.findByRole('switch', { name: 'Watch Task pull requests' }),
  );
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
  expect(fixture.update).not.toHaveBeenCalled();
  fixture.read.mockResolvedValue({
    ...fixture.project,
    pullRequestWatch: { enabled: true, maxFixAttempts: 3 },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(fixture.update).toHaveBeenCalledWith(
      expect.objectContaining({
        pullRequestWatch: { enabled: true, maxFixAttempts: 3 },
      }),
    ),
  );
});

test.each([
  ['custom-model', 'Shop Opus'],
  ['claude-opus-4-1', 'Claude Opus 4.1'],
])('phone settings names the saved model %s in Chat defaults', (id, name) => {
  fixture.mobile = true;
  fixture.project.defaultModel = id;
  settings();
  expect(
    rail().getByRole('link', {
      name: `Chat defaults Station · ${name} · Station default`,
    }),
  ).toBeTruthy();
});

test('phone settings shows values in the section list and opens a detail with a back link', async () => {
  fixture.mobile = true;
  fixture.project.sharingEnabled = true;
  settings();
  expect(
    rail().getByRole('link', {
      name: 'Chat defaults Station · Station default',
    }),
  ).toBeTruthy();
  expect(rail().getByRole('link', { name: 'People 2 people' })).toBeTruthy();
  const general = rail().getByRole('link', { name: 'General Dispatch' });
  fireEvent.click(general);
  expect(
    await screen.findByRole('heading', { name: 'Name and icon' }),
  ).toBeTruthy();
  expect(window.location.search).toBe('?section=general');
  fireEvent.click(screen.getByRole('link', { name: /^‹?\s*Settings$/ }));
  expect(rail().getByRole('link', { name: 'General Dispatch' })).toBeTruthy();
});

test('Chat defaults shows the named Station agent and exposes provider only for Station engines', async () => {
  const station = settings('chat-defaults');
  expect(
    await screen.findByRole('option', { name: 'Station default (Reviewer)' }),
  ).toBeTruthy();
  expect(screen.getByText('Runs on Station.')).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'Provider' })).toBeTruthy();
  station.unmount();
  fixture.externalEngine = true;
  settings('chat-defaults');
  expect(
    await screen.findByText('Provider · account@example.test'),
  ).toBeTruthy();
  expect(screen.queryByRole('combobox', { name: 'Provider' })).toBeNull();
  const engineLink = screen.getByRole('link', {
    name: /Change this engine in Customize/,
  });
  expect(engineLink.getAttribute('href')).toBe(
    '/customize/engines/fixture-engine',
  );
});

test('Chat defaults keeps both last-used choices and the offered agent list in the draft until Save', async () => {
  settings('chat-defaults');
  expect(
    await screen.findByRole('option', { name: 'Full access' }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole('checkbox', {
      name: 'Use the last model I picked instead',
    }),
  );
  fireEvent.click(
    screen.getByRole('checkbox', {
      name: 'Use the last mode I picked instead',
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  const dialog = screen.getByRole('dialog', {
    name: 'Agents offered in Dispatch',
  });
  fireEvent.click(within(dialog).getByRole('checkbox'));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
  expect(screen.getByText('0 of 1 agents')).toBeTruthy();
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
  expect(fixture.update).not.toHaveBeenCalled();
  fixture.read.mockResolvedValue({
    ...fixture.project,
    defaultModelSelection: 'last-used',
    defaultApprovalModeSelection: 'last-used',
    agents: [],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeTruthy();
  expect(fixture.update).toHaveBeenCalledWith(
    expect.objectContaining({
      defaultModelSelection: 'last-used',
      defaultApprovalModeSelection: 'last-used',
      agents: [],
    }),
  );
});

test("Chat defaults shows whether other tools' chats are copied, and a no is saved", async () => {
  settings('chat-defaults');
  const copyChats = await screen.findByRole('switch', {
    name: 'Copy chats from other tools',
  });
  // A Project from before the switch copies them, and says so.
  expect(copyChats.getAttribute('aria-checked')).toBe('true');
  expect(
    screen.getByText(/Copied chats stay if you turn it off\./),
  ).toBeTruthy();
  fireEvent.click(copyChats);
  // Off, the row no longer says that anything is copied.
  expect(
    screen.getByText(
      'Chats you have in this folder with Claude Code, Codex and other tools stay out of Station. Chats copied before stay in Station.',
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/copies the full text/)).toBeNull();
  expect(fixture.copies).not.toHaveBeenCalled();
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
  fixture.read.mockResolvedValue({
    ...fixture.project,
    copyEngineChats: false,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeTruthy();
  expect(fixture.update).toHaveBeenCalledWith(
    expect.objectContaining({ copyEngineChats: false }),
  );
  expect(await screen.findByText('2 copied chats')).toBeTruthy();
  expect(fixture.copies).toHaveBeenCalledWith(
    fixture.scope.apiBase,
    'dispatch',
    expect.objectContaining({ requestScope: fixture.scope }),
  );
  fireEvent.click(copyChats);
  expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull();
});

test('copying turned on again is confirmed, though Station stores only the no', async () => {
  const { copyEngineChats: _, ...without } = fixture.project;
  fixture.project = { ...without, copyEngineChats: false };
  settings('chat-defaults');
  const copyChats = await screen.findByRole('switch', {
    name: 'Copy chats from other tools',
  });
  expect(copyChats.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(copyChats);
  fixture.update.mockResolvedValue(without);
  fixture.read.mockResolvedValue(without);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeTruthy();
  expect(fixture.update).toHaveBeenCalledWith(
    expect.objectContaining({ copyEngineChats: true }),
  );
  expect(copyChats.getAttribute('aria-checked')).toBe('true');
});

test('a no that never arrived is not reported as saved', async () => {
  settings('chat-defaults');
  const copyChats = await screen.findByRole('switch', {
    name: 'Copy chats from other tools',
  });
  fireEvent.click(copyChats);
  // The answer is lost, and what is read back still copies.
  fixture.update.mockRejectedValue(new TypeError('Failed to fetch'));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(
    await screen.findByText("Couldn't confirm", undefined, { timeout: 4_000 }),
  ).toBeTruthy();
  expect(fixture.read).toHaveBeenCalled();
  expect(screen.queryByText('Saved')).toBeNull();
  expect(copyChats.getAttribute('aria-checked')).toBe('false');
});

test('a Project without a folder has no chats of other tools to copy', async () => {
  fixture.project = { ...fixture.project, workingDirectory: undefined };
  settings('chat-defaults');
  await screen.findByRole('option', { name: 'Full access' });
  expect(
    screen.queryByRole('switch', { name: 'Copy chats from other tools' }),
  ).toBeNull();
});

test('Chat defaults offers Full access and keeps the selected draft when Station refuses it', async () => {
  settings('chat-defaults');
  const approvals = await screen.findByRole<HTMLSelectElement>('combobox', {
    name: 'Approvals',
  });
  expect(Array.from(approvals.options, (option) => option.text)).toEqual([
    'Station default (Ask first)',
    'Ask first',
    'Auto',
    'Full access',
  ]);
  fireEvent.change(approvals, { target: { value: 'never' } });
  const refusal = 'Full access requires permission.';
  fixture.update.mockRejectedValueOnce(
    new StationHttpError(403, refusal, { persisted: false }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Not saved')).toBeTruthy();
  expect(approvals.value).toBe('never');
  expect(screen.getByRole('status').textContent).toContain(refusal);
  expect(fixture.update).toHaveBeenCalledWith(
    expect.objectContaining({ defaultApprovalMode: 'never' }),
  );
});

test('Chat defaults offers to clear stored Task effort', async () => {
  fixture.project.taskEffort = 'low';
  const notice = 'This project has older Task model and effort settings.';
  settings('chat-defaults');
  expect(await screen.findByText(notice)).toBeTruthy();
  expect(screen.queryByRole('combobox', { name: /effort/i })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Clear$/ }));
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
  expect(fixture.update).not.toHaveBeenCalled();
});

test('Views keeps Overview and Files fixed and writes Tasks visibility only on Save', async () => {
  fixture.layouts = [
    { id: 'tasks', slug: 'tasks', name: 'Tasks', type: 'tasks' },
  ];
  settings('views');
  expect(await screen.findAllByText('Always shown')).toHaveLength(2);
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Move Tasks' })).toBeTruthy();
  fireEvent.click(screen.getByRole('switch', { name: 'Show Tasks as a tab' }));
  expect(fixture.update).not.toHaveBeenCalled();
  fixture.read.mockResolvedValue({
    ...fixture.project,
    views: { hidden: ['tasks'] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeTruthy();
  expect(fixture.update).toHaveBeenCalledWith(
    expect.objectContaining({ views: { hidden: ['tasks'] } }),
  );
});

const SUPPORT = {
  'not known yet': () => new Promise(() => {}),
  'asked and failed': async () => {
    throw new Error('No answer');
  },
  'really no': async () => ({ instructions: false, views: false }),
};
const SUPPORT_CASES: [keyof typeof SUPPORT, boolean][] = [
  ['not known yet', false],
  ['asked and failed', false],
  ['really no', true],
];
const settled = () => act(async () => {});

test.each(SUPPORT_CASES)(
  'Views, %s: asks for an update only on a real no (%s)',
  async (support, no) => {
    fixture.capabilities.mockImplementation(SUPPORT[support]);
    fixture.layouts = [
      { id: 'tasks', slug: 'tasks', name: 'Tasks', type: 'tasks' },
    ];
    fixture.apps = [{ name: 'notes', displayName: 'Notes' }];
    fixture.catalog = [
      { id: 'plugin:notes:docs', plugin: 'notes', enabled: true },
    ];
    settings('views');
    const toggle = (await screen.findByRole('switch', {
      name: 'Show Tasks as a tab',
    })) as HTMLButtonElement;
    await waitFor(() => expect(fixture.capabilities).toHaveBeenCalled());
    await settled();
    expect(toggle.disabled).toBe(no);
    expect(!!screen.queryByRole('button', { name: 'Move Tasks' })).toBe(!no);
    expect(
      !!screen.queryByText('Update Station to reorder or hide views.'),
    ).toBe(no);
    fireEvent.click(
      screen.getByRole('button', { name: 'Add one of your apps' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Add one of your apps',
    });
    const add = (await within(dialog).findByRole('button', {
      name: 'Add',
    })) as HTMLButtonElement;
    await settled();
    expect(add.disabled).toBe(no);
    expect(
      !!within(dialog).queryByText('Update Station to manage project views.'),
    ).toBe(no);
  },
);

test('a view hidden before Station answered is still sent on Save', async () => {
  fixture.capabilities.mockImplementation(SUPPORT['not known yet']);
  fixture.layouts = [
    { id: 'tasks', slug: 'tasks', name: 'Tasks', type: 'tasks' },
  ];
  settings('views');
  fireEvent.click(
    await screen.findByRole('switch', { name: 'Show Tasks as a tab' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(fixture.update).toHaveBeenCalledWith(
      expect.objectContaining({ views: { hidden: ['tasks'] } }),
    ),
  );
});

test.each(SUPPORT_CASES)(
  'General instructions, %s: asks for an update only on a real no (%s)',
  async (support, no) => {
    fixture.capabilities.mockImplementation(SUPPORT[support]);
    settings('general');
    await waitFor(() => expect(fixture.capabilities).toHaveBeenCalled());
    await screen.findByRole('group', { name: 'General' });
    if (no) await screen.findByText('Update Station to edit instructions.');
    else await screen.findByLabelText('Loading instructions');
    await settled();
    expect(!!screen.queryByText('Update Station to edit instructions.')).toBe(
      no,
    );
  },
);

test('Views opens the shared apps-only picker and keeps the Discover project-view filter attached', async () => {
  fixture.apps = [
    { name: 'notes', displayName: 'Notes' },
    { name: 'daily', displayName: 'Daily brief' },
  ];
  fixture.catalog = [
    { id: 'plugin:notes:docs', plugin: 'notes', enabled: true },
  ];
  fixture.applyView.mockResolvedValue({ slug: 'docs' });
  settings('views');
  fireEvent.click(
    await screen.findByRole('button', { name: 'Add one of your apps' }),
  );
  const dialog = await screen.findByRole('dialog', {
    name: 'Add one of your apps',
  });
  expect(await within(dialog).findByText('Notes')).toBeTruthy();
  expect(within(dialog).getByText('Not for projects')).toBeTruthy();
  expect(within(dialog).queryByText('Tasks')).toBeNull();
  const link = within(dialog).getByRole('link', {
    name: 'Find apps with a project view',
  });
  expect(link.getAttribute('href')).toBe('/apps/discover?opens=project-view');
  const add = within(dialog).getByRole('button', {
    name: 'Add',
  }) as HTMLButtonElement;
  await waitFor(() => expect(add.disabled).toBe(false));
  fireEvent.click(add);
  await waitFor(() =>
    expect(fixture.applyView).toHaveBeenCalledExactlyOnceWith(
      fixture.scope.apiBase,
      'dispatch',
      'plugin:notes:docs',
      expect.objectContaining({ requestScope: fixture.scope }),
    ),
  );
  expect(await within(dialog).findByText('Added')).toBeTruthy();
});

test('the picker can retry a failed apps read', async () => {
  fixture.appsError = true;
  settings('views');
  fireEvent.click(
    await screen.findByRole('button', { name: 'Add one of your apps' }),
  );
  const dialog = await screen.findByRole('dialog', {
    name: 'Add one of your apps',
  });
  expect(
    await within(dialog).findByText("Couldn't load your apps"),
  ).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
  expect(fixture.refetchApps).toHaveBeenCalledOnce();
});

test('the reverse picker opens the chosen existing view without adding or showing it', async () => {
  const open = vi.fn();
  fixture.layouts = [
    {
      id: 'notes',
      slug: 'docs',
      name: 'Notes',
      type: 'custom',
      plugin: 'notes',
    },
  ];
  fixture.catalog = [
    { id: 'plugin:notes:docs', plugin: 'notes', enabled: true },
  ];
  fixture.project.views = { hidden: ['docs'] };
  fixture.listViews.mockResolvedValue([
    ...fixture.layouts,
    { ...fixture.layouts[0], slug: 'copy' },
  ]);
  renderWithQuery(
    <AddAppToProjectMenu
      app={{ name: 'notes', displayName: 'Notes' }}
      presentation="sheet"
      onAdded={open}
      onClose={vi.fn()}
    />,
  );
  const dialog = await screen.findByRole('dialog', {
    name: 'Add Notes to a project',
  });
  const choices = await within(dialog).findAllByRole('button', {
    name: 'Open',
  });
  expect(choices).toHaveLength(2);
  expect(within(dialog).getByRole('button', { name: 'Show' })).toBeTruthy();
  fireEvent.click(choices[1]);
  expect(open).toHaveBeenCalledExactlyOnceWith('dispatch', 'copy');
  expect(fixture.update).not.toHaveBeenCalled();
  expect(within(dialog).queryByRole('button', { name: 'Add' })).toBeNull();
  expect(fixture.applyView).not.toHaveBeenCalled();
});

test('a lost Add view reply opens the chosen app from the project without adding it twice', async () => {
  fixture.catalog = [
    { id: 'plugin:notes:docs', plugin: 'notes', enabled: true },
  ];
  fixture.applyView.mockRejectedValue(new TypeError('Lost reply'));
  fixture.listViews
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ plugin: 'other', slug: 'wrong' }])
    .mockResolvedValue([{ plugin: 'notes', slug: 'docs' }]);
  const onAdded = vi.fn();
  renderWithQuery(
    <AddAppToProjectMenu
      app={{ name: 'notes' }}
      presentation="sheet"
      onAdded={onAdded}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
  await waitFor(() =>
    expect(onAdded).toHaveBeenCalledExactlyOnceWith('dispatch', 'docs'),
  );
  expect(fixture.applyView).toHaveBeenCalledTimes(1);
  expect(fixture.listViews).toHaveBeenCalledWith(
    fixture.scope.apiBase,
    'dispatch',
    { requestScope: fixture.scope },
  );
});
