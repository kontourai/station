const FILESYSTEM_SLOTS = 2;
export const WORKTREE_PROBE_MS = 2_000;

export class WorktreeFilesystemBusy extends Error {}

/** A started call holds its slot until the OS returns, even after cancellation. */
export function createWorktreeFilesystemBudget() {
  let active = 0;
  let hung = 0;
  const waiting = new Set<() => void>();
  const available = new Set<() => void>();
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
    const markHung = () => {
      if (overdue) return;
      overdue = true;
      hung++;
      if (busy()) wake();
    };
    const timer = setTimeout(markHung, WORKTREE_PROBE_MS);
    timer.unref();
    signal?.addEventListener('abort', markHung, { once: true });
    try {
      return await operation();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', markHung);
      const wasBusy = busy();
      if (overdue) hung--;
      active--;
      wake();
      if (wasBusy) {
        for (const notify of available) {
          try {
            notify();
          } catch {
            // A subscriber cannot change the filesystem call's result.
          }
        }
      }
    }
  }

  return {
    busy,
    run,
    onAvailable(notify: () => void): () => void {
      available.add(notify);
      return () => available.delete(notify);
    },
  };
}

export type WorktreeFilesystemBudget = ReturnType<
  typeof createWorktreeFilesystemBudget
>;
