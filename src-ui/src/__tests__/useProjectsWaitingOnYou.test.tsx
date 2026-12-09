/** @vitest-environment jsdom */
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { render, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  useTasksQuery: vi.fn(),
  useOrchestrationSessionsQuery: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...sdk,
}));

import { ProjectWaitingOnYouSource } from '../views/project-page/ProjectWaitingOnYouSource';
import { useProjectsWaitingOnYou } from '../views/project-page/useProjectsWaitingOnYou';
import { useWaitingOnYouCounts } from '../views/project-page/waitingOnYouStore';

function task(id: string, projectId: string): TaskRecord {
  return {
    id,
    projectId,
    title: id,
    description: '',
    status: 'in_progress',
    priority: 'normal',
    createdBy: 'user',
    agentId: 'claude',
    sessionId: `run-${id}`,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
  };
}

function session(
  threadId: string,
  overrides: Partial<OrchestrationSessionSummary> = {},
): OrchestrationSessionSummary {
  return {
    threadId,
    provider: 'claude',
    status: 'ready',
    controlMode: 'station-owned',
    answerability: { answerable: true },
    isLoaded: true,
    isPersisted: true,
    eventCount: 4,
    createdAt: '2026-11-10T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sdk.useTasksQuery.mockReturnValue({
    data: [task('ask', 'alpha'), task('done-turn', 'alpha'), task('b', 'beta')],
  });
  sdk.useOrchestrationSessionsQuery.mockReturnValue({
    data: [
      session('run-ask', {
        lifecycleState: 'needs_input',
        transitionReason: 'input_requested',
      }),
      session('run-done-turn'),
      session('run-b', { lifecycleState: 'failed' }),
    ],
    isError: false,
  });
});

describe('useProjectsWaitingOnYou', () => {
  test('counts Waiting on you per Project without a preview setting', async () => {
    const { result } = renderHook(() => useProjectsWaitingOnYou());
    await waitFor(() => expect(result.current.size).toBeGreaterThan(0));
    expect(Object.fromEntries(result.current)).toEqual({ alpha: 1, beta: 1 });
    expect(sdk.useTasksQuery).toHaveBeenCalledWith(undefined);
  });

  test('the lazy source publishes the counts the sidebar rows read, and clears them when it unmounts', async () => {
    const reader = renderHook(() => useWaitingOnYouCounts());
    const source = render(<ProjectWaitingOnYouSource />);
    await waitFor(() =>
      expect(Object.fromEntries(reader.result.current)).toEqual({
        alpha: 1,
        beta: 1,
      }),
    );
    source.unmount();
    await waitFor(() => expect(reader.result.current.size).toBe(0));
  });
});
