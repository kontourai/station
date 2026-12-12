import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { EventStore, type PersistedRuntimeEvent } from '../event-store.js';

describe('EventStore high-cardinality batched projection', () => {
  let dir: string;
  let store: EventStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'event-store-batched-projection-'));
    store = new EventStore(join(dir, 'orchestration.sqlite'));
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function seedProjectionThread(
    threadId: string,
    earlier: readonly string[] = [],
  ): void {
    const base = '2026-08-20T00:00:00.000Z';
    // Commit the thread's input together, as the native fork writer does.
    store.appendEvent(
      {
        eventId: `${threadId}-turn2-started`,
        provider: 'claude',
        threadId,
        turnId: 'turn-2',
        createdAt: base,
        method: 'turn.started',
        prompt: `follow-up for ${threadId}`,
      },
      [],
      () => {
        // coCommit runs before the outer event. Write earlier sessions in
        // order within this transaction, keeping every real writer call.
        for (const id of earlier) seedProjectionThread(id);
        store.upsertSession({
          provider: 'claude',
          threadId,
          status: 'ready',
          createdAt: base,
          updatedAt: base,
        });
        store.appendEvent({
          eventId: `${threadId}-started`,
          provider: 'claude',
          threadId,
          createdAt: base,
          method: 'session.started',
          sessionId: threadId,
          metadata: { agentSlug: 'claude', userId: 'owner-user' },
        });
        store.appendEvent({
          eventId: `${threadId}-configured`,
          provider: 'claude',
          threadId,
          createdAt: base,
          method: 'session.configured',
          sessionId: threadId,
          model: 'claude-sonnet-4-5',
        });
        store.appendEvent({
          eventId: `${threadId}-flow-attached`,
          provider: 'claude',
          threadId,
          createdAt: base,
          method: 'flow.run-attached',
          runId: `run-${threadId}`,
        } as any);
        store.appendEvent({
          eventId: `${threadId}-turn1-started`,
          provider: 'claude',
          threadId,
          turnId: 'turn-1',
          createdAt: base,
          method: 'turn.started',
          prompt: `prompt for ${threadId}`,
        });
        store.appendEvent({
          eventId: `${threadId}-turn1-completed`,
          provider: 'claude',
          threadId,
          turnId: 'turn-1',
          createdAt: base,
          method: 'turn.completed',
          finishReason: 'stop',
        } as any);
        store.appendEvent({
          eventId: `${threadId}-request-opened`,
          provider: 'claude',
          threadId,
          turnId: 'turn-1',
          createdAt: base,
          method: 'request.opened',
          requestId: `${threadId}-req-1`,
          kind: 'approval',
        } as any);
      },
    );
  }

  function withoutObservedAt(
    events: readonly PersistedRuntimeEvent[],
  ): unknown[] {
    return events.map(({ observedAt: _observedAt, ...rest }) => rest);
  }

  // archive#4466 review remediation: id/thread/pair lists are chunked at 500.
  // The complete seed, batched read, and comparisons retain the original 10s
  // product-law bound; isolation moves no setup into a wider hook allowance.
  test('a population crossing the 500-id chunk boundary is folded completely and correctly', () => {
    const totalThreads = 1200;
    const threadIds = Array.from(
      { length: totalThreads },
      (_, index) => `batch-equiv-chunk-${index}`,
    );
    // Amortize disk commits without moving setup outside the test budget.
    const batchSize = 100;
    for (let i = 0; i < threadIds.length; i += batchSize) {
      const batch = threadIds.slice(i, i + batchSize);
      seedProjectionThread(batch.pop()!, batch);
    }

    const batched = store.listSessionProjectionEventsForThreads(threadIds);
    expect(batched.size).toBe(totalThreads);
    // Comparing two reads alone would also agree on a missing seed.
    for (const id of threadIds) {
      const events = batched.get(id);
      expect(
        events?.some((event) => event.id === `${id}-turn1-started`),
        id,
      ).toBe(true);
      expect(
        events?.some((event) => event.id === `${id}-turn2-started`),
        id,
      ).toBe(true);
    }
    for (const index of [0, 1, 250, 499, 500, 501, 750, 999, 1199]) {
      const threadId = threadIds[index]!;
      const events = batched.get(threadId);
      expect(events, threadId).toBeDefined();
      expect(withoutObservedAt(events!), threadId).toEqual(
        withoutObservedAt(store.listSessionProjectionEvents(threadId)),
      );
    }
  }, 10_000);
});
