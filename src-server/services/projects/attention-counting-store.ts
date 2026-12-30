import { join } from 'node:path';
import { JsonFileStore } from '../infra/json-store.js';

interface CountingStoreData {
  version: 1;
  /** When this Station first counted failures under "Needs you". */
  failuresSince?: string;
}

/**
 * Remembers when this Station began to count failures. Without it the first
 * start after the update would put every old failed chat into the badge.
 */
export class FileAttentionCountingStore {
  private readonly store: JsonFileStore<CountingStoreData>;
  private since: string | undefined;

  constructor(
    dataDir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.store = new JsonFileStore(
      join(dataDir, 'attention-counting.json'),
      { version: 1 },
      { durableAtomicWrite: true, onCorruption: 'throw' },
    );
  }

  /** The recorded time, written on the first call a home ever makes. */
  failuresSince(): string {
    if (this.since) return this.since;
    const recorded = this.store.read().failuresSince;
    if (recorded && !Number.isNaN(Date.parse(recorded))) {
      this.since = recorded;
      return recorded;
    }
    const failuresSince = new Date(this.now()).toISOString();
    this.store.write({ version: 1, failuresSince });
    this.since = failuresSince;
    return failuresSince;
  }
}
