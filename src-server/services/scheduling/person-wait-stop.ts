import type { InterruptTurnResult } from '@kontourai/station-contracts/orchestration';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';
import { AUTOMATION_PERSON_WAIT_CEILING_MS } from './person-wait.js';

/**
 * The code of the `runtime.warning` a turn records just before Station stops
 * it because nobody answered. With the turn's end after it, whoever reports
 * that turn can say why it stopped; alone it says nothing.
 */
export const PERSON_WAIT_STOP_REQUESTED_CODE = 'person_wait_stop_requested';

/**
 * - `stopped`: the turn was stopped, and what it had set going with it. Only
 *   now may the caller say so.
 * - `pending`: the stop failed or isn't confirmed yet. Say nothing and ask
 *   again later; asking again adds no second stop.
 * - `ended`: the turn was over by itself, or another one runs there now.
 *   Nothing was stopped.
 */
export type PersonWaitStop = 'stopped' | 'pending' | 'ended';

/**
 * Stops one turn that waited for a person until its limit. It goes through
 * the same command as a person's Stop, which first records the stop for the
 * turn and all its helpers, so a helper can't go on working unnoticed.
 */
export async function stopForPersonWait(
  service: Pick<OrchestrationService, 'dispatchWithReceipt'>,
  threadId: string,
  turnId: string,
): Promise<PersonWaitStop> {
  let result: InterruptTurnResult | undefined;
  try {
    ({ result } = (await service.dispatchWithReceipt({
      type: 'interruptTurn',
      threadId,
      turnId,
    })) as { result?: InterruptTurnResult });
  } catch {
    return 'pending';
  }
  switch (result?.outcome) {
    case 'cooperative':
    case 'forced':
      return 'stopped';
    case 'turn-completed':
    case 'no-active-turn':
      return 'ended';
    default:
      return 'pending';
  }
}

/** What `endedUnanswered` reads. */
export const UNANSWERED_END_METHODS = [
  'turn.started',
  'request.opened',
  'request.resolved',
  'runtime.warning',
  'session.stop-settled',
] as const satisfies readonly CanonicalRuntimeEvent['method'][];

/** A stop closes the open questions just before, or just after, the turn's end. */
const CLOSED_BY_STOP_MS = 60_000;

/**
 * Whether a turn that was stopped at `endedAt` was stopped because nobody
 * answered: Station had asked it to stop, no person stopped it, and a question
 * of this turn had stayed unanswered for the whole time. Having asked is not
 * enough: that stop can fail, a person can answer after all, and the turn can
 * be stopped for another reason hours later.
 *
 * `events` are the Session's, oldest first.
 */
export function endedUnanswered(
  events: readonly CanonicalRuntimeEvent[],
  turnId: string,
  endedAt: string,
): boolean {
  const end = Date.parse(endedAt);
  const from = events.findIndex(
    (event) => event.method === 'turn.started' && event.turnId === turnId,
  );
  if (from < 0) return false;
  let asked = false;
  const openedAt = new Map<string, number>();
  for (const event of events.slice(from + 1)) {
    if (event.turnId && event.turnId !== turnId) continue;
    const at = Date.parse(event.createdAt);
    if (event.method === 'runtime.warning')
      asked ||= event.code === PERSON_WAIT_STOP_REQUESTED_CODE;
    else if (event.method === 'session.stop-settled') {
      if (event.byPerson) return false;
    } else if (event.method === 'request.opened') {
      if (event.blocking !== false) openedAt.set(event.requestId, at);
    } else if (event.method === 'request.resolved') {
      const answered = event.status === 'approved' || event.status === 'denied';
      if (answered ? at <= end : at < end - CLOSED_BY_STOP_MS)
        openedAt.delete(event.requestId);
    }
  }
  return (
    asked &&
    [...openedAt.values()].some(
      (at) => end - at >= AUTOMATION_PERSON_WAIT_CEILING_MS,
    )
  );
}
