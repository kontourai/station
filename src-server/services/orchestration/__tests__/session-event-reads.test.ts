import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EventStore } from '../event-store.js';
import { SessionEventReads } from '../session-event-reads.js';

const directories: string[] = [];

function createStore(): EventStore {
  const directory = mkdtempSync(join(tmpdir(), 'session-event-reads-'));
  directories.push(directory);
  return new EventStore(join(directory, 'orchestration.sqlite'));
}

function readsFor(
  store: EventStore,
  rootId: string,
  readSession?: (threadId: string) => Promise<any>,
  overrides: Partial<ConstructorParameters<typeof SessionEventReads>[0]> = {},
): SessionEventReads {
  return new SessionEventReads({
    eventStore: store,
    logger: { warn() {} },
    listSessions: async () => [],
    hydratePersistedTenantContexts() {},
    loadedSessionForThread: () => undefined,
    canReadSession: () => true,
    canUserReadSession: () => true,
    readTurnProgress: () => undefined,
    observeAnswerability: () => ({ state: 'unobserved' }) as never,
    readSession:
      readSession ??
      (async (threadId) =>
        threadId === rootId
          ? ({ session: { threadId: rootId }, events: [] } as never)
          : null),
    ...overrides,
  });
}

function seedRoot(store: EventStore, rootId: string): void {
  store.upsertSession({
    provider: 'claude',
    threadId: rootId,
    status: 'closed',
    createdAt: '2026-08-25T00:00:00.000Z',
    updatedAt: '2026-08-25T00:00:00.000Z',
  });
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('SessionEventReads conversation boundary hydration', () => {
  test('abort stops lineage authorization between awaited Session reads', async () => {
    const store = createStore();
    const rootId = 'event-reads-abort';
    const childId = `${rootId}:child`;
    const controller = new AbortController();
    const readSession = vi.fn(async (threadId: string) => {
      controller.abort();
      return { session: { threadId }, events: [] };
    });
    try {
      seedRoot(store, rootId);
      store.reserveConversationHandoff({
        conversationId: rootId,
        predecessorSessionId: rootId,
        sessionId: childId,
        idempotencyKey: 'abort-key',
        targetAgentId: 'claude' as never,
        targetEnvironmentId: '11111111-1111-4111-8111-111111111111' as never,
        messageDigest: 'abort-digest',
        createdAt: '2026-08-25T00:01:00.000Z',
      });
      await expect(
        readsFor(store, rootId, readSession).readConversationEventWindow(
          rootId,
          {
            authority: INTERNAL_SESSION_READ_SCOPE,
            turnLimit: 10,
            signal: controller.signal,
          },
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(readSession).toHaveBeenCalledTimes(1);
    } finally {
      store.close();
    }
  });
  test.each([
    ['reserved', undefined],
    ['failed', 'failed'],
    ['indeterminate', 'indeterminate'],
  ] as const)(
    'folds an exact %s unmaterialized boundary child through its predecessor',
    async (_label, transition) => {
      const store = createStore();
      const rootId = `event-reads-${_label}`;
      const childId = `${rootId}:child`;
      try {
        seedRoot(store, rootId);
        store.reserveConversationContextBoundary({
          boundaryId: `boundary-${_label}`,
          conversationId: rootId,
          predecessorSessionId: rootId,
          successorSessionId: childId,
          idempotencyKey: `key-${_label}`,
          policy: 'empty-next-cold-start',
          status: 'reserved',
          actorId: 'owner-user',
          createdAt: '2026-08-25T00:01:00.000Z',
        });
        if (transition) {
          store.claimConversationContextBoundaryColdStart(
            `boundary-${_label}`,
            `start-${_label}`,
            '2026-08-25T00:02:00.000Z',
          );
          if (transition === 'failed') {
            store.releaseConversationContextBoundaryFailedClaim(
              `boundary-${_label}`,
              '2026-08-25T00:03:00.000Z',
            );
          } else {
            store.markConversationContextBoundaryIndeterminate(
              `boundary-${_label}`,
              '2026-08-25T00:03:00.000Z',
            );
          }
        }

        await expect(
          readsFor(store, rootId).readConversationEventWindow(rootId, {
            authority: INTERNAL_SESSION_READ_SCOPE,
            turnLimit: 10,
          }),
        ).resolves.toMatchObject({
          conversationId: rootId,
          currentSessionId: childId,
          session: { threadId: rootId },
        });
      } finally {
        store.close();
      }
    },
  );

  test('folds an exact unmaterialized handoff child through its predecessor', async () => {
    const store = createStore();
    const rootId = 'event-reads-handoff';
    const childId = `${rootId}:child`;
    try {
      seedRoot(store, rootId);
      store.reserveConversationHandoff({
        conversationId: rootId,
        predecessorSessionId: rootId,
        sessionId: childId,
        idempotencyKey: 'handoff-key',
        targetAgentId: 'codex',
        targetExecutionAgentId: 'claude',
        targetEnvironmentId: 'environment-a',
        messageDigest: 'message-a',
        createdAt: '2026-08-25T00:01:00.000Z',
      });

      const snapshot = await readsFor(
        store,
        rootId,
      ).readConversationEventWindow(rootId, {
        authority: INTERNAL_SESSION_READ_SCOPE,
        turnLimit: 10,
      });
      expect(snapshot).toMatchObject({
        currentSessionId: childId,
        session: { threadId: rootId },
        handoffs: [
          expect.objectContaining({ targetExecutionAgentId: 'claude' }),
        ],
      });
      expect(snapshot?.handoffs[0]).not.toHaveProperty('targetProvider');
      expect(snapshot?.handoffs[0]).not.toHaveProperty(
        'expectedDefinitionFingerprint',
      );
    } finally {
      store.close();
    }
  });

  test.each(['boundary', 'handoff'] as const)(
    'fails closed for a %s child that is materialized but denied by readSession',
    async (kind) => {
      const store = createStore();
      const rootId = `event-reads-denied-${kind}`;
      const childId = `${rootId}:child`;
      try {
        seedRoot(store, rootId);
        if (kind === 'boundary') {
          store.reserveConversationContextBoundary({
            boundaryId: `${kind}-denied`,
            conversationId: rootId,
            predecessorSessionId: rootId,
            successorSessionId: childId,
            idempotencyKey: `${kind}-denied`,
            policy: 'empty-next-cold-start',
            status: 'reserved',
            actorId: 'owner-user',
            createdAt: '2026-08-25T00:01:00.000Z',
          });
        } else {
          store.reserveConversationHandoff({
            conversationId: rootId,
            predecessorSessionId: rootId,
            sessionId: childId,
            idempotencyKey: `${kind}-denied`,
            targetAgentId: 'codex',
            targetEnvironmentId: 'environment-a',
            messageDigest: 'message-a',
            createdAt: '2026-08-25T00:01:00.000Z',
          });
        }
        // The read dependency represents a foreign owner/tenant and returns
        // null. The durable materialization must prevent predecessor folding.
        store.upsertSession({
          provider: 'claude',
          threadId: childId,
          status: 'closed',
          createdAt: '2026-08-25T00:02:00.000Z',
          updatedAt: '2026-08-25T00:02:00.000Z',
        });

        await expect(
          readsFor(store, rootId).readConversationEventWindow(rootId, {
            authority: INTERNAL_SESSION_READ_SCOPE,
            turnLimit: 10,
          }),
        ).resolves.toBeNull();
      } finally {
        store.close();
      }
    },
  );

  test.each(['event', 'loaded', 'stored', 'middle gap'])(
    'a plain reservation cannot substitute its predecessor for a child with %s evidence',
    async (kind) => {
      const store = createStore();
      const rootId = 'conversation:history';
      const childId = `${rootId}:session:${crypto.randomUUID()}`;
      try {
        seedRoot(store, rootId);
        const createdAt = '2026-08-25T00:01:00.000Z';
        store.reserveNextConversationSession({
          conversationId: rootId,
          predecessorSessionId: rootId,
          proposedSessionId: childId,
          createdAt,
        });
        const options = {
          authority: INTERNAL_SESSION_READ_SCOPE,
          turnLimit: 10,
        };
        expect(
          await readsFor(store, rootId).readConversationEventWindow(
            rootId,
            options,
          ),
        ).toMatchObject({ currentSessionId: rootId });
        if (kind === 'stored') seedRoot(store, childId);
        if (kind === 'event')
          store.appendEvent({
            eventId: 'failure',
            threadId: childId,
            provider: 'acp',
            method: 'runtime.error',
            severity: 'error',
            message: 'child message',
            createdAt,
          });
        if (kind === 'middle gap')
          store.reserveNextConversationSession({
            conversationId: rootId,
            predecessorSessionId: childId,
            proposedSessionId: `${rootId}:session:${crypto.randomUUID()}`,
            createdAt,
          });
        const reads = readsFor(store, rootId, undefined, {
          loadedSessionForThread: (id) =>
            kind === 'loaded' && id === childId
              ? ({ threadId: id } as never)
              : undefined,
        });
        expect(
          await reads.readConversationEventWindow(rootId, options),
        ).toBeNull();
      } finally {
        store.close();
      }
    },
  );

  test('fails closed for a latest unmaterialized child without exact active lineage evidence', async () => {
    const store = createStore();
    const rootId = 'event-reads-unrelated';
    try {
      seedRoot(store, rootId);
      store.reserveNextConversationSession({
        conversationId: rootId,
        predecessorSessionId: rootId,
        proposedSessionId: `${rootId}:missing`,
        createdAt: '2026-08-25T00:01:00.000Z',
      });

      await expect(
        readsFor(store, rootId).readConversationEventWindow(rootId, {
          authority: INTERNAL_SESSION_READ_SCOPE,
          turnLimit: 10,
        }),
      ).resolves.toBeNull();
    } finally {
      store.close();
    }
  });
});

describe('SessionEventReads bounded archive caller', () => {
  test.each([false, true])(
    'discovers only an unknown target (unknown=%s)',
    async (unknown) => {
      const store = createStore();
      const id = 'archive-target';
      const inventory = vi.fn(async () => {
        seedRoot(store, id);
        return [];
      });
      const hydrate = vi.fn();
      try {
        if (!unknown) seedRoot(store, id);
        const reads = readsFor(store, id, undefined, {
          listSessions: inventory,
          hydratePersistedTenantContexts: hydrate,
        });
        const options = {
          afterSequence: 0,
          limit: 100,
          authority: INTERNAL_SESSION_READ_SCOPE,
        };
        expect(await reads.readSessionEventPage(id, options)).toMatchObject({
          session: { threadId: id },
          events: [],
        });
        expect(await reads.readSessionEventPage(id, options)).not.toBeNull();
        expect(inventory).toHaveBeenCalledTimes(unknown ? 1 : 0);
        expect(
          hydrate.mock.calls.every(
            ([sessions]) =>
              sessions.length === 1 && sessions[0].threadId === id,
          ),
        ).toBe(true);
      } finally {
        store.close();
      }
    },
  );
  test('denied archive never reads its event projection or payload', async () => {
    const store = createStore();
    try {
      seedRoot(store, 'private');
      const projection = vi.spyOn(store, 'listSessionProjectionEvents');
      const page = vi.spyOn(store, 'listEventPage');
      const result = await readsFor(store, 'private', undefined, {
        canReadSession: () => false,
      }).readSessionEventPage('private', {
        afterSequence: 0,
        limit: 100,
        authority: INTERNAL_SESSION_READ_SCOPE,
      });
      expect(result).toBeNull();
      expect(projection).not.toHaveBeenCalled();
      expect(page).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });
});

describe('SessionEventReads session window sequence space', () => {
  // Two threads interleaved, so a thread's own ordinal (1, 2, 3, …) and the
  // global stream sequence (1, 3, 5, …) diverge. The window's `watermark` is
  // the thread-filtered GLOBAL head; its events must be numbered in that same
  // space, or a reader stitching live SSE frames (global ids) past the
  // watermark orders the page wrongly.
  function seedInterleaved(store: EventStore, a: string, b: string) {
    seedRoot(store, a);
    seedRoot(store, b);
    const globals: number[] = [];
    for (let index = 0; index < 6; index++) {
      for (const threadId of [a, b]) {
        const event =
          index === 0
            ? {
                method: 'turn.started' as const,
                turnId: `${threadId}-turn`,
                prompt: 'go',
              }
            : {
                method: 'content.text-delta' as const,
                turnId: `${threadId}-turn`,
                itemId: 'text',
                delta: `${threadId}-${index} `,
              };
        store.appendEvent({
          eventId: `${threadId}-${index}`,
          provider: 'claude',
          threadId,
          createdAt: `2026-09-29T00:00:0${index}.000Z`,
          ...event,
        } as never);
        if (threadId === a) globals.push(store.headGlobalSequence());
      }
    }
    return globals;
  }

  test.each([
    ['newest', { direction: 'newest' as const }],
    ['oldest-first', {}],
  ])(
    'a no-lineage session window (%s) numbers its events in the watermark’s global space',
    async (_label, direction) => {
      const store = createStore();
      const a = `window-space-a-${_label}`;
      const b = `window-space-b-${_label}`;
      try {
        const globals = seedInterleaved(store, a, b);
        const reads = readsFor(store, a);
        const session = await reads.readSessionEventWindow(a, {
          authority: INTERNAL_SESSION_READ_SCOPE,
          turnLimit: 10,
          ...direction,
        });
        expect(session).not.toBeNull();
        const sequences = session!.events.map((item) => item.sequence);
        // Per-thread ordinals would be [1..6]; these are the global ones.
        expect(sequences).toEqual(globals);
        expect(Math.max(...sequences)).toBe(session!.watermark);

        // The conversation reader's legacy (no-lineage) branch serves the
        // same page, so it is in the same space too.
        const conversation = await reads.readConversationEventWindow(a, {
          authority: INTERNAL_SESSION_READ_SCOPE,
          turnLimit: 10,
          ...direction,
        });
        expect(conversation?.events.map((item) => item.sequence)).toEqual(
          globals,
        );
        expect(conversation?.watermark).toBe(session!.watermark);
      } finally {
        store.close();
      }
    },
  );

  test('seeks the selected turns in sequence order across a capped recovery window', async () => {
    const store = createStore();
    const threadId = 'turn-range';
    const base = {
      threadId,
      provider: 'claude' as const,
      createdAt: '2026-09-29T00:00:00.000Z',
    };
    const start = (eventId: string, turnId: string) =>
      store.appendEvent({
        ...base,
        eventId,
        turnId,
        method: 'turn.started',
        prompt: 'go',
      });
    const delta = (eventId: string, turnId: string) =>
      store.appendEvent({
        ...base,
        eventId,
        turnId,
        method: 'content.text-delta',
        itemId: 'reply',
        delta: eventId,
      });
    try {
      seedRoot(store, threadId);
      // Tied starts select z, z, y. The first y event predates both turns.
      start('older', 'a');
      delta('early', 'y');
      start('first', 'z');
      delta('no-start', 'x');
      start('second', 'y');
      start('repeat', 'z');
      const chunks = Array.from({ length: 150 }, (_, i) => `chunk-${i}`);
      for (const id of chunks) delta(id, 'z');
      delta('late', 'y');
      delta('unselected', 'a');

      const reads = readsFor(store, threadId);
      const read = (cursor?: string) =>
        reads.readSessionEventWindow(threadId, {
          authority: INTERNAL_SESSION_READ_SCOPE,
          turnLimit: 3,
          cursor,
        });
      const db = (store as unknown as { db: DatabaseSync }).db;
      const prepare = vi.spyOn(db, 'prepare');
      const first = await read();
      const sql = prepare.mock.calls.find(([query]) =>
        query.includes('FROM orchestration_events marker'),
      )?.[0];
      prepare.mockRestore();
      expect(sql).toBeDefined();
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((row) => row.detail)
        .join(' ');
      expect(plan).toContain('idx_events_thread_turn_sequence');
      expect(plan).toContain(
        'idx_events_thread (thread_id=? AND sequence>? AND sequence<?)',
      );
      expect(plan).not.toContain('TEMP B-TREE FOR ORDER BY');

      expect(first?.events).toHaveLength(150);
      expect(first?.nextCursor).toBeDefined();
      const rest = await read(first!.nextCursor);
      expect(
        [...first!.events, ...rest!.events].map(({ event }) => event.eventId),
      ).toEqual(['early', 'first', 'second', 'repeat', ...chunks, 'late']);
      expect(rest?.nextCursor).toBeDefined();
      const older = await read(rest!.nextCursor);
      expect(older?.events.map(({ event }) => event.eventId)).toEqual([
        'older',
        'unselected',
      ]);
      expect(older?.hasMore).toBe(false);
    } finally {
      store.close();
    }
  });

  test('a capped newest window tells both readers its turn start is detached', async () => {
    const store = createStore();
    const threadId = 'detached-window';
    try {
      seedRoot(store, threadId);
      const fields = {
        provider: 'claude' as const,
        threadId,
        turnId: 'turn',
        createdAt: '2026-09-29T00:00:00.000Z',
      };
      store.appendEvent({
        ...fields,
        eventId: 'detached-start',
        method: 'turn.started',
        prompt: 'Question',
      } as never);
      for (let index = 0; index < 180; index++)
        store.appendEvent({
          ...fields,
          eventId: `detached-${index}`,
          method: 'content.text-delta',
          itemId: 'answer',
          delta: 'x',
        } as never);
      const reads = readsFor(store, threadId);
      const options = {
        authority: INTERNAL_SESSION_READ_SCOPE,
        turnLimit: 10,
        direction: 'newest' as const,
      };
      const session = await reads.readSessionEventWindow(threadId, options);
      const conversation = await reads.readConversationEventWindow(
        threadId,
        options,
      );
      expect(session).not.toBeNull();
      expect(conversation).not.toBeNull();
      expect(session?.turnStartDetached).toBe(true);
      expect(conversation?.turnStartDetached).toBe(true);
      expect(session?.nextCursor).toBeDefined();
    } finally {
      store.close();
    }
  });
});

describe('SessionEventReads host sequences on the summary', () => {
  test('the event window and the event page name the store’s own sequence for the terminal fact', async () => {
    const store = createStore();
    const threadId = 'sequence-child';
    seedRoot(store, threadId);
    const base = {
      provider: 'claude' as const,
      threadId,
      createdAt: '2026-10-21T00:00:00.000Z',
    };
    store.appendEvent({
      ...base,
      eventId: 'seq-start',
      method: 'turn.started',
      turnId: 'turn-1',
      prompt: 'go',
    } as never);
    store.appendEvent({
      ...base,
      eventId: 'seq-done',
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: 'max-tokens',
    } as never);
    const expected = store
      .listSessionProjectionEvents(threadId)
      .find((event) => event.payload.eventId === 'seq-done')?.globalSequence;
    expect(expected).toBeDefined();
    try {
      const reads = readsFor(store, threadId);
      const window = await reads.readSessionEventWindow(threadId, {
        authority: INTERNAL_SESSION_READ_SCOPE,
        turnLimit: 10,
        direction: 'newest' as const,
      });
      expect(window?.session).toMatchObject({
        lastTurnTerminalTurnId: 'turn-1',
        lastTurnTerminalSequence: expected,
      });
      const page = await reads.readSessionEventPage(threadId, {
        authority: INTERNAL_SESSION_READ_SCOPE,
        afterSequence: 0,
        limit: 10,
      } as never);
      expect(page?.session).toMatchObject({
        lastTurnTerminalSequence: expected,
      });
    } finally {
      store.close();
    }
  });
});

describe('SessionEventReads process-level terminal sequence', () => {
  // #5784: a process-level error names no turn, so the summary assigns it to
  // none, but it still carries the store's own sequence for that error.
  test('the event window and page name the process-level error’s own sequence with no terminal turn', async () => {
    const store = createStore();
    const threadId = 'process-error-child';
    seedRoot(store, threadId);
    const base = {
      provider: 'claude' as const,
      threadId,
      createdAt: '2026-10-21T00:00:00.000Z',
    };
    store.appendEvent({
      ...base,
      eventId: 'proc-start',
      method: 'turn.started',
      turnId: 'turn-1',
      prompt: 'go',
    } as never);
    store.appendEvent({
      ...base,
      eventId: 'proc-error',
      method: 'runtime.error',
      message: 'the engine process died',
    } as never);
    const expected = store
      .listSessionProjectionEvents(threadId)
      .find((event) => event.payload.eventId === 'proc-error')?.globalSequence;
    expect(expected).toBeDefined();
    try {
      const reads = readsFor(store, threadId);
      const window = await reads.readSessionEventWindow(threadId, {
        authority: INTERNAL_SESSION_READ_SCOPE,
        turnLimit: 10,
        direction: 'newest' as const,
      });
      expect(window?.session?.lastTurnTerminalSequence).toBe(expected);
      expect(window?.session).not.toHaveProperty('lastTurnTerminalTurnId');
      const page = await reads.readSessionEventPage(threadId, {
        authority: INTERNAL_SESSION_READ_SCOPE,
        afterSequence: 0,
        limit: 10,
      } as never);
      expect(page?.session?.lastTurnTerminalSequence).toBe(expected);
      expect(page?.session).not.toHaveProperty('lastTurnTerminalTurnId');
    } finally {
      store.close();
    }
  });
});

describe('SessionEventReads current-turn tool activity', () => {
  test('fresh capped windows retain the own latest tool start and reset at the next turn', async () => {
    const store = createStore();
    const threadId = 'activity-child';
    const base = {
      provider: 'claude' as const,
      threadId,
      createdAt: '2026-10-20T00:00:00.000Z',
    };
    const options = {
      authority: INTERNAL_SESSION_READ_SCOPE,
      direction: 'newest' as const,
      turnLimit: 1,
    };
    try {
      seedRoot(store, threadId);
      store.appendEvent({
        ...base,
        eventId: 'old-start',
        turnId: 'old',
        method: 'turn.started',
        prompt: 'Previous task',
      });
      store.appendEvent({
        ...base,
        eventId: 'old-tool',
        turnId: 'old',
        method: 'tool.started',
        itemId: 'old',
        toolCallId: 'old',
        toolName: 'OldTool',
      });
      store.appendEvent({
        ...base,
        eventId: 'start',
        turnId: 'current',
        method: 'turn.started',
        prompt: 'Inspect',
      });
      store.appendEvent({
        ...base,
        eventId: 'read',
        turnId: 'current',
        method: 'tool.started',
        itemId: 'read',
        toolCallId: 'read',
        toolName: 'Read',
      });
      store.appendEvent({
        ...base,
        eventId: 'edit',
        turnId: 'current',
        method: 'tool.started',
        itemId: 'edit',
        toolCallId: 'edit',
        toolName: 'Edit',
        arguments: { private: 'must not enter the activity fact' },
      });
      store.appendEvent({
        ...base,
        eventId: 'read-done',
        turnId: 'current',
        method: 'tool.completed',
        itemId: 'read',
        toolCallId: 'read',
        toolName: 'Read',
        status: 'success',
        output: 'done',
      });
      for (let index = 0; index < 160; index++) {
        store.appendEvent({
          ...base,
          eventId: `progress-${index}`,
          turnId: 'current',
          method: 'tool.progress',
          itemId: 'edit',
          toolCallId: 'edit',
          message: `step ${index}`,
        });
      }
      for (const other of ['parent', 'sibling']) {
        seedRoot(store, other);
        store.appendEvent({
          ...base,
          threadId: other,
          eventId: `${other}-start`,
          turnId: 'current',
          method: 'turn.started',
          prompt: 'Unrelated',
        });
        store.appendEvent({
          ...base,
          threadId: other,
          eventId: `${other}-tool`,
          turnId: 'current',
          method: 'tool.started',
          itemId: other,
          toolCallId: other,
          toolName: `${other}-tool`,
        });
      }
      const result = await readsFor(store, threadId).readSessionEventWindow(
        threadId,
        options,
      );
      expect(result).not.toBeNull();
      expect(result!.hasMore).toBe(true);
      expect(result!.events.length).toBeLessThanOrEqual(150);
      expect(
        result!.events.some(({ event }) => event.method === 'tool.started'),
      ).toBe(false);
      expect(result!.latestTool).toEqual({ turnId: 'current', name: 'Edit' });
      store.appendEvent({
        ...base,
        eventId: 'steer-current',
        turnId: 'current',
        method: 'turn.started',
        inputKind: 'steer',
        prompt: 'Keep inspecting',
      });
      expect(
        (await readsFor(store, threadId).readSessionEventWindow(
          threadId,
          options,
        ))!.latestTool,
      ).toEqual({ turnId: 'current', name: 'Edit' });

      store.appendEvent({
        ...base,
        eventId: 'next-start',
        turnId: 'next',
        method: 'turn.started',
        prompt: 'Next task',
      });
      store.appendEvent({
        ...base,
        eventId: 'late-old-tool',
        turnId: 'current',
        method: 'tool.started',
        itemId: 'late',
        toolCallId: 'late',
        toolName: 'LateOldTool',
      });
      const next = await readsFor(store, threadId).readSessionEventWindow(
        threadId,
        options,
      );
      expect(next!.latestTool).toBeNull();
      store.appendEvent({
        ...base,
        eventId: 'next-tool',
        turnId: 'next',
        method: 'tool.started',
        itemId: 'next',
        toolCallId: 'next',
        toolName: 'NextTool',
      });
      expect(
        (await readsFor(store, threadId).readSessionEventWindow(
          threadId,
          options,
        ))!.latestTool,
      ).toEqual({ turnId: 'next', name: 'NextTool' });
      store.appendEvent({
        ...base,
        eventId: 'same-id-start',
        turnId: 'next',
        method: 'turn.started',
        prompt: 'New input on the same id',
      });
      expect(
        (await readsFor(store, threadId).readSessionEventWindow(
          threadId,
          options,
        ))!.latestTool,
      ).toEqual({ turnId: 'next', name: 'NextTool' });
    } finally {
      store.close();
    }
  });

  test('activity respects the transcript watermark when a newer turn arrives between reads', async () => {
    const store = createStore();
    const threadId = 'activity-watermark';
    const base = {
      provider: 'claude' as const,
      threadId,
      createdAt: '2026-10-20T00:00:00.000Z',
    };
    try {
      seedRoot(store, threadId);
      store.appendEvent({
        ...base,
        eventId: 'start',
        turnId: 'first',
        method: 'turn.started',
        prompt: 'First',
      });
      store.appendEvent({
        ...base,
        eventId: 'tool',
        turnId: 'first',
        method: 'tool.started',
        itemId: 'read',
        toolCallId: 'read',
        toolName: 'Read',
      });
      const window = store.listEventWindowByTurn.bind(store);
      vi.spyOn(store, 'listEventWindowByTurn').mockImplementationOnce(
        (id, options) => {
          const result = window(id, options);
          store.appendEvent({
            ...base,
            eventId: 'next',
            turnId: 'second',
            method: 'turn.started',
            prompt: 'Second',
          });
          return result;
        },
      );
      const result = await readsFor(store, threadId).readSessionEventWindow(
        threadId,
        {
          authority: INTERNAL_SESSION_READ_SCOPE,
          direction: 'newest',
          turnLimit: 1,
        },
      );
      expect(result!.watermark).toBeLessThan(store.headGlobalSequence());
      expect(result!.latestTool).toEqual({ turnId: 'first', name: 'Read' });
    } finally {
      store.close();
    }
  });

  test.each(['é'.repeat(128), 'é'.repeat(129), ''])(
    'bounds the latest tool name without substituting an earlier tool (%s)',
    async (name) => {
      const store = createStore();
      const threadId = 'activity-bound';
      const base = {
        provider: 'claude' as const,
        threadId,
        turnId: 'current',
        createdAt: '2026-10-20T00:00:00.000Z',
      };
      try {
        seedRoot(store, threadId);
        store.appendEvent({
          ...base,
          eventId: 'start',
          method: 'turn.started',
          prompt: 'Inspect',
        });
        store.appendEvent({
          ...base,
          eventId: 'earlier',
          method: 'tool.started',
          itemId: 'earlier',
          toolCallId: 'earlier',
          toolName: 'EarlierTool',
        });
        store.appendEvent({
          ...base,
          eventId: 'latest',
          method: 'tool.started',
          itemId: 'latest',
          toolCallId: 'latest',
          toolName: name,
        });
        const result = await readsFor(store, threadId).readSessionEventWindow(
          threadId,
          {
            authority: INTERNAL_SESSION_READ_SCOPE,
            direction: 'newest',
            turnLimit: 1,
          },
        );
        expect(result!.latestTool).toEqual(
          name && Buffer.byteLength(name) <= 256
            ? { turnId: 'current', name }
            : null,
        );
      } finally {
        store.close();
      }
    },
  );
});
