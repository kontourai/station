import type { SQLOutputValue } from 'node:sqlite';
import type { SqliteDatabase } from './sqlite-database.js';
import { SESSION_OWNER_SQL } from './transcript-search-queries.js';

const columns = `thread_id, provider, status, model, cwd, resume_cursor, control_mode, attached_source, continuation_source_thread_id, adoption_idempotency_key, persist_session, ephemeral, tenant_execution_context, created_at, updated_at`;
const ordered = 'FROM provider_session_state ORDER BY created_at ASC';
export const SESSION_INVENTORY_SQL = `SELECT ${columns} ${ordered}`;

// Use the same ordered owner predicate for a single thread and the correlated
// inventory query. The numeric sentinel delegates cold storage to retention.
export const SESSION_OWNER_OR_ARCHIVE_SQL = `SELECT COALESCE((${SESSION_OWNER_SQL}), (
           SELECT 1 FROM orchestration_retention
           WHERE thread_id = ?1 AND archived_at IS NOT NULL
         )) AS owner_or_archived`;

export const INVENTORY_WITH_OWNERS_SQL = `SELECT ${columns},
  (${SESSION_OWNER_OR_ARCHIVE_SQL.replaceAll('?1', 'provider_session_state.thread_id')}) AS owner_or_archived
  ${ordered}`;

export interface InventorySnapshot {
  revision: string;
  rows: Record<string, SQLOutputValue>[];
}

export function inventoryRevision(db: SqliteDatabase): string {
  const row = db
    .prepare(
      "SELECT generation || ':' || revision AS stamp FROM station_session_inventory WHERE singleton = 1",
    )
    .get();
  if (
    !row ||
    typeof row !== 'object' ||
    !('stamp' in row) ||
    typeof row.stamp !== 'string'
  )
    throw new Error('Missing session inventory revision');
  return row.stamp;
}
