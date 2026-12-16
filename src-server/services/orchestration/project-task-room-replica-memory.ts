import {
  checkTaskRecordWrite,
  isTaskRecordKind,
  TASK_MEMORY_LIMITS,
  type TaskRecordImportance,
  taskSummaryRefusal,
} from '@kontourai/station-contracts/task-memory';
import { TASK_MEMORY_MIGRATION } from '../../domain/migrations/020-task-memory.js';
import type {
  ReplicaDatabase,
  ReplicaRoom,
} from './project-task-room-replica.js';
import { createSqliteTaskMemoryStore } from './task-memory-store.js';

export const memoryJournal = [
  [
    'task_summary_revisions',
    'revision,text,author_kind,author_id,created_at',
    'revision',
  ],
  [
    'task_record_versions',
    'ordinal,kind,record_key,version,action,state,importance,text,answer,reason,author_kind,author_id,created_at',
    'ordinal',
  ],
  ['task_brief_answers', 'ordinal', 'ordinal'],
  [
    'task_question_wake_acknowledgements',
    'record_key,version,action',
    'record_key,version,action',
  ],
] as const;
export const incarnation = 'task_id=? AND task_created_at=?';

export function prepareReplicaMemory(db: ReplicaDatabase) {
  db.exec(TASK_MEMORY_MIGRATION);
  createSqliteTaskMemoryStore(db);
}

export function memoryTransferAllowed(
  db: ReplicaDatabase,
  room: ReplicaRoom,
  empty: boolean,
) {
  const { taskId, projectId } = room.scope;
  const tables = [
    ...memoryJournal.map(([name]) => name),
    'task_record_automation_marks',
    'task_learning_promotions',
    'task_learning_dismissals',
    'task_question_wake_retries',
    'task_question_wake_routes',
  ];
  for (const name of tables) {
    if (
      !db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
        .get(name)
    )
      continue;
    const key = room.taskCreatedAt ? [taskId, room.taskCreatedAt] : [taskId];
    const where = room.taskCreatedAt ? incarnation : 'task_id=?';
    if (
      !empty &&
      room.taskCreatedAt &&
      memoryJournal.some(([table]) => table === name)
    ) {
      if (
        (name === 'task_summary_revisions' ||
          name === 'task_record_versions') &&
        db
          .prepare(
            `SELECT 1 FROM ${name} WHERE ${where} AND project_id<>? LIMIT 1`,
          )
          .get(...key, projectId)
      )
        return false;
      continue;
    }
    if (db.prepare(`SELECT 1 FROM ${name} WHERE ${where} LIMIT 1`).get(...key))
      return false;
  }
  return true;
}

// These rows are history, never a request to run a Session. Require the exact
// acknowledgement of every wake-producing version on both sides.
export function verifyMemoryJournal([
  summaries,
  records,
  brief,
  wakes,
]: unknown[][][]) {
  for (const [index, [revision, text]] of summaries.entries()) {
    if (
      revision !== index + 1 ||
      typeof text !== 'string' ||
      taskSummaryRefusal(text)
    )
      throw new Error('Invalid Task summary history');
  }
  const standing = new Set(brief.map(([ordinal]) => ordinal));
  const acknowledged = new Set(wakes.map((row) => JSON.stringify(row)));
  const latest = new Map<
    string,
    { version: number; state: unknown; text: string; importance: unknown }
  >();
  const live = { decision: 0, question: 0, dead_end: 0 };
  for (const [
    index,
    [
      ordinal,
      kind,
      key,
      version,
      action,
      state,
      importance,
      text,
      answer,
      reason,
      author,
    ],
  ] of records.entries()) {
    if (
      !isTaskRecordKind(kind) ||
      typeof key !== 'string' ||
      typeof text !== 'string' ||
      ordinal !== index + 1 ||
      (action !== 'set' && action !== 'answer' && action !== 'retire') ||
      !checkTaskRecordWrite({
        kind,
        key,
        action,
        ...(action === 'set'
          ? { text, importance: importance as TaskRecordImportance }
          : action === 'answer'
            ? { text: typeof answer === 'string' ? answer : '' }
            : { reason: typeof reason === 'string' ? reason : '' }),
      }).ok
    )
      throw new Error('Invalid Task record');
    const id = `${kind}:${key}`;
    const prior = latest.get(id);
    if (
      typeof version !== 'number' ||
      version !== (prior?.version ?? 0) + 1 ||
      (action !== 'set' &&
        (!prior ||
          prior.state === 'retired' ||
          prior.text !== text ||
          prior.importance !== importance)) ||
      (action === 'answer' && prior?.state !== 'open') ||
      (standing.delete(ordinal) && action !== 'answer')
    )
      throw new Error('Invalid Task record sequence');
    if (prior?.state === 'active' || prior?.state === 'open') live[kind]--;
    if (state === 'active' || state === 'open') live[kind]++;
    if (live[kind] > TASK_MEMORY_LIMITS.liveRecords[kind])
      throw new Error('Task memory capacity exceeded');
    if (
      kind === 'question' &&
      (action === 'answer' || (action === 'set' && author === 'session')) &&
      !acknowledged.delete(JSON.stringify([key, version, action]))
    )
      throw new Error('Unsettled Task question');
    latest.set(id, { version, state, text, importance });
  }
  if (standing.size || acknowledged.size)
    throw new Error('Orphaned Task memory receipt');
}
