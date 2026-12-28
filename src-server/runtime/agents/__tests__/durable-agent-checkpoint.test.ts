import { statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { agentWire } from '@kontourai/agent-runtime/internal';
import { beforeEach, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { resetFixtureSqliteSynchronousForTest } from '../../../utils/sqlite-fixture-durability.js';
import { durableAgentCheckpoint } from '../durable-agent-checkpoint.js';
import { stationAgentRuntimeOwner } from '../durable-agent-owner.js';

const temp = trackTempDirs();
beforeEach(() => resetFixtureSqliteSynchronousForTest());

it('the production owner checkpoints active-turn WAL through a responsive worker', async () => {
  const home = temp('durable-checkpoint-owner-');
  const owner = stationAgentRuntimeOwner(home);
  owner.configure({
    preview: { select: (branches) => branches.enabled() },
    failed: (error) => {
      throw error;
    },
  });
  owner.registerAgent('assistant', 'definition/1', async () => {
    throw new Error('No model invocation expected');
  });
  try {
    const lease = await owner.runtime.start({
      key: {
        scopeId: 'station',
        conversationId: 'conversation',
        invocationId: 'turn',
      },
      implementation: 'station-agent/1',
      input: agentWire({
        version: 1,
        slug: 'assistant',
        definition: 'definition/1',
        input: 'go',
        options: { conversationId: 'conversation', userId: 'owner' },
      }),
    });
    const path = join(home, 'data', 'agent-runtime', 'steps.sqlite');
    const writer = new DatabaseSync(path);
    try {
      writer.exec(
        'PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0; CREATE TABLE checkpoint_padding(bytes BLOB); INSERT INTO checkpoint_padding VALUES(zeroblob(6291456))',
      );
    } finally {
      writer.close();
    }
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(4 * 1024 * 1024);
    // Counted, not timed: a busy computer makes every read slow. A checkpoint
    // on this thread has emptied the log before the loop below reads again.
    let settled = false;
    const checkpoint = lease.assertCurrent().finally(() => {
      settled = true;
    });
    checkpoint.catch(() => {});
    let readsBeforeItWasDone = 0;
    while (!settled) {
      expect(owner.read('conversation', 'turn')?.turn.state).toBe('running');
      if (statSync(`${path}-wal`).size > 0) readsBeforeItWasDone++;
      await setTimeout(2);
    }
    expect(readsBeforeItWasDone).toBeGreaterThan(1);
    await checkpoint.catch((error) => {
      // A read held the file at the moment the worker wanted it.
      if (error?.message !== 'DURABLE_AGENT_CHECKPOINT_BUSY') throw error;
      return lease.assertCurrent();
    });
    expect(statSync(`${path}-wal`).size).toBe(0);
    await lease.run(async () => {});
    expect(owner.read('conversation', 'turn')?.turn.state).toBe('completed');
  } finally {
    await owner.pause();
  }
});

it('closing an in-flight checkpoint reaps the worker and retains committed data', async () => {
  const path = join(temp('durable-checkpoint-close-'), 'journal.sqlite');
  const db = new DatabaseSync(path);
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0; CREATE TABLE payload(bytes BLOB); INSERT INTO payload VALUES(zeroblob(6291456))',
  );
  const checkpoint = durableAgentCheckpoint(db);
  try {
    const pending = expect(checkpoint.run()).rejects.toThrow(
      'DURABLE_AGENT_CHECKPOINT_CLOSED',
    );
    await Promise.all([checkpoint.close(), checkpoint.close()]);
    await pending;
    await expect(checkpoint.run()).rejects.toThrow(
      'DURABLE_AGENT_CHECKPOINT_CLOSED',
    );
    expect(db.prepare('SELECT count(*) AS n FROM payload').get()?.n).toBe(1);
    expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe(
      'ok',
    );
  } finally {
    await checkpoint.close();
    db.close();
  }
});

it('a reentrant final-checkpoint failure closes SQLite and releases the owner without losing committed data', async () => {
  const home = temp('durable-checkpoint-close-failure-');
  const owner = stationAgentRuntimeOwner(home);
  owner.configure({
    preview: { select: (branches) => branches.enabled() },
    failed: (error) => {
      throw error;
    },
  });
  owner.registerAgent('assistant', 'definition/1', async () => {
    throw new Error('No model invocation expected');
  });
  const lease = await owner.runtime.start({
    key: {
      scopeId: 'station',
      conversationId: 'conversation',
      invocationId: 'turn',
    },
    implementation: 'station-agent/1',
    input: agentWire({
      version: 1,
      slug: 'assistant',
      definition: 'definition/1',
      input: 'go',
      options: { conversationId: 'conversation', userId: 'owner' },
    }),
  });
  let reentered: Promise<void> | undefined;
  lease.signal.addEventListener(
    'abort',
    () => {
      reentered = owner.pause();
      void reentered.catch(() => {});
    },
    { once: true },
  );
  const close = vi.spyOn(DatabaseSync.prototype, 'close');
  // The final checkpoint's real worker ends before it has done anything. The
  // database file stays where it is: Windows can't rename an open one.
  let stopped = false;
  const listen = Worker.prototype.once;
  const once = vi.spyOn(Worker.prototype, 'once').mockImplementation(function (
    this: Worker,
    event,
    listener,
  ) {
    listen.call(this, event, listener);
    if (event === 'exit') {
      // `terminate` listens for the exit too.
      once.mockRestore();
      stopped = true;
      void this.terminate();
    }
    return this;
  });
  try {
    const closing = owner.pause();
    await Promise.allSettled([closing, reentered]);
    await expect(closing).rejects.toThrow('DURABLE_AGENT_CHECKPOINT_CLOSED');
    expect(reentered).toBe(closing);
    expect(stopped).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(close.mock.contexts[0]).toHaveProperty('isOpen', false);
    await expect(owner.pause()).rejects.toThrow(
      'DURABLE_AGENT_CHECKPOINT_CLOSED',
    );
    const replacement = stationAgentRuntimeOwner(home);
    try {
      expect(replacement).not.toBe(owner);
      expect(replacement.read('conversation', 'turn')?.turn.state).toBe(
        'running',
      );
      await expect(
        replacement.runtime.recover(
          {
            scopeId: 'station',
            conversationId: 'conversation',
            invocationId: 'turn',
          },
          () => true,
        ),
      ).resolves.toMatchObject({ key: { invocationId: 'turn' } });
      await expect(owner.pause()).rejects.toThrow(
        'DURABLE_AGENT_CHECKPOINT_CLOSED',
      );
      expect(stationAgentRuntimeOwner(home)).toBe(replacement);
    } finally {
      await replacement.pause();
    }
  } finally {
    once.mockRestore();
    close.mockRestore();
    await owner.pause().catch(() => {});
  }
});
