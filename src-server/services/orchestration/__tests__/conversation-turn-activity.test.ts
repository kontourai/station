import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ChildWorkProjection } from '../child-work-projection.js';
import {
  createConversationForkContext,
  type NativeForkCommitInput,
  type NativeForkSourceSeal,
} from '../conversation-fork-context.js';
import { ConversationTurnActivityProjection } from '../conversation-turn-activity.js';
import { EventStore } from '../event-store.js';
import { captureTurnIntent } from '../prepared-turn-intent.js';
import {
  activeTurnIdForEvents,
  projectSessionLifecycle,
} from '../session-lifecycle-service.js';

/**
 * #2309: the conversation activity projection, driven through a REAL event
 * store so every path under test is the production one — the post-commit
 * observer, both seeding paths, lineage — and never a hand-fed fold.
 */

const ROOT = 'activity-root';
const CHILD_1 = `${ROOT}:session:child-1`;
const CHILD_2 = `${ROOT}:session:child-2`;

let clock = Date.parse('2026-09-22T10:00:00.000Z');
function at(): string {
  clock += 1_000;
  return new Date(clock).toISOString();
}

let eventCounter = 0;
function event(
  threadId: string,
  fields: Record<string, unknown> & { method: string },
): CanonicalRuntimeEvent {
  eventCounter += 1;
  return {
    eventId: `event-${eventCounter}`,
    provider: 'claude',
    threadId,
    createdAt: at(),
    ...fields,
  } as unknown as CanonicalRuntimeEvent;
}

const logger = { warn: vi.fn() };

describe('ConversationTurnActivityProjection (#2309)', () => {
  let directory: string;
  let store: EventStore;
  let projection: ConversationTurnActivityProjection;
  const extraProjections: ConversationTurnActivityProjection[] = [];

  function freshProjection(): ConversationTurnActivityProjection {
    const created = new ConversationTurnActivityProjection({
      eventStore: store,
      readTurnProgress: () => undefined,
      readRunningChildWork: () => [],
      logger,
    });
    extraProjections.push(created);
    return created;
  }

  function session(threadId: string): void {
    store.upsertSession({
      provider: 'claude',
      threadId,
      status: 'ready',
      createdAt: at(),
      updatedAt: at(),
    } as never);
  }

  function append(threadId: string, fields: Parameters<typeof event>[1]) {
    const built = event(threadId, fields);
    store.appendEvent(built);
    return built;
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'conversation-turn-activity-'));
    store = new EventStore(join(directory, 'orchestration.sqlite'));
    projection = freshProjection();
    session(ROOT);
  });

  afterEach(() => {
    for (const created of extraProjections.splice(0)) created.dispose();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function unknownCommittedNativeFork() {
    const childId = 'activity-native-child';
    const binding = 'c'.repeat(64);
    store.upsertSession({
      provider: 'claude',
      threadId: ROOT,
      status: 'ready',
      cwd: directory,
      resumeCursor: { nativeSessionId: 'source-native' },
      createdAt: at(),
      updatedAt: at(),
    });
    store.claimNativeSessionIdentity('a'.repeat(64), ROOT);
    append(ROOT, {
      method: 'session.configured',
      sessionId: ROOT,
      cwd: directory,
      metadata: {
        userId: 'owner',
        agentSlug: 'claude',
        environmentId: 'local',
        nativeResumeBindingKey: binding,
      },
    });
    const done = append(ROOT, {
      method: 'turn.completed',
      turnId: 'selected-turn',
      finishReason: 'stop',
    });
    const snapshot = createConversationForkContext({
      forkEventId: 'activity-fork-event',
      sourceConversationId: ROOT,
      sourceSessionId: ROOT,
      sourceAgent: 'claude',
      targetConversationId: childId,
      targetAgent: 'claude',
      ownerUserId: 'owner',
      branchPointTurnId: 'selected-turn',
      sourceTitle: 'Activity source',
      createdAt: at(),
      messages: [
        {
          id: 'selected-answer',
          role: 'assistant',
          parts: [{ type: 'text', text: 'Answer' }],
        },
      ],
    });
    store.reserveConversationForkContext(snapshot);
    const source: NativeForkSourceSeal = {
      sourceConversationId: ROOT,
      sourceSessionId: ROOT,
      selectedEventId: done.eventId,
      selectedTurnId: 'selected-turn',
      headEventId: done.eventId,
      nativeIdentityKey: 'a'.repeat(64),
      nativeResumeBindingKey: binding,
      provider: 'claude',
      environmentId: 'local',
      agentId: 'claude',
      cwd: directory,
    };
    const reserved = store.reserveNativeForkEffect({
      targetId: childId,
      contextDigest: snapshot.digest,
      source,
    });
    if (reserved.kind !== 'owner')
      throw new Error('Expected actual native owner');
    const metadata = {
      userId: 'owner',
      agentSlug: 'claude',
      environmentId: 'local',
      nativeResumeBindingKey: binding,
    };
    const commit: NativeForkCommitInput = {
      child: {
        provider: 'claude',
        threadId: childId,
        status: 'ready',
        cwd: directory,
        resumeCursor: { nativeSessionId: 'child-native' },
        createdAt: at(),
        updatedAt: at(),
      },
      startedEvent: {
        eventId: 'activity-child-started',
        provider: 'claude',
        threadId: childId,
        sessionId: childId,
        method: 'session.started',
        createdAt: at(),
        metadata,
      },
      configuredEvent: {
        eventId: 'activity-child-configured',
        provider: 'claude',
        threadId: childId,
        sessionId: childId,
        method: 'session.configured',
        cwd: directory,
        createdAt: at(),
        metadata,
      },
      forkEvent: {
        eventId: snapshot.forkEventId,
        provider: 'station',
        threadId: ROOT,
        method: 'conversation.forked',
        sourceConversationId: ROOT,
        targetConversationId: childId,
        targetAgent: 'claude',
        sourceSessionId: ROOT,
        branchPointTurnId: 'selected-turn',
        contextDigest: snapshot.digest,
        continuation: 'native',
        forkedAt: snapshot.createdAt,
        createdAt: snapshot.createdAt,
      },
    };
    const oldSource = projection.readConversation(ROOT);
    const oldChild = projection.readConversation(childId);
    reserved.effect.sessionStart.beginInvocation(at());
    reserved.effect.observeChild(commit.child.resumeCursor, 'b'.repeat(64));
    store.claimNativeSessionIdentity('b'.repeat(64), childId);
    const exec = store['db'].exec.bind(store['db']);
    const fault = vi.spyOn(store['db'], 'exec').mockImplementation((sql) => {
      const result = exec(sql);
      if (sql === 'COMMIT')
        throw new Error('injected unknown committed activity');
      return result;
    });
    expect(() => reserved.effect.commit(commit)).toThrow();
    fault.mockRestore();
    return { childId, snapshot, commit, oldSource, oldChild };
  }

  test('warm-only cache read refuses cold and changed lineage before every durable fallback', () => {
    const expected = new Map([[ROOT, [ROOT]]]);
    const lineage = vi.spyOn(store, 'conversationSessions');
    const member = vi.spyOn(store, 'conversationForSession');
    const events = vi.spyOn(store, 'listSessionProjectionEvents');
    const seed = vi.spyOn(store, 'readTurnActivitySeed');
    expect(projection.readWarmConversations(expected).kind).toBe('unavailable');
    expect(lineage).not.toHaveBeenCalled();
    expect(member).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    expect(seed).not.toHaveBeenCalled();
    projection.readForThread(ROOT);
    append(ROOT, { method: 'turn.started', turnId: 'warm-cached' });
    lineage.mockClear();
    member.mockClear();
    events.mockClear();
    seed.mockClear();
    const warm = projection.readWarmConversations(expected);
    expect(warm.kind).toBe('warm-current');
    if (warm.kind !== 'warm-current')
      throw new Error('Expected actual warm fold');
    expect(warm.conversations[0]?.openTurn?.turnId).toBe('warm-cached');
    expect(lineage).not.toHaveBeenCalled();
    expect(member).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    expect(seed).not.toHaveBeenCalled();
    store.reserveNextConversationSession({
      conversationId: ROOT,
      predecessorSessionId: ROOT,
      proposedSessionId: CHILD_1,
      createdAt: at(),
    });
    lineage.mockClear();
    member.mockClear();
    events.mockClear();
    seed.mockClear();
    expect(projection.readWarmConversations(expected).kind).toBe('unavailable');
    expect(lineage).not.toHaveBeenCalled();
    expect(member).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    expect(seed).not.toHaveBeenCalled();
    // The ordinary reader still owns its existing fallback after guard exit.
    expect(projection.readForThread(ROOT)?.currentThreadId).toBe(CHILD_1);
  });

  test('cached child-work requires a real retained report, not only historical eligibility', () => {
    const work = new ChildWorkProjection();
    expect(work.readWarmReporter(ROOT, 'claude').kind).toBe('unavailable');
    work.seedHistoricalSettled(
      ROOT,
      store
        .listChildWorkHistoryForThreads([ROOT])
        .get(ROOT)
        ?.map((row) => row.payload) ?? [],
    );
    expect(work.readWarmReporter(ROOT, 'claude')).toEqual({
      kind: 'unavailable',
      reason: 'warm-child-work-report-unavailable',
    });
    const reported = new ChildWorkProjection();
    append(ROOT, {
      method: 'child-work.updated',
      delta: {
        kind: 'snapshot',
        producer: 'engine-subagent',
        reporterThreadId: ROOT,
        running: [],
      },
    });
    reported.seedHistoricalSettled(
      ROOT,
      store
        .listChildWorkHistoryForThreads([ROOT])
        .get(ROOT)!
        .map((row) => row.payload),
    );
    const warm = reported.readWarmReporter(ROOT, 'claude');
    expect(warm.kind).toBe('warm');
    if (warm.kind !== 'warm') throw new Error('Expected retained report');
    expect(warm.view.observability).toBe('reported');
  });

  test('warm read permits same-scope reentry but refuses widening and restores ordinary access', () => {
    const foreign = 'warm-foreign';
    session(foreign);
    const expected = new Map([[ROOT, [ROOT]]]);
    let mode: 'none' | 'same' | 'foreign' = 'none';
    let entered = false;
    let nested:
      | ReturnType<ConversationTurnActivityProjection['readWarmConversations']>
      | undefined;
    const warm = new ConversationTurnActivityProjection({
      eventStore: store,
      readTurnProgress: () => undefined,
      logger,
      readRunningChildWork: () => {
        if (!entered && mode !== 'none') {
          entered = true;
          nested = warm.readWarmConversations(
            mode === 'same' ? expected : new Map([[foreign, [foreign]]]),
          );
          entered = false;
        }
        return [];
      },
    });
    extraProjections.push(warm);
    warm.readForThread(ROOT);
    warm.readForThread(foreign);
    mode = 'same';
    expect(warm.readWarmConversations(expected).kind).toBe('warm-current');
    expect(nested?.kind).toBe('warm-current');
    const lineage = vi.spyOn(store, 'conversationSessions');
    const events = vi.spyOn(store, 'listSessionProjectionEvents');
    mode = 'foreign';
    expect(warm.readWarmConversations(expected).kind).toBe('unavailable');
    expect(nested?.kind).toBe('unavailable');
    expect(lineage).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    mode = 'none';
    expect(warm.readForThread(foreign)?.conversationId).toBe(foreign);
    expect(warm.readWarmConversations(expected).kind).toBe('warm-current');
  });

  test('verified source and child fold invalidation reseeds actual prewarmed activity after uncertain commit', () => {
    const f = unknownCommittedNativeFork();
    const peer = new DatabaseSync(join(directory, 'orchestration.sqlite'), {
      readOnly: true,
    });
    try {
      expect(
        peer
          .prepare('SELECT 1 FROM orchestration_events WHERE id=?')
          .get(f.snapshot.forkEventId),
      ).toBeDefined();
      expect(projection.readConversation(ROOT)).toEqual(f.oldSource);
      expect(projection.readConversation(f.childId)).toEqual(f.oldChild);
      const observed = store.observeCommittedNativeFork(
        f.childId,
        f.snapshot.digest,
      );
      expect(observed.kind).toBe('verified-creation');
      if (observed.kind !== 'verified-creation')
        throw new Error('Expected immutable creation evidence');
      expect(observed.affected.threadIds).toEqual(
        expect.arrayContaining([ROOT, f.childId]),
      );
      const oracle = freshProjection();
      const currentSource = oracle.readConversation(ROOT),
        currentChild = oracle.readConversation(f.childId);
      expect(currentSource.asOfSequence).toBeGreaterThan(
        f.oldSource.asOfSequence,
      );
      expect(currentChild.asOfSequence).toBeGreaterThan(
        f.oldChild.asOfSequence,
      );
      projection.invalidateCommittedNativeFork(observed.affected);
      expect(projection.readConversation(ROOT)).toEqual(currentSource);
      expect(projection.readConversation(f.childId)).toEqual(currentChild);
    } finally {
      peer.close();
    }
  });

  test('targeted reseed keeps later child progress and unrelated pending-followup lifetime', () => {
    vi.useFakeTimers();
    try {
      session('unrelated');
      const unrelatedPending = append('unrelated', {
        method: 'extension.notification',
        namespace: 'claude-code',
        type: 'provider/follow-up-pending',
        payload: { reason: 'seed-probe', pending: true },
      });
      const unrelatedBefore = projection.readConversation('unrelated');
      expect(unrelatedBefore.runningChildWork?.followUpPending).toBe(true);
      const f = unknownCommittedNativeFork();
      store.upsertSession({
        ...f.commit.child,
        status: 'closed',
        resumeCursor: { nativeSessionId: 'later-current', revision: 2 },
        updatedAt: at(),
      });
      append(f.childId, { method: 'turn.started', turnId: 'later-child' });
      append(f.childId, {
        method: 'turn.completed',
        turnId: 'later-child',
        finishReason: 'stop',
        outputText: 'Later output',
      });
      const observation = store.observeCommittedNativeFork(
        f.childId,
        f.snapshot.digest,
      );
      expect(observation.kind).toBe('verified-creation');
      if (observation.kind !== 'verified-creation')
        throw new Error('Expected creation evidence');
      expect(observation.currentSession.status).toBe('closed');
      expect(observation.currentSession.resumeCursor).toEqual({
        nativeSessionId: 'later-current',
        revision: 2,
      });
      projection.invalidateCommittedNativeFork(observation.affected);
      const oracle = freshProjection();
      expect(projection.readConversation(f.childId)).toEqual(
        oracle.readConversation(f.childId),
      );
      expect(projection.readConversation('unrelated')).toEqual(unrelatedBefore);
      expect(store.hasEventId(unrelatedPending.eventId)).toBe(true);
      vi.advanceTimersByTime(5_001);
      expect(
        projection.readConversation('unrelated').runningChildWork,
      ).toBeUndefined();
      expect(store.readSessionByThread(f.childId)?.status).toBe('closed');
    } finally {
      vi.useRealTimers();
    }
  });

  test('the open turn is exactly the hasOpenTurn fold, live and freshly seeded, over random sequences', () => {
    // A deterministic generator over every fold-relevant method, including
    // the identity-guard cases: a stale terminal for an earlier turn, a
    // terminal with no turnId, deferred-retriable errors, steer re-starts.
    let seed = 2309;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const turnIds = ['t1', 't2', 't3'];
    const pick = <T>(values: readonly T[]): T =>
      values[Math.floor(random() * values.length)]!;
    const threadId = ROOT;
    // Warm the live projection first so every later event is folded
    // incrementally rather than read back by a seed.
    expect(projection.readForThread(threadId)?.openTurn).toBeUndefined();
    for (let step = 0; step < 400; step += 1) {
      const roll = random();
      const turnId = pick(turnIds);
      if (roll < 0.25)
        append(threadId, {
          method: 'turn.started',
          turnId,
          ...(random() < 0.3 ? { inputKind: 'steer' } : {}),
        });
      else if (roll < 0.4)
        append(threadId, { method: 'turn.completed', turnId });
      else if (roll < 0.5)
        append(threadId, {
          method: 'turn.aborted',
          turnId,
          reason: 'interrupted',
        });
      else if (roll < 0.58)
        append(threadId, {
          method: 'runtime.error',
          severity: 'error',
          message: 'boom',
          ...(random() < 0.5 ? { turnId } : {}),
          ...(random() < 0.5 ? { retriable: true } : {}),
        });
      else if (roll < 0.62)
        append(threadId, { method: 'session.exited', reason: 'exited' });
      else if (roll < 0.8)
        append(threadId, {
          method: 'tool.started',
          itemId: `call-${step}`,
          toolCallId: `call-${step}`,
          toolName: 'Bash',
        });
      else
        append(threadId, {
          method: 'content.text-delta',
          turnId,
          itemId: 'item',
          delta: 'x',
        });

      const expected = activeTurnIdForEvents(
        store.listEvents(threadId).map((persisted) => persisted.payload),
      );
      expect(projection.readForThread(threadId)?.openTurn?.turnId).toBe(
        expected,
      );
      if (step % 40 === 0) {
        // A new process seeds from the bounded projection read, not the
        // live fold — it must reach the same answer.
        expect(
          freshProjection().readForThread(threadId)?.openTurn?.turnId,
        ).toBe(expected);
      }
    }
  });

  test('a steer keeps the turn start; parallel tools list in start order; a call left open at close is dropped, not settled', () => {
    const started = append(ROOT, {
      method: 'turn.started',
      turnId: 'turn-a',
      prompt: 'go',
    });
    expect(projection.readForThread(ROOT)?.openTurn).toEqual({
      turnId: 'turn-a',
      threadId: ROOT,
      startedAt: started.createdAt,
    });
    append(ROOT, {
      method: 'turn.started',
      turnId: 'turn-a',
      prompt: 'also this',
      inputKind: 'steer',
    });
    const readA = append(ROOT, {
      method: 'tool.started',
      itemId: 'read-a',
      toolCallId: 'read-a',
      toolName: 'Read',
    });
    const grepB = append(ROOT, {
      method: 'tool.started',
      itemId: 'grep-b',
      toolCallId: 'grep-b',
      toolName: 'Grep',
    });
    let activity = projection.readForThread(ROOT)!;
    expect(activity.openTurn?.startedAt).toBe(started.createdAt);
    expect(activity.runningTools).toEqual([
      { name: 'Read', callId: 'read-a', startedAt: readA.createdAt },
      { name: 'Grep', callId: 'grep-b', startedAt: grepB.createdAt },
    ]);
    const done = append(ROOT, {
      method: 'tool.completed',
      itemId: 'read-a',
      toolCallId: 'read-a',
      toolName: 'Read',
      status: 'success',
    });
    activity = projection.readForThread(ROOT)!;
    expect(activity.runningTools).toEqual([
      { name: 'Grep', callId: 'grep-b', startedAt: grepB.createdAt },
    ]);
    expect(activity.lastTool).toEqual({
      name: 'Read',
      callId: 'read-a',
      outcome: 'success',
      completedAt: done.createdAt,
    });
    // The same state reached by a fresh seed (steer start, open tools).
    expect(freshProjection().readForThread(ROOT)).toEqual(activity);

    const closed = append(ROOT, { method: 'turn.completed', turnId: 'turn-a' });
    activity = projection.readForThread(ROOT)!;
    expect(activity.openTurn).toBeUndefined();
    expect(activity.runningTools).toBeUndefined();
    // Grep never reported: no outcome is invented for it.
    expect(activity.lastTool?.callId).toBe('read-a');
    expect(activity.lastActivityAt).toBe(closed.createdAt);
    expect(freshProjection().readForThread(ROOT)).toEqual(activity);
  });

  test('#2324: a turn the engine opened on its own reports its trigger — live, freshly seeded and primed; a steer keeps it; a caller turn has none', () => {
    // Seed first, with no turn open, so the start below reaches the LIVE
    // fold rather than a seed read.
    expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
    const started = append(ROOT, {
      method: 'turn.started',
      turnId: 'provider:p',
      metadata: { trigger: 'provider' },
    });
    const expected = {
      turnId: 'provider:p',
      threadId: ROOT,
      startedAt: started.createdAt,
      trigger: 'provider',
    };
    expect(projection.readForThread(ROOT)?.openTurn).toEqual(expected);
    // A steer on it adds a start with no trigger; the open turn keeps its own.
    append(ROOT, {
      method: 'turn.started',
      turnId: 'provider:p',
      prompt: 'also this',
      inputKind: 'steer',
    });
    expect(projection.readForThread(ROOT)?.openTurn).toEqual(expected);
    expect(freshProjection().readForThread(ROOT)?.openTurn).toEqual(expected);
    const primed = freshProjection();
    primed.primeThreads(store.listSessionProjectionEventsForThreads([ROOT]));
    expect(primed.readForThread(ROOT)?.openTurn).toEqual(expected);

    append(ROOT, {
      method: 'turn.completed',
      turnId: 'provider:p',
      metadata: { trigger: 'provider' },
    });
    expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
    const user = append(ROOT, {
      method: 'turn.started',
      turnId: 'user-turn',
      prompt: 'hi',
    });
    expect(projection.readForThread(ROOT)?.openTurn).toEqual({
      turnId: 'user-turn',
      threadId: ROOT,
      startedAt: user.createdAt,
    });
    expect(freshProjection().readForThread(ROOT)?.openTurn).toEqual({
      turnId: 'user-turn',
      threadId: ROOT,
      startedAt: user.createdAt,
    });
  });

  test('#2324 review J7b: when the store’s start read finds nothing, the trigger comes from the folded start event itself', () => {
    const started = append(ROOT, {
      method: 'turn.started',
      turnId: 'provider:p',
      metadata: { trigger: 'provider' },
    });
    // A store whose start reads come back empty: the seed falls back to the
    // `turn.started` the fold itself read.
    const withoutStartRead = new Proxy(store, {
      get(target, property, receiver) {
        if (property === 'readTurnActivitySeed') {
          return (threadId: string, turnId: string | undefined) => {
            const { openTurn: _openTurn, ...rest } =
              target.readTurnActivitySeed(threadId, turnId);
            return rest;
          };
        }
        if (property === 'readOpenTurnActivitySeed') {
          return (threadId: string, turnId: string) => {
            const { openTurn: _openTurn, ...rest } =
              target.readOpenTurnActivitySeed(threadId, turnId);
            return rest;
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const fallback = new ConversationTurnActivityProjection({
      eventStore: withoutStartRead,
      readTurnProgress: () => undefined,
      readRunningChildWork: () => [],
      logger,
    });
    extraProjections.push(fallback);
    expect(fallback.readForThread(ROOT)?.openTurn).toEqual({
      turnId: 'provider:p',
      threadId: ROOT,
      startedAt: started.createdAt,
      trigger: 'provider',
    });
  });

  test('keeps a reconnecting Codex turn open through reload until interrupted', () => {
    expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
    append(ROOT, {
      provider: 'codex',
      method: 'turn.started',
      turnId: 'turn-r',
    });
    append(ROOT, {
      provider: 'codex',
      method: 'runtime.error',
      severity: 'error',
      message: 'Reconnecting... 1/5',
      turnId: 'turn-r',
      retriable: true,
    });
    expect(projection.readForThread(ROOT)?.openTurn?.turnId).toBe('turn-r');
    expect(freshProjection().readForThread(ROOT)?.openTurn?.turnId).toBe(
      'turn-r',
    );
    append(ROOT, {
      provider: 'codex',
      method: 'turn.aborted',
      turnId: 'turn-r',
      reason: 'interrupted',
    });
    expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
  });

  test('a stale terminal for an earlier turn does not close the current one', () => {
    // Warm first, so the LIVE fold (not a seed) meets the stale terminal.
    expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
    append(ROOT, { method: 'turn.started', turnId: 't1' });
    append(ROOT, { method: 'turn.started', turnId: 't2' });
    append(ROOT, { method: 'turn.completed', turnId: 't1' });
    expect(projection.readForThread(ROOT)?.openTurn?.turnId).toBe('t2');
  });

  test.each([
    'direct',
    'primed',
    'direct-after-raw',
    'primed-after-raw',
  ] as const)(
    'invocation %s cold seed selects B start/tools and rejects late A terminal and tool mutation',
    (path) => {
      append(ROOT, {
        method: 'turn.started',
        turnId: 'N',
        invocationId: 'A',
        createdAt: '2030-01-01T00:00:00Z',
      });
      append(ROOT, {
        method: 'tool.started',
        turnId: 'N',
        invocationId: 'A',
        toolCallId: 'old-only',
        toolName: 'Old',
      });
      append(ROOT, {
        method: 'turn.completed',
        turnId: 'N',
        invocationId: 'A',
      });
      const owned = store.sessionTurnBoundaryAuthority().reserve!(
        ROOT,
        '2030-01-01T00:00:00Z',
      );
      if (owned.kind !== 'owner')
        throw new Error('actual B reserve prerequisite');
      const capture = captureTurnIntent(
        { threadId: ROOT, input: 'B' },
        { binding: {}, requiresFreshCompanions: false },
      );
      expect(
        owned.claim.prepareIntent!(capture, undefined, '2030-01-01T00:00:01Z'),
      ).toEqual({ kind: 'applied' });
      expect(owned.claim.beginInvocation('2030-01-01T00:00:02Z')).toEqual({
        kind: 'applied',
      });
      expect(owned.claim.accepted('N', '2030-01-01T00:00:03Z')).toEqual({
        kind: 'applied',
      });
      const invocationB = capture.intent.invocationId;
      const startB = append(ROOT, {
        method: 'turn.started',
        turnId: 'N',
        invocationId: invocationB,
        createdAt: '2030-01-02T00:00:00Z',
      });
      const toolB = append(ROOT, {
        method: 'tool.started',
        turnId: 'N',
        invocationId: invocationB,
        toolCallId: 'shared-tool',
        toolName: 'B tool',
      });
      const cold = freshProjection();
      if (!path.endsWith('after-raw')) {
        if (path === 'primed')
          cold.primeThreads(
            store.listSessionProjectionEventsForThreads([ROOT]),
          );
        expect(cold.readForThread(ROOT)?.openTurn).toMatchObject({
          turnId: 'N',
          startedAt: startB.createdAt,
        });
        expect(cold.readForThread(ROOT)?.runningTools).toEqual([
          { name: 'B tool', callId: 'shared-tool', startedAt: toolB.createdAt },
        ]);
      }
      const raw = append(ROOT, {
        method: 'turn.started',
        turnId: 'N',
        prompt: 'unproven legacy start',
        createdAt: '2100-01-01T00:00:00Z',
      });
      if (path.endsWith('after-raw')) {
        append(ROOT, {
          method: 'runtime.warning',
          severity: 'warning',
          message: 'trailing observer',
        });
        append(ROOT, {
          method: 'content.text-delta',
          turnId: 'N',
          itemId: 'raw',
          delta: 'unassigned',
        });
        if (path.startsWith('primed'))
          cold.primeThreads(
            store.listSessionProjectionEventsForThreads([ROOT]),
          );
      }
      expect(
        store.listEvents(ROOT).find((row) => row.id === raw.eventId)?.payload
          .invocationId,
      ).toBeUndefined();
      expect(cold.readForThread(ROOT)?.openTurn?.startedAt).toBe(
        startB.createdAt,
      );
      expect(cold.readForThread(ROOT)?.runningTools).toEqual([
        { name: 'B tool', callId: 'shared-tool', startedAt: toolB.createdAt },
      ]);
      for (const invocationId of ['A', undefined]) {
        append(ROOT, {
          method: 'turn.completed',
          turnId: 'N',
          invocationId,
          createdAt: '2100-01-01T00:00:00Z',
        });
        expect(cold.readForThread(ROOT)?.openTurn?.turnId).toBe('N');
      }
      append(ROOT, {
        method: 'tool.started',
        turnId: 'N',
        invocationId: 'A',
        toolCallId: 'late-A-tool',
        toolName: 'Old delayed',
      });
      append(ROOT, {
        method: 'tool.completed',
        turnId: 'N',
        invocationId: 'A',
        toolCallId: 'shared-tool',
        toolName: 'Old same id',
        status: 'success',
      });
      expect(cold.readForThread(ROOT)?.runningTools).toEqual([
        { name: 'B tool', callId: 'shared-tool', startedAt: toolB.createdAt },
      ]);
      append(ROOT, {
        method: 'turn.completed',
        turnId: 'N',
        invocationId: invocationB,
        createdAt: '1900-01-01T00:00:00Z',
      });
      expect(cold.readForThread(ROOT)?.openTurn).toBeUndefined();
      expect(
        store.sessionTurnBoundaryAuthority().hasPossibleEffect(ROOT),
      ).toEqual({ kind: 'available', active: false });
    },
  );

  test.each(['single', 'batch'] as const)(
    'bounded %s projection retains exact B terminal and error before native ranking',
    (path) => {
      append(ROOT, { method: 'turn.started', turnId: 'N', invocationId: 'A' });
      append(ROOT, {
        method: 'turn.completed',
        turnId: 'N',
        invocationId: 'A',
      });
      append(ROOT, { method: 'turn.started', turnId: 'N', invocationId: 'B' });
      append(ROOT, {
        method: 'runtime.error',
        turnId: 'N',
        invocationId: 'B',
        severity: 'error',
        message: 'B failed',
      });
      append(ROOT, {
        method: 'turn.completed',
        turnId: 'N',
        invocationId: 'B',
        finishReason: 'stop',
      });
      append(ROOT, {
        method: 'runtime.error',
        turnId: 'N',
        invocationId: 'A',
        severity: 'error',
        message: 'old A failed',
      });
      append(ROOT, {
        method: 'turn.completed',
        turnId: 'N',
        invocationId: 'A',
      });
      append(ROOT, {
        method: 'runtime.warning',
        severity: 'warning',
        message: 'trailing observer fact',
      });
      append(ROOT, {
        method: 'content.text-delta',
        turnId: 'N',
        invocationId: 'A',
        itemId: 'old',
        delta: 'late',
      });
      const session = store.readSessionByThread(ROOT);
      if (!session) throw new Error('bounded projection session prerequisite');
      const full = store.listEvents(ROOT).map((row) => row.payload);
      const bounded =
        path === 'single'
          ? store.listSessionProjectionEvents(ROOT)
          : (store.listSessionProjectionEventsForThreads([ROOT]).get(ROOT) ??
            []);
      expect(
        projectSessionLifecycle({ session, events: full }).lifecycleState,
      ).toBe('idle');
      expect(
        projectSessionLifecycle({
          session,
          events: bounded.map((row) => row.payload),
        }).lifecycleState,
      ).toBe('idle');
      expect(
        bounded.some(
          (row) =>
            row.payload.method === 'turn.completed' &&
            row.payload.invocationId === 'B',
        ),
      ).toBe(true);
      expect(bounded.map((row) => row.payload)).toContainEqual(
        expect.objectContaining({
          method: 'runtime.error',
          invocationId: 'B',
          message: 'B failed',
        }),
      );
      // The same bounded facts without a provider-proven finish keep B failed.
      const ambiguous = bounded.map(({ payload }) =>
        payload.method === 'turn.completed' && payload.invocationId === 'B'
          ? { ...payload, finishReason: undefined }
          : payload,
      );
      expect(
        projectSessionLifecycle({ session, events: ambiguous }).lifecycleState,
      ).toBe('failed');
    },
  );

  test.each([
    'native-less',
    'session',
    'legacy-superseded',
    'running',
  ] as const)(
    'error-only bounded reads agree with full fold for %s scope',
    (scope) => {
      append(ROOT, {
        method: 'turn.started',
        turnId: 'N',
        ...(scope === 'legacy-superseded' ? {} : { invocationId: 'B' }),
      });
      const exact = append(ROOT, {
        method: 'runtime.error',
        severity: 'error',
        message: 'exact failure',
        ...(scope === 'session'
          ? {}
          : {
              turnId: 'N',
              ...(scope === 'legacy-superseded' ? {} : { invocationId: 'B' }),
            }),
      });
      if (scope === 'native-less')
        append(ROOT, {
          method: 'runtime.error',
          invocationId: 'B',
          severity: 'error',
          message: 'later scoped missing native',
        });
      if (scope === 'legacy-superseded' || scope === 'running')
        append(ROOT, {
          method: 'turn.started',
          turnId: 'new',
          ...(scope === 'running' ? { invocationId: 'C' } : {}),
        });
      const session = store.readSessionByThread(ROOT);
      if (!session) throw new Error('actual session prerequisite');
      const full = store.listEvents(ROOT).map((row) => row.payload);
      const fullState = projectSessionLifecycle({
        session,
        events: full,
      }).lifecycleState;
      expect(fullState).toBe(
        scope === 'native-less' || scope === 'session' ? 'failed' : 'running',
      );
      for (const bounded of [
        store.listSessionProjectionEvents(ROOT),
        store.listSessionProjectionEventsForThreads([ROOT]).get(ROOT) ?? [],
      ]) {
        expect(
          projectSessionLifecycle({
            session,
            events: bounded.map((row) => row.payload),
          }).lifecycleState,
        ).toBe(fullState);
        if (scope === 'native-less')
          expect(bounded.some((row) => row.id === exact.eventId)).toBe(true);
      }
    },
  );

  test.each(['provider', 'structured'] as const)(
    'live activity admits a genuinely new %s start after B',
    (kind) => {
      append(ROOT, { method: 'turn.started', turnId: 'N', invocationId: 'B' });
      projection.readForThread(ROOT);
      append(ROOT, {
        method: 'tool.started',
        turnId: 'N',
        invocationId: 'B',
        toolCallId: 'B-tool',
        toolName: 'B tool',
      });
      const started = append(ROOT, {
        method: 'turn.started',
        turnId: 'new',
        ...(kind === 'provider'
          ? { metadata: { trigger: 'provider' } }
          : { invocationId: 'C' }),
      });
      expect(projection.readForThread(ROOT)?.openTurn).toMatchObject({
        turnId: 'new',
        startedAt: started.createdAt,
      });
      expect(projection.readForThread(ROOT)?.runningTools ?? []).toEqual([]);
      append(ROOT, {
        method: 'turn.completed',
        turnId: 'new',
        ...(kind === 'structured' ? { invocationId: 'C' } : {}),
      });
      expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
    },
  );

  test.each(['direct', 'primed'] as const)(
    'cold %s provider boundary prevents older B resurrection',
    (path) => {
      append(ROOT, {
        method: 'turn.started',
        turnId: 'B-native',
        invocationId: 'B',
        prompt: 'B',
      });
      append(ROOT, {
        method: 'turn.completed',
        turnId: 'B-native',
        invocationId: 'B',
      });
      append(ROOT, {
        method: 'turn.started',
        turnId: 'provider:new',
        prompt: 'provider work',
        metadata: { trigger: 'provider' },
      });
      const legacy = append(ROOT, {
        method: 'turn.started',
        turnId: 'legacy-new',
        prompt: 'later legacy work',
      });
      append(ROOT, {
        method: 'runtime.warning',
        severity: 'warning',
        message: 'trailing fact',
      });
      const cold = freshProjection();
      if (path === 'primed')
        cold.primeThreads(store.listSessionProjectionEventsForThreads([ROOT]));
      expect(cold.readForThread(ROOT)?.openTurn).toMatchObject({
        turnId: 'legacy-new',
        startedAt: legacy.createdAt,
      });
      append(ROOT, { method: 'turn.completed', turnId: 'legacy-new' });
      expect(cold.readForThread(ROOT)?.openTurn).toBeUndefined();
    },
  );

  test('sees writers that bypass the service publish path: appendEventIfAbsent closes the turn', () => {
    append(ROOT, { method: 'turn.started', turnId: 'turn-b' });
    expect(projection.readForThread(ROOT)?.openTurn?.turnId).toBe('turn-b');
    // The boot-recovery `runtime.error` and attached-follow both write
    // through `appendEventIfAbsent`, never `publishCanonicalEvent`.
    store.appendEventIfAbsent(
      event(ROOT, {
        method: 'runtime.error',
        severity: 'error',
        message: 'session recovery failed',
        turnId: 'turn-b',
      }),
    );
    expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
  });

  test('an append inside a still-open outer transaction is re-read, not folded', () => {
    append(ROOT, { method: 'turn.started', turnId: 'turn-c' });
    expect(projection.readForThread(ROOT)?.openTurn?.turnId).toBe('turn-c');
    const db = (store as unknown as { db: { exec(sql: string): void } }).db;
    db.exec('BEGIN');
    append(ROOT, { method: 'turn.completed', turnId: 'turn-c' });
    db.exec('ROLLBACK');
    // The rolled-back completion never happened.
    expect(projection.readForThread(ROOT)?.openTurn?.turnId).toBe('turn-c');
  });

  test("a conversation reports its current child's open turn, read from any child's thread", () => {
    append(ROOT, { method: 'turn.started', turnId: 'root-turn' });
    append(ROOT, { method: 'turn.completed', turnId: 'root-turn' });
    for (const [predecessor, child] of [
      [ROOT, CHILD_1],
      [CHILD_1, CHILD_2],
    ] as const) {
      store.reserveNextConversationSession({
        conversationId: ROOT,
        predecessorSessionId: predecessor,
        proposedSessionId: child,
        createdAt: at(),
      });
      session(child);
    }
    // Warm before the child starts, so the lineage change must invalidate.
    expect(projection.readConversation(ROOT).openTurn).toBeUndefined();
    expect(projection.readForThread(ROOT)?.currentThreadId).toBe(CHILD_2);
    const started = append(CHILD_2, {
      method: 'turn.started',
      turnId: 'child-turn',
    });
    const expected = {
      turnId: 'child-turn',
      threadId: CHILD_2,
      startedAt: started.createdAt,
    };
    expect(projection.readConversation(ROOT).openTurn).toEqual(expected);
    // Read from the ROOT's thread (a snapshot row for the root session).
    expect(projection.readForThread(ROOT)?.openTurn).toEqual(expected);
    expect(projection.readForThread(CHILD_1)?.openTurn).toEqual(expected);
    expect(projection.currentSessionId(ROOT)).toBe(CHILD_2);
    expect(freshProjection().readForThread(ROOT)?.openTurn).toEqual(expected);
  });

  test('a stuck open turn on a retired child never reads running; it is counted once', () => {
    // The no-op OTel meter shares one counter instance across every metric,
    // so the count is read from the breach's own log line, which the same
    // once-per-(thread, turn) guard emits beside the counter increment.
    logger.warn.mockClear();
    const breaches = () =>
      logger.warn.mock.calls.filter(
        ([message]) =>
          message ===
          'Conversation activity ignored an open turn on a non-current child',
      );
    // The root crashed mid-turn with no boundary row: its turn.started is its
    // last turn fact, so the root's own fold reads that turn open forever.
    append(ROOT, { method: 'turn.started', turnId: 'stuck-turn' });
    store.reserveNextConversationSession({
      conversationId: ROOT,
      predecessorSessionId: ROOT,
      proposedSessionId: CHILD_1,
      createdAt: at(),
    });
    session(CHILD_1);
    append(CHILD_1, { method: 'turn.started', turnId: 'current-turn' });
    append(CHILD_1, { method: 'turn.completed', turnId: 'current-turn' });

    for (let read = 0; read < 5; read += 1) {
      expect(projection.readConversation(ROOT).openTurn).toBeUndefined();
      expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
      expect(
        projection.streamBinding({
          threadId: CHILD_1,
          method: 'turn.completed',
        })?.activity?.openTurn,
      ).toBeUndefined();
    }
    expect(freshProjection().readConversation(ROOT).openTurn).toBeUndefined();
    // Once per (thread, turn) per projection: the live one and the fresh one.
    expect(breaches()).toEqual([
      [
        'Conversation activity ignored an open turn on a non-current child',
        { threadId: ROOT, turnId: 'stuck-turn' },
      ],
      [
        'Conversation activity ignored an open turn on a non-current child',
        { threadId: ROOT, turnId: 'stuck-turn' },
      ],
    ]);
  });

  test('background activity outside a turn moves lastActivityAt and lastTool, never opens a turn', () => {
    expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
    append(ROOT, {
      method: 'tool.progress',
      itemId: 'task-1',
      toolCallId: 'task-1',
      message: 'Reading a file',
    });
    append(ROOT, {
      method: 'tool.started',
      itemId: 'bg-1',
      toolCallId: 'bg-1',
      toolName: 'Task',
    });
    const settled = append(ROOT, {
      method: 'tool.completed',
      itemId: 'bg-1',
      toolCallId: 'bg-1',
      toolName: 'Task',
      status: 'error',
    });
    const activity = projection.readForThread(ROOT)!;
    expect(activity.openTurn).toBeUndefined();
    expect(activity.runningTools).toBeUndefined();
    expect(activity.lastTool).toEqual({
      name: 'Task',
      callId: 'bg-1',
      outcome: 'error',
      completedAt: settled.createdAt,
    });
    expect(activity.lastActivityAt).toBe(settled.createdAt);
  });

  test('a durable thread delete drops the record', () => {
    append(ROOT, { method: 'turn.started', turnId: 'turn-d' });
    expect(projection.readForThread(ROOT)?.openTurn?.turnId).toBe('turn-d');
    store.deleteThread(ROOT);
    expect(projection.readConversation(ROOT)).toEqual({
      conversationId: ROOT,
      currentThreadId: ROOT,
      asOfSequence: 0,
    });
  });

  test('a batched snapshot seed equals the per-thread seed and the live fold', () => {
    append(ROOT, { method: 'turn.started', turnId: 'turn-e' });
    append(ROOT, {
      method: 'tool.started',
      itemId: 'call-e',
      toolCallId: 'call-e',
      toolName: 'Edit',
    });
    append(ROOT, {
      method: 'content.text-delta',
      turnId: 'turn-e',
      itemId: 'item',
      delta: 'x',
    });
    const live = projection.readForThread(ROOT);
    const primed = freshProjection();
    primed.primeThreads(store.listSessionProjectionEventsForThreads([ROOT]));
    const single = freshProjection();
    expect(primed.readForThread(ROOT)).toEqual(live);
    expect(single.readForThread(ROOT)).toEqual(live);
    expect(live?.asOfSequence).toBe(store.headGlobalSequence());
  });

  test('running children across lineage survive snapshot reads, clear on settle, omitted snapshot and exit, and bypass frame coalescing', () => {
    const childWork = new ChildWorkProjection();
    const work = new ConversationTurnActivityProjection({
      eventStore: store,
      readTurnProgress: () => undefined,
      readRunningChildWork: (threadId) => {
        const view = childWork.read(threadId, 'claude');
        return view?.observability === 'reported' ? view.running : [];
      },
      logger,
      now: () => 1_000,
    });
    extraProjections.push(work);
    const child = CHILD_1;
    store.reserveNextConversationSession({
      conversationId: ROOT,
      predecessorSessionId: ROOT,
      proposedSessionId: child,
      createdAt: at(),
    });
    session(child);
    work.readConversation(ROOT);
    const publish = (threadId: string, fields: Parameters<typeof event>[1]) => {
      const built = event(threadId, fields);
      childWork.observe(built);
      store.appendEvent(built);
      return built;
    };
    const item = {
      producer: 'engine-subagent',
      reporterThreadId: ROOT,
      childId: 'task-1',
      status: 'running',
      startedAt: at(),
    } as const;
    const upsert = publish(ROOT, {
      method: 'child-work.updated',
      delta: { kind: 'upsert', item },
    });
    expect(work.readForThread(child)?.runningChildWork).toMatchObject({
      count: 1,
      producers: ['engine-subagent'],
      oldestStartedAt: item.startedAt,
    });
    expect(work.streamBinding(upsert)?.activity?.runningChildWork?.count).toBe(
      1,
    );
    const noMatrix = new ConversationTurnActivityProjection({
      eventStore: store,
      readTurnProgress: () => undefined,
      readRunningChildWork: (threadId) => {
        const view = childWork.read(threadId, 'station');
        return view?.observability === 'reported' ? view.running : [];
      },
      logger,
    });
    extraProjections.push(noMatrix);
    expect(noMatrix.readConversation(ROOT).runningChildWork).toBeUndefined();
    const primed = new ConversationTurnActivityProjection({
      eventStore: store,
      readTurnProgress: () => undefined,
      readRunningChildWork: (threadId) => {
        const view = childWork.read(threadId, 'claude');
        return view?.observability === 'reported' ? view.running : [];
      },
      logger,
    });
    extraProjections.push(primed);
    primed.primeThreads(
      store.listSessionProjectionEventsForThreads([ROOT, child]),
    );
    expect(primed.readConversation(ROOT).runningChildWork?.count).toBe(1);
    const settle = publish(ROOT, {
      method: 'child-work.updated',
      delta: {
        kind: 'settle',
        producer: 'engine-subagent',
        reporterThreadId: ROOT,
        childId: 'task-1',
        status: 'completed',
      },
    });
    expect(
      work.streamBinding(settle)?.activity?.runningChildWork,
    ).toBeUndefined();
    const snapshot = publish(ROOT, {
      method: 'child-work.updated',
      delta: {
        kind: 'snapshot',
        reporterThreadId: ROOT,
        producer: 'engine-subagent',
        running: [{ ...item, childId: 'task-2' }],
      },
    });
    expect(
      work.streamBinding(snapshot)?.activity?.runningChildWork?.count,
    ).toBe(1);
    publish(ROOT, {
      method: 'child-work.updated',
      delta: {
        kind: 'snapshot',
        reporterThreadId: ROOT,
        producer: 'engine-subagent',
        running: [],
      },
    });
    expect(work.readConversation(ROOT).runningChildWork).toBeUndefined();
    const legacy = publish(ROOT, {
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'task/registry',
      payload: { active: [{ taskId: 'legacy-1' }] },
    });
    expect(work.streamBinding(legacy)).toBeDefined();
    publish(ROOT, {
      method: 'child-work.updated',
      delta: { kind: 'upsert', item: { ...item, childId: 'task-3' } },
    });
    publish(ROOT, { method: 'session.exited', sessionId: ROOT });
    expect(work.readConversation(ROOT).runningChildWork).toBeUndefined();
    const none = childWork.read(child, 'station');
    expect(none?.observability).toBe('not-reported');
  });

  test('a pending Claude follow-up carries activity immediately and expires after five seconds', () => {
    vi.useFakeTimers();
    try {
      const publishProjectionChange = vi.fn();
      const pending = new ConversationTurnActivityProjection({
        eventStore: store,
        readTurnProgress: () => undefined,
        readRunningChildWork: () => [],
        publishProjectionChange,
        logger,
        now: () => Date.now(),
      });
      extraProjections.push(pending);
      pending.readConversation(ROOT);
      const fact = append(ROOT, {
        method: 'extension.notification',
        namespace: 'claude-code',
        type: 'provider/follow-up-pending',
        payload: { pending: true },
      });
      expect(
        pending.streamBinding(fact)?.activity?.runningChildWork,
      ).toMatchObject({
        count: 0,
        followUpPending: true,
      });
      vi.advanceTimersByTime(5_000);
      expect(pending.readConversation(ROOT).runningChildWork).toBeUndefined();
      expect(publishProjectionChange).toHaveBeenCalledWith(ROOT);
    } finally {
      vi.useRealTimers();
    }
  });

  test('stream frames: activity frames always carry it; coalesced frames at most once a second per child, the same answer for every subscriber', () => {
    let now = 1_000_000;
    const timed = new ConversationTurnActivityProjection({
      eventStore: store,
      readTurnProgress: () => undefined,
      readRunningChildWork: () => [],
      logger,
      now: () => now,
    });
    extraProjections.push(timed);
    // Seed before the events so they fold live.
    timed.readForThread(ROOT);
    const started = append(ROOT, { method: 'turn.started', turnId: 'turn-f' });
    const subscribers = 3;
    const bind = (built: CanonicalRuntimeEvent) =>
      Array.from({ length: subscribers }, () =>
        timed.streamBinding({ threadId: built.threadId, method: built.method }),
      );
    for (const binding of bind(started))
      expect(binding?.activity?.openTurn?.turnId).toBe('turn-f');

    const delta = () =>
      append(ROOT, {
        method: 'content.text-delta',
        turnId: 'turn-f',
        itemId: 'item',
        delta: 'x',
      });
    const first = bind(delta());
    expect(first.every((binding) => binding?.activity)).toBe(true);
    now += 400;
    expect(bind(delta()).every((binding) => binding === undefined)).toBe(true);
    now += 700;
    const third = bind(delta());
    expect(third.every((binding) => binding?.activity)).toBe(true);
    expect(third[0]?.activity?.asOfSequence).toBe(store.headGlobalSequence());
  });

  test('warm frames cost no store reads, however many subscribers and deltas', () => {
    append(ROOT, { method: 'turn.started', turnId: 'turn-g' });
    projection.readForThread(ROOT);
    const reads = [
      vi.spyOn(store, 'conversationForSession'),
      vi.spyOn(store, 'conversationSessions'),
      vi.spyOn(store, 'listSessionProjectionEvents'),
      vi.spyOn(store, 'readTurnActivitySeed'),
    ];
    const deltas: CanonicalRuntimeEvent[] = [];
    for (let index = 0; index < 1_000; index += 1)
      deltas.push(
        event(ROOT, {
          method: 'content.text-delta',
          turnId: 'turn-g',
          itemId: 'item',
          delta: 'x',
        }),
      );
    for (const built of deltas) {
      store.appendEvent(built);
      for (let subscriber = 0; subscriber < 3; subscriber += 1)
        projection.streamBinding({
          threadId: built.threadId,
          method: built.method,
        });
    }
    for (const read of reads) expect(read).not.toHaveBeenCalled();
  });

  test('a call left open when its turn closes does not show running in the next turn', () => {
    projection.readForThread(ROOT);
    append(ROOT, { method: 'turn.started', turnId: 'turn-1' });
    append(ROOT, {
      method: 'tool.started',
      itemId: 'grep-x',
      toolCallId: 'grep-x',
      toolName: 'Grep',
    });
    append(ROOT, { method: 'turn.completed', turnId: 'turn-1' });
    append(ROOT, { method: 'turn.started', turnId: 'turn-2' });
    const live = projection.readForThread(ROOT);
    expect(live?.openTurn?.turnId).toBe('turn-2');
    expect(live?.runningTools).toBeUndefined();
    expect(freshProjection().readForThread(ROOT)).toEqual(live);
  });

  test('the watchdog silence marker passes through only for the matching open turn', () => {
    const silence = { windowMs: 1000, detectedAt: '2026-09-22T10:00:00.000Z' };
    let progressTurn = 'turn-s';
    const withProgress = new ConversationTurnActivityProjection({
      eventStore: store,
      readTurnProgress: () =>
        ({ turnId: progressTurn, progressSilence: silence }) as never,
      readRunningChildWork: () => [],
      logger,
    });
    extraProjections.push(withProgress);
    append(ROOT, { method: 'turn.started', turnId: 'turn-s' });
    expect(withProgress.readForThread(ROOT)?.progressSilence).toEqual(silence);
    progressTurn = 'other-turn';
    expect(withProgress.readForThread(ROOT)?.progressSilence).toBeUndefined();
    progressTurn = 'turn-s';
    append(ROOT, { method: 'turn.completed', turnId: 'turn-s' });
    expect(withProgress.readForThread(ROOT)?.progressSilence).toBeUndefined();
  });

  test('a tool.started frame inside a coalescing window still carries the running tool', () => {
    const timed = new ConversationTurnActivityProjection({
      eventStore: store,
      readTurnProgress: () => undefined,
      logger,
      now: () => 5_000_000,
      readRunningChildWork: () => [],
    });
    extraProjections.push(timed);
    timed.readForThread(ROOT);
    append(ROOT, { method: 'turn.started', turnId: 'turn-t' });
    const delta = append(ROOT, {
      method: 'content.text-delta',
      turnId: 'turn-t',
      itemId: 'i',
      delta: 'x',
    });
    expect(timed.streamBinding(delta)?.activity).toBeDefined();
    const tool = append(ROOT, {
      method: 'tool.started',
      turnId: 'turn-t',
      itemId: 'c',
      toolCallId: 'c',
      toolName: 'Bash',
    });
    expect(timed.streamBinding(tool)?.activity?.runningTools).toEqual([
      expect.objectContaining({ callId: 'c', name: 'Bash' }),
    ]);
  });

  test('a child reserved after the conversation was first read is folded in (lineage invalidation)', () => {
    expect(projection.readForThread(ROOT)?.openTurn).toBeUndefined();
    store.reserveNextConversationSession({
      conversationId: ROOT,
      predecessorSessionId: ROOT,
      proposedSessionId: CHILD_1,
      createdAt: at(),
    });
    session(CHILD_1);
    append(CHILD_1, { method: 'turn.started', turnId: 'child-turn' });
    expect(projection.readForThread(ROOT)?.openTurn).toMatchObject({
      turnId: 'child-turn',
      threadId: CHILD_1,
    });
    expect(projection.currentSessionId(ROOT)).toBe(CHILD_1);
  });

  test('with a stuck open turn on the root and an open current child, the CURRENT child is reported even when the stuck turn started later', () => {
    store.reserveNextConversationSession({
      conversationId: ROOT,
      predecessorSessionId: ROOT,
      proposedSessionId: CHILD_1,
      createdAt: at(),
    });
    session(CHILD_1);
    append(CHILD_1, { method: 'turn.started', turnId: 'child-open' });
    // A later-started open turn on the retired root: "latest wins" would pick
    // it; the current-child rule must not.
    append(ROOT, { method: 'turn.started', turnId: 'root-stuck' });
    expect(projection.readForThread(ROOT)?.openTurn).toMatchObject({
      turnId: 'child-open',
      threadId: CHILD_1,
    });
    expect(freshProjection().readForThread(CHILD_1)?.openTurn).toMatchObject({
      turnId: 'child-open',
      threadId: CHILD_1,
    });
  });
});
