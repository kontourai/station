import { join } from 'node:path';
import { JsonFileStore } from '../infra/json-store.js';

interface AttentionSnooze {
  version: string;
  until: string;
}

interface SnoozeStoreData {
  version: 1;
  snoozes: Record<string, Record<string, AttentionSnooze>>;
}

/**
 * The Inbox's former snoozes, one record per sign-in. Nothing writes new ones:
 * `PersonalSnoozes` takes each over into the person's one record.
 */
export class FileAttentionSnoozeStore {
  private readonly store: JsonFileStore<SnoozeStoreData>;

  constructor(dataDir: string) {
    this.store = new JsonFileStore(
      join(dataDir, 'attention-snoozes.json'),
      { version: 1, snoozes: {} },
      { durableAtomicWrite: true, onCorruption: 'throw' },
    );
  }

  /**
   * Drops everyone's snoozes of entries about these Sessions, which are named
   * `<kind>:<session id>`. Writes only when it held one.
   */
  forget(sessionIds: readonly string[]): void {
    const data = this.store.read();
    if (data.version !== 1) return;
    const gone = new Set(sessionIds);
    let found = false;
    const snoozes = Object.fromEntries(
      Object.entries(data.snoozes).map(([userId, entries]) => [
        userId,
        Object.fromEntries(
          Object.entries(entries).filter(([id]) => {
            const about = gone.has(id.slice(id.indexOf(':') + 1));
            found ||= about;
            return !about;
          }),
        ),
      ]),
    );
    if (found) this.store.write({ version: 1, snoozes });
    this.store.forgetPrevious();
  }

  /** Removes and returns the snoozes of `itemIds` that belong to this person. */
  take(
    itemIds: readonly string[],
    isTheirs: (userId: string) => boolean,
  ): ReadonlyMap<string, AttentionSnooze> {
    const taken = new Map<string, AttentionSnooze>();
    const data = this.store.read();
    if (data.version !== 1) return taken;
    const wanted = new Set(itemIds);
    const snoozes: SnoozeStoreData['snoozes'] = {};
    let found = false;
    for (const [userId, entries] of Object.entries(data.snoozes)) {
      const theirs = isTheirs(userId);
      const kept: Record<string, AttentionSnooze> = {};
      for (const [id, snooze] of Object.entries(entries)) {
        if (!theirs || !wanted.has(id)) {
          kept[id] = snooze;
          continue;
        }
        found = true;
        const other = taken.get(id);
        if (!other || other.until < snooze.until) taken.set(id, snooze);
      }
      if (Object.keys(kept).length > 0) snoozes[userId] = kept;
    }
    if (found) this.store.write({ version: 1, snoozes });
    return taken;
  }
}
