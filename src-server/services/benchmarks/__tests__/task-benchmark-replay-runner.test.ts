/**
 * #6583: replay arms run through the production owners. The Task's own
 * reviewed export is planned with the real codec; each arm's worktree is made
 * by the real `WorktreeProvisioningService` in a real repository, admitted by
 * the real execution-workspace binding, and started on a real
 * `OrchestrationService` over a real `EventStore`. Only the engines are
 * deterministic fakes.
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_SESSION_CONTEXT_METADATA_KEY } from '@kontourai/station-contracts/provider';
import type {
  TaskBenchmarkReplayArmRequest,
  TaskBenchmarkReplayRunRecord,
} from '@kontourai/station-contracts/task-benchmark-replay';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { listTaskBenchmarkReplayEngines } from '../../../runtime/routes/runtime-task-benchmark-replay.js';
import { captureExecutionWorkspaceBinding } from '../../orchestration/execution-workspace-binding.js';
import { WorktreeProvisioningService } from '../../projects/worktree-provisioning-service.js';
import { planTaskBenchmarkReplay } from '../task-benchmark-replay-plan.js';
import {
  TASK_BENCHMARK_REPLAY_SESSION_METADATA_KEY,
  TaskBenchmarkReplayRunner,
} from '../task-benchmark-replay-runner.js';
import {
  TASK_BENCHMARK_RUN_STORE_FILE,
  TaskBenchmarkReplayStore,
} from '../task-benchmark-replay-store.js';
import {
  CRITERIA,
  git,
  PROJECT_MEMORY,
  PROMPT,
  type ReplayWorld,
  replayWorld,
} from './task-benchmark-replay-fixture.js';

const makeTempDir = trackTempDirs();
const worlds: ReplayWorld[] = [];

afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});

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

async function until(check: () => boolean, label: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function setup(options: { armTimeoutMs?: number; commit?: string } = {}) {
  const world = await replayWorld(makeTempDir);
  worlds.push(world);
  const store = new TaskBenchmarkReplayStore(world.home);
  const runner = new TaskBenchmarkReplayRunner({
    store,
    worktrees: new WorktreeProvisioningService(),
    captureBinding: captureExecutionWorkspaceBinding,
    orchestration: world.service,
    pollMs: 10,
    stopTimeoutMs: 2_000,
    ...(options.armTimeoutMs ? { armTimeoutMs: options.armTimeoutMs } : {}),
  });
  const outcome = planTaskBenchmarkReplay({
    task: world.task,
    files: await world.exportedFiles(),
    arms: ARMS,
    startingPoint: await world.startingPoint(),
    engines: await listTaskBenchmarkReplayEngines(world.service),
    historyVisible: true,
  });
  if (outcome.kind !== 'plan')
    throw new Error(`plan refused: ${JSON.stringify(outcome.issues)}`);
  const run: TaskBenchmarkReplayRunRecord = {
    runId: 'run-1',
    taskId: world.task.id,
    taskCreatedAt: world.task.createdAt,
    startedBy: 'human:local:operator',
    createdAt: '2026-12-16T12:00:00.000Z',
    updatedAt: '2026-12-16T12:00:00.000Z',
    state: 'running',
    planDigest: outcome.view.planDigest,
    inputDigest: outcome.view.case.inputDigest,
    promptSha256: outcome.view.case.promptSha256,
    suiteSlug: outcome.view.case.suiteSlug,
    taskSlug: outcome.view.case.taskSlug,
    title: outcome.view.case.title,
    startingRef: outcome.view.case.startingRef,
    commit: options.commit ?? outcome.view.case.commit,
    planWarnings: outcome.view.warnings,
    grader: { kind: 'none' },
    checks: { state: 'not-run' },
    arms: outcome.view.arms.map((arm) => ({ ...arm, state: 'queued' })),
  };
  expect(await store.add(run)).toBe('added');
  const input = (stillAuthorized: () => boolean = () => true) => ({
    run,
    prompt: outcome.prompt,
    principalId: 'human:local:operator',
    projectSlug: 'widgets',
    projectDirectory: world.repo,
    repoPath: world.repo,
    taskWorktreePath: world.worktree.path,
    stillAuthorized,
  });
  const read = () =>
    store.read(
      world.task.id,
      world.task.createdAt,
      'run-1',
    ) as TaskBenchmarkReplayRunRecord;
  return { world, store, runner, run, input, read, prompt: outcome.prompt };
}

describe('Task benchmark replay runner (#6583)', () => {
  test('refuses private fields on writes and skips malformed stored runs without hiding valid ones', async () => {
    const { world, store, run, read } = await setup();
    const file = join(world.home, TASK_BENCHMARK_RUN_STORE_FILE);
    const original = readFileSync(file, 'utf8');
    const { taskId, taskCreatedAt, runId } = run;
    await expect(
      store.update(taskId, taskCreatedAt, runId, (r) => ({
        ...r,
        prompt: PROMPT,
      })),
    ).rejects.toThrow(/not valid/);
    const extra = { ...run, runId: 'extra', criteria: CRITERIA };
    await expect(store.add(extra)).rejects.toThrow(/not valid/);
    expect(readFileSync(file, 'utf8')).toEqual(original);
    const malformed = [
      { prompt: PROMPT },
      { arms: [] },
      ...[
        { index: 1 },
        { approvalMode: 'never' },
        {
          declared: {
            worker: 'foreman',
            harness: { type: 'test', model: 'demo', token: 'private' },
          },
        },
        { observed: { worktree: { committed: 'true', uncommitted: false } } },
        {
          workspace: {
            branch: 'b',
            baseCommit: 'c',
            verifiedHead: 'c',
            prompt: PROMPT,
          },
        },
      ].map((fields) => ({
        arms: [{ ...run.arms[0], ...fields }, run.arms[1]],
      })),
    ].map((fields, i) => ({ ...run, runId: `bad-${i}`, ...fields }));
    writeFileSync(
      file,
      JSON.stringify({ version: 1, tasks: { [taskId]: [...malformed, run] } }),
    );
    expect(
      new TaskBenchmarkReplayStore(world.home).list(taskId, taskCreatedAt),
    ).toEqual({ state: 'listed', runs: [run] });
    expect(read()).toEqual(run);
  });

  test('runs each arm in a fresh worktree at the starting commit and sends only the prompt', async () => {
    const { world, runner, input, read, prompt } = await setup();
    expect(prompt).toBe(PROMPT);

    await runner.run(input());

    const run = read();
    expect(run.state).toBe('finished');
    expect(run.arms.map((arm) => arm.state)).toEqual([
      'completed',
      'completed',
    ]);
    const folders = [world.claude.starts[0]?.cwd, world.codex.starts[0]?.cwd];
    for (const [index, folder] of folders.entries()) {
      expect(folder).toBeTruthy();
      const path = realpathSync(folder as string);
      // A new checkout for this arm only: never the Task's or the Project's.
      expect(path).not.toBe(realpathSync(world.worktree.path));
      expect(path).not.toBe(realpathSync(world.repo));
      expect(git(path, 'rev-parse', 'HEAD')).toBe(world.base);
      expect(existsSync(join(path, 'retry.ts'))).toBe(false);
      const arm = run.arms[index];
      expect(arm?.workspace).toEqual({
        branch: git(path, 'rev-parse', '--abbrev-ref', 'HEAD'),
        baseCommit: world.base,
        verifiedHead: world.base,
      });
      expect(arm?.observed?.worktree).toEqual({
        committed: false,
        uncommitted: true,
      });
    }
    expect(folders[0]).not.toBe(folders[1]);
    // The Task's own checkout and finished branch are untouched.
    expect(existsSync(join(world.worktree.path, 'answer-claude.txt'))).toBe(
      false,
    );
    expect(git(world.repo, 'rev-parse', 'station/task/task-task-1')).toBe(
      world.finished,
    );

    for (const [engine, model, approvalMode] of [
      [world.claude, 'claude-a', 'auto'],
      [world.codex, 'codex-a', 'ask'],
    ] as const) {
      const start = engine.starts[0];
      expect(start?.modelId).toBe(model);
      expect(start?.modelOptions).toMatchObject({ approvalMode });
      expect(start?.metadata).not.toHaveProperty(
        PROJECT_SESSION_CONTEXT_METADATA_KEY,
      );
      expect(start?.metadata).not.toHaveProperty('agentSlug');
      expect(start?.metadata).toMatchObject({
        projectSlug: 'widgets',
        worktree: { baseCommit: world.base },
        [TASK_BENCHMARK_REPLAY_SESSION_METADATA_KEY]: { runId: 'run-1' },
      });
      expect(engine.turns).toHaveLength(1);
      expect(engine.turns[0]?.input).toBe(PROMPT);
      // Reviewing a file never gives its prompt the operator's authorship.
      const storedTurn = world.eventStore.latestOwnTurnStarted(
        engine.turns[0]!.threadId,
      );
      expect(storedTurn?.payload).toMatchObject({ method: 'turn.started' });
      expect(storedTurn?.payload).not.toHaveProperty('authoredBy');
      const delivered = JSON.stringify([start, engine.turns[0]]);
      expect(delivered).not.toContain('CRITERIA-MARKER');
      expect(delivered).not.toContain('PROJECT-MEMORY-MARKER');
    }

    // Reported figures are kept; figures never reported stay absent.
    expect(run.arms[0]?.observed).toMatchObject({
      reportedModel: 'claude-a',
      costUsd: 0.42,
      inputTokens: 1200,
      outputTokens: 300,
    });
    const silent = run.arms[1]?.observed ?? {};
    expect(silent).not.toHaveProperty('costUsd');
    expect(silent).not.toHaveProperty('inputTokens');
    expect(silent).not.toHaveProperty('reportedModel');

    // The record holds digests, never the prompt or the criteria.
    const stored = readFileSync(
      join(world.home, TASK_BENCHMARK_RUN_STORE_FILE),
      'utf8',
    );
    expect(stored).not.toContain(PROMPT);
    expect(stored).not.toContain(CRITERIA);
  });

  test('without the option, a Session in the Project does carry its brief and memory', async () => {
    const { world } = await setup();
    await world.service.dispatch({
      type: 'startSession',
      input: {
        threadId: 'ordinary-chat',
        provider: 'claude',
        cwd: world.repo,
        metadata: { projectSlug: 'widgets', userId: 'human:local:operator' },
      },
    });
    const start = world.claude.starts.at(-1);
    expect(
      JSON.stringify(start?.metadata?.[PROJECT_SESSION_CONTEXT_METADATA_KEY]),
    ).toContain(PROJECT_MEMORY);
  });

  test('an unsafe repository configuration refuses the workspace and starts no later arm', async () => {
    const { world, runner, input, read } = await setup();
    git(world.repo, 'config', 'filter.smudger.smudge', 'cat');

    await runner.run(input());

    const run = read();
    expect(run.arms[0]).toMatchObject({
      state: 'failed',
      failure: { code: 'unsafe-checkout' },
    });
    expect(run.arms[1]).toMatchObject({
      state: 'not-started',
      failure: { code: 'stopped-after-earlier-failure' },
    });
    expect(world.claude.starts).toHaveLength(0);
    expect(world.codex.starts).toHaveLength(0);
  });

  test('a starting commit missing from the repository is refused, never fetched', async () => {
    const { world, runner, input, read } = await setup({
      commit: 'f'.repeat(40),
    });

    await runner.run(input());

    expect(read().arms[0]).toMatchObject({
      state: 'failed',
      failure: {
        code: 'workspace-refused',
        detail: 'task-worktree-base-unavailable',
      },
    });
    expect(read().arms[1]?.state).toBe('not-started');
    expect(world.claude.starts).toHaveLength(0);
  });

  test('a chat that reports another folder is an isolation mismatch and is stopped', async () => {
    const { world, runner, input, read } = await setup();
    world.claude.misreportFolder = true;

    await runner.run(input());

    const run = read();
    expect(run.arms[0]).toMatchObject({
      state: 'failed',
      failure: { code: 'isolation-mismatch', detail: 'chat' },
    });
    expect(world.claude.turns).toHaveLength(0);
    expect(world.claude.stopped).toContain(run.arms[0]?.sessionId);
    expect(run.arms[1]?.state).toBe('not-started');
    expect(world.codex.starts).toHaveLength(0);
  });

  test('an engine failure fails its own arm only', async () => {
    const { world, runner, input, read } = await setup();
    world.claude.script = { end: 'runtime.error' };

    await runner.run(input());

    expect(read().arms.map((arm) => [arm.state, arm.failure?.code])).toEqual([
      ['failed', 'runtime-error'],
      ['completed', undefined],
    ]);
  });

  test('withdrawn authority before the run starts nothing', async () => {
    const { world, runner, input, read } = await setup();

    await runner.run(input(() => false));

    expect(read().arms.map((arm) => [arm.state, arm.failure?.code])).toEqual([
      ['not-started', 'authority-withdrawn'],
      ['not-started', 'authority-withdrawn'],
    ]);
    expect(git(world.repo, 'worktree', 'list').split('\n')).toHaveLength(2);
  });

  test('a chat started during revocation never receives the prompt', async () => {
    const { world, runner, input, read } = await setup();
    await runner.run(input(() => world.claude.starts.length === 0));
    expect(world.claude.starts).toHaveLength(1);
    expect(world.claude.turns).toHaveLength(0);
    expect(world.claude.stopped).toContain(read().arms[0]?.sessionId);
    expect(read().arms[0]?.failure?.code).toBe('authority-withdrawn');
    expect(world.codex.starts).toHaveLength(0);
  });

  test('authority withdrawn while arms run stops their chats', async () => {
    const { world, runner, input, read } = await setup();
    world.claude.script = { hang: true };
    world.codex.script = { hang: true };
    let authorized = true;

    const done = runner.run(input(() => authorized));
    await until(() => world.codex.turns.length === 1, 'both turns');
    authorized = false;
    await done;

    const run = read();
    expect(run.arms.map((arm) => [arm.state, arm.failure?.code])).toEqual([
      ['failed', 'authority-withdrawn'],
      ['failed', 'authority-withdrawn'],
    ]);
    expect(world.claude.stopped).toContain(run.arms[0]?.sessionId);
    expect(world.codex.stopped).toContain(run.arms[1]?.sessionId);
  });

  test('cancel stops a run under way', async () => {
    const { world, runner, input, read } = await setup();
    world.claude.script = { hang: true };
    world.codex.script = { hang: true };

    const done = runner.run(input());
    await until(() => world.codex.turns.length === 1, 'both turns');
    expect(runner.cancel('run-1')).toBe(true);
    await done;

    const run = read();
    expect(run.state).toBe('canceled');
    expect(run.arms.map((arm) => arm.state)).toEqual(['canceled', 'canceled']);
    expect(world.codex.stopped).toContain(run.arms[1]?.sessionId);
    expect(runner.cancel('run-1')).toBe(false);
  });

  test('records uncertainty when dispatching the stop fails', async () => {
    const { world, runner, input, read } = await setup();
    world.claude.script = { hang: true };
    world.codex.script = { hang: true };
    const done = runner.run(input());
    await until(() => world.codex.turns.length === 1, 'both turns');
    const dispatch = vi
      .spyOn(world.service, 'dispatch')
      .mockRejectedValue(new Error('offline'));
    try {
      expect(runner.cancel('run-1')).toBe(true);
      await done;
      expect(dispatch).toHaveBeenCalledTimes(2);
      expect(read().arms.map((arm) => [arm.state, arm.failure?.code])).toEqual([
        ['failed', 'stop-unconfirmed'],
        ['failed', 'stop-unconfirmed'],
      ]);
    } finally {
      dispatch.mockRestore();
    }
  });

  test('an arm past its time limit is stopped and recorded as timed out', async () => {
    const { world, runner, input, read } = await setup({ armTimeoutMs: 400 });
    world.codex.script = { hang: true };

    await runner.run(input());

    const run = read();
    expect(run.arms.map((arm) => arm.state)).toEqual([
      'completed',
      'timed-out',
    ]);
    expect(world.codex.stopped).toContain(run.arms[1]?.sessionId);
  });
});
