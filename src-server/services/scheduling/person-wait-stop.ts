import type { InterruptTurnResult } from '@kontourai/station-contracts/orchestration';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';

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
