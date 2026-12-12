import { createHash } from 'node:crypto';
import { canonicalJson } from '@kontourai/relay';
import { isWellFormedUnicode } from '@kontourai/station-contracts/task-graph';
import {
  isSharedThreadRef,
  type SharedThreadRef,
} from '@kontourai/station-contracts/task-room-work';
import { z } from 'zod/v3';
import type { SealDatabase } from './project-task-room-source-seal.js';

const identity = (max = 160) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(
      (value) =>
        value.trim() === value &&
        isWellFormedUnicode(value) &&
        !/[\p{Cc}\p{Cf}]/u.test(value),
    );
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const generation = z.object({
  epoch: identity(256),
  subject: identity(512),
  generation: z.number().int().positive().safe(),
  digest,
});
const sharedTurn = z
  .object({
    sessionId: identity(),
    turnId: identity(),
    claimId: identity(256),
    roomProjectId: identity(),
    shareId: identity(),
    thread: z.custom<SharedThreadRef>(isSharedThreadRef),
    actorId: identity(512),
    operationId: identity(),
    inputDigest: digest,
    inferenceDigest: digest,
    agentId: identity(),
    modelId: identity(512),
    definitionFingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    computeDigest: digest,
    agent: generation.extend({ kind: z.literal('agent') }).strict(),
    compute: generation.extend({ kind: z.literal('provider') }).strict(),
  })
  .strict()
  .refine(
    (value) =>
      value.agent.subject === value.agentId &&
      value.agent.epoch === value.compute.epoch,
  );

export type SharedTaskRoomTurn = z.infer<typeof sharedTurn>;

export function parseSharedTaskRoomTurn(
  input: unknown,
): SharedTaskRoomTurn | undefined {
  const result = sharedTurn.safeParse(input);
  return result.success ? structuredClone(result.data) : undefined;
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function scopeDigest(input: SharedTaskRoomTurn) {
  const {
    roomProjectId,
    shareId,
    thread,
    agentId,
    modelId,
    definitionFingerprint,
    computeDigest,
    agent,
    compute,
  } = input;
  return hash(
    canonicalJson({
      roomProjectId,
      shareId,
      thread,
      agentId,
      modelId,
      definitionFingerprint,
      computeDigest,
      agent,
      compute,
    }),
  );
}

/** A claim identifies one effect attempt. Replaying its binding confers no authority to retry it. */
export function initializeSharedTaskRoomTurns(db: SealDatabase) {
  const hasScope = () =>
    db
      .prepare(
        "SELECT 1 FROM pragma_table_info('project_task_room_execution_bindings') WHERE name='shared_scope_digest'",
      )
      .get();
  if (!hasScope()) {
    try {
      db.exec(
        'ALTER TABLE project_task_room_execution_bindings ADD COLUMN shared_scope_digest TEXT',
      );
    } catch (error) {
      // Both room workers can initialize a pre-existing database concurrently.
      if (!hasScope()) throw error;
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS project_task_room_shared_turns (
    session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL, claim_id TEXT NOT NULL UNIQUE,
    actor_id TEXT NOT NULL, task_id TEXT NOT NULL, operation_id TEXT NOT NULL,
    binding_json TEXT NOT NULL, binding_digest TEXT NOT NULL,
    PRIMARY KEY(session_id,turn_id), UNIQUE(actor_id,task_id,operation_id)
  );
  CREATE INDEX IF NOT EXISTS idx_task_room_shared_turn_conversation
    ON project_task_room_shared_turns(conversation_id)`);
}

export function readSharedTaskRoomTurn(
  db: SealDatabase,
  sessionId: string,
  turnId: string,
  epoch: string,
): SharedTaskRoomTurn | undefined {
  try {
    const row = db
      .prepare(`SELECT t.binding_json, t.binding_digest, t.claim_id, t.actor_id, t.operation_id, t.conversation_id,
        b.shared_scope_digest, b.project_id, b.task_id
      FROM project_task_room_shared_turns t
      JOIN project_task_room_execution_bindings b ON b.session_id=t.session_id AND b.task_id=t.task_id
      LEFT JOIN project_task_room_source_seals s ON s.project_id=b.project_id AND s.task_id=b.task_id
      WHERE t.session_id=? AND t.turn_id=? AND s.project_id IS NULL
        AND length(CAST(t.binding_json AS BLOB)) <= 32768`)
      .get(sessionId, turnId) as Record<string, string> | undefined;
    if (!row || row.binding_digest !== hash(row.binding_json)) return;
    const turn = parseSharedTaskRoomTurn(JSON.parse(row.binding_json));
    if (
      !turn ||
      turn.sessionId !== sessionId ||
      turn.turnId !== turnId ||
      turn.agent.epoch !== epoch ||
      turn.thread.conversationId !== row.conversation_id ||
      turn.claimId !== row.claim_id ||
      turn.actorId !== row.actor_id ||
      turn.operationId !== row.operation_id ||
      turn.roomProjectId !== row.project_id ||
      turn.thread.taskId !== row.task_id ||
      scopeDigest(turn) !== row.shared_scope_digest
    )
      return;
    return turn;
  } catch {
    return undefined;
  }
}

/** Caller holds the same BEGIN IMMEDIATE as the room binding and source-seal lookup. */
export function recordSharedTaskRoomTurn(
  db: SealDatabase,
  input: SharedTaskRoomTurn,
): 'bound' | 'conflict' | 'unavailable' {
  const {
    sessionId,
    turnId,
    thread: { taskId, conversationId, originSessionId },
  } = input;
  const serialized = canonicalJson(input);
  if (Buffer.byteLength(serialized) > 32768) return 'unavailable';
  const scope = scopeDigest(input);
  const existing = db
    .prepare(`SELECT 1 FROM project_task_room_shared_turns
    WHERE (session_id=? AND turn_id=?) OR claim_id=? OR (actor_id=? AND task_id=? AND operation_id=?)`)
    .get(
      sessionId,
      turnId,
      input.claimId,
      input.actorId,
      taskId,
      input.operationId,
    );
  if (existing) {
    const prior = readSharedTaskRoomTurn(
      db,
      sessionId,
      turnId,
      input.agent.epoch,
    );
    return prior && canonicalJson(prior) === serialized ? 'bound' : 'conflict';
  }
  const prior = db
    .prepare(
      'SELECT project_id,task_id,shared_scope_digest FROM project_task_room_execution_bindings WHERE session_id=?',
    )
    .get(sessionId) as Record<string, string> | undefined;
  if (prior) {
    if (
      prior.project_id !== input.roomProjectId ||
      prior.task_id !== taskId ||
      prior.shared_scope_digest !== scope ||
      !db
        .prepare(
          'SELECT 1 FROM project_task_room_shared_turns WHERE session_id=?',
        )
        .get(sessionId)
    )
      return 'conflict';
  } else {
    const origin = db
      .prepare(`SELECT b.shared_scope_digest FROM project_task_room_shared_turns t
      JOIN project_task_room_execution_bindings b ON b.session_id=t.session_id
      WHERE t.session_id=? AND t.conversation_id=? LIMIT 1`)
      .get(originSessionId, conversationId) as
      | { shared_scope_digest: string }
      | undefined;
    if (sessionId !== originSessionId && origin?.shared_scope_digest !== scope)
      return 'conflict';
    if (
      sessionId === originSessionId &&
      db
        .prepare(
          'SELECT 1 FROM project_task_room_shared_turns WHERE conversation_id=?',
        )
        .get(conversationId)
    )
      return 'conflict';
    if (
      db
        .prepare(`SELECT 1 WHERE
      EXISTS (SELECT 1 FROM project_task_room_shared_turns WHERE session_id=?) OR
      EXISTS (SELECT 1 FROM orchestration_turn_boundaries WHERE thread_id=?) OR
      EXISTS (SELECT 1 FROM provider_session_state WHERE thread_id IN (?,?)) OR
      EXISTS (SELECT 1 FROM orchestration_events WHERE thread_id IN (?,?)) OR
      EXISTS (SELECT 1 FROM orchestration_conversation_history WHERE thread_id IN (?,?)) OR
      EXISTS (SELECT 1 FROM orchestration_conversation_sessions WHERE session_id=? OR conversation_id=?)`)
        .get(
          sessionId,
          sessionId,
          sessionId,
          conversationId,
          sessionId,
          conversationId,
          sessionId,
          conversationId,
          sessionId,
          conversationId,
        )
    )
      return 'unavailable';
    db.prepare(`INSERT INTO project_task_room_execution_bindings(session_id,project_id,task_id,shared_scope_digest)
        VALUES(?,?,?,?)`).run(sessionId, input.roomProjectId, taskId, scope);
  }
  db.prepare(`INSERT INTO project_task_room_shared_turns
    (session_id,turn_id,conversation_id,claim_id,actor_id,task_id,operation_id,binding_json,binding_digest)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(
    sessionId,
    turnId,
    conversationId,
    input.claimId,
    input.actorId,
    taskId,
    input.operationId,
    serialized,
    hash(serialized),
  );
  return 'bound';
}
