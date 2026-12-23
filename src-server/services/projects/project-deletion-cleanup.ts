import { lstat, mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { isSafePathSegment } from '../../knowledge-index/path-safety.js';
import { JsonFileStore } from '../infra/json-store.js';

/** A Project whose deletion began. */
export interface DeletionNote {
  id: string;
  slug: string;
  /** Its schedules. Their history names only the job, not the Project. */
  jobIds?: string[];
}

/** `erase`: every step is complete, and only what waits for a start is left. */
type StoredNote = DeletionNote & { erase?: true };

/**
 * Something of a Project that is stored outside its folder. It runs once the
 * folder is gone, and again until it doesn't answer `false` or throw.
 */
export interface DeletionStep {
  name: string;
  /** Only once every step before it is complete. */
  afterAll?: boolean;
  run(project: DeletionNote): unknown | Promise<unknown>;
}

/**
 * Finishes what Delete began. Delete writes a note before it removes anything,
 * and the note goes once every step is complete. Whether a Project was deleted
 * is therefore written down and never guessed from a Project that can't be
 * found: what these steps remove can't be brought back.
 */
export class ProjectDeletionCleanup {
  private readonly path: string;
  private readonly notes: JsonFileStore<StoredNote[]>;
  /** Being deleted right now: only their own `finish` may settle these. */
  private readonly active = new Set<string>();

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
    await this.change((notes) => [
      ...notes.filter((note) => note.id !== id),
      { id, slug, ...(jobIds?.length ? { jobIds } : {}) },
    ]);
    this.active.add(id);
  }

  /** After Delete with its Project, whether it worked or not; at start, all. */
  async finish(only?: string): Promise<void> {
    if (only !== undefined) this.active.delete(only);
    const starting = only === undefined;
    const { steps, atNextStart = [], report } = this.work;
    for (const { erase, ...note } of this.notes.read()) {
      if (starting ? this.active.has(note.id) : note.id !== only) continue;
      if (erase) {
        if (starting && (await this.run(atNextStart, note)))
          await this.settle(note);
        continue;
      }
      let state: 'there' | 'gone';
      try {
        state = await this.stateOf(note);
      } catch (error) {
        report('A deleted Project could not be checked', { error });
        continue;
      }
      if (state === 'there') {
        await this.settle(note);
        continue;
      }
      if (!(await this.run(steps, note))) continue;
      if (
        atNextStart.length &&
        !(starting && (await this.run(atNextStart, note)))
      )
        await this.change((notes) =>
          notes.map((stored) =>
            stored.id === note.id ? { ...note, erase: true } : stored,
          ),
        );
      else await this.settle(note);
    }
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

  /** Throws when it can't be told, so the note stays for the next time. */
  private async stateOf({ id, slug }: DeletionNote): Promise<'there' | 'gone'> {
    if (!isSafePathSegment(slug)) throw new Error('Invalid Project name');
    const projects = join(this.homeDir, 'projects');
    await readdir(projects);
    try {
      await lstat(join(projects, slug));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'gone';
      throw error;
    }
    // Another Project may use the name by now.
    const record = JSON.parse(
      await readFile(join(projects, slug, 'project.json'), 'utf8'),
    );
    if (typeof record?.id !== 'string') throw new Error('Unreadable Project');
    return record.id === id ? 'there' : 'gone';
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
