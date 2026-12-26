import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';

export interface Workplace {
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
