/**
 * @vitest-environment jsdom
 *
 * One automation's own page (first-release automations-inbox-03, -05, -07):
 * When, What it does, Runs with their way into the chat, Who runs it and the
 * two real limits; the notice and its one step when Station paused it; and
 * the delete confirmation that offers Pause instead.
 */
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  jobs: [] as Array<Record<string, unknown>>,
  runs: [] as Array<Record<string, unknown>>,
  jobsError: false,
  preview: undefined as string[] | undefined,
  agents: [] as Array<Record<string, unknown>>,
}));
const run = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const toggle = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const remove = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const fetchOutput = vi.hoisted(() => ({
  mutate: vi.fn(),
  mutateAsync: vi.fn(),
  isPending: false,
}));
const navigate = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
const openConversation = vi.hoisted(() => vi.fn());

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => null,
}));
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => state.agents }));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [{ id: 'project-1', slug: 'notes', name: 'Notes API' }],
  }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate, updateParams: vi.fn() }),
}));
vi.mock('../contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('../contexts/open-chats-store', () => ({
  openChatsStore: { openConversation },
}));
vi.mock('../hooks/useScheduler', () => ({
  useSchedulerJobs: () => ({
    data: state.jobs,
    isLoading: false,
    isError: state.jobsError,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useRunsQuery: () => ({
    data: state.runs,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  usePreviewSchedule: () => ({ data: state.preview }),
  useSchedulerEvents: () => ({
    isRunning: () => false,
    markErrorShown: vi.fn(),
    getMissedCount: () => 0,
  }),
  useRunJob: () => run,
  useToggleJob: () => toggle,
  useDeleteJob: () => remove,
  useFetchRunOutputRef: () => fetchOutput,
  useRestartJobMonitor: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useResolveIndeterminateJobMonitor: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

import { AutomationPage } from '../views/schedule/AutomationPage';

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
  state.jobs = [job()];
  state.runs = [];
  state.jobsError = false;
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
  for (const mutation of [run, toggle, remove]) {
    mutation.mutate.mockReset();
    mutation.isPending = false;
  }
  navigate.mockReset();
  toast.showToast.mockReset();
  openConversation.mockReset().mockResolvedValue(true);
  fetchOutput.mutateAsync.mockReset();
});

describe('what the page says about the automation', () => {
  test('says when, the next five runs, the prompt verbatim and who runs it', () => {
    render(<AutomationPage name="digest" />);
    expect(screen.getByText(/^Weekdays at 8:00 AM, Denver time$/)).toBeTruthy();
    const next = within(screen.getByRole('list', { name: 'Next runs' }));
    expect(next.getAllByRole('listitem')).toHaveLength(5);
    expect(
      screen.getByText('Summarize what changed since the last run.'),
    ).toBeTruthy();
    const who = within(
      screen.getByRole('heading', { name: 'Who runs it' }).closest('section')!,
    );
    expect(who.getByText('Release helper')).toBeTruthy();
    expect(who.getByText('Example Engine · large')).toBeTruthy();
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

  test('shows each outcome in words, with the reason on one line, and says why a run was skipped', () => {
    sixteenAndFailures();
    render(<AutomationPage name="digest" />);
    const log = within(screen.getByRole('list', { name: 'Runs' }));
    const items = log.getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(within(items[0]!).getByText('Worked')).toBeTruthy();
    expect(within(items[1]!).getByText('Failed')).toBeTruthy();
    expect(within(items[1]!).getByText('Codex isn’t signed in')).toBeTruthy();
    expect(within(items[2]!).getByText('Skipped')).toBeTruthy();
    expect(
      within(items[2]!).getByText(
        'Station was off; the run was more than 6 hours late',
      ),
    ).toBeTruthy();
    // Not known to have failed: says so instead of calling it failed.
    expect(within(items[3]!).getByText('Outcome unknown')).toBeTruthy();
    expect(within(items[3]!).queryByText('Failed')).toBeNull();
    expect(
      screen.getByRole('img', { name: '1 of the last 4 worked' }),
    ).toBeTruthy();
  });

  test('a skipped run has nowhere to open, and the others open their chat', async () => {
    sixteenAndFailures();
    render(<AutomationPage name="digest" />);
    const items = within(
      screen.getByRole('list', { name: 'Runs' }),
    ).getAllByRole('listitem');
    expect(within(items[2]!).queryByRole('button')).toBeNull();
    fireEvent.click(
      within(items[0]!).getByRole('button', { name: 'Open in chat' }),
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
      within(first).getByRole('button', { name: 'Open in chat' }),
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
      within(items[0]!).getByRole('button', { name: 'Open task' }),
    );
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('/tasks/task%2Fone'),
    );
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
      screen.getByText('Every one ended the same way: Codex isn’t signed in'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(toggle.mutate).toHaveBeenCalledWith(
      { target: 'digest', enabled: true },
      expect.any(Object),
    );
    expect(screen.getByText(/^No runs while paused\./)).toBeTruthy();
  });

  test('says the runs ended in different ways when no single reason is stored', () => {
    pausedItself({
      pausedItself: { failures: 5, at: '2026-11-20T02:00:00.000Z' },
    });
    render(<AutomationPage name="digest" />);
    expect(
      screen.getByText(
        'They ended in different ways. Each run below says why.',
      ),
    ).toBeTruthy();
  });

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
      { target: 'digest', enabled: false },
      expect.any(Object),
    );
    expect(remove.mutate).not.toHaveBeenCalled();
  });

  test('an automation that is already paused is not offered Pause instead', () => {
    state.jobs = [job({ enabled: false })];
    render(<AutomationPage name="digest" />);
    openDelete();
    expect(screen.queryByRole('button', { name: 'Pause instead' })).toBeNull();
  });

  test('deleting goes back to the list, and a failure stays in the dialog', async () => {
    render(<AutomationPage name="digest" />);
    openDelete();
    remove.mutate.mockImplementationOnce(
      (_: string, options: { onError: (error: Error) => void }) =>
        options.onError(new Error('Scheduler storage is unavailable.')),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('alert').textContent).toMatch(
      /^Couldn't delete 'Daily repo digest': /,
    );
    remove.mutate.mockImplementationOnce(
      (_: string, options: { onSuccess: () => void }) => options.onSuccess(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations'));
    expect(toast.showToast).toHaveBeenCalledWith(
      "Deleted 'Daily repo digest'.",
    );
  });
});
