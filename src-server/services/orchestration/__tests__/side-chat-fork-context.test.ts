import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, test } from 'vitest';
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
): ConversationForkContextSnapshot {
  return createConversationForkContext({
    forkEventId: `conversation-fork:${target}`,
    sourceConversationId: PARENT,
    sourceAgent: 'assistant',
    targetConversationId: target,
    targetAgent: 'assistant',
    ownerUserId: OWNER,
    createdAt: '2026-01-01T00:00:00.000Z',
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
          branchPointTurnId: 'turn-1',
        }),
      ]);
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
});
