// @vitest-environment jsdom
import {
  AGENT_AUDIENCE_VERSION,
  AGENT_SHARED_TURNS_VERSION,
} from '@kontourai/station-contracts/agent';
import {
  PUBLIC_HANDSHAKE_SCHEMA_VERSION,
  REMOTE_AUTH_PROTOCOL_VERSION,
  STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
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
  copyEngineChats: true,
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
  definitionFingerprint: `sha256:${'a'.repeat(64)}`,
  audience: {
    version: AGENT_AUDIENCE_VERSION,
    kind: 'project-permission',
    permission: 'execute',
  },
  execution: {
    modelId: 'tiny:1b',
    modelConnectionId: 'local',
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
    rejectedSave: boolean;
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
    rejectedSave: false,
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
        state.agents.push({
          ...created,
          definitionFingerprint: saved.definitionFingerprint,
        });
        return ok(created, { warnings: state.warnings });
      }
      if (init?.method === 'PUT' && pathname === '/agents/scout-helper') {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        if (state.incompleteSave) return ok({ project: project.slug });
        if (state.rejectedSave)
          return Response.json(
            { success: false, error: 'Review this agent again.' },
            { status: 409 },
          );
        const { allowedModelIds } = body.editorSave.sharedTaskModels;
        const { sharedTurns, ...personal } = saved.execution;
        const execution = allowedModelIds
          ? { ...personal, sharedTurns: { ...sharedTurns, allowedModelIds } }
          : personal;
        state.agents = [{ ...saved, execution }];
        return ok({ project: project.slug, execution });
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
        // The Project agents list beside the setup: this Station keeps
        // maintainers, and the Project has no visible agents yet.
        case '/.well-known/station/v1':
          return Response.json({
            schemaVersion: PUBLIC_HANDSHAKE_SCHEMA_VERSION,
            environmentId: 'shared-agent-setup',
            authentication: {
              scheme: 'bearer',
              protocolVersion: REMOTE_AUTH_PROTOCOL_VERSION,
            },
            transports: {
              http: REMOTE_AUTH_PROTOCOL_VERSION,
              sse: REMOTE_AUTH_PROTOCOL_VERSION,
              websocket: REMOTE_AUTH_PROTOCOL_VERSION,
            },
            compatibility: {
              serverVersion: '0.4.1',
              protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
              minClientProtocol: STATION_COMPAT_MIN_CLIENT_PROTOCOL,
            },
            capabilities: { agentStewardship: true },
          });
        case `/api/tool-library/projects/${project.slug}/stewardship`:
          return ok([]);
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
  expect(screen.queryByText('Saved')).toBeNull();
  expect(screen.queryByText('Check setup')).toBeNull();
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
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByLabelText('Ollama connection');
  pick('Ollama connection', 'local');
  expect(screen.getByText('Set up a local model')).toBeTruthy();
  expect(create()).toHaveProperty('disabled', true);
  state.providers = [local];
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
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
  await manage();
  fireEvent.click(screen.getByRole('button', { name: 'Close shared models' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByText('Check setup')).toBeTruthy();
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

async function manage() {
  fireEvent.click(await screen.findByRole('button', { name: 'Manage models' }));
  return screen.findByRole('dialog', { name: 'Shared Task models' });
}
const saveModels = () => screen.getByRole('button', { name: 'Save' });
const expectedChange = (allowedModelIds: string[] | null) => ({
  editorSave: {
    sharedTaskModels: {
      project: project.slug,
      projectId: project.id,
      principalId: 'operator',
      expectedExecution: saved.execution,
      definitionFingerprint: saved.definitionFingerprint,
      allowedModelIds,
    },
  },
});

test('a reviewed change saves only the selected shared models and preserves the default agent', async () => {
  const { writes, setForm } = mount({ agents: [saved] });
  await manage();
  const other = await screen.findByRole('checkbox', { name: 'other' });
  const tiny = screen.getByRole('checkbox', { name: 'tiny:1b' });
  expect(tiny).toHaveProperty('checked', true);
  expect(screen.queryByText('host:cloud')).toBeNull();
  expect(saveModels()).toHaveProperty('disabled', true);
  fireEvent.click(tiny);
  expect(saveModels()).toHaveProperty('disabled', true);
  fireEvent.click(other);
  const button = saveModels();
  const close = () =>
    screen.queryByRole('button', { name: 'Close shared models' });
  expect(close()).not.toBeNull();
  fireEvent.click(button);
  expect(close()).toBeNull();
  fireEvent.click(button);
  await screen.findByText('Saved');
  expect(writes).toEqual([expectedChange(['other'])]);
  expect(setForm).not.toHaveBeenCalled();
  await manage();
  expect(screen.queryByText('Saved')).toBeNull();
  expect(await screen.findByRole('checkbox', { name: 'other' })).toHaveProperty(
    'checked',
    true,
  );
  expect(
    await screen.findByRole('checkbox', { name: 'tiny:1b' }),
  ).toHaveProperty('checked', false);
});

test('turning off keeps the old agent visible and setup creates a separate agent', async () => {
  const { writes } = mount({ agents: [saved] });
  await manage();
  fireEvent.click(screen.getByRole('button', { name: 'Turn off…' }));
  fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
  await screen.findByRole('button', { name: 'Set up' });
  expect(screen.getByText('Shared requests off')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: saved.name }).getAttribute('href'),
  ).toBe('/agents/scout-helper');
  await choose();
  pick('Agent name', 'Scout helper');
  expect(create()).toHaveProperty('disabled', true);
  expect(screen.getByText('Choose a different agent name.')).toBeTruthy();
  expect(writes).toEqual([expectedChange(null)]);
});

test('setup suggests the next available name across the whole Station', async () => {
  const { writes } = mount({
    agents: [
      {
        name: 'Task helper for Scout',
        slug: 'task-helper-for-scout',
        project: project.slug,
      },
      { name: 'Renamed', slug: 'task-helper-for-scout-2', project: 'other' },
    ],
  });
  await choose();
  expect(screen.getByLabelText('Agent name')).toHaveProperty(
    'value',
    'Task helper for Scout 3',
  );
  fireEvent.click(create());
  await screen.findByText('Saved');
  expect(writes).toMatchObject([
    { name: 'Task helper for Scout 3', project: project.slug },
  ]);
});

test('a missing connection never substitutes another and offline turn-off requires confirmation', async () => {
  const { writes, reads } = mount({
    agents: [saved],
    providers: [{ ...local, id: 'replacement' }],
  });
  await manage();
  await screen.findByText('Unavailable');
  expect(screen.getByRole('checkbox', { name: 'tiny:1b' })).toHaveProperty(
    'checked',
    true,
  );
  expect(screen.queryByRole('checkbox', { name: 'other' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Turn off…' }));
  const prompt = await screen.findByRole('alertdialog', {
    name: 'Turn off shared requests?',
    description: `New and waiting requests for ${saved.name} will stop. Work in progress may continue.`,
  });
  // The decision is made here, so this is where it says it is final.
  expect(
    within(prompt).getByText(
      "You can't turn shared requests back on for this agent. Its audience and past answers stay in place.",
    ),
  ).toBeTruthy();
  fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }));
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Turn off…' }));
  fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
  await screen.findByRole('button', { name: 'Set up' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(
    reads.filter((path) => path === '/api/connections/models'),
  ).toHaveLength(1);
  expect(writes).toEqual([expectedChange(null)]);
});

test('an unsupported engine offers inspection and turn-off without a model switch', async () => {
  mount({
    agents: [
      {
        ...saved,
        execution: { ...saved.execution, agentConnectionId: 'custom' },
        sharedRequestsIssue: 'engine',
      },
    ],
  });
  expect(await screen.findByText('Check setup')).toBeTruthy();
  expect(
    screen.getByText("Shared requests can't run on this engine."),
  ).toBeTruthy();
  await manage();
  await screen.findByText('Unavailable');
  expect(
    within(screen.getByRole('dialog')).getByText(
      "Shared requests can't run on this engine. Turn off shared requests below and set up a new agent. You can't turn them back on for this one.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('checkbox', { name: 'other' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Turn off…' })).toHaveProperty(
    'disabled',
    false,
  );
});

test.each([
  {
    name: 'no local models are listed',
    provider: { ...local, config: {} },
    text: /^Can't find these models\. Check Ollama in Providers\.$/,
  },
  {
    name: 'a default is set',
    provider: {
      ...local,
      config: { ...local.config, defaultModel: 'tiny:1b' },
    },
    text: /^Only the default model can be used\. Change it in Providers\.$/,
  },
])(
  'with no reason from the server, Manage models only says what it sees when $name',
  async ({ provider, text }) => {
    mount({ agents: [saved], providers: [provider] });
    await manage();
    const dialog = within(screen.getByRole('dialog'));
    expect(
      await dialog.findByText(
        (_, node) =>
          node?.children.length === 1 &&
          text.test(node.textContent?.replace(/\s+/g, ' ') ?? ''),
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Check setup')).toBeNull();
  },
);

test('a healthy list gives no advice', async () => {
  mount({ agents: [saved] });
  await manage();
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByRole('checkbox', { name: 'other' });
  expect(dialog.textContent).not.toMatch(/Providers|default/);
});

test('Manage models follows a connection that was just fixed', async () => {
  const { state } = mount({
    agents: [{ ...saved, sharedRequestsIssue: 'provider-off' }],
  });
  expect(await screen.findByText('Check setup')).toBeTruthy();
  await manage();
  const dialog = within(screen.getByRole('dialog'));
  expect(
    dialog.getByText(/This agent's provider is turned off\./),
  ).toBeTruthy();
  state.agents = [saved];
  await waitFor(() =>
    expect(dialog.getByRole('button', { name: 'Refresh' })).toHaveProperty(
      'disabled',
      false,
    ),
  );
  fireEvent.click(dialog.getByRole('button', { name: 'Refresh' }));
  await waitFor(() =>
    expect(dialog.queryByText(/provider is turned off/)).toBeNull(),
  );
  expect(screen.queryByText('Check setup')).toBeNull();
});

test('a failed inventory read leaves saved IDs visible and allows turn-off', async () => {
  const { writes } = mount({ agents: [saved], refuseModels: true });
  await manage();
  await screen.findByText('Couldn’t check local models');
  expect(screen.getByRole('checkbox', { name: 'tiny:1b' })).toHaveProperty(
    'checked',
    true,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Turn off…' }));
  fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
  await screen.findByRole('button', { name: 'Set up' });
  expect(writes).toEqual([expectedChange(null)]);
});

test.each([
  'agent',
  'execution',
  'project',
  'scope',
  'operator',
  'model',
  'preview',
] as const)('model review rechecks %s before saving', async (changed) => {
  const { state, writes } = mount({ agents: [saved] });
  await manage();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'other' }));
  if (changed === 'agent')
    state.agents = [
      { ...saved, definitionFingerprint: `sha256:${'b'.repeat(64)}` },
    ];
  if (changed === 'execution')
    state.agents = [
      { ...saved, execution: { ...saved.execution, modelId: 'new' } },
    ];
  if (changed === 'operator') state.operator = false;
  if (changed === 'project') state.project = { ...operator, id: 'new' };
  if (changed === 'scope') scope.isCurrent = () => false;
  if (changed === 'model') state.providers = [];
  if (changed === 'preview') state.preview = false;
  fireEvent.click(saveModels());
  if (['agent', 'execution', 'model'].includes(changed))
    await screen.findByText('Couldn’t confirm changes');
  else if (changed !== 'scope')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(writes).toEqual([]);
});

test.each([{ incompleteSave: true }, { rejectedSave: true }])(
  'a failed model save keeps a guarded draft %j',
  async (options) => {
    const { writes } = mount({ agents: [saved], ...options });
    await manage();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'other' }));
    fireEvent.click(saveModels());
    await screen.findByText('Couldn’t confirm changes');
    expect(screen.queryByText('Saved')).toBeNull();
    expect(writes).toEqual([expectedChange(['tiny:1b', 'other'])]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
);
