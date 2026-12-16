import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import {
  INVENTORY_WITH_OWNERS_SQL,
  inventoryRevision,
  SESSION_INVENTORY_SQL,
} from '../session-inventory.js';
import { SessionInventoryReader } from '../session-inventory-reader.js';

const makeTempDir = trackTempDirs();
const pathForTest = () =>
  join(makeTempDir('station-inventory-'), 'orchestration.sqlite');
const session = {
  threadId: 'thread',
  provider: 'codex',
  status: 'ready',
  createdAt: '2026-12-10T00:00:00Z',
  updatedAt: '2026-12-10T00:00:00Z',
  resumeCursor: { key: 'cursor' },
} as const;

describe('session inventory worker', () => {
  test('reads SQLite outside the serving isolate and lets a heartbeat run before delivery', async () => {
    const store = new EventStore(pathForTest());
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    try {
      store.upsertSession(session);
      const expected = store.readSessions();
      prepare.mockClear();
      const order: string[] = [];
      const heartbeat = new Promise<void>((resolve) =>
        setImmediate(() => {
          order.push('heartbeat');
          resolve();
        }),
      );
      const result = await store.withSessionInventory((rows) => {
        order.push('rows');
        return rows;
      });
      await heartbeat;
      expect(result).toEqual(expected);
      expect(result[0]).toMatchObject(session);
      expect(order).toEqual(['heartbeat', 'rows']);
      expect(prepare).not.toHaveBeenCalledWith(SESSION_INVENTORY_SQL);
      expect(prepare).not.toHaveBeenCalledWith(INVENTORY_WITH_OWNERS_SQL);
    } finally {
      prepare.mockRestore();
      store.close();
    }
  });

  test('rejects a snapshot invalidated by a peer before exposing any tenant or ephemeral state', async () => {
    const path = pathForTest();
    const store = new EventStore(path);
    const peer = new DatabaseSync(path);
    const read = SessionInventoryReader.prototype.read;
    const scans = vi
      .spyOn(SessionInventoryReader.prototype, 'read')
      .mockImplementationOnce(async function (
        this: SessionInventoryReader,
        signal,
      ) {
        const result = await read.call(this, signal);
        peer.exec(
          "UPDATE provider_session_state SET ephemeral=1 WHERE thread_id='thread'",
        );
        return result;
      });
    try {
      store.upsertSession(session);
      const consume = vi.fn((rows) => rows);
      const result = await store.withSessionInventory(consume);
      expect(scans).toHaveBeenCalledTimes(2);
      expect(consume).toHaveBeenCalledTimes(1);
      expect(result).toEqual([
        expect.objectContaining({ threadId: 'thread', ephemeral: true }),
      ]);
      const revision = inventoryRevision(peer);
      peer.exec('BEGIN; DELETE FROM provider_session_state');
      expect(inventoryRevision(peer)).not.toBe(revision);
      peer.exec('ROLLBACK');
      expect(inventoryRevision(peer)).toBe(revision);
    } finally {
      scans.mockRestore();
      peer.close();
      store.close();
    }
  });

  test('discards owner facts changed by a second connection during a read', async () => {
    const path = pathForTest();
    const store = new EventStore(path);
    const peer = new DatabaseSync(path);
    const read = SessionInventoryReader.prototype.read;
    const scans = vi
      .spyOn(SessionInventoryReader.prototype, 'read')
      .mockImplementationOnce(async function (
        this: SessionInventoryReader,
        signal,
      ) {
        const prior = await read.call(this, signal);
        expect(prior.rows[0]?.owner_or_archived).toBe('first');
        peer.exec(
          `UPDATE orchestration_events SET payload=json_set(payload,'$.metadata.userId','second') WHERE id='start'`,
        );
        return prior;
      });
    try {
      store.upsertSession(session);
      store.appendEvent({
        eventId: 'start',
        threadId: session.threadId,
        provider: session.provider,
        createdAt: session.createdAt,
        method: 'session.started',
        sessionId: session.threadId,
        metadata: { userId: 'first' },
      });
      const listing = {};
      const owner = () =>
        store.withSessionInventory(
          (_, getOwner) => getOwner(session.threadId),
          undefined,
          listing,
        );
      expect(await owner()).toBe('second');
      expect(scans).toHaveBeenCalledTimes(2);
      store.appendEvent({
        eventId: 'turn',
        threadId: session.threadId,
        provider: session.provider,
        createdAt: session.createdAt,
        method: 'turn.started',
        turnId: 'a',
        prompt: 'hello',
      });
      expect(await owner()).toBe('second');
      expect(scans).toHaveBeenCalledTimes(2);
      peer.exec("DELETE FROM orchestration_events WHERE id='start'");
      expect(await owner()).toBeUndefined();
      expect(scans).toHaveBeenCalledTimes(3);
    } finally {
      scans.mockRestore();
      peer.close();
      store.close();
    }
  });

  test('rechecks a listing after a concurrent append, rereads only the changed thread and preserves the other result', async () => {
    const store = new EventStore(pathForTest());
    const ids = ['busy', 'quiet'];
    const append = (threadId: string, turnId: string) =>
      store.appendEvent({
        eventId: threadId + turnId,
        provider: 'codex',
        threadId,
        turnId,
        createdAt: session.createdAt,
        method: 'turn.started',
        prompt: 'hello',
      });
    const project = vi.spyOn(SessionInventoryReader.prototype, 'project');
    try {
      for (const id of ids) append(id, 'first');
      const cold = store.listingProjections(ids);
      expect(cold.waitForProjection).toBeDefined();
      const prior = await cold.waitForProjection;
      append('busy', 'second');
      const updated = store.listingProjections(ids, prior);
      expect(updated.waitForProjection).toBeDefined();
      const next = store.listingProjections(
        ids,
        await updated.waitForProjection,
      );
      expect(next.counts).toEqual(
        new Map([
          ['busy', 2],
          ['quiet', 1],
        ]),
      );
      expect(next.events?.get('busy')?.at(-1)?.turnId).toBe('second');
      expect(project.mock.calls.map(([ids]) => ids)).toEqual([ids, ['busy']]);
      expect(store.listingProjections(ids).projection).toEqual({
        refreshed: 0,
        reused: 2,
      });
    } finally {
      project.mockRestore();
      store.close();
    }
  });

  test('a fresh store initializes schedules and reads new receipts on a warm listing without an event append', async () => {
    const path = pathForTest();
    const store = new EventStore(path);
    const peer = new DatabaseSync(path);
    const ids = [session.threadId];
    const read = async () => {
      const { waitForProjection } = store.listingProjections(
        ids,
        undefined,
        undefined,
        [],
      );
      expect(waitForProjection).toBeDefined();
      return store.listingProjections(
        ids,
        await waitForProjection,
        undefined,
        [],
      );
    };
    try {
      store.upsertSession(session);
      const first = await read();
      expect(first.listing?.wakeUps).toEqual(new Map());
      expect(first.listing?.drafts.get(session.threadId)?.sendAccepted).toBe(
        false,
      );
      peer
        .prepare(`INSERT INTO orchestration_command_receipts
        (command_id, thread_id, command_type, status, created_at)
        VALUES ('command', ?, 'sendTurn', 'accepted', ?)`)
        .run(session.threadId, session.createdAt);
      peer.exec(`INSERT INTO agent_wake_ups
        (id, conversation_id, session_id, actor_user_id, actor_attribution, note, due_at, state, created_at, updated_at)
        VALUES ('wake','thread','thread','user','user','follow up',1000,'pending',0,0)`);
      const next = await read();
      expect(next.listing?.drafts.get(session.threadId)?.sendAccepted).toBe(
        true,
      );
      expect(next.listing?.wakeUps.get(session.threadId)).toBe(
        new Date(1000).toISOString(),
      );
      expect(next.counts).toEqual(first.counts);
    } finally {
      peer.close();
      store.close();
    }
  });

  test('keeps listing facts request-local and discards a stale selection after a wait', async () => {
    const store = new EventStore(pathForTest());
    const send = vi.spyOn(Worker.prototype, 'postMessage');
    try {
      store.upsertSession(session);
      const read = (signal?: AbortSignal) =>
        store.listingProjections(['thread'], undefined, signal, ['thread'])
          .waitForProjection;
      const controller = new AbortController();
      const first = read(controller.signal);
      const second = read();
      controller.abort();
      await expect(first).rejects.toMatchObject({ name: 'AbortError' });
      const snapshot = await second;
      expect(snapshot?.listing?.drafts.has('thread')).toBe(true);
      expect(
        send.mock.calls.filter(([request]) => request.selection),
      ).toHaveLength(2);
      const changed = store.listingProjections(
        ['other'],
        snapshot,
        undefined,
        [],
      );
      expect(changed.waitForProjection).toBeDefined();
      const fresh = await changed.waitForProjection;
      expect([...fresh!.listing!.drafts.keys()]).toEqual(['other']);
    } finally {
      send.mockRestore();
      store.close();
    }
  });

  test('reuses raw rows only during one listing and invalidates them for a peer visibility change', async () => {
    const path = pathForTest();
    const store = new EventStore(path);
    const peer = new DatabaseSync(path);
    const read = vi.spyOn(SessionInventoryReader.prototype, 'read');
    try {
      store.upsertSession(session);
      const request = {};
      const load = () =>
        store.withSessionInventory(
          (sessions) => sessions[0]?.ephemeral,
          undefined,
          request,
        );
      await load();
      await load();
      expect(read).toHaveBeenCalledTimes(1);
      peer.exec(
        "UPDATE provider_session_state SET ephemeral=1 WHERE thread_id='thread'",
      );
      expect(await load()).toBe(true);
      expect(read).toHaveBeenCalledTimes(2);
      await store.withSessionInventory(
        (sessions) => sessions.length,
        undefined,
        {},
      );
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      read.mockRestore();
      peer.close();
      store.close();
    }
  });

  test('shares a scan across concurrent consumers, isolates their cancellation and bounds the queue', async () => {
    const path = pathForTest();
    const store = new EventStore(path);
    const reader = new SessionInventoryReader(path);
    const send = vi.spyOn(Worker.prototype, 'postMessage');
    try {
      store.upsertSession(session);
      const controller = new AbortController();
      const first = reader.read(controller.signal);
      const rest = Array.from({ length: 63 }, () => reader.read());
      await expect(reader.read()).rejects.toThrow('Too many pending');
      controller.abort();
      await expect(first).rejects.toMatchObject({ name: 'AbortError' });
      const snapshots = await Promise.all(rest);
      expect(
        snapshots.every((snapshot) => snapshot.rows[0]?.thread_id === 'thread'),
      ).toBe(true);
      expect(
        send.mock.calls.filter(([message]) => message === 'read'),
      ).toHaveLength(1);
      const pending = reader.read();
      const closing = reader.close();
      await expect(pending).rejects.toThrow('closed');
      await closing;
      await expect(reader.read()).rejects.toThrow('closed');
    } finally {
      send.mockRestore();
      await reader.close();
      store.close();
    }
  });

  test('recovers after an open failure without creating a missing database', async () => {
    const path = pathForTest();
    const reader = new SessionInventoryReader(path);
    try {
      await expect(reader.read()).rejects.toMatchObject({ errcode: 14 });
      const store = new EventStore(path);
      try {
        store.upsertSession(session);
        expect((await reader.read()).rows).toEqual([
          expect.objectContaining({ thread_id: 'thread' }),
        ]);
      } finally {
        store.close();
      }
    } finally {
      await reader.close();
    }
  });
});
