/**
 * Chats whose rows are gone and whose words may still be in the Knowledge
 * index, which is a file of its own.
 *
 * `EventStore.deleteThread` writes each id down in the transaction that removes
 * the chat. So whatever deletes a chat, also a copy that Station takes over
 * under another id, cannot forget the index, and a stop in between loses
 * nothing. The id goes from the list once the index answered.
 */
import { errorMessage } from '../../utils/error-message.js';

interface Database {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...values: string[]): unknown;
    all(): Record<string, unknown>[];
  };
}

export class ChatsLeftInIndexStore {
  constructor(private readonly db: Database) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS chats_left_in_knowledge_index (chat_id TEXT PRIMARY KEY)',
    );
  }

  add(ids: readonly string[]): void {
    const add = this.db.prepare(
      'INSERT OR IGNORE INTO chats_left_in_knowledge_index (chat_id) VALUES (?)',
    );
    for (const id of ids) add.run(id);
  }

  all(): string[] {
    return this.db
      .prepare('SELECT chat_id FROM chats_left_in_knowledge_index')
      .all()
      .map((row) => String(row.chat_id));
  }

  remove(ids: readonly string[]): void {
    const remove = this.db.prepare(
      'DELETE FROM chats_left_in_knowledge_index WHERE chat_id = ?',
    );
    for (const id of ids) remove.run(id);
  }
}

const RETRY_AFTER_MS = [5_000, 30_000, 120_000, 600_000] as const;
/** One statement names this many at most. */
const AT_ONCE = 200;

export class ChatsLeftInIndex {
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly deps: {
      store: ChatsLeftInIndexStore;
      /** Throws while the words can still be in the file. */
      forget(ids: readonly string[]): Promise<void>;
      logger: {
        warn(message: string, details?: Record<string, unknown>): void;
      };
    },
  ) {}

  /** Now. Throws while the index is in use; it is then tried again anyway. */
  async forget(ids: readonly string[]): Promise<void> {
    this.deps.store.add(ids);
    try {
      await this.forgetAll(ids);
    } catch (error) {
      this.again();
      throw error;
    }
  }

  /** Everything on the list, shortly: several chats often go together. */
  soon(): void {
    this.attempt = 0;
    this.schedule(0);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private async forgetAll(ids: readonly string[]): Promise<void> {
    for (let from = 0; from < ids.length; from += AT_ONCE) {
      const some = ids.slice(from, from + AT_ONCE);
      await this.deps.forget(some);
      this.deps.store.remove(some);
    }
  }

  private again(): void {
    this.schedule(
      RETRY_AFTER_MS[Math.min(this.attempt++, RETRY_AFTER_MS.length - 1)]!,
    );
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void (async () => this.forgetAll(this.deps.store.all()))().then(
        () => {
          this.attempt = 0;
        },
        (error) => {
          this.deps.logger.warn(
            'Deleted chats are taken out of the Knowledge index later',
            { error: errorMessage(error) },
          );
          this.again();
        },
      );
    }, delay);
    this.timer.unref?.();
  }
}
