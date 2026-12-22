/**
 * @vitest-environment jsdom
 *
 * archive#3238 (bug 2) — the run-history table collapsed `RunStatus`
 * into a boolean by checking only
 * `status === 'completed'`. Every in-flight or user-actionable status
 * rendered identically to a real failure — a red X — including
 * `waiting_for_approval`, which is a run stalled on the user, shown to that
 * same user as already broken.
 *
 * These tests render the real `JobDetail` component against one run per
 * status, find the status cell by its literal label, and assert the rendered
 * tone class, so a regression back to the boolean check (or a garbled label)
 * fails here.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunStatus, RunSummary } from '@kontourai/station-contracts/runs';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { navigate, schedulerJobs } = vi.hoisted(() => ({
  navigate: vi.fn(),
  schedulerJobs: vi.fn<() => { data: SchedulerJob[] }>(() => ({ data: [] })),
}));
vi.mock('../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/NavigationContext')>()),
  useNavigation: () => ({ navigate }),
}));
beforeEach(() => {
  navigate.mockReset();
  schedulerJobs.mockReturnValue({ data: [] });
});

vi.mock('../hooks/useScheduler', () => ({
  useRunsQuery: () => ({ data: (globalThis as any).__jobDetailRuns__ ?? [] }),
  useSchedulerJobs: schedulerJobs,
  useRestartJobMonitor: () => ({ mutate: vi.fn(), isPending: false }),
  useFetchRunOutputRef: () => ({ mutateAsync: vi.fn(), isPending: false }),
  // Added when useScheduler gained it and JobDetail adopted it. This
  // factory must name EVERY export the component reaches, so each new
  // hook reds this suite until listed (archive#4292). The partial-mock
  // form vitest suggests does not work here as-is: falling through to
  // the real hooks needs a QueryClientProvider around the render.
  useResolveIndeterminateJobMonitor: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

import { JobDetail } from '../components/scheduler/JobDetail';

const JOB_NAME = 'nightly-sync';

function makeRun(status: RunStatus, runId: string): RunSummary {
  return {
    runId,
    providerId: 'station',
    source: 'schedule',
    sourceId: JOB_NAME,
    status,
    startedAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    retryEligible: false,
    attempt: 1,
  };
}

function renderWithRuns(runs: RunSummary[]) {
  (globalThis as any).__jobDetailRuns__ = runs;
  return render(<JobDetail name={JOB_NAME} />);
}

function statusCell(label: string): HTMLElement {
  const cell = screen.getByText(label).closest('td');
  expect(cell).not.toBeNull();
  return cell!;
}

describe('JobDetail run-history status column', () => {
  test.each([
    ['Waiting', 'queued', { waitingFor: 'Check scripts are off.' }],
    ['Skipped', 'failed', { skipped: 'held' }],
  ] as const)(
    '#6862: a run check scripts hold reads %s, with why',
    (label, status, metadata) => {
      renderWithRuns([
        {
          ...makeRun(status, 'r1'),
          ...(status === 'failed'
            ? { failureMessage: 'Check scripts are off.' }
            : {}),
          metadata,
        },
      ]);
      statusCell(label);
      expect(screen.getByText('Check scripts are off.')).toBeTruthy();
      expect(screen.queryByText('Queued')).toBeNull();
      expect(screen.queryByText('Failed')).toBeNull();
    },
  );

  test.each<[RunStatus, string]>([
    ['completed', 'Idle'],
    ['cancelled', 'Canceled'],
  ])('%s renders neutral status %s', (status, label) => {
    renderWithRuns([makeRun(status, 'r1')]);
    const cell = statusCell(label);
    expect(cell.className).toContain('schedule__log-status--idle');
  });

  test.each<[RunStatus, string]>([['failed', 'Failed']])(
    'genuinely-failed status %s renders the fail tone',
    (status, label) => {
      renderWithRuns([makeRun(status, `r-${status}`)]);
      const cell = statusCell(label);
      expect(cell.className).toContain('schedule__log-status--fail');
    },
  );

  test.each<[RunStatus, string]>([
    ['queued', 'Queued'],
    ['starting', 'Starting'],
    ['running', 'Working'],
  ])('in-flight status %s does NOT render the fail tone', (status, label) => {
    renderWithRuns([makeRun(status, `r-${status}`)]);
    const cell = statusCell(label);
    expect(cell.className).not.toContain('schedule__log-status--fail');
    expect(cell.className).toContain('schedule__log-status--pending');
  });

  test('waiting_for_approval does NOT render the fail tone, and is distinguishable from plain running', () => {
    renderWithRuns([makeRun('waiting_for_approval', 'r-wait')]);
    const cell = statusCell('Needs you');
    expect(cell.className).not.toContain('schedule__log-status--fail');
    expect(cell.className).toContain('schedule__log-status--attention');
    // Distinct from the plain in-flight tone used for queued/starting/running.
    expect(cell.className).not.toContain('schedule__log-status--pending');
  });

  test('every non-completed, non-failure status in one table renders a non-fail cell', () => {
    const runs: RunSummary[] = [
      makeRun('queued', 'r1'),
      makeRun('starting', 'r2'),
      makeRun('running', 'r3'),
      makeRun('waiting_for_approval', 'r4'),
      makeRun('failed', 'r5'),
      makeRun('cancelled', 'r6'),
      makeRun('completed', 'r7'),
      makeRun('request_unavailable', 'r8'),
      makeRun('outcome_unknown', 'r9'),
    ];
    renderWithRuns(runs);

    expect(statusCell('Request unavailable').className).toContain(
      'schedule__log-status--attention',
    );
    expect(statusCell('Outcome unknown').className).toContain(
      'schedule__log-status--attention',
    );
    const failCells = document.querySelectorAll('.schedule__log-status--fail');
    // Only a failed run gets the fail tone.
    expect(failCells.length).toBe(1);
    const failLabels = Array.from(failCells).map((el) => el.textContent);
    expect(failLabels.sort()).toEqual(['Failed']);
  });
});

describe('JobDetail run-history status: the shared chip and the reason row', () => {
  test('a run’s status is the shared status chip, not an outlined capsule', () => {
    renderWithRuns([makeRun('failed', 'r1'), makeRun('completed', 'r2')]);
    const failed = screen.getByText('Failed');
    expect(failed.className).toContain('status-pill');
    expect(failed.className).toContain('status-pill--negative');
    expect(screen.getByText('Idle').className).toContain(
      'status-pill--neutral',
    );
    expect(document.querySelector('.schedule__status-pill')).toBeNull();
  });

  test('the reason is its own row under its run, across the table’s columns', () => {
    renderWithRuns([
      {
        ...makeRun('failed', 'r-reason'),
        failureMessage: 'The agent was not signed in',
      },
    ]);
    const reason = screen.getByText('The agent was not signed in');
    const reasonRow = reason.closest('tr') as HTMLTableRowElement;
    expect(reasonRow.className).toContain('schedule__failure-row');
    expect((reasonRow.firstElementChild as HTMLTableCellElement).colSpan).toBe(
      6,
    );
    // The run's own row is the one before it, and does not hold the reason.
    const runRow = reasonRow.previousElementSibling as HTMLElement;
    expect(runRow.getAttribute('data-run-id')).toBe('r-reason');
    expect(runRow.textContent).not.toContain('The agent was not signed in');
  });

  test('a run with no reason adds no second row', () => {
    renderWithRuns([makeRun('completed', 'r-fine')]);
    expect(document.querySelector('.schedule__failure-row')).toBeNull();
  });
});

test.each([false, true])(
  'opens the monitor Task with canonical navigation only for a plain click (metaKey=%s)',
  (metaKey) => {
    schedulerJobs.mockReturnValue({
      data: [
        {
          name: JOB_NAME,
          provider: 'station',
          prompt: '',
          enabled: true,
          monitor: {
            kind: 'github-pull-request',
            objective: 'review-ready',
            target: 'https://github.com/kontourai/station/pull/1',
            projectId: 'project-alpha',
            agentId: 'reviewer',
          },
          monitorState: { triggeredTaskId: 'task with space' },
        },
      ],
    });
    renderWithRuns([]);
    const link = screen.getByRole('link', { name: 'task with space' });
    expect(link.getAttribute('href')).toBe('/tasks/task%20with%20space');
    fireEvent.click(link, { metaKey });
    if (metaKey) {
      expect(navigate).not.toHaveBeenCalled();
      return;
    }
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      '/tasks/task%20with%20space',
    );
  },
);

// `usageKnown: false` covers a run whose usage was never reported (finished
// or indeterminate), and the monitor stays paused until it is resolved.
test('a monitor run that finished without usage says the monitor is paused and how to continue', () => {
  schedulerJobs.mockReturnValue({
    data: [
      {
        name: JOB_NAME,
        provider: 'station',
        prompt: '',
        enabled: true,
        monitor: {
          kind: 'github-pull-request',
          objective: 'review-ready',
          target: 'https://github.com/kontourai/station/pull/1',
          projectId: 'project-alpha',
          agentId: 'reviewer',
        },
        monitorState: { usageKnown: false, triggerId: 'trigger-1' },
      },
    ],
  });
  renderWithRuns([]);
  expect(
    screen.getByText(
      'This run’s usage wasn’t reported, so the monitor is paused. Resolve it from Task evidence to continue.',
    ),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Resolve from Task evidence' }),
  ).toBeTruthy();
  expect(screen.queryByText(/isn't final yet/)).toBeNull();
});

test('the run output is titled "Run output" and names the job in its subtitle, with no em-dash join', async () => {
  schedulerJobs.mockReturnValue({
    data: [
      {
        name: JOB_NAME,
        displayName: 'Nightly sync',
        provider: 'station',
        prompt: 'sync',
        enabled: true,
      },
    ],
  });
  renderWithRuns([{ ...makeRun('failed', 'r-title'), failureMessage: 'x' }]);
  fireEvent.click(screen.getByRole('button', { name: 'Output' }));
  const dialog = await screen.findByRole('dialog', { name: 'Run output' });
  expect(dialog.textContent).toContain('Nightly sync');
  expect(dialog.querySelector('.station-dialog__subtitle')?.textContent).toBe(
    'Nightly sync',
  );
  expect(dialog.textContent).not.toContain('—');
});

describe('Run Output wrapping belongs to the run table', () => {
  const sheet = (path: string) =>
    readFileSync(join(import.meta.dirname, '..', path), 'utf8');
  const outputRules = (css: string) =>
    [...css.matchAll(/\.schedule__output-modal-body\s*\{([^}]*)\}/g)].map(
      (match) => match[1],
    );

  test('a long unbroken output wraps by JobDetail.css alone, so a cold phone deep link fits its panel', () => {
    // The surface that renders the output imports its own stylesheet…
    expect(sheet('components/scheduler/JobDetail.tsx')).toContain(
      "import './JobDetail.css';",
    );
    // …and that stylesheet wraps an unbroken line at any width.
    const own = outputRules(sheet('components/scheduler/JobDetail.css'));
    expect(own.some((rule) => /overflow-wrap:\s*anywhere/.test(rule))).toBe(
      true,
    );
  });

  test('the schedule list stylesheet does not carry a second, phone-only copy of the rule', () => {
    expect(outputRules(sheet('views/ScheduleView.css'))).toEqual([]);
  });
});
