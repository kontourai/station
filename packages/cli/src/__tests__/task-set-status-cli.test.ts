import {
  canTransitionTaskStatus,
  TASK_STATUSES,
} from '@kontourai/station-contracts/task-graph';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { createTaskRoutes } from '../../../../src-server/routes/orchestration/tasks.js';
import { TaskGraphService } from '../../../../src-server/services/projects/task-graph-service.js';
import { commandHelpText } from '../help.js';

/**
 * #6677: `station tasks set-status <taskId> <status>`, run through `runCli`
 * against the real Task routes and a real Task store, so a pass means the
 * stored Task moved (or did not) and not only that a request was sent.
 *
 * A refusal leaves `runCli` as a rejection: the executable (`bin.ts`) prints
 * it through `reportCliError` and exits 1, so each refusal case asserts the
 * rejection and then the line a person reads.
 */

const makeTempDir = trackTempDirs();
const API_BASE = '--api-base=http://station.test';
let originalExitCode: typeof process.exitCode;

beforeEach(() => {
  originalExitCode = process.exitCode;
  process.exitCode = undefined;
  vi.resetModules();
  vi.restoreAllMocks();
});

afterEach(() => {
  process.exitCode = originalExitCode;
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.restoreAllMocks();
});

function station() {
  const workspace = makeTempDir('station-task-status-workspace-');
  const service = new TaskGraphService(makeTempDir('station-task-status-'), {
    projectService: {
      getProject: (slug: string) => ({
        id: slug,
        slug,
        name: 'Project alpha',
        workingDirectory: workspace,
        createdAt: '2026-05-03T00:00:00.000Z',
        updatedAt: '2026-05-03T00:00:00.000Z',
      }),
    },
  });
  const app = new Hono().route('/api/tasks', createTaskRoutes(service));
  const requests: Array<{ method: string; path: string }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      requests.push({ method: init?.method ?? 'GET', path: url.pathname });
      return app.request(`${url.pathname}${url.search}`, init);
    }),
  );
  return { service, requests };
}

/** `refused` is the line the executable prints for a rejected command. */
async function run(args: string[]) {
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const { runCli, reportCliError } = await import('../cli.js');
  let failure: { error: unknown } | undefined;
  try {
    await runCli([...args, API_BASE]);
  } catch (error) {
    failure = { error };
    reportCliError(error);
  }
  return {
    rejected: failure !== undefined,
    error: failure?.error,
    refused: stderr.mock.calls.map((call) => call.join(' ')).join('\n'),
    printed: stdout.mock.calls.map((call) => call.join(' ')).join('\n'),
  };
}

describe('station tasks set-status', () => {
  it('marks a started Task done in the Task store and prints the stored Task', async () => {
    const { service, requests } = station();
    const task = await service.createTask({
      projectId: 'project-alpha',
      title: 'Main qualification red',
    });
    await service.updateTaskStatus(task.id, 'in_progress');

    const { printed, refused, rejected } = await run([
      'tasks',
      'set-status',
      task.id,
      'done',
    ]);

    expect(rejected).toBe(false);
    expect(refused).toBe('');
    expect(requests).toEqual([
      {
        method: 'PATCH',
        path: `/api/tasks/${encodeURIComponent(task.id)}/status`,
      },
    ]);
    expect(service.readTask(task.id)?.status).toBe('done');
    expect(JSON.parse(printed)).toMatchObject({ id: task.id, status: 'done' });
  });

  it("prints Station's refusal and leaves the Task alone when the move is not allowed", async () => {
    const { service } = station();
    const task = await service.createTask({
      projectId: 'project-alpha',
      title: 'Never started',
    });
    const before = service.readTask(task.id);
    // The control this case depends on: the store's own rule refuses it.
    expect(before && canTransitionTaskStatus(before.status, 'done')).toBe(
      false,
    );

    const { error, printed, refused, rejected } = await run([
      'tasks',
      'set-status',
      task.id,
      'done',
    ]);

    expect(rejected).toBe(true);
    expect(error).toMatchObject({
      status: 409,
      code: 'task_status_transition_refused',
      details: { from: 'todo', to: 'done' },
    });
    expect(refused).toBe("Error: This Task can't move from To do to Done.");
    expect(printed).toBe('');
    expect(service.readTask(task.id)).toEqual(before);

    // The remedy the help names works for the same Task.
    vi.restoreAllMocks();
    const remedy = await run(['tasks', 'set-status', task.id, 'canceled']);
    expect(remedy.rejected).toBe(false);
    expect(service.readTask(task.id)?.status).toBe('canceled');
  });

  it('refuses a word outside the status vocabulary before any request', async () => {
    const { service, requests } = station();
    const task = await service.createTask({
      projectId: 'project-alpha',
      title: 'Task',
    });
    const before = service.readTask(task.id)?.status;

    const { refused, rejected } = await run([
      'tasks',
      'set-status',
      task.id,
      'finished',
    ]);

    expect(rejected).toBe(true);
    expect(refused).toContain(
      `Unknown Task status "finished". Use one of: ${TASK_STATUSES.join(', ')}.`,
    );
    expect(requests).toEqual([]);
    expect(service.readTask(task.id)?.status).toBe(before);
  });

  it('names a missing status instead of sending a request', async () => {
    const { requests } = station();
    const { refused, rejected } = await run(['tasks', 'set-status', 'task-1']);
    expect(rejected).toBe(true);
    expect(refused).toContain('Missing required argument: status');
    expect(requests).toEqual([]);
  });

  it('documents every status and the moves into done the help claims', () => {
    const help = commandHelpText('tasks') ?? '';
    expect(help).toContain('station tasks set-status <taskId> <status>');
    const statuses = /Statuses: ([a-z_, ]+)\./.exec(help)?.[1].split(', ');
    expect(statuses).toEqual([...TASK_STATUSES]);
    const named = /only a Task that is ([a-z_, ]+?) can become done/
      .exec(help)?.[1]
      .split(/, | or /);
    expect(named?.sort()).toEqual(
      TASK_STATUSES.filter(
        (status) =>
          status !== 'done' && canTransitionTaskStatus(status, 'done'),
      ).sort(),
    );
  });
});
