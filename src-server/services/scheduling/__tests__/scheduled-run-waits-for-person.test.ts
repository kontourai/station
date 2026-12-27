import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { AUTOMATION_RUN_POLICY } from '@kontourai/station-contracts/scheduler';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  AUTOMATION_PERSON_WAIT_CEILING_MS,
  foldPersonWait,
} from '../person-wait.js';
import { PERSON_WAIT_STOP_REQUESTED_CODE } from '../person-wait-stop.js';
import {
  readStoredScheduledTurnTerminal,
  ScheduledConversationRuns,
  type ScheduledTurnTerminal,
  scheduledRunPlacementRefusal,
} from '../scheduled-conversation-runs.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LIMIT = AUTOMATION_RUN_POLICY.turnDeadlineMs;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** One chat, its queue and its events, by hand. */
function chat() {
  const events: Parameters<typeof foldPersonWait>[0][number][] = [];
  let entry = { state: 'queued' } as ConversationInboxEntry;
  let terminal: ScheduledTurnTerminal | undefined;
  const withdraw = vi.fn(() => {
    if (entry.state !== 'queued') return false;
    entry = { ...entry, state: 'cancelled' };
    return true;
  });
  const wait = () => foldPersonWait(events, Date.now());
  const runner = new ScheduledConversationRuns({
    submit: () => ({ outcome: 'queued', entry }),
    entry: () => entry,
    withdraw,
    personWait: wait,
    waitsForPerson: () => wait().waitingSince !== undefined,
    turnTerminal: () => terminal,
    startDedicated: async () => {
      throw new Error('not dedicated');
    },
    isIndeterminateStart: () => false,
  });
  const result = vi.fn();
  void runner
    .run({
      jobId: 'job',
      jobName: 'digest',
      jobLabel: 'Digest',
      runId: 'run',
      prompt: 'Look.',
      target: { kind: 'conversation', conversationId: 'chat' },
      createdBy: { userId: 'owner' },
      lastSuccessAt: undefined,
      onConversationStarted: () => undefined,
      onHandedOff: () => undefined,
      signal: new AbortController().signal,
    })
    .then(result);
  const push = (method: 'request.opened' | 'request.resolved', id: string) =>
    events.push({
      method,
      requestId: id,
      createdAt: new Date().toISOString(),
    } as (typeof events)[number]);
  return {
    result,
    withdraw,
    asks: (id: string) => push('request.opened', id),
    answered: (id: string) => push('request.resolved', id),
    place: () => {
      entry = {
        ...entry,
        state: 'sent',
        sessionId: 'chat',
        turnId: 'turn',
      };
    },
    leave: (state: ConversationInboxEntry['state'], reasonCode?: string) => {
      entry = { ...entry, state, ...(reasonCode ? { reasonCode } : {}) };
    },
    end: (value: ScheduledTurnTerminal) => {
      terminal = value;
    },
  };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

test('a run whose question is open for hours goes on waiting, and ends as its turn ends', async () => {
  const c = chat();
  c.place();
  await pass(10 * MINUTE);
  c.asks('one');
  await pass(11 * HOUR);
  expect(c.result).not.toHaveBeenCalled();
  c.answered('one');
  // Ten minutes were worked before the question: twenty are left.
  await pass(19 * MINUTE);
  expect(c.result).not.toHaveBeenCalled();
  c.end({ kind: 'completed' });
  await pass(2_000);
  expect(c.result).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'completed' }),
  );
});

test('time spent working still has its limit, also after an answer', async () => {
  const c = chat();
  c.place();
  await pass(10 * MINUTE);
  c.asks('one');
  await pass(3 * HOUR);
  c.answered('one');
  await pass(22 * MINUTE);
  expect(c.result).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'indeterminate',
      error: expect.stringContaining('still running'),
    }),
  );
});

test('a question in an earlier turn gives this run no more time', async () => {
  const c = chat();
  c.asks('before');
  await pass(5 * MINUTE);
  c.answered('before');
  c.place();
  await pass(LIMIT + MINUTE);
  expect(c.result).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'indeterminate' }),
  );
});

test('a second question starts afresh', async () => {
  const c = chat();
  c.place();
  for (const id of ['one', 'two', 'three']) {
    c.asks(id);
    await pass(11 * HOUR);
    c.answered(id);
    await pass(5 * MINUTE);
  }
  expect(c.result).not.toHaveBeenCalled();
  c.end({ kind: 'completed' });
  await pass(2_000);
  expect(c.result).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'completed' }),
  );
});

test('a run doesn’t wait for a person without an end', async () => {
  const c = chat();
  c.place();
  c.asks('never');
  await pass(AUTOMATION_PERSON_WAIT_CEILING_MS);
  expect(c.result).not.toHaveBeenCalled();
  await pass(LIMIT + MINUTE);
  expect(c.result).toHaveBeenCalledTimes(1);
});

test('a run queued behind an open question is taken out at its limit and says why', async () => {
  const c = chat();
  c.asks('of the run before it');
  await pass(LIMIT - MINUTE);
  expect(c.withdraw).not.toHaveBeenCalled();
  await pass(2 * MINUTE);
  expect(c.withdraw).toHaveBeenCalledWith('chat', 'scheduler:run', 'owner');
  expect(c.result).toHaveBeenCalledWith({
    kind: 'skipped',
    skipped: 'chat-waiting',
    error: expect.stringContaining('waiting for an answer'),
  });
});

test('a run that leaves the queue at that very moment is followed, not called skipped', async () => {
  const c = chat();
  c.leave('sending');
  await pass(LIMIT + MINUTE);
  expect(c.withdraw).toHaveBeenCalledTimes(1);
  expect(c.result).not.toHaveBeenCalled();
  c.place();
  // It has its whole limit from here.
  await pass(LIMIT - MINUTE);
  c.end({ kind: 'completed' });
  await pass(2_000);
  expect(c.result).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'completed' }),
  );
});

test('the queue sends no run an earlier Station left there too long ago', async () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  const refusal = (clientTurnId: string, ageMs: number) =>
    scheduledRunPlacementRefusal({ clientTurnId, queuedAt: now - ageMs }, now);
  for (const key of ['scheduler:run-1', 'standing-agent:abc:scheduler:run-1']) {
    expect(refusal(key, LIMIT - MINUTE)).toBeUndefined();
    expect(refusal(key, LIMIT + MINUTE)?.reason).toContain('waited too long');
  }
  // What a person or anything else queued isn't held to it.
  expect(refusal('5f0c-typed-by-somebody', 9 * HOUR)).toBeUndefined();

  const c = chat();
  c.leave('refused', refusal('scheduler:run', LIMIT + MINUTE)!.reasonCode);
  await pass(2_000);
  expect(c.result).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'skipped' }),
  );
});

test('a run stopped because nobody answered says so, and only then', () => {
  const at = (hour: number) =>
    new Date(Date.UTC(2026, 11, 26) + hour * HOUR).toISOString();
  const event = (hour: number, method: string, rest: object = {}) => ({
    payload: { method, turnId: 'turn', createdAt: at(hour), ...rest },
    sequence: hour,
  });
  const read = (events: ReturnType<typeof event>[]) =>
    readStoredScheduledTurnTerminal(
      {
        listTurnEventsByMethods: (
          _session: string,
          _turn: string,
          methods: readonly string[],
        ) => events.filter(({ payload }) => methods.includes(payload.method)),
        listEventsByMethods: (_session: string, methods: readonly string[]) =>
          events.filter(({ payload }) => methods.includes(payload.method)),
      } as unknown as Parameters<typeof readStoredScheduledTurnTerminal>[0],
      'chat',
      'turn',
    );
  const waited = [
    event(0, 'turn.started'),
    event(1, 'request.opened', { requestId: 'one' }),
    event(13, 'runtime.warning', { code: PERSON_WAIT_STOP_REQUESTED_CODE }),
  ];
  expect(read(waited)).toBeUndefined();
  for (const end of [
    event(13, 'turn.aborted', { reason: 'interrupted' }),
    event(13, 'turn.completed', { finishReason: 'cancelled' }),
    event(13, 'session.stop-settled'),
  ])
    expect(read([...waited, end])).toMatchObject({
      kind: 'failed',
      reason: 'Nobody answered within 12 hours, so this run was stopped.',
    });
  // That stop failed, somebody answered, and it was stopped hours later.
  expect(
    read([
      ...waited,
      event(14, 'request.resolved', { requestId: 'one', status: 'approved' }),
      event(20, 'turn.aborted', { reason: 'interrupted' }),
    ]),
  ).toMatchObject({ reason: 'The run’s turn stopped: interrupted.' });
  expect(
    read([...waited, event(13, 'turn.completed', { finishReason: 'stop' })]),
  ).toEqual({ kind: 'completed' });
});
