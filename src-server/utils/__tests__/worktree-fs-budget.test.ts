import { expect, test, vi } from 'vitest';
import {
  createWorktreeFilesystemBudget,
  WorktreeFilesystemBusy,
} from '../worktree-fs-budget.js';

function held() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('cancelling a waiting call never starts it or consumes a slot', async () => {
  const budget = createWorktreeFilesystemBudget();
  const first = held();
  const second = held();
  const a = budget.run(() => first.promise);
  const b = budget.run(() => second.promise);
  const controller = new AbortController();
  const cancelled = vi.fn(async () => {});
  const waiting = budget.run(cancelled, controller.signal);
  controller.abort();
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  const entered = vi.fn(async () => {});
  const next = budget.run(entered);
  try {
    expect(cancelled).not.toHaveBeenCalled();
    expect(entered).not.toHaveBeenCalled();
    first.resolve();
    await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(1));
    expect(cancelled).not.toHaveBeenCalled();
  } finally {
    first.resolve();
    second.resolve();
  }
  await Promise.all([a, b, next]);
  expect(budget.busy()).toBe(false);
});

test('cancelling started calls retains their slots and returns capacity as each call settles', async () => {
  const budget = createWorktreeFilesystemBudget();
  const calls = [held(), held()];
  const controllers = calls.map(() => new AbortController());
  const running = calls.map(({ promise }, index) =>
    budget.run(() => promise, controllers[index]!.signal),
  );
  for (const controller of controllers) controller.abort();
  const entered = vi.fn(async () => {});
  try {
    expect(budget.busy()).toBe(true);
    await expect(budget.run(entered)).rejects.toBeInstanceOf(
      WorktreeFilesystemBusy,
    );
    expect(entered).not.toHaveBeenCalled();
    calls[0]!.resolve();
    await running[0];
    expect(budget.busy()).toBe(false);
    const next = budget.run(entered);
    await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(1));
    await next;
  } finally {
    for (const call of calls) call.resolve();
    await Promise.all(running);
  }
  await Promise.all([budget.run(entered), budget.run(entered)]);
  expect(entered).toHaveBeenCalledTimes(3);
  expect(budget.busy()).toBe(false);
});

test('a throwing capacity listener leaves the next listener and the filesystem result intact', async () => {
  const budget = createWorktreeFilesystemBudget();
  const first = held();
  const second = held();
  const a = new AbortController();
  const b = new AbortController();
  const result = budget.run(async () => {
    await first.promise;
    return 'original result';
  }, a.signal);
  const other = budget.run(() => second.promise, b.signal);
  a.abort();
  b.abort();
  budget.onAvailable(() => {
    throw new Error('subscriber failed');
  });
  const listener = vi.fn();
  budget.onAvailable(listener);
  try {
    first.resolve();
    await expect(result).resolves.toBe('original result');
    expect(listener).toHaveBeenCalledTimes(1);
  } finally {
    first.resolve();
    second.resolve();
    await other;
  }
});
