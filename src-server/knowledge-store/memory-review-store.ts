import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import type { ReviewDecision, ReviewSessionEvent } from '@kontourai/survey';
import { JsonFileStore } from '../services/infra/json-store.js';
import { assertExistingPathInside } from '../utils/path-containment.js';
import type { MemoryFileAnchor } from './memory-file-anchors.js';

/**
 * The person's own review records for their private memory: Survey
 * `ReviewDecision`s and `ReviewSessionEvent`s, kept as plain JSON beside (not
 * inside) the Corpus store, so Corpus never sees a file it did not write.
 *
 * This is one file under the existing file-mutation lock, the same primitive
 * the memory root uses, written through the shared `JsonFileStore` (bounded
 * read, crash-safe atomic write that keeps one prior complete copy as
 * `review.json.previous`). Each record is the whole effect, so there is nothing
 * for Monument to sequence afterwards. A decision is keyed by its name;
 * recording the same name twice returns the first record, so a retried request
 * cannot double-count.
 *
 * Records hold only identifiers, decision fields and, for a correction, the
 * reviewer's own value. When the memory they refer to is erased they are
 * ignored on every read and dropped on the next write. The retained prior copy
 * can still hold them until the write after that.
 */
export interface MemoryReviewState {
  version: 1;
  decisions: ReviewDecision[];
  events: ReviewSessionEvent[];
  fileAnchors?: Record<string, MemoryFileAnchor[]>;
  /** Project identity observed by the host when the owner confirmed an item. */
  projectIds?: Record<string, string>;
  /** Item to human decision id. No second copy of the instruction or turn. */
  repeatedRoutines?: Record<string, string>;
}

const EMPTY: MemoryReviewState = { version: 1, decisions: [], events: [] };
/** Same order of magnitude as the Kit's per-run history limit; refuse past it. */
const MAX_RECORDS = 100_000;

function isState(value: unknown): value is MemoryReviewState {
  const state = value as Partial<MemoryReviewState> | null;
  return (
    !!state &&
    state.version === 1 &&
    Array.isArray(state.decisions) &&
    Array.isArray(state.events)
  );
}

const MAX_READ_BYTES = 64 * 1024 * 1024;

function decode(text: string): MemoryReviewState {
  const parsed: unknown = JSON.parse(text);
  if (!isState(parsed))
    throw new Error('Memory review records are unreadable.');
  return parsed;
}

export class MemoryReviewStore {
  private readonly file: string;
  private readonly json: JsonFileStore<MemoryReviewState>;

  constructor(
    private readonly home: string,
    ownerHash: string,
  ) {
    this.file = join(
      resolve(home),
      'knowledge',
      'memory-review',
      ownerHash,
      'review.json',
    );
    this.json = new JsonFileStore<MemoryReviewState>(this.file, EMPTY, {
      onCorruption: 'throw',
      maxReadBytes: MAX_READ_BYTES,
      durableAtomicWrite: true,
    });
  }

  private ensureDirectory(): void {
    const dir = dirname(this.file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    assertExistingPathInside(resolve(this.home), dir, 'Memory review records');
  }

  read(): MemoryReviewState {
    assertExistingPathInside(
      resolve(this.home),
      this.file,
      'Memory review records',
    );
    return this.json.read(decode);
  }

  /** Serialize draft selection and submission with decisions. Only explicit saves write the file. */
  async withLock<T>(
    assertCurrent: () => void,
    run: (save: (state: MemoryReviewState) => void) => Promise<T>,
  ): Promise<T> {
    this.ensureDirectory();
    assertCurrent();
    const release = await acquireFileMutationLockAsync(`${this.file}.lock`);
    try {
      assertCurrent();
      return await run((state) => {
        if (
          state.decisions.length > MAX_RECORDS ||
          state.events.length > MAX_RECORDS
        )
          throw new Error('Memory review history is full.');
        assertCurrent();
        this.json.write(state);
      });
    } finally {
      await release();
    }
  }

  /**
   * Drops what `change` leaves out, also from the version kept before this one.
   * Writes nothing when neither holds anything more.
   */
  async dropForGood(
    change: (state: MemoryReviewState) => MemoryReviewState,
  ): Promise<void> {
    if (!existsSync(this.file)) return;
    await this.withLock(
      () => {},
      async () => {
        const next = change(this.read());
        const text = JSON.stringify(next);
        const holdsMore = [this.file, `${this.file}.previous`].some(
          (path) =>
            existsSync(path) &&
            JSON.stringify(decode(readFileSync(path, 'utf8'))) !== text,
        );
        if (holdsMore) this.json.writeForGood(next);
      },
    );
  }

  /** Runs `change` on the current state under the lock and writes the state it returns. `change` may read other stores: the lock is held across it. */
  async mutate<T>(
    assertCurrent: () => void,
    change: (
      state: MemoryReviewState,
    ) =>
      | { state: MemoryReviewState; result: T }
      | Promise<{ state: MemoryReviewState; result: T }>,
  ): Promise<T> {
    return this.withLock(assertCurrent, async (save) => {
      const { state, result } = await change(this.read());
      save(state);
      return result;
    });
  }
}
