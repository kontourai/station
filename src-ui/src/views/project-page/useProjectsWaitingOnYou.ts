import {
  useOrchestrationSessionsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { useEffect, useMemo, useState } from 'react';

type OverviewModel = typeof import('./project-overview-model');

/**
 * Tasks Waiting on you per Project slug (#5064): one Tasks read for every
 * Project and the shared session list, placed by the Overview's own rule
 * (`projectWaitingOnYouCounts`). A read that has not answered counts
 * nothing, so no count appears from a guess.
 *
 * The sidebar mounts this on first paint, so the projection (the contract's
 * Task lane and Overview rules) is loaded on demand. Until it has loaded,
 * nothing is counted.
 */
export function useProjectsWaitingOnYou(): ReadonlyMap<string, number> {
  const [model, setModel] = useState<OverviewModel | null>(null);
  useEffect(() => {
    if (model) return;
    let live = true;
    void import('./project-overview-model').then(
      (loaded) => {
        if (live) setModel(loaded);
      },
      // A chunk that fails to load counts nothing; the dot stays hidden.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [model]);
  const { data: tasks } = useTasksQuery(undefined);
  const sessionsQuery = useOrchestrationSessionsQuery();
  const sessions = sessionsQuery.data;
  const sessionsKnown = sessions !== undefined && !sessionsQuery.isError;
  return useMemo(
    () =>
      model && tasks
        ? model.projectWaitingOnYouCounts({
            tasks,
            sessions: sessions ?? [],
            sessionsKnown,
          })
        : new Map<string, number>(),
    [model, tasks, sessions, sessionsKnown],
  );
}
