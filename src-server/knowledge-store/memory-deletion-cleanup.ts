import type { KnowledgeIndexProvider } from '@kontourai/station-contracts/knowledge-index';
import type { MemoryReviewService } from './memory-review.js';
import type { DeletedMemories, MemoryRootManager } from './memory-root.js';

/** Then every hour: a computer can stay on for weeks without a new start. */
const RETRY_AFTER_MS = [60_000, 10 * 60_000, 60 * 60_000];

/**
 * Removes the other copies of deleted memories: their rows in the search index
 * and the owner's own words in the review records. The memories themselves are
 * gone by then, so a copy that is in use or a full disk is no failed deletion.
 * It is tried again until nothing is left, and at every start.
 */
export class MemoryDeletionCleanup {
  private tried = 0;
  private waiting = false;

  constructor(
    private readonly deps: {
      manager: Pick<MemoryRootManager, 'cleanDeleted'>;
      review: Pick<MemoryReviewService, 'forgetDeleted'>;
      index: Pick<KnowledgeIndexProvider, 'removeByRecord'>;
      report: (message: string, meta: object) => void;
    },
  ) {}

  /** Right after a deletion. `false`: not everything yet, it goes on by itself. */
  readonly clean = async (deleted: DeletedMemories): Promise<boolean> => {
    const complete = await this.tryClean(deleted);
    if (!complete) this.again();
    return complete;
  };

  /** At start, and again later: every owner's deleted memories. */
  readonly finish = async (): Promise<void> => {
    let complete = false;
    try {
      complete = await this.deps.manager.cleanDeleted((deleted) =>
        this.tryClean(deleted),
      );
    } catch (error) {
      this.deps.report('Deleted memories could not be checked', { error });
    }
    if (complete) this.tried = 0;
    else this.again();
  };

  private async tryClean(deleted: DeletedMemories): Promise<boolean> {
    // One copy that can't go now is no reason to leave the other.
    const results = await Promise.allSettled([
      this.deps.review.forgetDeleted(deleted.owner, deleted.proposals),
      this.deps.index.removeByRecord(deleted.rootId, deleted.recordIds),
    ]);
    for (const result of results)
      if (result.status === 'rejected')
        this.deps.report('A copy of a deleted memory is still stored', {
          error: result.reason,
        });
    return results.every(
      (result) => result.status === 'fulfilled' && result.value !== false,
    );
  }

  private again(): void {
    if (this.waiting) return;
    this.waiting = true;
    const delay = RETRY_AFTER_MS[Math.min(this.tried++, 2)];
    setTimeout(() => {
      this.waiting = false;
      void this.finish();
    }, delay).unref();
  }
}
