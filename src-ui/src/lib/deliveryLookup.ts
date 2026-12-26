import type { TurnDeliveryOutcome } from '@kontourai/station-contracts/orchestration';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { deliveryCheckResult } from '../components/chat/deliveryLabels';
import type {
  OutboundDeliveryLookup,
  OutboundStationIdentity,
} from './outboundQueue';
import { loadSendPart } from './send-parts';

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
    const { getTurnDelivery, listConversationInbox } =
      await loadSendPart.client();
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
  );
}

/** One Check answer's weight for the inbox row: most serious first. */
const CHECK_ANSWER_ORDER = [
  'not-received',
  'cannot-confirm',
  'received',
  'started',
] as const;
type CheckAnswer = (typeof CHECK_ANSWER_ORDER)[number];

/** `undefined` is no answer (nothing to check): it is left out. */
function checkAnswer(
  outcome: TurnDeliveryOutcome | undefined,
): CheckAnswer | undefined {
  if (outcome === undefined) return undefined;
  if (outcome === 'not-received' || outcome === 'started') return outcome;
  if (outcome === 'received' || outcome === 'queued') return 'received';
  return 'cannot-confirm';
}

function oneOrMany(count: number) {
  return count === 1 ? 'it' : 'them';
}

/** The answer, then where to act on it: one sentence each. */
function answerSentences(
  worst: CheckAnswer,
  count: number,
  total: number,
): { answer: string; action?: string } {
  const some = `${count === total ? total : `${count} of ${total}`} ${
    total === 1 ? 'message' : 'messages'
  }`;
  const them = oneOrMany(count);
  switch (worst) {
    case 'not-received':
      return {
        answer: `Station did not receive ${some}.`,
        action: `Open the chat to retry ${them}`,
      };
    case 'cannot-confirm':
      return {
        answer: `Station still can’t confirm ${some}.`,
        action: `Open the chat to discard ${them}`,
      };
    case 'received':
      return {
        answer: `Station has ${some}; the agent has not started ${them}.`,
      };
    default:
      return { answer: `The agent started ${some}.` };
  }
}

/**
 * What one inbox-row Check found across the messages it asked about (#5398),
 * oldest first. A single answer reads as the message note's sentence.
 * Several name the most serious answer first, with its count, and where to
 * act, so a message Station never received is never hidden behind another
 * one's good news. `remaining` counts the messages left unchecked; the line
 * stays at two sentences.
 */
function inboxCheckResult(
  outcomes: readonly (TurnDeliveryOutcome | undefined)[],
  remaining = 0,
): string | null {
  const answered = outcomes.filter((outcome) => outcome !== undefined);
  const answers = answered.map(checkAnswer);
  const more = remaining > 0 ? ` and check ${remaining} more` : '';
  const checkMore = `Open the chat to check ${remaining} more.`;
  if (answered.length === 0) {
    const nothing = deliveryCheckResult(undefined);
    return remaining > 0 ? `${nothing} ${checkMore}` : nothing;
  }
  const worst =
    CHECK_ANSWER_ORDER.find((answer) => answers.includes(answer)) ??
    'cannot-confirm';
  if (answered.length === 1 && remaining === 0) {
    const sentence = deliveryCheckResult(answered[0]);
    return worst === 'cannot-confirm'
      ? `${sentence} Open the chat to discard it.`
      : sentence;
  }
  const count = answers.filter((answer) => answer === worst).length;
  const { answer, action } = answerSentences(worst, count, answered.length);
  if (action) return `${answer} ${action}${more}.`;
  return remaining > 0 ? `${answer} ${checkMore}` : answer;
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
    describe: () => inboxCheckResult(outcomes, remaining),
  };
}
