/**
 * @vitest-environment jsdom
 *
 * Run now from the automation list is the same keyed, truthful operation as on
 * the automation's own page (`useRunNow`): each press carries its own request
 * key and the id of the job it was made for; the row's status slot says how it
 * ended (Couldn't confirm · Check, Ran · didn't work with See run); Check
 * sends the key again only while the Station advertises replay and the key is
 * inside its window, and otherwise only reads; and Run now stays off while the
 * outcome is unsettled.
 */

import {
  SchedulerRunFailedError,
  StationHttpError,
} from '@kontourai/station-sdk';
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

const providers = vi.hoisted(() => ({
  capabilities: ['request-key-replay'] as string[],
  requestKeyReplayMs: (7 * 24 * 60 * 60 * 1000) as number | undefined,
}));
const store = vi.hoisted(() => ({
  jobs: [] as Array<Record<string, unknown>>,
  running: false,
}));
const refetchRuns = vi.hoisted(() => vi.fn());
const runMutation = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
const navigateMock = vi.hoisted(() => vi.fn());
const markErrorShown = vi.hoisted(() => vi.fn());
const inert = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  variables: undefined,
}));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => null,
}));
vi.mock('../components/scheduler/scheduleValue', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('../components/scheduler/scheduleValue')
    >();
  return { ...original, browserTimeZone: () => 'UTC' };
});
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [
    { slug: 'helper', name: 'Release helper', engineDisplayName: 'Codex' },
  ],
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [],
    isLoading: false,
    isConfirmedLoaded: true,
  }),
}));
vi.mock('../hooks/useWaitingChats', () => ({
  useWaitingChats: () => new Set<string>(),
}));

vi.mock('../hooks/useScheduler', () => ({
  useSchedulerJobs: (weekStart?: string) => ({
    data: store.jobs.map((entry) => ({
      ...entry,
      ...(weekStart === undefined
        ? {}
        : { weekOccurrences: { times: [], truncated: false } }),
    })),
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useSchedulerStatus: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useSchedulerStats: () => ({ data: undefined, isLoading: false }),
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
  useRunsQuery: () => ({
    data: [],
    isLoading: false,
    isPending: false,
    isError: false,
    error: null,
    errorUpdatedAt: 0,
    fetchStatus: 'idle',
    refetch: refetchRuns,
  }),
  useFetchRunOutputRef: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useSchedulerEvents: () => ({
    isRunning: () => store.running,
    markErrorShown,
    getMissedCount: () => 0,
  }),
  useRunJob: () => runMutation,
  useToggleJob: () => inert,
  useDeleteJob: () => inert,
  useEditJob: () => ({ ...inert, reset: vi.fn(), error: null }),
  useScheduledConversationTargetCapability: () => ({ data: true }),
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
vi.mock('../contexts/ToastContext', () => ({ useToast: () => toast }));

import { ScheduleView } from '../views/ScheduleView';

type Callbacks = {
  onSuccess: () => void;
  onError: (error: Error) => void;
};
const HOUR = 60 * 60 * 1000;
const START = Date.parse('2026-12-01T10:00:00Z');

const digest = (overrides: Record<string, unknown> = {}) => ({
  name: 'digest',
  enabled: true,
  provider: 'built-in',
  prompt: 'Summarize what changed.',
  unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-id-1' },
  ...overrides,
});
const failedRun = () =>
  new SchedulerRunFailedError(
    new StationHttpError(422, 'Scheduler job failed.'),
    {
      outcome: 'failed',
      message: 'Scheduler job failed.',
      runId: 'schedule:built-in:digest:run-9',
    },
  );
const timedOut = () => new StationHttpError(504, 'Gateway Timeout') as Error;

const row = () => screen.getByTestId('job-row-digest');

test('the list describes a running automation as Running', () => {
  store.running = true;
  render(<ScheduleView />);
  expect(within(row()).getByText('Running')).toBeTruthy();
});
function menuRunNow(): HTMLButtonElement {
  fireEvent.click(screen.getByRole('button', { name: /^Actions for / }));
  return screen.getByRole('menuitem', { name: 'Run now' }) as HTMLButtonElement;
}
const pressRunNow = () => fireEvent.click(menuRunNow());
const runNowOff = () => {
  const item = menuRunNow();
  const off = item.disabled || item.getAttribute('aria-disabled') === 'true';
  fireEvent.keyDown(document, { key: 'Escape' });
  return off;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  window.history.replaceState({}, '', '/schedule');
  store.jobs = [digest()];
  store.running = false;
  providers.capabilities = ['request-key-replay'];
  providers.requestKeyReplayMs = 7 * 24 * 60 * 60 * 1000;
  runMutation.mutate.mockReset();
  inert.mutate.mockReset();
  runMutation.isPending = false;
  refetchRuns.mockReset().mockResolvedValue({ isError: false, data: [] });
  toast.showToast.mockReset();
  navigateMock.mockReset();
  markErrorShown.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test('a failed pause offers one next step to open the affected automation', () => {
  inert.mutate.mockImplementationOnce((_: unknown, options: Callbacks) =>
    options.onError(new Error('The connection closed.')),
  );
  render(<ScheduleView />);
  fireEvent.click(screen.getByRole('button', { name: /^Actions for / }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Pause' }));

  const failure = within(screen.getByRole('alert'));
  expect(failure.getByText(/Couldn't pause 'digest'/)).toBeTruthy();
  expect(failure.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(failure.getByRole('button', { name: 'Open automation' }));
  expect(navigateMock).toHaveBeenCalledWith('/automations/digest');
});

describe('Run now from the automation list', () => {
  test('a press sends its own request key, the job name and the job id, and a started run is a toast', () => {
    runMutation.mutate.mockImplementationOnce(
      (_: unknown, options: Callbacks) => options.onSuccess(),
    );
    render(<ScheduleView />);
    pressRunNow();
    expect(runMutation.mutate).toHaveBeenCalledTimes(1);
    expect(runMutation.mutate.mock.calls[0]![0]).toEqual({
      target: 'digest',
      requestKey: expect.any(String),
      jobId: 'job-id-1',
    });
    expect(toast.showToast).toHaveBeenCalledWith("Started a run of 'digest'.", {
      tone: 'success',
    });
  });

  test('when the outcome is unknown the row reads Couldn’t confirm · Check, and Run now stays off', async () => {
    runMutation.mutate.mockImplementationOnce(
      (_: unknown, options: Callbacks) => options.onError(timedOut()),
    );
    render(<ScheduleView />);
    pressRunNow();
    const chip = await screen.findByText("Couldn't confirm", undefined, {
      timeout: 4000,
    });
    expect(row().contains(chip)).toBe(true);
    expect(within(row()).getByRole('button', { name: 'Check' })).toBeTruthy();
    expect(runNowOff()).toBe(true);
    // The old guidance, which kept nothing to Check, is gone.
    expect(toast.showToast).not.toHaveBeenCalled();
    expect(markErrorShown).toHaveBeenCalledWith('digest');
  });

  test('Check inside the window sends the same key again', async () => {
    runMutation.mutate
      .mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(timedOut()),
      )
      .mockImplementationOnce((_: unknown, options: Callbacks) =>
        options.onError(failedRun()),
      );
    render(<ScheduleView />);
    pressRunNow();
    await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 });
    vi.setSystemTime(START + 3 * HOUR);
    fireEvent.click(within(row()).getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(runMutation.mutate).toHaveBeenCalledTimes(2));
    const [first, second] = runMutation.mutate.mock.calls.map(
      (call) => call[0],
    );
    expect(first.requestKey).toEqual(expect.any(String));
    expect(second).toEqual(first);
    expect(await screen.findByText("Ran · didn't work")).toBeTruthy();
  });

  test.each([
    [
      'past the window, less the hour’s margin',
      START + 7 * 24 * HOUR - 30 * 60_000,
      undefined,
    ],
    ['a day beyond the window', START + 15 * 24 * HOUR, undefined],
    ['with no window advertised', START + 1000, 'no-window'],
    ['on a Station that does not replay keys', START + 1000, 'no-replay'],
  ] as const)(
    'Check %s only reads, and sends nothing',
    async (_name, at, mode) => {
      if (mode === 'no-window') providers.requestKeyReplayMs = undefined;
      if (mode === 'no-replay') providers.capabilities = [];
      runMutation.mutate.mockImplementationOnce(
        (_: unknown, options: Callbacks) => options.onError(timedOut()),
      );
      render(<ScheduleView />);
      pressRunNow();
      await screen.findByText("Couldn't confirm", undefined, { timeout: 4000 });
      refetchRuns.mockClear();
      vi.setSystemTime(at);
      fireEvent.click(within(row()).getByRole('button', { name: 'Check' }));
      await waitFor(() => expect(refetchRuns).toHaveBeenCalled());
      expect(
        await screen.findByText("Couldn't confirm", undefined, {
          timeout: 4000,
        }),
      ).toBeTruthy();
      expect(runMutation.mutate).toHaveBeenCalledTimes(1);
      expect(runNowOff()).toBe(true);
    },
  );

  test('a run that started and ended in failure reads Ran · didn’t work with See run, never a retry', async () => {
    runMutation.mutate.mockImplementationOnce(
      (_: unknown, options: Callbacks) => options.onError(failedRun()),
    );
    render(<ScheduleView />);
    pressRunNow();
    const chip = await screen.findByText("Ran · didn't work");
    expect(row().contains(chip)).toBe(true);
    expect(within(row()).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(toast.showToast).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(row()).getByRole('button', { name: 'See run' }));
    });
    expect(navigateMock).toHaveBeenCalledWith(
      '/automations/digest?run=schedule%3Abuilt-in%3Adigest%3Arun-9',
    );
    expect(runMutation.mutate).toHaveBeenCalledTimes(1);
  });
});
