import type {
  ReplicaIntent,
  ReplicaOutcome,
} from './project-task-room-replica.js';

interface ActivationDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...values: string[]): unknown;
    run(...values: string[]): unknown;
  };
}

/**
 * Called in the importer's immediate transaction after re-verifying the packet.
 * Only an import receipt can retire a copied seal. The original source seal is
 * permanent. Retain the receipt so a lost response never replays an import.
 */
export function activateTaskReplica(
  db: ActivationDatabase,
  room: ReplicaIntent & {
    scope: { projectId: string; taskId: string };
    taskCreatedAt?: string;
    taskDigest?: string;
  },
  action: { packetDigest: string },
): ReplicaOutcome {
  const ids = [room.scope.projectId, room.scope.taskId];
  if (
    !room.taskCreatedAt ||
    !room.taskDigest ||
    !db
      .prepare(
        `SELECT 1 FROM project_task_room_replica_receipts
      WHERE project_id=? AND task_id=? AND operation_id=? AND source_home_ref=?
      AND target_home_ref=? AND role='target' AND packet_digest=?
      AND task_created_at=? AND task_digest=?`,
      )
      .get(
        ...ids,
        room.operationId,
        room.sourceHomeRef,
        room.targetHomeRef,
        action.packetDigest,
        room.taskCreatedAt,
        room.taskDigest,
      )
  )
    return { kind: 'conflict' };
  db.exec(`CREATE TABLE IF NOT EXISTS project_task_room_activations (
    project_id TEXT NOT NULL, task_id TEXT NOT NULL, operation_id TEXT NOT NULL,
    packet_digest TEXT NOT NULL, PRIMARY KEY(project_id,task_id))`);
  const prior = db
    .prepare(
      'SELECT operation_id,packet_digest FROM project_task_room_activations WHERE project_id=? AND task_id=?',
    )
    .get(...ids) as { operation_id: string; packet_digest: string } | undefined;
  const seal = db
    .prepare(
      'SELECT 1 FROM project_task_room_source_seals WHERE project_id=? AND task_id=?',
    )
    .get(...ids);
  if (prior)
    return {
      kind:
        !seal &&
        prior.operation_id === room.operationId &&
        prior.packet_digest === action.packetDigest
          ? 'activated'
          : 'conflict',
    };
  if (
    !seal ||
    !db
      .prepare(
        `SELECT 1 FROM project_task_room_source_seals s
    JOIN project_task_room_seal_state d USING(project_id,task_id)
    WHERE project_id=? AND task_id=? AND operation_id=? AND source_home_ref=?
      AND target_home_ref=? AND working_state_digest=?`,
      )
      .get(
        ...ids,
        room.operationId,
        room.sourceHomeRef,
        room.targetHomeRef,
        action.packetDigest,
      )
  )
    return { kind: 'conflict' };
  db.prepare('INSERT INTO project_task_room_activations VALUES(?,?,?,?)').run(
    ...ids,
    room.operationId,
    action.packetDigest,
  );
  db.prepare(
    'DELETE FROM project_task_room_seal_state WHERE project_id=? AND task_id=?',
  ).run(...ids);
  db.prepare(
    'DELETE FROM project_task_room_source_seals WHERE project_id=? AND task_id=?',
  ).run(...ids);
  return { kind: 'activated' };
}
