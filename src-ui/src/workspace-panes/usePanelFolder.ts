import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import { useCallback } from 'react';

export const trimmedFolder = (path: string) =>
  path.trim().replace(/[\\/]+$/, '');

interface Workplace {
  folder: string;
  /** The chat's Session, when it works outside the Project's own folder. */
  thread: string | null;
  /** The chat's own title, once it has one. */
  chatTitle: string | null;
}

/** Where a conversation's newest Session works, that Session, and its title. */
export function conversationWorkplace(
  sessions: readonly OrchestrationSessionSummary[],
  conversationId: string,
): Workplace | null {
  const newestFirst = sessions
    .filter(
      (session) =>
        session.conversationId === conversationId ||
        session.threadId === conversationId,
    )
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const working = newestFirst.find((session) => session.cwd);
  // A Session that has only just taken over may not carry the title yet.
  const titled = newestFirst.find((session) => session.displayTitle?.trim());
  return working?.cwd
    ? {
        folder: working.cwd,
        thread: working.threadId,
        chatTitle: titled?.displayTitle?.trim() ?? null,
      }
    : null;
}

type PanelFolder =
  | ({ state: 'ready' } & Workplace)
  /** Not known yet: the Project's folder could be the wrong one. */
  | { state: 'pending' }
  | { state: 'failed'; error: unknown; retry: () => void };

/**
 * The folder a chat's docked tools work in, which can be a copy of the Project
 * beside it; the Project's own until the chat has worked anywhere. A tool waits
 * for the answer, so it never shows (or changes) the main folder for a chat
 * that works in another one.
 */
export function usePanelFolder(
  conversationId: string,
  projectFolder: string,
): PanelFolder {
  const select = useCallback(
    (sessions: OrchestrationSessionSummary[]) =>
      conversationWorkplace(sessions, conversationId),
    [conversationId],
  );
  const { data, error, refetch } = useOrchestrationSessionsQuery({ select });
  if (data !== undefined) {
    const elsewhere =
      data && trimmedFolder(data.folder) !== trimmedFolder(projectFolder);
    return elsewhere
      ? { state: 'ready', ...data }
      : {
          state: 'ready',
          folder: projectFolder,
          thread: null,
          chatTitle: null,
        };
  }
  return error
    ? { state: 'failed', error, retry: () => void refetch() }
    : { state: 'pending' };
}
