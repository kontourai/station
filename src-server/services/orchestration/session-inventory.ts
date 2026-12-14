import type { SQLOutputValue } from 'node:sqlite';
import type { SqliteDatabase } from './sqlite-database.js';

export const SESSION_INVENTORY_SQL = `SELECT thread_id, provider, status, model, cwd, resume_cursor, control_mode, attached_source, continuation_source_thread_id, adoption_idempotency_key, persist_session, ephemeral, tenant_execution_context, created_at, updated_at
         FROM provider_session_state
         ORDER BY created_at ASC`;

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
