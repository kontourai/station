import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import {
  corruptionMarkerFromError,
  recordCorruptionObserved,
} from '@kontourai/station-shared/sqlite-corruption-marker';
import { watchForSqliteCorruption } from '@kontourai/station-shared/sqlite-corruption-watch';
import { registerHistoryTitle } from './conversation-history-query.js';
import { ConversationRetention } from './conversation-retention.js';
import {
  INVENTORY_WITH_OWNERS_SQL,
  inventoryRevision,
} from './session-inventory.js';
import type {
  InventoryRequest,
  InventoryResponse,
} from './session-inventory-reader.js';
import { WorkerProjectionReader } from './session-listing-facts.js';

const path: string = workerData.databasePath;
const port = parentPort;
if (!port) throw new Error('Session inventory requires a worker port');

port.on('message', (input: InventoryRequest) => {
  // Release the read snapshot before IPC. An idle worker must never keep
  // SQLite files open across restore, shutdown or a WAL checkpoint.
  const db = watchForSqliteCorruption(
    new DatabaseSync(path, { readOnly: true, timeout: 1000 }),
    {
      onCorruptionObserved: (error) =>
        recordCorruptionObserved(corruptionMarkerFromError(path, error)),
    },
  );
  let snapshot: InventoryResponse;
  try {
    db.exec('BEGIN');
    if (input === 'read') {
      snapshot = {
        revision: inventoryRevision(db),
        rows: db.prepare(INVENTORY_WITH_OWNERS_SQL).all(),
      };
    } else {
      const reader = new WorkerProjectionReader(db);
      if ('history' in input) {
        registerHistoryTitle(db);
        snapshot = reader.rankHistory(input.history);
      } else if ('historyFacts' in input) {
        snapshot = reader.historyFacts(
          input.historyFacts,
          new ConversationRetention(db, path),
        );
      } else {
        snapshot = reader.read(input.ids, input.selection);
      }
    }
  } finally {
    db.close();
  }
  port.postMessage(snapshot);
});
