import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ensureRunnerCapacity } from '../../../domain/migrations/033-runner-capacity.js';
import { EventStore } from '../event-store.js';
import { captureTurnIntent } from '../prepared-turn-intent.js';
import { RunnerCapacityStore } from '../runner-capacity.js';

const makeTempDir = trackTempDirs();
const now = () => new Date().toISOString();
const limited = { expectedRevision: 0, maxConcurrent: 1, draining: false };

function reserve(store: EventStore, threadId: string, portableRunner = true) {
  const authority = store.sessionTurnBoundaryAuthority();
  const owned = authority.reserve!(threadId, now());
  if (owned.kind !== 'owner') throw new Error('Expected to own the turn');
  const capture = captureTurnIntent(
    { threadId, input: 'work' },
    { binding: {}, requiresFreshCompanions: portableRunner },
  );
  const claim = owned.claim;
  const prepare = () =>
    claim.prepareIntent!(
      portableRunner ? { ...capture, portableRunner: true } : capture,
      undefined,
      now(),
    );
  const terminal = (
    target: EventStore,
    invocationId = capture.intent.invocationId,
  ) => {
    const event: CanonicalRuntimeEvent = {
      eventId: `done-${invocationId}`,
      provider: 'claude',
      threadId,
      method: 'turn.completed',
      turnId: 'provider-id',
      invocationId,
      createdAt: now(),
      outputText: 'done',
    };
    target.appendEvent(event);
    expect(target.sessionTurnBoundaryAuthority().observe(event)).toEqual({
      kind: 'applied',
    });
  };
  return { claim, prepare, terminal };
}

describe('portable runner slots on the durable provider boundary', () => {
  test('independent writers serialize policy edits and turn preparation without counting ordinary work', () => {
    const file = join(makeTempDir('runner-writers-'), 'store.db');
    const first = new EventStore(file);
    const second = new EventStore(file);
    try {
      const a = first.runnerCapacity;
      const b = second.runnerCapacity;
      expect(a.read()).toMatchObject({
        revision: 0,
        maxConcurrent: null,
        active: 0,
        available: null,
        draining: false,
      });
      expect(a.update(limited, () => false)).toBe('forbidden');
      expect(b.update(limited, () => true)).toMatchObject({
        revision: 1,
        available: 1,
      });
      expect(a.update(limited, () => true)).toBe('conflict');
      const one = reserve(first, 'one');
      const two = reserve(second, 'two');
      expect(one.prepare()).toEqual({ kind: 'applied' });
      expect(two.prepare).toThrow(
        expect.objectContaining({ code: 'receiver_capacity_exhausted' }),
      );
      expect(two.claim.notInvoked()).toEqual({ kind: 'applied' });
      const ordinary = reserve(second, 'ordinary', false);
      expect(ordinary.prepare()).toEqual({ kind: 'applied' });
      expect(ordinary.claim.beginInvocation(now())).toEqual({
        kind: 'applied',
      });
      expect(one.claim.beginInvocation(now())).toEqual({ kind: 'applied' });
      expect(one.claim.accepted('provider-id', now())).toEqual({
        kind: 'applied',
      });
      expect(a.read()).toMatchObject({
        active: 1,
        unresolved: 0,
        available: 0,
      });
      one.terminal(second, 'wrong-invocation');
      expect(b.read().active).toBe(1);
      expect(
        b.update(
          { ...limited, expectedRevision: 1, draining: true },
          () => true,
        ),
      ).toMatchObject({ active: 1, draining: true });
      one.terminal(first);
      expect(a.read()).toMatchObject({
        active: 0,
        available: 0,
        draining: true,
      });
      const blocked = reserve(first, 'blocked');
      expect(blocked.prepare).toThrow(
        expect.objectContaining({ code: 'receiver_draining' }),
      );
      expect(blocked.claim.notInvoked()).toEqual({ kind: 'applied' });
      expect(
        a.update({ ...limited, expectedRevision: 2 }, () => true),
      ).toMatchObject({ available: 1 });
      const retry = reserve(second, 'blocked');
      expect(retry.prepare()).toEqual({ kind: 'applied' });
      expect(retry.claim.beginInvocation(now())).toEqual({ kind: 'applied' });
      expect(retry.claim.recordDefinitiveRefusal!(now())).toEqual({
        kind: 'applied',
      });
      expect(a.read()).toMatchObject({ active: 0, available: 1 });
    } finally {
      second.close();
      first.close();
    }
  });

  test('uncertain invocation and policy survive reopening until matching terminal evidence', () => {
    const file = join(makeTempDir('runner-restart-'), 'store.db');
    const initial = new EventStore(file);
    const turn = reserve(initial, 'uncertain');
    try {
      expect(initial.runnerCapacity.update(limited, () => true)).toMatchObject({
        available: 1,
      });
      expect(turn.prepare()).toEqual({ kind: 'applied' });
      expect(turn.claim.beginInvocation(now())).toEqual({ kind: 'applied' });
      expect(turn.claim.indeterminate(now())).toEqual({ kind: 'applied' });
      expect(initial.runnerCapacity.read()).toMatchObject({
        active: 1,
        unresolved: 1,
        available: 0,
      });
    } finally {
      initial.close();
    }
    const reopened = new EventStore(file);
    try {
      expect(reopened.runnerCapacity.read()).toMatchObject({
        active: 1,
        unresolved: 1,
        available: 0,
        revision: 1,
      });
      const blocked = reserve(reopened, 'blocked');
      expect(blocked.prepare).toThrow(
        expect.objectContaining({ code: 'receiver_capacity_exhausted' }),
      );
      turn.terminal(reopened);
      expect(reopened.runnerCapacity.read()).toMatchObject({
        active: 0,
        unresolved: 0,
        available: 1,
      });
      expect(blocked.prepare()).toEqual({ kind: 'applied' });
    } finally {
      reopened.close();
    }
  });

  test('an online SQLite backup restores paused admission and an uncertain turn without opening a free slot', async () => {
    const root = makeTempDir('runner-restore-');
    const file = join(root, 'source.db');
    const snapshot = join(root, 'snapshot.db');
    const source = new EventStore(file);
    const reader = new DatabaseSync(file, { readOnly: true });
    try {
      const work = reserve(source, 'in-flight');
      expect(work.prepare()).toEqual({ kind: 'applied' });
      expect(work.claim.beginInvocation(now())).toEqual({ kind: 'applied' });
      expect(work.claim.indeterminate(now())).toEqual({ kind: 'applied' });
      expect(
        source.runnerCapacity.update(
          { ...limited, draining: true },
          () => true,
        ),
      ).toMatchObject({ revision: 1 });
      await backup(reader, snapshot);
    } finally {
      reader.close();
      source.close();
    }
    const restored = new EventStore(snapshot);
    try {
      expect(restored.runnerCapacity.read()).toMatchObject({
        active: 1,
        unresolved: 1,
        available: 0,
        draining: true,
        revision: 1,
      });
      expect(reserve(restored, 'paused').prepare).toThrow(
        expect.objectContaining({ code: 'receiver_draining' }),
      );
      expect(
        restored.runnerCapacity.update(
          { ...limited, expectedRevision: 1 },
          () => true,
        ),
      ).toMatchObject({ available: 0 });
      expect(reserve(restored, 'full').prepare).toThrow(
        expect.objectContaining({ code: 'receiver_capacity_exhausted' }),
      );
    } finally {
      restored.close();
    }
  });

  test('rebuilding an older prepared boundary retains exact runner slots and the operator policy', () => {
    const file = join(makeTempDir('runner-rebuild-'), 'store.db');
    const original = new EventStore(file);
    try {
      // No session event can reconstruct the marker on this prepared turn.
      expect(reserve(original, 'portable').prepare()).toEqual({
        kind: 'applied',
      });
      expect(reserve(original, 'ordinary', false).prepare()).toEqual({
        kind: 'applied',
      });
      expect(
        original.runnerCapacity.update(
          { ...limited, draining: true },
          () => true,
        ),
      ).toMatchObject({ revision: 1, active: 1 });
    } finally {
      original.close();
    }
    const predecessor = new DatabaseSync(file);
    try {
      predecessor.exec(
        'ALTER TABLE orchestration_turn_boundaries DROP COLUMN prepared_settlement',
      );
    } finally {
      predecessor.close();
    }
    const reopened = new EventStore(file);
    try {
      expect(reopened.runnerCapacity.read()).toMatchObject({
        revision: 1,
        maxConcurrent: 1,
        draining: true,
        active: 1,
        available: 0,
      });
      expect(
        reopened['db']
          .prepare(
            'SELECT thread_id, portable_runner FROM orchestration_turn_boundaries ORDER BY thread_id',
          )
          .all(),
      ).toEqual([
        { thread_id: 'ordinary', portable_runner: 0 },
        { thread_id: 'portable', portable_runner: 1 },
      ]);
    } finally {
      reopened.close();
    }
  });

  test('upgrading a home counts existing portable work without forgetting the limit on reopen', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE orchestration_turn_boundaries (boundary_id TEXT PRIMARY KEY, thread_id TEXT, purpose TEXT, state TEXT);
        CREATE TABLE orchestration_events (thread_id TEXT, method TEXT, payload TEXT);
        INSERT INTO orchestration_turn_boundaries VALUES
          ('portable-a','a','turn','accepted'), ('portable-b','b','turn','indeterminate'),
          ('retired','a','turn','settled'), ('local','c','turn','accepted'), ('dispatch','a','task-dispatch','invoking');
        INSERT INTO orchestration_events VALUES
          ('a','session.started','{"metadata":{"portableExecutionConsent":{"resourceId":"repo"}}}'),
          ('a','session.configured','{"metadata":{}}'),
          ('b','session.configured','{"metadata":{"portableExecutionConsent":{"resourceId":"repo"}}}'),
          ('c','session.started','{"metadata":{}}');
      `);
      ensureRunnerCapacity(db);
      const capacity = new RunnerCapacityStore(db);
      expect(capacity.update(limited, () => true)).toMatchObject({
        active: 2,
        unresolved: 1,
        maxConcurrent: 1,
        available: 0,
        revision: 1,
      });
      // Recover a previous rebuild that lost the marker but left the policy.
      db.exec(
        'ALTER TABLE orchestration_turn_boundaries DROP COLUMN portable_runner',
      );
      ensureRunnerCapacity(db);
      ensureRunnerCapacity(db);
      expect(capacity.read()).toMatchObject({
        active: 2,
        unresolved: 1,
        maxConcurrent: 1,
        available: 0,
        revision: 1,
      });
    } finally {
      db.close();
    }
  });

  test('missing policy refuses portable work and cannot silently reset a limit', () => {
    const store = new EventStore(':memory:');
    try {
      store['db'].exec(`
        DELETE FROM orchestration_runner_policy;
        ALTER TABLE orchestration_turn_boundaries DROP COLUMN portable_runner;
      `);
      ensureRunnerCapacity(store['db']);
      expect(() => store.runnerCapacity.read()).toThrow(
        expect.objectContaining({ code: 'receiver_capacity_unavailable' }),
      );
      expect(reserve(store, 'blocked').prepare).toThrow(
        expect.objectContaining({ code: 'receiver_capacity_unavailable' }),
      );
      expect(reserve(store, 'ordinary', false).prepare()).toEqual({
        kind: 'applied',
      });
    } finally {
      store.close();
    }
  });
});
