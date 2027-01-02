import { join } from 'node:path';
import { afterEach } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../../../services/orchestration/event-store.js';

// Production passes a runtime-owned store to ChatTurnDedupStore. Keep the
// same owner here so every SQLite handle closes before its directory goes.
export function trackChatEventStores(prefix: string) {
  const makeTempDir = trackTempDirs();
  const stores: EventStore[] = [];
  // Vitest runs afterEach hooks in reverse registration order.
  afterEach(() => {
    const errors: unknown[] = [];
    for (const store of stores.splice(0)) {
      try {
        const { kind } = store.close();
        if (kind !== 'closed') throw new Error(`Chat store close was ${kind}`);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(errors, 'Chat store cleanup failed');
  });
  return (maxEntries?: number) => {
    const store = new EventStore(
      join(makeTempDir(prefix), 'chat-turn-dedup.sqlite'),
      maxEntries,
    );
    stores.push(store);
    return store;
  };
}
