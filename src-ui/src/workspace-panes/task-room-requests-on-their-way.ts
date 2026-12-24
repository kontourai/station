import type { TaskRoomWorkOutcome } from '@kontourai/station-contracts/task-room-work';

/**
 * Agent requests this window is still sending, by the draft they come from.
 *
 * A message box goes on sending after its page was left. The box that opens
 * next for the same draft asks here, so that it takes nothing for lost that is
 * only slow. A reload empties this, and with it ends every send.
 */
const onTheirWay = new Map<string, number>();

export const requestIsOnItsWay = (draftOwner: string) =>
  onTheirWay.has(draftOwner);

/** Returns what ends it. */
export function requestGoesOut(draftOwner: string): () => void {
  onTheirWay.set(draftOwner, (onTheirWay.get(draftOwner) ?? 0) + 1);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const left = (onTheirWay.get(draftOwner) ?? 1) - 1;
    if (left > 0) onTheirWay.set(draftOwner, left);
    else onTheirWay.delete(draftOwner);
  };
}

type Refusal = Extract<TaskRoomWorkOutcome, { kind: 'refused' }>;

/**
 * Why Station refused a request whose page was already left. Its list only
 * says that it did; who has a busy folder is known to the answer alone.
 */
const refusedMeanwhile = new Map<string, Refusal>();

export function keepRefusal(operationId: string, refusal: Refusal): void {
  refusedMeanwhile.set(operationId, refusal);
}

export function takeRefusal(operationId: string): Refusal | undefined {
  const refusal = refusedMeanwhile.get(operationId);
  refusedMeanwhile.delete(operationId);
  return refusal;
}
