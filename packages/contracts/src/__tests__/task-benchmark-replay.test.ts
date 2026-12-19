import { describe, expect, test } from 'vitest';
import {
  isTaskBenchmarkReplayRefusalCode,
  type TaskBenchmarkReplayRunRecord,
  taskBenchmarkReplayRunWarnings,
} from '../task-benchmark-replay.js';

const COMMIT = 'a'.repeat(40);

function run(
  arms: Array<Partial<TaskBenchmarkReplayRunRecord['arms'][number]>>,
): TaskBenchmarkReplayRunRecord {
  return {
    runId: 'run-1',
    taskId: 'task-1',
    taskCreatedAt: '2026-12-01T00:00:00.000Z',
    startedBy: 'human:local:operator',
    createdAt: '2026-12-16T12:00:00.000Z',
    updatedAt: '2026-12-16T12:00:00.000Z',
    state: 'finished',
    planDigest: 'b'.repeat(64),
    inputDigest: 'c'.repeat(64),
    promptSha256: 'd'.repeat(64),
    suiteSlug: 'retry-bug',
    taskSlug: 'fix-retry',
    title: 'Fix the retry bug',
    startingRef: `github.com:acme/widgets@${COMMIT}`,
    commit: COMMIT,
    planWarnings: ['engine-user-settings'],
    grader: { kind: 'none' },
    checks: { state: 'not-run' },
    arms: arms.map((arm, index) => ({
      index,
      label: `Arm ${index}`,
      engine: 'claude',
      model: 'claude-a',
      approvalMode: 'ask',
      warnings: [],
      state: 'completed',
      ...arm,
    })),
  };
}

describe('taskBenchmarkReplayRunWarnings (#6583)', () => {
  test('a complete run on an unchanged Task has no warnings', () => {
    expect(
      taskBenchmarkReplayRunWarnings(run([{}, {}]), {
        taskDone: true,
        startingCommit: COMMIT,
      }),
    ).toEqual([]);
  });

  test('flags a reopened Task, another or unknown starting commit, another reported model and a partial run', () => {
    const warnings = taskBenchmarkReplayRunWarnings(
      run([{ observed: { reportedModel: 'claude-b' } }, { state: 'failed' }]),
      { taskDone: false, startingCommit: undefined },
    );
    expect(warnings).toEqual([
      'task-changed',
      'starting-commit-changed',
      'reported-model-differs',
      'incomplete',
    ]);
  });

  test('a model the engine did not report is not a mismatch', () => {
    expect(
      taskBenchmarkReplayRunWarnings(run([{ observed: {} }, {}]), {
        taskDone: true,
        startingCommit: COMMIT,
      }),
    ).toEqual([]);
  });

  test('recognises only its own refusal codes', () => {
    expect(isTaskBenchmarkReplayRefusalCode('task_benchmark_replay_busy')).toBe(
      true,
    );
    expect(isTaskBenchmarkReplayRefusalCode('task_benchmark_privacy')).toBe(
      false,
    );
  });
});
