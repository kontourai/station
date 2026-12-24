import { mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { JsonFileStore } from '../infra/json-store.js';

/** A Project whose deletion began. */
export interface DeletionNote {
  id: string;
  slug: string;
  /** Its schedules. Their history names only the job, not the Project. */
  jobIds?: string[];
  /** When Delete began. A new Project can have the same slug since then. */
  at?: string;
}

/**
 * `removed`: the Project's folder went because of this deletion, so nothing
 * has to be concluded from a folder that isn't there. `erase`: every step is
 * complete, and only what waits for a start is left.
 */
type StoredNote = DeletionNote & { removed?: true; erase?: true };

/**
 * Something of a Project that is stored outside its folder. It runs once the
 * Project is gone, and again until it doesn't answer `false` or throw.
 */
export interface DeletionStep {
  name: string;
  /** Only once every step before it is complete. */
  afterAll?: boolean;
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
  private readonly notes: JsonFileStore<StoredNote[]>;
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
      /** Slow work that nobody should wait for, such as rebuilding a file. */
      atNextStart?: readonly DeletionStep[];
      report: (message: string, meta: object) => void;
    },
  ) {
    this.path = join(homeDir, 'config', 'project-deletions.json');
    this.notes = new JsonFileStore<StoredNote[]>(this.path, [], {
      onCorruption: 'throw',
      durableAtomicWrite: true,
    });
  }

  /** Before anything is removed. Without the note, nothing may be removed. */
  async begin({ id, slug, jobIds }: DeletionNote): Promise<void> {
    const note = {
      id,
      slug,
      ...(jobIds?.length ? { jobIds } : {}),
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
    const note = this.active.get(id);
    if (!note) return;
    note.removed = true;
    await this.put(note);
  }

  /**
   * Delete was refused: it removed nothing, so nothing may follow from it. The
   * note stays only when another process did remove this Project.
   */
  async abandon(id: string): Promise<void> {
    try {
      await this.change((notes) =>
        notes.filter((note) => note.id !== id || note.removed || note.erase),
      );
    } finally {
      this.active.delete(id);
    }
  }

  /** After Delete with its Project, whether it worked or not; at start, all. */
  async finish(only?: string): Promise<void> {
    if (only !== undefined) {
      const note = this.active.get(only);
      if (!note) return;
      try {
        await this.finishOne(note, false);
      } finally {
        this.active.delete(only);
      }
      return;
    }
    for (const note of this.notes.read())
      if (!this.active.has(note.id)) await this.finishOne(note, true);
  }

  private async finishOne(note: StoredNote, starting: boolean): Promise<void> {
    const { steps, atNextStart = [], report } = this.work;
    if (!note.erase) {
      try {
        const living = await livingProjects(this.homeDir);
        if ([...living.values()].includes(note.id))
          return await this.settle(note);
        if (!note.removed) await this.assertReallyGone(note, living);
      } catch (error) {
        report('A deleted Project could not be checked', { error });
        return;
      }
      if (!(await this.run(steps, note))) {
        // Written again: another process may have dropped it meanwhile.
        await this.put(note);
        return this.retryLater(note.id);
      }
      this.retries.delete(note.id);
    }
    if (atNextStart.length && !starting)
      return await this.put({ ...note, erase: true });
    if (await this.run(atNextStart, note)) await this.settle(note);
    else if (!note.erase) await this.put({ ...note, erase: true });
  }

  /** Something was in use, such as a browser that wouldn't end. */
  private retryLater(id: string): void {
    const tried = this.retries.get(id) ?? 0;
    const delay = RETRY_AFTER_MS[Math.min(tried, RETRY_AFTER_MS.length - 1)];
    this.retries.set(id, tried + 1);
    setTimeout(() => {
      void (async () => {
        const note = this.notes.read().find((stored) => stored.id === id);
        if (note && !note.erase && !this.active.has(id))
          await this.finishOne(note, false);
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

  private settle({ id }: DeletionNote): Promise<void> {
    return this.change((notes) => notes.filter((note) => note.id !== id));
  }

  private async run(
    steps: readonly DeletionStep[],
    note: DeletionNote,
  ): Promise<boolean> {
    let complete = true;
    for (const step of steps) {
      if (step.afterAll && !complete) continue;
      try {
        if ((await step.run(note)) === false) complete = false;
      } catch (error) {
        complete = false;
        this.work.report('Part of a deleted Project is still stored', {
          step: step.name,
          error,
        });
      }
    }
    return complete;
  }

  private async change(
    edit: (notes: StoredNote[]) => StoredNote[],
  ): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const release = await acquireFileMutationLockAsync(`${this.path}.mutation`);
    try {
      this.notes.write(edit(this.notes.read()));
    } finally {
      await release();
    }
  }
}
