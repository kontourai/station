import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import type { OutboundDispatchTurn } from '../../lib/outboundQueue';

export interface UnsentMessage {
  id: string;
  /** What the person wrote, on one line. */
  text: string;
  why: string;
  at: number;
  projectSlug?: string;
  conversationId?: string;
  sessionId: string;
  /** How "Send now" sends it; absent when sending again can't work. */
  send?: 'retry' | 'held';
}

/**
 * The kept messages Station surely never got and nothing will send by itself.
 * One that may have arrived is never here: sending that again could do the
 * work twice, so it goes on being looked up instead.
 */
export function unsentMessages(
  turns: readonly OutboundDispatchTurn[],
): UnsentMessage[] {
  return turns.flatMap((turn): UnsentMessage[] => {
    const failed = turn.status === 'failed';
    // The window that held it is closed, and no other one picks it up.
    const left = turn.status === 'pending' && turn.holderGone === true;
    if (!failed && !left) return [];
    const blocked = turn.refusalCode === MODEL_PROVIDER_AMBIGUOUS_CODE;
    const send = left ? 'held' : blocked ? undefined : 'retry';
    return [
      {
        id: turn.clientTurnId,
        text: turn.content.replace(/\s+/g, ' ').trim() || 'A file',
        why: left
          ? 'Not sent: its window was closed first'
          : blocked
            ? 'Not sent: choose a provider in the chat first'
            : 'Not sent. Your text is kept here',
        at: turn.lastAttemptAt ?? turn.createdAt,
        sessionId: turn.sessionId,
        ...(turn.projectSlug ? { projectSlug: turn.projectSlug } : {}),
        ...(turn.conversationId ? { conversationId: turn.conversationId } : {}),
        ...(send ? { send } : {}),
      },
    ];
  });
}
