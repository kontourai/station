import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { channelProposalDigestInput } from '@kontourai/station-contracts/channel-log';
import {
  isProjectTaskRoomAppendReceipt,
  type ProjectTaskRoomAppendReceipt,
  type ProjectTaskRoomGrant,
  type ProjectTaskRoomGrantKind,
} from '@kontourai/station-contracts/project-task-room';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureOwnedProcessOutput,
  executeOwnedProcess,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../../../../scripts/lib/owned-process.mjs';
import { removeTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import {
  plannedHomeAdmissionIdentifier,
  readPlannedHomeAdmissionJournal,
} from '../planned-home-admission-schema.js';
import { createPlannedHomeAdmissionStore } from '../planned-home-admission-store.js';
import { createAuthorizedSqlitePlannedHomeTransferStore } from '../planned-home-transfer-store.js';
import { projectTaskRoomReceiptLookupIdentifier } from '../project-task-room-append-receipt.js';
import {
  createProjectTaskRoomHistoryForTest,
  PROJECT_TASK_ROOM_LIMITS,
  type ProjectTaskRoomCapabilityAuthority,
  type ProjectTaskRoomWriteAdmissionPort,
  projectTaskRoomChannelId,
  sqliteLockWaitMs,
} from '../project-task-room-history.js';
import { createProjectTaskRoomWorkingState } from '../project-task-room-working-state.js';
import { SessionExecutionCoordinator } from '../session-execution-coordinator.js';
import { runSessionStartWithBoundary } from '../session-turn-boundary-binding.js';

const workerConstructions = vi.hoisted(() => ({ count: 0 }));
// Track construction while retaining the real worker and SQLite implementation.
vi.mock('node:worker_threads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:worker_threads')>();
  return {
    ...actual,
    Worker: new Proxy(actual.Worker, {
      construct(target, args, newTarget) {
        workerConstructions.count += 1;
        return Reflect.construct(target, args, newTarget);
      },
    }),
  };
});

function delayWorkerTermination() {
  const terminate = Worker.prototype.terminate;
  let release!: () => void;
  let started!: () => void;
  let termination: Promise<number> | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const spy = vi
    .spyOn(Worker.prototype, 'terminate')
    .mockImplementationOnce(function (this: Worker) {
      started();
      termination = gate.then(() => terminate.call(this));
      return termination;
    });
  return {
    entered,
    release,
    async finish() {
      release();
      await termination;
      spy.mockRestore();
    },
  };
}

const TEST_RETENTION = 16;
function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortJson((value as Record<string, unknown>)[key])]),
    );
  return value;
}
const canonical = (value: unknown): string => JSON.stringify(sortJson(value));
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (
    path: string,
    options?: { timeout?: number },
  ) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run(...args: unknown[]): unknown;
      get(...args: unknown[]): unknown;
      all(...args: unknown[]): unknown[];
    };
    close(): void;
  };
};
const directories: string[] = [];
const scope = {
  projectId: '7188ca57-2ddc-4b70-9792-bb7f9a5f76a1',
  projectSlug: 'canonical-project',
  taskId: 'task-a',
};
function databasePath() {
  const directory = mkdtempSync(join(tmpdir(), 'station-room-v2-'));
  directories.push(directory);
  return join(directory, 'orchestration.sqlite');
}
function grant<K extends ProjectTaskRoomGrantKind>(
  capability: K,
  token = 'valid',
): ProjectTaskRoomGrant<K> {
  return Object.freeze({
    schemaVersion: 'station.project-task-room-grant/v1',
    capability,
    opaqueToken: token,
  }) as ProjectTaskRoomGrant<K>;
}
const capabilities: ProjectTaskRoomCapabilityAuthority = {
  async resolve({ grant: presented, required }) {
    if (presented.opaqueToken === 'missing') return { kind: 'not-found' };
    if (presented.opaqueToken !== 'valid' || presented.capability !== required)
      return { kind: 'denied' };
    return {
      kind: 'granted',
      receipt: {
        receiptId: `receipt-${required}`,
        capability: required,
        scope,
        principal: {
          kind: 'operator',
          operatorId: 'operator',
          deviceId: 'device',
        },
        policyRevision: 'policy-1',
      },
    };
  },
};
function history(
  path = databasePath(),
  options: Partial<
    Parameters<typeof createProjectTaskRoomHistoryForTest>[0]
  > = {},
) {
  return createProjectTaskRoomHistoryForTest({
    databasePath: path,
    capabilities,
    limits: {
      retentionRecords: TEST_RETENTION,
      retentionBytes: 1024 * 1024,
      maxIdentities: 4_096,
    },
    ...options,
  });
}
const message = (proposalId: string, text = proposalId) => ({
  grant: grant('message-write'),
  intent: {
    proposalId,
    occurredAt: '2026-08-16T00:00:00.000Z',
    correlationId: 'corr',
    body: { kind: 'human-message' as const, text },
  },
});
function rewriteCommittedRecord(
  path: string,
  proposalId: string,
  mutate: (record: any) => void,
) {
  const db = new DatabaseSync(path);
  const row = db
    .prepare(
      'SELECT channel_id,record_json FROM project_task_room_records WHERE proposal_id=?',
    )
    .get(proposalId) as { channel_id: string; record_json: string };
  const identity = db
    .prepare(
      'SELECT receipt_json FROM project_task_room_identities WHERE proposal_id=?',
    )
    .get(proposalId) as { receipt_json: string };
  const record = JSON.parse(row.record_json);
  mutate(record);
  record.envelope.proposalDigest = sha(
    channelProposalDigestInput(record.envelope.proposal),
  );
  const payload = record.envelope.proposal.body;
  const semantic = {
    schemaVersion: 'station.project-task-room-proposal-semantics/v1',
    scope: payload.scope,
    channelId: row.channel_id,
    epoch: record.envelope.epoch,
    proposalId,
    occurredAt: record.envelope.proposal.happenedAt,
    principal: payload.principal,
    ...(payload.correlationId ? { correlationId: payload.correlationId } : {}),
    ...(payload.causationId ? { causationId: payload.causationId } : {}),
    body: payload.body,
    grantReceipt: payload.grantReceipt,
  };
  const proposalDigest = sha(canonical(semantic));
  const envelopeDigest = sha(canonical(record.envelope));
  const genesis = sha(`room-genesis:${row.channel_id}`);
  const checkpointDigest = sha(`${genesis}\u0000${envelopeDigest}`);
  record.checkpointDigest = checkpointDigest;
  const recordJson = canonical(record);
  const receipt = JSON.parse(identity.receipt_json);
  receipt.proposalDigest = proposalDigest;
  receipt.envelopeDigest = envelopeDigest;
  receipt.checkpoint.checkpointDigest = checkpointDigest;
  const receiptJson = canonical(receipt);
  db.prepare(
    `UPDATE project_task_room_records
     SET proposal_digest=?,envelope_digest=?,checkpoint_digest=?,record_json=?,record_bytes=?
     WHERE proposal_id=?`,
  ).run(
    proposalDigest,
    envelopeDigest,
    checkpointDigest,
    recordJson,
    Buffer.byteLength(recordJson),
    proposalId,
  );
  db.prepare(
    `UPDATE project_task_room_heads
     SET head_envelope_digest=?,head_checkpoint_digest=?`,
  ).run(envelopeDigest, checkpointDigest);
  db.prepare(
    `UPDATE project_task_room_identities
     SET proposal_digest=?,envelope_digest=?,checkpoint_digest=?,receipt_json=?,receipt_bytes=?,receipt_digest=?
     WHERE proposal_id=?`,
  ).run(
    proposalDigest,
    envelopeDigest,
    checkpointDigest,
    receiptJson,
    Buffer.byteLength(receiptJson),
    sha(receiptJson),
    proposalId,
  );
  db.close();
}
afterEach(() => {
  removeTempDirs(directories.splice(0));
});

describe('ProjectTaskRoomHistory v2', () => {
  it('keeps the production async-history horizon distinct from test retention', () => {
    expect(PROJECT_TASK_ROOM_LIMITS.retentionRecords).toBe(10_000);
    expect(PROJECT_TASK_ROOM_LIMITS.retentionBytes).toBe(64 * 1024 * 1024);
    expect(PROJECT_TASK_ROOM_LIMITS.maxIdentities).toBeGreaterThan(
      PROJECT_TASK_ROOM_LIMITS.retentionRecords,
    );
  });

  it('applies the independent retained-byte horizon in the test adapter', async () => {
    const room = history(databasePath(), {
      limits: {
        retentionRecords: TEST_RETENTION,
        retentionBytes: 48 * 1024,
        maxIdentities: 4_096,
      },
    });
    await room.open({ grant: grant('discover') });
    for (let index = 0; index < 8; index += 1)
      await room.append(message(`bytes-${index}`, 'x'.repeat(8_000)));
    await expect(
      room.read({ grant: grant('history-read') }),
    ).resolves.toMatchObject({ kind: 'gap' });
    await room.close();
  });

  it('returns 100 tiny records without exhausting the schema-derived item budget', async () => {
    const room = history(databasePath(), {
      limits: {
        retentionRecords: 200,
        retentionBytes: 64 * 1024 * 1024,
        maxIdentities: 1_000,
      },
    });
    await room.open({ grant: grant('discover') });
    for (let index = 0; index < 100; index += 1)
      await room.append(message(`t${index}`, 'x'));
    const page = await room.read({ grant: grant('history-read'), limit: 100 });
    expect(page).toMatchObject({ kind: 'available', hasMore: false });
    if (page.kind === 'available') expect(page.records).toHaveLength(100);
    await room.close();
  });

  it('pages worst-case agent outcome links at the byte ceiling without item-budget failure', async () => {
    const large = 'x'.repeat(240);
    const authority: ProjectTaskRoomCapabilityAuthority = {
      async resolve({ required }) {
        return {
          kind: 'granted',
          receipt: {
            receiptId: `${required}-${large}`,
            capability: required,
            scope,
            principal: {
              kind: 'agent',
              agentId: `agent-${large}`,
              ownerOperatorId: `owner-${large}`,
              deviceId: `device-${large}`,
              authorizationReceiptId: `auth-${large}`,
            },
            policyRevision: `policy-${large}`,
          },
        };
      },
    };
    const room = history(databasePath(), {
      capabilities: authority,
      agents: {
        async revalidate(receipt) {
          return {
            kind: 'authorized',
            principal: receipt.principal as Extract<
              typeof receipt.principal,
              { kind: 'agent' }
            >,
          };
        },
      },
      links: {
        async resolve({ kind }) {
          return {
            kind: 'resolved',
            link: {
              schemaVersion: 'station.project-task-room-resolved-link/v1',
              kind,
              stableId: `stable-${large}`,
              digest: `digest-${large}`,
              authorityReceiptId: `receipt-${large}`,
            },
          };
        },
      },
      limits: {
        retentionRecords: 200,
        retentionBytes: 64 * 1024 * 1024,
        maxIdentities: 1_000,
      },
    });
    await room.open({ grant: grant('discover') });
    for (let index = 0; index < 100; index += 1)
      await room.append({
        grant: grant('agent-publish'),
        intent: {
          proposalId: `worst-${index}`,
          occurredAt: '2026-08-16T00:00:00.000Z',
          correlationId: `corr-${large}`,
          causationId: `cause-${large}`,
          body: {
            kind: 'outcome-link',
            linkKind: 'receipt',
            reference: `ref-${large}`,
          },
        },
      });
    const first = await room.read({ grant: grant('history-read'), limit: 100 });
    expect(first).toMatchObject({ kind: 'available', hasMore: true });
    if (first.kind !== 'available' || !first.nextCursor)
      throw new Error('expected byte-bounded continuation');
    expect(first.records.length).toBeGreaterThan(0);
    expect(first.records.length).toBeLessThan(100);
    await expect(
      room.read({ grant: grant('history-read'), cursor: first.nextCursor }),
    ).resolves.toMatchObject({ kind: 'available' });
    await room.close();
  });
  it('implements revalidated, exact-capability grants and hides missing/foreign authority', async () => {
    const room = history();
    await expect(
      room.open({ grant: grant('discover') }),
    ).resolves.toMatchObject({ kind: 'opened', scope, assurance: 'L0' });
    await expect(
      room.open({ grant: grant('discover', 'missing') }),
    ).resolves.toEqual({ kind: 'not-found' });
    await expect(
      room.append({
        grant: grant('lifecycle-append') as any,
        intent: message('wrong').intent,
      }),
    ).resolves.toEqual({ kind: 'denied' });
    const forged = Object.freeze({
      schemaVersion: 'station.project-task-room-grant/v1',
      capability: 'message-write',
      opaqueToken: 'forged',
    }) as ProjectTaskRoomGrant<'message-write'>;
    await expect(
      room.append({ grant: forged, intent: message('forged').intent }),
    ).resolves.toEqual({ kind: 'denied' });
    await room.close();
  });

  it('returns a byte-stable receipt for an exact duplicate and conflicts on any semantic change', async () => {
    const path = databasePath();
    const room = history(path);
    await room.open({ grant: grant('discover') });
    const first = await room.append(message('same', 'hello'));
    const duplicate = await room.append(message('same', 'hello'));
    expect(first.kind).toBe('committed');
    expect(duplicate.kind).toBe('duplicate');
    if (first.kind === 'committed' && duplicate.kind === 'duplicate')
      expect(duplicate.receipt).toEqual(first.receipt);
    await expect(room.append(message('same', 'changed'))).resolves.toEqual({
      kind: 'rejected',
      reason: 'idempotency-conflict',
    });
    await room.close();
    const restarted = history(path);
    const afterRestart = await restarted.append(message('same', 'hello'));
    expect(afterRestart.kind).toBe('duplicate');
    if (duplicate.kind === 'duplicate' && afterRestart.kind === 'duplicate')
      expect(afterRestart.receipt).toEqual(duplicate.receipt);
    await restarted.close();
  });

  describe('controller-backed room write admissions', () => {
    it('preserves absent-port behavior and passes the port through EventStore composition', async () => {
      const local = history();
      await local.open({ grant: grant('discover') });
      await expect(local.append(message('local-only'))).resolves.toMatchObject({
        kind: 'committed',
      });
      await local.close();

      const path = databasePath();
      const calls: string[] = [];
      const observed: unknown[] = [];
      const orderedCapabilities: ProjectTaskRoomCapabilityAuthority = {
        async resolve(input) {
          calls.push('grant');
          return capabilities.resolve(input);
        },
      };
      const port: ProjectTaskRoomWriteAdmissionPort = {
        async begin(identity) {
          calls.push('begin');
          observed.push(identity);
          return { kind: 'admitted' };
        },
        async finish(input) {
          calls.push('finish');
          observed.push(input);
          return { kind: 'finished' };
        },
      };
      const store = new EventStore(path);
      const room = store.createProjectTaskRoomHistory({
        capabilities: orderedCapabilities,
        roomWriteAdmissions: port,
      });
      port.begin = async () => ({ kind: 'denied' });
      port.finish = async () => ({ kind: 'denied' });
      await room.open({ grant: grant('discover') });
      calls.length = 0;
      await expect(room.append(message('controlled'))).resolves.toMatchObject({
        kind: 'committed',
      });
      expect(calls).toEqual([
        'grant',
        'grant',
        'grant',
        'grant',
        'begin',
        'grant',
        'finish',
      ]);
      expect(observed[0]).toMatchObject({
        scope,
        proposalId: 'controlled',
        intentDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(observed[1]).toMatchObject({
        proposalId: 'controlled',
        receiptDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(Object.isFrozen(observed[0])).toBe(true);
      expect(Object.isFrozen((observed[0] as { scope: object }).scope)).toBe(
        true,
      );
      expect(Object.isFrozen(observed[1])).toBe(true);
      await room.close();
      expect(store.close()).toEqual({ kind: 'closed' });
    });

    it.each(['denied', 'unavailable'] as const)(
      'does not append when begin returns %s',
      async (kind) => {
        const room = history(databasePath(), {
          roomWriteAdmissions: {
            begin: async () => ({ kind }),
            finish: vi.fn(async () => ({ kind: 'finished' as const })),
          },
        });
        await room.open({ grant: grant('discover') });
        await expect(room.append(message(`begin-${kind}`))).resolves.toEqual({
          kind,
        });
        await expect(
          room.read({ grant: grant('history-read') }),
        ).resolves.toMatchObject({ kind: 'available', records: [] });
        await room.close();
      },
    );

    it('times out a late begin and rechecks local authority after an admitted begin', async () => {
      const late = history(databasePath(), {
        roomWriteAdmissionMs: 10,
        roomWriteAdmissions: {
          begin: () =>
            new Promise((resolve) =>
              setTimeout(() => resolve({ kind: 'admitted' }), 50),
            ),
          finish: vi.fn(async () => ({ kind: 'finished' as const })),
        },
      });
      await late.open({ grant: grant('discover') });
      await expect(late.append(message('late-begin'))).resolves.toEqual({
        kind: 'unavailable',
      });
      await late.close();

      let revoked = false;
      const authority: ProjectTaskRoomCapabilityAuthority = {
        async resolve({ grant: presented, required }) {
          if (revoked) return { kind: 'revoked' };
          return capabilities.resolve({ grant: presented, required });
        },
      };
      const room = history(databasePath(), {
        capabilities: authority,
        roomWriteAdmissions: {
          async begin() {
            revoked = true;
            return { kind: 'admitted' };
          },
          finish: vi.fn(async () => ({ kind: 'finished' as const })),
        },
      });
      await room.open({ grant: grant('discover') });
      await expect(
        room.append(message('revoked-after-begin')),
      ).resolves.toEqual({ kind: 'denied' });
      revoked = false;
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toMatchObject({ kind: 'available', records: [] });
      await room.close();
    });

    it('settles a durable duplicate after a lost finish acknowledgement', async () => {
      const path = databasePath();
      let beginCalls = 0;
      let finishCalls = 0;
      let centralFinished = false;
      let retainedReceiptDigest: string | undefined;
      const port: ProjectTaskRoomWriteAdmissionPort = {
        async begin() {
          beginCalls += 1;
          return centralFinished ? { kind: 'denied' } : { kind: 'admitted' };
        },
        async finish(input) {
          finishCalls += 1;
          retainedReceiptDigest ??= input.receiptDigest;
          expect(input.receiptDigest).toBe(retainedReceiptDigest);
          centralFinished = true;
          return finishCalls === 1
            ? { kind: 'unavailable' }
            : { kind: 'finished' };
        },
      };
      const room = history(path, { roomWriteAdmissions: port });
      await room.open({ grant: grant('discover') });
      await expect(room.append(message('finish-replay'))).resolves.toEqual({
        kind: 'unavailable',
      });
      await room.close();
      const reopened = history(path, { roomWriteAdmissions: port });
      await expect(
        reopened.append(message('finish-replay')),
      ).resolves.toMatchObject({
        kind: 'duplicate',
        receipt: { proposalId: 'finish-replay' },
      });
      expect(beginCalls).toBe(1);
      expect(finishCalls).toBe(2);
      await reopened.close();
    });

    it('a record written before the port exists stays retryable once a port is attached', async () => {
      const path = databasePath();
      let beginCalls = 0;
      let finishCalls = 0;

      // The room writes this record with NO port. Nothing mints an admission
      // for it, because there is nothing to ask.
      const unmanaged = history(path);
      await unmanaged.open({ grant: grant('discover') });
      await expect(
        unmanaged.append(message('predates-the-port')),
      ).resolves.toMatchObject({ kind: 'committed' });
      await unmanaged.close();

      // A home is adopted later and a port appears. `bind` requires only an
      // owner row — nothing requires the room to be empty, and adopting an
      // existing room's home is the point of a transfer. So a client's
      // idempotent retry of the pre-adoption proposal now reaches the
      // settlement path for an admission that was never begun.
      const port: ProjectTaskRoomWriteAdmissionPort = {
        async begin() {
          beginCalls += 1;
          return { kind: 'admitted' };
        },
        async finish() {
          finishCalls += 1;
          return { kind: 'nothing-to-settle' };
        },
      };
      const adopted = history(path, { roomWriteAdmissions: port });
      await adopted.open({ grant: grant('discover') });
      for (const attempt of [1, 2, 3]) {
        // The record is durably present, so every retry must keep reporting
        // the duplicate. Reporting `unavailable` would make an existing
        // record permanently unretryable — the opposite of what a write
        // fence is for — and no later call could ever change that answer.
        await expect(
          adopted.append(message('predates-the-port')),
          `attempt ${attempt}`,
        ).resolves.toMatchObject({
          kind: 'duplicate',
          receipt: { proposalId: 'predates-the-port' },
        });
      }
      // The duplicate short-circuit runs before the admit phase, so the port
      // is asked to settle and never asked to admit.
      expect(beginCalls).toBe(0);
      expect(finishCalls).toBe(3);
      await adopted.close();
    });

    it('a committed write whose admission vanished is unavailable, not settled', async () => {
      const path = databasePath();
      let finishCalls = 0;
      const port: ProjectTaskRoomWriteAdmissionPort = {
        async begin() {
          return { kind: 'admitted' };
        },
        async finish() {
          finishCalls += 1;
          return { kind: 'nothing-to-settle' };
        },
      };
      const room = history(path, { roomWriteAdmissions: port });
      await room.open({ grant: grant('discover') });

      // This append DID begin an admission — it is not a duplicate — so the
      // controller reporting that it holds none is a real inconsistency, not
      // a record predating the port. Widening the duplicate-only branch to
      // cover `committed` would make this read as a clean write, which is
      // what the branch's comment claims it refuses to do. Nothing else in
      // the suite holds that scoping in place.
      await expect(room.append(message('admitted-then-lost'))).resolves.toEqual(
        { kind: 'unavailable' },
      );
      expect(finishCalls).toBe(1);
      await room.close();
    });

    it.each([
      ['newline', 'line\nbreak'],
      ['tab', 'tab\there'],
      ['nul', 'nul\u0000byte'],
      ['delete', 'del\u007fchar'],
    ])(
      'refuses a %s in a proposal id whether or not a port is attached',
      async (_label, proposalId) => {
        // The controller's admission validator refuses these code points, so
        // accepting them locally would make the legal alphabet depend on
        // whether a room happens to be controlled.
        expect(plannedHomeAdmissionIdentifier(proposalId)).toBe(false);
        const local = history();
        await local.open({ grant: grant('discover') });
        await expect(local.append(message(proposalId))).resolves.toEqual({
          kind: 'rejected',
          reason: 'malformed',
        });
        await local.close();

        let beginCalls = 0;
        const controlled = history(databasePath(), {
          roomWriteAdmissions: {
            async begin() {
              beginCalls += 1;
              return { kind: 'admitted' };
            },
            finish: vi.fn(async () => ({ kind: 'finished' as const })),
          },
        });
        await controlled.open({ grant: grant('discover') });
        await expect(controlled.append(message(proposalId))).resolves.toEqual({
          kind: 'rejected',
          reason: 'malformed',
        });
        expect(beginCalls).toBe(0);
        await controlled.close();
      },
    );

    it('accepts no room identifier the controller validator would refuse', async () => {
      // Containment, derived rather than asserted in prose: every string this
      // room accepts as a proposal id must also pass every reader's predicate,
      // or an append that is legal on an uncontrolled room becomes denied the
      // moment a port is attached, or commits durably and then replays as
      // `unavailable`. Four predicates are in play and the writer's `id()`
      // must be the narrowest:
      //   - plannedHomeAdmissionIdentifier (the controller's admission port),
      //   - projectTaskRoomReceiptLookupIdentifier (EventStore's receipt read),
      //   - the contract's `roomId`, which is private; its exported surface is
      //     isProjectTaskRoomAppendReceipt, run here over the receipt the
      //     append actually committed, so `roomId(proposalId)` is evaluated on
      //     the candidate itself.
      // The acceptance side is read from a real append, not from a copy of
      // the predicate, so the predicates cannot drift apart unnoticed.
      const candidates = [
        'plain',
        'task-a',
        'a'.repeat(256),
        'a'.repeat(257),
        '',
        'line\nbreak',
        'tab\there',
        'nul\u0000byte',
        'del\u007fchar',
        'esc\u001bseq',
        'unit\u001fsep',
        'space here',
        'emoji-\u{1f600}',
        'accent-é',
        'lone-surrogate-\ud800',
        `${'x'.repeat(200)}${'\u{1f600}'.repeat(20)}`,
      ];
      const room = history();
      await room.open({ grant: grant('discover') });
      const accepted: {
        identifier: string;
        receipt: ProjectTaskRoomAppendReceipt;
      }[] = [];
      for (const candidate of candidates) {
        const outcome = await room.append(message(candidate, 'body'));
        if (outcome.kind === 'rejected' && outcome.reason === 'malformed')
          continue;
        if (outcome.kind !== 'committed')
          throw new Error(
            `unexpected ${outcome.kind} for ${JSON.stringify(candidate)}`,
          );
        accepted.push({ identifier: candidate, receipt: outcome.receipt });
      }
      await room.close();
      // The containment itself, asserted before any spot check so that it is
      // what fails when any reader's predicate drifts narrower than id().
      for (const { identifier, receipt } of accepted)
        expect([
          identifier,
          plannedHomeAdmissionIdentifier(identifier),
          projectTaskRoomReceiptLookupIdentifier(identifier),
          isProjectTaskRoomAppendReceipt(receipt),
        ]).toEqual([identifier, true, true, true]);
      // Containment would also hold if the room accepted nothing at all.
      const identifiers = accepted.map((entry) => entry.identifier);
      expect(identifiers).toContain('plain');
      expect(identifiers).toContain('emoji-\u{1f600}');
      expect(identifiers).not.toContain('line\nbreak');
      expect(identifiers).not.toContain('tab\there');
    });

    it('refuses a control-character proposal id at the front door', async () => {
      // The review's reproduction: while the writer still admitted control
      // characters, `"tab\tproposal"` appended as `committed` and every
      // durable reader then answered `unavailable`, so a real write became
      // unrecoverable. It must fail closed at id(), before any durable write.
      const room = history();
      await room.open({ grant: grant('discover') });
      expect(await room.append(message('tab\tproposal', 'body'))).toEqual({
        kind: 'rejected',
        reason: 'malformed',
      });
      expect(await room.append(message('del\u007fproposal', 'body'))).toEqual({
        kind: 'rejected',
        reason: 'malformed',
      });
      await room.close();
    });

    it('asks for no admission when the transaction cannot reach its first write', async () => {
      const authority = new DatabaseSync(databasePath());
      authority.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
      const transfers = createAuthorizedSqlitePlannedHomeTransferStore(
        authority,
        () => true,
      );
      const admissions = createPlannedHomeAdmissionStore(authority, () => true);
      const owner = {
        tenantId: 'personal-controller:test',
        channelId: projectTaskRoomChannelId(scope),
        homeRef: 'paired:source',
        policyRevision: 'policy-1',
        revision: 0,
      };
      expect(transfers.initialize(owner).kind).toBe('stored');
      let beginCalls = 0;
      const port: ProjectTaskRoomWriteAdmissionPort = {
        async begin(input) {
          beginCalls += 1;
          const result = admissions.begin({
            tenantId: owner.tenantId,
            channelId: input.channelId,
            admissionId: input.proposalId,
            ownerRevision: owner.revision,
            homeRef: owner.homeRef,
            kind: 'room-write',
            intentDigest: input.intentDigest,
          });
          return result.kind === 'stored' && result.value.state === 'unresolved'
            ? { kind: 'admitted' }
            : { kind: 'denied' };
        },
        finish: vi.fn(async () => ({ kind: 'finished' as const })),
      };
      const path = databasePath();
      const room = history(path, { roomWriteAdmissions: port });
      await room.open({ grant: grant('discover') });
      // A non-null head envelope digest at head_seq 0 makes the first append's
      // envelope a genesis envelope that links to something, which
      // validateChannelSequencingEnvelope refuses by name. The refusal is
      // deterministic, happens inside BEGIN IMMEDIATE, and rolls back — the
      // shape of failure that used to mint an admission nothing could clear.
      const corrupt = new DatabaseSync(path);
      corrupt
        .prepare('UPDATE project_task_room_heads SET head_envelope_digest=?')
        .run('f'.repeat(64));
      corrupt.close();
      await expect(room.append(message('unwritable'))).resolves.toEqual({
        kind: 'unavailable',
      });
      expect(beginCalls).toBe(0);
      expect(readPlannedHomeAdmissionJournal(authority)).toEqual([]);
      // The consequence the empty journal stands for: ownership commit is not
      // held by an admission for a write that never happened.
      expect(port.finish).not.toHaveBeenCalled();
      await room.close();
      authority.close();
    });

    it('rejects null and malformed configured ports at construction', () => {
      expect(() =>
        history(databasePath(), {
          roomWriteAdmissions:
            null as unknown as ProjectTaskRoomWriteAdmissionPort,
        }),
      ).toThrow('write admission port is invalid');
      expect(() =>
        history(databasePath(), {
          roomWriteAdmissions: {
            begin: async () => ({ kind: 'admitted' }),
          } as unknown as ProjectTaskRoomWriteAdmissionPort,
        }),
      ).toThrow('write admission port is invalid');
    });

    // The worker's frozen five-second request budget terminates the worker
    // before the delayed post-admission authority check resolves, so the late
    // grant meets a terminal storage and no identity is recorded. The
    // `pending.get(id) !== entry` guard in `respond` is not what stops it:
    // every path that drops a pending entry sets `terminal` or `closed` first,
    // and the worker serializes requests, so a result never races its own
    // authorize callback. Removing that guard leaves this test green. The
    // ~5s cost is the budget itself; `workerResponseMs` is not configurable.
    it('terminates the worker before a late post-admission grant can record an identity', async () => {
      let delayPostAdmission = false;
      const authority: ProjectTaskRoomCapabilityAuthority = {
        async resolve(input) {
          if (delayPostAdmission)
            await new Promise<void>((resolve) => setTimeout(resolve, 5_100));
          return capabilities.resolve(input);
        },
      };
      const path = databasePath();
      const room = history(path, {
        capabilities: authority,
        roomWriteAdmissions: {
          async begin() {
            delayPostAdmission = true;
            return { kind: 'admitted' };
          },
          finish: vi.fn(async () => ({ kind: 'finished' as const })),
        },
      });
      await room.open({ grant: grant('discover') });
      await expect(room.append(message('late-local-grant'))).resolves.toEqual({
        kind: 'unavailable',
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      const database = new DatabaseSync(path);
      // The room is still open, so its worker may hold the file when this
      // second connection reads. The 200ms above is a settle, not a lock
      // release, and on a slower runner SQLite answers `database is locked`
      // immediately rather than waiting — which surfaced as this test failing
      // on CI while passing locally. Wait for the lock instead of racing it:
      // the assertion is about what the worker recorded, not about who holds
      // the file at this instant.
      database.exec('PRAGMA busy_timeout = 5000');
      expect(
        database
          .prepare(
            'SELECT count(*) AS count FROM project_task_room_identities WHERE proposal_id=?',
          )
          .get('late-local-grant'),
      ).toEqual({ count: 0 });
      database.close();
      await room.close();
    }, 10_000);

    // Named for what it proves: the refusal is local. The worker's identity
    // read short-circuits a known proposal id before the admission phase, so
    // the port is asked exactly once across both appends and never sees the
    // changed digest at all. A fixture branch that refused a changed digest
    // centrally used to sit here and was never reached; asserting beginCalls
    // is what actually pins the behavior.
    it('refuses a changed intent digest locally without re-asking the port', async () => {
      let beginCalls = 0;
      const observedDigests: string[] = [];
      const finish = vi.fn(async () => ({ kind: 'finished' as const }));
      const room = history(databasePath(), {
        roomWriteAdmissions: {
          async begin(input) {
            beginCalls += 1;
            observedDigests.push(input.intentDigest);
            return { kind: 'admitted' };
          },
          finish,
        },
      });
      await room.open({ grant: grant('discover') });
      await expect(
        room.append(message('changed', 'first')),
      ).resolves.toMatchObject({ kind: 'committed' });
      await expect(room.append(message('changed', 'second'))).resolves.toEqual({
        kind: 'rejected',
        reason: 'idempotency-conflict',
      });
      expect(beginCalls).toBe(1);
      expect(observedDigests).toHaveLength(1);
      expect(finish).toHaveBeenCalledOnce();
      await room.close();
    });
  });

  it('returns committed after an injected post-commit fault by exact identity readback', async () => {
    const room = history(databasePath(), { faultAfterCommitOnce: true });
    await room.open({ grant: grant('discover') });
    await expect(room.append(message('postcommit'))).resolves.toMatchObject({
      kind: 'committed',
      receipt: { proposalId: 'postcommit' },
    });
    await room.close();
  });

  it('keeps a first-page snapshot valid across an unrelated later append', async () => {
    const room = history();
    await room.open({ grant: grant('discover') });
    await room.append(message('one'));
    await room.append(message('two'));
    const first = await room.read({ grant: grant('history-read'), limit: 1 });
    expect(first.kind).toBe('available');
    await room.append(message('later'));
    if (first.kind === 'available' && first.nextCursor) {
      const next = await room.read({
        grant: grant('history-read'),
        cursor: first.nextCursor,
        limit: 1,
      });
      expect(next).toMatchObject({ kind: 'available', hasMore: false });
      if (next.kind === 'available')
        expect(next.records[0]?.envelope.proposal.proposalId).toBe('two');
    }
    await room.close();
  });

  it('reports a real retention gap and preserves pruned identity receipts after restart', async () => {
    const path = databasePath();
    const room = history(path);
    await room.open({ grant: grant('discover') });
    let first: Awaited<ReturnType<typeof room.append>> | undefined;
    let latest: Awaited<ReturnType<typeof room.append>> | undefined;
    for (let index = 0; index <= TEST_RETENTION; index += 1) {
      const value = await room.append(message(`p-${index}`));
      if (index === 0) first = value;
      latest = value;
    }
    const gap = await room.read({
      grant: grant('history-read'),
      cursor: {
        schemaVersion: 'station.project-task-room-cursor/v1',
        channelId:
          latest!.kind === 'committed'
            ? latest!.receipt.coordinate.channelId
            : '',
        epoch: 0,
        throughSeq: TEST_RETENTION + 1,
        checkpointDigest:
          latest!.kind === 'committed'
            ? latest!.receipt.checkpoint.checkpointDigest
            : '',
        retainedAnchorSeq:
          latest!.kind === 'committed'
            ? latest!.receipt.checkpoint.retainedAnchorSeq
            : 0,
        retainedAnchorDigest:
          latest!.kind === 'committed'
            ? latest!.receipt.checkpoint.retainedAnchorDigest
            : '',
        afterSeq: 0,
        afterEnvelopeDigest: null,
        afterCheckpointDigest:
          first!.kind === 'committed'
            ? first!.receipt.checkpoint.retainedAnchorDigest
            : '',
      },
    });
    expect(gap).toMatchObject({ kind: 'gap', missingThroughSeq: 1 });
    await expect(
      room.read({ grant: grant('history-read') }),
    ).resolves.toMatchObject({ kind: 'gap', missingThroughSeq: 1 });
    if (gap.kind === 'gap')
      await expect(
        room.read({
          grant: grant('history-read'),
          cursor: gap.resumeCursor,
        }),
      ).resolves.toMatchObject({ kind: 'available' });
    await room.close();
    const reopened = history(path);
    const duplicate = await reopened.append(message('p-0'));
    expect(duplicate.kind).toBe('duplicate');
    if (first?.kind === 'committed' && duplicate.kind === 'duplicate')
      expect(duplicate.receipt).toEqual(first.receipt);
    await reopened.close();
  });

  it('keeps consumed-pruned cursors valid but gaps required-pruned rows and late joins', async () => {
    const room = history();
    await room.open({ grant: grant('discover') });
    for (let index = 0; index < TEST_RETENTION; index += 1)
      await room.append(message(`snapshot-${index}`));
    const consumed = await room.read({
      grant: grant('history-read'),
      limit: TEST_RETENTION - 1,
    });
    const required = await room.read({
      grant: grant('history-read'),
      limit: 1,
    });
    expect(consumed.kind).toBe('available');
    expect(required.kind).toBe('available');
    await room.append(message('moves-floor-1'));
    await room.append(message('moves-floor-2'));
    if (consumed.kind === 'available' && consumed.nextCursor)
      await expect(
        room.read({
          grant: grant('history-read'),
          cursor: consumed.nextCursor,
        }),
      ).resolves.toMatchObject({ kind: 'available', hasMore: false });
    if (required.kind === 'available' && required.nextCursor) {
      const requiredGap = await room.read({
        grant: grant('history-read'),
        cursor: required.nextCursor,
      });
      expect(requiredGap).toMatchObject({
        kind: 'gap',
        missingThroughSeq: 2,
      });
      if (requiredGap.kind === 'gap')
        await expect(
          room.read({
            grant: grant('history-read'),
            cursor: requiredGap.resumeCursor,
          }),
        ).resolves.toMatchObject({ kind: 'available' });
    }
    await expect(
      room.read({ grant: grant('history-read') }),
    ).resolves.toMatchObject({ kind: 'gap', missingThroughSeq: 2 });
    await room.close();
  });

  it('clamps a resume cursor when concurrent pruning overtakes its snapshot', async () => {
    const room = history(databasePath(), {
      limits: {
        retentionRecords: 2,
        retentionBytes: 1024 * 1024,
        maxIdentities: 100,
      },
    });
    await room.open({ grant: grant('discover') });
    await room.append(message('one'));
    await room.append(message('two'));
    await room.append(message('three'));
    const initialGap = await room.read({ grant: grant('history-read') });
    expect(initialGap).toMatchObject({
      kind: 'gap',
      missingThroughSeq: 1,
      checkpoint: { throughSeq: 3, retainedAnchorSeq: 1 },
    });
    if (initialGap.kind !== 'gap') throw new Error('expected initial gap');
    const oldResume = initialGap.resumeCursor;
    for (const id of ['four', 'five', 'six', 'seven'])
      await room.append(message(id));
    const overtaken = await room.read({
      grant: grant('history-read'),
      cursor: oldResume,
    });
    expect(overtaken).toMatchObject({
      kind: 'gap',
      missingThroughSeq: 3,
      checkpoint: { throughSeq: 3, retainedAnchorSeq: 3 },
      resumeCursor: {
        throughSeq: 3,
        retainedAnchorSeq: 3,
        afterSeq: 3,
      },
    });
    if (overtaken.kind !== 'gap') throw new Error('expected overtaken gap');
    expect(overtaken.resumeCursor.retainedAnchorSeq).toBeLessThanOrEqual(
      overtaken.resumeCursor.throughSeq,
    );
    await expect(
      room.read({
        grant: grant('history-read'),
        cursor: overtaken.resumeCursor,
      }),
    ).resolves.toMatchObject({
      kind: 'available',
      records: [],
      checkpoint: { throughSeq: 3, retainedAnchorSeq: 3 },
      hasMore: false,
    });
    await room.close();
  });

  it('treats identity-only and middle-record corruption as unavailable', async () => {
    for (const corruption of ['identity', 'middle'] as const) {
      const path = databasePath();
      const room = history(path);
      await room.open({ grant: grant('discover') });
      await room.append(message('a'));
      await room.append(message('b'));
      await room.append(message('c'));
      const db = new DatabaseSync(path);
      if (corruption === 'identity')
        db.prepare(
          'UPDATE project_task_room_identities SET proposal_digest=? WHERE proposal_id=?',
        ).run('bad', 'b');
      else
        db.prepare(
          'DELETE FROM project_task_room_records WHERE proposal_id=?',
        ).run('b');
      db.close();
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toEqual({ kind: 'unavailable' });
      room.dispose();
    }
  });

  it('fails closed for JSON, digest, byte, head, sequence, and policy corruption', async () => {
    const mutations = [
      "UPDATE project_task_room_records SET record_json='{' WHERE proposal_id='b'",
      "UPDATE project_task_room_records SET record_bytes=record_bytes+1 WHERE proposal_id='b'",
      "UPDATE project_task_room_records SET envelope_digest='bad' WHERE proposal_id='b'",
      "UPDATE project_task_room_identities SET receipt_digest='bad' WHERE proposal_id='b'",
      "UPDATE project_task_room_identities SET receipt_bytes=receipt_bytes+1 WHERE proposal_id='b'",
      "UPDATE project_task_room_records SET record_json=json_set(record_json,'$.correlationId','evil') WHERE proposal_id='b'",
      'UPDATE project_task_room_heads SET head_seq=head_seq+1',
      "UPDATE project_task_room_records SET seq=9 WHERE proposal_id='b'",
      "UPDATE project_task_room_heads SET policy_revision='tampered'",
    ];
    for (const mutation of mutations) {
      const path = databasePath();
      const room = history(path);
      await room.open({ grant: grant('discover') });
      await room.append(message('a'));
      await room.append(message('b'));
      const db = new DatabaseSync(path);
      db.exec(mutation);
      db.close();
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toEqual({ kind: 'unavailable' });
      room.dispose();
    }
  });

  it('validates exact genesis head and anchor checkpoints before empty replay', async () => {
    const path = databasePath();
    const room = history(path);
    await room.open({ grant: grant('discover') });
    const db = new DatabaseSync(path);
    db.exec(
      "UPDATE project_task_room_heads SET head_checkpoint_digest='bad', retained_anchor_checkpoint_digest='bad'",
    );
    db.close();
    await expect(room.read({ grant: grant('history-read') })).resolves.toEqual({
      kind: 'unavailable',
    });
    room.dispose();
  });

  it('rejects a forged embedded author even when every storage digest is recomputed', async () => {
    const path = databasePath();
    const room = history(path);
    await room.open({ grant: grant('discover') });
    await room.append(message('author-forgery'));
    rewriteCommittedRecord(path, 'author-forgery', (record) => {
      record.envelope.proposal.author.memberId = 'attacker';
    });
    await expect(room.read({ grant: grant('history-read') })).resolves.toEqual({
      kind: 'unavailable',
    });
    room.dispose();
  });

  it('rejects a capability-forged grant receipt after all digests are recomputed', async () => {
    const path = databasePath();
    const room = history(path);
    await room.open({ grant: grant('discover') });
    await room.append(message('capability-forgery'));
    rewriteCommittedRecord(path, 'capability-forgery', (record) => {
      record.envelope.proposal.body.grantReceipt.capability =
        'lifecycle-append';
    });
    await expect(room.read({ grant: grant('history-read') })).resolves.toEqual({
      kind: 'unavailable',
    });
    room.dispose();
  });

  it('rejects proxies, cycles, inherited fields, and oversized identifiers before adapters', async () => {
    const authority = {
      resolve: vi.fn(capabilities.resolve.bind(capabilities)),
    };
    const room = history(databasePath(), { capabilities: authority });
    const cycle: any = { kind: 'human-message', text: 'x' };
    cycle.self = cycle;
    for (const intent of [
      Object.create({ proposalId: 'inherited' }),
      {
        proposalId: 'x'.repeat(300),
        occurredAt: 'now',
        body: { kind: 'human-message', text: 'x' },
      },
      { proposalId: 'cycle', occurredAt: 'now', body: cycle },
      new Proxy(
        {
          proposalId: 'proxy',
          occurredAt: 'now',
          body: { kind: 'human-message', text: 'x' },
        },
        {
          ownKeys() {
            throw new Error('trap');
          },
        },
      ),
    ])
      await expect(
        room.append({ grant: grant('message-write'), intent: intent as any }),
      ).resolves.toEqual({ kind: 'rejected', reason: 'malformed' });
    expect(authority.resolve).not.toHaveBeenCalled();
    await room.close();
  });

  it('freezes intent and cursor before authority awaits can observe caller mutation', async () => {
    let release!: () => void;
    let entered!: () => void;
    let gate = Promise.resolve();
    let blockNext = false;
    const authority: ProjectTaskRoomCapabilityAuthority = {
      async resolve(input) {
        if (blockNext) {
          blockNext = false;
          entered();
          await gate;
        }
        return capabilities.resolve(input);
      },
    };
    const room = history(databasePath(), { capabilities: authority });
    await room.open({ grant: grant('discover') });
    let proxyReads = 0;
    const mutableIntent = {
      proposalId: 'frozen-intent',
      occurredAt: '2026-08-16T00:00:00.000Z',
      body: { kind: 'human-message' as const, text: 'original' },
    };
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const authorityEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    blockNext = true;
    const append = room.append({
      grant: grant('message-write'),
      intent: mutableIntent,
    });
    await authorityEntered;
    mutableIntent.body = new Proxy(
      { kind: 'human-message' as const, text: 'mutated' },
      {
        get(target, key, receiver) {
          proxyReads += 1;
          return Reflect.get(target, key, receiver);
        },
      },
    );
    release();
    await expect(append).resolves.toMatchObject({ kind: 'committed' });
    expect(proxyReads).toBe(0);

    await room.append(message('cursor-second'));
    const first = await room.read({ grant: grant('history-read'), limit: 1 });
    expect(first.kind).toBe('available');
    if (first.kind !== 'available' || !first.nextCursor)
      throw new Error('expected continuation cursor');
    const mutableCursor = structuredClone(first.nextCursor);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readAuthorityEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    blockNext = true;
    const continuation = room.read({
      grant: grant('history-read'),
      cursor: mutableCursor,
    });
    await readAuthorityEntered;
    mutableCursor.afterSeq = 9_999;
    mutableCursor.checkpointDigest = 'mutated';
    release();
    await expect(continuation).resolves.toMatchObject({
      kind: 'available',
      records: [{ body: { kind: 'human-message', text: 'cursor-second' } }],
    });
    await room.close();
  });

  it('totalizes throwing and malformed capability/link authorities', async () => {
    const throwing = history(databasePath(), {
      capabilities: {
        async resolve() {
          throw new Error('no');
        },
      },
    });
    await expect(throwing.open({ grant: grant('discover') })).resolves.toEqual({
      kind: 'unavailable',
    });
    await throwing.close();
    const malformed = history(databasePath(), {
      capabilities: {
        async resolve() {
          return { kind: 'granted' } as any;
        },
      },
    });
    await expect(malformed.open({ grant: grant('discover') })).resolves.toEqual(
      { kind: 'unavailable' },
    );
    await malformed.close();
    const links = history(databasePath(), {
      links: {
        async resolve() {
          throw new Error('link backend unavailable');
        },
      },
    });
    await links.open({ grant: grant('discover') });
    await expect(
      links.append({
        grant: grant('revision-link'),
        intent: {
          proposalId: 'link',
          occurredAt: '2026-08-16T00:00:00.000Z',
          body: {
            kind: 'outcome-link',
            linkKind: 'revision',
            reference: 'revision-ref',
          },
        },
      }),
    ).resolves.toEqual({ kind: 'unavailable' });
    await links.close();
  });

  it('persists only authority-resolved links and revalidates committed agent attribution', async () => {
    let agentChecks = 0;
    let revokeAt = Number.POSITIVE_INFINITY;
    const agentCapabilities: ProjectTaskRoomCapabilityAuthority = {
      async resolve({ grant: presented, required }) {
        if (presented.capability !== required) return { kind: 'denied' };
        return {
          kind: 'granted',
          receipt: {
            receiptId: 'agent-grant-receipt',
            capability: required,
            scope,
            principal: {
              kind: 'agent',
              agentId: 'codex',
              ownerOperatorId: 'operator',
              deviceId: 'device',
              authorizationReceiptId: 'committed-agent-authorization',
            },
            policyRevision: 'policy-1',
          },
        };
      },
    };
    const room = history(databasePath(), {
      capabilities: agentCapabilities,
      agents: {
        async revalidate(receipt) {
          agentChecks += 1;
          if (agentChecks >= revokeAt) return { kind: 'revoked' };
          return {
            kind: 'authorized',
            principal: receipt.principal as Extract<
              typeof receipt.principal,
              { kind: 'agent' }
            >,
          };
        },
      },
      links: {
        async resolve({ kind }) {
          return {
            kind: 'resolved',
            link: {
              schemaVersion: 'station.project-task-room-resolved-link/v1',
              kind,
              stableId: `resolved-${kind}`,
              digest: `digest-${kind}`,
              authorityReceiptId: 'link-authority-receipt',
            },
          };
        },
      },
    });
    await expect(
      room.open({ grant: grant('discover') }),
    ).resolves.toMatchObject({ kind: 'opened' });
    await expect(
      room.append({
        grant: grant('agent-publish'),
        intent: {
          proposalId: 'agent-lifecycle',
          occurredAt: '2026-08-16T00:00:00.000Z',
          body: {
            kind: 'live-work-started',
            sessionId: 'session-a',
            runReference: 'caller-reference',
          },
        },
      }),
    ).resolves.toMatchObject({ kind: 'committed' });
    await expect(
      room.append({
        grant: grant('agent-publish'),
        intent: {
          proposalId: 'agent-presence-ended',
          occurredAt: '2026-08-16T00:00:00.500Z',
          body: {
            kind: 'live-work-presence-ended',
            sessionId: 'session-a',
            reason: 'expired',
            runReference: 'caller-reference',
          },
        },
      }),
    ).resolves.toMatchObject({ kind: 'committed' });
    await expect(
      room.append({
        grant: grant('agent-publish'),
        intent: {
          proposalId: 'agent-work-finished',
          occurredAt: '2026-08-16T00:00:00.750Z',
          body: {
            kind: 'live-work-finished',
            sessionId: 'session-a',
            outcome: 'completed',
            runReference: 'caller-reference',
            revisionReference: 'caller-revision-reference',
            outcomeReference: 'caller-receipt-reference',
          },
        },
      }),
    ).resolves.toMatchObject({ kind: 'committed' });
    await expect(
      room.append({
        grant: grant('agent-publish'),
        intent: {
          proposalId: 'agent-receipt-link',
          occurredAt: '2026-08-16T00:00:01.000Z',
          body: {
            kind: 'outcome-link',
            linkKind: 'receipt',
            reference: 'caller-receipt-reference',
          },
        },
      }),
    ).resolves.toMatchObject({ kind: 'committed' });
    const replay = await room.read({ grant: grant('history-read') });
    expect(replay).toMatchObject({
      kind: 'available',
      records: [
        {
          principal: { kind: 'agent', agentId: 'codex' },
          body: {
            kind: 'live-work-started',
            run: {
              stableId: 'resolved-run',
              authorityReceiptId: 'link-authority-receipt',
            },
          },
        },
        {
          body: {
            kind: 'live-work-presence-ended',
            reason: 'expired',
            run: { stableId: 'resolved-run' },
          },
        },
        {
          body: {
            kind: 'live-work-finished',
            outcome: 'completed',
            revision: { kind: 'revision', stableId: 'resolved-revision' },
            outcomeLink: { kind: 'receipt', stableId: 'resolved-receipt' },
          },
        },
        {
          body: {
            kind: 'outcome-link',
            link: {
              kind: 'receipt',
              stableId: 'resolved-receipt',
              authorityReceiptId: 'link-authority-receipt',
            },
          },
        },
      ],
    });
    expect(agentChecks).toBeGreaterThanOrEqual(10);
    revokeAt = agentChecks + 2;
    await expect(room.read({ grant: grant('history-read') })).resolves.toEqual({
      kind: 'denied',
    });
    await room.close();
  });

  it('turns malformed storage outcomes into unavailable', async () => {
    const room = history(databasePath(), {
      storage: {
        async request(value) {
          const request = value as { type?: string };
          if (request.type === 'append')
            return {
              kind: 'committed',
              receipt: { proposalDigest: 'forged' },
            };
          if (request.type === 'read')
            return {
              kind: 'available',
              records: [{}],
              checkpoint: {},
              hasMore: false,
              integrity: 'L0',
            };
          return { kind: 'opened', injected: true };
        },
        async close() {
          return { kind: 'closed' } as const;
        },
      },
    });
    await expect(room.open({ grant: grant('discover') })).resolves.toEqual({
      kind: 'unavailable',
    });
    await expect(room.append(message('malformed-worker'))).resolves.toEqual({
      kind: 'unavailable',
    });
    await expect(room.read({ grant: grant('history-read') })).resolves.toEqual({
      kind: 'unavailable',
    });
    await room.close();
  });

  it('rejects a well-shaped empty page that masks expected snapshot records', async () => {
    const room = history(databasePath(), {
      storage: {
        async request(value) {
          const request = value as { type?: string; channelId?: string };
          if (request.type !== 'read') return { kind: 'unavailable' };
          return {
            kind: 'available',
            records: [],
            checkpoint: {
              channelId: request.channelId,
              epoch: 0,
              throughSeq: 1,
              checkpointDigest: 'snapshot-digest',
              retainedAnchorSeq: 0,
              retainedAnchorDigest: 'genesis-digest',
            },
            hasMore: false,
            integrity: 'L0',
          };
        },
        async close() {
          return { kind: 'closed' } as const;
        },
      },
    });
    await expect(room.read({ grant: grant('history-read') })).resolves.toEqual({
      kind: 'unavailable',
    });
    await room.close();
  });

  it('makes startup failure, worker crash, and malformed output terminal or unavailable without latency', async () => {
    const sources = [
      new URL(`file://${join(tmpdir(), 'missing-station-room-worker.mjs')}`),
      new URL('data:text/javascript,process.exit(1)'),
      new URL(
        `data:text/javascript,${encodeURIComponent("import { parentPort } from 'node:worker_threads'; parentPort.on('message', ({id}) => parentPort.postMessage({id,result:{}}));")}`,
      ),
    ];
    for (const workerSourceUrl of sources) {
      const room = history(databasePath(), { workerSourceUrl });
      await expect(room.open({ grant: grant('discover') })).resolves.toEqual({
        kind: 'unavailable',
      });
      const started = performance.now();
      await expect(room.open({ grant: grant('discover') })).resolves.toEqual({
        kind: 'unavailable',
      });
      expect(performance.now() - started).toBeLessThan(100);
      await expect(room.close()).resolves.toMatchObject({
        kind: 'unavailable',
      });
    }
  });

  it.each(['open', 'append'] as const)(
    'lets the main thread write while %s waits for its permission',
    async (operation) => {
      const path = databasePath();
      // The main process writes synchronously with SQLite's own busy wait. A
      // worker that locks the database while it asks can never be answered.
      const writer = new DatabaseSync(path, {
        timeout: PROJECT_TASK_ROOM_LIMITS.workerResponseMs + 500,
      });
      writer.exec('CREATE TABLE main_thread_writes(value INTEGER)');
      let armed = operation === 'open';
      let calls = 0;
      let waitedMs = Number.POSITIVE_INFINITY;
      const room = history(path, {
        capabilities: {
          async resolve(input) {
            // The third check is the one the worker asks for.
            if (armed && ++calls === 3) {
              const started = performance.now();
              writer.exec('INSERT INTO main_thread_writes VALUES (1)');
              waitedMs = performance.now() - started;
            }
            return capabilities.resolve(input);
          },
        },
      });
      try {
        const opened = await room.open({ grant: grant('discover') });
        expect(opened.kind).toBe('opened');
        if (operation === 'append') {
          armed = true;
          expect((await room.append(message('overlap'))).kind).toBe(
            'committed',
          );
        }
        expect(calls).toBeGreaterThanOrEqual(3);
        expect(waitedMs).toBeLessThan(1_000);
      } finally {
        await room.close();
        writer.close();
      }
    },
    15_000,
  );

  it('opening an existing room needs no write lock', async () => {
    const path = databasePath();
    const room = history(path);
    await room.open({ grant: grant('discover') });
    const blocker = new DatabaseSync(path, { timeout: 100 });
    blocker.exec('BEGIN IMMEDIATE');
    try {
      await expect(
        room.open({ grant: grant('discover') }),
      ).resolves.toMatchObject({ kind: 'existing' });
    } finally {
      blocker.exec('ROLLBACK');
      blocker.close();
      await room.close();
    }
  });

  it.each([
    ['is permitted again', false],
    ['is revoked meanwhile', true],
  ])(
    'a move frees the database for the main thread, asks again and %s',
    async (_name, revokes) => {
      const path = databasePath();
      const writer = new DatabaseSync(path, {
        timeout: PROJECT_TASK_ROOM_LIMITS.workerResponseMs + 500,
      });
      writer.exec('CREATE TABLE main_thread_writes(value INTEGER)');
      let checks = 0;
      let waitedMs = Number.POSITIVE_INFINITY;
      const room = history(path, {
        capabilities: {
          async resolve(input) {
            if (input.required !== 'home-transfer')
              return capabilities.resolve(input);
            checks += 1;
            // The second check is the worker's first question, under its lock.
            if (checks === 2) {
              const started = performance.now();
              writer.exec('INSERT INTO main_thread_writes VALUES (1)');
              waitedMs = performance.now() - started;
            }
            // The first answer is a yes that comes too late. It must not
            // permit the attempt that asks again.
            if (checks > 2 && revokes) return { kind: 'revoked' };
            return capabilities.resolve(input);
          },
        },
      });
      try {
        await room.open({ grant: grant('discover') });
        const sealed = await room.sealSource({
          grant: grant('home-transfer'),
          ...sealIntent,
        });
        expect(sealed.kind).toBe(revokes ? 'denied' : 'sealed');
        expect(checks).toBeGreaterThanOrEqual(3);
        expect(waitedMs).toBeLessThan(1_000);
        const afterwards = await room.append(message('after-the-move'));
        expect(afterwards.kind).toBe(revokes ? 'committed' : 'denied');
      } finally {
        await room.close();
        writer.close();
      }
    },
    15_000,
  );

  it('a message behind slow moves keeps its own time', async () => {
    let answers = true;
    const room = history(databasePath(), {
      capabilities: {
        async resolve(input) {
          if (input.required === 'home-transfer' && !answers)
            await new Promise((resolve) => setTimeout(resolve, 200));
          return capabilities.resolve(input);
        },
      },
    });
    try {
      await room.open({ grant: grant('discover') });
      answers = false;
      const moves = [1, 2, 3].map(() =>
        room.sealSource({ grant: grant('home-transfer'), ...sealIntent }),
      );
      // Behind all three in the worker's line.
      await new Promise((resolve) => setTimeout(resolve, 600));
      const sent = room.append(message('behind-the-moves'));
      expect(await Promise.all(moves)).toEqual(
        Array(3).fill({ kind: 'unavailable' }),
      );
      await expect(sent).resolves.toMatchObject({ kind: 'committed' });
    } finally {
      await room.close();
    }
  }, 25_000);

  it('a move that keeps waiting for the lock still ends inside its time limit', async () => {
    const path = databasePath();
    const writer = new DatabaseSync(path);
    let writing = false;
    let answers = true;
    const room = history(path, {
      capabilities: {
        async resolve(input) {
          if (input.required === 'home-transfer' && !answers) {
            // Too late for this attempt, and the next one finds the lock taken.
            setTimeout(() => {
              if (writing) return;
              try {
                writer.exec('BEGIN IMMEDIATE');
              } catch {
                return;
              }
              writing = true;
              setTimeout(() => {
                writer.exec('ROLLBACK');
                writing = false;
              }, 1_200);
            }, 130);
            await new Promise((resolve) => setTimeout(resolve, 300));
          }
          return capabilities.resolve(input);
        },
      },
    });
    try {
      await room.open({ grant: grant('discover') });
      answers = false;
      const started = performance.now();
      const move = await room.sealSource({
        grant: grant('home-transfer'),
        ...sealIntent,
      });
      expect(move).toEqual({ kind: 'unavailable' });
      expect(performance.now() - started).toBeLessThan(
        PROJECT_TASK_ROOM_LIMITS.workerResponseMs,
      );
      // The worker was not ended: the next request is answered at once.
      answers = true;
      expect((await room.read({ grant: grant('history-read') })).kind).toBe(
        'available',
      );
    } finally {
      await vi.waitFor(() => expect(writing).toBe(false), 3_000);
      await room.close();
      writer.close();
    }
  }, 20_000);

  it.each(['seal', 'export'] as const)(
    'a %s asks the worker question once, after its work and right before the commit',
    async (kind) => {
      const path = databasePath();
      let checks = 0;
      const room = history(path, {
        capabilities: {
          async resolve(input) {
            if (input.required === 'home-transfer') checks += 1;
            return capabilities.resolve(input);
          },
        },
      });
      const target = history();
      const transfer = {
        grant: grant('home-transfer'),
        ...sealIntent,
        current: () => true,
      };
      try {
        await room.open({ grant: grant('discover') });
        await target.open({ grant: grant('discover') });
        await room.append(message('before-the-move'));
        const check = await target.transferReplica({
          ...transfer,
          replica: { action: 'check' },
        });
        if (check.kind !== 'ready') throw new Error('Expected an empty target');
        checks = 0;
        const moved =
          kind === 'seal'
            ? await room.sealSource(transfer)
            : await room.transferReplica({
                ...transfer,
                replica: { action: 'export', scopeDigest: check.scopeDigest },
              });
        expect(moved.kind).toBe(kind === 'seal' ? 'sealed' : 'exported');
        // Before the work, the one question, and before the answer leaves.
        expect(checks).toBe(3);
      } finally {
        await room.close();
        await target.close();
      }
    },
  );

  it('a move that is never answered in time says so and leaves the Task here', async () => {
    let answers = true;
    const room = history(databasePath(), {
      capabilities: {
        async resolve(input) {
          // Later than the worker keeps its lock for, every time.
          if (input.required === 'home-transfer' && !answers)
            await new Promise((resolve) => setTimeout(resolve, 300));
          return capabilities.resolve(input);
        },
      },
    });
    try {
      await room.open({ grant: grant('discover') });
      answers = false;
      await expect(
        room.transferReplica({
          grant: grant('home-transfer'),
          ...sealIntent,
          replica: { action: 'check' },
          current: () => true,
        }),
      ).resolves.toEqual({ kind: 'unavailable', reason: 'unanswered' });
      await expect(room.append(message('still-here'))).resolves.toMatchObject({
        kind: 'committed',
      });
    } finally {
      await room.close();
    }
  }, 15_000);

  it('settles an exited real worker and lazily reopens durable history on the next request', async () => {
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    const room = history();
    let transport: ReturnType<typeof vi.spyOn> | undefined;
    try {
      await room.open({ grant: grant('discover') });
      await expect(room.append(message('before-crash'))).resolves.toMatchObject(
        {
          kind: 'committed',
        },
      );
      transport = vi
        .spyOn(Worker.prototype, 'postMessage')
        .mockImplementationOnce(function (this: Worker) {
          void this.terminate();
        });
      const interrupted = await Promise.all([
        room.read({ grant: grant('history-read') }),
        room.read({ grant: grant('history-read') }),
      ]);
      expect(interrupted).toEqual([
        { kind: 'unavailable' },
        { kind: 'unavailable' },
      ]);
      transport.mockRestore();
      const now = performance.now.bind(performance);
      clock = vi
        .spyOn(performance, 'now')
        .mockImplementation(() => now() + 1_000);
      await expect(
        room.open({ grant: grant('discover') }),
      ).resolves.toMatchObject({
        kind: 'existing',
      });
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toMatchObject({
        kind: 'available',
        records: [{ envelope: { proposal: { proposalId: 'before-crash' } } }],
      });
      await expect(room.append(message('after-crash'))).resolves.toMatchObject({
        kind: 'committed',
      });
    } finally {
      clock?.mockRestore();
      transport?.mockRestore();
      await room.close();
    }
  });

  it('retires an idle real worker and starts a fresh one over durable history on the next request', async () => {
    const room = history(databasePath(), { idleRetireMs: 50 });
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    try {
      await room.open({ grant: grant('discover') });
      await expect(room.append(message('before-idle'))).resolves.toMatchObject({
        kind: 'committed',
      });
      const constructions = workerConstructions.count;
      await vi.waitFor(() => expect(terminate).toHaveBeenCalledTimes(1), {
        timeout: 2_000,
      });
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toMatchObject({
        kind: 'available',
        records: [{ envelope: { proposal: { proposalId: 'before-idle' } } }],
      });
      expect(workerConstructions.count).toBe(constructions + 1);
      await expect(room.append(message('after-idle'))).resolves.toMatchObject({
        kind: 'committed',
      });
    } finally {
      terminate.mockRestore();
      await expect(room.close()).resolves.toEqual({ kind: 'closed' });
    }
  });

  it('does not construct a replacement until the retired real worker finishes terminating', async () => {
    const room = history();
    await room.open({ grant: grant('discover') });
    const constructions = workerConstructions.count;
    const retirement = delayWorkerTermination();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
    const transport = vi
      .spyOn(Worker.prototype, 'postMessage')
      .mockImplementationOnce(() => {
        throw new Error('transport failed');
      });
    let replacement: Promise<unknown> | undefined;
    try {
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toEqual({ kind: 'unavailable' });
      await retirement.entered;
      transport.mockRestore();
      clock.mockReturnValue(11_000);
      let settled = false;
      replacement = room
        .read({ grant: grant('history-read') })
        .then((result) => {
          settled = true;
          return result;
        });
      await new Promise((resolve) => setImmediate(resolve));
      expect(
        workerConstructions.count,
        'replacement constructed before termination',
      ).toBe(constructions);
      expect(settled, 'replacement request settled before termination').toBe(
        false,
      );
      retirement.release();
      await expect(replacement).resolves.toMatchObject({
        kind: 'available',
        records: [],
      });
      expect(workerConstructions.count).toBe(constructions + 1);
    } finally {
      transport.mockRestore();
      await retirement.finish();
      await replacement;
      clock.mockRestore();
      await room.close();
    }
  });

  it.each([
    { timing: 'after the cooldown', resumedAt: 11_000, replacements: 1 },
    { timing: 'inside the cooldown', resumedAt: 10_000, replacements: 0 },
  ])(
    'rechecks retirement when a sibling failure replaces it in the same microtask turn, $timing',
    async ({ resumedAt, replacements }) => {
      const room = history();
      await room.open({ grant: grant('discover') });
      const constructions = workerConstructions.count;
      const retirement = delayWorkerTermination();
      const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
      const transport = vi
        .spyOn(Worker.prototype, 'postMessage')
        .mockImplementationOnce(() => {
          // Both reads passed the first check before this failure starts a cooldown.
          clock.mockReturnValueOnce(10_000).mockReturnValue(resumedAt);
          throw new Error('sibling transport failed');
        });
      let sibling: Promise<unknown> | undefined;
      try {
        const first = room.read({ grant: grant('history-read') });
        let settled = false;
        sibling = room.read({ grant: grant('history-read') }).then((result) => {
          settled = true;
          return result;
        });
        await expect(first).resolves.toEqual({ kind: 'unavailable' });
        await retirement.entered;
        await new Promise((resolve) => setImmediate(resolve));
        expect(
          workerConstructions.count,
          'sibling constructed a worker against a stale retirement',
        ).toBe(constructions);
        expect(settled, 'sibling skipped the new retirement').toBe(false);
        transport.mockRestore();
        retirement.release();
        await expect(sibling).resolves.toMatchObject(
          replacements
            ? { kind: 'available', records: [] }
            : { kind: 'unavailable' },
        );
        expect(workerConstructions.count).toBe(constructions + replacements);
      } finally {
        transport.mockRestore();
        await retirement.finish();
        await sibling;
        clock.mockRestore();
        await room.close();
      }
    },
  );

  it('does not construct a worker after close while a read waits for retirement', async () => {
    const room = history();
    await room.open({ grant: grant('discover') });
    const constructions = workerConstructions.count;
    const retirement = delayWorkerTermination();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
    const postMessage = Worker.prototype.postMessage;
    const transport = vi
      .spyOn(Worker.prototype, 'postMessage')
      .mockImplementationOnce(() => {
        throw new Error('transport failed');
      });
    let read: Promise<unknown> | undefined;
    let closing: ReturnType<typeof room.close> | undefined;
    let replacementWorker: Worker | undefined;
    try {
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toEqual({ kind: 'unavailable' });
      await retirement.entered;
      // Retain any leaked worker for teardown if the close fence regresses.
      transport.mockImplementation(function (this: Worker, ...args) {
        replacementWorker = this;
        return postMessage.apply(this, args);
      });
      clock.mockReturnValue(11_000);
      let settled = false;
      read = room.read({ grant: grant('history-read') }).then((result) => {
        settled = true;
        return result;
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(settled, 'read did not wait for retirement').toBe(false);
      closing = room.close();
      retirement.release();
      await expect(closing).resolves.toEqual({ kind: 'unavailable' });
      await expect(read).resolves.toEqual({ kind: 'unavailable' });
      expect(workerConstructions.count, 'worker constructed after close').toBe(
        constructions,
      );
    } finally {
      await retirement.finish();
      await closing;
      await read;
      transport.mockRestore();
      await replacementWorker?.terminate();
      clock.mockRestore();
      await room.close();
    }
  });

  it('bounds later requests and close when worker termination never settles', async () => {
    const room = history();
    await room.open({ grant: grant('discover') });
    const constructions = workerConstructions.count;
    const retirement = delayWorkerTermination();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
    const transport = vi
      .spyOn(Worker.prototype, 'postMessage')
      .mockImplementationOnce(() => {
        throw new Error('transport failed');
      });
    try {
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toEqual({ kind: 'unavailable' });
      await retirement.entered;
      transport.mockRestore();
      clock.mockReturnValue(11_000);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let readResult: unknown;
      let closeResult: unknown;
      const read = room
        .read({ grant: grant('history-read') })
        .then((result) => {
          readResult = result;
        });
      await new Promise((resolve) => setImmediate(resolve));
      const closing = room.close().then((result) => {
        closeResult = result;
      });
      await vi.advanceTimersByTimeAsync(
        PROJECT_TASK_ROOM_LIMITS.workerResponseMs,
      );
      expect(readResult, 'request exceeded the retirement budget').toEqual({
        kind: 'unavailable',
      });
      expect(closeResult, 'close exceeded the retirement budget').toEqual({
        kind: 'unavailable',
      });
      await Promise.all([read, closing]);
      expect(workerConstructions.count).toBe(constructions);
    } finally {
      vi.useRealTimers();
      transport.mockRestore();
      await retirement.finish();
      clock.mockRestore();
      await room.close();
    }
  });

  it('contains a rejected worker termination and allows later recovery', async () => {
    const room = history();
    await room.open({ grant: grant('discover') });
    const terminate = Worker.prototype.terminate;
    const retirement = vi
      .spyOn(Worker.prototype, 'terminate')
      .mockImplementationOnce(async function (this: Worker) {
        await terminate.call(this);
        throw new Error('termination rejected after exit');
      });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
    const transport = vi
      .spyOn(Worker.prototype, 'postMessage')
      .mockImplementationOnce(() => {
        throw new Error('transport failed');
      });
    try {
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toEqual({ kind: 'unavailable' });
      transport.mockRestore();
      // Await the actual rejected terminate result so the recovery sees its rejection.
      await expect(retirement.mock.results[0].value).rejects.toThrow(
        'termination rejected after exit',
      );
      clock.mockReturnValue(11_000);
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toMatchObject({ kind: 'available', records: [] });
    } finally {
      transport.mockRestore();
      retirement.mockRestore();
      clock.mockRestore();
      await room.close();
    }
  });

  it('refuses poll storms for one second after failure without constructing workers', async () => {
    const room = history();
    await room.open({ grant: grant('discover') });
    const constructions = workerConstructions.count;
    const retirement = delayWorkerTermination();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
    const transport = vi
      .spyOn(Worker.prototype, 'postMessage')
      .mockImplementationOnce(() => {
        throw new Error('transport failed');
      });
    try {
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toEqual({ kind: 'unavailable' });
      transport.mockRestore();
      const polls = () =>
        Promise.all(
          Array.from({ length: 20 }, () =>
            room.read({ grant: grant('history-read') }),
          ),
        );
      let duringRetirement: unknown;
      const storm = polls().then((results) => {
        duringRetirement = results;
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(duringRetirement, 'cooldown polls waited for termination').toEqual(
        Array.from({ length: 20 }, () => ({ kind: 'unavailable' })),
      );
      await storm;
      clock.mockReturnValue(10_999);
      expect(await polls()).toEqual(
        Array.from({ length: 20 }, () => ({ kind: 'unavailable' })),
      );
      expect(workerConstructions.count).toBe(constructions);
      clock.mockReturnValue(11_000);
      retirement.release();
      const recovered = await polls();
      expect(recovered.every((result) => result.kind === 'available')).toBe(
        true,
      );
      expect(workerConstructions.count).toBe(constructions + 1);
    } finally {
      transport.mockRestore();
      await retirement.finish();
      clock.mockRestore();
      await room.close();
    }
  });

  it('keeps the server event loop responsive while an external writer holds SQLite', async () => {
    const path = databasePath();
    const room = history(path);
    await room.open({ grant: grant('discover') });
    const blocker = new DatabaseSync(path, { timeout: 100 });
    blocker.exec('BEGIN IMMEDIATE');
    let timer = false;
    const operation = room.append(message('blocked'));
    await new Promise<void>((resolve) =>
      setTimeout(() => {
        timer = true;
        resolve();
      }, 0),
    );
    expect(timer).toBe(true);
    await expect(operation).resolves.toEqual({ kind: 'unavailable' });
    blocker.exec('ROLLBACK');
    blocker.close();
    await room.close();
  });

  // The worker asks again only after it has tried the locked database.
  function onWriteRetry(retried: () => void) {
    let attempts = 0;
    return async () => {
      if (++attempts === 2) retried();
      return true;
    };
  }

  it('revalidates after SQLite contention and commits nothing after midflight revocation', async () => {
    const path = databasePath();
    let revoked = false;
    const checks: string[] = [];
    const room = history(path, {
      capabilities: {
        async resolve(input) {
          const answer = revoked
            ? { kind: 'revoked' as const }
            : await capabilities.resolve(input);
          if (input.required === 'message-write') checks.push(answer.kind);
          return answer;
        },
      },
    });
    const blocker = new DatabaseSync(path, { timeout: 100 });
    try {
      await room.open({ grant: grant('discover') });
      blocker.exec('BEGIN IMMEDIATE');
      const result = await room.append({
        ...message('revoked-during-lock'),
        admitNewWrite: onWriteRetry(() => {
          revoked = true;
        }),
      });
      blocker.exec('ROLLBACK');
      expect(checks[0]).toBe('granted');
      expect(checks.at(-1)).toBe('revoked');
      expect(result).toEqual({ kind: 'denied' });
      revoked = false;
      await expect(
        room.read({ grant: grant('history-read') }),
      ).resolves.toMatchObject({ kind: 'available', records: [] });
    } finally {
      blocker.close();
      await room.close();
    }
  });

  it('keeps EventStore synchronous shutdown nonblocking and exposes async worker settlement', async () => {
    const path = databasePath();
    const store = new EventStore(path);
    const room = store.createProjectTaskRoomHistory({ capabilities });
    await room.open({ grant: grant('discover') });
    const blocker = new DatabaseSync(path, { timeout: 100 });
    blocker.exec('BEGIN IMMEDIATE');
    let retried!: () => void;
    const contention = new Promise<void>((resolve) => {
      retried = resolve;
    });
    const append = room.append({
      ...message('shutdown-race'),
      admitNewWrite: onWriteRetry(retried),
    });
    try {
      await Promise.race([
        contention,
        append.then(() => {
          throw new Error('Append finished before retrying the locked write');
        }),
      ]);
      const started = performance.now();
      store.close();
      expect(performance.now() - started).toBeLessThan(100);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      blocker.exec('ROLLBACK');
      await expect(append).resolves.toEqual({ kind: 'unavailable' });
      await expect(room.close()).resolves.toEqual({ kind: 'closed' });
    } finally {
      blocker.close();
      store.close();
      await room.close();
    }
  });

  it('fences an in-flight read before disclosure once close starts', async () => {
    let blockDelivery = false;
    let historyChecks = 0;
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deliveryEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const authority: ProjectTaskRoomCapabilityAuthority = {
      async resolve(input) {
        if (input.required === 'history-read') {
          historyChecks += 1;
          if (blockDelivery && historyChecks === 2) {
            entered();
            await gate;
          }
        }
        return capabilities.resolve(input);
      },
    };
    const room = history(databasePath(), { capabilities: authority });
    await room.open({ grant: grant('discover') });
    await room.append(message('secret-before-close'));
    blockDelivery = true;
    const read = room.read({ grant: grant('history-read') });
    await deliveryEntered;
    const close = room.close();
    release();
    await expect(read).resolves.toEqual({ kind: 'unavailable' });
    await expect(close).resolves.toEqual({ kind: 'closed' });
  });

  it('totalizes rejecting and malformed close without fire-and-forget rejection', async () => {
    for (const closeBehavior of ['reject', 'malformed'] as const) {
      const room = history(databasePath(), {
        storage: {
          async request() {
            return { kind: 'unavailable' };
          },
          async close() {
            if (closeBehavior === 'reject') throw new Error('close failed');
            return { kind: 'not-a-close-outcome' } as never;
          },
        },
      });
      let unhandled = 0;
      const listener = () => {
        unhandled += 1;
      };
      process.on('unhandledRejection', listener);
      try {
        room.dispose();
        await new Promise<void>((resolve) => setImmediate(resolve));
        await expect(room.close()).resolves.toEqual({ kind: 'unavailable' });
        expect(unhandled).toBe(0);
      } finally {
        process.off('unhandledRejection', listener);
      }
    }
  });

  // The three cold starts are serial. The first two writes run together,
  // followed by a separate equivocation attempt.
  const roomChildReadyMs = 30_000;
  const roomWriteMs = 10_000;
  const roomProcessTestMs = 3 * roomChildReadyMs + 2 * roomWriteMs + 5_000;
  it(
    'uses EventStore composition for cross-process duplicate and equivocation',
    async () => {
      const path = databasePath();
      const initial = history(path);
      await initial.open({ grant: grant('discover') });
      await initial.close();
      const eventStorePath = new URL('../event-store.ts', import.meta.url)
        .pathname;
      const source = `import { EventStore } from ${JSON.stringify(eventStorePath)};
      const scope={projectId:'7188ca57-2ddc-4b70-9792-bb7f9a5f76a1',projectSlug:'canonical-project',taskId:'task-a'};
      const capability=Object.freeze({schemaVersion:'station.project-task-room-grant/v1',capability:'message-write',opaqueToken:'valid'});
      const store=new EventStore(process.argv[1]);
      const room=store.createProjectTaskRoomHistory({capabilities:{async resolve({required}){return {kind:'granted',receipt:{receiptId:'child-receipt',capability:required,scope,principal:{kind:'operator',operatorId:'operator',deviceId:'child'},policyRevision:'policy-1'}}}}});
      process.stdout.write('ready\\n');await new Promise((resolve)=>process.stdin.once('data',resolve));
      const result=await room.append({grant:capability,intent:{proposalId:'shared-proposal',occurredAt:'2026-08-16T00:00:00.000Z',body:{kind:'human-message',text:process.argv[2]}}});
      const closed=await room.close();store.close();process.stdout.write(JSON.stringify({result,closed}),()=>process.exit(0));`;
      const run = (text: string) => {
        const execution = executeOwnedProcess(
          process.execPath,
          ['--import', 'tsx', '--input-type=module', '-e', source, path, text],
          undefined,
          `project task room ${text}`,
          {
            stdio: ['pipe', 'pipe', 'pipe'],
            // Only the writer opens the room, not tsx's esbuild helper.
            // On Windows count the writer's exit even if it failed before ready.
            treeSettled: (): boolean =>
              execution.child.pid === undefined ||
              execution.child.exitCode !== null ||
              execution.child.signalCode !== null,
          },
        );
        const capture = captureOwnedProcessOutput(execution);
        const ready = new Promise<void>((resolve, reject) => {
          let output = '';
          const timeout = setTimeout(() => {
            reject(new Error(`owned room child did not become ready: ${text}`));
          }, roomChildReadyMs);
          const onData = (chunk: Buffer) => {
            output += chunk.toString('utf8');
            if (!output.includes('ready\n')) return;
            execution.child.stdout?.off('data', onData);
            clearTimeout(timeout);
            resolve();
          };
          execution.child.stdout?.on('data', onData);
          void execution.promise.then(({ status, signal, error }) => {
            if (output.includes('ready\n')) return;
            clearTimeout(timeout);
            reject(
              error ??
                new Error(
                  `owned room child exited before ready (${signal ?? status}): ${capture.finish().stderr.text}`,
                ),
            );
          });
        });
        return {
          execution,
          capture,
          ready,
          release: () => execution.child.stdin?.write('go'),
        };
      };
      const start = async (...texts: string[]) => {
        const children: ReturnType<typeof run>[] = [];
        try {
          for (const text of texts) {
            const child = run(text);
            children.push(child);
            await child.ready;
          }
          return children;
        } catch (error) {
          // A sibling may already be waiting on stdin when a later start fails.
          const cleanup = await Promise.allSettled(
            children.map(async ({ execution }) => {
              const result = await terminateSuiteExecution(execution, {
                waitForSuiteSettlement,
                terminationGraceMs: 1_000,
                terminationForceMs: 1_000,
              });
              expect(result).toMatchObject({ settled: true, errors: [] });
            }),
          );
          const failures = cleanup.flatMap((result) =>
            result.status === 'rejected' ? [result.reason] : [],
          );
          if (failures.length)
            throw new AggregateError(
              [error, ...failures],
              'Room child startup and cleanup failed',
              { cause: error },
            );
          throw error;
        }
      };
      const executions = await start('same-content', 'same-content');
      for (const execution of executions) execution.release();
      const completions = await Promise.all(
        executions.map(async ({ execution }) => {
          const timeout = setTimeout(
            () => void execution.terminate(),
            roomWriteMs,
          );
          try {
            return await execution.promise;
          } finally {
            clearTimeout(timeout);
            if (execution.isAlive()) await execution.forceTerminate();
          }
        }),
      );
      const outputs = executions.map(({ capture }) => capture.finish());
      for (const [index, completion] of completions.entries())
        expect(completion, outputs[index]?.stderr.text).toMatchObject({
          status: 0,
          signal: null,
        });
      for (const output of outputs) {
        expect(output.truncated).toBe(false);
        expect(output.invalidUtf8).toBe(false);
        expect(
          JSON.parse(output.stdout.text.trim().split('\n').at(-1)!),
        ).toMatchObject({
          closed: { kind: 'closed' },
        });
        expect(output.stderr.text).toBe('');
      }
      expect(
        outputs
          .map(
            (output) =>
              JSON.parse(output.stdout.text.trim().split('\n').at(-1)!).result
                .kind,
          )
          .sort(),
      ).toEqual(['committed', 'duplicate']);
      for (const { execution } of executions)
        expect(execution.isAlive()).toBe(false);
      const [equivocation] = await start('different-content');
      equivocation.release();
      const equivocationTimeout = setTimeout(
        () => void equivocation.execution.terminate(),
        roomWriteMs,
      );
      let equivocationResult:
        | { status: number | null; signal: string | null; error?: unknown }
        | undefined;
      try {
        equivocationResult = await equivocation.execution.promise;
      } finally {
        clearTimeout(equivocationTimeout);
        if (equivocation.execution.isAlive())
          await equivocation.execution.forceTerminate();
      }
      const equivocationOutput = equivocation.capture.finish();
      expect(equivocationResult).toMatchObject({ status: 0, signal: null });
      expect(
        JSON.parse(equivocationOutput.stdout.text.trim().split('\n').at(-1)!)
          .result,
      ).toEqual({
        kind: 'rejected',
        reason: 'idempotency-conflict',
      });
      expect(equivocation.execution.isAlive()).toBe(false);
      const reopened = history(path);
      const replay = await reopened.read({ grant: grant('history-read') });
      expect(replay.kind).toBe('available');
      if (replay.kind === 'available')
        expect(replay.records.map((record) => record.envelope.seq)).toEqual([
          1,
        ]);
      await reopened.close();
    },
    roomProcessTestMs,
  );

  it('composes from the current EventStore without changing populated old tables', async () => {
    const path = databasePath();
    const db = new DatabaseSync(path);
    db.exec(
      "CREATE TABLE old_state(value TEXT); INSERT INTO old_state VALUES ('preserved')",
    );
    db.close();
    const store = new EventStore(path);
    const room = store.createProjectTaskRoomHistory({ capabilities });
    await expect(
      room.open({ grant: grant('discover') }),
    ).resolves.toMatchObject({ kind: 'opened' });
    store.close();
    const restartedStore = new EventStore(path);
    const restartedRoom = restartedStore.createProjectTaskRoomHistory({
      capabilities,
    });
    await expect(
      restartedRoom.open({ grant: grant('discover') }),
    ).resolves.toMatchObject({ kind: 'existing' });
    const check = new DatabaseSync(path);
    expect(check.prepare('SELECT value FROM old_state').get()).toEqual({
      value: 'preserved',
    });
    check.close();
    restartedStore.close();
  });
});

const sealIntent = {
  operationId: 'transfer-fixture',
  sourceHomeRef: 'source-home',
  targetHomeRef: 'target-home',
};

it('fences Task memory and learning at source closure while other Tasks stay writable', async () => {
  const path = databasePath();
  const events = new EventStore(path);
  const source = history(path);
  const writer = {
    projectId: scope.projectId,
    taskId: scope.taskId,
    taskCreatedAt: '2026-10-20T00:00:00.000Z',
    author: { kind: 'person' as const, principalId: 'operator' },
    beforeCommit: () => true,
  };
  const summary = { ...writer, text: 'First', baseRevision: 0 };
  const candidate = {
    ...writer,
    kind: 'decision' as const,
    key: 'design',
    version: 1,
    principalId: 'operator',
  };
  try {
    const memory = events.taskMemoryStore();
    expect(memory.updateSummary(summary).kind).toBe('updated');
    expect(
      memory.writeRecord({
        ...writer,
        write: { kind: 'decision', key: 'design', text: 'Keep history' },
      }).kind,
    ).toBe('recorded');
    await source.open({ grant: grant('discover') });
    expect(
      (
        await source.sealSource({
          grant: grant('home-transfer'),
          ...sealIntent,
        })
      ).kind,
    ).toBe('sealed');
    expect(
      memory.updateSummary({ ...writer, text: 'Late', baseRevision: 1 }),
    ).toEqual({ kind: 'stale' });
    expect(
      memory.writeRecord({
        ...writer,
        write: { kind: 'question', key: 'next', text: 'What now?' },
      }),
    ).toEqual({ kind: 'stale' });
    expect(
      memory.writeAutomationQuestion({
        ...writer,
        key: 'automation-step-1',
        mark: { runId: 'a'.repeat(64), waitId: 'b'.repeat(32) },
        write: { text: 'Continue?' },
      }),
    ).toEqual({ kind: 'stale' });
    expect(memory.dismissLearningCandidate(candidate)).toEqual({
      kind: 'stale',
    });
    expect(
      memory.claimLearningPromotion({
        ...candidate,
        rootId: 'root',
        adapterId: 'local',
        storeRoot: 'knowledge',
      }),
    ).toEqual({ kind: 'stale' });
    expect(memory.readSummary(writer)?.text).toBe('First');
    expect(memory.listRecords(writer)).toHaveLength(1);
    expect(memory.listLearningDismissals(writer)).toEqual([]);
    expect(memory.listLearningPromotions(writer)).toEqual([]);
    expect(
      memory.updateSummary({ ...summary, taskId: 'another-task' }).kind,
    ).toBe('updated');
  } finally {
    await source.close();
    await events.close();
  }
  const restarted = new EventStore(path);
  try {
    expect(
      restarted
        .taskMemoryStore()
        .updateSummary({ ...writer, baseRevision: 1, text: 'After restart' }),
    ).toEqual({ kind: 'stale' });
  } finally {
    await restarted.close();
  }
});

it('source seal fences already-running history and document workers and survives restart', async () => {
  const path = databasePath();
  const source = history(path);
  const peer = history(path);
  const working = createProjectTaskRoomWorkingState(path);
  const documentScope = {
    projectId: scope.projectId,
    taskId: scope.taskId,
    documentId: 'document',
  };
  const edit = (id: string) => ({
    scope: documentScope,
    intentId: id,
    intentDigest: sha(id),
    actorId: 'operator',
    epoch: 1,
    suppressRevisionPublicationForDiagnostic: true as const,
    operations: [
      {
        schemaVersion: 1 as const,
        operationId: id,
        documentId: 'document',
        replicaId: id,
        actor: { actorId: 'operator', kind: 'human' as const },
        parents: [],
        authorizationEpoch: 1,
        kind: 'insert' as const,
        after: null,
        text: id,
      },
    ],
  });
  try {
    await source.open({ grant: grant('discover') });
    await peer.open({ grant: grant('discover') });
    expect((await source.append(message('before-seal'))).kind).toBe(
      'committed',
    );
    expect((await working.settle(edit('first-edit'))).kind).toBe('committed');
    const before = await working.read({ scope: documentScope });
    const sealed = await source.sealSource({
      grant: grant('home-transfer'),
      ...sealIntent,
    });
    expect(sealed).toMatchObject({
      kind: 'sealed',
      seal: { ...sealIntent, checkpoint: { throughSeq: 1 } },
    });
    expect(await peer.append(message('after-seal'))).toEqual({
      kind: 'denied',
    });
    expect(await working.settle(edit('second-edit'))).toMatchObject({
      kind: 'unavailable',
    });
    expect(
      await working.agentLifecycle({
        scope: documentScope,
        intentId: 'late-lifecycle',
        value: {},
      }),
    ).toBe('unavailable');
    expect(await working.readAgentLifecycles({ scope: documentScope })).toEqual(
      [],
    );
    expect(await working.read({ scope: documentScope })).toEqual(before);
    expect(
      await source.readSourceSeal({ grant: grant('history-read') }),
    ).toEqual(sealed);
    const tampered = new DatabaseSync(path);
    const originalRow = tampered
      .prepare(
        'SELECT snapshot_json,compaction_floor FROM project_task_room_working_states WHERE project_id=? AND task_id=?',
      )
      .get(scope.projectId, scope.taskId) as {
      snapshot_json: string;
      compaction_floor: string;
    };
    try {
      tampered
        .prepare(
          'UPDATE project_task_room_working_states SET snapshot_json=? WHERE project_id=? AND task_id=?',
        )
        .run('{}', scope.projectId, scope.taskId);
    } finally {
      tampered.close();
    }
    expect(
      await source.readSourceSeal({ grant: grant('history-read') }),
    ).toEqual({ kind: 'unavailable' });
    // Restore the exact fixture snapshot so the subsequent restart assertions
    // continue to test the seal rather than the deliberate corruption.
    const repair = new DatabaseSync(path);
    try {
      repair
        .prepare(
          'UPDATE project_task_room_working_states SET snapshot_json=? WHERE project_id=? AND task_id=?',
        )
        .run(originalRow.snapshot_json, scope.projectId, scope.taskId);
    } finally {
      repair.close();
    }

    const metadata = new DatabaseSync(path);
    try {
      metadata
        .prepare(
          'UPDATE project_task_room_working_states SET compaction_floor=? WHERE project_id=? AND task_id=?',
        )
        .run('different-replay-floor', scope.projectId, scope.taskId);
      // The snapshot still decodes and the room history is unchanged. The
      // source-bound digest itself must detect this altered metadata.
      expect(
        await working.privateSnapshot({ scope: documentScope }),
      ).toBeDefined();
      expect(
        await source.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual({ kind: 'unavailable' });
      metadata
        .prepare(
          'UPDATE project_task_room_working_states SET compaction_floor=? WHERE project_id=? AND task_id=?',
        )
        .run(originalRow.compaction_floor, scope.projectId, scope.taskId);
    } finally {
      metadata.close();
    }

    expect(
      await peer.sealSource({ grant: grant('home-transfer'), ...sealIntent }),
    ).toEqual(sealed);
    expect(
      await peer.sealSource({
        grant: grant('home-transfer'),
        ...sealIntent,
        targetHomeRef: 'wrong-home',
      }),
    ).toEqual({ kind: 'conflict' });
    await source.close();
    const restarted = history(path);
    try {
      await restarted.open({ grant: grant('discover') });
      expect(await restarted.append(message('after-restart'))).toEqual({
        kind: 'denied',
      });
      expect(
        await restarted.sealSource({
          grant: grant('home-transfer'),
          ...sealIntent,
        }),
      ).toEqual(sealed);
      expect(
        await restarted.read({ grant: grant('history-read') }),
      ).toMatchObject({
        kind: 'available',
        records: [{ body: { text: 'before-seal' } }],
      });
    } finally {
      await restarted.close();
    }
  } finally {
    await source.close();
    await peer.close();
    await working.close();
  }
});

it('source seal requires a dedicated grant and rechecks it at the commit boundary', async () => {
  let checks = 0;
  const source = history(undefined, {
    capabilities: {
      resolve: async (input) => {
        if (input.required === 'home-transfer' && ++checks >= 2)
          return { kind: 'revoked' };
        return capabilities.resolve(input);
      },
    },
  });
  try {
    await source.open({ grant: grant('discover') });
    expect(
      await source.sealSource({
        grant: grant('home-transfer', 'denied'),
        ...sealIntent,
      }),
    ).toEqual({ kind: 'denied' });
    checks = 0;
    expect(
      await source.sealSource({ grant: grant('home-transfer'), ...sealIntent }),
    ).toEqual({ kind: 'denied' });
    expect(checks).toBeGreaterThanOrEqual(2);
    expect((await source.append(message('not-sealed'))).kind).toBe('committed');
  } finally {
    await source.close();
  }
});

it.each([false, true])(
  'source seal distinguishes claimed publication from replaceable working state (coalesce=%s)',
  async (coalesce) => {
    const path = databasePath();
    const source = history(path);
    const working = createProjectTaskRoomWorkingState(path);
    try {
      await source.open({ grant: grant('discover') });
      const documentScope = {
        projectId: scope.projectId,
        taskId: scope.taskId,
        documentId: 'document',
      };
      expect(
        (
          await working.settle({
            scope: documentScope,
            intentId: 'pending-edit',
            ...(coalesce ? { coalesceRevisionPublication: true as const } : {}),
            intentDigest: sha('pending-edit'),
            actorId: 'operator',
            epoch: 1,
            publicationPrincipal: {
              operatorId: 'operator',
              deviceId: 'device',
              policyRevision: 'policy-1',
            },
            operations: [
              {
                schemaVersion: 1,
                operationId: 'pending-op',
                documentId: 'document',
                replicaId: 'replica',
                actor: { actorId: 'operator', kind: 'human' },
                parents: [],
                authorizationEpoch: 1,
                kind: 'insert',
                after: null,
                text: 'not yet published',
              },
            ],
          })
        ).kind,
      ).toBe('committed');
      const sealed = await source.sealSource({
        grant: grant('home-transfer'),
        ...sealIntent,
      });
      if (coalesce) {
        expect(sealed).toMatchObject({
          kind: 'sealed',
          seal: { workingStateDigest: expect.stringMatching(/^[0-9a-f]{64}$/) },
        });
        expect(await working.read({ scope: documentScope })).toMatchObject({
          text: 'not yet published',
        });
        expect(
          await source.sealSource({
            grant: grant('home-transfer'),
            ...sealIntent,
          }),
        ).toEqual(sealed);
        expect((await source.append(message('after-seal'))).kind).toBe(
          'denied',
        );
      } else {
        expect(sealed).toEqual({ kind: 'publication-pending' });
        expect((await source.append(message('still-open'))).kind).toBe(
          'committed',
        );
      }
    } finally {
      await source.close();
      await working.close();
    }
  },
);

it('a write still waiting for permission cannot enter a room sealed meanwhile', async () => {
  const path = databasePath();
  let entered!: () => void;
  let release!: () => void;
  const atCommit = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const proceed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let checks = 0;
  const source = history(path, {
    capabilities: {
      resolve: async (input) => {
        if (input.required === 'message-write' && ++checks === 3) {
          entered();
          await proceed;
        }
        return capabilities.resolve(input);
      },
    },
  });
  const sealer = history(path);
  try {
    await source.open({ grant: grant('discover') });
    await sealer.open({ grant: grant('discover') });
    const append = source.append(message('in-flight-at-closure'));
    await atCommit;
    const sealing = sealer.sealSource({
      grant: grant('home-transfer'),
      ...sealIntent,
    });
    const sealed = await sealing;
    expect(sealed).toMatchObject({
      kind: 'sealed',
      seal: { checkpoint: { throughSeq: 0 } },
    });
    release();
    expect(await append).toEqual({ kind: 'denied' });
    expect(await source.append(message('after-race'))).toEqual({
      kind: 'denied',
    });
  } finally {
    release();
    await source.close();
    await sealer.close();
  }
});

/**
 * #1531: the lock wait is a derivation of the admission deadline, not a
 * literal. Pinned as arithmetic so a future edit that shortens the hold an
 * admitted write may take must also shorten what a competing connection
 * is willing to wait, and vice versa.
 */
it('a competing connection waits at least as long as an admitted write may hold the lock', () => {
  // Default admission deadline: two bounded phases plus resolver slack.
  expect(sqliteLockWaitMs(1_000)).toBe(2_250);
  // The old literal was 175 ms, which is below the floor now.
  expect(sqliteLockWaitMs(1_000)).toBeGreaterThan(175);
  // Bounded above by the worker response budget so a contention cannot
  // become a terminated worker.
  expect(sqliteLockWaitMs(10_000)).toBe(
    PROJECT_TASK_ROOM_LIMITS.workerResponseMs - 1_000,
  );
  // A test adapter with a tiny admission deadline still keeps a floor.
  expect(sqliteLockWaitMs(10)).toBe(270);
  expect(sqliteLockWaitMs(1)).toBeGreaterThanOrEqual(250);
});

/**
 * #1531: a seal used to give up after 175 ms and report the room
 * `unavailable` while another connection was writing. The hold here is longer
 * than that and shorter than the derived wait, so this reddens on the literal
 * and passes on the derivation.
 */
it('the seal waits through another writer that holds the lock past the old 175 ms wait', async () => {
  const path = databasePath();
  const room = history(path);
  const writer = new DatabaseSync(path, { timeout: 100 });
  try {
    await room.open({ grant: grant('discover') });
    writer.exec('BEGIN IMMEDIATE');
    const sealing = room.sealSource({
      grant: grant('home-transfer'),
      ...sealIntent,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 600));
    writer.exec('ROLLBACK');
    expect(await sealing).toMatchObject({ kind: 'sealed' });
  } finally {
    writer.close();
    await room.close();
  }
});

it('dispatch binding yields while another writer needs this event loop to finish', async () => {
  const path = databasePath();
  const events = new EventStore(path);
  const room = events.createProjectTaskRoomHistory({ capabilities });
  const writer = new DatabaseSync(path, { timeout: 100 });
  let released = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await room.open({ grant: grant('discover') });
    writer.exec('BEGIN IMMEDIATE');
    timer = setTimeout(() => {
      writer.exec('ROLLBACK');
      released = true;
    }, 10);
    await expect(
      events.bindProjectTaskRoomExecution({
        projectId: scope.projectId,
        taskId: scope.taskId,
        sessionId: 'dispatch-during-write',
      }),
    ).resolves.toEqual({ kind: 'bound' });
    expect(released).toBe(true);
  } finally {
    clearTimeout(timer);
    writer.close();
    await room.close();
    expect(events.close()).toEqual({ kind: 'closed' });
  }
}, 15_000);

it('source closure joins durable provider admission and refuses a new bound turn before invocation', async () => {
  const events = new EventStore(databasePath());
  const room = events.createProjectTaskRoomHistory({ capabilities });
  try {
    await room.open({ grant: grant('discover') });
    const binding = {
      projectId: scope.projectId,
      taskId: scope.taskId,
      sessionId: 'bound-session',
    };
    expect(await events.bindProjectTaskRoomExecution(binding)).toEqual({
      kind: 'bound',
    });
    expect(
      await events.bindProjectTaskRoomExecution({
        ...binding,
        taskId: 'other-task',
      }),
    ).toEqual({ kind: 'conflict' });
    const authority = events.sessionTurnBoundaryAuthority();
    const claimed = authority.claim(
      binding.sessionId,
      '2026-09-05T00:00:00.000Z',
    );
    if (claimed.kind !== 'owner')
      throw new Error('Expected provider admission');
    expect(
      await room.sealSource({ grant: grant('home-transfer'), ...sealIntent }),
    ).toEqual({ kind: 'execution-pending' });
    claimed.claim.notInvoked();
    expect(
      await room.sealSource({ grant: grant('home-transfer'), ...sealIntent }),
    ).toMatchObject({ kind: 'sealed' });
    const coordinator = new SessionExecutionCoordinator(authority);
    let invoked = false;
    await expect(
      coordinator.runTurnStart(binding.sessionId, async () => {
        invoked = true;
      }),
    ).rejects.toThrow('coordination is temporarily unavailable');
    expect(invoked).toBe(false);
    await expect(
      runSessionStartWithBoundary(authority, binding.sessionId, async () => {
        invoked = true;
      }),
    ).rejects.toThrow('no provider call was made');
    expect(invoked).toBe(false);
    // An existing association does not reopen sealed admission.
    expect(await events.bindProjectTaskRoomExecution(binding)).toEqual({
      kind: 'unavailable',
    });
    expect(
      await events.bindProjectTaskRoomExecution({
        ...binding,
        sessionId: 'new-session',
      }),
    ).toEqual({ kind: 'unavailable' });
  } finally {
    await room.close();
    expect(events.close()).toEqual({ kind: 'closed' });
  }
});

it('an indeterminate bound provider invocation prevents source closure after restart', async () => {
  const path = databasePath();
  const first = new EventStore(path);
  const room = first.createProjectTaskRoomHistory({ capabilities });
  const binding = {
    projectId: scope.projectId,
    taskId: scope.taskId,
    sessionId: 'uncertain-session',
  };
  try {
    await room.open({ grant: grant('discover') });
    expect(await first.bindProjectTaskRoomExecution(binding)).toEqual({
      kind: 'bound',
    });
    const claimed = first
      .sessionTurnBoundaryAuthority()
      .claim(binding.sessionId, '2026-09-05T00:00:00.000Z');
    if (claimed.kind !== 'owner')
      throw new Error('Expected provider admission');
    expect(claimed.claim.beginInvocation('2026-09-05T00:00:01.000Z')).toEqual({
      kind: 'applied',
    });
    claimed.claim.indeterminate('2026-09-05T00:00:02.000Z');
  } finally {
    await room.close();
    expect(first.close()).toEqual({ kind: 'closed' });
  }
  const restarted = new EventStore(path);
  const restoredRoom = restarted.createProjectTaskRoomHistory({ capabilities });
  try {
    expect(
      await restoredRoom.sealSource({
        grant: grant('home-transfer'),
        ...sealIntent,
      }),
    ).toEqual({ kind: 'execution-pending' });
    const authority = restarted.sessionTurnBoundaryAuthority();
    expect(authority.hasPossibleEffect(binding.sessionId)).toEqual({
      kind: 'available',
      active: true,
    });
    // Production feeds the trusted terminal observer after the append commits;
    // elapsed time alone is no proof.
    const exited: CanonicalRuntimeEvent = {
      eventId: 'exit-uncertain-session',
      provider: 'claude',
      threadId: binding.sessionId,
      sessionId: binding.sessionId,
      createdAt: '2026-09-05T00:00:03.000Z',
      method: 'session.exited',
      exitCode: 0,
    };
    restarted.appendEvent(exited);
    expect(authority.observe(exited)).toEqual({ kind: 'applied' });
    expect(
      await restoredRoom.sealSource({
        grant: grant('home-transfer'),
        ...sealIntent,
      }),
    ).toMatchObject({ kind: 'sealed' });
  } finally {
    await restoredRoom.close();
    expect(restarted.close()).toEqual({ kind: 'closed' });
  }
});

it('reads only the latest authorized records in chronological order', async () => {
  const room = history();
  try {
    await room.open({ grant: grant('discover') });
    for (const id of ['a', 'b', 'c', 'd', 'e']) await room.append(message(id));
    const latest = async (limit: number) => {
      const page = await room.readLatest({
        grant: grant('history-read'),
        limit,
      });
      if (page.kind !== 'available') return page.kind;
      return page.records.map((record) => record.envelope.proposal.proposalId);
    };
    expect(await latest(2)).toEqual(['d', 'e']);
    expect(await latest(50)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(await latest(0)).toBe('unavailable');
    expect(
      await room.readLatest({
        grant: grant('history-read', 'denied'),
        limit: 2,
      }),
    ).toEqual({ kind: 'denied' });
  } finally {
    await room.close();
  }
});

it('finds an exact retained proposal through the validated history reader', async () => {
  const room = history();
  try {
    await room.open({ grant: grant('discover') });
    await room.append(message('lookup-first'));
    await room.append(message('lookup-second'));
    await room.append(message('lookup-last'));
    const page = await room.read({ grant: grant('history-read') });
    if (page.kind !== 'available') throw new Error('Expected readable history');
    expect(
      await room.findByProposal({
        grant: grant('history-read'),
        proposalId: 'lookup-second',
      }),
    ).toEqual(page.records[1]);
    expect(
      await room.findByProposal({
        grant: grant('history-read', 'denied'),
        proposalId: 'lookup-second',
      }),
    ).toBeUndefined();
    expect(
      await room.findByProposal({
        grant: grant('history-read'),
        proposalId: 'missing',
      }),
    ).toBeUndefined();
  } finally {
    await room.close();
  }
});

it('proposal lookup refuses a grant revoked between location and delivery', async () => {
  let armed = false;
  let reads = 0;
  const room = history(undefined, {
    capabilities: {
      resolve: async (input) => {
        if (armed && ++reads >= 2) return { kind: 'revoked' };
        return capabilities.resolve(input);
      },
    },
  });
  try {
    await room.open({ grant: grant('discover') });
    await room.append(message('lookup-revoked'));
    armed = true;
    expect(
      await room.findByProposal({
        grant: grant('history-read'),
        proposalId: 'lookup-revoked',
      }),
    ).toBeUndefined();
    expect(reads).toBeGreaterThanOrEqual(2);
  } finally {
    await room.close();
  }
});

it('proposal lookup does not fabricate pruned records from retained identity receipts', async () => {
  const room = history();
  try {
    await room.open({ grant: grant('discover') });
    for (let i = 0; i < TEST_RETENTION + 2; i++)
      await room.append(message(`retained-${i}`));
    expect(
      await room.findByProposal({
        grant: grant('history-read'),
        proposalId: 'retained-0',
      }),
    ).toBeUndefined();
    expect(
      await room.findByProposal({
        grant: grant('history-read'),
        proposalId: `retained-${TEST_RETENTION + 1}`,
      }),
    ).toMatchObject({ body: { text: `retained-${TEST_RETENTION + 1}` } });
  } finally {
    await room.close();
  }
});

it('proposal lookup reuses corruption refusal instead of returning unchecked indexed data', async () => {
  const path = databasePath();
  const room = history(path);
  try {
    await room.open({ grant: grant('discover') });
    await room.append(message('lookup-corrupt'));
    rewriteCommittedRecord(path, 'lookup-corrupt', (record) => {
      record.body.text = 'tampered';
    });
    expect(
      await room.findByProposal({
        grant: grant('history-read'),
        proposalId: 'lookup-corrupt',
      }),
    ).toBeUndefined();
  } finally {
    await room.close();
  }
});

it('reads a copied closing seal without creating or releasing write authority', async () => {
  const sourcePath = databasePath();
  const source = history(sourcePath);
  await source.open({ grant: grant('discover') });
  expect(await source.readSourceSeal({ grant: grant('history-read') })).toEqual(
    { kind: 'unsealed' },
  );
  expect((await source.append(message('before-copy'))).kind).toBe('committed');
  const sealed = await source.sealSource({
    grant: grant('home-transfer'),
    ...sealIntent,
  });
  expect(sealed.kind).toBe('sealed');
  await source.close();
  const targetPath = databasePath();
  copyFileSync(sourcePath, targetPath);
  rmSync(sourcePath);
  const target = history(targetPath);
  try {
    expect(
      await target.readSourceSeal({ grant: grant('history-read') }),
    ).toEqual(sealed);
    expect(
      await target.readSourceSeal({ grant: grant('history-read', 'denied') }),
    ).toEqual({ kind: 'denied' });
    expect(await target.append(message('target-has-no-authority'))).toEqual({
      kind: 'denied',
    });
    expect(await target.read({ grant: grant('history-read') })).toMatchObject({
      kind: 'available',
      records: [{ body: { text: 'before-copy' } }],
    });
  } finally {
    await target.close();
  }
});

it('rechecks source-seal read authorization at delivery', async () => {
  let checks = 0;
  const source = history(undefined, {
    capabilities: {
      resolve: async (input) => {
        if (input.required === 'history-read' && ++checks >= 2)
          return { kind: 'revoked' };
        return capabilities.resolve(input);
      },
    },
  });
  try {
    await source.open({ grant: grant('discover') });
    await source.sealSource({ grant: grant('home-transfer'), ...sealIntent });
    expect(
      await source.readSourceSeal({ grant: grant('history-read') }),
    ).toEqual({ kind: 'denied' });
    expect(checks).toBeGreaterThanOrEqual(2);
  } finally {
    await source.close();
  }
});

it.each(['checkpoint', 'oversized', 'history'])(
  'refuses %s corruption while retaining the source seal',
  async (fault) => {
    const path = databasePath();
    const source = history(path);
    try {
      await source.open({ grant: grant('discover') });
      await source.append(message('sealed-integrity'));
      await source.sealSource({ grant: grant('home-transfer'), ...sealIntent });
      if (fault === 'history')
        rewriteCommittedRecord(path, 'sealed-integrity', (record) => {
          record.body.text = 'tampered';
        });
      else {
        const db = new DatabaseSync(path);
        try {
          db.prepare(
            'UPDATE project_task_room_source_seals SET checkpoint_json=?',
          ).run(fault === 'oversized' ? 'x'.repeat(65536) : '{}');
        } finally {
          db.close();
        }
      }
      expect(
        await source.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual({ kind: 'unavailable' });
      expect((await source.append(message('cannot-clear-seal'))).kind).not.toBe(
        'committed',
      );
    } finally {
      await source.close();
    }
  },
);

it('does not invent document integrity evidence for an older source seal', async () => {
  const path = databasePath();
  const source = history(path);
  try {
    await source.open({ grant: grant('discover') });
    await source.sealSource({ grant: grant('home-transfer'), ...sealIntent });
    const legacy = new DatabaseSync(path);
    try {
      legacy.exec('DELETE FROM project_task_room_seal_state');
    } finally {
      legacy.close();
    }
    expect(
      await source.readSourceSeal({ grant: grant('history-read') }),
    ).toEqual({ kind: 'unavailable' });
    expect(
      await source.sealSource({ grant: grant('home-transfer'), ...sealIntent }),
    ).toEqual({ kind: 'unavailable' });
    expect(await source.append(message('legacy-stays-sealed'))).toEqual({
      kind: 'denied',
    });
  } finally {
    await source.close();
  }
});

it('holds real controller ownership until a durable room receipt settles after restart', async () => {
  const database = new DatabaseSync(databasePath());
  database.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
  const transfers = createAuthorizedSqlitePlannedHomeTransferStore(
    database,
    () => true,
  );
  const admissions = createPlannedHomeAdmissionStore(database, () => true);
  const owner = {
    tenantId: 'personal-controller:test',
    channelId: projectTaskRoomChannelId(scope),
    homeRef: 'paired:source',
    policyRevision: 'policy-1',
    revision: 0,
  };
  expect(transfers.initialize(owner).kind).toBe('stored');
  let acknowledgeReceipt = false;
  let beginCalls = 0;
  // Trusted fixture composition only; production needs a separate control session.
  const identity = (
    input: Parameters<ProjectTaskRoomWriteAdmissionPort['begin']>[0],
  ) => ({
    tenantId: owner.tenantId,
    channelId: input.channelId,
    admissionId: input.proposalId,
    ownerRevision: owner.revision,
    homeRef: owner.homeRef,
    kind: 'room-write' as const,
    intentDigest: input.intentDigest,
  });
  const port: ProjectTaskRoomWriteAdmissionPort = {
    async begin(input) {
      beginCalls += 1;
      const result = admissions.begin(identity(input));
      return result.kind === 'stored' && result.value.state === 'unresolved'
        ? { kind: 'admitted' }
        : { kind: 'denied' };
    },
    async finish(input) {
      if (!acknowledgeReceipt) return { kind: 'unavailable' };
      const result = admissions.finish({
        ...identity(input),
        receiptDigest: input.receiptDigest,
      });
      return result.kind === 'stored' && result.value.state === 'finished'
        ? { kind: 'finished' }
        : { kind: 'unavailable' };
    },
  };
  const path = databasePath();
  let room = history(path, { roomWriteAdmissions: port });
  try {
    await room.open({ grant: grant('discover') });
    expect(await room.append(message('durable-write'))).toEqual({
      kind: 'unavailable',
    });
    const intent = {
      tenantId: owner.tenantId,
      channelId: owner.channelId,
      operationId: 'move',
      sourceHomeRef: owner.homeRef,
      targetHomeRef: 'paired:target',
      policyRevision: owner.policyRevision,
      expectedRevision: owner.revision,
    };
    expect(transfers.prepare(intent).kind).toBe('stored');
    expect(await room.append(message('after-prepare'))).toEqual({
      kind: 'denied',
    });
    const sealed = await room.sealSource({
      grant: grant('home-transfer'),
      operationId: intent.operationId,
      sourceHomeRef: intent.sourceHomeRef,
      targetHomeRef: intent.targetHomeRef,
    });
    expect(sealed.kind).toBe('sealed');
    if (sealed.kind !== 'sealed') throw new Error('Missing actual source seal');
    const closed = transfers.recordClosure(
      owner.tenantId,
      intent.operationId,
      sealed.seal,
    );
    if (closed.kind !== 'stored' || !closed.value.closureDigest)
      throw new Error('Missing closure');
    expect(
      transfers.recordReady(
        owner.tenantId,
        intent.operationId,
        intent.targetHomeRef,
        closed.value.closureDigest,
      ).kind,
    ).toBe('stored');
    expect(transfers.commit(owner.tenantId, intent.operationId)).toEqual({
      kind: 'admission-pending',
    });
    await room.close();
    room = history(path, { roomWriteAdmissions: port });
    acknowledgeReceipt = true;
    const attemptsBeforeReplay = beginCalls;
    expect(await room.append(message('durable-write'))).toMatchObject({
      kind: 'duplicate',
    });
    expect(beginCalls).toBe(attemptsBeforeReplay);
    expect(transfers.commit(owner.tenantId, intent.operationId)).toMatchObject({
      kind: 'stored',
      value: { phase: 'committed' },
    });
    expect(await room.append(message('old-source-after-transfer'))).toEqual({
      kind: 'denied',
    });
    const contents = await room.read({ grant: grant('history-read') });
    expect(contents).toMatchObject({
      kind: 'available',
      records: expect.arrayContaining([expect.any(Object)]),
    });
    if (contents.kind !== 'available')
      throw new Error('Missing durable room history');
    expect(contents.records).toHaveLength(1);
  } finally {
    await room.close();
    database.close();
  }
});

it('feedback preserves legacy bytes, fences downgraded writers and replays permanent identities after output deletion and retention', async () => {
  const path = databasePath();
  let retained = false;
  let authorized = true;
  const options: Parameters<typeof history>[1] = {
    limits: {
      retentionRecords: 2,
      retentionBytes: 1024 * 1024,
      maxIdentities: 20,
    },
    capabilities: {
      resolve: async (input) =>
        authorized ? capabilities.resolve(input) : { kind: 'revoked' },
    },
    outputFeedbackTargets: {
      validate: async () => (retained ? 'admitted' : 'denied'),
    },
  };
  let room = history(path, options);
  try {
    await room.open({ grant: grant('discover') });
    expect((await room.append(message('legacy'))).kind).toBe('committed');
    const db = new DatabaseSync(path);
    const legacy = db
      .prepare(
        'SELECT record_json FROM project_task_room_records WHERE proposal_id=?',
      )
      .get('legacy') as { record_json: string };
    const feedback = {
      grant: grant('message-write'),
      intent: {
        proposalId: 'review',
        occurredAt: '2026-10-03T00:00:00.000Z',
        body: {
          kind: 'output-feedback' as const,
          target: {
            outputId: 'output-1',
            digest: `sha256:${'a'.repeat(64)}` as const,
            taskCreatedAt: '2026-10-01T00:00:00.000Z',
          },
          review: 'accepted' as const,
          text: 'Reviewed this exact version.',
        },
      },
    };
    expect(await room.append(feedback)).toEqual({ kind: 'denied' });
    expect(
      db
        .prepare(
          'SELECT proposal_id FROM project_task_room_records WHERE proposal_id=?',
        )
        .get('review'),
    ).toBeUndefined();
    retained = true;
    const first = await room.append(feedback);
    expect(first.kind).toBe('committed');
    const mixed = await room.read({ grant: grant('history-read') });
    expect(mixed.kind).toBe('available');
    if (mixed.kind !== 'available') throw new Error('expected mixed history');
    expect(mixed.records.map((record) => record.schemaVersion)).toEqual([
      'station.project-task-room/v2',
      'station.project-task-room/v3',
    ]);
    expect(
      db
        .prepare(
          'SELECT record_json FROM project_task_room_records WHERE proposal_id=?',
        )
        .get('legacy'),
    ).toEqual(legacy);
    // This is the exact old writer INSERT seam, independent of parent validation.
    expect(() =>
      db
        .prepare(
          "INSERT INTO project_task_room_records(channel_id,epoch,seq,proposal_id,proposal_digest,envelope_digest,checkpoint_digest,record_json,record_bytes) SELECT channel_id,epoch,99,'downgrade',proposal_digest,envelope_digest,checkpoint_digest,record_json,record_bytes FROM project_task_room_records WHERE proposal_id='legacy'",
        )
        .run(),
    ).toThrow('room requires v3 writer');
    retained = false;
    expect(await room.append(feedback)).toEqual({
      kind: 'duplicate',
      receipt: first.kind === 'committed' ? first.receipt : undefined,
    });
    expect(
      await room.append({
        ...feedback,
        intent: {
          ...feedback.intent,
          body: { ...feedback.intent.body, text: 'Changed statement' },
        },
      }),
    ).toEqual({ kind: 'rejected', reason: 'idempotency-conflict' });
    expect(
      await room.append({
        ...feedback,
        intent: { ...feedback.intent, proposalId: 'fresh' },
      }),
    ).toEqual({ kind: 'denied' });
    await room.append(message('suffix-1'));
    await room.append(message('suffix-2'));
    expect(
      db
        .prepare(
          'SELECT record_json FROM project_task_room_records WHERE proposal_id=?',
        )
        .get('review'),
    ).toBeUndefined();
    expect(await room.append(feedback)).toEqual({
      kind: 'duplicate',
      receipt: first.kind === 'committed' ? first.receipt : undefined,
    });
    await room.close();
    room = history(path, options);
    expect(await room.append(feedback)).toEqual({
      kind: 'duplicate',
      receipt: first.kind === 'committed' ? first.receipt : undefined,
    });
    expect(() =>
      db
        .prepare(
          "INSERT INTO project_task_room_records(channel_id,epoch,seq,proposal_id,proposal_digest,envelope_digest,checkpoint_digest,record_json,record_bytes) SELECT channel_id,epoch,99,'downgrade-after-restart',proposal_digest,envelope_digest,checkpoint_digest,json_set(record_json,'$.schemaVersion','station.project-task-room/v2'),record_bytes FROM project_task_room_records WHERE proposal_id='suffix-2'",
        )
        .run(),
    ).toThrow('room requires v3 writer');
    authorized = false;
    expect(await room.append(feedback)).toEqual({ kind: 'denied' });
    db.close();
  } finally {
    await room.close();
  }
});

it('writes member records as v5 and permanently fences older writers after retention and restart', async () => {
  const path = databasePath();
  let member = false;
  const options: Parameters<typeof history>[1] = {
    limits: {
      retentionRecords: 2,
      retentionBytes: 1024 * 1024,
      maxIdentities: 20,
    },
    capabilities: {
      resolve: async (input) => {
        const result = await capabilities.resolve(input);
        return result.kind === 'granted' && member
          ? {
              ...result,
              receipt: {
                ...result.receipt,
                principal: {
                  kind: 'member',
                  principalId: 'human:local-account:alice',
                  deviceId: 'device-a',
                },
              },
            }
          : result;
      },
    },
  };
  let room = history(path, options);
  let db: InstanceType<typeof DatabaseSync> | undefined;
  try {
    await room.open({ grant: grant('discover') });
    db = new DatabaseSync(path);
    expect((await room.append(message('legacy'))).kind).toBe('committed');
    member = true;
    expect((await room.append(message('member'))).kind).toBe('committed');
    const memberPage = await room.read({ grant: grant('history-read') });
    expect(memberPage.kind).toBe('available');
    if (memberPage.kind !== 'available')
      throw new Error('expected member history');
    expect(memberPage.records[1]).toMatchObject({
      schemaVersion: 'station.project-task-room/v5',
      principal: {
        kind: 'member',
        principalId: 'human:local-account:alice',
        deviceId: 'device-a',
      },
    });
    member = false;
    expect((await room.append(message('after-member'))).kind).toBe('committed');
    expect((await room.append(message('after-pruning'))).kind).toBe(
      'committed',
    );
    await room.close();
    room = history(path, options);
    expect((await room.append(message('after-restart'))).kind).toBe(
      'committed',
    );
    expect(() =>
      db!
        .prepare(
          "INSERT INTO project_task_room_records(channel_id,epoch,seq,proposal_id,proposal_digest,envelope_digest,checkpoint_digest,record_json,record_bytes) SELECT channel_id,epoch,99,'old-writer',proposal_digest,envelope_digest,checkpoint_digest,json_set(record_json,'$.schemaVersion','station.project-task-room/v4'),record_bytes FROM project_task_room_records WHERE proposal_id='after-restart'",
        )
        .run(),
    ).toThrow('room requires v5 writer');
  } finally {
    db?.close();
    await room.close();
  }
});

it('preserves trimmed proposal receipts and refuses a nonempty target or revoked import without partial rows', async () => {
  const source = history();
  const existing = history();
  const target = history();
  const authorized = {
    grant: grant('home-transfer'),
    ...sealIntent,
    current: () => true,
  };
  const read = { grant: grant('history-read') };
  try {
    for (const room of [source, existing, target])
      expect((await room.open({ grant: grant('discover') })).kind).toBe(
        'opened',
      );
    const first = await source.append(message('original'));
    expect(first.kind).toBe('committed');
    for (let index = 0; index < TEST_RETENTION; index++)
      expect((await source.append(message(`next-${index}`))).kind).toBe(
        'committed',
      );
    const check = await target.transferReplica({
      ...authorized,
      replica: { action: 'check' },
    });
    if (check.kind !== 'ready') throw new Error('Expected an empty target');
    expect(
      await source.transferReplica({
        ...authorized,
        replica: { action: 'export', scopeDigest: '0'.repeat(64) },
      }),
    ).toEqual({ kind: 'conflict' });
    expect(await source.readSourceSeal(read)).toEqual({ kind: 'unsealed' });
    const archive = await source.transferReplica({
      ...authorized,
      replica: { action: 'export', scopeDigest: check.scopeDigest },
    });
    if (archive.kind !== 'exported')
      throw new Error('Expected a sealed room archive');
    const replica = { action: 'import' as const, packet: archive.packet };
    expect((await existing.append(message('do not overwrite'))).kind).toBe(
      'committed',
    );
    expect(await existing.transferReplica({ ...authorized, replica })).toEqual({
      kind: 'conflict',
    });
    expect(await existing.read(read)).toMatchObject({
      kind: 'available',
      records: [{ body: { text: 'do not overwrite' } }],
    });
    expect(await existing.readSourceSeal(read)).toEqual({ kind: 'unsealed' });
    const reserve = {
      ...authorized,
      replica: { action: 'reserve' as const, scopeDigest: check.scopeDigest },
    };
    expect(await target.transferReplica({ ...authorized, replica })).toEqual({
      kind: 'conflict',
    });
    expect(await existing.transferReplica(reserve)).toEqual({
      kind: 'conflict',
    });
    expect(await target.transferReplica(reserve)).toEqual(check);
    let checks = 0;
    expect(
      await target.transferReplica({
        ...authorized,
        replica,
        current: () => ++checks === 1,
      }),
    ).toEqual({ kind: 'denied' });
    expect(checks).toBe(2);
    expect(await target.readSourceSeal(read)).toEqual({ kind: 'unsealed' });
    expect(await target.read(read)).toMatchObject({
      kind: 'available',
      records: [],
    });
    expect(
      await target.transferReplica({
        ...authorized,
        operationId: 'other-operation',
        replica,
      }),
    ).toEqual({ kind: 'conflict' });
    expect(await target.transferReplica({ ...authorized, replica })).toEqual({
      kind: 'imported',
    });
    expect(await target.transferReplica({ ...authorized, replica })).toEqual({
      kind: 'imported',
    });
    expect(await target.readSourceSeal(read)).toEqual(
      await source.readSourceSeal(read),
    );
    expect(await target.append(message('original'))).toMatchObject({
      ...first,
      kind: 'duplicate',
    });
    expect(await target.append(message('another'))).toEqual({ kind: 'denied' });
  } finally {
    await Promise.all([source.close(), existing.close(), target.close()]);
  }
});

it('moves edit replay, save history, an unclaimed publication and Task memory without replaying a wake', async () => {
  const sourcePath = databasePath();
  const targetPath = databasePath();
  const sourceStore = new EventStore(sourcePath);
  const targetStore = new EventStore(targetPath);
  const source = history(sourcePath);
  const target = history(targetPath);
  const working = createProjectTaskRoomWorkingState(sourcePath, {
    maxRetainedOperations: 1,
  });
  const restored = createProjectTaskRoomWorkingState(targetPath);
  const document = {
    projectId: scope.projectId,
    taskId: scope.taskId,
    documentId: 'plan',
  };
  const sourceTask = {
    projectId: scope.projectId,
    taskId: scope.taskId,
    taskCreatedAt: '2026-08-01T00:00:00.000Z',
  };
  const targetTask = {
    ...sourceTask,
    taskCreatedAt: '2026-08-02T00:00:00.000Z',
  };
  const approved = {
    grant: grant('home-transfer'),
    ...sealIntent,
    current: () => true,
    taskDigest: sha('task'),
    taskCreatedAt: sourceTask.taskCreatedAt,
  };
  const receiving = { ...approved, taskCreatedAt: targetTask.taskCreatedAt };
  const read = { grant: grant('history-read') };
  const edit = (id: string) => ({
    scope: document,
    intentId: id,
    intentDigest: sha(id),
    actorId: 'operator',
    epoch: 1,
    coalesceRevisionPublication: true as const,
    operations: [
      {
        schemaVersion: 1 as const,
        operationId: id,
        documentId: document.documentId,
        replicaId: id,
        actor: { actorId: 'operator', kind: 'human' as const },
        parents: [],
        authorizationEpoch: 1,
        kind: 'insert' as const,
        after: null,
        text: id,
      },
    ],
  });
  try {
    for (const room of [source, target])
      expect((await room.open({ grant: grant('discover') })).kind).toBe(
        'opened',
      );
    const check = await target.transferReplica({
      ...receiving,
      replica: { action: 'check' },
    });
    if (check.kind !== 'ready') throw new Error('Expected an empty target');
    const send = {
      ...approved,
      replica: { action: 'export' as const, scopeDigest: check.scopeDigest },
    };
    expect(
      await source.transferReplica({ ...send, taskDigest: sha('changed') }),
    ).toEqual({ kind: 'conflict' });
    const first = await working.settle(edit('first'));
    const second = await working.settle(edit('second'));
    if (
      first.kind !== 'committed' ||
      second.kind !== 'committed' ||
      !first.revision ||
      !second.revision
    )
      throw new Error('Expected two saves');
    const memory = sourceStore.taskMemoryStore();
    const destination = targetStore.taskMemoryStore();
    const author = { kind: 'person' as const, principalId: 'alice' };
    expect(
      memory.updateSummary({
        ...sourceTask,
        author,
        baseRevision: 0,
        text: 'Start',
      }).kind,
    ).toBe('updated');
    expect(
      memory.updateSummary({
        ...sourceTask,
        author,
        baseRevision: 1,
        text: 'Finish',
      }).kind,
    ).toBe('updated');
    expect(
      memory.updateSummary({
        ...targetTask,
        author,
        baseRevision: 0,
        text: 'unrelated memory',
      }).kind,
    ).toBe('updated');
    const question = { kind: 'question' as const, key: 'choice' };
    expect(
      memory.writeRecord({
        ...sourceTask,
        author,
        write: { ...question, text: 'Which one?' },
      }).kind,
    ).toBe('recorded');
    expect(
      memory.writeRecord({
        ...sourceTask,
        author,
        write: { ...question, action: 'answer', text: 'B', keepInBrief: true },
      }).kind,
    ).toBe('recorded');
    expect(await source.transferReplica(send)).toEqual({ kind: 'conflict' });
    expect(await source.readSourceSeal(read)).toEqual({ kind: 'unsealed' });
    memory.acknowledgeQuestionWake({
      ...sourceTask,
      key: question.key,
      version: 2,
      action: 'answer',
    });
    const inspect = {
      ...approved,
      replica: { action: 'inspect' as const, scopeDigest: check.scopeDigest },
    };
    expect(await source.transferReplica(inspect)).toEqual(check);
    expect(await source.readSourceSeal(read)).toEqual({ kind: 'unsealed' });
    const reserve = {
      ...receiving,
      replica: { action: 'reserve' as const, scopeDigest: check.scopeDigest },
    };
    expect(await target.transferReplica(reserve)).toEqual(check);
    expect(await target.transferReplica(reserve)).toEqual(check);
    expect(
      await target.transferReplica({ ...reserve, taskCreatedAt: 'different' }),
    ).toEqual({ kind: 'conflict' });
    expect(
      await target.transferReplica({ ...reserve, operationId: 'different' }),
    ).toEqual({ kind: 'conflict' });
    expect(await target.readSourceSeal(read)).toEqual({ kind: 'unsealed' });
    expect(await target.append(message('blocked-before-import'))).toEqual({
      kind: 'denied',
    });
    expect(await restored.settle(edit('racing'))).toEqual({
      kind: 'unavailable',
    });
    expect(
      await restored.recovery({
        scope: document,
        generation: 'one',
        value: {},
      }),
    ).toBe('unavailable');
    expect(
      await targetStore.bindProjectTaskRoomExecution({
        ...targetTask,
        sessionId: 'racing',
      }),
    ).toEqual({ kind: 'unavailable' });
    expect(
      destination.updateSummary({
        ...targetTask,
        author,
        baseRevision: 0,
        text: 'race',
      }),
    ).toEqual({ kind: 'stale' });
    const archive = await source.transferReplica(send);
    expect(await source.transferReplica(inspect)).toEqual(check);
    expect(archive.kind).toBe('exported');
    if (archive.kind !== 'exported') throw new Error('Expected export');
    expect(archive.packet).not.toContain('unrelated memory');
    expect(await source.transferReplica(send)).toEqual(archive);
    const packetDigest = sha(archive.packet);
    expect(await source.readSourceSeal(read)).toMatchObject({
      kind: 'sealed',
      seal: { workingStateDigest: packetDigest },
    });
    const receive = {
      ...receiving,
      replica: { action: 'import' as const, packet: archive.packet },
    };
    expect(
      await source.transferReplica({
        ...receive,
        taskCreatedAt: sourceTask.taskCreatedAt,
      }),
    ).toEqual({ kind: 'conflict' });
    expect(
      await source.transferReplica({
        ...approved,
        replica: { action: 'activate', packetDigest },
      }),
    ).toEqual({ kind: 'conflict' });
    const forged = JSON.parse(archive.packet);
    forged[7][0][0][3] = JSON.stringify({
      revision: first.revision,
      text: first.text,
      kind: 'committed',
    });
    expect(
      await target.transferReplica({
        ...receiving,
        replica: { action: 'import', packet: JSON.stringify(forged) },
      }),
    ).toEqual({ kind: 'conflict' });
    expect(destination.readSummary(targetTask)).toBeUndefined();
    expect(await restored.receipt(edit('first'))).toEqual({ kind: 'missing' });
    expect(await target.transferReplica(receive)).toEqual({ kind: 'imported' });
    expect(await target.transferReplica(reserve)).toEqual(check);
    expect(
      await target.transferReplica({
        ...send,
        taskCreatedAt: targetTask.taskCreatedAt,
      }),
    ).toEqual({ kind: 'conflict' });
    expect(
      await target.transferReplica({
        ...receive,
        taskCreatedAt: sourceTask.taskCreatedAt,
      }),
    ).toEqual({ kind: 'conflict' });
    expect(await target.readSourceSeal(read)).toEqual(
      await source.readSourceSeal(read),
    );
    expect(await restored.receipt(edit('first'))).toEqual({
      ...first,
      kind: 'duplicate',
    });
    expect(
      await restored.receipt({
        ...edit('first'),
        intentDigest: sha('different'),
      }),
    ).toEqual({ kind: 'conflict' });
    expect(
      await restored.read({ scope: document, after: first.revision }),
    ).toEqual(await working.read({ scope: document, after: first.revision }));
    expect(
      await restored.readRevisionOrdinals({
        scope: document,
        revision: second.revision,
        revisions: [first.revision, second.revision],
      }),
    ).toEqual({
      kind: 'available',
      revisionOrdinals: { [first.revision]: 1, [second.revision]: 2 },
    });
    const publication = await working.readRevisionPublication({
      scope: document,
    });
    expect(publication).toMatchObject({
      kind: 'available',
      publication: { freezeRequested: false },
    });
    expect(await restored.readRevisionPublication({ scope: document })).toEqual(
      publication,
    );
    expect(
      destination.listSummaryRevisions({ ...targetTask, limit: 10 }),
    ).toEqual(memory.listSummaryRevisions({ ...sourceTask, limit: 10 }));
    expect(
      destination.listRecordVersions({ ...targetTask, ...question }),
    ).toEqual(memory.listRecordVersions({ ...sourceTask, ...question }));
    expect(destination.pendingQuestionWakes()).toEqual([]);
    const changed = new DatabaseSync(targetPath);
    try {
      changed
        .prepare(
          'UPDATE project_task_room_working_batches SET intent_digest=? WHERE intent_id=?',
        )
        .run(sha('changed'), 'first');
    } finally {
      changed.close();
    }
    expect(await target.readSourceSeal(read)).toEqual({ kind: 'unavailable' });
    expect(
      await target.transferReplica({
        ...receiving,
        replica: { action: 'activate', packetDigest },
      }),
    ).toEqual({ kind: 'conflict' });
    expect(await target.append(message('blocked'))).toEqual({ kind: 'denied' });
  } finally {
    await Promise.all([
      source.close(),
      target.close(),
      working.close(),
      restored.close(),
    ]);
    sourceStore.close();
    targetStore.close();
  }
});

it('activates only the matching target once and rechecks authority on a retry after another save', async () => {
  const source = history();
  const path = databasePath();
  const target = history(path);
  const approved = {
    grant: grant('home-transfer'),
    ...sealIntent,
    current: () => true,
    taskDigest: sha('task'),
    taskCreatedAt: '2026-08-01T00:00:00.000Z',
  };
  try {
    expect((await source.open({ grant: grant('discover') })).kind).toBe(
      'opened',
    );
    expect((await source.append(message('seed'))).kind).toBe('committed');
    const check = await target.transferReplica({
      ...approved,
      replica: { action: 'check' },
    });
    if (check.kind !== 'ready') throw new Error('Expected an empty target');
    const send = {
      ...approved,
      replica: { action: 'export' as const, scopeDigest: check.scopeDigest },
    };
    expect(
      await target.transferReplica({
        ...approved,
        replica: { action: 'reserve', scopeDigest: check.scopeDigest },
      }),
    ).toEqual(check);
    const archive = await source.transferReplica(send);
    if (archive.kind !== 'exported') throw new Error('Expected an export');
    const packetDigest = sha(archive.packet);
    const receive = {
      ...approved,
      replica: { action: 'import' as const, packet: archive.packet },
    };
    expect(await target.transferReplica(receive)).toEqual({ kind: 'imported' });
    const activate = {
      ...approved,
      replica: { action: 'activate' as const, packetDigest },
    };
    let checks = 0;
    expect(
      await target.transferReplica({
        ...activate,
        current: () => ++checks === 1,
      }),
    ).toEqual({ kind: 'denied' });
    expect(checks).toBe(2);
    expect(await target.append(message('before'))).toEqual({ kind: 'denied' });
    expect(
      await target.transferReplica({
        ...activate,
        replica: { action: 'activate', packetDigest: sha('other') },
      }),
    ).toEqual({ kind: 'conflict' });
    expect(await target.transferReplica(activate)).toEqual({
      kind: 'activated',
    });
    expect((await target.append(message('after'))).kind).toBe('committed');
    expect(await source.append(message('former-source'))).toEqual({
      kind: 'denied',
    });
    await target.close();
    const restarted = history(path);
    try {
      checks = 0;
      expect(
        await restarted.transferReplica({
          ...activate,
          current: () => ++checks === 1,
        }),
      ).toEqual({ kind: 'denied' });
      expect(checks).toBe(2);
      expect(
        await restarted.transferReplica({ ...activate, operationId: 'other' }),
      ).toEqual({ kind: 'conflict' });
      expect(await restarted.transferReplica(activate)).toEqual({
        kind: 'activated',
      });
      expect(await restarted.transferReplica(receive)).toEqual({
        kind: 'conflict',
      });
      expect(await restarted.transferReplica(send)).toEqual({
        kind: 'conflict',
      });
      expect(await restarted.sealSource(approved)).toEqual({
        kind: 'conflict',
      });
      expect(
        await restarted.read({ grant: grant('history-read') }),
      ).toMatchObject({
        kind: 'available',
        records: [{ body: { text: 'seed' } }, { body: { text: 'after' } }],
      });
    } finally {
      await restarted.close();
    }
  } finally {
    await source.close();
    await target.close();
  }
});

it('refuses to infer a source or target role from a seal without a replica receipt', async () => {
  const source = history();
  const target = history();
  const approved = {
    grant: grant('home-transfer'),
    ...sealIntent,
    current: () => true,
  };
  try {
    expect((await source.open({ grant: grant('discover') })).kind).toBe(
      'opened',
    );
    const check = await target.transferReplica({
      ...approved,
      replica: { action: 'check' },
    });
    if (check.kind !== 'ready') throw new Error('Expected an empty target');
    expect((await source.sealSource(approved)).kind).toBe('sealed');
    expect(
      await source.transferReplica({
        ...approved,
        replica: { action: 'check' },
      }),
    ).toEqual({ kind: 'conflict' });
    expect(
      await source.transferReplica({
        ...approved,
        replica: { action: 'export', scopeDigest: check.scopeDigest },
      }),
    ).toEqual({ kind: 'conflict' });
  } finally {
    await source.close();
    await target.close();
  }
});
