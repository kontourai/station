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
] as const satisfies readonly SqliteUpgrade[];
