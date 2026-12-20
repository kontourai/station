import {
  availableRunnerSlots,
  isRunnerCapacitySnapshot,
  type RunnerCapacityPolicy,
  type RunnerCapacitySnapshot,
} from '@kontourai/station-contracts/contribution';
import {
  RECEIVER_EXECUTION_REFUSAL_COPY,
  ReceiverExecutionRefusal,
} from '../projects/project-contribution-service.js';
import {
  type TransactionalSqliteDatabase,
  writeTransaction,
} from './delegation-result-delivery.js';
import type { SqliteDatabase } from './sqlite-database.js';

export type RunnerCapacityEdit = RunnerCapacityPolicy & {
  expectedRevision: number;
};

function unavailable() {
  return new ReceiverExecutionRefusal(
    'receiver_capacity_unavailable',
    RECEIVER_EXECUTION_REFUSAL_COPY.receiver_capacity_unavailable,
  );
}

/** One SQLite snapshot covers both the policy and outstanding portable turns. */
function snapshot(db: SqliteDatabase): RunnerCapacitySnapshot {
  try {
    const row = db
      .prepare(`
      SELECT revision, max_concurrent AS maxConcurrent, draining,
             COUNT(boundary_id) AS active,
             COUNT(*) FILTER (WHERE state = 'indeterminate') AS unresolved
      FROM orchestration_runner_policy
      LEFT JOIN orchestration_turn_boundaries
        ON portable_runner = 1 AND state IN ('prepared','invoking','accepted','indeterminate')
      WHERE singleton = 1
      GROUP BY singleton
    `)
      .get() as
      | (Omit<
          RunnerCapacitySnapshot,
          'draining' | 'available' | 'observedAt'
        > & { draining: number })
      | undefined;
    if (!row || (row.draining !== 0 && row.draining !== 1)) throw unavailable();
    const current = { ...row, draining: row.draining === 1 };
    const result = {
      ...current,
      available: availableRunnerSlots(current, current.active),
      observedAt: Date.now(),
    };
    if (isRunnerCapacitySnapshot(result)) return result;
  } catch {
    // No SQL text, paths or policy details cross the delegation boundary.
  }
  throw unavailable();
}

function assertRunnerAvailable(db: SqliteDatabase): void {
  const current = snapshot(db);
  if (current.available !== 0) return;
  const code = current.draining
    ? 'receiver_draining'
    : 'receiver_capacity_exhausted';
  throw new ReceiverExecutionRefusal(
    code,
    RECEIVER_EXECUTION_REFUSAL_COPY[code],
  );
}

/**
 * Called in the turn preparation writer transaction. The marker lives on
 * that exact boundary so acceptance, uncertainty, and settlement cannot
 * diverge from the slot count. Rollback undoes both together.
 */
export function reserveRunnerSlot(
  db: SqliteDatabase & { readonly isTransaction?: boolean },
  boundaryId: string,
  threadId: string,
): void {
  if (!db.isTransaction) throw unavailable();
  assertRunnerAvailable(db);
  const marked = db
    .prepare(`UPDATE orchestration_turn_boundaries SET portable_runner = 1
      WHERE boundary_id = ? AND thread_id = ? AND state = 'reserved' AND purpose = 'turn'
      RETURNING boundary_id`)
    .get(boundaryId, threadId);
  if (!marked) throw unavailable();
}

export class RunnerCapacityStore {
  constructor(private readonly db: TransactionalSqliteDatabase) {}

  read(): RunnerCapacitySnapshot {
    return snapshot(this.db);
  }

  assertAvailable(): void {
    assertRunnerAvailable(this.db);
  }

  update(
    input: RunnerCapacityEdit,
    current: () => boolean,
  ): RunnerCapacitySnapshot | 'forbidden' | 'conflict' {
    return writeTransaction(this.db, 'runner_policy', () => {
      if (!current()) return 'forbidden';
      const policy = snapshot(this.db);
      if (policy.revision !== input.expectedRevision) return 'conflict';
      this.db
        .prepare(`UPDATE orchestration_runner_policy
        SET revision = revision + 1, max_concurrent = ?, draining = ?
        WHERE singleton = 1`)
        .run(input.maxConcurrent, Number(input.draining));
      return snapshot(this.db);
    });
  }
}
