/**
 * #6583: Task benchmark replay through its routes. A real repository, the
 * Task's own reviewed export, real worktrees per arm, a real
 * `OrchestrationService` over a real `EventStore`, the real run store and
 * runner. Only the engines are deterministic fakes.
 */
import { join } from 'node:path';
import type {
  TaskBenchmarkReplayArmRequest,
  TaskBenchmarkReplayEnginesView,
  TaskBenchmarkReplayPlanView,
  TaskBenchmarkReplayRunsView,
  TaskBenchmarkReplayRunView,
} from '@kontourai/station-contracts/task-benchmark-replay';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { listTaskBenchmarkReplayEngines } from '../../../runtime/routes/runtime-task-benchmark-replay.js';
import {
  type ReplayWorld,
  renderedFiles,
  replayWorld,
} from '../../../services/benchmarks/__tests__/task-benchmark-replay-fixture.js';
import { TaskBenchmarkReplayRunner } from '../../../services/benchmarks/task-benchmark-replay-runner.js';
import { TaskBenchmarkReplayStore } from '../../../services/benchmarks/task-benchmark-replay-store.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { captureExecutionWorkspaceBinding } from '../../../services/orchestration/execution-workspace-binding.js';
import { WorktreeProvisioningService } from '../../../services/projects/worktree-provisioning-service.js';
import { createLogger } from '../../../utils/logger.js';
import { createTaskBenchmarkReplayRoutes } from '../task-benchmark-replay-routes.js';

const makeTempDir = trackTempDirs();
const worlds: ReplayWorld[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});

const PERSON = { 'x-test-person': 'operator' };
const BASE = '/task-1/benchmark/open-factory/replay';
const ARMS: TaskBenchmarkReplayArmRequest[] = [
  {
    configuration: 'baseline',
    label: 'Claude A',
    engine: 'claude',
    model: 'claude-a',
    approvalMode: 'auto',
  },
  {
    configuration: 'baseline',
    label: 'Codex A',
    engine: 'codex',
    model: 'codex-a',
    approvalMode: 'ask',
  },
];
const CONFIRM = {
  scope: true,
  isolation: true,
  cost: true,
  visibleHistory: true,
};

async function fixture(options: { previews?: [boolean, boolean] } = {}) {
  const world = await replayWorld(makeTempDir);
  worlds.push(world);
  const registry = new FeaturePreviewRegistry(
    join(world.home, 'station'),
    createLogger({ name: 'task-benchmark-replay-routes-test' }),
  );
  const casePreview = registry.bind({
    id: 'open-factory-benchmarks',
    label: 'Open Factory benchmarks',
    description: 'case',
  });
  const runPreview = registry.bind({
    id: 'open-factory-benchmark-runs',
    label: 'Open Factory benchmark runs',
    description: 'runs',
  });
  const [caseOn, runsOn] = options.previews ?? [true, true];
  if (caseOn) await registry.setEnabled('open-factory-benchmarks', true);
  if (runsOn) await registry.setEnabled('open-factory-benchmark-runs', true);
  const state = {
    task: world.task as TaskRecord,
    worktree: world.worktree as WorktreeSessionMetadata | undefined,
    authorized: true,
  };
  const store = new TaskBenchmarkReplayStore(world.home);
  const makeRunner = () =>
    new TaskBenchmarkReplayRunner({
      store,
      worktrees: new WorktreeProvisioningService(),
      captureBinding: captureExecutionWorkspaceBinding,
      orchestration: world.service,
      pollMs: 10,
      stopTimeoutMs: 2_000,
    });
  const routes = (runner: TaskBenchmarkReplayRunner) =>
    createTaskBenchmarkReplayRoutes({
      casePreview,
      runPreview,
      inPersonPrincipal: (request) =>
        request.headers.get('x-test-person') === 'operator'
          ? 'human:local:operator'
          : undefined,
      authorizeTask: (_request, principalId, task) =>
        state.authorized &&
        principalId === 'human:local:operator' &&
        task.id === 'task-1',
      principalMayRun: () => state.authorized,
      readTask: (taskId) => (taskId === state.task.id ? state.task : null),
      readTaskWorktree: () => state.worktree,
      readProject: () => ({ slug: 'widgets', directory: world.repo }),
      listEngines: () => listTaskBenchmarkReplayEngines(world.service),
      store,
      runner,
    });
  const runner = makeRunner();
  let app = routes(runner);
  return {
    world,
    registry,
    state,
    runner,
    get app() {
      return app;
    },
    /** A new process over the same files: nothing it owns is running. */
    restart() {
      app = routes(makeRunner());
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function post(
  f: Fixture,
  path: string,
  body: unknown,
  headers: Record<string, string> = PERSON,
) {
  return f.app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function json<T>(response: Response) {
  return (await response.json()) as {
    success: boolean;
    data: T;
    code?: string;
    issues?: { path: string }[];
  };
}

async function planBody(f: Fixture, arms = ARMS) {
  return {
    taskCreatedAt: f.state.task.createdAt,
    files: await f.world.exportedFiles(),
    arms,
  };
}

async function plan(f: Fixture, arms = ARMS) {
  const response = await post(f, `${BASE}/plan`, await planBody(f, arms));
  expect(response.status).toBe(200);
  return (await json<TaskBenchmarkReplayPlanView>(response)).data;
}

async function runs(f: Fixture) {
  const response = await f.app.request(
    `${BASE}/runs?taskCreatedAt=${encodeURIComponent(f.state.task.createdAt)}`,
    { headers: PERSON },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  return (await json<TaskBenchmarkReplayRunsView>(response)).data;
}

async function settled(f: Fixture): Promise<TaskBenchmarkReplayRunView> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const [run] = (await runs(f)).runs;
    if (run && run.state !== 'running') return run;
    if (Date.now() > deadline) throw new Error('run did not settle');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function start(f: Fixture, confirm: Record<string, boolean> = CONFIRM) {
  const reviewed = await plan(f);
  return post(f, `${BASE}/runs`, {
    ...(await planBody(f)),
    planDigest: reviewed.planDigest,
    confirm,
  });
}

describe('Task benchmark replay routes (#6583)', () => {
  test('plans, starts after confirmation, and compares the runs side by side', async () => {
    const f = await fixture();
    const engines = await json<TaskBenchmarkReplayEnginesView>(
      await f.app.request(
        `${BASE}/engines?taskCreatedAt=${encodeURIComponent(f.state.task.createdAt)}`,
        { headers: PERSON },
      ),
    );
    expect(engines.data.engines).toEqual([
      {
        engine: 'claude',
        models: [
          { id: 'claude-a', name: 'claude-a' },
          { id: 'claude-b', name: 'claude-b' },
        ],
      },
      { engine: 'codex', models: [{ id: 'codex-a', name: 'codex-a' }] },
    ]);

    const reviewed = await plan(f);
    // The Task's finished branch is in the repository the arms share.
    expect(reviewed.warnings).toContain('task-history-visible');
    expect(reviewed.case.commit).toBe(f.world.base);

    const response = await start(f);
    expect(response.status).toBe(202);
    const started = (await json<TaskBenchmarkReplayRunView>(response)).data;
    expect(started.planDigest).toBe(reviewed.planDigest);

    const run = await settled(f);
    expect(run).toMatchObject({
      state: 'finished',
      commit: f.world.base,
      grader: { kind: 'none' },
      checks: { state: 'not-run' },
      warnings: [],
    });
    expect(
      run.arms.map((arm) => [arm.label, arm.engine, arm.model, arm.state]),
    ).toEqual([
      ['Claude A', 'claude', 'claude-a', 'completed'],
      ['Codex A', 'codex', 'codex-a', 'completed'],
    ]);
    expect(run.arms[0]?.observed?.costUsd).toBe(0.42);
    expect(run.arms[1]?.observed).not.toHaveProperty('costUsd');
    expect(f.world.claude.turns[0]?.input).toBe(
      'Make concurrent retries record exactly one charge.',
    );

    // The operator's verdict is theirs, recorded apart from any score.
    const judged = await json<TaskBenchmarkReplayRunView>(
      await post(f, `${BASE}/runs/${run.runId}/arms/0/verdict`, {
        taskCreatedAt: f.state.task.createdAt,
        verdict: 'meets',
        note: 'One charge recorded.',
      }),
    );
    expect(judged.data.arms[0]?.humanVerdict).toMatchObject({
      verdict: 'meets',
      note: 'One charge recorded.',
      by: 'human:local:operator',
    });
    expect(judged.data.grader).toEqual({ kind: 'none' });
    const cleared = await json<TaskBenchmarkReplayRunView>(
      await post(f, `${BASE}/runs/${run.runId}/arms/0/verdict`, {
        taskCreatedAt: f.state.task.createdAt,
        verdict: null,
      }),
    );
    expect(cleared.data.arms[0]).not.toHaveProperty('humanVerdict');
    expect(
      (
        await post(f, `${BASE}/runs/${run.runId}/arms/7/verdict`, {
          taskCreatedAt: f.state.task.createdAt,
          verdict: 'meets',
        })
      ).status,
    ).toBe(404);
  });

  test('refuses a start without every confirmation, or after anything changed', async () => {
    const f = await fixture();
    for (const confirm of [
      { scope: true, isolation: true, cost: true },
      { ...CONFIRM, cost: false },
    ]) {
      const response = await start(f, confirm);
      expect(response.status).toBe(400);
      expect((await json(response)).code).toBe(
        'task_benchmark_replay_unconfirmed',
      );
    }
    const reviewed = await plan(f);
    const changed = await post(f, `${BASE}/runs`, {
      ...(await planBody(f, [ARMS[0]!, { ...ARMS[1]!, approvalMode: 'auto' }])),
      planDigest: reviewed.planDigest,
      confirm: CONFIRM,
    });
    expect(changed.status).toBe(409);
    expect((await json(changed)).code).toBe(
      'task_benchmark_replay_inputs_changed',
    );
    expect((await runs(f)).runs).toEqual([]);
    expect(f.world.claude.starts).toHaveLength(0);
  });

  test('refuses unsupported and unpinned cases with where, before anything starts', async () => {
    const f = await fixture();
    const files = (await f.world.exportedFiles()).map((file) =>
      file.name.endsWith('suite.yaml')
        ? {
            ...file,
            content: file.content.replace('scopeMode: task', 'worker: coder'),
          }
        : file,
    );
    const unsupported = await post(f, `${BASE}/plan`, {
      taskCreatedAt: f.state.task.createdAt,
      files,
      arms: ARMS,
    });
    expect(unsupported.status).toBe(422);
    const body = await json(unsupported);
    expect(body.code).toBe('task_benchmark_replay_unsupported');
    expect(body.issues?.map((issue) => issue.path)).toContain('worker');

    const pinnedFiles = await f.world.exportedFiles();
    f.state.worktree = undefined;
    const unpinned = await post(f, `${BASE}/plan`, {
      taskCreatedAt: f.state.task.createdAt,
      files: pinnedFiles,
      arms: ARMS,
    });
    expect(unpinned.status).toBe(422);
    expect((await json(unpinned)).code).toBe('task_benchmark_replay_unpinned');
  });

  test('refuses an unmapped or unavailable engine choice', async () => {
    const f = await fixture();
    const response = await post(
      f,
      `${BASE}/plan`,
      await planBody(f, [ARMS[0]!, { ...ARMS[1]!, model: 'codex-zzz' }]),
    );
    expect(response.status).toBe(422);
    const body = await json(response);
    expect(body.code).toBe('task_benchmark_replay_mapping');
    expect(body.issues?.map((issue) => issue.path)).toEqual(['arms[1].model']);
  });

  test('one run at a time; cancel stops it', async () => {
    const f = await fixture();
    f.world.claude.script = { hang: true };
    f.world.codex.script = { hang: true };
    expect((await start(f)).status).toBe(202);
    const busy = await start(f);
    expect(busy.status).toBe(409);
    expect((await json(busy)).code).toBe('task_benchmark_replay_busy');
    const deadline = Date.now() + 10_000;
    while (f.world.codex.turns.length === 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    const [running] = (await runs(f)).runs;
    expect(
      (
        await post(f, `${BASE}/runs/${running?.runId}/arms/0/verdict`, {
          taskCreatedAt: f.state.task.createdAt,
          verdict: 'meets',
        })
      ).status,
    ).toBe(400);
    const cancel = await post(f, `${BASE}/runs/${running?.runId}/cancel`, {
      taskCreatedAt: f.state.task.createdAt,
    });
    expect(cancel.status).toBe(200);
    const run = await settled(f);
    expect(run.state).toBe('canceled');
    expect(run.arms.map((arm) => arm.state)).toEqual(['canceled', 'canceled']);
    expect(run.warnings).toContain('incomplete');
  });

  test('disabling the preview retains operator cancellation but denies new runs', async () => {
    const f = await fixture();
    f.world.claude.script = { hang: true };
    const response = await start(f);
    expect(response.status).toBe(202);
    const { runId } = (await json<TaskBenchmarkReplayRunView>(response)).data;
    await f.registry.setEnabled('open-factory-benchmark-runs', false);
    const path = `${BASE}/runs/${runId}/cancel`;
    const body = { taskCreatedAt: f.state.task.createdAt };
    expect((await post(f, path, body, {})).status).toBe(403);
    expect((await post(f, path, body)).status).toBe(200);
    expect((await post(f, `${BASE}/runs`, body)).status).toBe(404);
    await f.registry.setEnabled('open-factory-benchmark-runs', true);
    await settled(f);
  });

  test('a run under way when Station stops reads interrupted, never finished work', async () => {
    const f = await fixture();
    f.world.claude.script = { hang: true };
    f.world.codex.script = { hang: true };
    expect((await start(f)).status).toBe(202);
    const deadline = Date.now() + 10_000;
    while (f.world.codex.turns.length === 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    f.restart();
    const [run] = (await runs(f)).runs;
    expect(run?.state).toBe('finished');
    expect(run?.arms.map((arm) => [arm.state, arm.failure?.code])).toEqual([
      ['interrupted', 'station-restarted'],
      ['interrupted', 'station-restarted'],
    ]);
    expect(run?.warnings).toContain('incomplete');
    f.runner.cancel(run!.runId);
  });

  test('flags a run whose Task or starting commit changed since', async () => {
    const f = await fixture();
    expect((await start(f)).status).toBe(202);
    await settled(f);
    f.state.worktree = { ...f.world.worktree, baseCommit: f.world.finished };
    f.state.task = { ...f.world.task, status: 'ready' };
    const [run] = (await runs(f)).runs;
    expect(run?.warnings).toEqual(
      expect.arrayContaining(['task-changed', 'starting-commit-changed']),
    );
    // A Task that is not done cannot plan or start.
    const refused = await post(f, `${BASE}/plan`, await planBody(f));
    expect((await json(refused)).code).toBe('task_benchmark_not_done');
  });

  test('refuses without both previews, the operator in person, or current access', async () => {
    for (const previews of [
      [false, true],
      [true, false],
    ] as [boolean, boolean][]) {
      const off = await fixture({ previews });
      const response = await post(off, `${BASE}/plan`, await planBody(off));
      expect(response.status).toBe(404);
      expect((await json(response)).code).toBe('feature_preview_disabled');
    }
    const f = await fixture();
    const body = await planBody(f);
    expect((await post(f, `${BASE}/plan`, body, {})).status).toBe(403);
    expect((await f.app.request(`${BASE}/runs?taskCreatedAt=x`)).status).toBe(
      403,
    );
    f.state.authorized = false;
    expect((await post(f, `${BASE}/plan`, body)).status).toBe(403);
    f.state.authorized = true;
    const stale = await post(f, `${BASE}/plan`, {
      ...body,
      taskCreatedAt: '2026-11-01T00:00:00.000Z',
    });
    expect(stale.status).toBe(409);
    expect((await json(stale)).code).toBe('task_benchmark_task_changed');
    const missing = await post(
      f,
      `/task-2/benchmark/open-factory/replay/plan`,
      body,
    );
    expect(missing.status).toBe(403);
    const extra = await post(f, `${BASE}/plan`, { ...body, prompt: 'x' });
    expect(extra.status).toBe(400);
    expect(f.world.claude.starts).toHaveLength(0);
  });

  test('a configuration file written by the codec maps each configuration once', async () => {
    const f = await fixture();
    const exported = await f.world.exportedFiles();
    const task = exported.find((file) => file.name.includes('/tasks/'))!;
    const files = [
      ...renderedFiles({
        suiteSlug: 'retry-bug',
        suite: {
          name: 'Retry bug',
          target: { scopeMode: 'task' },
          configurations: [
            {
              name: 'sonnet',
              workers: [{ worker: 'coder', model: 'claude-a', extensions: {} }],
              extensions: {},
            },
            {
              name: 'codex',
              workers: [{ worker: 'coder', model: 'gpt-x', extensions: {} }],
              extensions: {},
            },
          ],
          tasks: ['fix-retry'],
          extensions: {},
        },
        tasks: [],
      }),
      task,
    ];
    const response = await post(f, `${BASE}/plan`, {
      taskCreatedAt: f.state.task.createdAt,
      files,
      arms: [
        {
          configuration: 'sonnet',
          engine: 'claude',
          model: 'claude-a',
          approvalMode: 'ask',
        },
        {
          configuration: 'codex',
          engine: 'codex',
          model: 'codex-a',
          approvalMode: 'ask',
        },
      ],
    });
    expect(response.status).toBe(200);
    const planned = (await json<TaskBenchmarkReplayPlanView>(response)).data;
    expect(planned.arms.map((arm) => arm.warnings)).toEqual([
      [],
      ['declared-model-differs'],
    ]);
  });
});
