import type { ToastAction } from './ToastContext';

/** One chat whose turn ended while its person was elsewhere. */
export interface TurnNotice {
  /** The thread that ended. */
  sessionId: string;
  /** The chat it belongs to. */
  chatKey?: string;
  message: string;
  conversationTitle: string;
  detail?: string;
  metadata?: Record<string, unknown>;
  onNavigate: () => void;
}

/** A failure stays a little longer. It also counts under Needs you. */
export const TURN_NOTICE_MS = { finished: 5000, failed: 8000 } as const;
/**
 * The most a notice is on screen in all. Each chat that joins starts its time
 * again, so without an end a busy hour would keep it up forever.
 */
export const TURN_NOTICE_MAX_MS = 10_000;
/** One that found no room for a minute is old news. The Inbox has it. */
export const TURN_NOTICE_WAIT_MS = 60_000;

/**
 * What the one notice says. A single chat is told as itself, several as one
 * line that names them, so the card has the same rows either way.
 */
export function turnNoticeContent(
  turns: readonly TurnNotice[],
  failed: boolean,
  openAll: () => void,
): {
  sessionId?: string;
  message: string;
  conversationTitle: string;
  metadata?: Record<string, unknown>;
  onNavigate: () => void;
  actions: ToastAction[];
} {
  const [only] = turns;
  const open = (onClick: () => void): ToastAction[] => [
    { label: 'Open', variant: 'primary', onClick },
  ];
  if (turns.length === 1)
    return {
      sessionId: only.sessionId,
      message: only.message,
      conversationTitle: only.conversationTitle,
      metadata: only.detail ? { detail: only.detail } : only.metadata,
      onNavigate: only.onNavigate,
      actions: open(only.onNavigate),
    };
  return {
    message: `${turns.length} chats ${failed ? 'failed' : 'finished'}`,
    conversationTitle: turns
      .map(({ conversationTitle }) => conversationTitle)
      .join(', '),
    onNavigate: openAll,
    actions: open(openAll),
  };
}
