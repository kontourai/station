import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { canonicalTerminalOutcome } from '../orchestration/canonical-terminal-outcome.js';
import type { EventStore } from '../orchestration/event-store.js';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';

/**
 * How a turn that a channel waits for ended. `open`: not yet, as far as Station
 * can tell. `sessionId` is the session that answered: a chat goes on in a new
 * one when its engine ended, so it need not be the one the channel names.
 */
export type TurnEnd =
  | { readonly kind: 'open' }
  | { readonly kind: 'completed'; readonly sessionId: string }
  | { readonly kind: 'unfinished' };

const MAY_END = ['turn.completed', 'turn.aborted', 'runtime.error'];

/** What the gateway asks Station's records about an answer. */
export function discordAnswers(
  events: Pick<EventStore, 'listTurnEventsByMethods'>,
  chats: Pick<
    OrchestrationService,
    'conversationSessionIds' | 'readSessionMessages'
  >,
) {
  return {
    /** The text of one finished turn, from the session that answered. */
    readTranscript: (turn: { sessionId: string; turnId: string }): string =>
      chats
        .readSessionMessages(turn.sessionId, INTERNAL_SESSION_READ_SCOPE)
        .filter(
          (message) =>
            message.role === 'assistant' &&
            message.metadata?.turnId === turn.turnId,
        )
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'text')
        .map((part) => part.text ?? '')
        .join(''),
    turnEnd(turn: { sessionId: string; turnId: string }): TurnEnd {
      let unfinished = false;
      for (const sessionId of chats.conversationSessionIds(turn.sessionId)) {
        // An error that the engine tries again after is no end.
        const outcomes = events
          .listTurnEventsByMethods(
            sessionId,
            turn.turnId,
            MAY_END,
            100,
            undefined,
            0,
            'latest',
          )
          .map(({ payload }) => canonicalTerminalOutcome(payload));
        if (outcomes.includes('completed'))
          return { kind: 'completed', sessionId };
        unfinished ||= outcomes.some(Boolean);
      }
      return { kind: unfinished ? 'unfinished' : 'open' };
    },
  };
}
