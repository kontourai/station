const FILESYSTEM_SLOTS = 2;
export const WORKTREE_PROBE_MS = 2_000;

export class WorktreeFilesystemBusy extends Error {}

/** A timed-out call holds its slot until the OS returns. */
export function createWorktreeFilesystemBudget() {
  let active = 0;
  let hung = 0;
  const waiting = new Set<() => void>();
  const busy = () => hung >= FILESYSTEM_SLOTS;
  const wake = () => {
    for (const notify of waiting) notify();
  };

  async function run<T>(
    operation: () => Promise<T>,
    signal?: AbortSignal,
    cleanup = false,
  ): Promise<T> {
    while (active >= FILESYSTEM_SLOTS) {
      signal?.throwIfAborted();
      if (!cleanup && busy()) throw new WorktreeFilesystemBusy();
      await new Promise<void>((resolve) => {
        const notify = () => {
          waiting.delete(notify);
          signal?.removeEventListener('abort', notify);
          resolve();
        };
        waiting.add(notify);
        signal?.addEventListener('abort', notify, { once: true });
      });
    }
    signal?.throwIfAborted();
    active++;
    let overdue = false;
    const timer = setTimeout(() => {
      overdue = true;
      hung++;
      if (busy()) wake();
    }, WORKTREE_PROBE_MS);
    timer.unref();
    try {
      return await operation();
    } finally {
      clearTimeout(timer);
      if (overdue) hung--;
      active--;
      wake();
    }
  }

  return { busy, run };
}

export type WorktreeFilesystemBudget = ReturnType<
  typeof createWorktreeFilesystemBudget
>;
