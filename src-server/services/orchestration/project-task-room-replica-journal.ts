import { PROJECT_TASK_ROOM_REVISION_PUBLICATION_MIGRATION } from '../../domain/migrations/008-project-task-room-revision-publication.js';
import { ensureProjectTaskRoomRevisionAttributionColumn } from '../../domain/migrations/009-project-task-room-revision-attribution.js';
import { ensureProjectTaskRoomRevisionFreezeColumn } from '../../domain/migrations/024-project-task-room-revision-freeze.js';
import { PROJECT_TASK_ROOM_SAVE_REVISIONS_MIGRATION } from '../../domain/migrations/024-project-task-room-save-revisions.js';
import { SharedWorkingState } from '../../domain/shared-working-state.js';
import { plainDataObject } from './bounded-json.js';
import { projectTaskRoomRevisionPublicationId } from './project-task-room-document-id.js';
import type {
  ReplicaDatabase,
  ReplicaRoom,
} from './project-task-room-replica.js';

// The archive orders receipts by commit order per document, including duplicates
// that made no change. Ordinals describe only saves that advanced the revision.
export const editJournal = [
  [
    'working_batches',
    'document_id,intent_id,intent_digest,receipt_json,committed_at',
    'document_id,rowid',
  ],
  [
    'working_revisions',
    'document_id,ordinal,prior_revision,revision',
    'document_id,ordinal',
  ],
  ['save_revisions', 'document_id,revision,ordinal', 'document_id,ordinal'],
  [
    'revision_publication_outbox',
    'document_id,intent_id,base_working_revision,working_revision,snapshot_json,snapshot_bytes,actor_id,actor_label,actor_kind,operator_id,device_id,policy_revision,correlation_json,parent_evidence_revision,evidence_revision,created_at,freeze_requested',
    'document_id',
  ],
] as const;

export function installEditJournal(db: ReplicaDatabase) {
  db.exec(PROJECT_TASK_ROOM_SAVE_REVISIONS_MIGRATION);
  db.exec(PROJECT_TASK_ROOM_REVISION_PUBLICATION_MIGRATION);
  ensureProjectTaskRoomRevisionAttributionColumn(db);
  ensureProjectTaskRoomRevisionFreezeColumn(db);
}

function revision(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^swsr-v[12]:[a-f0-9]{64}$/.test(value))
    throw new Error('Invalid edit revision');
}
function label(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    Buffer.byteLength(value) <= 512
  );
}

export function verifyEditJournal(
  room: ReplicaRoom,
  snapshots: unknown[][],
  rows: unknown[][][],
) {
  const [batches, cursors, saves, candidates] = rows;
  const documents = new Map(
    snapshots.map(([id, json, head, floor]) => {
      if (!label(id) || typeof json !== 'string')
        throw new Error('Invalid document');
      const scope = {
        projectId: room.scope.projectId,
        taskId: room.scope.taskId,
        documentId: id,
      };
      const state = new SharedWorkingState({
        scope,
        snapshot: JSON.parse(json),
      });
      return [
        id,
        {
          json,
          head,
          text: state.text(),
          cursor: floor,
          ordinal: 0,
          saves: [] as string[],
          saved: 0,
          lastIntent: '',
        },
      ];
    }),
  );
  function document(id: unknown) {
    const item = label(id) && documents.get(id);
    if (!item) throw new Error('Orphaned edit journal');
    return item;
  }
  for (const [id, next, ordinal] of saves) {
    const doc = document(id);
    revision(next);
    if (ordinal !== doc.saves.length)
      throw new Error('Noncontiguous save history');
    doc.saves.push(next);
  }
  for (const [id, intent, digest, raw, time] of batches) {
    const doc = document(id);
    if (
      !label(intent) ||
      typeof digest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(digest) ||
      typeof raw !== 'string' ||
      !label(time)
    )
      throw new Error('Invalid edit receipt');
    const receipt: unknown = JSON.parse(raw);
    if (
      !plainDataObject(receipt) ||
      Object.keys(receipt).length !== 2 ||
      typeof receipt.text !== 'string' ||
      typeof receipt.revision !== 'string'
    )
      throw new Error('Invalid edit projection');
    if (receipt.revision !== doc.saves[doc.saved]) doc.saved++;
    if (
      receipt.revision !== doc.saves[doc.saved] ||
      (receipt.revision === doc.head && receipt.text !== doc.text)
    )
      throw new Error('Edit receipt does not match saved revision');
    doc.lastIntent = intent;
  }
  for (const [id, ordinal, prior, next] of cursors) {
    const doc = document(id);
    revision(prior);
    revision(next);
    if (
      typeof ordinal !== 'number' ||
      !Number.isSafeInteger(ordinal) ||
      ordinal < 1 ||
      (doc.ordinal && ordinal !== doc.ordinal + 1) ||
      prior !== doc.cursor ||
      prior === next
    )
      throw new Error('Invalid retained cursor chain');
    doc.cursor = next;
    doc.ordinal = ordinal;
  }
  for (const doc of documents.values()) {
    if (
      !doc.lastIntent ||
      doc.cursor !== doc.head ||
      doc.saved !== doc.saves.length - 1 ||
      doc.saves[doc.saved] !== doc.head
    )
      throw new Error('Incomplete edit journal');
  }
  // A claimed freeze can have committed outside this transaction. Only a
  // replaceable candidate for the exact current save may move.
  for (const [
    id,
    intent,
    base,
    head,
    json,
    bytes,
    actor,
    name,
    kind,
    operator,
    device,
    policy,
    raw,
    parent,
    evidence,
    time,
    requested,
  ] of candidates) {
    const doc = document(id);
    if (
      intent !== projectTaskRoomRevisionPublicationId(doc.lastIntent) ||
      !doc.saves.includes(String(base)) ||
      head !== doc.head ||
      json !== doc.json ||
      bytes !== Buffer.byteLength(doc.json) ||
      ![actor, operator, device, policy, time].every(label) ||
      (name !== null && !label(name)) ||
      (kind !== 'human' && kind !== 'agent') ||
      typeof raw !== 'string' ||
      Buffer.byteLength(raw) > 2048 ||
      parent !== null ||
      evidence !== null ||
      requested !== 0
    )
      throw new Error('Invalid revision publication');
    const correlation: unknown = JSON.parse(raw);
    if (
      !plainDataObject(correlation) ||
      correlation.projectId !== room.scope.projectId ||
      correlation.taskId !== room.scope.taskId ||
      (kind === 'human'
        ? Object.keys(correlation).length !== 2
        : Object.keys(correlation).length !== 4 ||
          !label(correlation.agentSessionId) ||
          !label(correlation.runId))
    )
      throw new Error('Invalid revision correlation');
  }
}
