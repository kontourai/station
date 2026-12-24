import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import {
  emptyProjectTrash,
  isInProjectTrash,
} from '../../domain/project-trash.js';
import { JsonFileStore } from '../infra/json-store.js';
import type { ProjectIndex } from '../knowledge/knowledge-service.js';

/** A Project whose deletion began. */
export interface DeletionNote {
  id: string;
  slug: string;
  /** Its schedules. Their history names only the job, not the Project. */
  jobIds?: string[];
  /** Its search indexes. Afterwards nothing says which they were. */
  indexes?: ProjectIndex[];
  /** Who deletes it, by principal ID. The owner isn't among the members. */
  by?: string;
  /** When Delete began. A new Project can have the same slug since then. */
  at?: string;
}

/**
 * `removed`: the Project's folder went because of this deletion, so nothing
 * has to be concluded from a folder that isn't there.
 */
type StoredNote = DeletionNote & {
  removed?: true;
  /**
   * Steps that are complete. They don't run again: some know the Project only
   * by its slug, and by then a new one can have it.
   */
  done?: string[];
};

const isNote = (note: unknown): note is StoredNote => {
  const { id, slug } = (note ?? {}) as Partial<StoredNote>;
  return typeof id === 'string' && !!id && typeof slug === 'string' && !!slug;
};

/**
 * Something of a Project that is stored outside its folder. It runs once the
 * Project is gone, and again until it doesn't answer `false` or throw.
 */
export interface DeletionStep {
  name: string;
  /** Only once these steps before it are complete. */
  after?: readonly string[];
  run(project: DeletionNote): unknown | Promise<unknown>;
}

/**
 * The id of every Project in `home`, by its folder's name. Throws when any
 * record can't be read.
 */
export async function livingProjects(
  home: string,
): Promise<Map<string, string>> {
  const projects = join(home, 'projects');
  const ids = new Map<string, string>();
  for (const entry of await readdir(projects, { withFileTypes: true })) {
    let text: string;
    try {
      text = await readFile(join(projects, entry.name, 'project.json'), 'utf8');
    } catch (error) {
      // Not a Project: a file, or a folder something wrote into afterwards.
      if (['ENOENT', 'ENOTDIR'].includes((error as { code: string }).code))
        continue;
      throw error;
    }
    const id = JSON.parse(text)?.id;
    if (typeof id !== 'string' || !id)
      throw new Error(`Project record without an id: ${entry.name}`);
    ids.set(entry.name, id);
  }
  return ids;
}

/** Then every hour: a computer can stay on for weeks without a new start. */
const RETRY_AFTER_MS = [60_000, 10 * 60_000, 60 * 60_000];

/**
 * Finishes what Delete began. Delete writes a note before it removes anything,
 * and the note goes once every step is complete. What the steps remove can't
 * be brought back, so a Project is only taken for gone when the note says that
 * this deletion removed it and no readable Project has its id, whatever its
 * folder is called.
 */
export class ProjectDeletionCleanup {
  private readonly path: string;
  private readonly stored: JsonFileStore<unknown>;
  /** From the hold to the answer: one Delete at a time for each Project. */
  private readonly claimed = new Set<string>();
  /**
   * Being deleted by this process. Only their own `finish` settles these, and
   * from here: another process may have dropped the stored note meanwhile.
   */
  private readonly active = new Map<string, StoredNote>();
  private readonly retries = new Map<string, number>();

  constructor(
    private readonly homeDir: string,
    private readonly work: {
      steps: readonly DeletionStep[];
      report: (message: string, meta: object) => void;
    },
  ) {
    this.path = join(homeDir, 'config', 'project-deletions.json');
    this.stored = new JsonFileStore<unknown>(this.path, [], {
      onCorruption: 'throw',
      durableAtomicWrite: true,
    });
  }

  /**
   * Before Delete changes anything. `undefined`: this Project is being deleted
   * already. Otherwise call the answer when Delete has ended, however it did.
   */
  claim(id: string): (() => void) | undefined {
    if (this.claimed.has(id)) return undefined;
    this.claimed.add(id);
    return () => this.claimed.delete(id);
  }

  /** The short names of Projects whose deletion isn't finished. */
  async unfinished(): Promise<string[]> {
    return (await this.notes()).map(({ slug }) => slug);
  }

  /** Throws when no note could be written now. */
  async ready(): Promise<void> {
    await this.change((notes) => notes);
  }

  /** Before anything is removed. Without the note, nothing may be removed. */
  async begin({ id, slug, jobIds, indexes, by }: DeletionNote): Promise<void> {
    if (this.active.has(id))
      throw new Error('This Project is being deleted already');
    const note = {
      id,
      slug,
      ...(jobIds?.length ? { jobIds } : {}),
      ...(indexes?.length ? { indexes } : {}),
      ...(by ? { by } : {}),
      at: new Date().toISOString(),
    };
    this.active.set(id, note);
    try {
      await this.put(note);
    } catch (error) {
      this.active.delete(id);
      throw error;
    }
  }

  /** The Project's folder is gone, by this deletion. */
  async removed(id: string): Promise<void> {
    const note = this.begun(id);
    note.removed = true;
    await this.put(note);
  }

  /**
   * Delete was refused: it removed nothing, so nothing may follow from it. The
   * note stays when it is another process's, or that one removed the Project.
   */
  async abandon(id: string): Promise<void> {
    const mine = this.active.get(id);
    try {
      await this.change((notes) =>
        notes.filter(
          (note) => note.id !== id || note.removed || note.at !== mine?.at,
        ),
      );
    } finally {
      this.active.delete(id);
    }
  }

  /**
   * After Delete, whether it worked or not. `false`: something is left, and
   * Station tries again by itself.
   */
  async finish(id: string): Promise<boolean> {
    const note = this.begun(id);
    try {
      return await this.finishOne(note);
    } finally {
      this.active.delete(id);
    }
  }

  /** At start: every deletion that an earlier run of Station didn't finish. */
  async finishAll(): Promise<void> {
    for (const note of await this.notes())
      if (!this.active.has(note.id))
        await this.finishOne(note).catch((error: unknown) =>
          this.work.report('A deleted Project could not be cleaned up', {
            error,
          }),
        );
    // Also what was removed without a note.
    const left = new Set((await this.notes()).map(({ id }) => id));
    await emptyProjectTrash(this.homeDir, (id) => !left.has(id));
  }

  private begun(id: string): StoredNote {
    const note = this.active.get(id);
    if (!note) throw new Error('This deletion has no note');
    return note;
  }

  private async finishOne(note: StoredNote): Promise<boolean> {
    const { steps, report } = this.work;
    try {
      const living = await livingProjects(this.homeDir);
      if ([...living.values()].includes(note.id)) {
        await this.settle(note);
        return true;
      }
      if (!note.removed && (await isInProjectTrash(this.homeDir, note.id))) {
        note.removed = true;
        await this.put(note);
      }
      if (!note.removed) await this.assertReallyGone(note, living);
    } catch (error) {
      report('A deleted Project could not be checked', { error });
      this.retryLater(note.id);
      return false;
    }
    if (!(await this.run(steps, note))) {
      // First, so that a full disk doesn't end the retries.
      this.retryLater(note.id);
      // Also when nothing is new: another process may have dropped it.
      await this.put(note);
      return false;
    }
    this.retries.delete(note.id);
    await this.settle(note);
    return true;
  }

  /**
   * Something was in use, such as a browser that wouldn't end, or a Project's
   * record couldn't be read.
   */
  private retryLater(id: string): void {
    const tried = this.retries.get(id) ?? 0;
    const delay = RETRY_AFTER_MS[Math.min(tried, RETRY_AFTER_MS.length - 1)];
    this.retries.set(id, tried + 1);
    setTimeout(() => {
      void (async () => {
        const note = (await this.notes()).find((stored) => stored.id === id);
        if (note && !this.active.has(id)) await this.finishOne(note);
      })().catch((error: unknown) =>
        this.work.report('A deleted Project could not be cleaned up again', {
          error,
        }),
      );
    }, delay).unref();
  }

  /**
   * Station stopped between removing the folder and writing that down. Then a
   * missing Project could also be a disk that isn't there or a backup that is
   * only half restored, so any doubt means to wait.
   */
  private async assertReallyGone(
    { slug }: DeletionNote,
    living: ReadonlyMap<string, string>,
  ): Promise<void> {
    if (living.size === 0) throw new Error('No Project can be read');
    // Many disks take names that differ only in case for the same folder.
    const isIt = (name: string) => name.toLowerCase() === slug.toLowerCase();
    if ([...living.keys()].some(isIt)) return;
    // Also a link to nowhere, which reading a record can't tell from nothing.
    const names = await readdir(join(this.homeDir, 'projects'));
    if (names.some(isIt))
      throw new Error('Something without a Project record has its name');
  }

  private put(note: StoredNote): Promise<void> {
    return this.change((notes) => [
      ...notes.filter(({ id }) => id !== note.id),
      { ...note },
    ]);
  }

  /** Also from the version kept before this one: it names the Project. */
  private settle({ id }: DeletionNote): Promise<void> {
    return this.locked(async () =>
      this.stored.writeForGood(
        (await this.read()).filter((note) => note.id !== id),
      ),
    );
  }

  private async run(
    steps: readonly DeletionStep[],
    note: StoredNote,
  ): Promise<boolean> {
    const unfinished = new Set<string>();
    const done = new Set(note.done);
    for (const step of steps) {
      if (done.has(step.name)) continue;
      try {
        if (
          step.after?.some((name) => unfinished.has(name)) ||
          (await step.run(note)) === false
        )
          unfinished.add(step.name);
        else done.add(step.name);
      } catch (error) {
        unfinished.add(step.name);
        this.work.report('Part of a deleted Project is still stored', {
          step: step.name,
          error,
        });
      }
    }
    if (done.size) note.done = [...done];
    return unfinished.size === 0;
  }

  private async change(
    edit: (notes: StoredNote[]) => StoredNote[],
  ): Promise<void> {
    await this.locked(async () => this.stored.write(edit(await this.read())));
  }

  private notes(): Promise<StoredNote[]> {
    if (!existsSync(dirname(this.path))) return Promise.resolve([]);
    return this.locked(() => this.read());
  }

  private async locked<T>(work: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.path), { recursive: true });
    const release = await acquireFileMutationLockAsync(`${this.path}.mutation`);
    try {
      return await work();
    } finally {
      await release();
    }
  }

  /**
   * One damaged list must not keep every Project from being deleted: it is set
   * aside, and the version before it goes on. An entry that names no Project
   * must reach no step, because "no ID" would fit everything without one.
   */
  private async read(): Promise<StoredNote[]> {
    for (const path of [this.path, `${this.path}.previous`])
      try {
        const notes = this.stored.read();
        if (!Array.isArray(notes)) throw new SyntaxError('Not a list');
        const known = notes.filter(isNote);
        if (known.length < notes.length)
          this.work.report('An unfinished deletion names no Project', {
            skipped: notes.length - known.length,
          });
        return known;
      } catch (error) {
        // One that can't be read now may be whole: nothing is known then.
        const cause = (error as Error).cause ?? error;
        if (!(cause instanceof SyntaxError)) throw error;
        this.work.report('The list of unfinished deletions is damaged', {
          path: `${path}.damaged`,
          error,
        });
        await rename(path, `${path}.damaged`).catch((failure) => {
          if ((failure as NodeJS.ErrnoException).code !== 'ENOENT')
            throw failure;
        });
      }
    return [];
  }
}
