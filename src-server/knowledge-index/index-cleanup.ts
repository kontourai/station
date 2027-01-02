import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomically } from '@kontourai/station-shared/service-launcher-protocol';
import { CONVERSATION_ROOT_ID } from '../knowledge-store/adapters/conversation-store.js';
import {
  getNeo4jGraphViewConnection,
  type Neo4jGraphViewConnectionConfig,
} from '../knowledge-store/neo4j-connection.js';
import { createNeo4jDriver } from '../knowledge-store/neo4j-graph-provider.js';

function destination(connection: Neo4jGraphViewConnectionConfig) {
  return createHash('sha256')
    .update(JSON.stringify([connection.uri, connection.database]))
    .digest('hex');
}

// The graph connection lives only in memory. Persist pending IDs and the
// destination digest, never connection credentials, titles or transcripts.
export class GraphCleanup {
  private readonly path: string;
  private pending = new Map<string, Set<string>>();
  private destinations = new Set<string>();
  private damaged = false;
  private running?: Promise<void>;
  private nextTry = 0;
  constructor(
    home: string,
    private readonly connect = createNeo4jDriver,
    private readonly current = getNeo4jGraphViewConnection,
  ) {
    this.path = join(home, 'knowledge-index', 'graph-removals.json');
    try {
      const { destinations, pending } = JSON.parse(
        readFileSync(this.path, 'utf8'),
      );
      this.destinations = new Set(destinations);
      for (const [key, ids] of pending) this.pending.set(key, new Set(ids));
    } catch (error) {
      // An unreadable queue must not expose old results or block Station boot.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        this.damaged = true;
    }
  }
  get waiting() {
    return this.damaged || this.pending.size > 0;
  }
  private persist() {
    if (this.damaged) return;
    mkdirSync(join(this.path, '..'), { recursive: true });
    writeJsonAtomically(this.path, {
      destinations: [...this.destinations],
      pending: [...this.pending].map(([key, ids]) => [key, [...ids]]),
    });
  }
  remember(connection: Neo4jGraphViewConnectionConfig) {
    this.destinations.add(destination(connection));
    this.persist();
  }
  remove(id?: string, connection?: Neo4jGraphViewConnectionConfig) {
    const current = this.current();
    const targets = connection
      ? new Set([destination(connection)])
      : new Set(this.destinations);
    // Include a graph configured before Station started tracking projections.
    if (!connection && current) targets.add(destination(current));
    if (!targets.size) return;
    for (const key of targets) {
      const ids = new Set(this.pending.get(key));
      if (!id) ids.clear();
      if (!ids.has('')) ids.add(id ?? '');
      this.pending.set(key, ids);
    }
    this.persist();
    this.retry();
  }
  retry() {
    const connection = this.current();
    if (!connection || this.running || Date.now() < this.nextTry) return;
    const key = destination(connection);
    const ids = this.pending.get(key);
    if (!ids) return;
    this.running = this.run(connection, ids)
      .then(() => {
        if (this.pending.get(key) === ids) {
          this.pending.delete(key);
          if (ids.has('')) this.destinations.delete(key);
          this.persist();
        }
      })
      .catch(() => {
        this.nextTry = Date.now() + 60_000;
      })
      .finally(() => {
        this.running = undefined;
      });
  }
  async idle() {
    await this.running;
  }
  private async run(
    connection: Neo4jGraphViewConnectionConfig,
    ids: Set<string>,
  ) {
    const result = await this.connect(connection);
    if (!result.ok || !result.driver) throw new Error('Graph unavailable');
    const driver = result.driver;
    try {
      const session = driver.session({ database: connection.database });
      try {
        await session.run(
          'MATCH (n:KitRecord {rootId: $rootId}) WHERE $all OR n.recordId IN $ids DETACH DELETE n',
          { rootId: CONVERSATION_ROOT_ID, all: ids.has(''), ids: [...ids] },
        );
      } finally {
        await session.close();
      }
    } finally {
      await driver.close();
    }
  }
}
