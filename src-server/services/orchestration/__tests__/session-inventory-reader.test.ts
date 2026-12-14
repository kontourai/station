import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import {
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
