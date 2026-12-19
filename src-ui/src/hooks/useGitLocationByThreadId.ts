import {
  type GitReadLocation,
  type OrchestrationSessionSummary,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { useMemo } from 'react';

type GitLocationEntry = [threadId: string, location: GitReadLocation];

/** Plain tuples, so the session query deep-shares an unchanged selection. */
function selectGitLocations(
  sessions: OrchestrationSessionSummary[],
): GitLocationEntry[] {
  return sessions
    .filter((session) => !!session.cwd && !!session.projectSlug)
    .map((session) => [
      session.threadId,
      {
        projectSlug: session.projectSlug as string,
        workingDir: session.cwd as string,
      },
    ]);
}

/**
 * Where an inbox row's hover card reads its git facts: the local session's
 * working directory and its Project, keyed by orchestration thread id. The
 * ONE derivation — the dock's inbox, its mobile task switcher and Home's work
 * rows all read it, so a row shows the same branch wherever it appears.
 *
 * Only local sessions have a working directory worth answering:
 * `useOrchestrationSessionsQuery` never carries remote environments'
 * sessions, so a remote row resolves nothing. #2412: a git read names its
 * Project, so only a session bound to one gets a git section; an unbound
 * chat's folder is not read.
 *
 * Referentially stable while every session's thread, Project and folder are,
 * which the dock panel's `memo()` wrap relies on: the session list is read
 * again on every turn-progress tick, and those reads rarely move a folder.
 */
export function useGitLocationByThreadId(): ReadonlyMap<
  string,
  GitReadLocation
> {
  const { data: entries } = useOrchestrationSessionsQuery({
    select: selectGitLocations,
  });
  return useMemo(() => new Map(entries), [entries]);
}
