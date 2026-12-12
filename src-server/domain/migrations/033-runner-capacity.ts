import { MAX_RUNNER_CONCURRENCY } from '@kontourai/station-contracts/contribution';
import { PORTABLE_EXECUTION_CONSENT_METADATA_KEY } from '@kontourai/station-contracts/provider';
import type { TransactionalSqliteDatabase } from '../../services/orchestration/delegation-result-delivery.js';

/** The turn boundary owns each slot, including across an interrupted upgrade. */
export function ensureRunnerCapacity(db: TransactionalSqliteDatabase): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (
      !db
        .prepare(
          "SELECT 1 FROM pragma_table_info('orchestration_turn_boundaries') WHERE name = 'portable_runner'",
        )
        .get()
    ) {
      db.exec(`
        CREATE TABLE orchestration_runner_policy (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          revision INTEGER NOT NULL CHECK (revision >= 0),
          max_concurrent INTEGER CHECK (max_concurrent BETWEEN 1 AND ${MAX_RUNNER_CONCURRENCY}),
          draining INTEGER NOT NULL CHECK (draining IN (0, 1))
        ) STRICT;
        INSERT INTO orchestration_runner_policy VALUES (1, 0, NULL, 0);
        ALTER TABLE orchestration_turn_boundaries ADD COLUMN portable_runner INTEGER NOT NULL DEFAULT 0 CHECK (portable_runner IN (0,1));
        UPDATE orchestration_turn_boundaries AS boundary SET portable_runner = 1
        WHERE purpose = 'turn' AND state IN ('prepared','invoking','accepted','indeterminate')
          AND EXISTS (
            SELECT 1 FROM orchestration_events AS event
            WHERE event.thread_id = boundary.thread_id
              AND event.method IN ('session.started','session.configured')
              AND json_type(event.payload, '$.metadata.${PORTABLE_EXECUTION_CONSENT_METADATA_KEY}') IS NOT NULL
          );
      `);
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
