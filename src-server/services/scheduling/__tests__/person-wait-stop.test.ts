import type { InterruptTurnResult } from '@kontourai/station-contracts/orchestration';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { describe, expect, test, vi } from 'vitest';
import {
  endedUnanswered,
  PERSON_WAIT_STOP_REQUESTED_CODE,
  type PersonWaitStop,
  stopForPersonWait,
} from '../person-wait-stop.js';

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

describe('why a stopped turn ended', () => {
  const at = (hour: number) =>
    new Date(Date.UTC(2026, 11, 26) + hour * 3_600_000).toISOString();
  const event = (hour: number, method: string, rest: object = {}) =>
    ({ method, turnId, createdAt: at(hour), ...rest }) as CanonicalRuntimeEvent;
  const started = event(0, 'turn.started');
  const asks = (hour: number, requestId: string, rest: object = {}) =>
    event(hour, 'request.opened', { requestId, ...rest });
  const closed = (hour: number, requestId: string, status: string) =>
    event(hour, 'request.resolved', { requestId, status });
  const stopAsked = (hour: number) =>
    event(hour, 'runtime.warning', { code: PERSON_WAIT_STOP_REQUESTED_CODE });

  test.each<[string, boolean, number, CanonicalRuntimeEvent[]]>([
    ['nobody answered', true, 13, [asks(1, 'a'), stopAsked(13)]],
    [
      'the stop closed the question itself',
      true,
      13,
      [asks(1, 'a'), stopAsked(13), closed(13, 'a', 'cancelled')],
    ],
    [
      'the stop failed, a person answered, and something else ended it later',
      false,
      20,
      [asks(1, 'a'), stopAsked(13), closed(14, 'a', 'approved')],
    ],
    [
      'a refusal is an answer, too',
      false,
      20,
      [asks(1, 'a'), stopAsked(13), closed(14, 'a', 'denied')],
    ],
    [
      'the engine dropped the question itself and went on',
      false,
      20,
      [asks(1, 'a'), stopAsked(13), closed(14, 'a', 'cancelled')],
    ],
    [
      'one of two questions was answered, not the old one',
      true,
      14,
      [
        asks(1, 'a'),
        asks(5, 'b'),
        stopAsked(13),
        closed(13.5, 'b', 'approved'),
      ],
    ],
    [
      'the old one was answered, and the younger waited its own time',
      true,
      18,
      [
        asks(1, 'a'),
        asks(5, 'b'),
        stopAsked(13),
        closed(13.5, 'a', 'approved'),
      ],
    ],
    [
      'the old one was answered, and the younger had not waited long enough',
      false,
      15,
      [
        asks(1, 'a'),
        asks(5, 'b'),
        stopAsked(13),
        closed(13.5, 'a', 'approved'),
      ],
    ],
    ['Station never asked it to stop', false, 14, [asks(1, 'a')]],
    [
      'a person stopped it',
      false,
      13,
      [
        asks(1, 'a'),
        stopAsked(13),
        event(13, 'session.stop-settled', { byPerson: true }),
      ],
    ],
    [
      'the question held nothing up',
      false,
      13,
      [asks(1, 'a', { blocking: false }), stopAsked(13)],
    ],
  ])('%s: %s', (_, unanswered, end, events) => {
    expect(endedUnanswered([started, ...events], turnId, at(end))).toBe(
      unanswered,
    );
  });

  test('an earlier turn’s question says nothing about this one', () => {
    const earlier = [
      event(0, 'turn.started', { turnId: 'before' }),
      event(0, 'request.opened', { turnId: 'before', requestId: 'old' }),
    ];
    expect(
      endedUnanswered(
        [...earlier, event(13, 'turn.started'), stopAsked(14)],
        turnId,
        at(14),
      ),
    ).toBe(false);
  });
});
