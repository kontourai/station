/**
 * #3418: Session titles for Station tool phrases ("Waited for “Fix login”").
 * Only a real `displayTitle` is used; anything else reads "a Session".
 */
import {
  type OrchestrationSessionSummary,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { createContext, type ReactNode, useContext, useMemo } from 'react';

type SessionTitle = (sessionId: string) => string | undefined;

const StationSessionTitles = createContext<SessionTitle | undefined>(undefined);

function selectTitles(
  sessions: OrchestrationSessionSummary[],
): [threadId: string, title: string][] {
  return sessions.flatMap((session) => {
    const title = session.displayTitle?.trim();
    return title ? [[session.threadId, title] as [string, string]] : [];
  });
}

export function StationSessionTitlesProvider({
  children,
}: {
  children: ReactNode;
}) {
  // Selected and deep-shared, so a Session-list refresh that changes no title
  // re-renders neither this provider nor any tool row.
  const { data: titles } = useOrchestrationSessionsQuery({
    select: selectTitles,
  });
  const sessionTitle = useMemo<SessionTitle>(() => {
    const byId = new Map(titles);
    return (sessionId) => byId.get(sessionId);
  }, [titles]);
  return (
    <StationSessionTitles.Provider value={sessionTitle}>
      {children}
    </StationSessionTitles.Provider>
  );
}

/** The provider's title lookup, or undefined outside it. */
export function useStationSessionTitle(): SessionTitle | undefined {
  return useContext(StationSessionTitles);
}
