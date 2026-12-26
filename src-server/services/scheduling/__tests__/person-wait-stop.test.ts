import type { InterruptTurnResult } from '@kontourai/station-contracts/orchestration';
import { expect, test, vi } from 'vitest';
import { type PersonWaitStop, stopForPersonWait } from '../person-wait-stop.js';

const threadId = 'chat';
const turnId = 'turn-1';
type Service = Parameters<typeof stopForPersonWait>[0];
const service = (answer: () => Promise<unknown>) => {
  const dispatchWithReceipt = vi.fn(answer);
  return { dispatchWithReceipt } as unknown as Service & {
    dispatchWithReceipt: typeof dispatchWithReceipt;
  };
};

const ANSWERS: Record<InterruptTurnResult['outcome'], PersonWaitStop> = {
  cooperative: 'stopped',
  forced: 'stopped',
  'turn-completed': 'ended',
  'no-active-turn': 'ended',
  'pending-turn-start': 'pending',
};

test.each(Object.entries(ANSWERS))('%s means %s', async (outcome, stop) => {
  const asked = service(async () => ({
    receipt: {},
    result: { outcome, threadId, turnId },
  }));
  expect(await stopForPersonWait(asked, threadId, turnId)).toBe(stop);
  // This one turn, not whatever runs in the chat by now.
  expect(asked.dispatchWithReceipt.mock.calls).toEqual([
    [{ type: 'interruptTurn', threadId, turnId }],
  ]);
});

test('a stop that failed, or that says nothing, is not told as a stop', async () => {
  expect(
    await stopForPersonWait(
      service(async () => {
        throw new Error('Owned Session stops remain pending: chat');
      }),
      threadId,
      turnId,
    ),
  ).toBe('pending');
  expect(
    await stopForPersonWait(
      service(async () => ({ receipt: {}, result: undefined })),
      threadId,
      turnId,
    ),
  ).toBe('pending');
});
