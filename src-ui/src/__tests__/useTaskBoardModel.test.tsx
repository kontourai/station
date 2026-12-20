/** @vitest-environment jsdom */

import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  _setApiBase,
  orchestrationQueries,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { AgentSummary } from '../types';
import { useTaskBoardModel } from '../views/project-page/useTaskBoardModel';

const stamp = '2026-11-01T00:00:00.000Z';
const task: TaskRecord = {
  id: 'fixture-task',
  title: 'Reconcile the fixture',
  description: '',
  projectId: 'task-project',
  createdBy: 'operator',
  createdAt: stamp,
  updatedAt: stamp,
  priority: 'normal',
  status: 'in_progress',
  sessionId: 'fixture-execution',
};
const execution: OrchestrationSessionSummary = {
  threadId: 'fixture-execution',
  provider: 'codex',
  status: 'ready',
  lifecycleState: 'running',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  isLoaded: true,
  isPersisted: true,
  eventCount: 1,
  createdAt: stamp,
  updatedAt: stamp,
};
const noAgents: AgentSummary[] = [];

function BoardProbe() {
  const tasks = useTasksQuery(task.projectId);
  const model = useTaskBoardModel({
    projectSlug: task.projectId,
    tasks: tasks.data ?? [],
    tasksSettled: tasks.isSuccess,
    agents: noAgents,
    readPullRequests: false,
    live: true,
  });
  const placement = model.derivations.get(task.id)?.board;
  return (
    <output>{placement?.kind === 'lane' ? placement.lane : 'Loading'}</output>
  );
}

test('a status changed elsewhere appears after a bound session update', async () => {
  _setApiBase('http://station.test');
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  const sessionKey = orchestrationQueries.sessions().queryKey;
  client.setQueryData(sessionKey, [execution]);
  let currentStatus = task.status;
  const listReads = vi.fn();
  const network = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input) => {
      if (
        new URL(String(input), 'http://station.test').pathname === '/api/tasks'
      ) {
        listReads();
        return Response.json({
          success: true,
          data: [{ ...task, status: currentStatus }],
        });
      }
      return Response.json({ success: true, data: [execution] });
    });
  try {
    render(
      <QueryClientProvider client={client}>
        <BoardProbe />
      </QueryClientProvider>,
    );
    await screen.findByText('in_progress');
    currentStatus = 'review';
    act(() =>
      client.setQueryData(sessionKey, [
        execution,
        { ...execution, threadId: 'unrelated' },
      ]),
    );
    expect(listReads).toHaveBeenCalledOnce();
    expect(screen.getByText('in_progress')).toBeTruthy();
    act(() =>
      client.setQueryData(sessionKey, [
        { ...execution, lifecycleState: 'completed', eventCount: 2 },
      ]),
    );
    await screen.findByText('in_review');
    expect(listReads).toHaveBeenCalledTimes(2);
  } finally {
    network.mockRestore();
    client.clear();
  }
});
