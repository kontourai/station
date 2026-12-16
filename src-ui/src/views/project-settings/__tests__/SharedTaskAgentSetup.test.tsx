// @vitest-environment jsdom
import {
  AGENT_AUDIENCE_VERSION,
  AGENT_SHARED_TURNS_VERSION,
} from '@kontourai/station-contracts/agent';
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AgentsSection } from '../AgentsSection';
import type { ProjectForm } from '../types';

const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
const project = { id: 'project-id', slug: 'scout', name: 'Scout' };
const form: ProjectForm = {
  name: project.name,
  goal: '',
  instructions: '',
  coordinatorEffort: 'inherit',
  taskEffort: 'inherit',
  taskModel: '',
  taskProviderId: '',
  defaultWorkspaceIsolation: 'inherit',
  defaultModelSelection: 'fixed',
  defaultApprovalModeSelection: 'fixed',
  defaultApprovalMode: 'inherit',
};
const model = (id: string) => ({
  id,
  originalId: id,
  name: id,
  sizeBytes: 1032,
});
const local = {
  id: 'local',
  kind: 'model',
  name: 'Studio',
  type: 'ollama',
  enabled: true,
  capabilities: ['llm'],
  config: {
    modelOptions: [model('tiny:1b'), model('other'), model('host:cloud')],
  },
};
const saved = {
  project: project.slug,
  name: 'Scout helper',
  slug: 'scout-helper',
  audience: {
    version: AGENT_AUDIENCE_VERSION,
    kind: 'project-permission',
    permission: 'execute',
  },
  execution: {
    sharedTurns: {
      version: AGENT_SHARED_TURNS_VERSION,
      mode: 'model-only',
      allowedModelIds: ['tiny:1b'],
    },
  },
};
const operator = { ...project, role: 'operator', canManageAgents: true };
let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  scope.isCurrent = () => true;
  _setApiBase(scope.apiBase);
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
  }));
});
afterEach(() => {
  cleanup();
  client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function mount(
  overrides: Partial<{
    preview: boolean;
    operator: boolean;
    project: typeof operator;
    providers: unknown[];
    agents: unknown[];
    warnings: string[];
    catalogState: string;
    refuseModels: boolean;
    incompleteSave: boolean;
    returnedPolicy: 'turns' | 'audience' | 'mode';
  }> = {},
) {
  const state = {
    preview: true,
    operator: true,
    project: operator,
    providers: [local] as unknown[],
    agents: [] as unknown[],
    warnings: [] as string[],
    catalogState: '',
    refuseModels: false,
    incompleteSave: false,
    ...overrides,
  };
  const writes: unknown[] = [];
  const reads: string[] = [];
  const setForm = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(String(url));
      const ok = (data: unknown, extra = {}) =>
        Response.json({ success: true, data, ...extra });
      if (init?.method === 'POST' && pathname === '/agents') {
        const body = JSON.parse(String(init.body));
        writes.push(structuredClone(body));
        const created = { slug: 'scout-helper', ...body };
        if (state.incompleteSave) return ok({ slug: created.slug });
        if (state.returnedPolicy === 'turns')
          created.execution.sharedTurns.version =
            'station.agent-shared-turns/v2';
        if (state.returnedPolicy === 'audience')
          created.audience.version = 'station.agent-audience/v2';
        if (state.returnedPolicy === 'mode')
          created.execution.sharedTurns.mode = 'unknown';
        state.agents.push(created);
        return ok(created, { warnings: state.warnings });
      }
      reads.push(pathname);
      switch (pathname) {
        case '/api/agents':
          return ok(state.agents, {
            catalogState: state.catalogState || undefined,
          });
        case '/api/feature-previews':
          return ok([{ id: 'shared-task-agents', enabled: state.preview }]);
        case '/api/tool-library/access':
          return ok({
            principalId: 'operator',
            station: { operator: state.operator },
            projects: [state.project],
          });
        case '/api/connections/models':
          return state.refuseModels
            ? Response.json(
                { success: false, error: 'Offline' },
                { status: 503 },
              )
            : ok(state.providers);
        default:
          throw new Error(`Unexpected request ${pathname}`);
      }
    }),
  );
  render(
    <QueryClientProvider client={client}>
      <AgentsSection
        setupProject={project}
        projectSlug={project.slug}
        form={form}
        setForm={setForm}
      />
    </QueryClientProvider>,
  );
  return { state, writes, reads, setForm };
}
async function open() {
  fireEvent.click(await screen.findByRole('button', { name: 'Set up' }));
  return screen.findByRole('dialog', { name: 'Shared Task agent' });
}
function pick(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
async function choose() {
  await open();
  await screen.findByLabelText('Ollama connection');
  pick('Ollama connection', 'local');
  pick('Model', 'tiny:1b');
}
const create = () => screen.getByRole('button', { name: 'Create agent' });

test('Project Agents requires an explicit local provider and model and creates only a dedicated contributor agent', async () => {
  const { setForm, writes, reads } = mount({
    providers: [
      local,
      {
        ...local,
        id: 'second',
        name: 'Other Studio',
        config: { ...local.config, defaultModel: 'tiny:1b' },
      },
    ],
  });
  const dialog = await open();
  expect(dialog.textContent).toContain('Contributors in Scout');
  expect(await screen.findByLabelText('Ollama connection')).toHaveProperty(
    'value',
    '',
  );
  expect(screen.getByLabelText('Model')).toHaveProperty('disabled', true);
  expect(create()).toHaveProperty('disabled', true);
  pick('Ollama connection', 'local');
  expect(screen.getByLabelText('Model')).toHaveProperty('value', '');
  expect(screen.queryByText('host:cloud')).toBeNull();
  pick('Model', 'other');
  pick('Ollama connection', 'second');
  expect(screen.getByLabelText('Model')).toHaveProperty('value', '');
  expect(screen.queryByText('other')).toBeNull();
  expect(create()).toHaveProperty('disabled', true);
  pick('Model', 'tiny:1b');
  pick('Agent name', ' Scout helper ');
  pick('Instructions', '   ');
  expect(create()).toHaveProperty('disabled', true);
  pick('Instructions', ' Read the Brief first. ');
  const save = create();
  const close = () =>
    screen.queryByRole('button', { name: 'Close shared Task agent setup' });
  expect(close()).toBeTruthy();
  fireEvent.click(save);
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(close()).toBeNull();
  fireEvent.click(save);
  expect(await screen.findByText('Saved')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
  expect(
    screen.getByRole('link', { name: 'Scout helper' }).getAttribute('href'),
  ).toBe('/agents/scout-helper');
  expect(writes).toEqual([
    {
      name: 'Scout helper',
      prompt: 'Read the Brief first.',
      project: 'scout',
      audience: {
        version: AGENT_AUDIENCE_VERSION,
        kind: 'project-permission',
        permission: 'execute',
      },
      execution: {
        modelConnectionId: 'second',
        modelId: 'tiny:1b',
        sharedTurns: {
          version: AGENT_SHARED_TURNS_VERSION,
          mode: 'model-only',
          allowedModelIds: ['tiny:1b'],
        },
      },
    },
  ]);
  expect(
    reads.filter((path) => path === '/api/connections/models'),
  ).toHaveLength(2);
  expect(setForm).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Default agent')).toHaveProperty('value', '');
});

test('accepts emoji but blocks unpaired surrogates in the name and instructions', async () => {
  const { writes } = mount();
  await choose();
  pick('Agent name', 'Scout \ud800');
  pick('Instructions', 'Read the brief 📋');
  expect(create()).toHaveProperty('disabled', true);
  pick('Agent name', 'Scout 🔭');
  expect(create()).toHaveProperty('disabled', false);
  pick('Instructions', 'Read the brief \udc00');
  expect(create()).toHaveProperty('disabled', true);
  expect(writes).toHaveLength(0);
});

test.each([
  { preview: false },
  { operator: false },
  { project: { ...operator, role: 'admin' } },
  { project: { ...operator, id: 'other' } },
  { project: { ...operator, canManageAgents: false } },
])(
  'unavailable operator setup leaves personal controls alone %j',
  async (options) => {
    const { reads } = mount(options);
    await waitFor(() => {
      const key =
        options.preview === false ? 'feature-previews' : 'tool-library';
      expect(
        client.getQueriesData({ queryKey: [key] }).some(([, data]) => !!data),
      ).toBe(true);
    });
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
    expect(reads).not.toContain('/api/connections/models');
    expect(screen.getByLabelText('Default agent')).toHaveProperty(
      'disabled',
      false,
    );
  },
);
test('an existing Project shared agent links to its definition without a second setup', async () => {
  const { reads } = mount({ agents: [saved] });
  expect(
    await screen.findByRole('link', { name: 'Scout helper' }),
  ).toBeTruthy();
  expect(screen.getByText('Saved')).toBeTruthy();
  expect(screen.queryByText('Set up')).toBeNull();
  expect(reads).not.toContain('/api/connections/models');
});
test('a reconciling catalog never authorizes setup', async () => {
  mount({ catalogState: 'reconciling' });
  expect(
    await screen.findByText('Couldn’t confirm shared Task agents'),
  ).toBeTruthy();
  expect(screen.queryByText('Set up')).toBeNull();
});
test('offers recovery for unavailable, remote, ambiguous or uninstalled models', async () => {
  const { state } = mount({
    refuseModels: true,
    providers: [
      { ...local, enabled: false },
      {
        ...local,
        id: 'network',
        config: { ...local.config, baseUrl: 'https://other.invalid' },
      },
      { ...local, id: 'external', type: 'openai' },
      { ...local, id: 'duplicate' },
      { ...local, id: 'duplicate' },
      {
        ...local,
        id: 'credential',
        config: { ...local.config, apiKeyConfigured: true },
      },
    ],
  });
  await open();
  expect(await screen.findByText("Couldn't load models")).toBeTruthy();
  state.refuseModels = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Connect Ollama')).toBeTruthy();
  state.providers = [
    {
      ...local,
      config: {
        modelOptions: [
          model('remote-cloud'),
          { ...model('not-listed'), sizeBytes: undefined },
          model('twice'),
          model('twice'),
          { ...model('hosted'), remote_model: 'remote' },
        ],
      },
    },
  ];
  fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }));
  await screen.findByLabelText('Ollama connection');
  pick('Ollama connection', 'local');
  expect(screen.getByText('Set up a local model')).toBeTruthy();
  expect(create()).toHaveProperty('disabled', true);
  state.providers = [local];
  fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }));
  expect(await screen.findByLabelText('Model')).toHaveProperty('value', '');
});
test.each(['preview', 'project', 'model', 'catalog', 'scope'] as const)(
  'rechecks %s before sending a save',
  async (changed) => {
    const { state, writes } = mount();
    await choose();
    if (changed === 'preview') state.preview = false;
    if (changed === 'project') state.project = { ...operator, id: 'other' };
    if (changed === 'model')
      state.providers = [
        { ...local, config: { ...local.config, defaultModel: 'other' } },
      ];
    if (changed === 'catalog') state.agents = [saved];
    if (changed === 'scope') scope.isCurrent = () => false;
    fireEvent.click(create());
    if (changed === 'model') await screen.findByText('Couldn’t confirm setup');
    else if (changed !== 'scope')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([]);
  },
);
test.each(['turns', 'audience', 'mode'] as const)(
  'an unsupported %s policy stays flagged after a catalog refresh',
  async (returnedPolicy) => {
    mount({ returnedPolicy });
    await choose();
    fireEvent.click(create());
    expect(await screen.findByText('Check setup')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Task helper for Scout' }),
    ).toBeTruthy();
    expect(screen.queryByText('Saved')).toBeNull();
  },
);

test('a save warning stays visible without promising readiness', async () => {
  mount({ warnings: ['Model unavailable'] });
  await choose();
  fireEvent.click(create());
  expect(await screen.findByText('Check setup')).toBeTruthy();
  expect(screen.getByText('Model unavailable')).toBeTruthy();
});

test('preserves a draft on cancel and never calls an incomplete save ready', async () => {
  const { writes } = mount({ incompleteSave: true });
  await choose();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByRole('button', { name: 'Discard' })).toBeTruthy();
  expect(writes).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await choose();
  fireEvent.click(create());
  expect(
    await screen.findByText('Check the agent list before trying again.'),
  ).toBeTruthy();
  expect(screen.queryByText('Saved')).toBeNull();
  expect(writes).toHaveLength(1);
});
