import { needsYou } from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { describe, expect, test } from 'vitest';
import { automationsWithRuns, projectTaskRows } from '../home-dashboard-model';

describe('Tasks by Project', () => {
  const task = (id: string, projectId: string, extra = {}) =>
    ({
      id,
      projectId,
      title: id,
      status: 'todo',
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
      ...extra,
    }) as TaskListRecord;

  test('counts what is open and what waits, leaves canceled out and done apart', () => {
    const rows = projectTaskRows(
      [
        task('a', 'web'),
        task('b', 'web', { status: 'blocked' }),
        task('c', 'web', { status: 'done' }),
        task('d', 'web', { status: 'canceled' }),
        task('r', 'web', { status: 'review' }),
        // Its agent asks something: that is a question to a person.
        task('q', 'web', { status: 'blocked', sessionId: 'asks' }),
        task('e', 'gone', { sessionId: 'run' }),
      ],
      [
        {
          threadId: 'run',
          provider: 'codex',
          status: 'running',
          lifecycleState: 'running',
          hasActiveTurn: true,
          createdAt: '2026-12-20T00:00:00Z',
          updatedAt: '2026-12-20T00:00:00Z',
          answerability: { answerable: true },
        } as OrchestrationSessionSummary,
        {
          threadId: 'asks',
          provider: 'codex',
          status: 'running',
          lifecycleState: 'needs_input',
          createdAt: '2026-12-20T00:00:00Z',
          updatedAt: '2026-12-20T00:00:00Z',
          answerability: { answerable: true },
        } as OrchestrationSessionSummary,
      ],
      needsYou({
        items: [
          {
            id: 'needs_input:asks',
            kind: 'needs_input',
            title: 'Which region?',
            sessionId: 'asks',
            source: { threadId: 'asks' },
            openHref: '/',
            createdAt: '2026-12-20T00:00:00Z',
            updatedAt: '2026-12-20T00:00:00Z',
          },
        ],
      }),
      [{ slug: 'web', name: 'Web' }],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        slug: 'web',
        name: 'Web',
        open: 4,
        done: 1,
        waiting: 2,
      }),
      expect.objectContaining({
        slug: undefined,
        name: 'Project unavailable',
        open: 1,
        waiting: 0,
      }),
    ]);
  });
});

test('automations without a recorded run are left out, and a failing one leads', () => {
  const job = (name: string, outcomes?: string[]) =>
    ({
      name,
      provider: 'built-in',
      ...(outcomes ? { recentOutcomes: { outcomes, more: false } } : {}),
    }) as unknown as SchedulerJob;
  expect(
    automationsWithRuns([
      job('fine', ['failed', 'worked']),
      job('never', []),
      job('hidden'),
      job('failing', ['worked', 'failed']),
    ]).map(({ name }) => name),
  ).toEqual(['failing', 'fine']);
});
