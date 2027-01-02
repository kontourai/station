import type { TurnDeliveryOutcome } from '@kontourai/station-contracts/orchestration';
import {
  type ApiRequestScope,
  getTurnDelivery,
  listConversationInbox,
} from '@kontourai/station-sdk/client';
import type {
  OutboundDeliveryLookup,
  OutboundStationIdentity,
} from './outboundQueue';

/**
 * Station's delivery lookup (`GET …/turn-deliveries/:key`) as the outbox and
 * the live send use it. Loaded only when a send is slow or a row needs
 * reconciling.
 */

/** No answer to a send after this long: ask Station whether it has it. */
export const IN_FLIGHT_FIRST_CHECK_MS = 5_000;
/** Backoff ceiling for asking again while Station keeps answering `received`. */
export const DELIVERY_CHECK_MAX_INTERVAL_MS = 30_000;

/** The conversation id a send named; a first send names its chat's id. */
export function lookupTurnDelivery(
  apiBase: string,
  requestScope?: ApiRequestScope,
): OutboundDeliveryLookup {
  return async (turn) => {
    if (turn.inboxSteerHead) {
      if (!turn.conversationId)
        throw new Error('The steer has no conversation identity.');
      const entries = await listConversationInbox(
        apiBase,
        turn.conversationId,
        { requestScope },
      );
      const entry = entries.find(
        (item) => item.clientTurnId === turn.clientTurnId,
      );
      if (!entry)
        return {
          outcome: 'not-received',
          conversationId: turn.conversationId,
          clientTurnId: turn.clientTurnId,
        };
      if (
        entry.kind !== 'steer' ||
        entry.ownedByCaller !== true ||
        entry.message !== turn.content ||
        entry.expectedHead !== turn.inboxSteerHead
      )
        return {
          outcome: 'indeterminate',
          conversationId: turn.conversationId,
          clientTurnId: turn.clientTurnId,
        };
      return {
        outcome: 'inbox-accepted',
        conversationId: turn.conversationId,
        clientTurnId: turn.clientTurnId,
      };
    }
    return getTurnDelivery(
      apiBase,
      turn.conversationId ?? turn.sessionId,
      turn.clientTurnId,
      {
        ...(turn.projectSlug ? { projectSlug: turn.projectSlug } : {}),
        requestScope,
      },
    );
  };
}

/**
 * While a send's request is still out, asks Station after
 * {@link IN_FLIGHT_FIRST_CHECK_MS} and then with doubling backoff what it knows
 * about the key, reporting each answer. Reports only: it never resends or
 * aborts, since the request in flight may still land. Stops at a final
 * answer (started, indeterminate, expired) or when the returned stop is
 * called.
 */
export function watchInFlightDelivery(input: {
  apiBase: string;
  requestScope?: ApiRequestScope;
  conversationId: string;
  clientTurnId: string;
  projectSlug?: string;
  onAnswer: (outcome: TurnDeliveryOutcome) => void;
  firstCheckMs?: number;
}): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lookup = lookupTurnDelivery(input.apiBase, input.requestScope);
  const schedule = (delay: number) => {
    timer = setTimeout(async () => {
      if (stopped) return;
      let outcome: TurnDeliveryOutcome | undefined;
      try {
        const answer = await lookup({
          clientTurnId: input.clientTurnId,
          conversationId: input.conversationId,
          sessionId: input.conversationId,
          projectSlug: input.projectSlug,
        } as Parameters<OutboundDeliveryLookup>[0]);
        if (answer.clientTurnId === input.clientTurnId)
          outcome =
            answer.outcome === 'inbox-accepted' ? 'queued' : answer.outcome;
      } catch {
        // Unreachable right now; the request itself will settle or fail.
      }
      if (stopped) return;
      if (outcome) input.onAnswer(outcome);
      if (
        outcome === 'started' ||
        outcome === 'indeterminate' ||
        outcome === 'expired' ||
        outcome === 'unknown'
      )
        return;
      schedule(Math.min(delay * 2, DELIVERY_CHECK_MAX_INTERVAL_MS));
    }, delay);
  };
  schedule(input.firstCheckMs ?? IN_FLIGHT_FIRST_CHECK_MS);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/**
 * The user's re-check of one unconfirmed message: asks the Station this
 * renderer is connected to about the message's own key and applies the
 * answer (`outboundDispatch.check`). Never resends: a row that proves never
 * received becomes not sent, for the user to retry with the same key.
 */
export async function recheckOutboundTurn(
  clientTurnId: string,
  owner?: {
    station: OutboundStationIdentity;
    requestScope: ApiRequestScope;
    conversationId?: string;
  },
  byItself?: boolean,
): Promise<TurnDeliveryOutcome | undefined> {
  const { outboundDispatch, currentOutboundStation } = await import(
    './outboundQueue'
  );
  const station = owner?.station ?? currentOutboundStation();
  if (!station) throw new Error('Reconnect before checking this message.');
  return outboundDispatch.check(
    clientTurnId,
    lookupTurnDelivery(station.apiBase, owner?.requestScope),
    station,
    owner?.conversationId,
    byItself,
  );
}

/** Check the five newest messages in order, without dispatching or resending. */
export async function checkInboxDeliveries<Turn>(
  turns: readonly Turn[],
  check: (turn: Turn) => Promise<TurnDeliveryOutcome | undefined>,
) {
  const selected = turns.slice(-5);
  const remaining = turns.length - selected.length;
  const outcomes: (TurnDeliveryOutcome | undefined)[] = [];
  for (const turn of selected) outcomes.push(await check(turn));
  return {
    settled:
      remaining === 0 &&
      outcomes.every(
        (outcome) => outcome === 'started' || outcome === 'not-received',
      ),
    outcomes,
    remaining,
  };
}
