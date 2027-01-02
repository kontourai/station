/**
 * @vitest-environment jsdom
 *
 * archive#3252 — the Schedule view used to render one constant banner
 * ("Could not connect to the scheduler service. Check that the server is
 * running.") for every failure of `/jobs` + `/status`, because it read only
 * `isError` and discarded the status and the body. A corrupt ledger answers
 * HTTP 500 with a body naming `station home restore` (archive#3220), and the
 * user was told to check a server that was answering fine.
 *
 * These tests assert the RENDERED TEXT for each case. Three of the four carry
 * power over the defect. The unreachable case pins the transport copy, which
 * the pre-fix hardcoded banner ALSO satisfied — it is a regression pin, not
 * proof. The others each additionally assert the connection advice is ABSENT,
 * which the pre-fix component cannot do: it printed that sentence
 * unconditionally (archive#3252).
 *
 * The error fixtures are not hand-constructed. Each is produced by running the
 * REAL `listJobs` client against the exact response bytes
 * `src-server/routes/operations/scheduler.ts` writes (`{success:false,error}`
 * plus `schedulerErrorStatus(error)`), so a change that stops carrying the
 * status or the body through the client fails here too.
 */

import {
  _setApiBase,
  SchedulerRunFailedError,
  SchedulerRunRefusedError,
  StationHttpError,
  setClientCredentialResolver,
  useRunsQuery as useRealRunsQuery,
} from '@kontourai/station-sdk';
import { listJobs } from '@kontourai/station-sdk/client';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const schedulerHooks = vi.hoisted(() => ({
  jobs: { data: [], isLoading: false, isError: false, error: null } as {
    data: unknown[];
    isLoading: boolean;
    isError: boolean;
    error: unknown;
    /** When the held answer arrived; absent: nothing was ever held. */
    dataUpdatedAt?: number;
    isFetching?: boolean;
  },
  status: {
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
  } as {
    data: unknown;
    isLoading: boolean;
    isError: boolean;
    error: unknown;
  },
  runs: [] as Array<Record<string, unknown>>,
  runsQuery: vi.fn(),
  /** Week forecast reads by week start; absent: the job list, forecast empty. */
  weeks: {} as Record<
    string,
    { data: unknown[] | undefined; isLoading: boolean; isError: boolean }
  >,
}));
const weekReads = vi.hoisted(() => vi.fn());

const loadOutput = vi.hoisted(() => vi.fn());
const runMutation = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  variables: undefined as string | undefined,
}));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
const navigateMock = vi.hoisted(() => vi.fn());
const toggleMutation = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  variables: undefined as { target: string; enabled: boolean } | undefined,
}));
const deleteMutation = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  variables: undefined as string | undefined,
}));
const retryQueries = vi.hoisted(() => ({
  jobs: vi.fn(),
  status: vi.fn(),
}));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => null,
}));

// The reader's zone, pinned so day boundaries do not depend on the machine.
vi.mock('../components/scheduler/scheduleValue', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('../components/scheduler/scheduleValue')
    >();
  return {
    ...original,
    browserTimeZone: () => 'UTC',
    localCronSchedule: (expr: string, zone = 'UTC') =>
      original.localCronSchedule(expr, zone),
    weekdayMorningSchedule: (zone = 'UTC') =>
      original.weekdayMorningSchedule(zone),
  };
});

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [
    { slug: 'helper', name: 'Release helper', engineDisplayName: 'Codex' },
    { slug: 'opencode', name: 'OpenCode', engineDisplayName: 'Opencode' },
  ],
}));

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [{ id: 'project-1', slug: 'notes', name: 'Notes API' }],
    isLoading: false,
    isConfirmedLoaded: true,
  }),
}));

const waitingChats = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock('../hooks/useWaitingChats', () => ({
  useWaitingChats: (_scope: unknown, enabled: boolean) =>
    new Set(enabled ? waitingChats.ids : []),
}));

vi.mock('../hooks/useScheduler', () => ({
  useSchedulerJobs: (weekStart?: string, zone?: string) => {
    if (weekStart === undefined)
      return { ...schedulerHooks.jobs, refetch: retryQueries.jobs };
    weekReads(weekStart, zone);
    return {
      ...(schedulerHooks.weeks[weekStart] ?? {
        data: schedulerHooks.jobs.data.map((job) => ({
          ...(job as object),
          weekOccurrences: { times: [], truncated: false },
        })),
        isLoading: false,
        isError: false,
      }),
      refetch: vi.fn(),
    };
  },
  useSchedulerStatus: () => ({
    ...schedulerHooks.status,
    refetch: retryQueries.status,
  }),
  useSchedulerStats: () => ({ data: undefined, isLoading: false }),
  useSchedulerProviders: () => ({ data: [] }),
  useRunsQuery: schedulerHooks.runsQuery,
  useFetchRunOutputRef: () => ({
    mutate: loadOutput,
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useSchedulerEvents: () => ({
    isRunning: () => false,
    markErrorShown: vi.fn(),
    getMissedCount: () => 0,
  }),
  useRunJob: () => runMutation,
  useToggleJob: () => toggleMutation,
  useDeleteJob: () => deleteMutation,
  useEditJob: () => ({ mutate: vi.fn(), reset: vi.fn(), error: null }),
  useScheduledConversationTargetCapability: () => ({ data: true }),
  // Added when useScheduler gained it and the view adopted it. This
  // factory must name EVERY export the view reaches, so each new hook
  // reds this suite until listed (archive#4292). The partial-mock form
  // vitest suggests does not work here as-is: falling through to the
  // real hooks needs a QueryClientProvider around the render.
  useRestartJobMonitor: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useResolveIndeterminateJobMonitor: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: navigateMock, updateParams: vi.fn() }),
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => toast,
}));

import { ScheduleView } from '../views/ScheduleView';

afterEach(() => navigateMock.mockReset());

/** Runs the real client against a real Response and returns what it threw. */
async function schedulerClientErrorFor(
  body: string,
  init: ResponseInit,
): Promise<unknown> {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(body, init)) as unknown as typeof fetch;
  vi.stubGlobal('fetch', fetchMock);
  try {
    await listJobs('http://localhost:3141');
    throw new Error('expected listJobs to reject');
  } catch (error) {
    return error;
  } finally {
    vi.unstubAllGlobals();
  }
}

/** The transport failure a browser raises when nothing is listening. */
async function transportErrorFor(): Promise<unknown> {
  const fetchMock = vi
    .fn()
    .mockRejectedValue(
      new TypeError('Failed to fetch'),
    ) as unknown as typeof fetch;
  vi.stubGlobal('fetch', fetchMock);
  try {
    await listJobs('http://localhost:3141');
    throw new Error('expected listJobs to reject');
  } catch (error) {
    return error;
  } finally {
    vi.unstubAllGlobals();
  }
}

function bothQueriesFail(error: unknown) {
  schedulerHooks.jobs = { data: [], isLoading: false, isError: true, error };
  schedulerHooks.status = {
    data: undefined,
    isLoading: false,
    isError: true,
    error,
  };
}

/** Opens an automation's ⋯ menu and returns its Run now item. */
function runNow(label: string): HTMLButtonElement {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${label}` }));
  return screen.getByRole('menuitem', { name: 'Run now' }) as HTMLButtonElement;
}

function closeMenu() {
  fireEvent.keyDown(document, { key: 'Escape' });
}

describe('ScheduleView scheduler failure banner (station#3252)', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/schedule');
    schedulerHooks.runs = [];
    schedulerHooks.runsQuery.mockImplementation(() => ({
      data: schedulerHooks.runs,
      isLoading: false,
    }));
    schedulerHooks.weeks = {};
    weekReads.mockReset();
    schedulerHooks.jobs = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
    };
    schedulerHooks.status = {
      data: undefined,
      isLoading: false,
      isError: false,
      error: null,
    };
    loadOutput.mockReset();
    runMutation.mutate.mockReset();
    runMutation.isPending = false;
    runMutation.variables = undefined;
    toast.showToast.mockReset();
    retryQueries.jobs.mockReset();
    retryQueries.status.mockReset();
  });

  test('keeps a healthy Run now action beside the damaged-row notice', () => {
    schedulerHooks.jobs.data = [
      {
        name: 'healthy',
        enabled: true,
        provider: 'built-in',
        prompt: 'fixture',
      },
    ];
    schedulerHooks.status.data = {
      providers: {
        'built-in': {
          running: true,
          rowIssues: [
            { jobId: 'damaged-id', name: 'broken', reason: 'invalid-json' },
          ],
        },
      },
    };
    render(<ScheduleView />);
    expect(screen.getByText('Schedules that need repair')).toBeTruthy();
    expect(screen.getByText(/cannot be decoded/)).toBeTruthy();
    fireEvent.click(runNow('healthy'));
    expect(runMutation.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'healthy',
        requestKey: expect.any(String),
      }),
      expect.any(Object),
    );
  });

  test('retries both failed scheduler reads and returns to the job list after recovery', async () => {
    bothQueriesFail(await transportErrorFor());
    let resolveJobs!: () => void;
    const jobsPromise = new Promise<void>((resolve) => {
      resolveJobs = resolve;
    });
    const jobsRequest = { promise: jobsPromise, resolve: resolveJobs };
    let resolveStatus!: () => void;
    const statusPromise = new Promise<void>((resolve) => {
      resolveStatus = resolve;
    });
    const statusRequest = { promise: statusPromise, resolve: resolveStatus };
    retryQueries.jobs.mockReturnValue(jobsRequest.promise);
    retryQueries.status.mockReturnValue(statusRequest.promise);
    const { rerender } = render(<ScheduleView />);

    const retry = screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    expect(retryQueries.jobs).toHaveBeenCalledTimes(1);
    expect(retryQueries.status).toHaveBeenCalledTimes(1);

    schedulerHooks.jobs = {
      data: [],
      isLoading: true,
      isError: false,
      error: null,
    };
    schedulerHooks.status = {
      data: undefined,
      isLoading: true,
      isError: false,
      error: null,
    };
    rerender(<ScheduleView />);
    expect(screen.getByText("Couldn't load automations")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBe(retry);
    expect(retry.hasAttribute('disabled')).toBe(true);

    await act(async () => jobsRequest.resolve());
    expect(retry.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText("Couldn't load automations")).toBeTruthy();

    seedTwoRunnableJobs();
    await act(async () => statusRequest.resolve());
    expect(screen.getByText('nightly-digest')).toBeTruthy();
    expect(screen.queryByText("Couldn't load automations")).toBeNull();
  });

  test('an unreachable server is the only case that gets connection advice', async () => {
    bothQueriesFail(await transportErrorFor());
    render(<ScheduleView />);

    expect(screen.getByText("Couldn't load automations")).toBeTruthy();
    expect(
      screen.getByText(
        'Could not connect to the scheduler service. Check that the server is running.',
      ),
    ).toBeTruthy();
  });

  test('a 500 naming a repair command shows that command, not connection advice', async () => {
    // The exact body src-server/routes/operations/scheduler.ts writes when a
    // corrupt ledger surfaces (archive#3220).
    const error = await schedulerClientErrorFor(
      JSON.stringify({
        success: false,
        error:
          'The scheduler ledger is corrupt. Run `station home restore` to recover it.',
      }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    );
    bothQueriesFail(error);
    render(<ScheduleView />);

    expect(screen.getByText("Couldn't load automations")).toBeTruthy();
    expect(
      screen.getByText(
        'The scheduler service answered with HTTP 500: The scheduler ledger is corrupt. Run `station home restore` to recover it.',
      ),
    ).toBeTruthy();
    // The defect this issue is about: advice about a server that answered.
    expect(screen.queryByText(/Check that the server is running/)).toBeNull();
  });

  test('an answered failure with no explanation still refuses to blame the connection', async () => {
    const error = await schedulerClientErrorFor('<html>gateway</html>', {
      status: 502,
      headers: { 'content-type': 'text/html' },
    });
    bothQueriesFail(error);
    render(<ScheduleView />);

    expect(
      screen.getByText(
        'The scheduler service answered with HTTP 502 but gave no reason.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Check that the server is running/)).toBeNull();
  });

  test('when only one query was answered, that answer is what the user reads', async () => {
    // /jobs never reached the server; /status did and explained itself. The
    // answered one is the only error carrying what the server said, so an
    // ordering that just preferred `jobs` would bury the repair instruction.
    schedulerHooks.jobs = {
      data: [],
      isLoading: false,
      isError: true,
      error: await transportErrorFor(),
    };
    schedulerHooks.status = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: await schedulerClientErrorFor(
        JSON.stringify({
          success: false,
          error: 'Scheduler ledger is corrupt. Run `station home restore`.',
        }),
        { status: 500, headers: { 'content-type': 'application/json' } },
      ),
    };
    render(<ScheduleView />);

    expect(
      screen.getByText(
        'The scheduler service answered with HTTP 500: Scheduler ledger is corrupt. Run `station home restore`.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Check that the server is running/)).toBeNull();
  });

  test('negative control: a healthy response renders jobs, not a failure banner', () => {
    schedulerHooks.jobs = {
      data: [
        {
          name: 'nightly-digest',
          provider: 'builtin',
          cron: '0 9 * * *',
          enabled: true,
          prompt: 'summarise',
        },
      ],
      isLoading: false,
      isError: false,
      error: null,
    };
    schedulerHooks.status = {
      data: { providers: { builtin: { running: true, healthy: true } } },
      isLoading: false,
      isError: false,
      error: null,
    };
    render(<ScheduleView />);

    expect(screen.getByText('nightly-digest')).toBeTruthy();
    expect(screen.queryByText("Couldn't load automations")).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('orders automations by the name people read, not the slug, paused last', () => {
    schedulerHooks.jobs.data = [
      {
        name: 'aaa-sort',
        displayName: 'Zebra report',
        provider: 'built-in',
        enabled: true,
        prompt: 'z',
      },
      {
        name: 'zzz-sort',
        displayName: 'Apple report',
        provider: 'built-in',
        enabled: true,
        prompt: 'a',
      },
      {
        name: 'aa-paused',
        displayName: 'Aardvark report',
        provider: 'built-in',
        enabled: false,
        prompt: 'p',
      },
    ];
    render(<ScheduleView />);
    const names = screen
      .getAllByTestId(/^job-row-/)
      .map((row) => row.querySelector('.automations-row__name')?.textContent);
    expect(names).toEqual(['Apple report', 'Zebra report', 'Aardvark report']);
    // Every row, its link to its page and its menu say the display name.
    expect(
      screen.getByRole('button', { name: 'Actions for Zebra report' }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Zebra report' })).toBeTruthy();
    expect(screen.queryByText(/aaa-sort|zzz-sort|aa-paused/)).toBeNull();
  });

  function seedTwoRunnableJobs() {
    schedulerHooks.jobs = {
      data: [
        {
          name: 'nightly-digest',
          provider: 'builtin',
          cron: '0 9 * * *',
          enabled: true,
          prompt: 'summarise',
        },
        {
          name: 'weekly-report',
          provider: 'builtin',
          cron: '0 9 * * 1',
          enabled: true,
          prompt: 'report',
        },
      ],
      isLoading: false,
      isError: false,
      error: null,
    };
    schedulerHooks.status = {
      data: { providers: { builtin: { running: true, healthy: true } } },
      isLoading: false,
      isError: false,
      error: null,
    };
  }

  const starterRun = (logId: string) => ({
    runId: `schedule:built-in:station-starter-check:${logId}`,
    providerId: 'built-in',
    source: 'schedule',
    sourceId: 'station-starter-check',
    status: 'running',
    startedAt: '2026-08-24T00:00:00.000Z',
    updatedAt: '2026-08-24T00:00:00.000Z',
    retryEligible: false,
    attempt: 1,
    metadata: { manual: true },
  });

  function seedStarterJob() {
    schedulerHooks.jobs = {
      data: [
        {
          name: 'station-starter-check',
          provider: 'built-in',
          schedule: { kind: 'every', everyMs: 86_400_000 },
          enabled: false,
          prompt: 'check',
        },
      ],
      isLoading: false,
      isError: false,
      error: null,
    };
  }

  test('a link to one run lands on its automation’s page, keeping the run', async () => {
    seedStarterJob();
    const first = starterRun('run-1');
    schedulerHooks.runs = [first];
    window.history.replaceState({}, '', `/schedule?run=${first.runId}`);
    render(<ScheduleView />);
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith(
        `/automations/station-starter-check?run=${encodeURIComponent(first.runId)}`,
        undefined,
        // Replaces the qualified URL's entry, so one Back leaves the page
        // the link was followed from instead of redirecting forward again.
        { replace: true },
      ),
    );
  });

  test('renders a durable exact run after its owning job is deleted', async () => {
    const run = starterRun('deleted-job-run');
    schedulerHooks.runs = [run];
    window.history.replaceState({}, '', `/schedule?run=${run.runId}`);
    render(<ScheduleView />);
    expect(screen.getByRole('heading', { name: 'Scheduled run' })).toBeTruthy();
    expect(
      screen.getByText('The job was removed, but this run was kept.'),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector('.schedule__log--focused')).toBeTruthy(),
    );
  });

  test('a retained run cannot expose another provider’s same-name monitor or its actions', () => {
    const run = starterRun('retained');
    schedulerHooks.runs = [run];
    seedStarterJob();
    schedulerHooks.jobs.data = [
      {
        name: run.sourceId,
        provider: 'other',
        enabled: false,
        prompt: 'check',
        schedule: { kind: 'every', everyMs: 86400000 },
        monitor: {
          kind: 'github-pull-request',
          objective: 'review-ready',
          target: 'https://github.com/example/repository/pull/1',
          projectId: 'alpha',
          agentId: 'reviewer',
        },
        monitorState: { usageKnown: false, triggerId: 'other-trigger' },
      },
    ];
    window.history.replaceState({}, '', `/schedule?run=${run.runId}`);
    render(<ScheduleView />);
    expect(screen.getByText('reviewer · a review Task')).toBeTruthy();
    const kept = within(screen.getByRole('region', { name: 'Scheduled run' }));
    expect(kept.getByRole('button', { name: 'Output' })).toBeTruthy();
    expect(kept.queryByRole('region', { name: 'Monitor' })).toBeNull();
    expect(
      kept.queryByRole('button', { name: 'Resolve from Task evidence' }),
    ).toBeNull();
  });

  test('renders a deleted automation’s retained run when the link names its log id', async () => {
    const kept = {
      ...starterRun('retained-run-uuid'),
      status: 'completed',
      metadata: { legacyLogId: 'retained-log' },
    };
    schedulerHooks.runs = [kept];
    window.history.replaceState(
      {},
      '',
      '/schedule?run=schedule:built-in:station-starter-check:retained-log',
    );
    render(<ScheduleView />);
    expect(screen.getByRole('heading', { name: 'Scheduled run' })).toBeTruthy();
    expect(screen.queryByText('That run is no longer available.')).toBeNull();
    await waitFor(() =>
      expect(document.querySelector('.schedule__log--focused')).toBeTruthy(),
    );
  });

  test('a log id that belongs to another automation’s run is still missing, not borrowed', () => {
    const other = {
      ...starterRun('other-uuid'),
      sourceId: 'some-other-job',
      status: 'completed',
      metadata: { legacyLogId: 'retained-log' },
    };
    schedulerHooks.runs = [other];
    window.history.replaceState(
      {},
      '',
      '/schedule?run=schedule:built-in:station-starter-check:retained-log',
    );
    render(<ScheduleView />);
    expect(screen.getByText('That run is no longer available.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Scheduled run' })).toBeNull();
  });

  test('recovers an exact receipt read through keyboard Retry without substituting a missing target', async () => {
    seedTwoRunnableJobs();
    schedulerHooks.runsQuery.mockImplementation(useRealRunsQuery);
    const target = starterRun('requested-run');
    const other = starterRun('other-run');
    const authority = {
      apiBase: 'https://station.test',
      authorityKey: 'parent-history-fixture:1',
      isCurrent: () => true,
    };
    let resolveFirst!: (response: Response) => void;
    const firstRead = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    let resolveRetry!: (response: Response) => void;
    const retryRead = new Promise<Response>((resolve) => {
      resolveRetry = resolve;
    });
    const response = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    const unexpected: string[] = [];
    let reads = 0;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const user = userEvent.setup();
    window.history.replaceState({}, '', `/schedule?run=${target.runId}`);
    _setApiBase(authority.apiBase);
    // Declared fixture authority precondition, not evidence of real authentication.
    setClientCredentialResolver(() => ({
      origin: authority.apiBase,
      requestAuthority: authority,
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
        );
        const method = (
          init?.method ?? (input instanceof Request ? input.method : 'GET')
        ).toUpperCase();
        if (
          url.origin === authority.apiBase &&
          method === 'GET' &&
          !url.search &&
          url.pathname === '/api/runs'
        ) {
          reads += 1;
          if (reads === 1) return firstRead;
          if (reads === 2) return retryRead;
        }
        const request = `${method} ${url.href}`;
        unexpected.push(request);
        throw new Error(
          `Unexpected parent history fixture request: ${request}`,
        );
      }),
    );
    const wasOnline = onlineManager.isOnline();
    try {
      onlineManager.setOnline(false);
      render(
        <QueryClientProvider client={client}>
          <section aria-label="Automation parent">
            <ScheduleView />
          </section>
        </QueryClientProvider>,
      );
      const parent = screen.getByRole('region', { name: 'Automation parent' });
      await waitFor(() =>
        expect(client.getQueryState(['runs'])?.fetchStatus).toBe('paused'),
      );
      expect(reads).toBe(0);
      expect(
        within(parent).queryByText(/That run is no longer available/i),
      ).toBeNull();
      expect(
        within(parent).getByLabelText('Loading scheduled run'),
      ).toBeTruthy();
      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(reads).toBe(1));
      expect(
        within(parent).queryByText(/That run is no longer available/i),
      ).toBeNull();
      await act(async () => {
        resolveFirst(
          response(
            { success: false, error: 'Run history storage unavailable' },
            503,
          ),
        );
      });
      await waitFor(() =>
        expect(client.getQueryState(['runs'])?.status).toBe('error'),
      );
      expect(
        within(parent).queryByText(/That run is no longer available/i),
      ).toBeNull();
      expect(document.querySelector('.schedule__log--focused')).toBeNull();
      const refusal = within(parent).getByRole('alert');
      const retry = within(refusal).getByRole('button', { name: 'Retry' });
      expect(new URLSearchParams(window.location.search).get('run')).toBe(
        target.runId,
      );
      for (
        let step = 0;
        step < 20 && document.activeElement !== retry;
        step += 1
      ) {
        await user.tab();
      }
      expect(document.activeElement).toBe(retry);
      await user.keyboard('{Enter}');
      await waitFor(() => expect(reads).toBe(2));
      expect(within(parent).getByRole('alert')).toBe(refusal);
      expect(within(refusal).getByRole('button', { name: 'Retry' })).toBe(
        retry,
      );
      expect(
        retry.hasAttribute('disabled') ||
          retry.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      expect(
        within(parent).queryByText(/That run is no longer available/i),
      ).toBeNull();
      expect(new URLSearchParams(window.location.search).get('run')).toBe(
        target.runId,
      );
      await act(async () => {
        resolveRetry(response({ success: true, data: [target, other] }));
      });
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('data-run-id')).toBe(
          target.runId,
        ),
      );
      expect(within(parent).queryByRole('alert')).toBeNull();
      expect(runMutation.mutate).not.toHaveBeenCalled();
      expect(retryQueries.jobs).not.toHaveBeenCalled();
      expect(retryQueries.status).not.toHaveBeenCalled();
      expect(reads).toBe(2);
      window.history.pushState(
        {},
        '',
        '/schedule?run=schedule:built-in:station-starter-check:missing-run',
      );
      fireEvent(window, new PopStateEvent('popstate'));
      expect(
        within(parent).getByText(/That run is no longer available/i),
      ).toBeTruthy();
      expect(document.querySelector('.schedule__log--focused')).toBeNull();
      expect(unexpected).toEqual([]);
    } finally {
      cleanup();
      resolveFirst(
        response({ success: false, error: 'Fixture released' }, 503),
      );
      resolveRetry(
        response({ success: false, error: 'Fixture released' }, 503),
      );
      await client.cancelQueries();
      client.clear();
      onlineManager.setOnline(wasOnline);
      schedulerHooks.runsQuery.mockImplementation(() => ({
        data: schedulerHooks.runs,
        isLoading: false,
      }));
      setClientCredentialResolver(undefined);
      _setApiBase('');
      vi.unstubAllGlobals();
      expect(unexpected).toEqual([]);
    }
  });

  test.each([
    'schedule:%E0%A4%A:station-starter-check:missing-run',
    'schedule:built-in:%E0%A4%A:missing-run',
    'schedule:built-in:station-starter-check:%E0%A4%A',
  ])('keeps the page usable for a malformed run link: %s', (runId) => {
    seedTwoRunnableJobs();
    schedulerHooks.runs = [starterRun('other-run')];
    window.history.replaceState(
      {},
      '',
      `/automations?run=${encodeURIComponent(runId)}`,
    );

    render(<ScheduleView />);

    expect(screen.getByText(/That run is no longer available/i)).toBeTruthy();
    expect(screen.getByText('nightly-digest')).toBeTruthy();
    expect(document.querySelector('.schedule__log--focused')).toBeNull();
  });

  test('a Run now refused before it started reads Not run in the row, with Retry', async () => {
    seedTwoRunnableJobs();
    runMutation.mutate.mockImplementation((_: unknown, options: any) =>
      options.onError(
        new SchedulerRunRefusedError(
          new StationHttpError(422, 'Provider policy refused this run.'),
          {
            outcome: 'refused',
            message: 'Provider policy refused this run.',
            runId: 'schedule:built-in:nightly-digest:run-2',
          },
        ),
      ),
    );
    render(<ScheduleView />);

    fireEvent.click(runNow('nightly-digest'));
    const row = screen.getByTestId('job-row-nightly-digest');
    expect(await within(row).findByText('Not run')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      within(screen.getByTestId('job-row-weekly-report')).queryByText(
        'Not run',
      ),
    ).toBeNull();
  });

  test('a Run now that started and ended in failure names the run in the row and invites no retry', async () => {
    seedTwoRunnableJobs();
    runMutation.mutate.mockImplementation((_: unknown, options: any) =>
      options.onError(
        new SchedulerRunFailedError(
          new StationHttpError(422, 'Scheduler job failed.'),
          {
            outcome: 'failed',
            message: 'Scheduler job failed.',
            runId: 'schedule:built-in:nightly-digest:run-3',
          },
        ),
      ),
    );
    render(<ScheduleView />);

    fireEvent.click(runNow('nightly-digest'));
    const row = screen.getByTestId('job-row-nightly-digest');
    expect(await within(row).findByText("Ran · didn't work")).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(toast.showToast).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'See run' }));
    expect(navigateMock).toHaveBeenCalledWith(
      '/automations/nightly-digest?run=schedule%3Abuilt-in%3Anightly-digest%3Arun-3',
    );
  });

  test('a Run now whose answer never came reads Couldn’t confirm · Check in the row, never "try again"', async () => {
    seedTwoRunnableJobs();
    runMutation.mutate.mockImplementation((_: unknown, options: any) =>
      options.onError(new StationHttpError(504, 'Gateway Timeout')),
    );
    render(<ScheduleView />);

    fireEvent.click(runNow('nightly-digest'));
    const row = screen.getByTestId('job-row-nightly-digest');
    expect(
      await within(row).findByText("Couldn't confirm", undefined, {
        timeout: 4000,
      }),
    ).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Check' })).toBeTruthy();
    expect(screen.queryByText(/try again/i)).toBeNull();
  });

  test('starts an explicit run directly, with its own request key', () => {
    seedTwoRunnableJobs();
    render(<ScheduleView />);

    fireEvent.click(runNow('nightly-digest'));
    expect(runMutation.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'nightly-digest',
        requestKey: expect.any(String),
      }),
      expect.any(Object),
    );
  });

  test('a pending Run now disables that job only, not every job', () => {
    seedTwoRunnableJobs();
    // The press is on its way: the mutation has not answered.
    runMutation.mutate.mockImplementation(() => undefined);
    render(<ScheduleView />);
    expect(runNow('nightly-digest').disabled).toBe(false);
    closeMenu();
    fireEvent.click(runNow('nightly-digest'));

    expect(runNow('nightly-digest').disabled).toBe(true);
    closeMenu();
    expect(runNow('weekly-report').disabled).toBe(false);
  });

  test('the first failed read, with nothing held, is one Couldn’t load card with one Retry that shows it is working', async () => {
    bothQueriesFail(await transportErrorFor());
    const { rerender } = render(<ScheduleView />);
    expect(screen.getByText("Couldn't load automations")).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    expect(screen.queryByText(/^As of /)).toBeNull();
    // It is the family's compact row in the list's place: under the list's
    // own title, inside its section, never the page-filling card.
    const alert = screen.getByRole('alert');
    expect(alert.querySelector('.empty--compact')).not.toBeNull();
    expect(alert.querySelector('.empty--prominent')).toBeNull();
    const section = alert.closest('section');
    expect(section?.textContent).toContain('All automations');
    schedulerHooks.jobs = { ...schedulerHooks.jobs, isFetching: true };
    rerender(<ScheduleView />);
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry.getAttribute('aria-busy')).toBe('true');
  });

  describe('a refresh that fails after a success keeps the rows it held', () => {
    const HELD_AT = new Date('2026-11-21T16:52:00.000Z').getTime();
    const heldRows = () => {
      seedTwoRunnableJobs();
      schedulerHooks.jobs = {
        ...schedulerHooks.jobs,
        isError: true,
        error: new Error('down'),
        dataUpdatedAt: HELD_AT,
      };
      schedulerHooks.status = {
        ...schedulerHooks.status,
        isError: true,
        error: new Error('down'),
      };
    };
    afterEach(() => onlineManager.setOnline(true));

    test('rows stay, with As of {time} and Refresh; no card replaces the list', () => {
      heldRows();
      render(<ScheduleView />);
      expect(screen.getByText('nightly-digest')).toBeTruthy();
      expect(screen.getByText('weekly-report')).toBeTruthy();
      expect(screen.queryByText("Couldn't load automations")).toBeNull();
      expect(screen.getByRole('status', { name: '' }).textContent).toMatch(
        /^As of .+·Refresh$/,
      );
      // One answer, not the status notice as well.
      expect(
        screen.queryByText(
          "Station couldn't check whether automations are running",
        ),
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(retryQueries.jobs).toHaveBeenCalledTimes(1);
      expect(retryQueries.status).toHaveBeenCalledTimes(1);
    });

    test('the age is in the line of the All automations title, and Next 7 days stays as it was', () => {
      heldRows();
      render(<ScheduleView />);
      const title = screen.getByRole('heading', { name: 'All automations' });
      expect(
        title.nextElementSibling?.classList.contains('held-read-note'),
      ).toBe(true);
      expect(document.querySelectorAll('.held-read-note')).toHaveLength(1);
      // Not above the page's other sections.
      const next = document.querySelector('.automations-section') as Element;
      expect(next.querySelector('.held-read-note')).toBeNull();
    });

    // B3: run history held on this page (a link to a run whose automation was
    // deleted) is the same one note, never a second voice per read.
    const orphanRun = () => {
      const run = starterRun('deleted-job-run');
      window.history.replaceState({}, '', `/schedule?run=${run.runId}`);
      return run;
    };
    const runsRead = (overrides: Record<string, unknown>) => {
      const refetch = vi.fn();
      schedulerHooks.runsQuery.mockImplementation(() => ({
        data: schedulerHooks.runs,
        isLoading: false,
        fetchStatus: 'idle',
        isFetching: false,
        dataUpdatedAt: HELD_AT,
        refetch,
        ...overrides,
      }));
      return refetch;
    };

    test('jobs and runs both failed over held rows: one note, not one per read', () => {
      heldRows();
      schedulerHooks.runs = [orphanRun()];
      runsRead({ error: new Error('runs down') });
      render(<ScheduleView />);
      expect(
        screen.getByText('The job was removed, but this run was kept.'),
      ).toBeTruthy();
      expect(document.querySelectorAll('.held-read-note')).toHaveLength(1);
      expect(document.querySelector('.held-read-note')?.textContent).toMatch(
        /^As of .+·Refresh$/,
      );
      expect(
        screen.queryByText(/couldn.t (refresh|load) run history/i),
      ).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Refresh' })).toHaveLength(
        1,
      );
    });

    test('only the runs read failed over cached runs: As of {time} · Refresh, and Refresh reads the runs again', () => {
      seedTwoRunnableJobs();
      schedulerHooks.runs = [orphanRun()];
      const refetchRuns = runsRead({ error: new Error('runs down') });
      render(<ScheduleView />);
      expect(document.querySelectorAll('.held-read-note')).toHaveLength(1);
      expect(
        screen.queryByText(/couldn.t (refresh|load) run history/i),
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(refetchRuns).toHaveBeenCalledTimes(1);
      // The jobs read answered, so it is not asked again.
      expect(retryQueries.jobs).not.toHaveBeenCalled();
    });

    test('a run link whose history read failed with nothing held is Couldn’t load run history with one Retry', () => {
      seedTwoRunnableJobs();
      window.history.replaceState({}, '', '/schedule?run=schedule:a:b:c');
      schedulerHooks.runs = [];
      runsRead({ data: undefined, error: new Error('runs down') });
      render(<ScheduleView />);
      expect(screen.getByText("Couldn't load run history")).toBeTruthy();
      expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
      expect(document.querySelectorAll('.held-read-note')).toHaveLength(0);
    });

    test('cached runs offline: As of {time}, no button, no failure row', async () => {
      seedTwoRunnableJobs();
      schedulerHooks.runs = [orphanRun()];
      runsRead({});
      await act(async () => onlineManager.setOnline(false));
      render(<ScheduleView />);
      expect(document.querySelector('.held-read-note')?.textContent).toMatch(
        /^As of [^·]+$/,
      );
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(screen.queryByText(/couldn.t (refresh|load)/i)).toBeNull();
    });

    test('Refresh shows it is working while the reads are in flight', () => {
      heldRows();
      schedulerHooks.jobs = { ...schedulerHooks.jobs, isFetching: true };
      render(<ScheduleView />);
      expect(
        screen
          .getByRole('button', { name: 'Refresh' })
          .getAttribute('aria-busy'),
      ).toBe('true');
    });

    test('offline it reads As of {time}, with no Refresh', async () => {
      heldRows();
      await act(async () => onlineManager.setOnline(false));
      render(<ScheduleView />);
      expect(screen.getByText('nightly-digest')).toBeTruthy();
      expect(screen.getByRole('status').textContent).toMatch(/^As of [^·]+$/);
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });
  });

  test('an auth failure whose body is an object never renders [object Object]', async () => {
    // The runtime's own auth boundary answers 401/403/429 and the containment
    // 500 with `{ error: { code: … } }` (runtime-http.ts:95, :340, :446), and
    // both scheduler reads are pairing-scope gated — so this is the shape a
    // paired device with a narrower scope actually receives. `error` is
    // DECLARED string and computed by nobody (archive#3252).
    const error = await schedulerClientErrorFor(
      JSON.stringify({ error: { code: 'insufficient_scope' } }),
      { status: 403, headers: { 'content-type': 'application/json' } },
    );
    bothQueriesFail(error);
    render(<ScheduleView />);

    expect(screen.queryByText(/\[object Object\]/)).toBeNull();
    expect(
      screen.getByText(
        'The scheduler service answered with HTTP 403 but gave no reason.',
      ),
    ).toBeTruthy();
  });
});

describe('Automations list (first-release automations-inbox-01 and -02)', () => {
  const healthy = {
    data: { providers: { 'built-in': { running: true, healthy: true } } },
    isLoading: false,
    isError: false,
    error: null,
  };

  beforeEach(() => {
    toggleMutation.mutate = vi.fn();
    toggleMutation.isPending = false;
    toggleMutation.variables = undefined;
    deleteMutation.mutate = vi.fn();
    deleteMutation.isPending = false;
    deleteMutation.variables = undefined;
    toast.showToast.mockReset();
    window.history.replaceState({}, '', '/automations');
    schedulerHooks.runs = [];
    schedulerHooks.runsQuery.mockImplementation(() => ({
      data: schedulerHooks.runs,
      isLoading: false,
    }));
    schedulerHooks.weeks = {};
    weekReads.mockReset();
    schedulerHooks.status = { ...healthy };
    schedulerHooks.jobs = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
    };
  });

  function job(overrides: Record<string, unknown>) {
    return {
      name: 'digest',
      provider: 'built-in',
      enabled: true,
      prompt: 'Summarize',
      schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'UTC' },
      ...overrides,
    };
  }

  test('loading shows one skeleton for the page', () => {
    schedulerHooks.jobs = {
      data: [],
      isLoading: true,
      isError: false,
      error: null,
    };
    render(<ScheduleView />);
    expect(
      screen.getByRole('status', { name: 'Loading automations' }),
    ).toBeTruthy();
    expect(screen.queryByText('An agent, a task, a time')).toBeNull();
  });

  test('with none, the page explains an automation, offers the four templates and two chat examples', () => {
    render(<ScheduleView />);
    expect(
      screen.getByRole('heading', { name: 'An agent, a task, a time' }),
    ).toBeTruthy();
    const parts = screen.getByRole('list', { name: 'For example' });
    expect(within(parts).getAllByRole('listitem')).toHaveLength(3);
    for (const [name, text, when] of [
      [
        'Daily repo digest',
        'Merged commits, open pull requests and failing checks since the last run.',
        'Weekdays at 8:00 AM',
      ],
      [
        'Check back on open work',
        'Goes back over open work in a chat: what is unfinished and what should happen next.',
        'Weekdays at 4:00 PM',
      ],
      [
        'Weekly dependency check',
        "Updates and security advisories for a project's dependencies, most urgent first.",
        'Mondays at 9:00 AM',
      ],
      [
        'Stale pull requests',
        'Pull requests with no activity for a week, with a next step for each.',
        'Fridays at 2:00 PM',
      ],
    ])
      expect(
        screen.getByRole('button', { name: new RegExp(`^${name}`) })
          .textContent,
      ).toBe(`${name}${text} ${when}`);
    expect(
      screen.getByText(/Every morning, tell me which tests failed/),
    ).toBeTruthy();
    expect(
      screen.getByText(/Remind me Friday to review open pull requests/),
    ).toBeTruthy();
    // No tiles, tabs or table chrome on an empty page.
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByText(/success rate|total runs/i)).toBeNull();
  });

  test('a row says the agent name only once when the engine has the same name', () => {
    schedulerHooks.jobs.data = [
      job({ target: { kind: 'dedicated', agent: 'opencode' } }),
    ];
    render(<ScheduleView />);
    const row = screen.getByTestId('job-row-digest');
    expect(within(row).getByText('OpenCode · its own chat')).toBeTruthy();
  });

  test('a row says the schedule, the next run, recent outcomes, status and who runs it', () => {
    schedulerHooks.jobs.data = [
      job({
        displayName: 'Daily repo digest',
        target: { kind: 'dedicated', agent: 'helper' },
        nextRun: '2026-11-23T08:00:00.000Z',
        lastRun: '2026-11-20T08:00:00.000Z',
        recentOutcomes: {
          outcomes: ['worked', 'skipped', 'worked', 'failed', 'unknown'],
          more: true,
        },
      }),
    ];
    render(<ScheduleView />);
    const row = screen.getByTestId('job-row-digest');
    expect(
      within(row).getByText('Release helper · Codex · its own chat'),
    ).toBeTruthy();
    expect(within(row).getByText(/^Weekdays at 8:00 AM/)).toBeTruthy();
    expect(within(row).getByText(/^Next: /)).toBeTruthy();
    expect(
      within(row).getByRole('img', {
        name: 'Last 5 runs: 2 worked, 1 failed, 1 skipped, 1 outcome unknown',
      }).children,
    ).toHaveLength(5);
    expect(within(row).getByText('Active')).toBeTruthy();
    expect(within(row).queryByRole('alert')).toBeNull();
    // The legend names Unknown only because a row shows one.
    expect(
      within(screen.getByRole('list', { name: 'Run outcomes' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Worked', 'Failed', 'Skipped', 'Unknown']);
  });

  test('outcomes the list read did not carry are unknown, not "no runs"', () => {
    schedulerHooks.jobs.data = [
      job({ name: 'older-host' }),
      job({ name: 'never-ran', recentOutcomes: { outcomes: [], more: false } }),
    ];
    render(<ScheduleView />);
    expect(
      within(screen.getByTestId('job-row-older-host')).getByText(
        'Recent runs unknown',
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('job-row-never-ran')).getByText('No runs yet'),
    ).toBeTruthy();
  });

  test('a run held up by a question says so, first in the list, on every load', () => {
    const chat = 'conversation:opening-hours';
    schedulerHooks.jobs.data = [
      job({ name: 'a-first', displayName: 'A first' }),
      job({
        name: 'opening-hours',
        displayName: 'Opening hours',
        target: { kind: 'dedicated', agent: 'helper', conversationId: chat },
        recentOutcomes: { outcomes: [], more: false },
      }),
    ];
    const [, asking] = schedulerHooks.jobs.data as { provider: string }[];
    const running = {
      source: 'schedule',
      status: 'running',
      providerId: asking!.provider,
      sourceId: 'opening-hours',
      startedAt: '2026-11-23T08:00:00.000Z',
    };
    schedulerHooks.runs = [running];
    waitingChats.ids = [chat];
    try {
      const view = render(<ScheduleView />);
      const row = screen.getByTestId('job-row-opening-hours');
      expect(within(row).getByText('Waiting for you')).toBeTruthy();
      expect(within(row).queryByText('Active')).toBeNull();
      expect(within(row).queryByText('No runs yet')).toBeNull();
      const names = () =>
        screen.getAllByTestId(/^job-row-/).map((item) => item.dataset.testid);
      expect(names()).toEqual(['job-row-opening-hours', 'job-row-a-first']);

      // Answered: it goes on, and nothing asks any more.
      waitingChats.ids = [];
      schedulerHooks.runs = [{ ...running }];
      view.unmount();
      render(<ScheduleView />);
      expect(
        within(screen.getByTestId('job-row-opening-hours')).getByText(
          'Running',
        ),
      ).toBeTruthy();
      expect(names()).toEqual(['job-row-a-first', 'job-row-opening-hours']);
    } finally {
      waitingChats.ids = [];
      schedulerHooks.runs = [];
    }
  });

  test('a flagged row says its last run once, in the flag, with no "Last run failed" line beside it', () => {
    schedulerHooks.jobs.data = [
      job({
        name: 'failing',
        consecutiveFailures: 1,
        recentOutcomes: { outcomes: ['worked', 'failed'], more: false },
      }),
      job({
        name: 'fine',
        consecutiveFailures: 0,
        recentOutcomes: { outcomes: ['worked', 'failed'], more: false },
      }),
    ];
    render(<ScheduleView />);
    const failing = screen.getByTestId('job-row-failing');
    expect(within(failing).getByText(/Last run didn't work/)).toBeTruthy();
    expect(within(failing).queryByText('Last run failed')).toBeNull();
    expect(failing.querySelector('.automations-row__last-outcome')).toBeNull();
    // An unflagged row keeps its line: the flag is the only thing that
    // takes its place.
    expect(
      within(screen.getByTestId('job-row-fine')).getByText('Last run failed'),
    ).toBeTruthy();
  });

  test('failures are a flag beside Active; Station pausing itself is a flag beside Paused', () => {
    schedulerHooks.jobs.data = [
      job({ name: 'failing', consecutiveFailures: 2 }),
      job({
        name: 'self-paused',
        enabled: false,
        consecutiveFailures: 5,
        pausedItself: { failures: 5, at: '2026-11-22T02:00:00.000Z' },
      }),
      job({ name: 'person-paused', enabled: false }),
    ];
    render(<ScheduleView />);
    const failing = screen.getByTestId('job-row-failing');
    expect(within(failing).getByText(/Last 2 runs didn't work/)).toBeTruthy();
    expect(within(failing).getByText('Active')).toBeTruthy();
    const selfPaused = screen.getByTestId('job-row-self-paused');
    expect(
      within(selfPaused).getByText(
        /Paused itself after 5 runs that didn't work/,
      ),
    ).toBeTruthy();
    expect(within(selfPaused).queryByText(/Last 5 runs/)).toBeNull();
    expect(within(selfPaused).getByText('Paused')).toBeTruthy();
    expect(within(selfPaused).getByText("Won't run while paused")).toBeTruthy();
    const personPaused = screen.getByTestId('job-row-person-paused');
    expect(within(personPaused).getByText('Paused')).toBeTruthy();
    expect(within(personPaused).queryByText(/Paused itself/)).toBeNull();
  });

  test('the row menu holds Run now, Pause, Edit, Duplicate and Delete; Pause and Resume toggle', () => {
    const toggle = vi.fn();
    toggleMutation.mutate = toggle;
    schedulerHooks.jobs.data = [
      job({ name: 'on', displayName: 'On job' }),
      job({ name: 'off', displayName: 'Off job', enabled: false }),
    ];
    render(<ScheduleView />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for On job' }));
    expect(
      screen.getAllByRole('menuitem').map((item) => item.textContent),
    ).toEqual(['Run now', 'Pause', 'Edit', 'Duplicate', 'Delete']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pause' }));
    expect(toggle).toHaveBeenCalledWith(
      { target: 'on', enabled: false },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for Off job' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Resume' }));
    expect(toggle).toHaveBeenCalledWith(
      { target: 'off', enabled: true },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    // Status is a word, not a control.
    expect(screen.queryByRole('button', { name: /^(on|off)$/i })).toBeNull();
  });

  test('a missing Project holds the row, and Delete still names the original job', () => {
    schedulerHooks.jobs.data = [
      job({
        projectId: 'retired',
        projectHold: 'unavailable',
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'residual-id' },
      }),
    ];
    render(<ScheduleView />);
    const row = within(screen.getByTestId('job-row-digest'));
    expect(row.getByText('Held')).toBeTruthy();
    expect(row.getByText('Project unavailable')).toBeTruthy();
    fireEvent.click(row.getByRole('button', { name: 'Actions for digest' }));
    expect(
      (screen.getByRole('menuitem', { name: 'Run now' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(deleteMutation.mutate).toHaveBeenCalledWith(
      { target: 'digest', jobId: 'residual-id' },
      expect.any(Object),
    );
  });

  test('a one-time automation that has run reads Done, offers no Pause or Resume, and sorts last', () => {
    const at = Date.now() - 3_600_000;
    schedulerHooks.jobs.data = [
      job({
        name: 'once',
        displayName: 'Aaa once',
        enabled: false,
        schedule: { kind: 'at', timeMs: at, deleteAfterRun: true },
        lastRun: new Date(at + 2_000).toISOString(),
        recentOutcomes: { outcomes: ['worked'], more: false },
      }),
      job({ name: 'paused', displayName: 'Zz paused', enabled: false }),
      job({ name: 'active', displayName: 'Mm active' }),
    ];
    render(<ScheduleView />);
    expect(
      screen
        .getAllByTestId(/^job-row-/)
        .map((row) => row.querySelector('.automations-row__name')?.textContent),
    ).toEqual(['Mm active', 'Zz paused', 'Aaa once']);
    const row = screen.getByTestId('job-row-once');
    expect(within(row).getByText('Done')).toBeTruthy();
    expect(within(row).getByText(/^Ran /)).toBeTruthy();
    expect(within(row).queryByText("Won't run while paused")).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for Aaa once' }),
    );
    expect(
      screen.getAllByRole('menuitem').map((item) => item.textContent),
    ).toEqual(['Run now', 'Edit', 'Duplicate', 'Delete']);
  });

  test('a failed pause or resume says so on the page, and a refused delete says so in its dialog', async () => {
    schedulerHooks.jobs.data = [
      job({ name: 'on', displayName: 'On job' }),
      job({ name: 'off', displayName: 'Off job', enabled: false }),
    ];
    const refuse = (_: unknown, options: { onError: (e: Error) => void }) =>
      options.onError(new Error('Scheduler storage is unavailable.'));
    toggleMutation.mutate = vi.fn(refuse);
    deleteMutation.mutate = vi.fn(
      (_: unknown, options: { onError: (e: Error) => void }) =>
        options.onError(
          new StationHttpError(409, 'Scheduler storage is unavailable.', {
            persisted: false,
          }),
        ),
    );
    render(<ScheduleView />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for On job' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pause' }));
    const pauseError = within(screen.getByRole('alert')).getByText(
      /^Couldn't pause 'On job': /,
    );
    expect(toast.showToast).toHaveBeenLastCalledWith(pauseError.textContent, {
      tone: 'error',
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for Off job' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Resume' }));
    expect(screen.getByRole('alert').textContent).toMatch(
      /^Couldn't resume 'Off job': /,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for Off job' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Not deleted')).toBeTruthy();
    expect(
      screen.getByTitle('It said: Scheduler storage is unavailable.'),
    ).toBeTruthy();
  });

  test('automations that share a name are told apart by a Created date, and unique names carry none', ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date('2026-12-05T12:00:00Z'),
    });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    schedulerHooks.jobs.data = [
      job({
        name: 'weekly-brief',
        displayName: 'Weekly brief',
        createdAt: '2026-11-01T12:00:00.000Z',
      }),
      job({
        name: 'weekly-brief-2',
        displayName: 'weekly brief',
        createdAt: '2026-11-20T12:00:00.000Z',
      }),
      job({
        name: 'solo',
        displayName: 'Only one',
        createdAt: '2026-11-02T12:00:00.000Z',
      }),
    ];
    render(<ScheduleView />);
    const created = (testId: string) =>
      within(screen.getByTestId(testId)).queryByText(/^Created /)?.textContent;
    expect(created('job-row-weekly-brief')).toMatch(/^Created Nov 1$/);
    expect(created('job-row-weekly-brief-2')).toMatch(/^Created Nov 20$/);
    expect(created('job-row-solo')).toBeUndefined();
  });

  test('while a pause or delete is in flight the row says so and its menu waits', () => {
    schedulerHooks.jobs.data = [
      job({ name: 'on', displayName: 'On job' }),
      job({ name: 'gone', displayName: 'Gone job' }),
    ];
    toggleMutation.isPending = true;
    toggleMutation.variables = { target: 'on', enabled: false };
    const { rerender } = render(<ScheduleView />);
    const row = screen.getByTestId('job-row-on');
    expect(within(row).getByText('Pausing…')).toBeTruthy();
    expect(row.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for On job' }));
    expect(
      (screen.getByRole('menuitem', { name: 'Pause' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('menuitem', { name: 'Delete' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    closeMenu();
    toggleMutation.isPending = false;
    deleteMutation.isPending = true;
    deleteMutation.variables = 'gone';
    rerender(<ScheduleView />);
    expect(
      within(screen.getByTestId('job-row-gone')).getByText('Deleting…'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('job-row-on')).queryByText('Pausing…'),
    ).toBeNull();
  });

  test('cancelling a delete returns focus to the row’s ⋯', async () => {
    schedulerHooks.jobs.data = [job({ displayName: 'Daily briefing' })];
    render(<ScheduleView />);
    const trigger = screen.getByRole('button', {
      name: 'Actions for Daily briefing',
    });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(deleteMutation.mutate).not.toHaveBeenCalled();
  });

  test('deleting asks first, naming the display name', () => {
    schedulerHooks.jobs.data = [job({ displayName: 'Daily briefing' })];
    render(<ScheduleView />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for Daily briefing' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(
      screen.getByRole('alertdialog', { name: 'Delete “Daily briefing”?' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'It won’t run again. Its chat and past results stay where they are.',
      ),
    ).toBeTruthy();
    // The reversible step sits beside it; choosing it pauses, never deletes.
    fireEvent.click(screen.getByRole('button', { name: 'Pause instead' }));
    expect(toggleMutation.mutate).toHaveBeenCalledWith(
      { target: 'digest', enabled: false },
      expect.any(Object),
    );
    expect(deleteMutation.mutate).not.toHaveBeenCalled();
  });

  test('the filter appears only past 15 automations', () => {
    schedulerHooks.jobs.data = Array.from({ length: 15 }, (_, index) =>
      job({ name: `job-${index}`, displayName: `Report ${index}` }),
    );
    const { unmount } = render(<ScheduleView />);
    expect(screen.queryByPlaceholderText('Filter automations…')).toBeNull();
    unmount();
    schedulerHooks.jobs.data = Array.from({ length: 16 }, (_, index) =>
      job({ name: `job-${index}`, displayName: `Report ${index}` }),
    );
    render(<ScheduleView />);
    fireEvent.change(screen.getByPlaceholderText('Filter automations…'), {
      target: { value: 'Report 12' },
    });
    expect(screen.getAllByTestId(/^job-row-/)).toHaveLength(1);
    // A query that matches nothing says so and offers to clear it.
    fireEvent.change(screen.getByPlaceholderText('Filter automations…'), {
      target: { value: 'no such automation' },
    });
    expect(screen.queryAllByTestId(/^job-row-/)).toHaveLength(0);
    expect(
      screen.getByText('Nothing in automations matches “no such automation”'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    expect(screen.getAllByTestId(/^job-row-/)).toHaveLength(16);
  });

  test('a stopped scheduler is a notice, and a healthy one says nothing', () => {
    schedulerHooks.jobs.data = [job({})];
    schedulerHooks.status = {
      ...healthy,
      data: { providers: { 'built-in': { running: false, healthy: false } } },
    };
    const { unmount } = render(<ScheduleView />);
    expect(
      screen.getByText("Automations aren't running: the scheduler is stopped."),
    ).toBeTruthy();
    unmount();
    schedulerHooks.status = {
      ...healthy,
      data: {
        providers: {
          'built-in': {
            running: true,
            healthy: false,
            lastTickAt: new Date(Date.now() - 10 * 60_000).toISOString(),
          },
        },
      },
    };
    const stale = render(<ScheduleView />);
    expect(screen.getByText(/Automations aren't running on time/)).toBeTruthy();
    stale.unmount();
    schedulerHooks.status = { ...healthy };
    render(<ScheduleView />);
    expect(screen.queryByText(/Automations aren't running/)).toBeNull();
    expect(screen.queryByText(/Healthy/)).toBeNull();
  });

  test('a failed status read keeps the list and offers a retry', () => {
    schedulerHooks.jobs.data = [job({ displayName: 'Daily briefing' })];
    schedulerHooks.status = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('nope'),
    };
    render(<ScheduleView />);
    expect(
      screen.getByText(
        "Station couldn't check whether automations are running",
      ),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Daily briefing' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retryQueries.status).toHaveBeenCalled();
  });
});

describe('Next 7 days', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    schedulerHooks.weeks = {};
    weekReads.mockReset();
    schedulerHooks.status = {
      data: { providers: { 'built-in': { running: true, healthy: true } } },
      isLoading: false,
      isError: false,
      error: null,
    };
  });
  afterEach(() => vi.useRealTimers());

  function seed(
    jobs: Array<Record<string, unknown>>,
    weeks: Record<string, Array<Record<string, unknown>>>,
  ) {
    schedulerHooks.jobs = {
      data: jobs,
      isLoading: false,
      isError: false,
      error: null,
    };
    for (const [start, data] of Object.entries(weeks))
      schedulerHooks.weeks[start] = { data, isLoading: false, isError: false };
  }

  test('an empty week has one message for both layouts', () => {
    vi.setSystemTime(new Date('2026-11-23T12:00:00.000Z'));
    const digest = {
      name: 'digest',
      provider: 'built-in',
      enabled: false,
      prompt: 'Summarize',
      weekOccurrences: { times: [], truncated: false },
    };
    seed([digest], { '2026-11-23': [digest] });
    render(<ScheduleView />);
    expect(
      screen.getByText('Nothing scheduled in the next 7 days'),
    ).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Next 7 days' })).toBeNull();
    expect(screen.queryByText('Nothing scheduled')).toBeNull();
  });

  test('reads this week and next, starts today, names automations by display name, and bounds each day', () => {
    // Saturday 21 November 2026, noon UTC.
    vi.setSystemTime(new Date('2026-11-21T12:00:00.000Z'));
    const base = { provider: 'built-in', enabled: true, prompt: 'x' };
    const digest = {
      ...base,
      name: 'digest',
      displayName: 'Daily repo digest',
    };
    const busy = Array.from({ length: 5 }, (_, index) => ({
      ...base,
      name: `busy-${index}`,
      displayName: `Busy ${index}`,
    }));
    seed([digest, ...busy], {
      '2026-11-16': [
        {
          ...digest,
          weekOccurrences: {
            // Earlier today is over; later today is ahead.
            times: ['2026-11-21T08:00:00.000Z', '2026-11-21T16:00:00.000Z'],
            truncated: false,
          },
        },
        ...busy.map((job) => ({
          ...job,
          weekOccurrences: { times: [], truncated: false },
        })),
      ],
      '2026-11-23': [
        {
          ...digest,
          weekOccurrences: {
            // Saturday 28 is the eighth day: outside the window.
            times: ['2026-11-23T08:00:00.000Z', '2026-11-28T08:00:00.000Z'],
            truncated: false,
          },
        },
        ...busy.map((job, index) => ({
          ...job,
          weekOccurrences: {
            times: [`2026-11-24T1${index}:00:00.000Z`],
            truncated: false,
          },
        })),
      ],
    });
    render(<ScheduleView />);
    expect(weekReads.mock.calls.map(([start]) => start)).toContain(
      '2026-11-23',
    );
    expect(weekReads.mock.calls.map(([start]) => start)).toContain(
      '2026-11-16',
    );
    const week = screen.getByRole('list', { name: 'Next 7 days' });
    const days = within(week).getAllByRole('listitem', {
      name: /2026|November/,
    });
    expect(days).toHaveLength(7);
    const today = days[0]!;
    expect(today.getAttribute('aria-label')).toMatch(/^Today/);
    expect(within(today).getAllByText('Daily repo digest')).toHaveLength(1);
    expect(within(today).getByRole('time').getAttribute('datetime')).toBe(
      '2026-11-21T16:00:00.000Z',
    );
    expect(days[1]!.getAttribute('aria-label')).toMatch(/Nothing scheduled$/);
    // Five runs on Tuesday: three shown, then "2 more".
    const tuesday = days[3]!;
    expect(within(tuesday).getAllByText(/^Busy /)).toHaveLength(3);
    expect(within(tuesday).getByText('2 more')).toBeTruthy();
    expect(
      within(week)
        .getAllByRole('time')
        .some(
          (time) =>
            time.getAttribute('datetime') === '2026-11-28T08:00:00.000Z',
        ),
    ).toBe(false);
    // On a phone: the next three, and how many more.
    const nextUp = screen.getByRole('list', { name: 'Next up' });
    expect(
      within(nextUp).getAllByText(/^(Daily repo digest|Busy \d)$/),
    ).toHaveLength(3);
    expect(within(nextUp).getByText('4 more in the next 7 days')).toBeTruthy();
    expect(screen.queryByText('digest', { exact: true })).toBeNull();
  });

  test('a forecast the server did not give is unknown, not an empty week', () => {
    vi.setSystemTime(new Date('2026-11-21T12:00:00.000Z'));
    const job = {
      name: 'older',
      provider: 'built-in',
      enabled: true,
      prompt: 'x',
    };
    seed([job], { '2026-11-16': [job], '2026-11-23': [job] });
    render(<ScheduleView />);
    expect(screen.getByText("The next 7 days can't be shown")).toBeTruthy();
    expect(screen.queryByText(/Nothing scheduled/)).toBeNull();
    expect(screen.getByRole('link', { name: 'older' })).toBeTruthy();
  });

  test('one run keeps the week, labels six empty days and opens its automation’s page', async () => {
    vi.setSystemTime(new Date('2026-11-21T12:00:00.000Z'));
    const digest = {
      name: 'digest',
      displayName: 'Daily repo digest',
      provider: 'built-in',
      enabled: true,
      prompt: 'x',
    };
    seed([digest], {
      '2026-11-16': [
        {
          ...digest,
          weekOccurrences: {
            times: ['2026-11-21T16:00:00.000Z'],
            truncated: false,
          },
        },
      ],
      '2026-11-23': [
        { ...digest, weekOccurrences: { times: [], truncated: false } },
      ],
    });
    render(<ScheduleView />);
    const week = screen.getByRole('list', { name: 'Next 7 days' });
    expect(week.children).toHaveLength(7);
    expect(
      within(week).getAllByRole('listitem', { name: /Nothing scheduled$/ }),
    ).toHaveLength(6);
    expect(screen.queryByText(/Nothing scheduled/)).toBeNull();
    const chip = within(week).getByRole('button', {
      name: /Daily repo digest/,
    });
    expect(chip.getAttribute('title')).toMatch(/ Daily repo digest$/);
    // Its name says the day, so a week of the same automation is told apart.
    expect(chip.textContent).toMatch(/^Today, .* Daily repo digest$/);
    fireEvent.click(chip);
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith('/automations/digest'),
    );
  });
});
