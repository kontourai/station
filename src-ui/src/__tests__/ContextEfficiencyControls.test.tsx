/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  mutate: vi.fn(),
  delivery: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', () => ({
  getJson: api.get,
  mutateJson: api.mutate,
  readEnvelopeOrThrow: async (response: Response) => {
    const value = await response.json();
    if (!response.ok) throw new Error(value.error);
    return value.data;
  },
}));
vi.mock('@kontourai/station-sdk/client', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk/client')>()),
  getTurnDelivery: api.delivery,
}));
const previews = vi.hoisted(() => ({ coordinator: true }));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set([
      'context-compaction',
      'project-supervision',
      ...(previews.coordinator ? ['coordinator-session'] : []),
    ]),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://host',
    authorityKey: 'current',
    isCurrent: () => true,
  }),
}));
vi.mock('../hooks/useUnsavedGuard', () => ({
  useUnsavedGuard: () => ({ DiscardModal: () => null }),
}));

import { ContextCompactionControl } from '../components/conversation-stats/ContextCompactionControl';
import { TaskSupervisionPanel } from '../views/task-workspace/TaskSupervisionPanel';
import { useHasTaskHandoff } from '../views/task-workspace/useTaskSupervision';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  previews.coordinator = true;
});
function mount(element: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{element}</QueryClientProvider>,
  );
}
const response = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), { status: 200 });

test('Task refresh and policy controls send current Session/revision and preserve an unknown operation without automatic resend', async () => {
  const view = {
    state: 'ready',
    currentSessionId: 'current-session',
    threshold: 90,
    policyRevision: 7,
    autoEnabled: false,
    contextKind: 'task-state',
  };
  api.get.mockImplementation(async () => response(view));
  api.mutate.mockResolvedValue(response({}));
  mount(
    <ContextCompactionControl
      apiBase="http://host"
      conversationId="conversation"
    />,
  );
  await screen.findByRole('button', { name: 'Refresh Task context' });
  expect(screen.getByText(/No summary model is called/)).toBeTruthy();
  const automatic = screen.getByRole('switch', {
    name: /Compact automatically/,
    checked: false,
  });
  fireEvent.click(automatic);
  expect(automatic.getAttribute('aria-checked')).toBe('true');
  expect(api.mutate).not.toHaveBeenCalled();
  fireEvent.change(
    screen.getByLabelText('Confirmed context threshold (5–90%)'),
    { target: { value: '75' } },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save context policy' }));
  await waitFor(() => expect(api.mutate).toHaveBeenCalledTimes(1));
  expect(api.mutate.mock.calls[0][3]).toEqual({
    threshold: 75,
    autoEnabled: true,
    expectedCurrentSessionId: 'current-session',
    expectedRevision: 7,
  });
  api.mutate.mockRejectedValueOnce(
    new Error('Outcome unknown; check the retained operation.'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh Task context' }));
  await screen.findByText('Try again in a moment.');
  expect(api.mutate).toHaveBeenCalledTimes(2);
  expect(api.mutate.mock.calls[1][3]).toMatchObject({
    expectedSessionId: 'current-session',
    mode: 'manual',
    operationId: expect.any(String),
  });
  expect(
    screen.getByRole('button', { name: 'Check retained outcome' }),
  ).toBeTruthy();
});

test('supervision pause and stop use the displayed generation and retain visible unknown wake outcomes', async () => {
  const intent = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: 'created',
    key: 'key',
    generation: 4,
    state: 'active',
    ownerUserId: 'owner',
    coordinatorConversationId: 'coordinator',
    policy: {
      maxWakes: 3,
      maxNoProgressWakes: 2,
      minIntervalMs: 60000,
      stopAt: Date.now() + 86400000,
    },
    attention: 'Original wake outcome is unconfirmed',
    observation: {
      wait: 'unknown',
      reason: 'Awaiting receipt',
      checkpointRevision: 'checkpoint',
    },
  };
  api.get.mockImplementation(async () =>
    response({
      intent,
      serverNow: Date.now(),
      coordinatorConversationId: 'coordinator',
      wakes: [
        {
          id: 'wake',
          generation: intent.generation,
          createdAt: Date.now(),
          conversationId: 'original-chat',
          state: 'attention',
          reason: 'No resend permitted',
        },
      ],
    }),
  );
  api.mutate.mockImplementation(async () => response({}));
  mount(
    <TaskSupervisionPanel
      projectSlug="alpha"
      taskId="task"
      taskCreatedAt="created"
      projectId="project"
      authority={{
        apiBase: 'http://host',
        authorityKey: 'current',
      }}
    />,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Pause supervision' }),
  );
  await waitFor(() => expect(api.mutate).toHaveBeenCalledTimes(1));
  expect(api.mutate.mock.calls[0][3]).toMatchObject({
    expectedGeneration: 4,
    state: 'paused',
    coordinatorConversationId: 'coordinator',
  });
  const stop = screen.getByRole('button', { name: 'Stop supervision' });
  await waitFor(() => expect(stop).toHaveProperty('disabled', false));
  fireEvent.click(stop);
  await waitFor(() => expect(api.mutate).toHaveBeenCalledTimes(2));
  expect(api.mutate.mock.calls[1][3]).toMatchObject({
    expectedGeneration: 4,
    state: 'cancelled',
  });
  expect(screen.getByText('Original wake outcome is unconfirmed')).toBeTruthy();
  expect(screen.getByText('No resend permitted')).toBeTruthy();
  const history = screen.getByRole('button', { name: 'Limits and activity' });
  expect(history.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('Needs attention: No resend permitted')).toBeNull();
  fireEvent.click(history);
  expect(screen.getByText('Needs attention: No resend permitted')).toBeTruthy();
  fireEvent.click(history);
  expect(screen.queryByText('Needs attention: No resend permitted')).toBeNull();
  expect(api.delivery).not.toHaveBeenCalled();
  api.delivery.mockResolvedValue({ outcome: 'indeterminate' });
  fireEvent.click(
    screen.getByRole('button', { name: 'Check original delivery' }),
  );
  expect(
    await screen.findByText('Station cannot confirm whether the turn started.'),
  ).toBeTruthy();
  expect(api.delivery).toHaveBeenCalledWith(
    'http://host',
    'original-chat',
    'project-supervision:wake',
    expect.objectContaining({
      requestScope: expect.objectContaining({ authorityKey: 'current' }),
    }),
  );
  expect(api.mutate).toHaveBeenCalledTimes(2);
});

test('missing coordinator opens Work chats without enabling supervision', async () => {
  window.history.replaceState(null, '', '/tasks/task?taskView=overview');
  api.get.mockImplementation(async () =>
    response({ intent: null, serverNow: Date.now(), wakes: [] }),
  );
  mount(
    <TaskSupervisionPanel
      projectSlug="alpha"
      taskId="task"
      taskCreatedAt="created"
      projectId="project"
      authority={{ apiBase: 'http://host', authorityKey: 'current' }}
    />,
  );
  const open = await screen.findByRole('button', { name: 'Open work chats' });
  expect(
    screen.getByRole('button', { name: 'Enable supervision' }),
  ).toHaveProperty('disabled', true);
  fireEvent.click(open);
  expect(window.location.search).toContain('taskView=work-chats');
  expect(api.mutate).not.toHaveBeenCalled();
});

test('supervision is not offered while the coordinator-session preview is off', async () => {
  previews.coordinator = false;
  mount(
    <TaskSupervisionPanel
      projectSlug="alpha"
      taskId="task"
      taskCreatedAt="created"
      projectId="project"
      authority={{ apiBase: 'http://host', authorityKey: 'current' }}
    />,
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole('button', { name: /supervision/i })).toBeNull();
  expect(api.get).not.toHaveBeenCalled();
});

function HandoffDetails() {
  const authority = { apiBase: 'http://host', authorityKey: 'current' };
  const saved = useHasTaskHandoff(authority, 'project', 'task', 'created');
  return (
    <>
      <output>{saved ? 'Saved handoff' : 'No handoff'}</output>
      <TaskSupervisionPanel
        projectSlug="alpha"
        taskId="task"
        taskCreatedAt="created"
        projectId="project"
        authority={authority}
      />
    </>
  );
}

const emptyReport = { intent: null, serverNow: 100, wakes: [] };
test.each([
  undefined,
  null,
  {},
  { ...emptyReport, wakes: [null] },
  { ...emptyReport, away: {} },
  {
    ...emptyReport,
    away: { questions: [], decisions: [], working: false, plan: {} },
  },
  { ...emptyReport, intent: { state: 'active', generation: 1 } },
  {
    ...emptyReport,
    intent: {
      state: 'active',
      generation: 1,
      policy: { stopAt: 200, maxWakes: 1 },
      away: {},
    },
  },
])(
  'an incomplete supervision response (%j) offers a safe reload',
  async (data) => {
    api.get
      .mockResolvedValueOnce(response(data))
      .mockResolvedValueOnce(
        response({ intent: null, wakes: [], serverNow: Date.now() }),
      );
    mount(<HandoffDetails />);
    const reload = await screen.findByRole('button', {
      name: 'Reload supervision',
    });
    expect(screen.queryByRole('button', { name: 'Set limits' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Enable supervision' }),
    ).toBeNull();
    fireEvent.click(reload);
    expect(
      await screen.findByRole('button', { name: 'Open work chats' }),
    ).toBeTruthy();
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(api.mutate).not.toHaveBeenCalled();
  },
);

test('Finish while away needs answered questions, confirms explicit limits and retains the report after Stop', async () => {
  const plan = {
    goal: 'Fix checkout',
    requirements: ['Recover when the bank provides no reason.'],
    lead: 'Checkout fix',
    coordinator: 'Release checks',
    revision: 'a'.repeat(64),
  };
  const away = {
    plan,
    decisions: ['Keep the cart.'],
    working: true,
    questions: [],
  };
  const view = {
    serverNow: Date.now(),
    intent: null,
    wakes: [],
    coordinatorConversationId: 'coordinator',
    away,
  };
  const running = {
    generation: 1,
    state: 'active',
    coordinatorConversationId: 'coordinator',
    policy: { maxWakes: 2, stopAt: view.serverNow + 3600_000 },
    away: { ...plan, generation: 1, startedAt: view.serverNow },
  };
  const wakes = [
    { id: 'current', generation: 1, state: 'queued' },
    { id: 'earlier', generation: 0, state: 'queued' },
    { id: 'pending', generation: 1, state: 'pending' },
  ];
  api.get
    .mockResolvedValueOnce(
      response({
        ...view,
        away: {
          ...away,
          questions: ['Keep failed orders?'],
          blocked: 'Answer the open questions in Plan first.',
        },
      }),
    )
    .mockResolvedValueOnce(response(view))
    .mockResolvedValueOnce(response({ ...view, intent: running, wakes }))
    .mockResolvedValueOnce(
      response({
        ...view,
        intent: { ...running, state: 'cancelled', generation: 2 },
        wakes,
      }),
    );
  api.mutate.mockImplementation(async () => response({}));
  const details = mount(<HandoffDetails />);
  expect(await screen.findByText('Keep failed orders?')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Set limits' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Answer questions' }));
  expect(window.location.search).toContain('taskView=plan');
  expect(api.mutate).not.toHaveBeenCalled();
  expect(screen.getByText('No handoff')).toBeTruthy();
  details.unmount();
  mount(<HandoffDetails />);
  const next = await screen.findByRole('button', { name: 'Set limits' });
  await waitFor(() => expect(next).toHaveProperty('disabled', false));
  fireEvent.click(next);
  const start = screen.getByRole('button', { name: 'Start handoff' });
  fireEvent.click(screen.getByRole('button', { name: /Follow up for/ }));
  fireEvent.click(await screen.findByText('1 hour'));
  fireEvent.click(screen.getByRole('button', { name: /Maximum follow-ups/ }));
  fireEvent.click(await screen.findByText('2 follow-ups'));
  expect(api.mutate).not.toHaveBeenCalled();
  fireEvent.click(start);
  const stop = await screen.findByRole('button', { name: 'Stop follow-ups' });
  expect(api.mutate.mock.calls[0][3]).toEqual({
    action: 'start-away',
    revision: plan.revision,
    expectedGeneration: 0,
    hours: 1,
    maxWakes: 2,
  });
  expect(screen.getByText('Saved handoff')).toBeTruthy();
  expect(screen.queryByText(/Verification unconfirmed/)).toBeNull();
  expect(screen.getByText('1 of 2 follow-ups used')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Limits and activity' }));
  expect(screen.getByText('Queued for coordinator')).toBeTruthy();
  expect(screen.getByText('Earlier · Queued for coordinator')).toBeTruthy();
  expect(screen.getByText('Awaiting confirmation')).toBeTruthy();
  await waitFor(() => expect(stop).toHaveProperty('disabled', false));
  fireEvent.click(stop);
  expect(await screen.findByText('Follow-ups stopped')).toBeTruthy();
  expect(screen.getByText('The lead is still working.')).toBeTruthy();
  expect(screen.getByText('1 of 2 follow-ups used')).toBeTruthy();
  expect(api.get).toHaveBeenCalledTimes(4);
  expect(screen.queryByRole('button', { name: 'Start handoff' })).toBeNull();
  expect(api.mutate.mock.calls[1][3]).toEqual({
    action: 'stop-away',
    expectedGeneration: 1,
  });
  expect(screen.queryByRole('button', { name: 'Set limits' })).toBeNull();
  const replace = screen.getByRole('button', { name: 'New handoff' });
  await waitFor(() => expect(replace).toHaveProperty('disabled', false));
  fireEvent.click(replace);
  expect(
    screen.queryByRole('region', { name: 'While you were away' }),
  ).toBeNull();
  expect(screen.getByRole('button', { name: 'Set limits' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back to report' }));
  expect(screen.getByText('Follow-ups stopped')).toBeTruthy();
  expect(api.mutate).toHaveBeenCalledTimes(2);
});

test.each([
  { stopAt: 99, maxWakes: 2, reason: 'Time limit reached' },
  { stopAt: 200, maxWakes: 1, reason: 'Follow-up limit reached' },
])(
  'a failed handoff read can recover and show $reason without sending anything',
  async ({ stopAt, maxWakes, reason }) => {
    const plan = {
      revision: 'current',
      goal: 'Finish checkout',
      requirements: ['Keep the cart'],
      lead: 'Lead',
      coordinator: 'Coordinator',
    };
    const away = { questions: [], decisions: [], working: true };
    api.get
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Read failed' }), { status: 503 }),
      )
      .mockResolvedValueOnce(
        response({
          serverNow: 100,
          intent: null,
          wakes: [],
          coordinatorConversationId: 'coordinator',
          away: {
            ...away,
            blocked: 'Reload the saved plan before handing off.',
          },
        }),
      )
      .mockResolvedValueOnce(
        response({
          serverNow: 100,
          intent: {
            generation: 1,
            state: 'active',
            policy: { stopAt, maxWakes },
            away: { ...plan, startedAt: 1, generation: 1 },
          },
          wakes: [{ id: 'queued', generation: 1, state: 'queued' }],
          away: { ...away, plan },
        }),
      );
    mount(
      <TaskSupervisionPanel
        projectSlug="alpha"
        taskId="task"
        taskCreatedAt="created"
        projectId="project"
        authority={{ apiBase: 'http://host', authorityKey: 'current' }}
      />,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Reload supervision' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Reload plan' }));
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(screen.getByText('The lead is still working.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'End handoff' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Stop follow-ups' }),
    ).toBeNull();
    expect(api.mutate).not.toHaveBeenCalled();
  },
);
