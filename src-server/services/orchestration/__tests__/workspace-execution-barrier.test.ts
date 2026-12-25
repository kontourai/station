import { expect, test, vi } from 'vitest';
import {
  UNKNOWN_WORKSPACE_KEY,
  WorkspaceExecutionBarrier,
  WorkspaceExecutionBusyError,
  WorkspaceExecutionUnknownError,
} from '../workspace-execution-barrier.js';

test('refuses restore while any same-workspace turn is active and admits another workspace', async () => {
  const barrier = new WorkspaceExecutionBarrier();
  const started = await barrier.runTurnStart(
    '/repo',
    'thread-a',
    async () => Promise.resolve('started'),
    () => true,
  );
  expect(started).toBe('started');
  await expect(
    barrier.runExclusive('/repo', async () => 'restore'),
  ).rejects.toBeInstanceOf(WorkspaceExecutionBusyError);
  await expect(
    barrier.runExclusive('/other', async () => 'parallel'),
  ).resolves.toBe('parallel');
  barrier.releaseThread('thread-a');
  await expect(
    barrier.runExclusive('/repo', async () => 'restore'),
  ).resolves.toBe('restore');
});

test('blocks a new second-session start for the entire restore transaction', async () => {
  const barrier = new WorkspaceExecutionBarrier();
  let finishRestore!: () => void;
  const restore = barrier.runExclusive(
    '/repo',
    () => new Promise<void>((resolve) => (finishRestore = resolve)),
  );
  const start = vi.fn(async () => 'started');
  const pendingStart = barrier.runTurnStart(
    '/repo',
    'thread-b',
    start,
    () => true,
  );
  // The admitted provider turn remains active after start acknowledgement.
  await Promise.resolve();
  expect(start).not.toHaveBeenCalled();
  finishRestore();
  await restore;
  await expect(pendingStart).resolves.toBe('started');
});

test('does not resurrect a turn that terminates before start acknowledgement', async () => {
  const barrier = new WorkspaceExecutionBarrier();
  let acknowledge!: () => void;
  let retained = true;
  const starting = barrier.runTurnStart(
    '/repo',
    'thread-fast',
    () => new Promise<void>((resolve) => (acknowledge = resolve)),
    () => retained,
  );
  retained = false;
  barrier.releaseThread('thread-fast');
  acknowledge();
  await starting;
  await expect(
    barrier.runExclusive('/repo', async () => 'restore'),
  ).resolves.toBe('restore');
});

test('refuses every restore beside a turn whose workspace is unknown', async () => {
  const barrier = new WorkspaceExecutionBarrier();
  await barrier.runTurnStart(
    UNKNOWN_WORKSPACE_KEY,
    'thread-unknown',
    async () => undefined,
    () => true,
  );
  await expect(
    barrier.runExclusive('/repo', async () => 'restore'),
  ).rejects.toBeInstanceOf(WorkspaceExecutionUnknownError);
  // Other chats go on.
  await expect(
    barrier.runTurnStart(
      '/repo',
      'thread-a',
      async () => 'started',
      () => false,
    ),
  ).resolves.toBe('started');
  barrier.releaseThread('thread-unknown');
  await expect(
    barrier.runExclusive('/repo', async () => 'restore'),
  ).resolves.toBe('restore');
});

test('a turn whose workspace is unknown waits for every running restore', async () => {
  const barrier = new WorkspaceExecutionBarrier();
  const finish: Array<() => void> = [];
  const restores = ['/repo', '/other'].map((key) =>
    barrier.runExclusive(
      key,
      () => new Promise<void>((resolve) => finish.push(resolve)),
    ),
  );
  const start = vi.fn(async () => 'started');
  const pending = barrier.runTurnStart(
    UNKNOWN_WORKSPACE_KEY,
    'thread-unknown',
    start,
    () => false,
  );
  finish[0]!();
  await restores[0];
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(start).not.toHaveBeenCalled();
  finish[1]!();
  await expect(pending).resolves.toBe('started');
  await restores[1];
});
