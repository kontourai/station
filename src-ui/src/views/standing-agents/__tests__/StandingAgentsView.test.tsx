/** @vitest-environment jsdom */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { APP_DESTINATION_REGISTRY } from '../../../app-shell/destination-registry';
import type { AgentSummary } from '../../../types';
import { StandingAgentsView } from '../StandingAgentsView';

const context = vi.hoisted(() => ({
  enabled: true,
  scope: {
    apiBase: 'https://station.example.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  },
  setActiveChat: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(context.enabled ? ['standing-agents'] : []),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => context.scope,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    activeChat: null,
    setActiveChat: context.setActiveChat,
    navigate: context.navigate,
  }),
}));

const clients: QueryClient[] = [];
beforeEach(() => {
  context.enabled = true;
  setClientCredentialResolver(() => ({
    origin: context.scope.apiBase,
    requestAuthority: context.scope,
  }));
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function mount(orbitId?: string, templates: AgentSummary[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <StandingAgentsView agents={templates} orbitId={orbitId} />
    </QueryClientProvider>,
  );
}

test('direct navigation stays inert and the sidebar omits the preview while off', () => {
  context.enabled = false;
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  mount();
  expect(screen.getByText('Orbit is off')).toBeTruthy();
  expect(
    APP_DESTINATION_REGISTRY.getSidebar().some(
      (item) => item.id === 'standing-agents',
    ),
  ).toBe(false);
  expect(
    APP_DESTINATION_REGISTRY.getSidebar(new Set(['standing-agents'])).some(
      (item) => item.id === 'standing-agents',
    ),
  ).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});

test('reviews a new Orbit agent and edits notes in Setup', async () => {
  const writes: unknown[] = [];
  const agents: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      expect(String(url)).toBe(
        `${context.scope.apiBase}/api/orchestration/standing-agents`,
      );
      if (options?.method === 'POST') {
        const input = JSON.parse(String(options.body));
        writes.push(input);
        const agent = {
          ...input,
          id: 'standing-brief',
          home: { conversationId: 'brief-chat', started: false },
          memory: [],
          channels: [],
        };
        agents.push(agent);
        return Response.json({ success: true, data: agent }, { status: 201 });
      }
      return Response.json({
        success: true,
        data: { agents, peers: [], supportsPatches: true },
      });
    }),
  );

  mount(undefined, [
    { slug: agentId('station'), name: 'Station' },
    { slug: agentId('reviewer'), name: 'Reviewer' },
  ]);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Create Orbit agent' }),
  );
  expect(screen.queryByLabelText('Starting point')).toBeNull();
  const draft = 'Release review\nInclude release decisions.';
  fireEvent.change(screen.getByLabelText('What should this agent handle?'), {
    target: { value: draft },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal' }));
  const proposal = screen.getByRole('form', { name: 'Station proposal' });
  expect(
    within(proposal).getByText(
      'Creating an agent saves its settings. Start the chat when you’re ready.',
    ),
  ).toBeTruthy();
  expect(within(proposal).getByText('Ask first')).toBeTruthy();
  fireEvent.change(within(proposal).getByLabelText('Agent template'), {
    target: { value: 'reviewer' },
  });
  expect(writes).toEqual([]);
  fireEvent.click(within(proposal).getByRole('button', { name: 'Signal' }));
  fireEvent.click(
    within(proposal).getByRole('button', { name: 'Save to Orbit' }),
  );
  expect(
    await screen.findByRole('button', { name: 'Start home chat' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Setup' }));
  expect(
    screen.getByRole('complementary', { name: 'Orbit agent setup' }),
  ).toBeTruthy();
  expect(
    screen.getByText('Start the home chat to manage channels.'),
  ).toBeTruthy();
  const add = screen.getByRole('button', { name: 'Add note' });
  fireEvent.click(add);
  const first = screen.getByLabelText('Memory note 1');
  expect(document.activeElement).toBe(first);
  fireEvent.change(first, { target: { value: 'Check staging' } });
  fireEvent.click(add);
  expect(document.activeElement).toBe(screen.getByLabelText('Memory note 2'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove memory note 2' }));
  expect(document.activeElement).toBe(first);
  expect(screen.getByDisplayValue('Check staging')).toBe(first);
  fireEvent.click(screen.getByRole('button', { name: 'Remove memory note 1' }));
  expect(document.activeElement).toBe(add);
  expect(writes).toEqual([
    {
      name: 'Release review',
      patch: 'signal',
      agentSlug: 'reviewer',
      host: { kind: 'local' },
      instructions: draft,
    },
  ]);
});

test('explains the update path when a host does not support the Standing Agents API', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 404 })),
  );
  mount();

  expect(
    await screen.findByText('Check Feature previews or update this Station.'),
  ).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'Create Orbit agent' }),
  ).toBeNull();
});

test('creates and removes a signed-webhook routine from the inspector', async () => {
  const root = `${context.scope.apiBase}/api/orchestration/standing-agents`;
  const eventTrigger = { kind: 'inbound-webhook', tokenId: 'release-ci' };
  const routine = {
    id: 'routine-1',
    name: 'Release digest',
    enabled: false,
    eventTrigger,
  };
  const path = `${root}/standing-brief/routines`;
  let routines: (typeof routine)[] = [];
  const fetch = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === `${path}/${routine.id}/delete` && options?.method === 'POST') {
      routines = [];
      return Response.json({ success: true, data: null });
    }
    if (url === path && options?.method === 'POST') {
      expect(JSON.parse(String(options.body))).toEqual({
        name: routine.name,
        prompt: 'Summarize the build.',
        eventTrigger,
      });
      routines = [routine];
      return Response.json({ success: true, data: null }, { status: 201 });
    }
    if (url === `${root}/standing-brief/event-sources`) {
      return Response.json({
        success: true,
        data: [{ id: 'release-ci', name: 'Release CI' }],
      });
    }
    if (url === path) return Response.json({ success: true, data: routines });
    if (url === `${root}/standing-brief/channels`)
      return Response.json({ success: true, data: [] });
    expect(url).toBe(root);
    return Response.json({
      success: true,
      data: {
        agents: [
          {
            id: 'standing-brief',
            name: 'Morning brief',
            agentSlug: 'station',
            instructions: 'Summarize changes.',
            host: { kind: 'local' },
            home: { conversationId: 'brief-chat', started: true },
            memory: [],
            channels: [],
          },
        ],
        peers: [],
      },
    });
  });
  vi.stubGlobal('fetch', fetch);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Setup' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add routine' }));
  fireEvent.change(await screen.findByLabelText('Trigger'), {
    target: { value: 'webhook' },
  });
  fireEvent.change(screen.getByLabelText('Webhook credential'), {
    target: { value: eventTrigger.tokenId },
  });
  fireEvent.change(screen.getByLabelText('Routine name'), {
    target: { value: routine.name },
  });
  fireEvent.change(screen.getByLabelText('What should this routine do?'), {
    target: { value: 'Summarize the build.' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Create paused routine' }),
  );
  // Never Remove on its own: running it and its switch come first.
  fireEvent.contextMenu(await screen.findByText('Release digest'), {
    button: 2,
    clientX: 40,
    clientY: 50,
  });
  await screen.findByRole('menuitem', { name: 'Run now' });
  expect(
    Array.from(
      screen.getByRole('menu').querySelectorAll('[role^=menuitem]'),
    ).map((row) => row.textContent),
  ).toEqual(['Run now', 'Enabled', 'Remove']);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Routine actions for Release digest',
    }),
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
  expect(await screen.findByText('Add a routine')).toBeTruthy();
  expect(screen.queryByText('Release digest')).toBeNull();
});

test('binds an available channel and allows unbinding after the channel is disabled', async () => {
  const root = `${context.scope.apiBase}/api/orchestration/standing-agents`;
  const path = `${root}/standing-brief/channels`;
  let bound = false;
  const requests: unknown[] = [];
  const channel = {
    kind: 'discord',
    id: 'workspace/channel',
    label: 'Discord · Releases',
  };
  const agent = {
    id: 'standing-brief',
    name: 'Morning brief',
    agentSlug: 'station',
    instructions: '',
    host: { kind: 'local' },
    home: { conversationId: 'brief-chat', started: true },
    memory: [],
    channels: [],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === root)
        return Response.json({
          success: true,
          data: { agents: [agent], peers: [] },
        });
      if (url === `${root}/standing-brief/routines`)
        return Response.json({ success: true, data: [] });
      expect(url).toBe(path);
      if (init?.method === 'POST' || init?.method === 'DELETE') {
        requests.push([init.method, JSON.parse(String(init.body))]);
        bound = init.method === 'POST';
        return Response.json({ success: true, data: null });
      }
      return Response.json({
        success: true,
        data: [{ ...channel, bound, state: bound ? 'disabled' : 'available' }],
      });
    }),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Setup' }));
  const bind = await screen.findByRole('button', {
    name: 'Bind Discord · Releases',
    description:
      /Everyone in the channel sees replies.*home chat history and agent notes/,
  });
  expect(requests).toEqual([]);
  fireEvent.click(bind);
  const unbind = await screen.findByRole('button', {
    name: 'Unbind Discord · Releases',
  });
  expect(screen.getByText('Disabled')).toBeTruthy();
  fireEvent.click(unbind);
  expect(
    await screen.findByRole('button', { name: 'Bind Discord · Releases' }),
  ).toBeTruthy();
  expect(requests).toEqual([
    ['POST', { kind: 'discord', id: 'workspace/channel' }],
    ['DELETE', { kind: 'discord', id: 'workspace/channel' }],
  ]);
});

test('explains that the operator manages channels without offering a retry on 403', async () => {
  const root = `${context.scope.apiBase}/api/orchestration/standing-agents`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === `${root}/standing-brief/channels`)
        return Response.json({ success: false }, { status: 403 });
      if (url === `${root}/standing-brief/routines`)
        return Response.json({ success: true, data: [] });
      expect(url).toBe(root);
      return Response.json({
        success: true,
        data: {
          agents: [
            {
              id: 'standing-brief',
              name: 'Morning brief',
              agentSlug: 'station',
              instructions: '',
              host: { kind: 'local' },
              home: { conversationId: 'brief-chat', started: true },
              memory: [],
              channels: [],
            },
          ],
          peers: [],
        },
      });
    }),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Setup' }));
  expect(
    await screen.findByText('The Station operator manages channels.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('shows why routines are held on an unreachable peer', async () => {
  const root = `${context.scope.apiBase}/api/orchestration/standing-agents`;
  const fetch = vi.fn(async (url: string) => {
    if (url === `${root}/standing-brief/placement`)
      return Response.json({
        success: true,
        data: {
          status: 'peer_unreachable',
          canManageRoutines: false,
          reason: 'The peer Station is unreachable.',
        },
      });
    expect(url).toBe(root);
    return Response.json({
      success: true,
      data: {
        agents: [
          {
            id: 'standing-brief',
            name: 'Morning brief',
            agentSlug: 'station',
            instructions: '',
            host: { kind: 'peer', stationId: 'workshop' },
            home: { conversationId: 'brief-chat', started: true },
            memory: [],
            channels: [],
          },
        ],
        peers: [{ id: 'workshop', name: 'Workshop' }],
      },
    });
  });
  vi.stubGlobal('fetch', fetch);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Setup' }));
  expect(
    await screen.findByText('The peer Station is unreachable.'),
  ).toBeTruthy();
  expect(screen.getByText('Workshop')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Add routine' })).toBeNull();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    root,
    `${root}/standing-brief/placement`,
  ]);
});

test('submits the existing chat and its Agent to an older host and shows a refused save', async () => {
  const writes: unknown[] = [];
  const root = `${context.scope.apiBase}/api/orchestration/standing-agents`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === `${context.scope.apiBase}/api/conversations?limit=100`)
        return Response.json({
          success: true,
          data: {
            items: [
              {
                id: 'ship',
                source: 'runtime',
                title: 'Friday release',
                agentSlug: 'writer',
              },
            ],
            hasMore: false,
          },
        });
      expect(url).toBe(root);
      if (init?.method === 'POST') {
        writes.push(JSON.parse(String(init.body)));
        return Response.json(
          { success: false, error: 'This chat is already in Orbit.' },
          { status: 409 },
        );
      }
      return Response.json({ success: true, data: { agents: [], peers: [] } });
    }),
  );
  mount();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Create Orbit agent' }),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Choose an existing chat' }),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: /Friday release/ }),
  );
  expect(screen.getByText(/existing approvals still apply/)).toBeTruthy();
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByRole('group', { name: 'Patch' })).toBeNull();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Save to Orbit' }));
  await screen.findByText('Could not add to Orbit');
  expect(writes).toEqual([
    {
      name: 'Friday release',
      agentSlug: 'writer',
      conversationId: 'ship',
      instructions: '',
      host: { kind: 'local' },
    },
  ]);
  expect(screen.getByDisplayValue('Friday release')).toBeTruthy();
});

test('stitches the latest attempt for each visible occurrence and opens the selected run', async () => {
  const root = `${context.scope.apiBase}/api/orchestration/standing-agents`;
  const row = {
    id: 'atlas',
    name: 'Atlas',
    agentSlug: 'writer',
    instructions: 'Review',
    host: { kind: 'local' },
    home: { started: true, conversationId: 'mine' },
    memory: [],
    channels: [],
  };
  const run = {
    providerId: 'built-in',
    source: 'schedule',
    sourceId: 'brief',
    startedAt: '2026-12-10T12:00:00Z',
    attempt: 1,
    status: 'failed',
    runId: 'run-1',
    metadata: {
      legacyLogId: 'a-1',
      manual: false,
      runTarget: { conversationId: 'mine' },
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === root)
        return Response.json({
          success: true,
          data: { agents: [row], peers: [] },
        });
      if (url === `${root}/agenda`)
        return Response.json({
          success: true,
          data: [
            {
              agentId: 'atlas',
              routineId: 'check',
              name: 'Next check',
              nextRun: '2026-12-14T16:00:00Z',
            },
          ],
        });
      if (url === `${root}/atlas/routines/brief/receipts/b-1`)
        return Response.json({
          success: true,
          data: {
            reply: 'Both products shipped.',
            message:
              '[Station] This is a run of the automation "Friday brief". This message is from Station, not the person. Last successful run: 2026-12-10T12:00:00Z. Cover what changed since then.\n\nCheck the launch notes.\nUse monthly prices.',
            tools: [
              { name: 'release_page', status: 'error' },
              { name: 'price_list', status: 'success' },
            ],
          },
        });
      if (url === `${root}/atlas/routines/brief/receipts/a-2`)
        return Response.json({
          success: true,
          data: {
            message:
              '[Station] This is a run of the automation "Friday brief". This message is from Station, not the person. No earlier run has succeeded.\n\nCheck the launch notes.\nUse annual prices.',
            reply: '',
            tools: [],
          },
        });
      if (url === `${root}/atlas/routines`)
        return Response.json({
          success: true,
          data: [
            {
              name: 'Friday brief',
              supportsReceipts: true,
              id: 'brief',
              cron: '0 12 * * 5',
              enabled: false,
            },
          ],
        });
      expect(url).toBe(
        `${context.scope.apiBase}/api/runs?source=schedule&providerId=built-in&sourceId=brief`,
      );
      return Response.json({
        success: true,
        data: [
          run,
          {
            ...run,
            runId: 'skipped',
            metadata: {
              ...run.metadata,
              legacyLogId: 'skip-1',
              skipped: 'late',
            },
          },
          {
            ...run,
            attempt: 2,
            runId: 'run-2',
            metadata: { ...run.metadata, legacyLogId: 'a-2' },
            failureMessage: 'Missing release file',
          },
          {
            ...run,
            runId: 'other',
            sourceId: 'elsewhere',
            failureMessage: 'Other agent',
          },
          {
            ...run,
            runId: 'foreign',
            metadata: {
              legacyLogId: 'c-1',
              runTarget: { conversationId: 'another' },
            },
            failureMessage: 'Other chat',
          },
          {
            ...run,
            runId: 'manual',
            status: 'completed',
            startedAt: '2026-12-11T12:00:00Z',
            metadata: { ...run.metadata, legacyLogId: 'b-1', manual: true },
          },
        ],
      });
    }),
  );
  mount();
  expect(await screen.findByText('All routines paused')).toBeTruthy();
  const receipt = within(
    await screen.findByRole('region', { name: 'Run report' }),
  );
  expect(receipt.getByText('Both products shipped.')).toBeTruthy();
  expect(receipt.getByText('release_page')).toBeTruthy();
  expect(receipt.queryByText('price_list')).toBeNull();
  fireEvent.click(receipt.getByText('Successful tool calls'));
  expect(receipt.getByText('price_list')).toBeTruthy();
  fireEvent.click(
    receipt.getByText('Instructions and notes sent with this run'),
  );
  expect(
    receipt.getByText(/Check the launch notes. Use monthly prices./),
  ).toBeTruthy();
  expect(await receipt.findByText('Use annual prices.')).toBeTruthy();
  expect(receipt.getByText('Use monthly prices.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Agenda' }));
  fireEvent.click(await screen.findByRole('button', { name: /Next check/ }));
  expect(await screen.findByText('Both products shipped.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Runs' }));
  const patch = within(
    await screen.findByRole('group', { name: 'Atlas, 2 runs' }),
  );
  expect(patch.getAllByRole('button')).toHaveLength(2);
  const newest = patch.getByRole('button', { name: /Manual/ });
  newest.focus();
  fireEvent.keyDown(newest, { key: 'ArrowLeft' });
  const failed = patch.getByRole('button', { name: /Failed/ });
  expect(document.activeElement).toBe(failed);
  fireEvent.keyDown(failed, { key: 'Enter' });
  expect(await screen.findByText('Missing release file')).toBeTruthy();
  expect(await screen.findByText(/No reply text recorded/)).toBeTruthy();
  expect(
    screen.getByText('No tool results recorded for this turn.'),
  ).toBeTruthy();
  expect(screen.queryByText('Both products shipped.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Run details' }));
  expect(context.navigate).toHaveBeenCalledWith('/automations/brief?run=run-2');
  fireEvent.click(patch.getByRole('button', { name: /Manual/ }));
  expect(screen.queryByText('Missing release file')).toBeNull();
});

test('finds an agent by task in a large collection and opens its own route', async () => {
  const agents = Array.from({ length: 32 }, (_, i) => ({
    id: `agent-${i}`,
    name: `Assistant ${i}`,
    agentSlug: 'writer',
    instructions: i === 31 ? 'Track expiring contracts' : 'Review reports',
    host: { kind: 'local' },
    home: { started: false },
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ success: true, data: { agents, peers: [] } }),
    ),
  );
  mount('agent-12');
  const switcher = await screen.findByRole('button', {
    name: /Switch Orbit agent, Assistant 12, 32 agents/,
  });
  expect(screen.queryByText('Assistant 31')).toBeNull();
  fireEvent.click(switcher);
  const input = screen.getByRole('searchbox', { name: 'Search Orbit agents' });
  fireEvent.change(input, { target: { value: 'missing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
  expect(input).toBe(document.activeElement);
  fireEvent.change(input, { target: { value: 'EXPIRING' } });
  expect(screen.getByRole('button', { name: /Assistant 31/ })).toBeTruthy();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(context.navigate).toHaveBeenCalledWith('/standing-agents/agent-31');
  expect(screen.queryByRole('dialog')).toBeNull();
});
test('a missing Orbit link never opens the first agent', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        success: true,
        data: {
          agents: [
            {
              id: 'other',
              name: 'Other',
              host: { kind: 'local' },
              home: { started: true },
            },
          ],
          peers: [],
        },
      }),
    ),
  );
  mount('missing');
  expect(await screen.findByText('Orbit agent unavailable')).toBeTruthy();
  expect(screen.queryByText('Other')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'All Orbit agents' }));
  expect(context.navigate).toHaveBeenCalledWith('/standing-agents');
});
