import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectTaskRoomGrant } from '@kontourai/station-contracts/project-task-room';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import type { SharedTaskRoomTurn } from '../shared-task-room-turn.js';

const makeTempDir = trackTempDirs();
const path = () => join(makeTempDir('shared-room-turn-'), 'events.sqlite');
const current = () => true;

function turn(store: EventStore): SharedTaskRoomTurn {
  const epoch = store.eventStreamEpoch();
  return {
    sessionId: 'origin',
    turnId: 'turn-a',
    claimId: 'once',
    roomProjectId: 'project-slug',
    shareId: 'share',
    thread: {
      projectId: 'canonical-project',
      taskId: 'task-a',
      taskCreatedAt: '2026-11-03T00:00:00.000Z',
      conversationId: 'conversation',
      originSessionId: 'origin',
    },
    actorId: 'alice',
    operationId: 'op-a',
    inputDigest: 'a'.repeat(64),
    inferenceDigest: 'b'.repeat(64),
    agentId: 'editor',
    modelId: 'chosen-model',
    definitionFingerprint: `sha256:${'c'.repeat(64)}`,
    computeDigest: 'd'.repeat(64),
    agent: {
      kind: 'agent',
      subject: 'editor',
      epoch,
      generation: 2,
      digest: 'e'.repeat(64),
    },
    compute: {
      kind: 'provider',
      subject: 'provider-a',
      epoch,
      generation: 5,
      digest: 'f'.repeat(64),
    },
  };
}
function next(input: SharedTaskRoomTurn): SharedTaskRoomTurn {
  return {
    ...input,
    turnId: 'turn-b',
    claimId: 'claim-b',
    operationId: 'op-b',
    actorId: 'bob',
    inputDigest: '0'.repeat(64),
    inferenceDigest: '1'.repeat(64),
  };
}
function personal(input: SharedTaskRoomTurn) {
  return {
    sessionId: input.sessionId,
    projectId: input.roomProjectId,
    taskId: input.thread.taskId,
  };
}

test('reopens exact shared turns for distinct authors without exposing the session to personal invocation', async () => {
  const file = path();
  const original = new EventStore(file);
  const a = turn(original);
  try {
    expect(await original.bindSharedTaskRoomTurn(a, current)).toEqual({
      kind: 'bound',
    });
    expect(
      original.readSharedTaskRoomTurn(a.sessionId, 'unknown'),
    ).toBeUndefined();
    expect(
      original.readProjectTaskRoomExecutionBinding(a.sessionId),
    ).toBeUndefined();
    expect(await original.bindProjectTaskRoomExecution(personal(a))).toEqual({
      kind: 'conflict',
    });
    expect(
      original
        .sessionTurnBoundaryAuthority()
        .claim(a.sessionId, '2026-11-05T12:00:00.000Z').kind,
    ).not.toBe('owner');
  } finally {
    original.close();
  }
  const store = new EventStore(file);
  try {
    expect(store.readSharedTaskRoomTurn(a.sessionId, a.turnId)).toEqual(a);
    expect(await store.bindSharedTaskRoomTurn(a, current)).toEqual({
      kind: 'bound',
    });
    const b = next(a);
    expect(await store.bindSharedTaskRoomTurn(b, current)).toEqual({
      kind: 'bound',
    });
    expect(store.readSharedTaskRoomTurn(a.sessionId, a.turnId)).toEqual(a);
    expect(store.readSharedTaskRoomTurn(b.sessionId, b.turnId)).toEqual(b);
    store.bindStreamRecoveryId(() => 'new-home');
    expect(store.readSharedTaskRoomTurn(a.sessionId, a.turnId)).toBeUndefined();
    expect(store.settleSharedTaskRoomTurn(a)).toBe(false);
    expect(await store.bindSharedTaskRoomTurn(a, current)).toEqual({
      kind: 'unavailable',
    });
  } finally {
    store.close();
  }
});

test('one claim, operation or turn cannot be assigned to another execution or reused under a changed share, incarnation or compute generation', async () => {
  const file = path();
  const first = new EventStore(file);
  const second = new EventStore(file);
  try {
    const a = turn(first),
      b = next(a);
    const [bound, conflict] = await Promise.all([
      first.bindSharedTaskRoomTurn(a, current),
      second.bindSharedTaskRoomTurn({ ...b, claimId: a.claimId }, current),
    ]);
    expect(bound).toEqual({ kind: 'bound' });
    expect(conflict).toEqual({ kind: 'conflict' });
    for (const change of [
      { ...a, sessionId: 'retargeted' },
      { ...a, actorId: 'mallory' },
      { ...a, inputDigest: '0'.repeat(64) },
      { ...a, inferenceDigest: '1'.repeat(64) },
      { ...b, operationId: a.operationId, actorId: a.actorId },
      { ...b, turnId: a.turnId },
      { ...b, shareId: 'new-share' },
      { ...b, roomProjectId: a.thread.projectId },
      {
        ...b,
        thread: { ...a.thread, taskCreatedAt: '2026-11-04T00:00:00.000Z' },
      },
      { ...b, thread: { ...a.thread, conversationId: 'other' } },
      { ...b, modelId: 'replacement' },
      { ...b, agent: { ...a.agent, generation: 3 } },
      { ...b, compute: { ...a.compute, generation: 6 } },
    ])
      expect(await second.bindSharedTaskRoomTurn(change, current)).toEqual({
        kind: 'conflict',
      });
    expect(first.readSharedTaskRoomTurn(b.sessionId, b.turnId)).toBeUndefined();
    expect(first.readSharedTaskRoomTurn(a.sessionId, a.turnId)).toEqual(a);
    expect(await first.bindSharedTaskRoomTurn(b, current)).toEqual({
      kind: 'bound',
    });
  } finally {
    first.close();
    second.close();
  }
});

test('upgrades an existing personal room binding without letting it authorize a shared turn, or adopting a private transcript', async () => {
  const file = path();
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE project_task_room_execution_bindings(session_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,task_id TEXT NOT NULL);
   INSERT INTO project_task_room_execution_bindings VALUES('origin','project-slug','task-a')`);
  legacy.close();
  const store = new EventStore(file);
  try {
    const input = turn(store);
    expect(await store.bindProjectTaskRoomExecution(personal(input))).toEqual({
      kind: 'bound',
    });
    expect(await store.bindSharedTaskRoomTurn(input, current)).toEqual({
      kind: 'conflict',
    });
    expect(
      store.readSharedTaskRoomTurn(input.sessionId, input.turnId),
    ).toBeUndefined();
    expect(store.readProjectTaskRoomExecutionBinding(input.sessionId)).toEqual({
      projectId: input.roomProjectId,
      taskId: input.thread.taskId,
    });
    store.appendEvent({
      method: 'session.exited',
      provider: 'claude',
      eventId: 'private-end',
      threadId: 'private',
      sessionId: 'private',
      createdAt: '2026-11-02T00:00:00.000Z',
      exitCode: 0,
    });
    const attempted = {
      ...input,
      sessionId: 'private',
      thread: { ...input.thread, originSessionId: 'private' },
    };
    expect(await store.bindSharedTaskRoomTurn(attempted, current)).toEqual({
      kind: 'unavailable',
    });
    expect(
      store.readSharedTaskRoomTurn('private', input.turnId),
    ).toBeUndefined();
  } finally {
    store.close();
  }
});

test('rechecks approval on lock contention and rolls back both writes when turn insertion fails', async () => {
  const file = path();
  const store = new EventStore(file);
  const other = new DatabaseSync(file);
  try {
    const input = turn(store);
    let active = true;
    other.exec('BEGIN IMMEDIATE');
    const write = store.bindSharedTaskRoomTurn(input, () => active);
    active = false;
    other.exec('ROLLBACK');
    expect(await write).toEqual({ kind: 'unavailable' });
    expect(
      store.readSharedTaskRoomTurn(input.sessionId, input.turnId),
    ).toBeUndefined();
    const extra = { ...input, credentials: 'secret' };
    expect(await store.bindSharedTaskRoomTurn(extra, current)).toEqual({
      kind: 'unavailable',
    });
    other.exec(
      "CREATE TRIGGER stop_shared_insert BEFORE INSERT ON project_task_room_shared_turns BEGIN SELECT RAISE(ABORT,'forced'); END",
    );
    expect(await store.bindSharedTaskRoomTurn(input, current)).toEqual({
      kind: 'unavailable',
    });
    expect(
      other
        .prepare(
          'SELECT 1 FROM project_task_room_execution_bindings WHERE session_id=?',
        )
        .get(input.sessionId),
    ).toBeUndefined();
    other.exec('DROP TRIGGER stop_shared_insert');
    expect(await store.bindSharedTaskRoomTurn(input, current)).toEqual({
      kind: 'bound',
    });
    other.exec("UPDATE project_task_room_shared_turns SET binding_json='{}'");
    expect(store.settleSharedTaskRoomTurn(input)).toBe(false);
    expect(
      store.readSharedTaskRoomTurn(input.sessionId, input.turnId),
    ).toBeUndefined();
    expect(await store.bindSharedTaskRoomTurn(input, current)).toEqual({
      kind: 'conflict',
    });
    expect(
      store.readProjectTaskRoomExecutionBinding(input.sessionId),
    ).toBeUndefined();
    expect(await store.bindProjectTaskRoomExecution(personal(input))).toEqual({
      kind: 'conflict',
    });
  } finally {
    other.close();
    store.close();
  }
});

test('a source transfer waits for every exact shared settlement, including bindings from before the pending marker', async () => {
  const file = path();
  const original = new EventStore(file);
  const a = turn(original);
  try {
    expect(await original.bindSharedTaskRoomTurn(a, current)).toEqual({
      kind: 'bound',
    });
  } finally {
    original.close();
  }
  const legacy = new DatabaseSync(file);
  try {
    legacy.exec(
      'ALTER TABLE project_task_room_shared_turns DROP COLUMN execution_pending',
    );
  } finally {
    legacy.close();
  }
  const store = new EventStore(file);
  const scope = {
    projectId: a.roomProjectId,
    projectSlug: a.roomProjectId,
    taskId: a.thread.taskId,
  };
  const grant = <K extends 'discover' | 'home-transfer'>(capability: K) =>
    Object.freeze({
      schemaVersion: 'station.project-task-room-grant/v1',
      capability,
      opaqueToken: 'room-test',
    }) as ProjectTaskRoomGrant<K>;
  const room = store.createProjectTaskRoomHistory({
    capabilities: {
      async resolve({ required, grant: presented }) {
        if (
          presented.capability !== required ||
          presented.opaqueToken !== 'room-test'
        )
          return { kind: 'denied' };
        return {
          kind: 'granted',
          receipt: {
            receiptId: 'local-receipt',
            capability: required,
            scope,
            principal: {
              kind: 'operator',
              operatorId: 'owner',
              deviceId: 'device',
            },
            policyRevision: 'policy',
          },
        };
      },
    },
  });
  const seal = () =>
    room.sealSource({
      grant: grant('home-transfer'),
      operationId: 'seal',
      sourceHomeRef: 'original',
      targetHomeRef: 'target',
    });
  try {
    expect(await room.open({ grant: grant('discover') })).toMatchObject({
      kind: 'opened',
    });
    expect(await seal()).toEqual({ kind: 'execution-pending' });
    const b = next(a);
    expect(await store.bindSharedTaskRoomTurn(b, current)).toEqual({
      kind: 'bound',
    });
    expect(store.settleSharedTaskRoomTurn({ ...a, claimId: b.claimId })).toBe(
      false,
    );
    expect(
      store.settleSharedTaskRoomTurn({
        ...a,
        inferenceDigest: b.inferenceDigest,
      }),
    ).toBe(false);
    expect(
      store.settleSharedTaskRoomTurn({
        ...a,
        compute: { ...a.compute, generation: 9 },
      }),
    ).toBe(false);
    const peer = new EventStore(file);
    try {
      expect(peer.settleSharedTaskRoomTurn(b)).toBe(true);
      expect(store.settleSharedTaskRoomTurn(b)).toBe(true);
      expect(await peer.bindSharedTaskRoomTurn(b, current)).toEqual({
        kind: 'unavailable',
      });
    } finally {
      peer.close();
    }
    expect(await seal()).toEqual({ kind: 'execution-pending' });
    const writer = new DatabaseSync(file);
    try {
      writer.exec('BEGIN IMMEDIATE');
      expect(store.settleSharedTaskRoomTurn(a)).toBe(false);
      writer.exec('ROLLBACK');
    } finally {
      writer.close();
    }
    expect(await seal()).toEqual({ kind: 'execution-pending' });
    expect(store.settleSharedTaskRoomTurn(a)).toBe(true);
    expect(store.readSharedTaskRoomTurn(a.sessionId, a.turnId)).toEqual(a);
    expect(await seal()).toMatchObject({ kind: 'sealed' });
    expect(store.readSharedTaskRoomTurn(a.sessionId, a.turnId)).toBeUndefined();
    expect(await store.bindSharedTaskRoomTurn(a, current)).toEqual({
      kind: 'unavailable',
    });
  } finally {
    await room.close();
    store.close();
  }
  const restarted = new EventStore(file);
  try {
    expect(restarted.settleSharedTaskRoomTurn(a)).toBe(true);
    const fresh = {
      ...next(a),
      turnId: 'fresh',
      operationId: 'fresh',
      claimId: 'fresh',
    };
    expect(await restarted.bindSharedTaskRoomTurn(fresh, current)).toEqual({
      kind: 'unavailable',
    });
    expect(
      restarted.readSharedTaskRoomTurn(a.sessionId, a.turnId),
    ).toBeUndefined();
  } finally {
    restarted.close();
  }
});
