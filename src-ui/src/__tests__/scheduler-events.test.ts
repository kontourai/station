/**
 * @vitest-environment jsdom
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const schedulerStream = vi.hoisted(() => ({
  close: vi.fn(),
  onMessage: undefined as
    | ((event: Readonly<{ data: string }>) => void)
    | undefined,
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    ...actual,
    fetchSSE: vi.fn(
      (
        _url: string,
        options: Readonly<{
          onMessage: (event: Readonly<{ data: string }>) => void;
        }>,
      ) => {
        schedulerStream.onMessage = options.onMessage;
        return { close: schedulerStream.close };
      },
    ),
  };
});

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://scheduler-events.example.test' }),
}));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));

import {
  getSchedulerEventInvalidationKeys,
  isSchedulerDeferralTerminal,
  type SchedulerEvent,
  useSchedulerEvents,
} from '../hooks/useScheduler';

function queryWrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return createElement(QueryClientProvider, { client }, children);
}

function emitSchedulerEvent(event: SchedulerEvent): void {
  act(() => {
    schedulerStream.onMessage?.({ data: JSON.stringify(event) });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  schedulerStream.close.mockClear();
  schedulerStream.onMessage = undefined;
  showToast.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('scheduler event invalidation', () => {
  test('a deferral refreshes runs: a held run is recorded as skipped or waiting', () => {
    expect(getSchedulerEventInvalidationKeys('job.deferred')).toEqual([
      ['scheduler'],
      ['runs'],
    ]);
  });

  test('a start refreshes runs: a retry that starts stops waiting', () => {
    expect(getSchedulerEventInvalidationKeys('job.started')).toEqual([
      ['scheduler'],
      ['runs'],
    ]);
  });

  test('keeps missed events scheduler-only', () => {
    expect(getSchedulerEventInvalidationKeys('job.missed')).toEqual([
      ['scheduler'],
    ]);
  });

  test('refreshes runs only for terminal or run-state-changing events', () => {
    expect(getSchedulerEventInvalidationKeys('job.completed')).toEqual([
      ['scheduler'],
      ['runs'],
    ]);
    expect(getSchedulerEventInvalidationKeys('job.failed')).toEqual([
      ['scheduler'],
      ['runs'],
    ]);
    expect(getSchedulerEventInvalidationKeys('job.retrying')).toEqual([
      ['scheduler'],
      ['runs'],
    ]);
  });

  test('keeps a waiting retry live while treating a released occurrence as terminal', () => {
    expect(isSchedulerDeferralTerminal({ disposition: 'waiting' })).toBe(false);
    expect(isSchedulerDeferralTerminal({ disposition: 'released' })).toBe(true);
    expect(isSchedulerDeferralTerminal({})).toBe(true);
  });

  test('preserves the running timer for waiting deferrals and clears released ones', () => {
    const { result, unmount } = renderHook(() => useSchedulerEvents(), {
      wrapper: queryWrapper,
    });

    emitSchedulerEvent({ event: 'job.started', job: 'parked-retry' });
    emitSchedulerEvent({
      event: 'job.deferred',
      job: 'parked-retry',
      disposition: 'waiting',
    });
    expect(result.current.isRunning('parked-retry')).toBe(true);

    act(() => vi.advanceTimersByTime(5 * 60_000 - 1));
    expect(result.current.isRunning('parked-retry')).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.isRunning('parked-retry')).toBe(false);

    emitSchedulerEvent({ event: 'job.started', job: 'released-occurrence' });
    expect(result.current.isRunning('released-occurrence')).toBe(true);
    emitSchedulerEvent({
      event: 'job.deferred',
      job: 'released-occurrence',
      disposition: 'released',
    });
    expect(result.current.isRunning('released-occurrence')).toBe(false);

    unmount();
  });
});

describe('scheduler toasts name the automation by its display name', () => {
  test('a completed or failed run reads the name a person gave it, not its slug', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(
      ['scheduler', 'jobs'],
      [
        {
          name: 'audit-test-scripted-run',
          displayName: 'Audit test scripted run',
        },
      ],
    );
    const { unmount } = renderHook(() => useSchedulerEvents(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children),
    });

    emitSchedulerEvent({
      event: 'job.started',
      job: 'audit-test-scripted-run',
    });
    emitSchedulerEvent({
      event: 'job.completed',
      job: 'audit-test-scripted-run',
      id: 'run-1',
      duration_secs: 3.2,
    });
    emitSchedulerEvent({
      event: 'job.failed',
      job: 'audit-test-scripted-run',
      id: 'run-2',
      error: 'boom',
    });
    // The job is not in the cache: neutral words, never the slug.
    emitSchedulerEvent({ event: 'job.started', job: 'unlisted-job' });
    emitSchedulerEvent({ event: 'job.completed', job: 'unlisted-job' });
    emitSchedulerEvent({
      event: 'job.failed',
      job: 'unlisted-job',
      error: 'timed out',
    });

    const messages = showToast.mock.calls.map((call) => call[0]);
    expect(messages).toEqual([
      'Audit test scripted run started',
      'Audit test scripted run completed (3.2s)',
      'Audit test scripted run failed: boom',
      'An automation started',
      'An automation completed',
      'An automation failed: timed out',
    ]);
    expect(messages.join('\n')).not.toContain('unlisted-job');
    unmount();
  });

  test('the toast action is sentence case', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { unmount } = renderHook(() => useSchedulerEvents(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children),
    });
    emitSchedulerEvent({ event: 'job.completed', job: 'a', id: 'run-1' });
    emitSchedulerEvent({
      event: 'job.failed',
      job: 'b',
      id: 'run-2',
      error: 'boom',
    });
    const actionLabels = showToast.mock.calls
      .filter((call) => call[3])
      .map((call) => (call[3] as Array<{ label: string }>)[0]?.label);
    expect(actionLabels).toEqual(['View output', 'View output']);
    unmount();
  });
});

test('a check that found nothing to do is not announced as a finished agent run', () => {
  showToast.mockClear();
  renderHook(() => useSchedulerEvents(true), { wrapper: queryWrapper });
  const send = (event: Record<string, unknown>) =>
    act(() =>
      schedulerStream.onMessage?.({
        data: JSON.stringify({
          event: 'job.completed',
          job: 'digest',
          provider: 'built-in',
          id: 'run-1',
          success: true,
          ...event,
        }),
      }),
    );
  send({ skipped: 'nothing-to-do' });
  expect(showToast).not.toHaveBeenCalled();
  send({});
  expect(showToast).toHaveBeenCalledTimes(1);
});
