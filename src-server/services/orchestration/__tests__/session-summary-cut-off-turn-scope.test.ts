import { join } from 'node:path';
import { sessionLadderWord } from '@kontourai/station-contracts/session-attention';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import {
  buildOrchestrationSessionSummary,
  eventSequencesOf,
} from '../orchestration-session-state.js';

/**
 * A session summary's cut-off flag and its end time describe the same turn.
 * Run through the real SQLite projection, so the persisted event order is the
 * one the server reads: a delayed completion of an earlier turn arrives after
 * the current turn's own completion and must change neither.
 */
const makeTempDir = trackTempDirs();
const THREAD = 'task:delegate-turn-scope';

describe('the summary reads its cut-off and its end time from one terminal fact', () => {
  let store: EventStore;

  beforeEach(() => {
    sequence = 0;
    store = new EventStore(
      join(makeTempDir('cut-off-turn-scope-'), 'e.sqlite'),
    );
    store.upsertSession({
      provider: 'claude',
      threadId: THREAD,
      status: 'ready',
      createdAt: '2026-11-10T10:00:00.000Z',
      updatedAt: '2026-11-10T10:00:09.000Z',
    } as never);
  });
  afterEach(() => store.close());

  let sequence = 0;
  const append = (second: number, fields: Record<string, unknown>): void => {
    sequence += 1;
    store.appendEvent({
      eventId: `evt-${sequence}`,
      provider: 'claude',
      threadId: THREAD,
      createdAt: `2026-11-10T10:00:0${second}.000Z`,
      ...fields,
    } as never);
  };

  const summary = () =>
    buildOrchestrationSessionSummary({
      persisted: {
        provider: 'claude',
        threadId: THREAD,
        status: 'ready',
        createdAt: '2026-11-10T10:00:00.000Z',
        updatedAt: '2026-11-10T10:00:09.000Z',
      } as never,
      events: store
        .listSessionProjectionEvents(THREAD)
        .map((event) => event.payload),
      eventSequences: eventSequencesOf(
        store.listSessionProjectionEvents(THREAD),
      ),
      answerability: { answerable: false } as never,
    });

  /** The store's own global sequence for the event this test appended as `eventId`. */
  const sequenceOf = (eventId: string): number | undefined =>
    store
      .listSessionProjectionEvents(THREAD)
      .find((event) => event.payload.eventId === eventId)?.globalSequence;

  const seed = (
    currentFinish: 'max-tokens' | 'stop',
    delayedFinish: string,
  ) => {
    append(0, {
      method: 'session.started',
      sessionId: THREAD,
      metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
    });
    append(1, { method: 'turn.started', turnId: 'turn-1', prompt: 'first' });
    append(2, { method: 'turn.started', turnId: 'turn-2', prompt: 'second' });
    // The current turn's own completion, then the delayed completion of the
    // earlier turn.
    append(3, {
      method: 'turn.completed',
      turnId: 'turn-2',
      finishReason: currentFinish,
    });
    append(4, {
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: delayedFinish,
    });
  };

  test("a delayed ordinary completion of an earlier turn does not erase the current turn's cut-off", () => {
    seed('max-tokens', 'stop');
    const result = summary();
    expect(result.lastTurnCutOff).toBe('max-tokens');
    expect(sessionLadderWord(result)).toBe('Cut off');
    expect(result.childWork?.asChild).toMatchObject({
      status: 'completed',
      cutOff: true,
      endedAt: '2026-11-10T10:00:03.000Z',
    });
  });

  test("a delayed output-limit completion of an earlier turn does not mark the current turn's whole reply", () => {
    seed('stop', 'max-tokens');
    const result = summary();
    expect(result).not.toHaveProperty('lastTurnCutOff');
    expect(result.childWork?.asChild).toMatchObject({
      status: 'completed',
      endedAt: '2026-11-10T10:00:03.000Z',
    });
    expect(result.childWork?.asChild).not.toHaveProperty('cutOff');
  });
  // Re-check 5, counterexample 2: a native turn id can be reused by a later
  // invocation, and Station records a post-tool steer with no invocation id.
  // The steer keeps the invocation it steers, so the earlier invocation's
  // delayed completion is neither this turn's end nor its finish reason.
  test('a same-turn steer with no invocation id keeps the accepted invocation when a reused native turn id completes late', () => {
    append(0, {
      method: 'session.started',
      sessionId: THREAD,
      metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
    });
    append(1, {
      method: 'turn.started',
      turnId: 'native-1',
      invocationId: 'inv-1',
      prompt: 'first',
    });
    append(2, {
      method: 'turn.started',
      turnId: 'native-1',
      invocationId: 'inv-2',
      prompt: 'second',
    });
    append(2, {
      method: 'turn.started',
      turnId: 'native-1',
      inputKind: 'steer',
      prompt: 'steer',
    });
    append(3, {
      method: 'turn.completed',
      turnId: 'native-1',
      invocationId: 'inv-2',
      finishReason: 'stop',
    });
    append(4, {
      method: 'turn.completed',
      turnId: 'native-1',
      invocationId: 'inv-1',
      finishReason: 'max-tokens',
    });
    const result = summary();
    expect(result).not.toHaveProperty('lastTurnCutOff');
    expect(result.childWork?.asChild).toMatchObject({
      status: 'completed',
      endedAt: '2026-11-10T10:00:03.000Z',
    });
    expect(result.childWork?.asChild).not.toHaveProperty('cutOff');
  });

  // Re-check 5, counterexample 3: a process-level error names no turn. It is
  // not the outcome of a turn that already has its own terminal fact.
  test('a process-level error after a completed turn does not erase its cut-off or become its end', () => {
    append(0, {
      method: 'session.started',
      sessionId: THREAD,
      metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
    });
    append(1, { method: 'turn.started', turnId: 'turn-1', prompt: 'go' });
    append(3, {
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: 'max-tokens',
    });
    append(4, { method: 'runtime.error', message: 'the engine process died' });
    const result = summary();
    expect(result.lastTurnCutOff).toBe('max-tokens');
    expect(result.childWork?.asChild).toMatchObject({
      status: 'completed',
      cutOff: true,
      endedAt: '2026-11-10T10:00:03.000Z',
    });
  });

  test('a process-level error is still the end of a turn that has no terminal fact of its own', () => {
    append(0, {
      method: 'session.started',
      sessionId: THREAD,
      metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
    });
    append(1, { method: 'turn.started', turnId: 'turn-1', prompt: 'go' });
    append(4, { method: 'runtime.error', message: 'the engine process died' });
    expect(summary().childWork?.asChild?.endedAt).toBe(
      '2026-11-10T10:00:04.000Z',
    );
  });

  // Re-check 6, counterexample 1 (server half): a host clock that steps
  // backward. Turn B's whole reply is stamped EARLIER than turn A's output-limit
  // completion; the summary must say B is the terminal fact, by identity, so a
  // client does not have to compare the two clocks.
  test('a later turn recorded with an earlier clock is still the terminal fact, and the summary names it', () => {
    append(0, {
      method: 'session.started',
      sessionId: THREAD,
      metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
    });
    append(5, {
      method: 'turn.started',
      turnId: 'turn-a',
      invocationId: 'inv-a',
      prompt: 'first',
    });
    append(6, {
      method: 'turn.completed',
      turnId: 'turn-a',
      invocationId: 'inv-a',
      finishReason: 'max-tokens',
    });
    // The clock steps backward: B starts and ends before A's recorded end.
    append(2, {
      method: 'turn.started',
      turnId: 'turn-b',
      invocationId: 'inv-b',
      prompt: 'second',
    });
    append(3, {
      method: 'turn.completed',
      turnId: 'turn-b',
      invocationId: 'inv-b',
      finishReason: 'stop',
    });
    const result = summary();
    expect(result).not.toHaveProperty('lastTurnCutOff');
    expect(result).toMatchObject({
      lastTurnTerminalTurnId: 'turn-b',
      lastTurnTerminalInvocationId: 'inv-b',
    });
    expect(result).not.toHaveProperty('activeTurnId');
    expect(result.childWork?.asChild).toMatchObject({
      status: 'completed',
      endedAt: '2026-11-10T10:00:03.000Z',
    });
  });

  test('the terminal identity and the cut-off come from the one terminal fact, and the running turn is named only while it runs', () => {
    append(0, {
      method: 'session.started',
      sessionId: THREAD,
      metadata: { taskId: THREAD, parentTaskId: 'chat-1' },
    });
    append(1, {
      method: 'turn.started',
      turnId: 'turn-a',
      invocationId: 'inv-a',
      prompt: 'first',
    });
    append(2, {
      method: 'turn.completed',
      turnId: 'turn-a',
      invocationId: 'inv-a',
      finishReason: 'max-tokens',
    });
    let result = summary();
    expect(result).toMatchObject({
      lastTurnCutOff: 'max-tokens',
      lastTurnTerminalTurnId: 'turn-a',
      lastTurnTerminalInvocationId: 'inv-a',
    });
    expect(result).not.toHaveProperty('activeTurnId');
    // The next turn starts: it is the running turn, and no turn is terminal
    // for it yet.
    append(3, {
      method: 'turn.started',
      turnId: 'turn-b',
      invocationId: 'inv-b',
      prompt: 'second',
    });
    result = summary();
    expect(result).toMatchObject({
      activeTurnId: 'turn-b',
      activeInvocationId: 'inv-b',
    });
    expect(result).not.toHaveProperty('lastTurnTerminalTurnId');
    expect(result).not.toHaveProperty('lastTurnCutOff');
  });

  test('a host session with no turn reports no identity', () => {
    append(0, { method: 'session.started', sessionId: THREAD });
    const result = summary();
    for (const key of [
      'lastTurnTerminalTurnId',
      'lastTurnTerminalInvocationId',
      'activeTurnId',
      'activeInvocationId',
    ])
      expect(result).not.toHaveProperty(key);
  });
  // Re-check 7: turn identity says "same" or "different", never "earlier" or
  // "later". The summary also carries the host's own order for its terminal
  // fact and its running turn, so a client holding a newer fact can tell an
  // older summary from the current one even when every timestamp disagrees.
  test("the summary's terminal sequence is the store's global sequence of the same event that gives its end time, and a later turn's is higher whatever its clock", () => {
    append(0, { method: 'session.started', sessionId: THREAD });
    append(5, {
      method: 'turn.started',
      turnId: 'turn-a',
      invocationId: 'inv-a',
      prompt: 'first',
    });
    append(6, {
      method: 'turn.completed',
      turnId: 'turn-a',
      invocationId: 'inv-a',
      finishReason: 'max-tokens',
    });
    const older = summary();
    expect(older.lastTurnTerminalSequence).toBe(sequenceOf('evt-3'));
    expect(older.lastTurnCutOff).toBe('max-tokens');
    // The clock steps backward: B starts and ends stamped before A's end.
    append(2, {
      method: 'turn.started',
      turnId: 'turn-b',
      invocationId: 'inv-b',
      prompt: 'second',
    });
    append(3, {
      method: 'turn.completed',
      turnId: 'turn-b',
      invocationId: 'inv-b',
      finishReason: 'stop',
    });
    const newer = summary();
    expect(newer.lastTurnTerminalSequence).toBe(sequenceOf('evt-5'));
    expect(newer.lastTurnTerminalSequence).toBeGreaterThan(
      older.lastTurnTerminalSequence!,
    );
    expect(newer).not.toHaveProperty('lastTurnCutOff');
  });

  test('the running turn is ordered by the sequence of its own start, and no sequence is named once it ends', () => {
    append(0, { method: 'session.started', sessionId: THREAD });
    append(1, {
      method: 'turn.started',
      turnId: 'turn-a',
      invocationId: 'inv-a',
      prompt: 'first',
    });
    append(2, {
      method: 'turn.completed',
      turnId: 'turn-a',
      invocationId: 'inv-a',
      finishReason: 'max-tokens',
    });
    append(3, {
      method: 'turn.started',
      turnId: 'turn-b',
      invocationId: 'inv-b',
      prompt: 'second',
    });
    // A steer joins the running turn: it does not move the turn's start.
    append(4, {
      method: 'turn.started',
      turnId: 'turn-b',
      inputKind: 'steer',
      prompt: 'steer',
    });
    const running = summary();
    expect(running.activeTurnId).toBe('turn-b');
    expect(running.activeTurnSequence).toBe(sequenceOf('evt-4'));
    expect(running).not.toHaveProperty('lastTurnTerminalSequence');
    append(5, {
      method: 'turn.completed',
      turnId: 'turn-b',
      invocationId: 'inv-b',
      finishReason: 'stop',
    });
    const done = summary();
    expect(done).not.toHaveProperty('activeTurnSequence');
    expect(done.lastTurnTerminalSequence).toBe(sequenceOf('evt-6'));
  });

  // #5784: a process-level error that ends a turn with no terminal fact of its
  // own carries its own terminal sequence, and is not assigned to a turn.
  test('a process-level error that ends a turn carries its own terminal sequence and names no turn', () => {
    append(0, { method: 'session.started', sessionId: THREAD });
    append(5, {
      method: 'turn.started',
      turnId: 'turn-a',
      invocationId: 'inv-a',
      prompt: 'first',
    });
    append(6, {
      method: 'turn.completed',
      turnId: 'turn-a',
      invocationId: 'inv-a',
    });
    const older = summary();
    // The clock steps backward: B starts, and the engine process dies.
    append(2, {
      method: 'turn.started',
      turnId: 'turn-b',
      invocationId: 'inv-b',
      prompt: 'second',
    });
    append(3, { method: 'runtime.error', message: 'the engine process died' });
    const failed = summary();
    expect(failed.lastTurnTerminalSequence).toBe(sequenceOf('evt-5'));
    expect(failed.lastTurnTerminalSequence).toBeGreaterThan(
      older.lastTurnTerminalSequence!,
    );
    expect(failed).not.toHaveProperty('lastTurnTerminalTurnId');
    expect(failed).not.toHaveProperty('lastTurnTerminalInvocationId');
  });

  test('a process-level error after a turn that has its own terminal fact keeps that fact’s identity and sequence', () => {
    append(0, { method: 'session.started', sessionId: THREAD });
    append(1, { method: 'turn.started', turnId: 'turn-a', prompt: 'go' });
    append(2, { method: 'turn.completed', turnId: 'turn-a' });
    append(3, { method: 'runtime.error', message: 'the engine process died' });
    const result = summary();
    expect(result.lastTurnTerminalTurnId).toBe('turn-a');
    expect(result.lastTurnTerminalSequence).toBe(sequenceOf('evt-3'));
  });

  test('a summary built from payloads alone names no sequence', () => {
    append(0, { method: 'session.started', sessionId: THREAD });
    append(1, { method: 'turn.started', turnId: 'turn-a', prompt: 'go' });
    append(2, { method: 'turn.completed', turnId: 'turn-a' });
    const bare = buildOrchestrationSessionSummary({
      persisted: {
        provider: 'claude',
        threadId: THREAD,
        status: 'ready',
        createdAt: '2026-11-10T10:00:00.000Z',
        updatedAt: '2026-11-10T10:00:09.000Z',
      } as never,
      events: store
        .listSessionProjectionEvents(THREAD)
        .map((event) => event.payload),
      answerability: { answerable: false } as never,
    });
    expect(bare.lastTurnTerminalTurnId).toBe('turn-a');
    expect(bare).not.toHaveProperty('lastTurnTerminalSequence');
  });
});
