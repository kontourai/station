import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import { useCallback } from 'react';
import { conversationWorkplace, type Workplace } from './conversationWorkplace';

export const trimmedFolder = (path: string) =>
  path.trim().replace(/[\\/]+$/, '');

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
