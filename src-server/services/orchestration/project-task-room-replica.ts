import { createHash } from 'node:crypto';
import type { ProjectTaskRoomScope } from '@kontourai/station-contracts/project-task-room';
import { PROJECT_TASK_ROOM_RUNTIME_MIGRATION } from '../../domain/migrations/006-project-task-room-runtime.js';
import { SharedWorkingState } from '../../domain/shared-working-state.js';
import { plainDataObject } from './bounded-json.js';
import {
  type ProjectTaskRoomSourceSeal,
  persistProjectTaskRoomSourceSeal,
  readProjectTaskRoomSourceSeal,
} from './project-task-room-source-seal.js';

/** One bounded, room-local archive. Never serialize an EventStore or accept SQL from a peer. */
export const REPLICA_BYTES = 2 * 1024 * 1024;
export const REPLICA_HTTP_BYTES = REPLICA_BYTES * 2 + 8192;
export type ReplicaIntent = Pick<
  ProjectTaskRoomSourceSeal,
  'operationId' | 'sourceHomeRef' | 'targetHomeRef'
>;
export type ReplicaAction =
  | { action: 'check' }
  | { action: 'export'; scopeDigest: string }
  | { action: 'import'; packet: string };
export type ReplicaOutcome =
  | { kind: 'exported'; packet: string }
  | { kind: 'ready'; scopeDigest: string }
  | { kind: 'imported' }
  | {
      kind:
        | 'denied'
        | 'conflict'
        | 'unavailable'
        | 'execution-pending'
        | 'publication-pending';
    };
export const replicaDigest = (packet: string) =>
  createHash('sha256').update(packet).digest('hex');
export function validReplicaAction(value: unknown): value is ReplicaAction {
  if (!plainDataObject(value)) return false;
  if (value.action === 'check') return Object.keys(value).length === 1;
  if (value.action === 'export')
    return (
      Object.keys(value).length === 2 &&
      typeof value.scopeDigest === 'string' &&
      /^[a-f0-9]{64}$/.test(value.scopeDigest)
    );
  return (
    value.action === 'import' &&
    Object.keys(value).length === 2 &&
    typeof value.packet === 'string' &&
    Buffer.byteLength(value.packet) <= REPLICA_BYTES
  );
}
interface ReplicaDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...values: unknown[]): unknown;
    run(...values: unknown[]): unknown;
    iterate(...values: unknown[]): IterableIterator<unknown>;
  };
}
interface Room extends ReplicaIntent {
  scope: ProjectTaskRoomScope;
  channelId: string;
  policyRevision: string;
}
/** Validate and bind all document snapshots while the caller holds the room transaction. */
export function roomWorkingStateDigest(
  db: ReplicaDatabase,
  scope: ProjectTaskRoomScope,
): string | undefined {
  const digest = createHash('sha256').update(
    'station-room-seal-documents/v1\0',
  );
  digest.update(JSON.stringify([scope.projectId, scope.taskId]));
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_task_room_working_states'",
      )
      .get()
  )
    return digest.digest('hex');
  const size = db
    .prepare(`SELECT count(*) AS count,
    coalesce(max(length(CAST(snapshot_json AS BLOB))),0) AS largest,
    coalesce(max(length(CAST(document_id AS BLOB))),0) AS idBytes,
    coalesce(max(length(CAST(revision AS BLOB))),0) AS revisionBytes,
    coalesce(max(length(CAST(compaction_floor AS BLOB))),0) AS floorBytes
    FROM project_task_room_working_states WHERE project_id=? AND task_id=?`)
    .get(scope.projectId, scope.taskId) as {
    count: number;
    largest: number;
    idBytes: number;
    revisionBytes: number;
    floorBytes: number;
  };
  if (
    size.count > 128 ||
    size.largest > 512 * 1024 ||
    size.idBytes > 1024 ||
    size.revisionBytes > 1024 ||
    size.floorBytes > 1024
  )
    return undefined;
  for (const raw of db
    .prepare(`SELECT document_id,snapshot_json,revision,compaction_floor
    FROM project_task_room_working_states WHERE project_id=? AND task_id=? ORDER BY document_id`)
    .iterate(scope.projectId, scope.taskId)) {
    const row = raw as {
      document_id: string;
      snapshot_json: string;
      revision: string;
      compaction_floor: string;
    };
    const state = new SharedWorkingState({
      scope: {
        projectId: scope.projectId,
        taskId: scope.taskId,
        documentId: row.document_id,
      },
      snapshot: JSON.parse(row.snapshot_json),
    });
    const snapshot = state.snapshot();
    if (
      snapshot.revision !== row.revision ||
      typeof row.compaction_floor !== 'string' ||
      row.compaction_floor.length === 0 ||
      snapshot.deferred.length
    )
      return undefined;
    // Length-framed JSON binds the exact accepted source bytes, not just a caller's revision label.
    digest.update(
      JSON.stringify([
        row.document_id,
        row.revision,
        row.compaction_floor,
        row.snapshot_json,
      ]),
    );
  }
  return digest.digest('hex');
}

// Scoped parameters are always supplied locally. The column order is versioned by
// the archive and deliberately excludes device credentials, execution and live state.
const headFields =
  'epoch,head_seq,head_envelope_digest,head_checkpoint_digest,retained_anchor_seq,retained_anchor_envelope_digest,retained_anchor_checkpoint_digest';
const records =
  'epoch,seq,proposal_id,proposal_digest,envelope_digest,checkpoint_digest,record_json,record_bytes';
const receipts =
  'proposal_id,proposal_digest,epoch,seq,envelope_digest,checkpoint_digest,committed_at,receipt_json,receipt_bytes,receipt_digest';
const documents =
  'document_id,snapshot_json,revision,compaction_floor,updated_at';
const formats = ['formats', 'attachment_formats', 'member_formats'];
const scoped = 'project_id=? AND task_id=?';
const channel = 'channel_id=?';
function table(db: ReplicaDatabase, name: string) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get(`project_task_room_${name}`);
}
function header(room: Room) {
  return [
    'station.task-room-replica/v1',
    room.scope.projectId,
    room.scope.projectSlug,
    room.scope.taskId,
    room.channelId,
    room.policyRevision,
    room.operationId,
    room.sourceHomeRef,
    room.targetHomeRef,
  ];
}

export function replicaScopeDigest(room: Room) {
  return replicaDigest(JSON.stringify(header(room)));
}

/** Called before COMMIT so an oversize or unsupported archive cannot strand a live source. */
export function exportReplica(
  db: ReplicaDatabase,
  room: Room,
  workingStateDigest: string,
): string {
  const ids = [room.scope.projectId, room.scope.taskId];
  let remaining = REPLICA_BYTES;
  function rows(name: string, fields: string, where: string, keys: string[]) {
    const result: unknown[][] = [];
    const columns = fields.split(',');
    for (const row of db
      .prepare(`SELECT ${fields} FROM project_task_room_${name} WHERE ${where}`)
      .iterate(...keys)) {
      if (!row || typeof row !== 'object') throw new Error('Invalid room row');
      const values = columns.map(
        (key) => (row as Record<string, unknown>)[key],
      );
      remaining -= Buffer.byteLength(JSON.stringify(values)) + 1;
      if (remaining < 0) throw new Error('Room replica too large');
      result.push(values);
    }
    return result;
  }
  const packet = JSON.stringify([
    header(room),
    workingStateDigest,
    rows('heads', headFields, channel, [room.channelId]),
    rows('records', records, `${channel} ORDER BY seq`, [room.channelId]),
    rows('identities', receipts, `${channel} ORDER BY seq`, [room.channelId]),
    table(db, 'working_states')
      ? rows('working_states', documents, `${scoped} ORDER BY document_id`, ids)
      : [],
    formats.map(
      (name) =>
        !!db
          .prepare(`SELECT 1 FROM project_task_room_${name} WHERE ${channel}`)
          .get(room.channelId),
    ),
  ]);
  if (Buffer.byteLength(packet) > REPLICA_BYTES)
    throw new Error('Room replica too large');
  return packet;
}

function emptyTarget(db: ReplicaDatabase, room: Room) {
  const ids = [room.scope.projectId, room.scope.taskId];
  const head = db
    .prepare(
      `SELECT * FROM project_task_room_heads WHERE ${scoped} OR ${channel}`,
    )
    .get(...ids, room.channelId) as Record<string, unknown> | undefined;
  if (
    head &&
    (head.channel_id !== room.channelId ||
      head.project_id !== ids[0] ||
      head.task_id !== ids[1] ||
      head.project_slug !== room.scope.projectSlug ||
      head.policy_revision !== room.policyRevision ||
      head.head_seq !== 0 ||
      head.epoch !== 0 ||
      head.retained_anchor_seq !== 0 ||
      head.head_envelope_digest !== null ||
      head.retained_anchor_envelope_digest !== null ||
      head.head_checkpoint_digest !==
        replicaDigest(`room-genesis:${room.channelId}`) ||
      head.retained_anchor_checkpoint_digest !== head.head_checkpoint_digest)
  )
    return false;
  for (const name of ['records', 'identities', ...formats]) {
    if (
      db
        .prepare(
          `SELECT 1 FROM project_task_room_${name} WHERE ${channel} LIMIT 1`,
        )
        .get(room.channelId)
    )
      return false;
  }
  for (const name of [
    'working_states',
    'working_batches',
    'working_revisions',
    'save_revisions',
    'save_revisions_pending',
    'live_recovery',
    'agent_lifecycle_outbox',
    'revision_publication_outbox',
    'execution_bindings',
    'seal_state',
  ]) {
    if (
      table(db, name) &&
      db
        .prepare(
          `SELECT 1 FROM project_task_room_${name} WHERE ${scoped} LIMIT 1`,
        )
        .get(...ids)
    )
      return false;
  }
  return true;
}

/** The history worker owns BEGIN IMMEDIATE, native history verification and final authorization. */
export function receiveReplica(
  db: ReplicaDatabase,
  room: Room,
  action: ReplicaAction,
  verify: () => ProjectTaskRoomSourceSeal['checkpoint'] | undefined,
): ReplicaOutcome {
  const prior = readProjectTaskRoomSourceSeal(db, room.scope) as
    | Record<string, unknown>
    | undefined;
  if (prior) {
    if (
      prior.operationId !== room.operationId ||
      prior.sourceHomeRef !== room.sourceHomeRef ||
      prior.targetHomeRef !== room.targetHomeRef
    )
      return { kind: 'conflict' };
    const digest = roomWorkingStateDigest(db, room.scope);
    const checkpoint = verify();
    if (
      !digest ||
      digest !== prior.workingStateDigest ||
      !checkpoint ||
      JSON.stringify(checkpoint) !== prior.checkpointJson
    )
      return { kind: 'conflict' };
    if (action.action === 'check')
      return { kind: 'ready', scopeDigest: replicaScopeDigest(room) };
    return {
      kind:
        action.action === 'import' &&
        exportReplica(db, room, digest) === action.packet
          ? 'imported'
          : 'conflict',
    };
  }
  if (!emptyTarget(db, room)) return { kind: 'conflict' };
  if (action.action === 'check')
    return { kind: 'ready', scopeDigest: replicaScopeDigest(room) };
  if (action.action !== 'import') return { kind: 'denied' };
  const archive: unknown = JSON.parse(action.packet);
  if (
    !Array.isArray(archive) ||
    archive.length !== 7 ||
    JSON.stringify(archive[0]) !== JSON.stringify(header(room))
  )
    return { kind: 'conflict' };
  const [, digest, heads, history, identities, snapshots, versions] = archive;
  if (
    !Array.isArray(heads) ||
    heads.length !== 1 ||
    !Array.isArray(versions) ||
    versions.length !== formats.length ||
    !versions.every((flag) => typeof flag === 'boolean')
  )
    return { kind: 'conflict' };
  function restore(
    name: string,
    keyFields: string,
    keys: string[],
    fields: string,
    data: unknown,
  ) {
    const width = fields.split(',').length;
    if (!Array.isArray(data)) throw new Error('Invalid room rows');
    const statement = db.prepare(
      `INSERT INTO project_task_room_${name}(${keyFields},${fields}) VALUES(${Array(
        width + keys.length,
      )
        .fill('?')
        .join(',')})`,
    );
    for (const row of data) {
      if (
        !Array.isArray(row) ||
        row.length !== width ||
        row.some(
          (value) =>
            value !== null &&
            typeof value !== 'string' &&
            !Number.isSafeInteger(value),
        )
      )
        throw new Error('Invalid room row');
      statement.run(...keys, ...row);
    }
  }
  const ids = [room.scope.projectId, room.scope.taskId];
  db.prepare(
    `DELETE FROM project_task_room_heads WHERE ${scoped} AND head_seq=0`,
  ).run(...ids);
  restore(
    'heads',
    'channel_id,project_id,task_id,project_slug,policy_revision',
    [room.channelId, ...ids, room.scope.projectSlug, room.policyRevision],
    headFields,
    heads,
  );
  restore('records', 'channel_id', [room.channelId], records, history);
  restore('identities', 'channel_id', [room.channelId], receipts, identities);
  db.exec(PROJECT_TASK_ROOM_RUNTIME_MIGRATION);
  restore('working_states', 'project_id,task_id', ids, documents, snapshots);
  for (const [index, name] of formats.entries()) {
    if (versions[index])
      db.prepare(
        `INSERT INTO project_task_room_${name}(channel_id,version) VALUES(?,?)`,
      ).run(room.channelId, index + 3);
  }
  const checkpoint = verify();
  const actual = roomWorkingStateDigest(db, room.scope);
  if (
    !checkpoint ||
    !actual ||
    actual !== digest ||
    exportReplica(db, room, actual) !== action.packet
  )
    return { kind: 'conflict' };
  persistProjectTaskRoomSourceSeal(db, room.scope, {
    operationId: room.operationId,
    sourceHomeRef: room.sourceHomeRef,
    targetHomeRef: room.targetHomeRef,
    checkpoint,
    workingStateDigest: actual,
  });
  return { kind: 'imported' };
}
