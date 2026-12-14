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
] as const satisfies readonly SqliteUpgrade[];
