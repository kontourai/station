import type { SqliteUpgrade } from './sqlite-upgrades.js';

// Append only. Changing a shipped statement invalidates its persisted digest.
export const ORCHESTRATION_UPGRADES = [
  {
    version: 1,
    name: 'session-inventory-order',
    statements: [
      'CREATE INDEX idx_provider_session_created_v1 ON provider_session_state(created_at)',
    ],
  },
  {
    version: 2,
    name: 'session-inventory-revision',
    statements: [
      'CREATE TABLE station_session_inventory (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), generation TEXT NOT NULL, revision INTEGER NOT NULL) STRICT',
      'INSERT INTO station_session_inventory VALUES (1, hex(randomblob(16)), 0)',
      ...['INSERT', 'UPDATE', 'DELETE'].map(
        (operation) =>
          `CREATE TRIGGER station_inventory_${operation.toLowerCase()} AFTER ${operation} ON provider_session_state
         BEGIN UPDATE station_session_inventory SET revision = revision + 1 WHERE singleton = 1; END`,
      ),
    ],
  },
  {
    version: 3,
    name: 'session-inventory-owners',
    statements: [
      ...['INSERT', 'UPDATE', 'DELETE'].map((operation) => {
        const predicate = (row: string) =>
          `${row}.method IN ('session.started', 'session.configured')`;
        const changed =
          operation === 'UPDATE'
            ? `${predicate('OLD')} OR ${predicate('NEW')}`
            : predicate(operation === 'DELETE' ? 'OLD' : 'NEW');
        return `CREATE TRIGGER station_inventory_owner_${operation.toLowerCase()} AFTER ${operation} ON orchestration_events
         WHEN ${changed}
         BEGIN UPDATE station_session_inventory SET revision = revision + 1 WHERE singleton = 1; END`;
      }),
    ],
  },
  {
    version: 4,
    name: 'conversation-history-membership',
    statements: [
      'orchestration_conversation_history',
      'orchestration_conversation_sessions',
    ].flatMap((table) =>
      ['INSERT', 'UPDATE', 'DELETE'].map((operation) => {
        // Do not invalidate every in-flight list for a streaming turn.
        const guard =
          table === 'orchestration_conversation_history' &&
          operation === 'UPDATE'
            ? ' WHEN OLD.thread_id IS NOT NEW.thread_id OR OLD.owner_user_id IS NOT NEW.owner_user_id OR OLD.tenant_id IS NOT NEW.tenant_id OR OLD.agent_slug IS NOT NEW.agent_slug'
            : '';
        return `CREATE TRIGGER station_inventory_${table}_${operation.toLowerCase()} AFTER ${operation} ON ${table}${guard}
         BEGIN UPDATE station_session_inventory SET revision = revision + 1 WHERE singleton = 1; END`;
      }),
    ),
  },
] as const satisfies readonly SqliteUpgrade[];
