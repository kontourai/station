import { AUTHORITY_OBSERVATION_SCHEMA_VERSION } from '@kontourai/station-contracts/authority-observation';
import { RESTART_INTERRUPTION_SENTENCES } from '@kontourai/station-contracts/session-attention';
/**
 * @vitest-environment jsdom
 *
 * One automation's own page (first-release automations-inbox-03, -05, -07):
 * When, What it does, Runs with their way into the chat, Who runs it and the
 * two real limits; the notice and its one step when Station paused it; and
 * the delete confirmation that offers Pause instead.
 */

import { AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE } from '@kontourai/station-contracts/managed-model-binding';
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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import refusals from '../../../packages/shared/src/__tests__/fixtures/automation-take-over.json';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';

const state = vi.hoisted(() => ({
  jobs: [] as Array<Record<string, unknown>>,
  runs: [] as Array<Record<string, unknown>>,
  jobsError: false,
  loginAnswers: undefined as { login: string; decision: string }[] | undefined,
  running: false,
  preview: undefined as string[] | undefined,
  agents: [] as Array<Record<string, unknown>>,
  scope: null as { apiBase: string; authorityKey: string } | null,
  fetched: true,
  accounts: undefined as unknown,
  signIn: undefined as unknown,
  readFailed: false,
  maySetUp: undefined as boolean | undefined,
  mayTakeOver: undefined as boolean | undefined,
  /** Whether this Station runs automations in chats. */
  chats: true as boolean | null | undefined,
  chatsLoading: false,
  /** The Agent of the chat an automation answers in. */
  chatAgent: undefined as string | undefined,
  chatName: undefined as string | undefined,
  /** The chats that ask this person something. */
  waiting: new Set<string>() as ReadonlySet<string>,
}));
const run = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const toggle = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const remove = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const edit = vi.hoisted(() => ({
  mutate: vi.fn(),
  reset: vi.fn(),
  isPending: false,
  error: null as Error | null,
}));
const fetchOutput = vi.hoisted(() => ({
  mutate: vi.fn(),
  mutateAsync: vi.fn(),
  isPending: false,
}));
const startup = vi.hoisted(() => ({
  active: false,
  listeners: new Set<() => void>(),
}));
const providers = vi.hoisted(() => ({
  /** What the Station says the built-in provider can do. */
  capabilities: ['request-key-replay'] as string[],
  /** How long the Station says it answers a run key with its run. */
  requestKeyReplayMs: (7 * 24 * 60 * 60 * 1000) as number | undefined,
}));
const resolveMonitor = vi.hoisted(() => vi.fn());
const refetchJobs = vi.hoisted(() => vi.fn());
const refetchRuns = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
const openConversation = vi.hoisted(() => vi.fn());

vi.mock('../lib/startup-presentation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/startup-presentation')>()),
  initialStartupIsActive: () => startup.active,
  afterInitialStartup: (listener: () => void) => {
    startup.listeners.add(listener);
    return () => startup.listeners.delete(listener);
  },
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => state.scope,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  usePairedDeviceInventoryQuery: () => ({
    data: { devices: [], loginAnswers: state.loginAnswers },
  }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({
    data: state.accounts,
    isError: state.readFailed,
  }),
}));
vi.mock('@kontourai/station-sdk/engine-sign-in', () => ({
  useEngineSignInQuery: () => ({
    data: state.signIn,
    isError: state.readFailed,
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => state.agents }));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [{ id: 'project-1', slug: 'notes', name: 'Notes API' }],
  }),
}));
vi.mock('../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/NavigationContext')>()),
  useNavigationActions: () => ({ navigate }),
  useNavigation: () => ({ navigate, updateParams: vi.fn() }),
  useNavigationOptional: () => ({ navigate }),
}));
vi.mock('../contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('../contexts/open-chats-store', () => ({
  openChatsStore: { openConversation },
}));
vi.mock('../hooks/useAutomationChat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useAutomationChat')>()),
  useAutomationChat: (conversationId: string | undefined) => ({
    slug: conversationId ? state.chatAgent : undefined,
    title: conversationId ? state.chatName : undefined,
    pending: false,
  }),
}));
vi.mock('../hooks/useWaitingChats', () => ({
  useWaitingChats: (_scope: unknown, enabled: boolean) =>
    enabled ? state.waiting : new Set(),
}));
vi.mock('../hooks/useScheduler', async () => ({
  useSchedulerJobs: () => ({
    data: state.jobs,
    isLoading: false,
    isError: state.jobsError,
    isFetching: false,
    refetch: refetchJobs,
  }),
  useRunsQuery: () => ({
    data: state.runs,
    isLoading: false,
    isPending: false,
    isError: false,
    error: null,
    errorUpdatedAt: 0,
    fetchStatus: 'idle',
    isFetchedAfterMount: state.fetched,
    refetch: refetchRuns,
  }),
  usePreviewSchedule: () => ({ data: state.preview }),
  useSchedulerEvents: () => ({
    isRunning: () => state.running,
    markErrorShown: vi.fn(),
    getMissedCount: () => 0,
  }),
  useSchedulerProviders: () => ({
    data: [
      {
        id: 'built-in',
        capabilities: providers.capabilities,
        ...(providers.requestKeyReplayMs === undefined
          ? {}
          : { requestKeyReplayMs: providers.requestKeyReplayMs }),
      },
    ],
  }),
  useSchedulerStatus: () => ({
    data:
      state.maySetUp === undefined
        ? undefined
        : { maySetUp: state.maySetUp, mayTakeOver: state.mayTakeOver },
  }),
  useTakeOverJob: (await import('@kontourai/station-sdk')).useTakeOverJob,
  useRunJob: () => run,
  useToggleJob: () => toggle,
  useDeleteJob: () => remove,
  useEditJob: () => edit,
  useScheduledConversationTargetCapability: () => ({
    data: state.chats,
    isLoading: state.chatsLoading,
  }),
  useFetchRunOutputRef: () => fetchOutput,
  useRestartJobMonitor: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useResolveIndeterminateJobMonitor: () => ({
    mutate: resolveMonitor,
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

import {
  _setApiBase,
  SchedulerRunFailedError,
  StationHttpError,
} from '@kontourai/station-sdk';
import { navigationStore } from '../contexts/navigation-store';
import { noteLocationCommitted } from '../lib/page-presses';
import { AutomationPage } from '../views/schedule/AutomationPage';
import { AutomationStatusPill } from '../views/schedule/AutomationStatusPill';

const NOW = Date.parse('2026-11-21T12:00:00.000Z');

function job(overrides: Record<string, unknown> = {}) {
  return {
    name: 'digest',
    displayName: 'Daily repo digest',
    provider: 'built-in',
    enabled: true,
    prompt: 'Summarize what changed since the last run.',
    agent: 'helper',
    schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'America/Denver' },
    target: { kind: 'dedicated', agent: 'helper', conversationId: 'chat-1' },
    createdAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function logRun(
  id: string,
  startedAt: string,
  overrides: Record<string, unknown> = {},
  metadata: Record<string, unknown> = {},
) {
  return {
    runId: `schedule:built-in:digest:${id}`,
    providerId: 'built-in',
    source: 'schedule',
    sourceId: 'digest',
    status: 'completed',
    startedAt,
    updatedAt: startedAt,
    retryEligible: false,
    attempt: 1,
    metadata: {
      job: 'digest',
      durationSecs: 120,
      legacyLogId: `${id}-1`,
      runTarget: {
        kind: 'dedicated',
        agent: 'helper',
        conversationId: 'chat-1',
      },
      ...metadata,
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  window.history.replaceState({}, '', '/automations/digest');
  noteLocationCommitted();
  state.jobs = [job()];
  state.runs = [];
  state.jobsError = false;
  state.loginAnswers = undefined;
  state.running = false;
  state.scope = null;
  state.fetched = true;
  state.accounts = undefined;
  state.signIn = undefined;
  state.readFailed = false;
  state.chats = true;
  state.chatsLoading = false;
  state.chatAgent = undefined;
  state.chatName = undefined;
  state.waiting = new Set();
  edit.error = null;
  edit.mutate.mockReset();
  startup.active = false;
  startup.listeners.clear();
  state.preview = [
    '2026-11-23T15:00:00.000Z',
    '2026-11-24T15:00:00.000Z',
    '2026-11-25T15:00:00.000Z',
    '2026-11-26T15:00:00.000Z',
    '2026-11-27T15:00:00.000Z',
    '2026-11-30T15:00:00.000Z',
  ];
  state.agents = [
    {
      slug: 'helper',
      name: 'Release helper',
      engineDisplayName: 'Example Engine',
      model: 'large',
    },
  ];
  window.history.replaceState({}, '', '/automations/digest');
  for (const mutation of [run, toggle, remove]) {
    mutation.mutate.mockReset();
    mutation.isPending = false;
  }
  navigate.mockReset();
  refetchJobs.mockReset();
  providers.capabilities = ['request-key-replay'];
  providers.requestKeyReplayMs = 7 * 24 * 60 * 60 * 1000;
  refetchRuns.mockReset();
  toast.showToast.mockReset();
  openConversation.mockReset().mockResolvedValue(true);
  fetchOutput.mutateAsync.mockReset();
});

describe('what the page says about the automation', () => {
  afterEach(() => vi.unstubAllEnvs());

  test('one that answers in a chat names that chat and its Agent, not one stored beside it', () => {
    state.agents = [
      { slug: 'helper', name: 'Helper' },
      { slug: 'release-notes', name: 'Release notes' },
    ];
    state.jobs = [
      job({ target: { kind: 'conversation', conversationId: 'chat-9' } }),
    ];
    const { rerender } = render(<AutomationPage name="digest" />);
    expect(screen.getByText("The chat's agent")).toBeTruthy();
    expect(screen.getByText('A chat')).toBeTruthy();
    state.chatAgent = 'release-notes';
    state.chatName = 'Notes for 2.4';
    state.agents = [...state.agents];
    rerender(<AutomationPage name="digest" key="again" />);
    expect(screen.getByText('Release notes')).toBeTruthy();
    expect(screen.queryByText('Helper')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Open “Notes for 2.4”' }),
    );
    expect(openConversation).toHaveBeenCalledWith('chat-9', undefined, {
      revealDock: true,
    });
  });

  test('a held Project keeps its rule without a forecast or an enabled Run now', () => {
    state.jobs = [
      job({
        target: undefined,
        projectId: 'retired',
        projectHold: 'unavailable',
      }),
    ];
    render(<AutomationPage name="digest" />);
    expect(screen.getByText(/^Weekdays at/)).toBeTruthy();
    expect(screen.getByText('Project unavailable')).toBeTruthy();
    expect(screen.queryByText(/^Next:/)).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test('says when, the next three runs, the prompt verbatim and who runs it', () => {
    vi.stubEnv('TZ', 'UTC');
    render(<AutomationPage name="digest" />);
    expect(screen.getByText('Weekdays at 8:00 AM, Denver time')).toBeTruthy();
    expect(screen.getByText(/^Next:/).textContent?.split(' · ')).toHaveLength(
      3,
    );
    expect(
      screen.getByText('Summarize what changed since the last run.'),
    ).toBeTruthy();
    const who = within(
      screen.getByRole('heading', { name: 'Who runs it' }).closest('section')!,
    );
    expect(who.getByText('Release helper')).toBeTruthy();
    expect(who.getByText('Example Engine · Large')).toBeTruthy();
    expect(who.getByText('Its own chat')).toBeTruthy();
    expect(who.getByText('Asks first, like any chat')).toBeTruthy();
  });

  test('states the two limits from the scheduler policy', () => {
    render(<AutomationPage name="digest" />);
    expect(
      screen.getByText("Pauses itself after 5 runs in a row that didn't work."),
    ).toBeTruthy();
    expect(
      screen.getByText('Skips a run that would start more than 6 hours late.'),
    ).toBeTruthy();
  });

  test('a job that runs no chat states only the limit that applies to it', () => {
    state.jobs = [job({ target: undefined })];
    render(<AutomationPage name="digest" />);
    expect(screen.getByText('An output file')).toBeTruthy();
    expect(screen.queryByText(/Asks first/)).toBeNull();
    expect(screen.queryByText(/6 hours late/)).toBeNull();
  });

  test('says an automation is not there rather than showing a blank page', () => {
    state.jobs = [];
    render(<AutomationPage name="gone" />);
    expect(screen.getByText("That automation isn't here")).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to Automations' }),
    );
    expect(navigate).toHaveBeenCalledWith('/automations');
  });
});

describe('one that won’t run', () => {
  const held = (overrides: Record<string, unknown> = {}) =>
    job({
      wontRun: 'another-person',
      nextRun: undefined,
      unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-1' },
      ...overrides,
    });
  beforeEach(() => {
    Object.assign(state, refusals.ownerPermissions);
    _setApiBase('https://station.example.test');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    _setApiBase('');
  });
  function showHeld(overrides: Record<string, unknown> = {}) {
    state.jobs = [held(overrides)];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AutomationPage name="digest" />
      </QueryClientProvider>,
    );
  }
  const off = (name: string) =>
    (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;

  const login = 'bob@example.test';
  const createdBy = { userId: `human:tailscale-serve:${login}` };

  test.each([true, false])(
    'an unanswered sign-in replaces take-over with the question only where it can be answered (%s)',
    (canAnswer) => {
      state.scope = { apiBase: '', authorityKey: 'owner' };
      if (canAnswer) state.loginAnswers = [{ login, decision: 'open' }];
      showHeld({ wontRun: 'no-creator', createdBy });
      const why = within(
        screen.getByLabelText("Why this automation won't run"),
      );
      expect(
        why.getByText(
          canAnswer
            ? 'It was made under bob@example.test. Answer whose sign-in that is first.'
            : 'It was made under bob@example.test. Answer whose sign-in that is on Station’s computer first.',
        ),
      ).toBeTruthy();
      expect(why.queryByRole('button', { name: 'Take over' })).toBeNull();
      if (canAnswer) {
        fireEvent.click(
          why.getByRole('button', {
            name: 'Manage Station › Devices with access',
          }),
        );
        expect(navigate).toHaveBeenCalledWith('/station/devices', {
          section: 'tailscale-sign-ins',
        });
      } else expect(why.queryByRole('button')).toBeNull();
    },
  );

  test.each([
    { wontRun: 'no-creator', createdBy: undefined },
    { wontRun: 'another-person', createdBy },
  ])('take-over stays available for $wontRun without an open login', (job) => {
    showHeld(job);
    expect(screen.getByRole('button', { name: 'Take over' })).toBeTruthy();
  });

  test('the owner reads why, and takes it over there', async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ success: true }));
    vi.stubGlobal('fetch', request);
    showHeld();
    const why = screen.getByLabelText("Why this automation won't run");
    expect(why.textContent).toContain(
      'Somebody else set this up, and an agent answers only you.',
    );
    // What it does stands on the same page.
    expect(
      screen.getByText('Summarize what changed since the last run.'),
    ).toBeTruthy();
    expect(off('Run now')).toBe(true);
    expect(off('Pause')).toBe(false);
    fireEvent.click(within(why).getByRole('button', { name: 'Take over' }));
    const ask = within(screen.getByRole('dialog'));
    expect(
      ask.getByText(/It runs at its next time\. It doesn't write in somebody/),
    ).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(ask.getByRole('button', { name: 'Take over' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(request).toHaveBeenCalledWith(
      'https://station.example.test/scheduler/jobs/digest/take-over',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ jobId: 'job-1' }),
      }),
    );
  });

  const denied =
    'Take it over on the computer Station runs on, or on a phone of yours with full access.';
  test.each([
    ['automation_running', 'It’s running. Take it over when it’s done.'],
    [
      'automation_agent_unknown',
      'Station can’t tell which agent answers in its chat. Create it again as your own.',
    ],
    ['automation_owner_only', denied],
    ['insufficient_scope', denied],
    ['station_owner_only', denied],
  ] as const)(
    'a take-over refused with %s stays open and says why at the control',
    async (code, says) => {
      const { body, status } = refusals[code];
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(Response.json(body, { status })),
      );
      showHeld();
      fireEvent.click(screen.getByRole('button', { name: 'Take over' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Take over' }),
      );
      await waitFor(() =>
        expect(
          !dialog.isConnected ||
            within(dialog).queryByRole('status')?.textContent,
        ).toBeTruthy(),
      );
      expect(screen.queryByRole('dialog')).toBe(dialog);
      expect(within(dialog).getByRole('status').textContent).toBe(says);
    },
  );

  test.each([
    refusals.limitedPermissions,
    { ...refusals.limitedPermissions, mayTakeOver: undefined },
  ])(
    'an owner can set up jobs but sees where to take over when permission is $mayTakeOver',
    (permissions) => {
      Object.assign(state, permissions);
      showHeld();
      expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
      expect(
        screen.getByLabelText("Why this automation won't run").textContent,
      ).toContain(denied);
    },
  );

  test('take-over directions wait for scheduler status', () => {
    state.maySetUp = undefined;
    state.mayTakeOver = undefined;
    showHeld();
    expect(
      screen.getByLabelText("Why this automation won't run").textContent,
    ).not.toContain(denied);
    expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
  });

  test('somebody else reads why, without a button that would be refused', () => {
    state.maySetUp = false;
    state.mayTakeOver = false;
    showHeld();
    expect(
      screen.getByLabelText("Why this automation won't run").textContent,
    ).toContain("An agent answers only this Station's owner");
    expect(
      screen.getByLabelText("Why this automation won't run").textContent,
    ).not.toContain(denied);
    expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
  });

  test.each([
    ['alone', 'Recorded as yours, because you were alone on this Station.'],
    ['taken-over', 'You took this over.'],
  ])('its history says how it became the owner’s: %s', (how, says) => {
    state.jobs = [job({ ownerSince: { at: '2026-11-20T12:00:00.000Z', how } })];
    render(<AutomationPage name="digest" />);
    expect(screen.getByText(new RegExp(`Nov 20.* · ${says}`))).toBeTruthy();
  });

  test('one that runs says nothing of it', () => {
    state.jobs = [job()];
    render(<AutomationPage name="digest" />);
    expect(screen.queryByLabelText("Why this automation won't run")).toBeNull();
    expect(off('Run now')).toBe(false);
  });
});

describe('Monitor accounting', () => {
  function showMonitor(monitorState?: Record<string, unknown>) {
    state.jobs = [
      job({
        target: undefined,
        monitor: {
          kind: 'github-pull-request',
          objective: 'review-ready',
          target: 'https://github.com/example/repository/pull/1',
          projectId: 'project-1',
          agentId: 'reviewer',
          budget: { maxTokens: 40000 },
        },
        monitorState,
      }),
    ];
    render(<AutomationPage name="digest" />);
    return within(screen.getByRole('region', { name: 'Monitor' }));
  }

  test.each([false, true])(
    'opens the monitor Task with canonical navigation only for a plain click (metaKey=%s)',
    (metaKey) => {
      const monitor = showMonitor({ triggeredTaskId: 'task with space' });
      const link = monitor.getByRole('link', { name: 'task with space' });
      expect(link.getAttribute('href')).toBe('/tasks/task%20with%20space');
      fireEvent.click(link, { metaKey });
      if (metaKey) expect(navigate).not.toHaveBeenCalled();
      else
        expect(navigate).toHaveBeenCalledExactlyOnceWith(
          '/tasks/task%20with%20space',
        );
    },
  );

  test('a monitor missing usage keeps its recovery action even without retained runs', () => {
    const monitor = showMonitor({ usageKnown: false, triggerId: 'trigger-1' });
    expect(screen.getByText('A review Task in Notes API')).toBeTruthy();
    expect(screen.getByText('reviewer')).toBeTruthy();
    expect(monitor.getByRole('status').textContent).toContain(
      'the monitor is paused',
    );
    expect(
      monitor.getByRole('button', { name: 'Resolve from Task evidence' }),
    ).toBeTruthy();
    expect(
      monitor.queryByRole('button', { name: 'Restart monitor' }),
    ).toBeNull();
  });

  test('a limit stop with known usage offers resolution, not restart, until it clears', () => {
    const reported = {
      lastOutcome: 'terminal',
      triggerId: 'trigger-1',
      usageKnown: true,
      completedTurns: 1,
      consumedTokens: 12345,
      consumedRuntimeMs: 750,
    };
    const actions = (monitor: ReturnType<typeof showMonitor>) =>
      monitor
        .getAllByRole('button')
        .map((button) => button.textContent)
        .filter((label) => label !== 'Probe details');
    const totals = (monitor: ReturnType<typeof showMonitor>) =>
      ['Turns', 'Tokens', 'Run time'].map(
        (label) => monitor.getByText(label).nextElementSibling?.textContent,
      );
    const known = [
      '1',
      `${(12345).toLocaleString()} of ${(40000).toLocaleString()}`,
      '750 ms',
    ];

    const waiting = showMonitor({ ...reported, needsResolution: true });
    expect(totals(waiting)).toEqual(known);
    expect(waiting.getByRole('status').textContent).toBe(
      'Station couldn’t confirm how this Task ended, so the monitor is paused. Resolve it from Task evidence to continue.',
    );
    expect(actions(waiting)).toEqual(['Resolve from Task evidence']);
    fireEvent.click(
      waiting.getByRole('button', { name: 'Resolve from Task evidence' }),
    );
    expect(resolveMonitor).toHaveBeenCalledExactlyOnceWith({
      target: 'digest',
      triggerId: 'trigger-1',
    });

    cleanup();
    const resolved = showMonitor(reported);
    expect(totals(resolved)).toEqual(known);
    expect(actions(resolved)).toEqual(['Restart monitor']);
  });

  test.each([
    ['absent', undefined],
    ['unconfirmed', { consumedTokens: 0 }],
    [
      'incomplete',
      {
        usageKnown: false,
        completedTurns: 2,
        consumedTokens: 0,
        consumedRuntimeMs: 750,
      },
    ],
  ] as const)(
    'keeps %s usage distinct from zero and the configured limit',
    (_, report) => {
      state.runs = [logRun('r1', '2026-11-20T15:00:00.000Z')];
      const monitor = showMonitor(report);
      expect(monitor.getByText('Usage').nextElementSibling?.textContent).toBe(
        'Not reported',
      );
      expect(monitor.getByText('Budget').nextElementSibling?.textContent).toBe(
        `${(40000).toLocaleString()} tokens`,
      );
      expect(monitor.queryByText('Turns')).toBeNull();
      expect(monitor.queryByText('Run time')).toBeNull();
    },
  );

  test('reports measured zero and keeps an absent run time unknown', () => {
    const monitor = showMonitor({
      usageKnown: true,
      completedTurns: 0,
      consumedTokens: 12345,
    });
    expect(monitor.getByText('Turns').nextElementSibling?.textContent).toBe(
      '0',
    );
    expect(monitor.getByText('Tokens').nextElementSibling?.textContent).toBe(
      `${(12345).toLocaleString()} of ${(40000).toLocaleString()}`,
    );
    expect(monitor.getByText('Run time').nextElementSibling?.textContent).toBe(
      'Not reported',
    );
  });
});

describe('Runs', () => {
  function sixteenAndFailures() {
    const rows = [
      logRun('r1', '2026-11-20T15:00:00.000Z'),
      logRun('r2', '2026-11-19T15:00:00.000Z', {
        status: 'failed',
        failureMessage: 'Codex isn’t signed in',
      }),
      logRun(
        'r3',
        '2026-11-18T15:00:00.000Z',
        {
          status: 'failed',
          failureMessage:
            'Missed: Station was not running when this was due (420 minutes late), so it did not run late.',
        },
        { skipped: 'late', runTarget: undefined },
      ),
      logRun('r4', '2026-11-17T15:00:00.000Z', {
        status: 'failed',
        failureMessage: 'Invocation outcome is indeterminate.',
        metadata: {
          legacyLogId: 'r4-1',
          schedulerState: 'indeterminate',
          runTarget: {
            kind: 'dedicated',
            agent: 'helper',
            conversationId: 'chat-1',
          },
        },
      }),
    ];
    state.runs = rows;
  }

  test('a run that started late says when it was due; one on time or by hand does not', () => {
    const due = { scheduledFor: '2026-11-20T09:00:00.000Z' };
    state.runs = [
      logRun('late', '2026-11-20T11:30:00.000Z', {}, due),
      logRun('ontime', '2026-11-20T09:00:40.000Z', {}, due),
      logRun(
        'byhand',
        '2026-11-20T12:00:00.000Z',
        {},
        {
          ...due,
          manual: true,
        },
      ),
    ];
    render(<AutomationPage name="digest" />);
    const said = screen
      .getAllByText(/^Was due /)
      .map((line) =>
        line.closest('[data-run-id]')?.getAttribute('data-run-id'),
      );
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('late');
  });

  test.each([
    ['chat-waiting', 'Its chat was waiting for an answer.'],
    ['chat-busy', 'Its chat was still busy.'],
  ])(
    'a run taken out of the queue (%s) says so and is no failure',
    async (skipped, words) => {
      sixteenAndFailures();
      state.runs = [
        logRun(
          'r1',
          '2026-11-20T15:00:00.000Z',
          { status: 'failed', failureMessage: 'Skipped: a longer record.' },
          {
            skipped,
            runTarget: { kind: 'conversation', conversationId: 'earlier-chat' },
          },
        ),
      ];
      render(<AutomationPage name="digest" />);
      const [row] = within(
        screen.getByRole('list', { name: 'Runs' }),
      ).getAllByRole('listitem');
      expect(
        row!.querySelector('.automation-page__run-what')!.textContent,
      ).toBe(`Skipped${words}`);
      fireEvent.click(within(row!).getByRole('button', { name: /open chat/i }));
      await waitFor(() =>
        expect(openConversation).toHaveBeenCalledWith(
          'earlier-chat',
          undefined,
          { revealDock: true },
        ),
      );
    },
  );

  test.each([
    ['waiting', RESTART_INTERRUPTION_SENTENCES.waiting],
    ['working', RESTART_INTERRUPTION_SENTENCES.working],
  ])(
    'a run a restart cut off while it was %s says so and leads to its chat',
    (interrupted, words) => {
      sixteenAndFailures();
      state.runs = [
        logRun(
          'r1',
          '2026-11-20T15:00:00.000Z',
          { status: 'failed', failureMessage: words },
          { schedulerState: 'indeterminate', interrupted },
        ),
      ];
      render(<AutomationPage name="digest" />);
      const [row] = within(
        screen.getByRole('list', { name: 'Runs' }),
      ).getAllByRole('listitem');
      expect(
        row!.querySelector('.automation-page__run-what')!.textContent,
      ).toBe(`Interrupted${words}`);
      expect(
        within(row!).getByRole('button', { name: /Open in chat|open in chat/ }),
      ).toBeTruthy();
      expect(row!.textContent).not.toMatch(/Failed|Outcome unknown/);
    },
  );

  test('shows each outcome in words, with the reason on one line, and says why a run was skipped', () => {
    sixteenAndFailures();
    render(<AutomationPage name="digest" />);
    const log = within(screen.getByRole('list', { name: 'Runs' }));
    const items = log.getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(within(items[0]!).getByText('Worked')).toBeTruthy();
    expect(within(items[1]!).getByText('Failed')).toBeTruthy();
    expect(within(items[1]!).getByText('Codex isn’t signed in')).toBeTruthy();
    // Station records the lateness, not its cause: it does not say it was off.
    expect(items[2]!.textContent).toContain('It was more than 6 hours late.');
    expect(items[2]!.textContent).not.toMatch(/was off/i);
    // The reason is its own muted line, with no colon after the outcome, and
    // a routine skip wears the strip's muted cell, not the warning mark.
    expect(
      within(items[2]!).getByText('It was more than 6 hours late.').className,
    ).toContain('automation-page__muted');
    expect(
      items[2]!.querySelector('.automation-page__run-what')!.textContent,
    ).toBe('SkippedIt was more than 6 hours late.');
    expect(
      items[2]!.querySelector('.automations-strip__cell--skipped'),
    ).toBeTruthy();
    expect(items[2]!.querySelector('svg')).toBeNull();
    expect(items[3]!.querySelector('svg')).toBeTruthy();
    // The length and the link are one group, so they never part. A
    // skipped run took no time, and one without a recorded length says none.
    expect(
      items.map(
        (item) =>
          item.querySelector(
            '.automation-page__run-end .automation-page__run-length',
          ) !== null,
      ),
    ).toEqual([true, true, false, false]);
    expect(
      items[0]!.querySelector('.automation-page__run-end button'),
    ).toBeTruthy();
    // Not known to have failed: says so instead of calling it failed.
    expect(within(items[3]!).getByText('Outcome unknown')).toBeTruthy();
    expect(within(items[3]!).queryByText('Failed')).toBeNull();
    expect(
      screen.getByRole('img', { name: '1 of the last 4 worked' }),
    ).toBeTruthy();
  });

  test('a busy run without its own chat never borrows the current target', () => {
    state.runs = [
      logRun(
        'old',
        '2026-11-20T15:00:00.000Z',
        { status: 'failed' },
        { skipped: 'chat-busy', runTarget: undefined },
      ),
    ];
    render(<AutomationPage name="digest" />);
    const row = screen.getByText('Its chat was still busy.').closest('li')!;
    expect(within(row).queryByRole('button')).toBeNull();
  });

  test('a late skip has nowhere to open, and the others open their chat', async () => {
    sixteenAndFailures();
    render(<AutomationPage name="digest" />);
    const items = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem');
    expect(within(items[2]!).queryByRole('button')).toBeNull();
    fireEvent.click(
      within(items[0]!).getByRole('button', { name: /open in chat/i }),
    );
    await waitFor(() =>
      expect(openConversation).toHaveBeenCalledWith('chat-1', undefined, {
        revealDock: true,
      }),
    );
  });

  test('says a chat that could not be opened', async () => {
    sixteenAndFailures();
    openConversation.mockResolvedValue(false);
    render(<AutomationPage name="digest" />);
    const first = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem')[0]!;
    fireEvent.click(
      within(first).getByRole('button', { name: /open in chat/i }),
    );
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Chat could not be opened.',
      ),
    );
  });

  test('a run that retried is one run, decided by its newest attempt', () => {
    state.runs = [
      logRun('r1', '2026-11-20T15:00:00.000Z', {
        status: 'failed',
        attempt: 1,
        failureMessage: 'first try',
      }),
      logRun(
        'r1',
        '2026-11-20T15:01:00.000Z',
        { status: 'completed', attempt: 2 },
        { legacyLogId: 'r1-2' },
      ),
    ];
    render(<AutomationPage name="digest" />);
    const items = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0]!).getByText('Worked')).toBeTruthy();
  });

  test('a project automation links a run that worked to the Task it started', async () => {
    state.jobs = [job({ target: undefined, projectId: 'project-1' })];
    state.runs = [
      logRun(
        'r1',
        '2026-11-20T15:00:00.000Z',
        {
          outputRef: {
            source: 'schedule',
            providerId: 'built-in',
            runId: 'x',
            artifactId: 'r1-1',
            kind: 'output',
          },
        },
        { runTarget: undefined },
      ),
      logRun(
        'r2',
        '2026-11-19T15:00:00.000Z',
        {
          status: 'failed',
          failureMessage: 'The run’s Task did not start',
          // A failed run records its error as its output, so it has one too.
          outputRef: {
            source: 'schedule',
            providerId: 'built-in',
            runId: 'y',
            artifactId: 'r2-1',
            kind: 'output',
          },
        },
        { runTarget: undefined },
      ),
    ];
    fetchOutput.mutateAsync.mockResolvedValue({
      content: JSON.stringify({ taskId: 'task/one', conversationId: 'c' }),
    });
    render(<AutomationPage name="digest" />);
    expect(screen.getByText('A new task in Notes API')).toBeTruthy();
    const items = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem');
    expect(within(items[1]!).queryByRole('button')).toBeNull();
    fireEvent.click(
      within(items[0]!).getByRole('button', { name: /open task/i }),
    );
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('/tasks/task%2Fone'),
    );
  });
});

describe('opening the Task a project run started', () => {
  const workedRun = () => [
    logRun(
      'r1',
      '2026-11-20T15:00:00.000Z',
      {
        outputRef: {
          source: 'schedule',
          providerId: 'built-in',
          runId: 'x',
          artifactId: 'r1-1',
          kind: 'output',
        },
      },
      { runTarget: undefined },
    ),
  ];
  const openTask = async () => {
    state.jobs = [job({ target: undefined, projectId: 'project-1' })];
    state.runs = workedRun();
    render(<AutomationPage name="digest" />);
    const item = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem')[0]!;
    fireEvent.click(within(item).getByRole('button', { name: /open task/i }));
  };

  test('a read that failed says it could not load, not that no Task was recorded', async () => {
    fetchOutput.mutateAsync.mockRejectedValue(new Error('Runs API error: 503'));
    await openTask();
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        "Couldn't load that run's output",
      ),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  test('a read that answered with no Task says no Task was recorded', async () => {
    fetchOutput.mutateAsync.mockResolvedValue({ content: '{}' });
    await openTask();
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('No Task recorded'),
    );
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('one list of runs, wherever they went', () => {
  const at = (hour: number) =>
    `2026-11-20T${String(hour).padStart(2, '0')}:00:00.000Z`;
  const output = (id: string) => ({
    outputRef: {
      source: 'schedule',
      providerId: 'built-in',
      runId: 'x',
      artifactId: `${id}-1`,
      kind: 'output',
    },
  });

  test('after a move the older runs keep their output beside the new ones in the chat', async () => {
    state.runs = [
      logRun('old', at(8), output('old'), { runTarget: undefined }),
      logRun(
        'failed',
        at(9),
        { ...output('failed'), status: 'failed', failureMessage: 'No reply' },
        { runTarget: undefined },
      ),
      logRun('new', at(10)),
    ];
    fetchOutput.mutateAsync.mockResolvedValue({ content: 'Three merged.' });
    render(<AutomationPage name="digest" />);
    const rows = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem');
    expect(
      within(rows[0]!).getByRole('button', { name: /open in chat/i }),
    ).toBeTruthy();
    // It says why it failed right there; its output would only repeat that.
    expect(rows[1]!.textContent).toContain('No reply');
    expect(within(rows[1]!).queryByRole('button')).toBeNull();
    fireEvent.click(within(rows[2]!).getByRole('button', { name: /output/i }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.textContent).toContain('Three merged.'));
  });

  test('a run whose chat asks something says so, and leads to that chat', () => {
    // It was going before the page was opened, so no event told of it.
    state.runs = [
      logRun('now', at(11), { status: 'running' }),
      logRun('before', at(10)),
    ];
    const { rerender } = render(<AutomationPage name="digest" />);
    expect(screen.queryByText('Waiting for you')).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    state.waiting = new Set(['chat-1']);
    rerender(<AutomationPage name="digest" />);
    const rows = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem');
    expect(within(rows[0]!).getByText('Waiting for you')).toBeTruthy();
    // A run that ended in the same chat isn't the one waiting.
    expect(within(rows[1]!).getByText('Worked')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run now' })).toBeNull();
    for (const way of [
      within(rows[0]!).getByRole('button', { name: /answer in chat/i }),
      screen.getByRole('button', { name: 'Answer in chat' }),
    ]) {
      openConversation.mockClear();
      fireEvent.click(way);
      expect(openConversation).toHaveBeenCalledWith('chat-1', undefined, {
        revealDock: true,
      });
    }
  });
});

describe('the log and the strip', () => {
  const day = (n: number) =>
    `2026-11-${String(n).padStart(2, '0')}T15:00:00.000Z`;
  const manyRuns = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      logRun(`m${index}`, day(index + 1)),
    );

  test('shows the five newest runs and the rest behind Show more', () => {
    state.runs = manyRuns(9);
    render(<AutomationPage name="digest" />);
    const log = () =>
      within(screen.getByRole('list', { name: 'Runs' })).getAllByRole(
        'listitem',
      );
    expect(log()).toHaveLength(5);
    // Newest first: the ninth run is on top.
    expect(log()[0]!.getAttribute('data-run-id')).toContain('m8');
    fireEvent.click(screen.getByRole('button', { name: 'Show 4 more' }));
    expect(log()).toHaveLength(9);
    expect(screen.queryByRole('button', { name: /Show \d+ more/ })).toBeNull();
    // The strip counts all of them, whatever the log shows.
    expect(
      screen.getByRole('img', { name: '9 of the last 9 worked' }),
    ).toBeTruthy();
  });

  test('a run that is still going takes no place in the strip’s sixteen', () => {
    state.runs = [
      ...manyRuns(17),
      logRun(
        'live',
        day(20),
        { status: 'running' },
        { schedulerState: 'running' },
      ),
    ];
    render(<AutomationPage name="digest" />);
    expect(
      screen.getByRole('img', { name: '16 of the last 16 worked' }),
    ).toBeTruthy();
    // It is listed, as running, above the finished ones.
    const first = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem')[0]!;
    expect(within(first).getByText('Working')).toBeTruthy();
  });

  test('a link to a run focuses its row, by its run id or by the log id a toast carries', async () => {
    state.runs = manyRuns(3);
    const canonical = 'schedule:built-in:digest:m1';
    window.history.replaceState(
      {},
      '',
      `/automations/digest?run=${encodeURIComponent(canonical)}`,
    );
    const first = render(<AutomationPage name="digest" />);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-run-id')).toBe(
        canonical,
      ),
    );
    first.unmount();
    window.history.replaceState({}, '', '/automations/digest?run=m2-1');
    render(<AutomationPage name="digest" />);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-run-id')).toBe(
        'schedule:built-in:digest:m2',
      ),
    );
  });

  test('an active run still shows when seventeen finished ones sort ahead of it', () => {
    state.runs = [
      logRun(
        'active',
        day(1),
        { status: 'running' },
        { schedulerState: 'running' },
      ),
      ...Array.from({ length: 17 }, (_, index) =>
        logRun(`c${index}`, day(index + 5)),
      ),
    ];
    render(<AutomationPage name="digest" />);
    // The strip keeps its sixteen finished runs, and the active one is listed.
    expect(
      screen.getByRole('img', { name: '16 of the last 16 worked' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Show \d+ more/ }));
    expect(
      within(screen.getByRole('list', { name: 'Runs' }))
        .getAllByRole('listitem')
        .some((item) => item.getAttribute('data-run-id')?.endsWith(':active')),
    ).toBe(true);
  });

  // The scheduler writes every attempt of one occurrence with the same start
  // time and its own log id (`<occurrence>-<attempt>`), so each attempt has
  // its own canonical run id.
  const attempt = (
    occurrence: string,
    number: number,
    startedAt: string,
    overrides: Record<string, unknown> = {},
    metadata: Record<string, unknown> = {},
  ) =>
    logRun(
      `${occurrence}-${number}`,
      startedAt,
      { attempt: number, ...overrides },
      { legacyLogId: `${occurrence}-${number}`, ...metadata },
    );

  test('a link to an attempt a retry superseded lands on the newest attempt, whichever is listed first', async () => {
    const start = day(5);
    // The later attempt is listed first in one order and last in the other.
    for (const order of ['older-first', 'newer-first']) {
      const first = attempt('r1', 1, start, {
        status: 'failed',
        failureMessage: 'first try',
      });
      const second = attempt('r1', 2, start, { status: 'completed' });
      state.runs = order === 'older-first' ? [first, second] : [second, first];
      for (const link of [
        // The first attempt's canonical id, then its log id.
        encodeURIComponent('schedule:built-in:digest:r1-1'),
        'r1-1',
      ]) {
        window.history.replaceState({}, '', `/automations/digest?run=${link}`);
        const { unmount } = render(<AutomationPage name="digest" />);
        await waitFor(() =>
          expect(document.activeElement?.getAttribute('data-run-id')).toBe(
            'schedule:built-in:digest:r1-2',
          ),
        );
        const items = within(
          screen.getByRole('list', { name: 'Runs' }),
        ).getAllByRole('listitem');
        expect(items).toHaveLength(1);
        expect(within(items[0]!).getByText('Worked')).toBeTruthy();
        unmount();
      }
    }
  });

  test('an active retry is shown as running, not hidden behind the earlier failure at the same start', () => {
    const start = day(5);
    state.runs = [
      attempt('r1', 1, start, {
        status: 'failed',
        failureMessage: 'first try',
      }),
      attempt(
        'r1',
        2,
        start,
        { status: 'running' },
        { schedulerState: 'running' },
      ),
    ];
    render(<AutomationPage name="digest" />);
    const items = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0]!).getByText('Working')).toBeTruthy();
  });

  test('the ids of an older occurrence’s attempts still find it when it falls past the window', async () => {
    state.runs = [
      ...Array.from({ length: 17 }, (_, index) =>
        attempt(`new${index}`, 1, day(index + 10)),
      ),
      attempt('old', 1, day(2), { status: 'failed', failureMessage: 'x' }),
      attempt(
        'old',
        2,
        day(2),
        { status: 'running' },
        { schedulerState: 'running' },
      ),
    ];
    window.history.replaceState({}, '', '/automations/digest?run=old-1');
    render(<AutomationPage name="digest" />);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-run-id')).toBe(
        'schedule:built-in:digest:old-2',
      ),
    );
  });

  test('a link beyond the strip opens the whole log at that run and keeps the last 16 outcomes', async () => {
    state.runs = manyRuns(19);
    window.history.replaceState({}, '', '/automations/digest?run=m0-1');
    render(<AutomationPage name="digest" />);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-run-id')).toBe(
        'schedule:built-in:digest:m0',
      ),
    );
    expect(
      within(screen.getByRole('list', { name: 'Runs' })).getAllByRole(
        'listitem',
      ),
    ).toHaveLength(19);
    expect(
      screen.getByRole('img', { name: '16 of the last 16 worked' }),
    ).toBeTruthy();
  });

  test('a file-output automation’s run link focuses the run in its list, by either id', async () => {
    state.jobs = [job({ target: undefined })];
    state.runs = [
      logRun(
        'f1',
        day(5),
        {
          outputRef: {
            source: 'schedule',
            providerId: 'built-in',
            runId: 'x',
            artifactId: 'f1-1',
            kind: 'output',
          },
        },
        { runTarget: undefined },
      ),
      logRun('f2', day(6), {}, { runTarget: undefined }),
    ];
    window.history.replaceState({}, '', '/automations/digest?run=f1-1');
    const first = render(<AutomationPage name="digest" />);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-run-id')).toBe(
        'schedule:built-in:digest:f1',
      ),
    );
    first.unmount();
    window.history.replaceState(
      {},
      '',
      `/automations/digest?run=${encodeURIComponent('schedule:built-in:digest:f2')}`,
    );
    const second = render(<AutomationPage name="digest" />);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-run-id')).toBe(
        'schedule:built-in:digest:f2',
      ),
    );
    second.unmount();
    // The log id alone, for a run that recorded no output of its own.
    window.history.replaceState({}, '', '/automations/digest?run=f2-1');
    render(<AutomationPage name="digest" />);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-run-id')).toBe(
        'schedule:built-in:digest:f2',
      ),
    );
  });

  test('a file-output automation’s link to a retried run focuses the newest attempt, by either id', async () => {
    state.jobs = [job({ target: undefined })];
    const outputOf = (id: string) => ({
      source: 'schedule',
      providerId: 'built-in',
      runId: 'x',
      artifactId: id,
      kind: 'output',
    });
    // The same start for both attempts, as the scheduler writes them.
    const start = day(5);
    state.runs = [
      attempt(
        'f1',
        1,
        start,
        {
          status: 'failed',
          failureMessage: 'first try',
          outputRef: outputOf('f1-1'),
        },
        { runTarget: undefined },
      ),
      attempt(
        'f1',
        2,
        start,
        { status: 'completed', outputRef: outputOf('f1-2') },
        { runTarget: undefined },
      ),
    ];
    for (const link of [
      encodeURIComponent('schedule:built-in:digest:f1-1'),
      'f1-1',
    ]) {
      window.history.replaceState({}, '', `/automations/digest?run=${link}`);
      const { unmount } = render(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('data-run-id')).toBe(
          'schedule:built-in:digest:f1-2',
        ),
      );
      unmount();
    }
  });

  describe('a link to a run the history does not list', () => {
    const missing = 'schedule:built-in:digest:missing-run';
    const gone = 'That run is no longer available.';
    const fileOutput = () => {
      state.jobs = [job({ target: undefined })];
      state.runs = [
        logRun(
          'f1',
          day(5),
          {
            outputRef: {
              source: 'schedule',
              providerId: 'built-in',
              runId: 'x',
              artifactId: 'f1-1',
              kind: 'output',
            },
          },
          { runTarget: undefined },
        ),
      ];
    };

    test('a chat automation says so beside its ordinary history', async () => {
      state.runs = manyRuns(3);
      window.history.replaceState({}, '', `/automations/digest?run=${missing}`);
      render(<AutomationPage name="digest" />);
      expect((await screen.findByRole('status')).textContent).toBe(gone);
      expect(screen.getByRole('list', { name: 'Runs' })).toBeTruthy();
      expect(document.activeElement?.getAttribute('data-run-id') ?? '').toBe(
        '',
      );
    });

    test.each(['schedule:built-in:other:f1-1', 'schedule:other:digest:f1-1'])(
      'a qualified link for another automation cannot select a local log by suffix (%s)',
      (link) => {
        fileOutput();
        window.history.replaceState({}, '', `/automations/digest?run=${link}`);
        render(<AutomationPage name="digest" />);
        expect(screen.getByText(gone)).toBeTruthy();
        expect(document.activeElement?.hasAttribute('data-run-id')).toBe(false);
      },
    );

    test('a file-output automation says so beside its runs', async () => {
      fileOutput();
      window.history.replaceState({}, '', `/automations/digest?run=${missing}`);
      render(<AutomationPage name="digest" />);
      expect((await screen.findByRole('status')).textContent).toBe(gone);
      expect(screen.getByRole('list', { name: 'Runs' })).toBeTruthy();
    });

    test('says nothing for a run that is listed, by either id, nor while the read is still out', async () => {
      state.runs = manyRuns(3);
      window.history.replaceState({}, '', '/automations/digest?run=m1-1');
      const first = render(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('data-run-id')).toBe(
          'schedule:built-in:digest:m1',
        ),
      );
      expect(screen.queryByText(gone)).toBeNull();
      first.unmount();
      state.runs = [];
      state.fetched = false;
      window.history.replaceState({}, '', `/automations/digest?run=${missing}`);
      render(<AutomationPage name="digest" />);
      expect(screen.queryByText(gone)).toBeNull();
    });
  });

  describe('a result that arrives after the person has moved on', () => {
    const lateResult = async (
      target: 'chat' | 'file',
      interact?: (view: ReturnType<typeof render>) => unknown,
    ) => {
      state.runs = [];
      state.fetched = false;
      if (target === 'file') state.jobs = [job({ target: undefined })];
      window.history.replaceState({}, '', '/automations/digest?run=m1-1');
      const view = render(<AutomationPage name="digest" />);
      const elsewhere = screen.getByRole('button', { name: 'Run now' });
      elsewhere.focus();
      interact?.(view);
      state.fetched = true;
      state.runs =
        target === 'file'
          ? manyRuns(3).map((entry) => ({
              ...entry,
              metadata: { ...entry.metadata, runTarget: undefined },
            }))
          : manyRuns(3);
      view.rerender(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(
          document.querySelector('[data-run-id="schedule:built-in:digest:m1"]'),
        ).toBeTruthy(),
      );
      return elsewhere;
    };

    test('does not pull focus back to a chat automation’s row', async () => {
      const elsewhere = await lateResult('chat');
      expect(document.activeElement).toBe(elsewhere);
    });

    test('does not pull focus back to a file-output run’s row', async () => {
      const elsewhere = await lateResult('file');
      expect(document.activeElement).toBe(elsewhere);
    });

    // Clicking non-focusable content (the heading) sends focus to the page,
    // where it reads as nobody's: the person's press is what says otherwise.
    test.each([
      ['chat', 'pointer'],
      ['chat', 'key'],
      ['file', 'pointer'],
      ['file', 'key'],
    ] as const)(
      'does not take focus back in a %s layout after the person pressed (%s) and left focus on the page',
      async (target, press) => {
        const elsewhere = await lateResult(target, (view) => {
          // Tab to a control, then click the page heading: focus lands on
          // the body, which is what an untouched page looks like.
          if (press === 'pointer') fireEvent.pointerDown(document.body);
          else fireEvent.keyDown(document.body, { key: 'Tab' });
          (document.activeElement as HTMLElement | null)?.blur();
          expect(document.activeElement).toBe(document.body);
          return view;
        });
        expect(elsewhere).toBeTruthy();
        expect(document.activeElement?.getAttribute('data-run-id')).toBeFalsy();
      },
    );

    test('a press from before the page arrived (the click that opened it) is not the person using it', async () => {
      fireEvent.pointerDown(document.body);
      fireEvent.keyDown(document.body, { key: 'Enter' });
      state.runs = [];
      state.fetched = false;
      window.history.replaceState({}, '', '/automations/digest?run=m1-1');
      noteLocationCommitted();
      const view = render(<AutomationPage name="digest" />);
      state.fetched = true;
      state.runs = manyRuns(3);
      view.rerender(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('data-run-id')).toBe(
          'schedule:built-in:digest:m1',
        ),
      );
    });

    // The page's arrival is when the router committed the link's URL, not
    // when React rendered it: a lazy route can render long after, and a press
    // in between is the person using the page.
    test.each([
      ['pointer', () => fireEvent.pointerDown(document.body)],
      ['key', () => fireEvent.keyDown(document.body, { key: 'Shift' })],
    ] as const)(
      'a %s press after the link was committed but before the page rendered is the person using it',
      async (_kind, press) => {
        state.runs = [];
        state.fetched = false;
        window.history.replaceState({}, '', '/automations/digest?run=m1-1');
        noteLocationCommitted();
        // The route is still loading; the person presses.
        press();
        const view = render(<AutomationPage name="digest" />);
        state.fetched = true;
        state.runs = manyRuns(3);
        view.rerender(<AutomationPage name="digest" />);
        await waitFor(() =>
          expect(
            document.querySelector(
              '[data-run-id="schedule:built-in:digest:m1"]',
            ),
          ).toBeTruthy(),
        );
        expect(document.activeElement?.getAttribute('data-run-id')).toBeFalsy();
      },
    );

    // The tests above hand the router's arrival to the hook themselves; this
    // one enters through the real navigation store, so it fails if production
    // navigation stops recording the arrival.
    test('a press after the real store committed the link, before the page rendered, is the person using it', async () => {
      state.runs = [];
      state.fetched = false;
      navigationStore.navigate('/automations/digest?run=m1-1');
      fireEvent.keyDown(document.body, { key: 'Shift' });
      const view = render(<AutomationPage name="digest" />);
      state.fetched = true;
      state.runs = manyRuns(3);
      view.rerender(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(
          document.querySelector('[data-run-id="schedule:built-in:digest:m1"]'),
        ).toBeTruthy(),
      );
      expect(document.activeElement?.getAttribute('data-run-id')).toBeFalsy();
    });

    test('a press just before the link was committed still lets the run take focus', async () => {
      state.runs = [];
      state.fetched = false;
      fireEvent.pointerDown(document.body);
      window.history.replaceState({}, '', '/automations/digest?run=m1-1');
      noteLocationCommitted();
      const view = render(<AutomationPage name="digest" />);
      state.fetched = true;
      state.runs = manyRuns(3);
      view.rerender(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('data-run-id')).toBe(
          'schedule:built-in:digest:m1',
        ),
      );
    });

    test('still focuses the run when nobody has moved focus', async () => {
      state.runs = [];
      state.fetched = false;
      window.history.replaceState({}, '', '/automations/digest?run=m1-1');
      const view = render(<AutomationPage name="digest" />);
      state.fetched = true;
      state.runs = manyRuns(3);
      view.rerender(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('data-run-id')).toBe(
          'schedule:built-in:digest:m1',
        ),
      );
    });
  });

  describe('a deep link opened while the launch intro covers the app', () => {
    const finishIntro = () => {
      startup.active = false;
      act(() => {
        for (const listener of [...startup.listeners]) listener();
      });
    };

    test('focuses the run once the intro is over, not while the app is inert', async () => {
      state.runs = manyRuns(3);
      startup.active = true;
      window.history.replaceState({}, '', '/automations/digest?run=m1-1');
      render(<AutomationPage name="digest" />);
      await screen.findByRole('list', { name: 'Runs' });
      expect(document.activeElement?.getAttribute('data-run-id')).toBeFalsy();
      expect(startup.listeners.size).toBeGreaterThan(0);
      finishIntro();
      expect(document.activeElement?.getAttribute('data-run-id')).toBe(
        'schedule:built-in:digest:m1',
      );
    });

    test('a file-output automation’s row waits for the intro too', async () => {
      state.jobs = [job({ target: undefined })];
      state.runs = [
        logRun(
          'f1',
          day(5),
          {
            outputRef: {
              source: 'schedule',
              providerId: 'built-in',
              runId: 'x',
              artifactId: 'f1-1',
              kind: 'output',
            },
          },
          { runTarget: undefined },
        ),
      ];
      startup.active = true;
      window.history.replaceState({}, '', '/automations/digest?run=f1-1');
      render(<AutomationPage name="digest" />);
      await screen.findByRole('list', { name: 'Runs' });
      expect(document.activeElement?.getAttribute('data-run-id')).toBeFalsy();
      finishIntro();
      expect(document.activeElement?.getAttribute('data-run-id')).toBe(
        'schedule:built-in:digest:f1',
      );
    });
  });

  describe('a file-output link whose newest attempt arrives in the fresh read', () => {
    const outputOf = (id: string) => ({
      source: 'schedule',
      providerId: 'built-in',
      runId: 'x',
      artifactId: id,
      kind: 'output',
    });
    const start = day(5);
    const attempts = () => [
      attempt(
        'f1',
        1,
        start,
        {
          status: 'failed',
          failureMessage: 'first try',
          outputRef: outputOf('f1-1'),
        },
        { runTarget: undefined },
      ),
      attempt(
        'f1',
        2,
        start,
        { status: 'completed', outputRef: outputOf('f1-2') },
        { runTarget: undefined },
      ),
    ];
    const activeRun = () => document.activeElement?.getAttribute('data-run-id');

    test('focus moves from the cached attempt to the newest one when it arrives', async () => {
      state.jobs = [job({ target: undefined })];
      state.runs = attempts().slice(0, 1);
      window.history.replaceState({}, '', '/automations/digest?run=f1-1');
      const view = render(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(activeRun()).toBe('schedule:built-in:digest:f1-1'),
      );
      // The fresh read lands with the retry that superseded it.
      state.runs = attempts();
      view.rerender(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(activeRun()).toBe('schedule:built-in:digest:f1-2'),
      );
    });

    test('focus the person has tabbed to inside the cached run row stays there', async () => {
      const inChat = () =>
        attempts().map((entry) => ({
          ...entry,
          metadata: {
            ...entry.metadata,
            runTarget: { kind: 'dedicated', conversationId: 'chat-1' },
          },
        }));
      state.runs = inChat().slice(0, 1);
      window.history.replaceState({}, '', '/automations/digest?run=f1-1');
      const view = render(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(activeRun()).toBe('schedule:built-in:digest:f1-1'),
      );
      const list = screen.getByRole('list', { name: 'Runs' });
      const link = within(list).getByRole('button', { name: /open in chat/i });
      link.focus();
      // The fresh read brings the newer attempt, in the same row.
      state.runs = inChat();
      view.rerender(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(
          document.querySelector(
            '[data-run-id="schedule:built-in:digest:f1-2"]',
          ),
        ).toBeTruthy(),
      );
      expect(document.activeElement).toBe(link);
      expect(within(list).getByText(/on try 2/)).toBeTruthy();
    });

    test('focus the person has already moved elsewhere is left alone', async () => {
      state.jobs = [job({ target: undefined })];
      state.runs = attempts().slice(0, 1);
      window.history.replaceState({}, '', '/automations/digest?run=f1-1');
      const view = render(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(activeRun()).toBe('schedule:built-in:digest:f1-1'),
      );
      const elsewhere = screen.getByRole('button', { name: 'Run now' });
      elsewhere.focus();
      state.runs = attempts();
      view.rerender(<AutomationPage name="digest" />);
      await waitFor(() =>
        expect(
          document.querySelector(
            '[data-run-id="schedule:built-in:digest:f1-2"]',
          ),
        ).toBeTruthy(),
      );
      expect(document.activeElement).toBe(elsewhere);
    });
  });

  test('does not say there are no runs until a fresh read has answered', () => {
    state.runs = [];
    state.fetched = false;
    const first = render(<AutomationPage name="digest" />);
    expect(screen.queryByText('Hasn’t run yet')).toBeNull();
    expect(screen.getByLabelText('Loading run history')).toBeTruthy();
    first.unmount();
    state.fetched = true;
    render(<AutomationPage name="digest" />);
    expect(screen.getByText('Hasn’t run yet')).toBeTruthy();
  });
});

describe('when its runs stop at a tool nobody could allow', () => {
  const why =
    'Stopped: it wanted to use “Write” from notes, and nobody was there to allow it.';
  const stoppedAtTool = {
    at: '2026-11-20T15:00:00.000Z',
    reason: why,
    runId: 'r1-1',
  };
  beforeEach(() => {
    state.jobs = [job({ target: undefined, stoppedAtTool })];
  });
  const notice = () => screen.queryByLabelText('Why it stopped');

  test('offers its own chat only once Station knows it can, and Edit when it can’t', () => {
    // Somebody who may change it, so that there is an Edit.
    state.scope = { apiBase: '', authorityKey: 'a' };
    state.chats = undefined;
    state.chatsLoading = true;
    const view = render(<AutomationPage name="digest" />);
    expect(notice()!.textContent).toContain(why);
    // The text and the own chat keep their place, there for nobody.
    const waiting = notice()!.querySelectorAll('.automation-page__finding');
    expect(waiting).toHaveLength(2);
    state.chatsLoading = false;
    state.chats = false;
    view.rerender(<AutomationPage name="digest" />);
    expect(notice()!.querySelector('.automation-page__finding')).toBeNull();
    expect(
      within(notice()!)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Edit']);
  });

  test('says so and offers its own chat, which changes only the place', () => {
    render(<AutomationPage name="digest" />);
    expect(notice()!.textContent).toContain(why);
    // One sentence, one step.
    expect(
      within(notice()!)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Use its own chat']);
    fireEvent.click(screen.getByRole('button', { name: 'Use its own chat' }));
    const dialog = within(
      screen.getByRole('dialog', { name: 'Let it run in its own chat?' }),
    );
    expect(
      dialog.getByText(
        'From the next run, results and questions come into that chat. Its schedule, past runs and files stay.',
      ),
    ).toBeTruthy();
    expect(edit.mutate).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Use its own chat' }));
    expect(edit.mutate).toHaveBeenCalledWith(
      {
        target: 'digest',
        jobId: undefined,
        changes: { target: { kind: 'dedicated', agent: 'helper' } },
      },
      expect.any(Object),
    );
    expect(run.mutate).not.toHaveBeenCalled();
  });

  test.each([
    [
      new StationHttpError(403, "Only this job's owner …", {
        code: 'automation_target_owner_only',
      }),
      'Only the person who owns this automation can let it run in a chat.',
    ],
    [new Error('socket hang up'), 'It still runs as before.'],
  ])('says in the question why nothing changed', (error, words) => {
    edit.error = error;
    render(<AutomationPage name="digest" />);
    fireEvent.click(screen.getByRole('button', { name: 'Use its own chat' }));
    expect(screen.getByRole('alert').textContent).toContain(words);
  });

  test.each([false, null])(
    'offers no chat where Station runs none, or has not said (%s)',
    (chats) => {
      state.chats = chats;
      render(<AutomationPage name="digest" />);
      expect(notice()!.textContent).toContain('Change what it should do');
      expect(
        screen.queryByRole('button', { name: 'Use its own chat' }),
      ).toBeNull();
    },
  );

  test('is one notice with the pause it led to', () => {
    state.jobs = [
      job({
        target: undefined,
        stoppedAtTool,
        enabled: false,
        pausedItself: {
          failures: 5,
          at: '2026-11-20T15:00:00.000Z',
          reason: why,
        },
      }),
    ];
    render(<AutomationPage name="digest" />);
    expect(notice()!.textContent).toContain('Paused itself after 5 runs');
    expect(notice()!.textContent).toContain(why);
    expect(screen.queryByLabelText('Why it paused')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use its own chat' }));
    // Moving it doesn't resume it: the question says so.
    expect(
      screen.getByText(
        /^Once you resume it, results and questions come into that chat\./,
      ),
    ).toBeTruthy();
  });

  test('says what the move changed, in the same place, and offers a run', () => {
    edit.mutate.mockImplementation((_input, { onSuccess }) => onSuccess());
    const view = render(<AutomationPage name="digest" />);
    fireEvent.click(screen.getByRole('button', { name: 'Use its own chat' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Use its own chat',
      }),
    );
    // The list as Station answers it once the move is saved.
    state.jobs = [job()];
    view.rerender(<AutomationPage name="digest" />);
    expect(notice()).toBeNull();
    const moved = screen.getByLabelText('It runs in its own chat now');
    expect(moved.textContent).toContain(
      'From the next run, it asks in its own chat.',
    );
    fireEvent.click(within(moved).getByRole('button', { name: 'Run now' }));
    expect(run.mutate).toHaveBeenCalledTimes(1);
    // It was the answer to the move, so another visit doesn't repeat it.
    view.unmount();
    render(<AutomationPage name="digest" />);
    expect(screen.queryByLabelText('It runs in its own chat now')).toBeNull();
  });
});

describe('when Station paused the automation itself', () => {
  function pausedItself(overrides: Record<string, unknown> = {}) {
    state.jobs = [
      job({
        enabled: false,
        pausedItself: {
          failures: 5,
          at: '2026-11-20T02:00:00.000Z',
          reason: 'Codex isn’t signed in',
        },
        ...overrides,
      }),
    ];
  }

  test('says it, with the reason the runs shared, and Resume where Pause was', () => {
    pausedItself();
    render(<AutomationPage name="digest" />);
    expect(
      screen.getByText("Paused itself after 5 runs in a row that didn't work"),
    ).toBeTruthy();
    expect(
      screen.getByText('All 5 ended the same way: “Codex isn’t signed in”'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(toggle.mutate).toHaveBeenCalledWith(
      { target: 'digest', enabled: true },
      expect.any(Object),
    );
    expect(screen.getByText(/^No runs while paused\./)).toBeTruthy();
  });

  const at = '2026-11-20T02:00:00.000Z';
  const recordedLine = 'Each run below says what Station recorded.';
  const differentLine =
    'They ended in different ways. Each run below says why.';

  test('says they ended in different ways only when the scheduler stored that they did', () => {
    pausedItself({ pausedItself: { failures: 5, at, reasonsDiffered: true } });
    render(<AutomationPage name="digest" />);
    expect(screen.getByText(differentLine)).toBeTruthy();
  });

  test('says what Station recorded when the pause stored no difference, however the runs read now', () => {
    // Stored as agreeing-or-unrecorded, an older pause (field absent), and
    // runs that read differently now: the page reads only what was stored.
    state.runs = [
      logRun('now1', '2026-11-22T15:00:00.000Z', {
        status: 'failed',
        failureMessage: 'a later manual failure',
      }),
      logRun('now2', '2026-11-23T15:00:00.000Z', {
        status: 'failed',
        failureMessage: 'another one',
      }),
    ];
    for (const stored of [
      { failures: 5, at, reasonsDiffered: false },
      { failures: 5, at },
    ]) {
      pausedItself({ pausedItself: stored });
      const { unmount } = render(<AutomationPage name="digest" />);
      expect(screen.getByText(recordedLine)).toBeTruthy();
      expect(screen.queryByText(/ended in different ways/)).toBeNull();
      unmount();
    }
  });

  test('puts a refusal Station knows in plain words, not quoted raw', () => {
    pausedItself({
      pausedItself: {
        failures: 5,
        at: '2026-11-20T02:00:00.000Z',
        reason: AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
      },
    });
    render(<AutomationPage name="digest" />);
    expect(
      screen.getByText(
        /^All 5 ended the same way\. Couldn’t start: more than one provider is turned on/,
      ),
    ).toBeTruthy();
  });

  test.each([true, false])(
    'a coded automation pause uses a primary provider action only when permitted (%s)',
    (allowed) => {
      pausedItself({
        pausedItself: {
          failures: 5,
          at: '2026-11-20T02:00:00.000Z',
          reasonCode: 'model_provider_ambiguous',
          reason: 'Private diagnostic not matching the history sentence',
        },
      });
      render(
        <AuthorityPersistenceContext.Provider
          value={{
            namespace: 'fixture-authority',
            status: 'verified',
            observation: {
              schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
              environmentId: 'fixture-station',
              principal: { kind: 'human', id: 'fixture-reader' },
              grant: {
                kind: 'device',
                deviceId: 'fixture-device',
                grantedScopes: [
                  allowed ? 'orchestration:operate' : 'orchestration:read',
                ],
              },
            },
          }}
        >
          <AutomationPage name="digest" />
        </AuthorityPersistenceContext.Provider>,
      );
      if (allowed) {
        const action = screen.getByRole('button', { name: 'Open providers' });
        fireEvent.click(action);
        expect(navigate).toHaveBeenCalledWith('/customize/providers');
      } else {
        expect(
          screen.queryByRole('button', { name: 'Open providers' }),
        ).toBeNull();
        expect(
          screen.getByText('Ask the Station owner to turn one off.'),
        ).toBeTruthy();
      }
      expect(
        screen.getByText(
          /^All 5 ended the same way\. Couldn’t start: more than one provider is turned on/,
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/Private diagnostic not matching/)).toBeNull();
    },
  );

  test('offers the agent’s own repair as the one step, and flags the engine', () => {
    pausedItself();
    state.agents = [
      {
        slug: 'helper',
        name: 'Codex',
        engineDisplayName: 'Codex',
        available: false,
        unavailableReason: 'Codex isn’t signed in.',
        unavailableFix: { kind: 'connection-broken', target: 'codex-conn' },
      },
    ];
    render(<AutomationPage name="digest" />);
    fireEvent.click(screen.getByRole('button', { name: 'Set up Codex' }));
    expect(navigate).toHaveBeenCalledWith('/customize/engines/codex-conn');
    const who = within(
      screen.getByRole('heading', { name: 'Who runs it' }).closest('section')!,
    );
    expect(who.getByText('Codex isn’t signed in.')).toBeTruthy();
  });

  test('an engine that was turned off offers to enable it, in Customize', () => {
    pausedItself();
    state.agents = [
      {
        slug: 'helper',
        name: 'Codex',
        engineDisplayName: 'Codex',
        available: false,
        unavailableReason: 'Codex is turned off.',
        unavailableFix: { kind: 'engine-disabled', target: 'codex' },
      },
    ];
    render(<AutomationPage name="digest" />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable Codex' }));
    expect(navigate).toHaveBeenCalledWith('/customize/engines/codex');
  });

  describe('Station’s own record of a signed-out engine', () => {
    function codexAgent(extra: Record<string, unknown> = {}) {
      state.agents = [
        {
          slug: 'helper',
          name: 'Codex',
          engineDisplayName: 'Codex',
          engineConnectionType: 'codex',
          available: false,
          unavailableReason: 'Codex needs attention.',
          unavailableFix: { kind: 'connection-broken', target: 'codex' },
          ...extra,
        },
      ];
      state.scope = { apiBase: '', authorityKey: 'a' };
    }
    const who = () =>
      within(
        screen
          .getByRole('heading', { name: 'Who runs it' })
          .closest('section')!,
      );
    const accountsWith = (authState: string) => ({
      engine: 'codex',
      activeProfileRef: 'main',
      accounts: [
        { ref: 'main', label: 'Main', authState, login: 'device-code' },
      ],
    });

    test('a credential-profile engine whose active account is signed out says so, and the step signs in', () => {
      pausedItself();
      codexAgent();
      state.accounts = accountsWith('unauthenticated');
      render(<AutomationPage name="digest" />);
      expect(who().getByText('Not signed in')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to Codex' }));
      expect(navigate).toHaveBeenCalledWith('/customize/engines/codex');
    });

    test('an engine with its own sign-in reads the sign-in view', () => {
      pausedItself();
      codexAgent({
        engineConnectionType: 'acp',
        unavailableFix: { kind: 'connection-broken', target: 'acp-1' },
      });
      state.signIn = {
        connectionId: 'acp-1',
        engineName: 'Codex',
        status: {
          state: 'unauthenticated',
          source: 'refusal',
          checkable: true,
        },
      };
      render(<AutomationPage name="digest" />);
      expect(who().getByText('Not signed in')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to Codex' }));
      expect(navigate).toHaveBeenCalledWith('/customize/engines/acp-1');
    });

    test('never says Not signed in without the read: unread, signed in or unknown keep the agent’s own words', () => {
      pausedItself();
      codexAgent();
      for (const accounts of [
        undefined,
        accountsWith('authenticated'),
        accountsWith('unknown'),
      ]) {
        state.accounts = accounts;
        const { unmount } = render(<AutomationPage name="digest" />);
        expect(screen.queryByText('Not signed in')).toBeNull();
        expect(
          screen.getByRole('button', { name: 'Set up Codex' }),
        ).toBeTruthy();
        expect(who().getByText('Codex needs attention.')).toBeTruthy();
        unmount();
      }
    });

    test('a turned-off engine whose account is also signed out is Turned off first', () => {
      pausedItself();
      codexAgent({
        unavailableReason: 'Codex is turned off.',
        unavailableFix: { kind: 'engine-disabled', target: 'codex' },
      });
      state.accounts = accountsWith('unauthenticated');
      render(<AutomationPage name="digest" />);
      expect(who().getByText('Turned off')).toBeTruthy();
      expect(screen.queryByText('Not signed in')).toBeNull();
      expect(screen.queryByRole('button', { name: /^Sign in/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Enable Codex' }));
      expect(navigate).toHaveBeenCalledWith('/customize/engines/codex');
    });

    test('a read that failed says nothing, even when it kept an earlier answer', () => {
      pausedItself();
      codexAgent();
      state.accounts = accountsWith('unauthenticated');
      state.readFailed = true;
      render(<AutomationPage name="digest" />);
      expect(screen.queryByText('Not signed in')).toBeNull();
      expect(screen.getByRole('button', { name: 'Set up Codex' })).toBeTruthy();
    });

    test('a turned-off engine is flagged Turned off, not signed out', () => {
      pausedItself();
      codexAgent({
        unavailableReason: 'Codex is turned off.',
        unavailableFix: { kind: 'engine-disabled', target: 'codex' },
      });
      render(<AutomationPage name="digest" />);
      expect(who().getByText('Turned off')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Enable Codex' })).toBeTruthy();
    });
  });

  test('offers no step when the agent can run, only Resume', () => {
    pausedItself();
    render(<AutomationPage name="digest" />);
    expect(screen.queryByRole('button', { name: /^Set up/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });

  test('a person’s own pause carries no notice', () => {
    state.jobs = [job({ enabled: false })];
    render(<AutomationPage name="digest" />);
    expect(screen.queryByText(/Paused itself/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });
});

test('pausing an active automation explains that its current run continues', () => {
  state.running = true;
  render(<AutomationPage name="digest" />);
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(/current run will continue/i)).toBeTruthy();
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(toggle.mutate).not.toHaveBeenCalled();
});

describe('Delete', () => {
  function openDelete() {
    fireEvent.click(
      screen.getByRole('button', {
        name: 'More actions for Daily repo digest',
      }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
  }

  test('says what happens and offers Pause instead, which pauses and deletes nothing', () => {
    state.jobs = [
      job({ unattendedPrincipal: { kind: 'scheduled-job', jobId: 'first' } }),
    ];
    render(<AutomationPage name="digest" />);
    openDelete();
    expect(
      screen.getByRole('alertdialog', { name: 'Delete “Daily repo digest”?' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'It won’t run again. Its chat and past results stay where they are.',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pause instead' }));
    expect(toggle.mutate).toHaveBeenCalledWith(
      { target: 'digest', enabled: false, jobId: 'first' },
      expect.any(Object),
    );
    expect(remove.mutate).not.toHaveBeenCalled();
  });

  test('a replacement under the same name needs a new delete confirmation', () => {
    const named = (jobId: string) =>
      job({ unattendedPrincipal: { kind: 'scheduled-job', jobId } });
    state.jobs = [named('first')];
    const page = render(<AutomationPage name="digest" />);
    openDelete();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    state.jobs = [named('replacement')];
    page.rerender(<AutomationPage name="digest" />);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(remove.mutate).not.toHaveBeenCalled();
    openDelete();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(remove.mutate).toHaveBeenCalledWith(
      { target: 'digest', jobId: 'replacement' },
      expect.any(Object),
    );
  });

  test('the footer holds Cancel and Delete, Cancel has focus, and Pause instead is a link under the hint', () => {
    render(<AutomationPage name="digest" />);
    openDelete();
    const dialog = screen.getByRole('alertdialog');
    const footer = dialog.querySelector('.station-dialog__footer')!;
    expect(
      within(footer as HTMLElement)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Cancel', 'Delete']);
    expect(document.activeElement).toBe(
      within(footer as HTMLElement).getByRole('button', { name: 'Cancel' }),
    );
    const pause = within(dialog).getByRole('button', { name: 'Pause instead' });
    expect(footer.contains(pause)).toBe(false);
    expect(pause.className).toContain('button--link');
    // It follows the hint it completes, and comes before the footer.
    const hint = within(dialog).getByText(
      'To stop it for a while, pause it instead.',
    );
    expect(
      hint.compareDocumentPosition(pause) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      pause.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('Pause instead cannot be pressed while the delete is in flight', () => {
    remove.isPending = true;
    render(<AutomationPage name="digest" />);
    openDelete();
    expect(
      (
        screen.getByRole('button', {
          name: 'Pause instead',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test('an automation that is already paused is not offered Pause instead', () => {
    state.jobs = [job({ enabled: false })];
    render(<AutomationPage name="digest" />);
    openDelete();
    expect(screen.queryByRole('button', { name: 'Pause instead' })).toBeNull();
  });

  test('deleting goes back to the list, and a refusal stays in the dialog as Not deleted · Retry', async () => {
    render(<AutomationPage name="digest" />);
    openDelete();
    remove.mutate.mockImplementationOnce(
      (_: string, options: { onError: (error: Error) => void }) =>
        options.onError(
          new StationHttpError(409, 'Scheduler storage is unavailable.', {
            persisted: false,
          }),
        ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Not deleted')).toBeTruthy();
    expect(
      screen.getByTitle('It said: Scheduler storage is unavailable.'),
    ).toBeTruthy();
    expect(refetchJobs).not.toHaveBeenCalled();
    remove.mutate.mockImplementationOnce(
      (_: string, options: { onSuccess: () => void }) => options.onSuccess(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations'));
    expect(toast.showToast).toHaveBeenCalledWith(
      "Deleted 'Daily repo digest'.",
      { tone: 'success' },
    );
  });

  test('a delete that timed out is checked: a list without the automation means it is gone', async () => {
    refetchJobs.mockResolvedValue({ isError: false, data: [] });
    render(<AutomationPage name="digest" />);
    openDelete();
    remove.mutate.mockImplementationOnce(
      (_: string, options: { onError: (error: Error) => void }) =>
        options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations'));
    expect(remove.mutate).toHaveBeenCalledTimes(1);
    expect(toast.showToast).toHaveBeenCalledWith(
      "Deleted 'Daily repo digest'.",
      { tone: 'success' },
    );
  });

  test('a delete that timed out and cannot be checked says Couldn’t confirm and offers Check, not Retry', async () => {
    refetchJobs.mockResolvedValue({ isError: true, data: undefined });
    render(<AutomationPage name="digest" />);
    openDelete();
    remove.mutate.mockImplementationOnce(
      (_: string, options: { onError: (error: Error) => void }) =>
        options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(
      await screen.findByText("Couldn't confirm", undefined, {
        timeout: 4000,
      }),
    ).toBeTruthy();
    expect(
      screen.getByTitle("Station couldn't confirm whether it was deleted."),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    refetchJobs.mockResolvedValue({ isError: false, data: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations'));
    expect(remove.mutate).toHaveBeenCalledTimes(1);
  });
});

describe('the delete dialog’s outcome chip', () => {
  test('sits at the start of the footer, with Cancel and Delete after it, never in the body beside Pause instead', async () => {
    refetchJobs.mockResolvedValue({ isError: true, data: undefined });
    render(<AutomationPage name="digest" />);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'More actions for Daily repo digest',
      }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    remove.mutate.mockImplementationOnce(
      (_: string, options: { onError: (error: Error) => void }) =>
        options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const chip = await screen.findByText("Couldn't confirm", undefined, {
      timeout: 4000,
    });
    const footer = chip.closest('.station-dialog__footer')!;
    expect(footer).toBeTruthy();
    expect(
      footer.firstElementChild?.classList.contains('write-outcome--lead'),
    ).toBe(true);
    expect(
      [...footer.querySelectorAll('button')].map(
        (button) => button.textContent,
      ),
    ).toEqual(['Check', 'Cancel', 'Delete']);
    expect(
      screen
        .getByRole('button', { name: 'Pause instead' })
        .closest('.station-dialog__footer'),
    ).toBeNull();
  });
});

describe('a read that fails while the automation is held', () => {
  test('keeps the page and what it shows, and says nothing is unreadable', () => {
    state.jobsError = true;
    render(<AutomationPage name="digest" />);
    expect(screen.getByText('What it does')).toBeTruthy();
    expect(
      screen.queryByText("Station couldn't read this automation"),
    ).toBeNull();
  });

  test('is the page-level error only when the automation was never read', () => {
    state.jobsError = true;
    state.jobs = [];
    render(<AutomationPage name="digest" />);
    expect(
      screen.getByText("Station couldn't read this automation"),
    ).toBeTruthy();
  });
});

describe('Run now', () => {
  const failedRun = () =>
    new SchedulerRunFailedError(
      new StationHttpError(422, 'Scheduler job failed.'),
      {
        outcome: 'failed',
        message: 'Scheduler job failed.',
        runId: 'schedule:built-in:digest:run-9',
      },
    );
  type Callbacks = {
    onSuccess: () => void;
    onError: (error: Error) => void;
  };
  const press = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
  const runNowButton = () =>
    screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement;

  test('a run that started and ended in failure reads Ran · didn’t work with its run, and offers no retry', async () => {
    render(<AutomationPage name="digest" />);
    run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
      options.onError(failedRun()),
    );
    press();
    expect(await screen.findByText("Ran · didn't work")).toBeTruthy();
    expect(screen.queryByText(/Try again in a moment/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'See run' }));
    expect(navigate).toHaveBeenCalledWith(
      '/automations/digest?run=schedule%3Abuilt-in%3Adigest%3Arun-9',
    );
    expect(run.mutate).toHaveBeenCalledTimes(1);
    expect(run.mutate.mock.calls[0]![0]).toMatchObject({
      target: 'digest',
      requestKey: expect.any(String),
    });
  });

  test('the reason the failed run gave is in the chip hover, in the Not saved pattern', async () => {
    render(<AutomationPage name="digest" />);
    run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
      options.onError(
        new SchedulerRunFailedError(
          new StationHttpError(422, 'Scheduler job failed.'),
          {
            outcome: 'failed',
            message: 'The engine was never invoked: no model is set.',
            runId: 'schedule:built-in:digest:run-9',
          },
        ),
      ),
    );
    press();
    const chip = await screen.findByText("Ran · didn't work");
    expect(chip.closest('[title]')?.getAttribute('title')).toBe(
      'It said: The engine was never invoked: no model is set.',
    );
  });

  test('every press carries the id of the job it was made for', () => {
    state.jobs = [
      job({
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-id-1' },
      }),
    ];
    render(<AutomationPage name="digest" />);
    press();
    expect(run.mutate.mock.calls[0]![0]).toMatchObject({
      target: 'digest',
      jobId: 'job-id-1',
    });
  });

  test('a Check replays what the press sent: a same-name automation made since never receives it', async () => {
    state.jobs = [
      job({
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-id-1' },
      }),
    ];
    run.mutate
      .mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(new StationHttpError(504, 'Gateway Timeout')),
      )
      .mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(
          new StationHttpError(409, 'That automation was replaced.', {
            code: 'request_key_job_mismatch',
            persisted: false,
          }),
        ),
      );
    const { rerender } = render(<AutomationPage name="digest" />);
    press();
    await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 });
    // The original is deleted and another automation takes its name.
    state.jobs = [
      job({
        createdAt: '2026-11-20T00:00:00.000Z',
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-id-2' },
      }),
    ];
    rerender(<AutomationPage name="digest" />);
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(run.mutate).toHaveBeenCalledTimes(2));
    const [first, second] = run.mutate.mock.calls.map((call) => call[0]);
    expect(second).toEqual({
      target: 'digest',
      requestKey: first.requestKey,
      jobId: 'job-id-1',
    });
    expect(second.jobId).not.toBe('job-id-2');
    expect(await screen.findByText('Not run')).toBeTruthy();
    expect(run.mutate).toHaveBeenCalledTimes(2);
  });

  test('a press refused because the name now belongs to another job reads Not run, with no Retry and no second send', async () => {
    state.jobs = [
      job({
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-id-1' },
      }),
    ];
    render(<AutomationPage name="digest" />);
    run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
      options.onError(
        new StationHttpError(409, 'That automation was replaced.', {
          code: 'request_key_job_mismatch',
          persisted: false,
        }),
      ),
    );
    press();
    expect(await screen.findByText('Not run')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(run.mutate).toHaveBeenCalledTimes(1);
  });

  test('a key too old to be answered ends Couldn’t confirm with nothing sent again', async () => {
    state.jobs = [
      job({
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-id-1' },
      }),
    ];
    providers.capabilities = ['request-key-replay'];
    render(<AutomationPage name="digest" />);
    run.mutate.mockImplementation((_: unknown, options: Callbacks) =>
      options.onError(
        new StationHttpError(409, 'That request key is too old.', {
          code: 'request_key_expired',
        }),
      ),
    );
    press();
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText("Couldn't confirm");
    // The Check sent the key again once (the Station promised to replay it),
    // was refused again, and stopped: Run now is still off.
    expect(run.mutate.mock.calls.length).toBeLessThanOrEqual(2);
    expect(runNowButton().disabled).toBe(true);
  });

  test('the chip is the header action group’s first item, before Run now, and in no separate line of its own', async () => {
    render(<AutomationPage name="digest" />);
    run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
      options.onError(failedRun()),
    );
    press();
    const chip = (await screen.findByText("Ran · didn't work")).closest(
      '.action-row__status',
    )!;
    const row = chip.closest('.action-row')!;
    expect(row.firstElementChild).toBe(chip);
    expect(
      chip.compareDocumentPosition(runNowButton()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(row.contains(runNowButton())).toBe(true);
    expect(document.querySelector('.automation-page__outcome')).toBeNull();
  });

  test('a lost 422 ends as Ran · didn’t work with See run when the same key asks again, never as a green Ran', async () => {
    run.mutate
      .mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(new StationHttpError(504, 'Gateway Timeout')),
      )
      .mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(failedRun()),
      );
    render(<AutomationPage name="digest" />);
    press();
    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    // Unknown: Run now stays off, so nothing can start a second paid run.
    expect(runNowButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText("Ran · didn't work")).toBeTruthy();
    expect(screen.queryByText('Ran')).toBeNull();
    expect(screen.getByRole('button', { name: 'See run' })).toBeTruthy();
    // The same key both times: Station answers it with the first run.
    const [first, second] = run.mutate.mock.calls.map((call) => call[0]);
    expect(second.requestKey).toBe(first.requestKey);
    expect(runNowButton().disabled).toBe(false);
  });

  describe('the key is sent again only inside the window the Station advertises', () => {
    const HOUR = 60 * 60 * 1000;
    const timedOut = () =>
      run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(new StationHttpError(504, 'Gateway Timeout')),
      );
    const pressAt = async (start: number) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(start);
      timedOut();
      render(<AutomationPage name="digest" />);
      press();
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 });
    };
    const checkAt = (when: number) => {
      vi.setSystemTime(when);
      fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    };
    afterEach(() => vi.useRealTimers());

    test('inside the window a Check sends the key again', async () => {
      const start = Date.parse('2026-12-01T10:00:00Z');
      await pressAt(start);
      run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(failedRun()),
      );
      checkAt(start + 3 * HOUR);
      await waitFor(() => expect(run.mutate).toHaveBeenCalledTimes(2));
      expect(run.mutate.mock.calls[1]![0].requestKey).toBe(
        run.mutate.mock.calls[0]![0].requestKey,
      );
    });

    test('past the window (less the hour’s margin) no request is sent and the chip stays Couldn’t confirm', async () => {
      const start = Date.parse('2026-12-01T10:00:00Z');
      await pressAt(start);
      refetchRuns.mockResolvedValue({ isError: false, data: [] });
      refetchRuns.mockClear();
      // Day 15 of a 7-day window, and also just inside the margin of day 7.
      for (const age of [15 * 24 * HOUR, 7 * 24 * HOUR - 30 * 60 * 1000]) {
        checkAt(start + age);
        await waitFor(() => expect(refetchRuns).toHaveBeenCalled());
        expect(
          await screen.findByText("Couldn't confirm", undefined, {
            timeout: 4000,
          }),
        ).toBeTruthy();
        expect(run.mutate).toHaveBeenCalledTimes(1);
        refetchRuns.mockClear();
      }
      expect(runNowButton().disabled).toBe(true);
    });

    test('with no window advertised nothing is ever sent again', async () => {
      providers.requestKeyReplayMs = undefined;
      const start = Date.parse('2026-12-01T10:00:00Z');
      await pressAt(start);
      refetchRuns.mockResolvedValue({ isError: false, data: [] });
      refetchRuns.mockClear();
      checkAt(start + 1000);
      await waitFor(() => expect(refetchRuns).toHaveBeenCalled());
      expect(
        await screen.findByText("Couldn't confirm", undefined, {
          timeout: 4000,
        }),
      ).toBeTruthy();
      expect(run.mutate).toHaveBeenCalledTimes(1);
    });
  });

  test('a run that is still going when asked again stays Couldn’t confirm', async () => {
    run.mutate
      .mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(new StationHttpError(504, 'Gateway Timeout')),
      )
      .mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(new StationHttpError(409, 'still going')),
      );
    render(<AutomationPage name="digest" />);
    press();
    await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(run.mutate).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(runNowButton().disabled).toBe(true);
  });

  test('a manual run in the list near the press is not taken for it: nothing confirms without its key', async () => {
    providers.capabilities = [];
    run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
      options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    refetchRuns.mockResolvedValue({
      isError: false,
      data: [
        logRun(
          'decoy-1',
          new Date(Date.now()).toISOString(),
          {},
          { manual: true },
        ),
      ],
    });
    render(<AutomationPage name="digest" />);
    press();
    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(screen.queryByText('Ran')).toBeNull();
  });

  test('on a Station that does not replay keys, Check only reads: nothing is sent again, and Run now stays off', async () => {
    providers.capabilities = [];
    run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
      options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    refetchRuns.mockResolvedValue({ isError: false, data: [] });
    render(<AutomationPage name="digest" />);
    press();
    await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 });
    refetchRuns.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(refetchRuns).toHaveBeenCalled());
    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(run.mutate).toHaveBeenCalledTimes(1);
    expect(runNowButton().disabled).toBe(true);
  });

  test('a plain 404 without Station’s marker may be a proxy’s: it is Couldn’t confirm, not Not run', async () => {
    run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
      options.onError(new StationHttpError(404, 'Not found')),
    );
    render(<AutomationPage name="digest" />);
    press();
    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(screen.queryByText('Not run')).toBeNull();
  });

  test('a refusal Station marked as made before anything started reads Not run · Retry', async () => {
    run.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
      options.onError(
        new StationHttpError(409, 'Held for the project', { persisted: false }),
      ),
    );
    render(<AutomationPage name="digest" />);
    press();
    expect(await screen.findByText('Not run')).toBeTruthy();
    expect(screen.getByTitle('It said: Held for the project')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

describe('the header actions', () => {
  const menuLabels = () => {
    fireEvent.click(
      screen.getByRole('button', {
        name: 'More actions for Daily repo digest',
      }),
    );
    return screen.getAllByRole('menuitem').map((item) => item.textContent);
  };

  test('an active automation shows Run now and Pause, with Edit first behind the menu', () => {
    render(<AutomationPage name="digest" />);
    expect(screen.getByRole('button', { name: 'Run now' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(menuLabels()).toEqual(['Edit', 'Duplicate', 'Delete']);
  });

  test('a paused automation shows Run now and Resume', () => {
    state.jobs = [job({ enabled: false })];
    render(<AutomationPage name="digest" />);
    expect(screen.getByRole('button', { name: 'Run now' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(menuLabels()).toEqual(['Edit', 'Duplicate', 'Delete']);
  });

  test('a one-time automation that has had its run shows Run now alone', () => {
    state.jobs = [
      job({
        enabled: false,
        schedule: {
          kind: 'at',
          timeMs: Date.parse('2026-11-10T15:00:00.000Z'),
        },
        cron: undefined,
        lastRun: '2026-11-10T15:00:05.000Z',
        recentOutcomes: { outcomes: ['worked'], more: false },
      }),
    ];
    render(<AutomationPage name="digest" />);
    expect(screen.getByRole('button', { name: 'Run now' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /^(Pause|Resume)$/ }),
    ).toBeNull();
    expect(menuLabels()).toEqual(['Edit', 'Duplicate', 'Delete']);
  });
});

describe('the page’s status pill', () => {
  test.each([
    ['Active', 'Active'],
    ['Held', 'Held'],
    ['Paused', 'Paused'],
    ['Running', 'Running'],
    ['Done', 'Done'],
    ['Missed', 'Missed'],
  ] as const)('the page status %s reads %s', (status, label) => {
    render(<AutomationStatusPill status={status} />);
    expect(screen.getByText(label)).toBeTruthy();
  });
});
