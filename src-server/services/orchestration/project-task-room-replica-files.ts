import { hash } from 'node:crypto';
import { sniffChatImageMimeType } from '@kontourai/station-contracts/chat-attachment';
import {
  isTaskRoomAttachments,
  type ProjectTaskRoomScope,
  type TaskRoomAttachment,
} from '@kontourai/station-contracts/project-task-room';
import type { TaskRoomAttachments } from '../projects/task-room-attachments.js';
import type { SqliteDatabase } from './sqlite-database.js';

type Files = Pick<SqliteDatabase, 'prepare'>;
type Stored = ReturnType<TaskRoomAttachments['read']>;
export type ReadLocalFile = (id: string) => Stored;

export const fileFields = 'attachment_id,metadata_json,encoded_bytes,digest';
export const installReplicaFiles = `CREATE TABLE IF NOT EXISTS project_task_room_replica_files (
  project_id TEXT NOT NULL, task_id TEXT NOT NULL, attachment_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL, encoded_bytes TEXT NOT NULL, digest TEXT NOT NULL,
  PRIMARY KEY(project_id,task_id,attachment_id)
)`;

function descriptor({ id, name, kind, mimeType, size }: TaskRoomAttachment) {
  return JSON.stringify({ id, name, kind, mimeType, size });
}

function linkedFiles(db: Files, channel: string, limit: number) {
  const result = new Map<string, string>();
  const usage = db
    .prepare(
      'SELECT SUM(length(CAST(record_json AS BLOB))) AS bytes FROM project_task_room_records WHERE channel_id=?',
    )
    .get(channel) as { bytes: number | null };
  if ((usage.bytes ?? 0) > limit)
    throw new Error('Task history exceeds archive budget');
  const rows = db
    .prepare(`SELECT json_extract(record_json,'$.body.attachments') AS descriptors
      FROM project_task_room_records WHERE channel_id=? AND json_type(record_json,'$.body.attachments') IS NOT NULL`)
    .all(channel) as { descriptors: string }[];
  for (const { descriptors } of rows) {
    const items: unknown = JSON.parse(descriptors);
    if (!isTaskRoomAttachments(items))
      throw new Error('Invalid attachment descriptors');
    for (const meta of items) {
      const expected = descriptor(meta);
      if (result.has(meta.id)) {
        if (result.get(meta.id) !== expected)
          throw new Error('Ambiguous attachment');
        continue;
      }
      limit -= Math.ceil(meta.size / 3) * 4 + Buffer.byteLength(expected);
      if (limit < 0 || result.size >= 1280)
        throw new Error('Task files exceed archive budget');
      result.set(meta.id, expected);
    }
  }
  return result;
}

function decode([id, raw, base64, digest]: unknown[]): Stored {
  if (typeof raw !== 'string' || typeof base64 !== 'string') return;
  const items: unknown = [JSON.parse(raw)];
  if (!isTaskRoomAttachments(items)) return;
  const [attachment] = items;
  if (
    attachment.id !== id ||
    descriptor(attachment) !== raw ||
    base64.length !== Math.ceil(attachment.size / 3) * 4
  )
    return;
  const bytes = Buffer.from(base64, 'base64');
  if (
    bytes.length !== attachment.size ||
    bytes.toString('base64') !== base64 ||
    hash('sha256', JSON.stringify([raw, base64])) !== digest ||
    (attachment.kind === 'image' &&
      sniffChatImageMimeType(bytes) !== attachment.mimeType)
  )
    return;
  return {
    attachment,
    bytes,
    dataUrl: `data:${attachment.mimeType};base64,${base64}`,
  };
}

// Resolve only retained references, after the operator grant. The worker
// compares them to the locked room again before it can commit a seal.
export function captureReplicaFiles(
  db: Files,
  channel: string,
  read: ReadLocalFile,
  limit: number,
) {
  // Reissue a lost export from the durable copy. The original upload store
  // is no longer authoritative for that transfer after the source closes.
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_task_room_replica_receipts'",
      )
      .get() &&
    db
      .prepare(`SELECT 1 FROM project_task_room_replica_receipts
        JOIN project_task_room_heads USING(project_id,task_id)
        WHERE channel_id=?`)
      .get(channel)
  )
    return;
  const rows = [];
  for (const [id, meta] of linkedFiles(db, channel, limit)) {
    const local = read(id);
    if (!local || descriptor(local.attachment) !== meta)
      throw new Error('Missing Task attachment');
    const encoded = local.bytes.toString('base64');
    rows.push([
      id,
      meta,
      encoded,
      hash('sha256', JSON.stringify([meta, encoded])),
    ]);
  }
  const result = JSON.stringify(rows);
  if (Buffer.byteLength(result) > limit)
    throw new Error('Task files exceed archive budget');
  return result;
}

export function verifyReplicaFiles(
  db: Files,
  channel: string,
  files: unknown[][],
  limit: number,
) {
  const linked = linkedFiles(db, channel, limit);
  if (files.length !== linked.size)
    throw new Error('Incomplete attachment set');
  for (const row of files) {
    const [id, raw] = row;
    if (typeof id !== 'string' || linked.get(id) !== raw || !decode(row))
      throw new Error('Invalid Task attachment');
    linked.delete(id);
  }
}

export function readReplicaFile(
  db: Files,
  scope: ProjectTaskRoomScope,
  taskCreatedAt: string,
  id: string,
): Stored {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_task_room_replica_files'",
      )
      .get()
  )
    return;
  const row = db
    .prepare(`SELECT ${fileFields} FROM project_task_room_replica_files
      JOIN project_task_room_replica_receipts USING(project_id,task_id)
      WHERE project_id=? AND task_id=? AND task_created_at=? AND role='target' AND attachment_id=?`)
    .get(scope.projectId, scope.taskId, taskCreatedAt, id) as
    | Record<string, unknown>
    | undefined;
  return row && decode(fileFields.split(',').map((key) => row[key]));
}
