import { createContext } from 'react';

/** One answer of the chat a dock shows. */
export interface AnswerDetailsTarget {
  /** The dock's chat store id for the chat; the session id when absent. */
  chatStoreId?: string;
  sessionId: string;
  turnId: string;
}

/**
 * Opens Details › Work at one answer of the chat the dock shows, and says
 * whether it did. The dock provides it in every preview state (unlike the
 * Chat details intent, whose presence means the preview is on), so the
 * classic Basis chip opens the same sheet. False for another chat's answer,
 * or while the dock has no recorded chat to describe; the chip then opens
 * the Basis pane instead.
 */
export const AnswerDetailsContext = createContext<
  ((target: AnswerDetailsTarget, trigger: HTMLElement) => boolean) | null
>(null);
