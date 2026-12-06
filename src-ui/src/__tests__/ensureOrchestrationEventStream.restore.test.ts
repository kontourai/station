/** @vitest-environment jsdom */
import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import {
  createStationHomeBackup,
  restoreStationHomeBackup,
} from '../../../packages/shared/src/station-home-archive.js';
import { ensureStationHomeSchemaSync } from '../../../packages/shared/src/station-home-schema.js';
import { trackTempDirs } from '../../../src-server/__test-utils__/temp-dirs.js';
import { EventStore } from '../../../src-server/services/orchestration/event-store.js';
import {
  buildOrchestrationSessionSummary,
  eventSequencesOf,
} from '../../../src-server/services/orchestration/orchestration-session-state.js';
import { stationHomeRecoveryId } from '../../../src-server/services/orchestration/stream-epoch-recovery.js';
import { TaskRow } from '../components/chat-dock/backgroundTaskRows';
import { backgroundTasksStore } from '../contexts/background-tasks-store';
import { ensureOrchestrationEventStream } from '../hooks/orchestration/ensureOrchestrationEventStream';

/**
 * The production SDK reconnect and snapshot handlers against a real SQLite
 * event store. A delegate finishes turn A at the output limit, a backup is
 * taken, turn B finishes whole, and the client sees both. Then either the
 * home is restored from the backup (the store rolls back to A and keeps its
 * stored identity), or a different store takes over. The reconnecting client
 * must end on what the store now says: A, Cut off.
 */
const THREAD = 'task:restore-delegate';
const PARENT = 'chat:restore-delegate';
const AT = '2026-11-30T15:00:00.000Z';
const makeTempDir = trackTempDirs();

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function chip(entry: unknown): string {
  const client = new QueryClient();
  try {
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(TaskRow, {
          entry: entry as never,
          outcomeChip: (entry as { state: never }).state,
          elapsedMs: undefined,
          onOpenTranscript: () => {},
        }),
      ),
    );
  } finally {
    client.clear();
  }
}

function fact(method: string, fields: Record<string, unknown>) {
  return {
    eventId: `restore-${method}-${fields.turnId ?? 'session'}`,
    threadId: THREAD,
    provider: 'claude',
    createdAt: AT,
    method,
    ...fields,
  } as unknown as CanonicalRuntimeEvent;
}

function fixture(path: 'snapshot' | 'caught-up' | 'restore') {
  vi.stubGlobal(
    'Uint8Array',
    Object.getPrototypeOf(Buffer.prototype).constructor,
  );
  const root = makeTempDir('station-restore-stream-');
  const home = join(root, 'home');
  ensureStationHomeSchemaSync(home);
  const dbPath = join(home, 'data', 'orchestration.sqlite');
  const openStore = () => {
    const opened = new EventStore(dbPath);
    opened.bindStreamRecoveryId(stationHomeRecoveryId(home));
    return opened;
  };
  let db = openStore();
  const storedBefore = db.streamEpoch();
  const replacement = new EventStore(':memory:');
  const a = [
    fact('session.started', {
      sessionId: THREAD,
      initialState: 'created',
      metadata: { taskId: THREAD, parentTaskId: PARENT },
    }),
    fact('turn.started', { turnId: 'a', invocationId: 'inv-a', prompt: 'A' }),
    fact('turn.completed', {
      turnId: 'a',
      invocationId: 'inv-a',
      finishReason: 'max-tokens',
    }),
  ];
  const b = [
    fact('turn.started', { turnId: 'b', invocationId: 'inv-b', prompt: 'B' }),
    fact('turn.completed', {
      turnId: 'b',
      invocationId: 'inv-b',
      finishReason: 'stop',
    }),
  ];
  const snapshot = (store: EventStore) => {
    const rows =
      store.listSessionProjectionEventsForThreads([THREAD]).get(THREAD) ?? [];
    const summary = buildOrchestrationSessionSummary({
      persisted: {
        provider: 'claude',
        threadId: THREAD,
        status: 'ready',
        createdAt: AT,
        updatedAt: AT,
      },
      answerability: {
        threadAttachment: 'detached',
        providerRegistered: true,
        observedBy: 'test',
        observedAt: AT,
      },
      events: rows.map(({ payload }) => payload),
      eventSequences: eventSequencesOf(rows),
    });
    return { epoch: store.eventStreamEpoch(), sessions: [summary] };
  };
  try {
    for (const event of a) {
      db.appendEvent(event);
      replacement.appendEvent(event);
    }
    const old = snapshot(db);
    const oldHead = db.headGlobalSequence();
    let backupDir: string | undefined;
    if (path === 'restore') {
      db.close();
      backupDir = createStationHomeBackup({
        homeDir: home,
        outputDir: join(root, 'backup'),
      }).backupDir;
      db = openStore();
    }
    for (const event of b) db.appendEvent(event);
    const live = b.map((event) => ({
      event,
      id: db.readGlobalSequence(event.eventId)!,
    }));
    if (path === 'caught-up') {
      for (let n = oldHead; n < live.at(-1)!.id; n++) {
        const unrelated = `task:restore-unrelated-${n}`;
        replacement.appendEvent(
          fact('session.started', {
            eventId: unrelated,
            threadId: unrelated,
            sessionId: unrelated,
            initialState: 'created',
          }),
        );
      }
    }
    if (backupDir) {
      db.close();
      restoreStationHomeBackup({ homeDir: home, backupDir, confirm: true });
      db = openStore();
      // The restored database keeps its stored identity and its old head ...
      expect(db.streamEpoch()).toBe(storedBefore);
      expect(db.headGlobalSequence()).toBe(oldHead);
    }
    const target = path === 'restore' ? db : replacement;
    return {
      old,
      restored: snapshot(target),
      oldHead,
      head: target.headGlobalSequence(),
      live,
    };
  } finally {
    db.close();
    replacement.close();
  }
}

function transport(origin: string) {
  const requests: {
    headers: Headers;
    controller: ReadableStreamDefaultController<Uint8Array>;
  }[] = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            requests.push({ headers: new Headers(init?.headers), controller });
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    }),
  );
  const release = ensureOrchestrationEventStream(
    origin,
    undefined,
    undefined,
    false,
    false,
  );
  return {
    release,
    requests,
    close: (index: number) => requests[index]!.controller.close(),
    send(index: number, event: string, data: object, id: number) {
      const frame = [
        `id: ${id}`,
        `event: orchestration:${event}`,
        `data: ${JSON.stringify(data)}`,
        '',
        '',
      ].join('\n');
      requests[index]!.controller.enqueue(new TextEncoder().encode(frame));
    },
    card: () => backgroundTasksStore.getSnapshot(origin).entries[THREAD],
  };
}

test.each(['snapshot', 'caught-up', 'restore'] as const)(
  'a reconnecting client follows the stream epoch: %s',
  async (path) => {
    const origin = `https://restore-stream-${path}.example.test`;
    const f = fixture(path);
    const t = transport(origin);
    try {
      await vi.advanceTimersByTimeAsync(0);
      t.send(0, 'snapshot', f.old, f.oldHead);
      t.send(0, 'caughtUp', { epoch: f.old.epoch }, f.oldHead);
      for (const live of f.live)
        t.send(0, 'event', { event: live.event }, live.id);
      await vi.advanceTimersByTimeAsync(0);
      const cursor = f.live.at(-1)!.id;
      expect(t.card()).toMatchObject({
        state: 'completed',
        turnId: 'b',
        sequence: cursor,
      });
      expect(t.card()?.cutOff).toBeUndefined();
      expect(chip(t.card())).toContain('>Run finished<');
      // The restored store rolled back to head 3 but the client holds cursor 5.
      if (path === 'restore') {
        expect(f.head).toBeLessThan(cursor);
        // Same stored identity, different stream epoch: a supported restore.
        expect(f.restored.epoch).not.toBe(f.old.epoch);
      }
      t.close(0);
      await vi.advanceTimersByTimeAsync(2_100);
      expect(t.requests).toHaveLength(2);
      expect(t.requests[1]!.headers.get('Last-Event-ID')).toBe(String(cursor));
      if (path === 'caught-up') {
        // A different store has reached the old cursor through unrelated
        // writes: its replay can be empty, and its marker names the new epoch.
        expect(f.head).toBeGreaterThanOrEqual(cursor);
        t.send(1, 'caughtUp', f.restored, f.head);
        await vi.advanceTimersByTimeAsync(0);
        expect(t.requests).toHaveLength(3);
        expect(t.requests[2]!.headers.has('Last-Event-ID')).toBe(false);
        expect(t.requests[2]!.headers.get('X-Station-Stream-Epoch')).toBe(
          f.restored.epoch,
        );
        expect(t.card()).not.toHaveProperty('sequence');
        t.send(2, 'snapshot', f.restored, f.head);
      } else {
        t.send(1, 'snapshot', f.restored, f.head);
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(t.card()).toMatchObject({
        state: 'completed',
        turnId: 'a',
        cutOff: true,
        sequence: f.oldHead,
      });
      expect(t.card()?.sequenceEpoch).toBe(f.restored.epoch);
      expect(chip(t.card())).toContain('>Cut off<');
    } finally {
      t.release();
    }
  },
);
