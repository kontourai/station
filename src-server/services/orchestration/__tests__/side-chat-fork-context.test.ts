import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ConversationForkProvenance } from '@kontourai/station-contracts/orchestration';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  type ConversationForkContextSnapshot,
  createConversationForkContext,
} from '../conversation-fork-context.js';
import { EventStore } from '../event-store.js';

const OWNER = 'side-chat-owner';
const PARENT = 'side-chat-parent';
const SEEDED_AT = '2025-01-01T00:00:00.000Z';

const base = (threadId: string, suffix: string) => ({
  threadId,
  provider: 'acp',
  eventId: `${threadId}:${suffix}`,
  createdAt: SEEDED_AT,
});

/** A settled Session the retention run may move, as a finished chat is. */
function seedParent(store: EventStore) {
  store.upsertSession({
    threadId: PARENT,
    provider: 'acp',
    status: 'ready',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
  });
  store.appendEvent({
    ...base(PARENT, 'started'),
    method: 'session.started',
    sessionId: PARENT,
    metadata: {
      userId: OWNER,
      assignedAgentSlug: 'assistant',
      environmentId: 'local',
    },
  });
  store.appendEvent({
    ...base(PARENT, 'turn'),
    method: 'turn.started',
    turnId: 'turn-1',
    invocationId: 'invocation-1',
    prompt: 'Explain the retention fixture',
  });
  store.appendEvent({
    ...base(PARENT, 'completed'),
    method: 'turn.completed',
    turnId: 'turn-1',
    invocationId: 'invocation-1',
    outputText: 'A finished answer.',
  });
}

function snapshotFor(
  target: string,
  relation: 'side-chat' | undefined,
  createdAt = '2026-01-01T00:00:00.000Z',
): ConversationForkContextSnapshot {
  return createConversationForkContext({
    forkEventId: `conversation-fork:${target}`,
    sourceConversationId: PARENT,
    sourceAgent: 'assistant',
    targetConversationId: target,
    targetAgent: 'assistant',
    ownerUserId: OWNER,
    createdAt,
    sourceTitle: 'Parent chat',
    branchPointTurnId: 'turn-1',
    messages: [
      {
        id: 'm1',
        role: 'user',
        parts: [{ type: 'text', text: 'Explain the retention fixture' }],
      },
      {
        id: 'm2',
        role: 'assistant',
        parts: [{ type: 'text', text: 'A finished answer.' }],
        metadata: { turnId: 'turn-1', answerEligible: true },
      },
    ],
    ...(relation ? { relation } : {}),
  });
}

function publish(store: EventStore, snapshot: ConversationForkContextSnapshot) {
  store.reserveConversationForkContext(snapshot);
  return store.publishConversationForkContext(
    {
      eventId: snapshot.forkEventId,
      provider: 'station',
      threadId: snapshot.sourceConversationId,
      method: 'conversation.forked',
      sourceConversationId: snapshot.sourceConversationId,
      targetConversationId: snapshot.targetConversationId,
      targetAgent: snapshot.targetAgent,
      forkedAt: snapshot.createdAt,
      branchPointTurnId: snapshot.branchPointTurnId,
      sourceSessionId: snapshot.sourceSessionId,
      continuation: 'replay-seed',
      contextDigest: snapshot.digest,
      createdAt: snapshot.createdAt,
      ...(snapshot.relation ? { relation: snapshot.relation } : {}),
    },
    snapshot.digest,
  );
}

describe('a side chat leaves its parent untouched', () => {
  const tempDir = trackTempDirs();

  function fixture() {
    const path = join(
      tempDir('station-side-chat-fork-'),
      'orchestration.sqlite',
    );
    const store = new EventStore(path);
    const db = new DatabaseSync(path);
    seedParent(store);
    const parentFacts = () => ({
      events: db
        .prepare(
          'SELECT id, sequence FROM orchestration_events WHERE thread_id = ? ORDER BY sequence',
        )
        .all(PARENT),
      history: db
        .prepare(
          'SELECT title, message_count, created_at, updated_at FROM orchestration_conversation_history WHERE thread_id = ?',
        )
        .get(PARENT),
      retention: db
        .prepare(
          'SELECT archived_at, reopened_at FROM orchestration_retention WHERE thread_id = ?',
        )
        .get(PARENT),
    });
    return { store, db, parentFacts };
  }

  test('creating one appends nothing to the parent, does not move its history time, and keeps an archived parent archived', () => {
    const { store, db, parentFacts } = fixture();
    try {
      const moved = store.runConversationRetention({
        days: 30,
        now: Date.now() + 40 * 86_400_000,
        runtimeBlocked: () => false,
      }).moved;
      expect(moved).toHaveLength(1);
      const before = parentFacts();
      expect(before.retention).toMatchObject({
        archived_at: expect.any(Number),
      });

      expect(publish(store, snapshotFor('side-1', 'side-chat'))).toBe(true);

      expect(parentFacts()).toEqual(before);
      expect(parentFacts().retention).toMatchObject({
        archived_at: expect.any(Number),
        reopened_at: null,
      });
      // The relation is read from the child, so it is listed while the parent
      // is archived and nothing was written to the parent to say so.
      expect(store.readConversationForkProvenance(PARENT).forkedTo).toEqual([
        expect.objectContaining({
          sourceConversationId: PARENT,
          targetConversationId: 'side-1',
          relation: 'side-chat',
          continuation: 'replay-seed',
        }),
      ]);
      // A side chat's list fact is made of its row's own columns: the turn it
      // branched from (the row's "from turn" line reads it) is one; the source
      // Session id, which no list reader uses, is not carried.
      const [fact] = store.readConversationForkProvenance(PARENT).forkedTo;
      expect(fact).toMatchObject({ branchPointTurnId: 'turn-1' });
      expect(fact).not.toHaveProperty('sourceSessionId');
      expect(
        store.readConversationForkProvenance('side-1').forkedFrom,
      ).toMatchObject({ sourceConversationId: PARENT, relation: 'side-chat' });
    } finally {
      db.close();
      store.close();
    }
  });

  test('an archived source keeps its side chats listed, and a side chat is listed from either end in one read', () => {
    const { store, db, parentFacts } = fixture();
    try {
      publish(store, snapshotFor('side-a', 'side-chat'));
      expect(
        store.runConversationRetention({
          days: 30,
          now: Date.now() + 40 * 86_400_000,
          runtimeBlocked: () => false,
        }).moved,
      ).toHaveLength(1);
      expect(parentFacts().retention).toMatchObject({
        archived_at: expect.any(Number),
      });
      // A second side chat asked after the source was archived leaves it so.
      publish(store, snapshotFor('side-b', 'side-chat'));
      expect(parentFacts().retention).toMatchObject({
        archived_at: expect.any(Number),
        reopened_at: null,
      });
      const read = store.readConversationForkProvenanceBatch([
        PARENT,
        'side-a',
        'side-b',
      ]);
      expect(
        read.get(PARENT)?.forkedTo.map((fork) => fork.targetConversationId),
      ).toEqual(['side-a', 'side-b']);
      expect(read.get('side-a')?.forkedFrom).toMatchObject({
        sourceConversationId: PARENT,
        relation: 'side-chat',
      });
      expect(read.get('side-b')?.forkedFrom).toMatchObject({
        sourceConversationId: PARENT,
        relation: 'side-chat',
      });
    } finally {
      db.close();
      store.close();
    }
  });

  test('a side chat is listed only once its context is published, and publishing again changes nothing', () => {
    const { store, db, parentFacts } = fixture();
    try {
      const snapshot = snapshotFor('side-late', 'side-chat');
      store.reserveConversationForkContext(snapshot);
      // Reserved, not published: not a side chat of anything yet.
      expect(store.readConversationForkProvenance(PARENT).forkedTo).toEqual([]);
      const before = parentFacts();
      expect(publish(store, snapshot)).toBe(true);
      expect(publish(store, snapshot)).toBe(false);
      expect(
        store.readConversationForkProvenance(PARENT).forkedTo,
      ).toHaveLength(1);
      expect(parentFacts()).toEqual(before);
    } finally {
      db.close();
      store.close();
    }
  });

  test('a side chat still holds copied history, so it is not an empty draft', () => {
    const { store, db } = fixture();
    try {
      publish(store, snapshotFor('side-copied', 'side-chat'));
      expect(store.conversationDraftFacts('side-copied').hasCopiedHistory).toBe(
        true,
      );
      expect(store.conversationDraftFacts(PARENT).hasCopiedHistory).toBe(false);
    } finally {
      db.close();
      store.close();
    }
  });

  test('an ordinary fork still records its event on the source, as before', () => {
    const { store, db, parentFacts } = fixture();
    try {
      const before = parentFacts();
      expect(publish(store, snapshotFor('ordinary-1', undefined))).toBe(true);
      const after = parentFacts();
      expect(after.events).toHaveLength(before.events.length + 1);
      expect(store.readConversationForkProvenance(PARENT).forkedTo).toEqual([
        expect.not.objectContaining({ relation: expect.anything() }),
      ]);
    } finally {
      db.close();
      store.close();
    }
  });

  test('a side chat that was deleted unsent is no longer listed under its parent', () => {
    const { store, db } = fixture();
    try {
      publish(store, snapshotFor('side-gone', 'side-chat'));
      store.deleteUnstartedConversationForkContext('side-gone');
      expect(store.readConversationForkProvenance(PARENT).forkedTo).toEqual([]);
      expect(
        store.readConversationForkProvenance('side-gone').forkedFrom,
      ).toBeUndefined();
    } finally {
      db.close();
      store.close();
    }
  });

  // What an ordinary fork's facts are on main: the conversation.forked events of
  // the parent's stream, in stream order. A side chat is not among them, and a
  // side chat that is present must not move them.
  const ordinaryFacts = (
    store: EventStore,
    id: string,
  ): ReadonlyArray<ConversationForkProvenance> =>
    store
      .readConversationForkProvenance(id)
      .forkedTo.filter((fork) => fork.relation !== 'side-chat');

  test("a side chat never writes a fact to its parent: the parent's ordinary facts are exactly main's and in main's order, with it present, and after it or an ordinary fork is deleted", () => {
    const mixed = fixture();
    const control = fixture();
    try {
      // Stream order is X then Y, while Y was forked at an earlier time: main
      // lists them in stream order, and so must a parent that has a side chat.
      const X = ['ordinary-x', undefined, '2026-03-02T00:00:00.000Z'] as const;
      const Y = ['ordinary-y', undefined, '2026-03-01T00:00:00.000Z'] as const;
      for (const store of [mixed.store, control.store]) {
        publish(store, snapshotFor(...X));
        if (store === mixed.store)
          publish(
            store,
            snapshotFor(
              'side-between',
              'side-chat',
              '2026-03-01T12:00:00.000Z',
            ),
          );
        publish(store, snapshotFor(...Y));
      }
      const ids = (facts: ReadonlyArray<ConversationForkProvenance>) =>
        facts.map((fact) => fact.targetConversationId);

      expect(ids(ordinaryFacts(control.store, PARENT))).toEqual([
        'ordinary-x',
        'ordinary-y',
      ]);
      // With the side chat present: the same facts, the same order, the same
      // objects field for field.
      expect(ordinaryFacts(mixed.store, PARENT)).toEqual(
        ordinaryFacts(control.store, PARENT),
      );
      expect(
        mixed.store
          .readConversationForkProvenance(PARENT)
          .forkedTo.map((fork) => fork.targetConversationId),
      ).toContain('side-between');
      // The parent's stream holds the ordinary forks' events only.
      expect(
        mixed.db
          .prepare(
            "SELECT COUNT(*) AS n FROM orchestration_events WHERE thread_id = ? AND method = 'conversation.forked'",
          )
          .get(PARENT),
      ).toEqual({ n: 2 });

      // Deleting the side chat leaves no fact on the parent: it never had one.
      mixed.store.deleteUnstartedConversationForkContext('side-between');
      expect(
        mixed.store
          .readConversationForkProvenance(PARENT)
          .forkedTo.map((fork) => fork.targetConversationId),
      ).toEqual(['ordinary-x', 'ordinary-y']);
      expect(ordinaryFacts(mixed.store, PARENT)).toEqual(
        ordinaryFacts(control.store, PARENT),
      );

      // Deleting an ordinary fork leaves its fact, as on main, in the same order.
      for (const store of [mixed.store, control.store])
        store.deleteUnstartedConversationForkContext('ordinary-x');
      expect(ids(ordinaryFacts(mixed.store, PARENT))).toEqual([
        'ordinary-x',
        'ordinary-y',
      ]);
      expect(ordinaryFacts(mixed.store, PARENT)).toEqual(
        ordinaryFacts(control.store, PARENT),
      );
    } finally {
      for (const { db, store } of [mixed, control]) {
        db.close();
        store.close();
      }
    }
  });

  const damage = (db: DatabaseSync, target: string) =>
    db
      .prepare(
        'UPDATE orchestration_conversation_fork_context SET snapshot_json = ? WHERE target_conversation_id = ?',
      )
      .run('{private-context-canary', target);

  // A saved snapshot that is not valid JSON belongs to one fork. The marker is a
  // column of the row, so it never depends on the snapshot: damage cannot turn
  // a side chat into an ordinary fork, free a place under the cap, or fail a read.
  test('a damaged snapshot of an ordinary or a marked sibling breaks no read of the others, and a marked one is still listed as one', () => {
    const { store, db } = fixture();
    try {
      publish(store, snapshotFor('side-ok', 'side-chat'));
      publish(
        store,
        snapshotFor('side-bad', 'side-chat', '2026-01-02T00:00:00.000Z'),
      );
      publish(store, snapshotFor('ordinary-bad', undefined));
      damage(db, 'side-bad');
      damage(db, 'ordinary-bad');

      const read = store.readConversationForkProvenanceBatch([
        PARENT,
        'side-ok',
        'side-bad',
        'ordinary-bad',
      ]);
      expect(
        read.get(PARENT)?.forkedTo.map((fork) => fork.targetConversationId),
      ).toEqual(['ordinary-bad', 'side-ok', 'side-bad']);
      // The marked sibling is still marked, with the facts of its row. A healthy
      // and a damaged side chat read alike: no snapshot is loaded for either.
      for (const id of ['side-ok', 'side-bad'])
        expect(read.get(id)?.forkedFrom).toMatchObject({
          relation: 'side-chat',
          continuation: 'replay-seed',
          branchPointTurnId: 'turn-1',
        });
      expect(read.get('ordinary-bad')?.forkedFrom).not.toHaveProperty(
        'relation',
      );
      expect(read.get('side-ok')?.forkedFrom).toMatchObject({
        relation: 'side-chat',
      });
      // Draft facts of both damaged rows read as they do for a healthy fork.
      for (const damaged of ['side-bad', 'ordinary-bad'])
        expect(store.conversationDraftFacts(damaged).hasCopiedHistory).toBe(
          true,
        );
      // A new side chat is still admitted: the damaged marked one is counted.
      expect(() =>
        publish(
          store,
          snapshotFor('side-next', 'side-chat', '2026-01-03T00:00:00.000Z'),
        ),
      ).not.toThrow();
    } finally {
      db.close();
      store.close();
    }
  });

  test('at 50 side chats a damaged marked snapshot still holds its place: the 51st marked fork is refused', () => {
    const { store, db } = fixture();
    try {
      for (let index = 0; index < 50; index += 1)
        publish(
          store,
          snapshotFor(
            `side-${String(index).padStart(2, '0')}`,
            'side-chat',
            new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
          ),
        );
      damage(db, 'side-07');
      expect(() =>
        store.reserveConversationForkContext(
          snapshotFor('side-51', 'side-chat', '2026-02-01T00:00:00.000Z'),
        ),
      ).toThrow(/most side chats/);
      expect(
        store
          .readConversationForkProvenance(PARENT)
          .forkedTo.filter((fork) => fork.relation === 'side-chat'),
      ).toHaveLength(50);
      // An ordinary fork is not counted against it.
      expect(() =>
        publish(
          store,
          snapshotFor('ordinary-after', undefined, '2026-02-02T00:00:00.000Z'),
        ),
      ).not.toThrow();
    } finally {
      db.close();
      store.close();
    }
  }, 120_000);

  // An inventory page asks for the facts of up to a page of conversations at
  // once, each of which may hold fifty side chats whose saved snapshots hold the
  // whole transcript: the read must never load one, and with the preview off it
  // must not look at side chats at all (main's statements, and no others).
  test('the inventory read selects no fork snapshot, and with side chats not asked for runs no statement about them', () => {
    const { store, db } = fixture();
    const statements: string[] = [];
    publish(store, snapshotFor('side-a', 'side-chat'));
    publish(store, snapshotFor('ordinary-a', undefined));
    const original = DatabaseSync.prototype.prepare;
    const recording = vi
      .spyOn(DatabaseSync.prototype, 'prepare')
      .mockImplementation(function (this: DatabaseSync, sql: string) {
        statements.push(sql);
        return original.call(this, sql);
      });
    try {
      statements.length = 0;
      const on = store.readConversationForkProvenanceBatch([PARENT, 'side-a'], {
        includeSideChats: true,
      });
      const sideChatStatements = statements.filter((sql) =>
        sql.includes("relation = 'side-chat'"),
      );
      expect(sideChatStatements).toHaveLength(1);
      expect(sideChatStatements[0]).not.toContain('snapshot_json');
      expect(statements.some((sql) => sql.includes('snapshot_json'))).toBe(
        false,
      );
      expect(on.get(PARENT)?.forkedTo.map((f) => f.targetConversationId)).toEqual(
        ['ordinary-a', 'side-a'],
      );

      statements.length = 0;
      const off = store.readConversationForkProvenanceBatch(
        [PARENT, 'side-a'],
        { includeSideChats: false },
      );
      expect(
        statements.filter(
          (sql) =>
            sql.includes("relation = 'side-chat'") ||
            sql.includes('orchestration_conversation_fork_context'),
        ),
      ).toEqual([]);
      // Exactly main's answer: the ordinary fork, and no fact for the side chat.
      expect(off.get(PARENT)?.forkedTo.map((f) => f.targetConversationId)).toEqual(
        ['ordinary-a'],
      );
      expect(off.get('side-a')).toEqual({ forkedTo: [] });
    } finally {
      recording.mockRestore();
      db.close();
      store.close();
    }
  });

  test('a store read that is not told whether to include side chats includes them, as the nested and native checks need', () => {
    const { store, db } = fixture();
    try {
      publish(store, snapshotFor('side-a', 'side-chat'));
      expect(
        store.readConversationForkProvenance(PARENT).forkedTo,
      ).toHaveLength(1);
      expect(
        store.readConversationForkProvenance(PARENT, {
          includeSideChats: false,
        }).forkedTo,
      ).toEqual([]);
    } finally {
      db.close();
      store.close();
    }
  });

  test('a side chat is saved exactly as an ordinary fork is: the stored title is Fork of, with nothing side-chat-specific in it', () => {
    const side = snapshotFor('side-title', 'side-chat');
    const ordinary = snapshotFor('ordinary-title', undefined);
    expect(ordinary.title).toBe('Fork of Parent chat');
    expect(side.title).toBe(ordinary.title);
  });
});
