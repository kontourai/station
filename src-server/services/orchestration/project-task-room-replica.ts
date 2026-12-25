import { createHash } from 'node:crypto';
import type { ProjectTaskRoomScope } from '@kontourai/station-contracts/project-task-room';
import { PROJECT_TASK_ROOM_RUNTIME_MIGRATION } from '../../domain/migrations/006-project-task-room-runtime.js';
import { SharedWorkingState } from '../../domain/shared-working-state.js';
import { plainDataObject } from './bounded-json.js';
import { activateTaskReplica } from './project-task-room-activation.js';
import {
  fileFields,
  installReplicaFiles,
  verifyReplicaFiles,
} from './project-task-room-replica-files.js';
import {
  editJournal,
  installEditJournal,
  verifyEditJournal,
} from './project-task-room-replica-journal.js';
import {
  incarnation,
  memoryJournal,
  memoryTransferAllowed,
  prepareReplicaMemory,
  verifyMemoryJournal,
} from './project-task-room-replica-memory.js';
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
  | { action: 'activate'; packetDigest: string }
  | { action: 'inspect'; scopeDigest: string }
  | { action: 'reserve'; scopeDigest: string }
  | { action: 'export'; scopeDigest: string }
  | { action: 'import'; packet: string };
export type ReplicaOutcome =
  | { kind: 'exported'; packet: string }
  | { kind: 'ready'; scopeDigest: string }
  | { kind: 'imported' }
  | { kind: 'activated' }
  | {
      kind:
        | 'denied'
        | 'conflict'
        | 'unavailable'
        | 'execution-pending'
        | 'publication-pending';
    }
  /** Every try gave up because the main process could not answer in time. */
  | { kind: 'unavailable'; reason: 'unanswered' };
export const replicaDigest = (packet: string) =>
  createHash('sha256').update(packet).digest('hex');
export function validReplicaAction(value: unknown): value is ReplicaAction {
  if (!plainDataObject(value)) return false;
  if (value.action === 'check') return Object.keys(value).length === 1;
  if (value.action === 'activate')
    return (
      Object.keys(value).length === 2 &&
      typeof value.packetDigest === 'string' &&
      /^[a-f0-9]{64}$/.test(value.packetDigest)
    );
  if (
    value.action === 'export' ||
    value.action === 'inspect' ||
    value.action === 'reserve'
  )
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
export interface ReplicaDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...values: unknown[]): unknown;
    all(...values: unknown[]): unknown[];
    run(...values: unknown[]): unknown;
    iterate(...values: unknown[]): IterableIterator<unknown>;
  };
}
export interface ReplicaRoom extends ReplicaIntent {
  taskCreatedAt?: string;
  taskDigest?: string;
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
  return exists(db, `project_task_room_${name}`);
}
function exists(db: ReplicaDatabase, name: string) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get(name);
}
function header(room: ReplicaRoom) {
  return [
    'station.task-room-replica/v2',
    room.taskDigest ?? null,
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

export function replicaScopeDigest(room: ReplicaRoom) {
  return replicaDigest(JSON.stringify(header(room)));
}

/** Called before COMMIT so an oversize or unsupported archive cannot strand a live source. */
export function exportReplica(
  db: ReplicaDatabase,
  room: ReplicaRoom,
  workingStateDigest: string,
): string {
  const ids = [room.scope.projectId, room.scope.taskId];
  if (!memoryTransferAllowed(db, room, false) || !portableRoom(db, room))
    throw new Error('Nonportable Task data');
  let remaining = REPLICA_BYTES;
  function rows(name: string, fields: string, where: string, keys: string[]) {
    return read(`project_task_room_${name}`, fields, where, keys);
  }
  function read(name: string, fields: string, where: string, keys: string[]) {
    const result: unknown[][] = [];
    const columns = fields.split(',');
    for (const row of db
      .prepare(`SELECT ${fields} FROM ${name} WHERE ${where}`)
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
  const snapshots = table(db, 'working_states')
    ? rows('working_states', documents, `${scoped} ORDER BY document_id`, ids)
    : [];
  const edits = editJournal.map(([name, fields, order]) =>
    table(db, name)
      ? rows(name, fields, `${scoped} ORDER BY ${order}`, ids)
      : [],
  );
  verifyEditJournal(room, snapshots, edits);
  const memory = memoryJournal.map(([name, fields, order]) =>
    room.taskCreatedAt && exists(db, name)
      ? read(name, fields, `${incarnation} ORDER BY ${order}`, [
          room.scope.taskId,
          room.taskCreatedAt,
        ])
      : [],
  );
  verifyMemoryJournal(memory);
  const files = table(db, 'replica_files')
    ? rows('replica_files', fileFields, `${scoped} ORDER BY attachment_id`, ids)
    : [];
  verifyReplicaFiles(db, room.channelId, files, REPLICA_BYTES);
  const packet = JSON.stringify([
    header(room),
    workingStateDigest,
    rows('heads', headFields, channel, [room.channelId]),
    rows('records', records, `${channel} ORDER BY seq`, [room.channelId]),
    rows('identities', receipts, `${channel} ORDER BY seq`, [room.channelId]),
    snapshots,
    formats.map(
      (name) =>
        !!db
          .prepare(`SELECT 1 FROM project_task_room_${name} WHERE ${channel}`)
          .get(room.channelId),
    ),
    edits,
    memory,
    files,
  ]);
  if (Buffer.byteLength(packet) > REPLICA_BYTES)
    throw new Error('Room replica too large');
  return packet;
}

// Bind both roles independently. A legacy source seal does not prove this
// machine exported or imported anything, even if every room byte matches.
interface ReplicaReceipt {
  role: 'source' | 'target';
  packet_digest: string;
  operation_id: string;
  source_home_ref: string;
  target_home_ref: string;
  task_created_at: string | null;
  task_digest: string | null;
}
export function replicaReceipt(
  db: ReplicaDatabase,
  scope: ProjectTaskRoomScope,
) {
  if (!table(db, 'replica_receipts')) return;
  return db
    .prepare(`SELECT * FROM project_task_room_replica_receipts WHERE ${scoped}`)
    .get(scope.projectId, scope.taskId) as ReplicaReceipt | undefined;
}
export function recordReplica(
  db: ReplicaDatabase,
  room: ReplicaRoom,
  role: ReplicaReceipt['role'],
  packet: string,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS project_task_room_replica_receipts(
    project_id TEXT NOT NULL,task_id TEXT NOT NULL,operation_id TEXT NOT NULL,
    source_home_ref TEXT NOT NULL,target_home_ref TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('source','target')),packet_digest TEXT NOT NULL,
    task_created_at TEXT,task_digest TEXT,PRIMARY KEY(project_id,task_id)
  )`);
  db.prepare(`INSERT INTO project_task_room_replica_receipts
    (project_id,task_id,operation_id,source_home_ref,target_home_ref,role,packet_digest,task_created_at,task_digest)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(
    room.scope.projectId,
    room.scope.taskId,
    room.operationId,
    room.sourceHomeRef,
    room.targetHomeRef,
    role,
    replicaDigest(packet),
    room.taskCreatedAt ?? null,
    room.taskDigest ?? null,
  );
}
export function matchesReplica(row: ReplicaReceipt, room: ReplicaRoom) {
  return (
    row.operation_id === room.operationId &&
    row.source_home_ref === room.sourceHomeRef &&
    row.target_home_ref === room.targetHomeRef &&
    row.task_created_at === (room.taskCreatedAt ?? null) &&
    row.task_digest === (room.taskDigest ?? null)
  );
}

// Local revision bindings and this Station's evidence signing key are not
// portable. Refuse before sealing instead of creating dangling references.
function portableRoom(db: ReplicaDatabase, room: ReplicaRoom) {
  for (const name of [
    'revision_evidence_receipts',
    'project_task_room_revision_evidence_heads',
    'project_task_room_save_revisions_pending',
    'project_task_room_agent_lifecycle_outbox',
  ]) {
    if (
      exists(db, name) &&
      db
        .prepare(`SELECT 1 FROM ${name} WHERE ${scoped} LIMIT 1`)
        .get(room.scope.projectId, room.scope.taskId)
    )
      return false;
  }
  return !db
    .prepare(`SELECT 1 FROM project_task_room_records WHERE channel_id=? AND (
    json_type(record_json,'$.body.revision') IS NOT NULL OR
    json_extract(record_json,'$.body.link.kind')='revision') LIMIT 1`)
    .get(room.channelId);
}

function emptyTarget(db: ReplicaDatabase, room: ReplicaRoom) {
  if (!memoryTransferAllowed(db, room, true) || !portableRoom(db, room))
    return false;
  // The working worker must complete old database-wide save backfills first.
  if (
    table(db, 'working_batches') &&
    !table(db, 'save_revisions') &&
    db.prepare('SELECT 1 FROM project_task_room_working_batches LIMIT 1').get()
  )
    return false;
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
    'replica_files',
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

// A reservation uses the existing writer barrier, including for older
// processes that only know how to check for the presence of a seal. It has
// no closing digest and cannot be presented as source closure evidence.
function reservationMarker(room: ReplicaRoom) {
  return JSON.stringify([
    'station.task-room-reservation/v1',
    replicaScopeDigest(room),
    room.taskCreatedAt ?? null,
  ]);
}
export function isReplicaReservation(
  row: { checkpointJson: unknown; workingStateDigest: unknown } | undefined,
) {
  if (
    !row ||
    row.workingStateDigest !== null ||
    typeof row.checkpointJson !== 'string'
  )
    return false;
  const value: unknown = JSON.parse(row.checkpointJson);
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value[0] === 'station.task-room-reservation/v1' &&
    typeof value[1] === 'string' &&
    /^[a-f0-9]{64}$/.test(value[1]) &&
    (value[2] === null || typeof value[2] === 'string')
  );
}

function reserveTarget(db: ReplicaDatabase, room: ReplicaRoom) {
  // Live recovery used an unconditional UPSERT. Fence even a writer that
  // opened the shared database before this Station installed the reservation.
  db.exec(PROJECT_TASK_ROOM_RUNTIME_MIGRATION);
  db.exec(`CREATE TRIGGER IF NOT EXISTS project_task_room_reserved_recovery
    BEFORE INSERT ON project_task_room_live_recovery
    WHEN EXISTS(SELECT 1 FROM project_task_room_source_seals
      WHERE project_id=NEW.project_id AND task_id=NEW.task_id)
    BEGIN SELECT RAISE(ABORT, 'Room closed for transfer'); END`);
  db.prepare(`INSERT INTO project_task_room_source_seals
    (project_id,task_id,operation_id,source_home_ref,target_home_ref,checkpoint_json) VALUES(?,?,?,?,?,?)`).run(
    room.scope.projectId,
    room.scope.taskId,
    room.operationId,
    room.sourceHomeRef,
    room.targetHomeRef,
    reservationMarker(room),
  );
}

/** The history worker owns BEGIN IMMEDIATE, native history verification and final authorization. */
export function receiveReplica(
  db: ReplicaDatabase,
  room: ReplicaRoom,
  action: ReplicaAction,
  verify: () => ProjectTaskRoomSourceSeal['checkpoint'] | undefined,
): ReplicaOutcome {
  const prior = readProjectTaskRoomSourceSeal(db, room.scope) as
    | Record<string, unknown>
    | undefined;
  const receipt = replicaReceipt(db, room.scope);
  if (receipt && (receipt.role !== 'target' || !matchesReplica(receipt, room)))
    return { kind: 'conflict' };
  if (
    action.action === 'activate' &&
    (!receipt || receipt.packet_digest !== action.packetDigest)
  )
    return { kind: 'conflict' };
  const reserved =
    prior &&
    !receipt &&
    prior.operationId === room.operationId &&
    prior.sourceHomeRef === room.sourceHomeRef &&
    prior.targetHomeRef === room.targetHomeRef &&
    prior.checkpointJson === reservationMarker(room) &&
    prior.workingStateDigest === null;
  if (
    action.action === 'reserve' &&
    action.scopeDigest !== replicaScopeDigest(room)
  )
    return { kind: 'conflict' };
  if (prior && !reserved) {
    if (
      !receipt ||
      prior.operationId !== room.operationId ||
      prior.sourceHomeRef !== room.sourceHomeRef ||
      prior.targetHomeRef !== room.targetHomeRef
    )
      return { kind: 'conflict' };
    const digest = roomWorkingStateDigest(db, room.scope);
    const checkpoint = verify();
    if (
      !digest ||
      receipt.packet_digest !== prior.workingStateDigest ||
      !checkpoint ||
      JSON.stringify(checkpoint) !== prior.checkpointJson
    )
      return { kind: 'conflict' };
    const packet = exportReplica(db, room, digest);
    if (replicaDigest(packet) !== receipt.packet_digest)
      return { kind: 'conflict' };
    if (action.action === 'activate')
      return activateTaskReplica(db, room, action);
    if (action.action === 'check' || action.action === 'reserve')
      return { kind: 'ready', scopeDigest: replicaScopeDigest(room) };
    return {
      kind:
        action.action === 'import' && packet === action.packet
          ? 'imported'
          : 'conflict',
    };
  }
  if (action.action === 'activate')
    return activateTaskReplica(db, room, action);
  if (receipt || !emptyTarget(db, room)) return { kind: 'conflict' };
  if (action.action === 'reserve' && !reserved) reserveTarget(db, room);
  if (action.action === 'check' || action.action === 'reserve')
    return { kind: 'ready', scopeDigest: replicaScopeDigest(room) };
  if (action.action !== 'import' || !reserved) return { kind: 'conflict' };
  const archive: unknown = JSON.parse(action.packet);
  if (
    !Array.isArray(archive) ||
    archive.length !== 10 ||
    JSON.stringify(archive[0]) !== JSON.stringify(header(room))
  )
    return { kind: 'conflict' };
  const [
    ,
    digest,
    heads,
    history,
    identities,
    snapshots,
    versions,
    edits,
    memory,
    files,
  ] = archive;
  if (
    !Array.isArray(files) ||
    (files.length > 0 && !room.taskCreatedAt) ||
    !Array.isArray(edits) ||
    edits.length !== editJournal.length ||
    !Array.isArray(memory) ||
    memory.length !== memoryJournal.length ||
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
    prefix = 'project_task_room_',
  ) {
    const width = fields.split(',').length;
    if (!Array.isArray(data)) throw new Error('Invalid room rows');
    const statement = db.prepare(
      `INSERT INTO ${prefix}${name}(${keyFields},${fields}) VALUES(${Array(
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
  installEditJournal(db);
  for (const [index, [name, fields]] of editJournal.entries()) {
    restore(name, 'project_id,task_id', ids, fields, edits[index]);
  }
  if (files.length) {
    db.exec(installReplicaFiles);
    restore('replica_files', 'project_id,task_id', ids, fileFields, files);
  }
  if (room.taskCreatedAt) {
    prepareReplicaMemory(db);
    for (const [index, [name, fields]] of memoryJournal.entries()) {
      const projected =
        name === 'task_summary_revisions' || name === 'task_record_versions';
      restore(
        name,
        projected
          ? 'project_id,task_id,task_created_at'
          : 'task_id,task_created_at',
        [...(projected ? ids : [room.scope.taskId]), room.taskCreatedAt],
        fields,
        memory[index],
        '',
      );
    }
  }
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
  // Remove the exact reservation only when replacing it with the verified
  // imported seal in this same transaction. Authorization failure rolls both back.
  db.prepare(
    `DELETE FROM project_task_room_source_seals WHERE ${scoped} AND checkpoint_json=?`,
  ).run(...ids, reservationMarker(room));
  recordReplica(db, room, 'target', action.packet);
  persistProjectTaskRoomSourceSeal(db, room.scope, {
    operationId: room.operationId,
    sourceHomeRef: room.sourceHomeRef,
    targetHomeRef: room.targetHomeRef,
    checkpoint,
    workingStateDigest: replicaDigest(action.packet),
  });
  return { kind: 'imported' };
}
