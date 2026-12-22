/** @vitest-environment jsdom */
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
import {
  clearOrbitChatOffer,
  offerOrbitChat,
  readOrbitChatOffer,
} from '../../../lib/put-in-orbit';
import type { AgentSummary } from '../../../types';
import { weeklyUtcSchedule } from '../orbitChatDraft';
import { StandingAgentsView } from '../StandingAgentsView';

const context = vi.hoisted(() => ({
  enabled: true,
  scope: {
    apiBase: 'https://station.example.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  },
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
    setActiveChat: vi.fn(),
    navigate: context.navigate,
  }),
}));

const root = '/api/orchestration/standing-agents';
const templates = [
  { slug: 'station', name: 'Station' },
  { slug: 'research', name: 'Research Agent' },
] as AgentSummary[];
const chat = {
  apiBase: context.scope.apiBase,
  authorityKey: context.scope.authorityKey,
  chatTitle: 'Competitor pricing',
  agentSlug: 'research',
  agentName: 'Research Agent',
  requests: [
    'Compare Acme and Borealis.',
    'Use monthly USD prices per seat.',
    'Can you do this every Monday?',
  ],
};

type Call = { method: string; path: string; body?: unknown };

/** A Station that keeps what it is sent, so later reads show earlier writes. */
function station(
  options: {
    timezone?: boolean;
    retryCreate?: boolean;
    fail?: (call: Call) => { status: number; error: string } | undefined;
  } = {},
) {
  const calls: Call[] = [];
  const agents: Record<string, unknown>[] = [];
  const routines: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const target = new URL(String(url));
      const call: Call = {
        method: init?.method ?? 'GET',
        path: target.pathname,
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      };
      calls.push(call);
      const ok = (data: unknown, status = 200) =>
        Response.json({ success: true, data }, { status });
      const refusal = options.fail?.(call);
      if (refusal)
        return Response.json(
          { success: false, error: refusal.error },
          { status: refusal.status },
        );
      const agent = agents[0];
      if (call.path === root && call.method === 'GET')
        return ok({
          agents,
          peers: [],
          supportsPatches: true,
          supportsCreateRequestId: options.retryCreate,
          ...(options.timezone ? { supportsRoutineTimezone: true } : {}),
        });
      if (call.path === root && call.method === 'POST') {
        const created = {
          ...(call.body as object),
          id: 'radar',
          home: { conversationId: 'standing-agent:radar', started: false },
          memory: [],
          channels: [],
        };
        agents.push(created);
        return ok(created, 201);
      }
      if (call.path === `${root}/radar` && call.method === 'PATCH' && agent) {
        Object.assign(agent, call.body);
        return ok(agent);
      }
      if (call.path === `${root}/radar/start` && agent) {
        agent.home = { conversationId: 'standing-agent:radar', started: true };
        return ok(agent);
      }
      if (call.path === `${root}/radar/routines` && call.method === 'POST') {
        routines.push({
          id: 'standing-agent-routine',
          enabled: false,
          ...(call.body as object),
        });
        return ok(null, 201);
      }
      if (call.path === `${root}/radar/routines`) return ok(routines);
      if (call.path === '/api/runs') return ok([]);
      return Response.json({ success: false }, { status: 404 });
    }),
  );
  const writes = () => calls.filter((call) => call.method !== 'GET');
  return { calls, writes, routines };
}

const clients: QueryClient[] = [];
beforeEach(() => {
  context.enabled = true;
  context.navigate.mockReset();
  setClientCredentialResolver(() => ({
    origin: context.scope.apiBase,
    requestAuthority: context.scope,
  }));
});
afterEach(() => {
  cleanup();
  clearOrbitChatOffer();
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
      <StandingAgentsView agents={templates} />
    </QueryClientProvider>,
  );
}

const field = (name: string) =>
  screen.getByLabelText(name) as HTMLInputElement | HTMLTextAreaElement;

test('a chat proposes an editable brief and notes, and saving sends only what the form shows', async () => {
  const host = station();
  offerOrbitChat(chat);
  mount();

  await screen.findByRole('form', { name: 'Review setup' });
  expect(readOrbitChatOffer()).toBeUndefined();
  expect(field('Name').value).toBe('Competitor pricing');
  expect(field('What to do each time').value).toBe(
    'Compare Acme and Borealis.',
  );
  expect(field('Notes you can change').value).toBe(
    'Use monthly USD prices per seat.\n\nCan you do this every Monday?',
  );
  expect(field('Agent').value).toBe('research');
  const explains = (text: string) =>
    screen.getByText((_, node) => node?.textContent === text);
  expect(
    explains(
      'Research Agent provides the tools and model. Orbit keeps this job’s instructions, notes and chat together.',
    ),
  ).toBeTruthy();
  expect(
    explains(
      'Messages, files and approvals stay in the original chat. The new chat starts with Ask first.',
    ),
  ).toBeTruthy();
  expect(screen.getByText('Nothing runs yet.')).toBeTruthy();
  expect(host.writes()).toEqual([]);

  fireEvent.change(field('Name'), { target: { value: 'Radar' } });
  fireEvent.change(field('Notes you can change'), {
    target: { value: 'Monthly USD per seat.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save to Orbit' }));

  expect(
    await screen.findByRole('button', { name: 'Start home chat' }),
  ).toBeTruthy();
  // No conversationId: the home chat is new, so the original chat's history,
  // files and approvals cannot come with it. Nothing starts or schedules.
  expect(host.writes()).toEqual([
    {
      method: 'POST',
      path: root,
      body: {
        name: 'Radar',
        instructions: 'Compare Acme and Borealis.',
        agentSlug: 'research',
        host: { kind: 'local' },
        patch: 'orbit',
      },
    },
    {
      method: 'PATCH',
      path: `${root}/radar`,
      body: {
        memory: [{ id: expect.any(String), text: 'Monthly USD per seat.' }],
      },
    },
  ]);
});

test('leaving the notes out saves the agent alone', async () => {
  const host = station();
  offerOrbitChat(chat);
  mount();
  await screen.findByRole('form', { name: 'Review setup' });
  fireEvent.click(screen.getByLabelText('Include notes from the chat'));
  expect(screen.queryByLabelText('Notes you can change')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save to Orbit' }));
  await screen.findByRole('button', { name: 'Start home chat' });
  expect(host.writes().map((call) => `${call.method} ${call.path}`)).toEqual([
    `POST ${root}`,
  ]);
});

test('a weekly schedule names the cost, starts the chat and saves a paused routine', async () => {
  const host = station({ timezone: true });
  offerOrbitChat(chat);
  mount();
  await screen.findByRole('form', { name: 'Review setup' });
  expect(screen.queryByText(/model credits/)).toBeNull();

  fireEvent.click(screen.getByLabelText('Repeat weekly'));
  expect(
    screen.getByText(
      'Starting the home chat can use model credits. The schedule stays paused.',
    ),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Time on this device'), {
    target: { value: '' },
  });
  expect(
    (
      screen.getByRole('button', {
        name: 'Start chat and save paused',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.submit(screen.getByRole('form', { name: 'Review setup' }));
  expect(host.writes()).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Day'), { target: { value: '3' } });
  fireEvent.change(screen.getByLabelText('Time on this device'), {
    target: { value: '14:30' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Start chat and save paused' }),
  );

  await waitFor(() =>
    expect(screen.queryByRole('form', { name: 'Review setup' })).toBeNull(),
  );
  expect(host.writes().map((call) => `${call.method} ${call.path}`)).toEqual([
    `POST ${root}`,
    `PATCH ${root}/radar`,
    `POST ${root}/radar/start`,
    `POST ${root}/radar/routines`,
  ]);
  expect(host.writes().at(-1)?.body).toEqual({
    name: 'Weekly run',
    prompt: 'Do this week’s run of the job in your instructions.',
    cron: '30 14 * * 3',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  // The Station creates routines paused; setup never turns one on.
  expect(host.routines).toEqual([expect.objectContaining({ enabled: false })]);
  expect(host.calls.some((call) => call.path.endsWith('/enable'))).toBe(false);
});

test('a Station without routine time zones gets the same moment as UTC cron', async () => {
  const host = station();
  offerOrbitChat(chat);
  mount();
  await screen.findByRole('form', { name: 'Review setup' });
  fireEvent.click(screen.getByLabelText('Repeat weekly'));
  expect(screen.getByText(/UTC\. Your local time shifts/)).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'Start chat and save paused' }),
  );
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: 'Review setup' })).toBeNull(),
  );
  const body = host.writes().at(-1)?.body as Record<string, unknown>;
  expect(body).not.toHaveProperty('timezone');
  const offsets = new Set(
    [0, 1, 2, 3, 4, 5, 6, 7].map(
      (days) =>
        weeklyUtcSchedule(
          1,
          '09:00',
          new Date(Date.now() + days * 86_400_000).getTimezoneOffset(),
        )?.cron,
    ),
  );
  expect(offsets.has(String(body.cron))).toBe(true);
});

test('a lost create reply retries with the same request ID on supporting hosts', async () => {
  let first = true;
  const host = station({
    retryCreate: true,
    fail: (call) => {
      if (first && call.method === 'POST' && call.path === root) {
        first = false;
        return { status: 503, error: 'No response' };
      }
    },
  });
  offerOrbitChat(chat);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Save to Orbit' }));
  await screen.findByText('Could not put in Orbit');
  const original = host.writes()[0]?.body;
  expect(original).toMatchObject({
    createRequestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save to Orbit' }));
  await screen.findByRole('button', { name: 'Start home chat' });
  expect(host.writes()[1]?.body).toEqual(original);
});

test('a failed start keeps the saved agent, and trying again continues without saving twice', async () => {
  let refuse = true;
  const host = station({
    timezone: true,
    fail: (call) =>
      refuse && call.path.endsWith('/start')
        ? { status: 409, error: 'The selected Agent is unavailable.' }
        : undefined,
  });
  offerOrbitChat(chat);
  mount();
  await screen.findByRole('form', { name: 'Review setup' });
  fireEvent.click(screen.getByLabelText('Repeat weekly'));
  fireEvent.click(
    screen.getByRole('button', { name: 'Start chat and save paused' }),
  );

  expect(
    await screen.findByText('Saved to Orbit, but the chat did not start'),
  ).toBeTruthy();
  expect(field('Name').disabled).toBe(true);
  expect(field('Notes you can change').disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Open in Orbit' })).toBeTruthy();
  expect(host.writes().map((call) => `${call.method} ${call.path}`)).toEqual([
    `POST ${root}`,
    `PATCH ${root}/radar`,
    `POST ${root}/radar/start`,
  ]);

  refuse = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: 'Review setup' })).toBeNull(),
  );
  expect(host.writes().map((call) => `${call.method} ${call.path}`)).toEqual([
    `POST ${root}`,
    `PATCH ${root}/radar`,
    `POST ${root}/radar/start`,
    `POST ${root}/radar/start`,
    `POST ${root}/radar/routines`,
  ]);
});

test('a schedule whose response was lost is found rather than saved a second time', async () => {
  let lose = true;
  const host = station({
    timezone: true,
    fail: (call) => {
      if (!lose || call.method !== 'POST' || !call.path.endsWith('/routines'))
        return undefined;
      // The Station saved the routine; only its answer went missing.
      host.routines.push({
        id: 'standing-agent-routine',
        enabled: false,
        ...(call.body as object),
      });
      return { status: 503, error: 'Orbit is unavailable.' };
    },
  });
  offerOrbitChat(chat);
  mount();
  await screen.findByRole('form', { name: 'Review setup' });
  fireEvent.click(screen.getByLabelText('Repeat weekly'));
  fireEvent.click(
    screen.getByRole('button', { name: 'Start chat and save paused' }),
  );
  expect(
    await screen.findByText('The chat started, but the schedule was not saved'),
  ).toBeTruthy();
  expect(
    screen.getByText('The home chat has started. The schedule stays paused.'),
  ).toBeTruthy();

  lose = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: 'Review setup' })).toBeNull(),
  );
  expect(
    host.writes().filter((call) => call.path.endsWith('/routines')),
  ).toHaveLength(1);
  expect(host.routines).toHaveLength(1);
});

test('a refused save keeps the form editable and lets the person go back', async () => {
  const host = station({
    fail: (call) =>
      call.method === 'POST'
        ? { status: 403, error: 'Sign in as a person to manage Orbit.' }
        : undefined,
  });
  offerOrbitChat(chat);
  mount();
  await screen.findByRole('form', { name: 'Review setup' });
  fireEvent.click(screen.getByRole('button', { name: 'Save to Orbit' }));
  expect(await screen.findByText('Could not put in Orbit')).toBeTruthy();
  expect(field('Name').disabled).toBe(false);
  expect(screen.getByRole('button', { name: 'Back to chat' })).toBeTruthy();
  expect(host.writes()).toHaveLength(1);
});

test('Back to chat returns to the chat page it came from', async () => {
  station();
  offerOrbitChat({ ...chat, returnPath: '/chats/pricing' });
  mount();
  await screen.findByRole('form', { name: 'Review setup' });
  fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
  expect(context.navigate).toHaveBeenCalledWith('/chats/pricing');
});

test('an offer from another sign-in or with the preview off never opens setup', async () => {
  const host = station();
  offerOrbitChat({ ...chat, authorityKey: 'someone-else' });
  mount();
  expect(
    await screen.findByRole('button', { name: 'Create Orbit agent' }),
  ).toBeTruthy();
  expect(screen.queryByRole('form', { name: 'Review setup' })).toBeNull();
  expect(readOrbitChatOffer()).toBeUndefined();
  cleanup();

  context.enabled = false;
  host.calls.length = 0;
  offerOrbitChat(chat);
  mount();
  expect(screen.getByText('Orbit is unavailable')).toBeTruthy();
  expect(screen.queryByRole('form', { name: 'Review setup' })).toBeNull();
  expect(host.calls).toEqual([]);
});
