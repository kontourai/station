import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { expect, test } from 'vitest';
import {
  type InterruptedScheduledRunsPorts,
  readInterruptedScheduledRun,
} from '../interrupted-scheduled-runs.js';

/**
 * A run whose turn the chat's record does not show, by what its queue says.
 * Turns, interruptions and Continue are covered across real restarts in
 * `scheduled-run-restart.test.ts`.
 */
const AT = '2026-12-27T20:00:00.000Z';
const run = {
  id: 'run-1',
  runId: 'run',
  jobName: 'digest',
  conversationId: 'chat',
};
function found(
  entry: Partial<ConversationInboxEntry> | undefined,
  events: unknown[] = [],
) {
  const ports = {
    store: {
      conversationSessions: () => [],
      turnStartedByClientTurn: () => undefined,
      readProjectTaskRoomExecutionBinding: () => undefined,
      listTurnEventsByMethods: (_s: string, _t: string, methods: string[]) =>
        methods.includes('session.state-changed') ? events : [],
      listEventsByMethodsAfterSequence: () => [],
    },
    entry: () => entry && ({ updatedAt: AT, ...entry } as never),
  } as unknown as InterruptedScheduledRunsPorts;
  return readInterruptedScheduledRun(ports, run);
}

test.each(['queued', 'sending'] as const)(
  'one still %s in its chat is going on',
  (state) => expect(found({ state })).toEqual({ kind: 'running' }),
);

test('one that may or may not have been sent is not said to go on', () => {
  expect(found({ state: 'unconfirmed' })).toEqual({
    kind: 'interrupted',
    at: AT,
    by: 'working',
  });
});

test('one the queue refused or gave back never ran, and its chat shows nothing of it', () => {
  expect(found({ state: 'refused', reason: 'The agent is gone.' })).toEqual({
    kind: 'failed',
    neverSent: true,
    at: AT,
    error: 'The agent is gone.',
  });
  expect(found({ state: 'cancelled' })).toMatchObject({ neverSent: true });
  expect(
    found({ state: 'refused', reasonCode: 'automation_run_too_old' }),
  ).toMatchObject({ kind: 'skipped', skipped: 'chat-busy' });
});

test('a turn whose ending Station could not store ends the run as unknown', () => {
  const sent = { state: 'sent', sessionId: 'chat', turnId: 'turn' } as const;
  expect(
    found(sent, [
      {
        id: 'lost',
        sequence: 1,
        createdAt: AT,
        payload: {
          method: 'session.state-changed',
          createdAt: AT,
          turnObservationLost: { reason: 'store' },
        },
      },
    ]),
  ).toMatchObject({
    kind: 'unknown',
    error: expect.stringContaining('could not record'),
  });
  expect(found(sent)).toEqual({ kind: 'running' });
});

test('with nothing in the queue there is nothing to add', () => {
  expect(found(undefined)).toBeUndefined();
});
