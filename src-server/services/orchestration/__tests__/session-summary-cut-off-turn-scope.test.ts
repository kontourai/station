import { join } from 'node:path';
import { sessionLadderWord } from '@kontourai/station-contracts/session-attention';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import { buildOrchestrationSessionSummary } from '../orchestration-session-state.js';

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
      answerability: { answerable: false } as never,
    });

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
});
