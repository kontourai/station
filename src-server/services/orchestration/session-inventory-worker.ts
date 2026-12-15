import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import {
  corruptionMarkerFromError,
  recordCorruptionObserved,
} from '@kontourai/station-shared/sqlite-corruption-marker';
import { watchForSqliteCorruption } from '@kontourai/station-shared/sqlite-corruption-watch';
import {
  INVENTORY_WITH_OWNERS_SQL,
  type InventorySnapshot,
  inventoryRevision,
} from './session-inventory.js';

import type { InventoryRequest } from './session-inventory-reader.js';
import { WorkerProjectionReader } from './session-listing-facts.js';
import type { ProjectionSnapshot } from './session-projection-reader.js';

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
  let snapshot: InventorySnapshot | ProjectionSnapshot;
  try {
    db.exec('BEGIN');
    snapshot =
      input === 'read'
        ? {
            revision: inventoryRevision(db),
            rows: db.prepare(INVENTORY_WITH_OWNERS_SQL).all(),
          }
        : new WorkerProjectionReader(db).read(input.ids, input.selection);
  } finally {
    db.close();
  }
  port.postMessage(snapshot);
});
