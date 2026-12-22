import { useEffect, useReducer, useState } from 'react';
import type { HomeTaskStatus } from './home-task-status';

/**
 * Home and the inboxes word a durable Task by the Tasks board's derivation
 * (#5057, `home-task-status.ts`). That derivation is only needed once a Task
 * has arrived, so it loads then rather than before the Cold Home composer
 * paints. Until it has loaded, callers hold Tasks back exactly as while the
 * Task read is still pending.
 */
let loaded: HomeTaskStatus | undefined;
let loading: Promise<HomeTaskStatus> | undefined;

/** The Task derivation if it has loaded; `buildHomeWorkItems`' default. */
export const loadedHomeTaskStatus = () => loaded;

/** Loads the Task derivation once; a failed load is attempted again. */
export function loadHomeTaskStatus(): Promise<HomeTaskStatus> {
  loading ??= import('./home-task-status').then(
    (module) => (loaded = module.homeTaskStatus),
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

/**
 * The Task derivation for `tasks`, loading it when they hold a Task.
 * `pending`: Tasks arrived but cannot be worded yet, so they are not shown.
 * `failed`: loading it for these Tasks failed; the next Tasks try again.
 */
export function useHomeTaskStatus(tasks: readonly unknown[] | undefined): {
  status?: HomeTaskStatus;
  pending: boolean;
  failed: boolean;
} {
  // Re-renders once the derivation has loaded.
  const [, settle] = useReducer((n: number) => n + 1, 0);
  const [failedFor, setFailedFor] = useState<unknown>();
  const needed = !loaded && !!tasks?.length;
  useEffect(() => {
    if (needed) loadHomeTaskStatus().then(settle, () => setFailedFor(tasks));
  }, [needed, tasks]);
  const failed = needed && failedFor === tasks;
  return { status: loaded, pending: needed && !failed, failed };
}
