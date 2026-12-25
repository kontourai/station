import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ProjectMembershipScope as Scope } from '@kontourai/station-contracts/project-membership';
import {
  isProjectRoomUuid,
  PROJECT_ROOM_LIMITS as LIMITS,
} from '@kontourai/station-contracts/project-room';
import { parseProjectRoomNote } from '@kontourai/station-contracts/project-room-browser';
import { insertAudience, isForProject } from './project-room-facts.js';
import {
  assertSynchronousCurrent,
  type ProjectRoomAssertCurrent as Current,
  corrupt,
  decode,
  key,
  ProjectRoomRefusal,
  scopeValue,
  storedChannel,
  storedMessage,
  storedReaction,
  storedRequest,
  storedRevision,
  storedRoom,
} from './project-room-schema.js';
import { adoptReplicaWriter } from './project-room-writer.js';

export interface ProjectRoomReplicaTransfer {
  operationId: string;
  sourceStationId: string;
  targetStationId: string;
  sourceLocalProjectId: string;
  targetLocalProjectId: string;
  portableProjectId: string;
}
type Transfer = ProjectRoomReplicaTransfer;
interface ProjectRoomReplicaSnapshot {
  digest: string;
  data: string;
}

// Even a v3 connection opened before migration must roll its mutation back.
// Each existing channel commit updates its writer in the same transaction.
export const PROJECT_ROOM_REPLICAS = `
CREATE TABLE IF NOT EXISTS project_room_replicas (
  scope_key TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('sealed','protected','staged','active')),
  transfer TEXT NOT NULL, digest TEXT NOT NULL, binding TEXT NOT NULL, data TEXT,
  CHECK((role='staged') = (data IS NOT NULL))
) STRICT;
CREATE TRIGGER IF NOT EXISTS project_room_writer_fence BEFORE UPDATE ON project_room_writers
WHEN EXISTS (SELECT 1 FROM project_room_channels c JOIN project_room_replicas r USING(scope_key)
  WHERE c.room_id=NEW.room_id AND r.role!='active')
BEGIN SELECT RAISE(ABORT,'Project room fenced'); END;
CREATE TRIGGER IF NOT EXISTS project_room_channel_fence BEFORE INSERT ON project_room_channels
WHEN EXISTS (SELECT 1 FROM project_room_replicas WHERE scope_key=NEW.scope_key AND role!='active')
BEGIN SELECT RAISE(ABORT,'Project room fenced'); END;
CREATE TRIGGER IF NOT EXISTS project_room_retain_fence BEFORE DELETE ON project_room_replicas
BEGIN SELECT RAISE(ABORT,'Project room fenced'); END;`;

function unavailable(): never {
  throw new ProjectRoomRefusal('writer_unavailable');
}
function conflict(): never {
  throw new ProjectRoomRefusal('conflict');
}
function transferKey(scope: Scope, t: Transfer, side: 'source' | 'target') {
  scopeValue(scope);
  const {
    operationId,
    sourceStationId,
    targetStationId,
    sourceLocalProjectId,
    targetLocalProjectId,
    portableProjectId,
  } = t;
  const transfer = {
    operationId,
    sourceStationId,
    targetStationId,
    sourceLocalProjectId,
    targetLocalProjectId,
    portableProjectId,
  };
  if (
    !isProjectRoomUuid(operationId) ||
    sourceStationId === targetStationId ||
    Object.keys(t).length !== Object.keys(transfer).length ||
    Object.values(transfer).some(
      (value) =>
        typeof value !== 'string' ||
        !value.trim() ||
        Buffer.byteLength(value) > 512,
    ) ||
    portableProjectId !== scope.portableProjectId ||
    (side === 'source' ? sourceStationId : targetStationId) !==
      scope.stationId ||
    (side === 'source' ? sourceLocalProjectId : targetLocalProjectId) !==
      scope.localProjectId
  )
    corrupt();
  return JSON.stringify(transfer);
}

// A copied SQLite file cannot spend its old authority on a different host or
// under another home. Never transmit the hardware identifier or its digest.
let machine: string | undefined;
function machineIdentity() {
  if (machine) return machine;
  const options = {
    encoding: 'utf8',
    timeout: 2000,
    maxBuffer: 256 * 1024,
    windowsHide: true,
    stdio: 'pipe',
  } as const;
  let value: string | undefined;
  if (process.platform === 'linux')
    value = readFileSync('/etc/machine-id', 'utf8').trim();
  if (process.platform === 'darwin')
    value = /"IOPlatformUUID" = "([^"]+)"/.exec(
      execFileSync(
        '/usr/sbin/ioreg',
        ['-rd1', '-c', 'IOPlatformExpertDevice'],
        options,
      ),
    )?.[1];
  if (process.platform === 'win32')
    value = /MachineGuid\s+REG_SZ\s+([\da-f-]+)/i.exec(
      execFileSync(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'),
        [
          'query',
          'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
          '/v',
          'MachineGuid',
        ],
        options,
      ),
    )?.[1];
  if (!value || !/^[a-f\d]{32}$/i.test(value.replaceAll('-', '')))
    unavailable();
  machine = hash('sha256', value);
  return machine;
}
export function roomDatabaseBinding(db: DatabaseSync) {
  try {
    const path = db.location();
    if (!path) unavailable();
    const file = statSync(path, { bigint: true });
    return hash(
      'sha256',
      JSON.stringify([
        machineIdentity(),
        path,
        String(file.dev),
        String(file.ino),
      ]),
    );
  } catch {
    return unavailable();
  }
}

const maxBytes = 1024 * 1024;
function counter(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value >= Number.MAX_SAFE_INTEGER
  )
    corrupt();
  return value;
}

// An explicit allowlist. No import of file ownership, execution context,
// remote process identities, arbitrary SQL, or unrecognized future tables.
const tables = {
  messages: [
    'room_id',
    'seq',
    'message_id',
    'author',
    'intent_id',
    'payload',
    'record',
  ],
  revisions: [
    'room_id',
    'message_id',
    'revision',
    'author',
    'intent_id',
    'payload',
    'record',
  ],
  reactions: ['room_id', 'message_id', 'emoji', 'author', 'record'],
  notes: ['room_id', 'record'],
  requests: [
    'room_id',
    'request_id',
    'author',
    'intent_id',
    'payload',
    'record',
  ],
} as const;
type Table = keyof typeof tables;
const kinds = Object.keys(tables) as Table[];
type Rows = Record<string, SQLInputValue>[];

function snapshot(
  db: DatabaseSync,
  scope: Scope,
  transfer: string,
  adopted = false,
): ProjectRoomReplicaSnapshot {
  const root = db
    .prepare('SELECT * FROM project_rooms WHERE scope_key=?')
    .get(key(scope));
  if (!root) throw new ProjectRoomRefusal('not_found');
  const { roomId } = storedRoom(root);
  const channels = [];
  let bytes = 0;
  const channelRows = db
    .prepare(`SELECT c.*, w.epoch, w.revision,
    (SELECT revision FROM project_room_activity a WHERE a.room_id=c.room_id) activity
    FROM project_room_channels c LEFT JOIN project_room_writers w USING(room_id)
    WHERE c.scope_key=? ORDER BY c.room_id LIMIT ?`)
    .all(key(scope), LIMITS.channelsPerProject + 1);
  if (channelRows.length > LIMITS.channelsPerProject) corrupt();
  for (const row of channelRows) {
    const { scope: _, ...channel } = storedChannel(row);
    const id = channel.channelId;
    if (id === roomId && channel.archivedAt) corrupt();
    // The other Station would show it to everybody in the Project.
    if (!isForProject(db, id)) conflict();
    if (
      db
        .prepare('SELECT 1 FROM project_room_attachments WHERE room_id=?')
        .get(id)
    )
      throw new ProjectRoomRefusal('files_unavailable');
    const epoch = counter(row.epoch) - Number(adopted);
    const revision = counter(row.revision) - Number(adopted);
    if (epoch < 0 || revision < epoch || (!epoch && revision)) corrupt();
    const content: Record<Table, Rows> = {
      messages: [],
      revisions: [],
      reactions: [],
      notes: [],
      requests: [],
    };
    const authors = new Map<string, string>();
    const edits = new Map<string, number>();
    const reactions = new Map<string, string[]>();
    for (const kind of kinds) {
      const query = db.prepare(
        `SELECT ${tables[kind].join(',')} FROM project_room_${kind} WHERE room_id=? ORDER BY ${kind === 'messages' ? 'seq' : 'rowid'}`,
      );
      for (const item of query.iterate(id)) {
        if (kind === 'messages') {
          const message = storedMessage(item);
          if (message.attachments)
            throw new ProjectRoomRefusal('files_unavailable');
          if (
            message.seq !== authors.size + 1 ||
            (message.replyTo && !authors.has(message.replyTo))
          )
            corrupt();
          authors.set(message.messageId, String(item.author));
        } else if (kind === 'revisions') {
          const edit = storedRevision(item);
          if (
            edit.actor.kind !== 'person' ||
            authors.get(edit.messageId) !== item.author ||
            edit.revision !== (edits.get(edit.messageId) ?? 0) + 1
          )
            corrupt();
          edits.set(
            edit.messageId,
            edit.kind === 'delete' ? Number.NaN : edit.revision,
          );
        } else if (kind === 'reactions') {
          const reaction = storedReaction(item);
          const entries = reactions.get(reaction.messageId) ?? [];
          entries.push(reaction.emoji);
          if (
            !authors.has(reaction.messageId) ||
            entries.length > LIMITS.reactionsPerMessage ||
            new Set(entries).size > LIMITS.reactionEmojiPerMessage
          )
            corrupt();
          reactions.set(reaction.messageId, entries);
        } else if (kind === 'notes') {
          const note = decode(item, parseProjectRoomNote);
          if (
            note.roomId !== id ||
            note.sourceMessageIds.some((m) => !authors.has(m))
          )
            corrupt();
        } else {
          const request = storedRequest(item);
          if (request.state !== 'published' && request.state !== 'cancelled')
            conflict();
          if (
            content.requests.length >= LIMITS.requestsPerRoom ||
            (request.publishedMessageId &&
              !authors.has(request.publishedMessageId)) ||
            (request.replyTo && !authors.has(request.replyTo))
          )
            corrupt();
          // Keep only the terminal intent receipt. Its old Session and launch
          // correlation are private to the source and can never be resumed.
          const { sessionId: _, ...receipt } = request;
          item.record = JSON.stringify({
            ...receipt,
            executionCorrelationId: request.requestId,
          });
        }
        bytes += Buffer.byteLength(JSON.stringify(item));
        if (bytes > maxBytes) throw new ProjectRoomRefusal('capacity');
        content[kind].push(item);
      }
    }
    channels.push({
      channel,
      epoch,
      revision,
      activity: counter(row.activity ?? 0),
      content,
    });
  }
  if (!channels.some((c) => c.channel.channelId === roomId)) corrupt();
  const data = JSON.stringify({
    version: 1,
    transfer: JSON.parse(transfer),
    roomId,
    channels,
  });
  if (Buffer.byteLength(data) > maxBytes)
    throw new ProjectRoomRefusal('capacity');
  return { data, digest: hash('sha256', data) };
}

// Run at both stage and activation. Re-read through the same checked codecs as
// source export before accepting the bytes. Staging discards the trial import.
function restore(
  db: DatabaseSync,
  scope: Scope,
  transfer: string,
  data: string,
  digest: string,
) {
  if (
    typeof data !== 'string' ||
    Buffer.byteLength(data) > maxBytes ||
    hash('sha256', data) !== digest
  )
    corrupt();
  try {
    const packet = JSON.parse(data);
    if (
      !isProjectRoomUuid(packet.roomId) ||
      !Array.isArray(packet.channels) ||
      packet.channels.length > LIMITS.channelsPerProject
    )
      corrupt();
    db.prepare('INSERT INTO project_rooms VALUES (?,?,?)').run(
      key(scope),
      packet.roomId,
      JSON.stringify({ scope, roomId: packet.roomId }),
    );
    for (const entry of packet.channels) {
      const { channel, content } = entry;
      const id = channel.channelId;
      if (!isProjectRoomUuid(id)) corrupt();
      db.prepare('INSERT INTO project_room_channels VALUES (?,?,?,?)').run(
        id,
        key(scope),
        channel.name,
        JSON.stringify({ ...channel, scope }),
      );
      insertAudience(db, id);
      adoptReplicaWriter(db, id, counter(entry.epoch), counter(entry.revision));
      if (entry.activity)
        db.prepare('INSERT INTO project_room_activity VALUES (?,?)').run(
          id,
          counter(entry.activity),
        );
      for (const kind of kinds) {
        const columns = tables[kind];
        const insert = db.prepare(
          `INSERT INTO project_room_${kind} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
        );
        if (!Array.isArray(content[kind])) corrupt();
        for (const item of content[kind]) {
          if (item.room_id !== id) corrupt();
          insert.run(...columns.map((c) => item[c]));
        }
      }
    }
    if (snapshot(db, scope, transfer, true).data !== data) corrupt();
  } catch {
    corrupt();
  }
}

/**
 * Controller decisions are synchronous capabilities supplied by the caller.
 * No clock, process death or snapshot ever authorizes promotion by itself.
 */
export abstract class ProjectRoomReplicas {
  constructor(protected readonly db: DatabaseSync) {}
  protected abstract transaction<T>(run: () => T, readOnly?: boolean): T;

  private role(scope: Scope) {
    if (this.ticket) unavailable();
    scopeValue(scope);
    const row = this.db
      .prepare(
        'SELECT role,transfer,digest,binding FROM project_room_replicas WHERE scope_key=?',
      )
      .get(key(scope));
    if (!row) return;
    if (
      row.binding !== roomDatabaseBinding(this.db) ||
      typeof row.transfer !== 'string' ||
      typeof row.digest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(row.digest)
    )
      unavailable();
    return { role: row.role, transfer: row.transfer, digest: row.digest };
  }

  protected assertFileWriteAllowed(scope: Scope) {
    const row = this.role(scope);
    if (this.ticket || (row && row.role !== 'active')) unavailable();
  }

  exportReplica(scope: Scope, t: Transfer, current: Current) {
    const transfer = transferKey(scope, t, 'source');
    return this.transaction(() => {
      const row = this.role(scope);
      if (row && (row.transfer !== transfer || row.role !== 'protected'))
        unavailable();
      const result = snapshot(this.db, scope, transfer);
      assertSynchronousCurrent(current);
      return result;
    }, true);
  }

  private fenceSource(
    scope: Scope,
    t: Transfer,
    digest: string,
    current: Current,
    role: 'protected' | 'sealed',
  ) {
    const transfer = transferKey(scope, t, 'source');
    this.transaction(() => {
      const row = this.role(scope);
      if (row) {
        if (
          row.role !== role ||
          row.transfer !== transfer ||
          row.digest !== digest
        )
          conflict();
      } else {
        if (snapshot(this.db, scope, transfer).digest !== digest) conflict();
        this.db
          .prepare('INSERT INTO project_room_replicas VALUES (?,?,?,?,?,NULL)')
          .run(
            key(scope),
            role,
            transfer,
            digest,
            roomDatabaseBinding(this.db),
          );
      }
      assertSynchronousCurrent(current);
    });
  }
  protectReplica(scope: Scope, t: Transfer, digest: string, current: Current) {
    this.fenceSource(scope, t, digest, current, 'protected');
  }
  sealReplica(scope: Scope, t: Transfer, digest: string, current: Current) {
    this.fenceSource(scope, t, digest, current, 'sealed');
  }

  readReplicaProtection(scope: Scope, current: Current): Transfer | undefined {
    return this.transaction(() => {
      const row = this.role(scope);
      assertSynchronousCurrent(current);
      if (row?.role !== 'protected') return;
      const transfer = JSON.parse(row.transfer);
      if (transferKey(scope, transfer, 'source') !== row.transfer)
        unavailable();
      return transfer;
    }, true);
  }

  private readProof(
    scope: Scope,
    t: Transfer,
    current: Current,
    role: 'sealed' | 'active' | 'staged',
  ) {
    const transfer = transferKey(
      scope,
      t,
      role === 'sealed' ? 'source' : 'target',
    );
    return this.transaction(() => {
      const row = this.role(scope);
      assertSynchronousCurrent(current);
      if (row && row.transfer !== transfer) conflict();
      if (row?.role !== role) return;
      if (role === 'staged') {
        const data = this.db
          .prepare('SELECT data FROM project_room_replicas WHERE scope_key=?')
          .get(key(scope))?.data;
        if (
          typeof data !== 'string' ||
          Buffer.byteLength(data) > maxBytes ||
          hash('sha256', data) !== row.digest
        )
          unavailable();
      }
      return row.digest;
    }, true);
  }
  readReplicaSeal(scope: Scope, t: Transfer, current: Current) {
    return this.readProof(scope, t, current, 'sealed');
  }
  readReplicaStage(scope: Scope, t: Transfer, current: Current) {
    return this.readProof(scope, t, current, 'staged');
  }
  readReplicaActivation(scope: Scope, t: Transfer, current: Current) {
    return this.readProof(scope, t, current, 'active');
  }

  stageReplica(
    scope: Scope,
    t: Transfer,
    packet: ProjectRoomReplicaSnapshot,
    current: Current,
  ) {
    const transfer = transferKey(scope, t, 'target');
    const { data, digest } = packet;
    this.transaction(() => {
      const row = this.role(scope);
      if (row && (row.role !== 'staged' || row.transfer !== transfer))
        conflict();
      if (
        this.db
          .prepare(
            'SELECT 1 FROM project_rooms WHERE scope_key=? UNION ALL SELECT 1 FROM project_room_channels WHERE scope_key=?',
          )
          .get(key(scope), key(scope))
      )
        conflict();
      this.db.exec('SAVEPOINT trial');
      this.activateSlot(scope);
      restore(this.db, scope, transfer, data, digest);
      this.db.exec('ROLLBACK TO trial; RELEASE trial');
      this.db
        .prepare(`INSERT INTO project_room_replicas VALUES (?,'staged',?,?,?,?)
        ON CONFLICT(scope_key) DO UPDATE SET digest=excluded.digest,data=excluded.data`)
        .run(key(scope), transfer, digest, roomDatabaseBinding(this.db), data);
      assertSynchronousCurrent(current);
    });
  }

  private activateSlot(scope: Scope) {
    this.db
      .prepare(
        "UPDATE project_room_replicas SET role='active',data=NULL WHERE scope_key=?",
      )
      .run(key(scope));
  }

  activateReplica(scope: Scope, t: Transfer, digest: string, current: Current) {
    const transfer = transferKey(scope, t, 'target');
    this.transaction(() => {
      const row = this.role(scope);
      if (!row || row.transfer !== transfer || row.digest !== digest)
        conflict();
      if (row.role === 'staged') {
        const data = this.db
          .prepare('SELECT data FROM project_room_replicas WHERE scope_key=?')
          .get(key(scope))?.data;
        if (typeof data !== 'string') corrupt();
        this.activateSlot(scope);
        restore(this.db, scope, transfer, data, digest);
      } else if (row.role !== 'active') conflict();
      assertSynchronousCurrent(current);
    });
  }

  private ticket?: {
    scope: Scope;
    transfer: string;
    validateTicket: Current;
    used: boolean;
    failed: boolean;
  };
  protected inReplicaOperation() {
    return !!this.ticket;
  }
  protected runReplicaMutation<T>(run: () => T): T {
    const ticket = this.ticket;
    if (!ticket) unavailable();
    if (ticket.used) {
      ticket.failed = true;
      unavailable();
    }
    ticket.used = true;
    try {
      return run();
    } catch (error) {
      ticket.failed = true;
      throw error;
    }
  }

  /** The ticket lives for one synchronous store operation, under BEGIN IMMEDIATE.
   * No other connection observes the temporary admission or an unreplicable row. */
  withReplicaWrite<T>(
    scope: Scope,
    t: Transfer,
    operation: () => T,
    validateTicket: Current,
  ): T {
    const transfer = transferKey(scope, t, 'source');
    if (this.ticket) unavailable();
    try {
      return this.transaction(() => {
        const row = this.role(scope);
        if (row?.role !== 'protected' || row.transfer !== transfer)
          unavailable();
        this.ticket = {
          scope: { ...scope },
          transfer,
          validateTicket,
          used: false,
          failed: false,
        };
        this.activateSlot(scope);
        const result = operation();
        if (result && typeof (result as { then?: unknown }).then === 'function')
          corrupt();
        if (this.ticket.failed) unavailable();
        return result;
      });
    } finally {
      this.ticket = undefined;
    }
  }

  protected verifyReplicaCommit(roomId?: string) {
    if (!roomId && !this.ticket) return;
    const row = roomId
      ? this.db
          .prepare(
            `SELECT c.scope_key,r.role,r.binding FROM project_room_channels c
              LEFT JOIN project_room_replicas r USING(scope_key) WHERE room_id=?`,
          )
          .get(roomId)
      : undefined;
    if (roomId && !row) unavailable();
    if (this.ticket) {
      const { scope, transfer } = this.ticket;
      if (roomId && row?.scope_key !== key(scope)) unavailable();
      const { digest } = snapshot(this.db, scope, transfer);
      this.db
        .prepare(
          "UPDATE project_room_replicas SET role='protected',digest=? WHERE scope_key=?",
        )
        .run(digest, key(scope));
      assertSynchronousCurrent(this.ticket.validateTicket);
      this.ticket = undefined;
    } else if (
      row &&
      row.role !== null &&
      (row.role !== 'active' || row.binding !== roomDatabaseBinding(this.db))
    )
      unavailable();
  }
}
