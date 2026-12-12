/** @vitest-environment jsdom */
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
import { StandingAgentsView } from '../StandingAgentsView';

const context = vi.hoisted(() => ({
  enabled: true,
  scope: {
    apiBase: 'https://station.example.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  },
  setActiveChat: vi.fn(),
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

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <StandingAgentsView agents={[]} />
    </QueryClientProvider>,
  );
}

test('direct navigation stays inert and the sidebar omits the preview while off', () => {
  context.enabled = false;
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  mount();
  expect(screen.getByText('Standing Agents is off')).toBeTruthy();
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

test('reviews an intent-first proposal before creating an agent and shows its inspector', async () => {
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
      return Response.json({ success: true, data: { agents, peers: [] } });
    }),
  );

  mount();
  fireEvent.click(
    await screen.findByRole('button', { name: '+ New standing agent' }),
  );
  fireEvent.change(screen.getByLabelText('Starter role'), {
    target: { value: 'morning-brief' },
  });
  fireEvent.change(screen.getByLabelText('What should this agent handle?'), {
    target: { value: 'Include release decisions.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal' }));
  const proposal = screen.getByRole('form', { name: 'Station proposal' });
  expect(
    within(proposal).getByText('Proposed · nothing runs until you create it'),
  ).toBeTruthy();
  expect(within(proposal).getByText('Ask first')).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(
    within(proposal).getByRole('button', { name: 'Create standing agent' }),
  );
  expect(
    await screen.findByRole('button', { name: 'Start home chat' }),
  ).toBeTruthy();
  expect(
    screen.getByRole('complementary', { name: 'Standing Agent inspector' }),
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
      name: 'Morning brief',
      agentSlug: 'station',
      host: { kind: 'local' },
      instructions: expect.stringContaining('Include release decisions.'),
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
    screen.queryByRole('button', { name: '+ New standing agent' }),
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
  fireEvent.click(await screen.findByRole('button', { name: 'Morning brief' }));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Morning brief' }));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Morning brief' }));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Morning brief' }));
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
