/**
 * @vitest-environment jsdom
 *
 * The run-output dialog keys its output by the run it was read for. These
 * render the real `JobDetail` with a controllable output read, so each case is
 * a behaviour a person sees:
 *
 * - a read that failed is an error with Retry, never text, and never offered
 *   as a download;
 * - a response for a run the reader has moved off cannot replace the output
 *   of the run now on screen, whichever order the responses arrive in;
 * - a run's own recorded failure message is shown, but it is not output.
 */

import type { RunSummary } from '@kontourai/station-contracts/runs';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { fetchOutput } = vi.hoisted(() => ({
  fetchOutput:
    vi.fn<(ref: { artifactId: string }) => Promise<{ content: string }>>(),
}));

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({ data: [] }),
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../hooks/useScheduler', () => ({
  useRunsQuery: () => ({ data: (globalThis as any).__outputRuns__ ?? [] }),
  useSchedulerJobs: () => ({ data: [] }),
  useRestartJobMonitor: () => ({ mutate: vi.fn(), isPending: false }),
  useFetchRunOutputRef: () => ({ mutateAsync: fetchOutput }),
  useResolveIndeterminateJobMonitor: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

import { JobDetail } from '../components/scheduler/JobDetail';

const JOB = 'nightly-sync';

function run(id: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    runId: id,
    providerId: 'station',
    source: 'schedule',
    sourceId: JOB,
    status: 'completed',
    startedAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    retryEligible: false,
    attempt: 1,
    outputRef: { artifactId: `${id}-output` } as RunSummary['outputRef'],
    ...extra,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function show(runs: RunSummary[]) {
  (globalThis as any).__outputRuns__ = runs;
  return render(<JobDetail name={JOB} />);
}

/** The Output button of the row for `runId`. */
function outputButton(runId: string) {
  const row = document.querySelector(`tr[data-run-id="${runId}"]`);
  return row?.querySelector('button') as HTMLButtonElement;
}

const download = () => screen.getByRole('button', { name: 'Download' });

// A block body: a returned function would be run as this hook's teardown, and
// the mock returns a pending promise.
beforeEach(() => {
  fetchOutput.mockReset();
});
afterEach(cleanup);

describe('run output', () => {
  test('a failed read is an error with Retry and offers nothing to download', async () => {
    fetchOutput.mockRejectedValueOnce(new Error('Runs API error: 503'));
    show([run('r1')]);
    fireEvent.click(outputButton('r1'));

    expect(await screen.findByText("Couldn't load output")).toBeTruthy();
    expect(document.querySelector('.schedule__output-modal-body')).toBeNull();
    expect(download().hasAttribute('disabled')).toBe(true);

    fetchOutput.mockResolvedValueOnce({ content: 'built ok' });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('built ok')).toBeTruthy();
    expect(download().hasAttribute('disabled')).toBe(false);
  });

  test('a late answer for a run the reader moved off cannot replace the selected run', async () => {
    const first = deferred<{ content: string }>();
    const second = deferred<{ content: string }>();
    fetchOutput.mockImplementation((ref?: { artifactId: string }) =>
      ref?.artifactId === 'r1-output' ? first.promise : second.promise,
    );
    show([run('r1'), run('r2')]);

    fireEvent.click(outputButton('r1'));
    fireEvent.click(screen.getByRole('button', { name: 'Close run output' }));
    fireEvent.click(outputButton('r2'));

    // The newer read answers first, then the older one arrives late.
    await act(async () => second.resolve({ content: 'output of r2' }));
    expect(await screen.findByText('output of r2')).toBeTruthy();
    await act(async () => first.resolve({ content: 'output of r1' }));
    expect(screen.getByText('output of r2')).toBeTruthy();
    expect(screen.queryByText('output of r1')).toBeNull();
  });

  test('reopening the same run: the first response arriving last does not replace the newer output', async () => {
    const reads: Array<ReturnType<typeof deferred<{ content: string }>>> = [];
    fetchOutput.mockImplementation(() => {
      const read = deferred<{ content: string }>();
      reads.push(read);
      return read.promise;
    });
    show([run('r1')]);

    fireEvent.click(outputButton('r1'));
    fireEvent.click(screen.getByRole('button', { name: 'Close run output' }));
    fireEvent.click(outputButton('r1'));
    expect(reads).toHaveLength(2);

    await act(async () => reads[1]!.resolve({ content: 'newer output' }));
    expect(await screen.findByText('newer output')).toBeTruthy();
    await act(async () => reads[0]!.resolve({ content: 'older output' }));
    expect(screen.getByText('newer output')).toBeTruthy();
    expect(screen.queryByText('older output')).toBeNull();
  });

  test('a retry after a failed read: the failed first answer cannot undo the retry', async () => {
    const reads: Array<ReturnType<typeof deferred<{ content: string }>>> = [];
    fetchOutput.mockImplementation(() => {
      const read = deferred<{ content: string }>();
      reads.push(read);
      return read.promise;
    });
    show([run('r1')]);
    fireEvent.click(outputButton('r1'));
    await act(async () => reads[0]!.reject(new Error('Runs API error: 503')));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await act(async () => reads[1]!.resolve({ content: 'retried output' }));
    expect(await screen.findByText('retried output')).toBeTruthy();
  });

  test('a late failure for a run the reader moved off does not turn the open run into an error', async () => {
    const first = deferred<{ content: string }>();
    fetchOutput.mockImplementation((ref?: { artifactId: string }) =>
      ref?.artifactId === 'r1-output'
        ? first.promise
        : Promise.resolve({ content: 'output of r2' }),
    );
    show([run('r1'), run('r2')]);

    fireEvent.click(outputButton('r1'));
    fireEvent.click(screen.getByRole('button', { name: 'Close run output' }));
    fireEvent.click(outputButton('r2'));
    expect(await screen.findByText('output of r2')).toBeTruthy();

    await act(async () => first.reject(new Error('Runs API error: 500')));
    expect(screen.getByText('output of r2')).toBeTruthy();
    expect(screen.queryByText("Couldn't load output")).toBeNull();
  });

  test("a run's own failure message is shown, and is not output to download", async () => {
    show([
      run('r1', {
        status: 'failed',
        outputRef: undefined,
        failureMessage: 'The agent was not signed in',
      }),
    ]);
    fireEvent.click(outputButton('r1'));

    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText('The agent was not signed in'),
    ).toBeTruthy();
    expect(fetchOutput).not.toHaveBeenCalled();
    expect(download().hasAttribute('disabled')).toBe(true);
  });
});
