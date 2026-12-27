/**
 * Where Station makes the folders of Projects: visible ones, that people find
 * without Station, and outside Station's own data. No confined agent may work
 * in there, so a Project whose folder lay in it could not be used with one.
 */
import { existsSync, lstatSync, statSync } from 'node:fs';
import {
  access,
  constants,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rmdir,
  stat,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { NewProjectFolder } from '@kontourai/station-contracts/project';
import {
  resolveStationRoot,
  runtimeInstancePath,
} from '@kontourai/station-shared/runtime-path-resolver';
import { withinDeadline } from '../../utils/bounded-async.js';
import {
  canonicalPathThroughExistingAncestor,
  canonicalPathThroughExistingAncestorAsync,
  isCanonicalPathWithin,
} from '../../utils/path-containment.js';
import { expandTilde, resolveHomeDir, shortenHome } from '../../utils/paths.js';
import { JsonFileStore } from '../infra/json-store.js';

/** One folder there for the separate copies of all Projects. */
export const COPIES_FOLDER = 'copies';
const NAME_MAX = 60;
const NUMBERS_MAX = 1000;
/** A place that doesn't answer in this time can't be used. */
const LOOK_MS = 2000;
/** Names Windows keeps for devices, with or without an ending. */
const DEVICE_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;

type PlaceProblem = NonNullable<NewProjectFolder['problem']>;

/** What a person reads when no folder can be made there. Names no path. */
export const PLACE_PROBLEMS: Readonly<Record<PlaceProblem, string>> = {
  'missing-parent': 'That folder isn’t there.',
  'not-writable': 'Station can’t write there. Choose another folder.',
  'inside-station':
    'That is where Station keeps its own data. Choose another folder.',
};

/** The person chose a place where no folder can be made. */
export class ProjectPlaceError extends Error {
  constructor(readonly problem: PlaceProblem) {
    super(PLACE_PROBLEMS[problem]);
    this.name = 'ProjectPlaceError';
  }
}

/** "Harbor map" → `harbor-map`. Letters of every language stay. */
export function projectFolderName(projectName: string): string {
  const name = Array.from(
    projectName
      .normalize('NFC')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-'),
  )
    .slice(0, NAME_MAX)
    .join('')
    .replace(/^-+|-+$/g, '');
  if (!name) return 'project';
  return DEVICE_NAME.test(name) ? `${name}-project` : name;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** What is there, or nothing; a place that can't be looked at counts as there. */
function there(path: string): 'folder' | 'other' | undefined {
  try {
    return statSync(path).isDirectory() ? 'folder' : 'other';
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? undefined : 'other';
  }
}

/** A repository's own top folder. Only looked at, Git isn't run. */
function isRepository(path: string): boolean {
  try {
    lstatSync(join(path, '.git'));
    return true;
  } catch {
    return false;
  }
}

/** A volume that is mounted there; what lies beside it isn't kept with it. */
function isMountPoint(path: string): boolean {
  try {
    return statSync(path).dev !== statSync(dirname(path)).dev;
  } catch {
    return false;
  }
}

/**
 * The Station of this computer uses `~/Station`. One with a data folder of its
 * own (a container, a test, a second one) keeps its Projects beside that folder
 * instead, so it never writes into the first one's.
 */
export function stationProjectsFolder(
  homeDir: string,
  env: NodeJS.ProcessEnv = process.env,
  user: string = homedir(),
): string {
  const home = resolve(homeDir);
  // Station's own image: only its data volume outlives the container, and the
  // volume can lie on the image's disk, where it doesn't look like one.
  if (env.STATION_IMAGE_SHA !== undefined) return join(home, 'workspaces');
  const named = resolveStationRoot({ ...env, STATION_HOME: home });
  // `STATION_ROOT` can name the first Station's while this data lies elsewhere.
  const root = isCanonicalPathWithin(
    canonicalPathThroughExistingAncestor(named),
    canonicalPathThroughExistingAncestor(home),
  )
    ? named
    : home;
  if (root !== resolve(join(user, '.station')))
    return isMountPoint(root) ? join(home, 'workspaces') : `${root}-projects`;
  const main =
    home === root ||
    (['stable', 'nightly'] as const).some(
      (channel) =>
        runtimeInstancePath(channel, { env: { STATION_ROOT: root } }) === home,
    );
  const suffix = main ? '' : `-${basename(home)}`;
  // Somebody's own: on a Mac `~/station` is the same folder.
  const first = join(user, `Station${suffix}`);
  return there(first) !== 'other' && !isRepository(first)
    ? first
    : join(user, `station-projects${suffix}`);
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    // A name that can't be looked at isn't free.
    return errorCode(error) !== 'ENOENT';
  }
}

/** The names there, in one spelling: many disks don't tell case apart. */
async function namesIn(parent: string): Promise<Set<string>> {
  try {
    return new Set(
      (await readdir(parent)).map((name) =>
        name.normalize('NFC').toLowerCase(),
      ),
    );
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return new Set();
    throw error;
  }
}

function* candidates(name: string): Generator<string> {
  yield name;
  for (let number = 2; number <= NUMBERS_MAX; number += 1)
    yield `${name}-${number}`;
}

/**
 * Makes `folder`. What lies in Station's own folder is for its owner alone, as
 * it was in Station's data; a folder that is there keeps its rights, and one
 * elsewhere gets the usual ones.
 */
async function makeFolder(folder: string, own: string | undefined) {
  const closed =
    own !== undefined &&
    isCanonicalPathWithin(
      canonicalPathThroughExistingAncestor(own),
      canonicalPathThroughExistingAncestor(folder),
    );
  await mkdir(folder, { recursive: true, ...(closed ? { mode: 0o700 } : {}) });
}

export class ProjectPlaces {
  /**
   * `inUse`: the folders of Projects that exist. One whose folder is away for
   * the moment still has its name.
   */
  constructor(
    private readonly homeDir: string,
    private readonly inUse: () => readonly { workingDirectory?: string }[],
    private readonly own: () => string = () => stationProjectsFolder(homeDir),
  ) {}

  /** Beside the saved creation requests, whose own folders are named by UUID. */
  private get last() {
    return new JsonFileStore<{ parent?: unknown } | null>(
      join(this.homeDir, 'project-creation-requests', 'last-place.json'),
      null,
      { durableAtomicWrite: true, maxReadBytes: 8192 },
    );
  }

  /** The next Project starts out there. Station's own folder is no choice. */
  remember(chosen: string): void {
    const parent = resolve(expandTilde(chosen));
    this.last.write(parent === this.own() ? null : { parent });
  }

  /** A place that doesn't answer isn't there for us. */
  private problem(
    parent: string,
  ): Promise<NewProjectFolder['problem'] | undefined> {
    return withinDeadline(
      this.look(parent),
      LOOK_MS,
      () => 'missing-parent' as const,
    );
  }

  private async look(
    parent: string,
  ): Promise<NewProjectFolder['problem'] | undefined> {
    // Station's own folder is made with the first Project.
    if (parent === this.own()) {
      if (!(await exists(parent))) return undefined;
    } else {
      const [target, ...closed] = await Promise.all(
        [
          parent,
          resolveStationRoot({ ...process.env, STATION_HOME: this.homeDir }),
          this.homeDir,
        ].map((path) =>
          canonicalPathThroughExistingAncestorAsync(
            path,
            { lstat, realpath },
            AbortSignal.timeout(LOOK_MS),
          ),
        ),
      );
      if (closed.some((path) => isCanonicalPathWithin(path, target)))
        return 'inside-station';
    }
    if (!(await isDirectory(parent))) return 'missing-parent';
    return access(parent, constants.W_OK | constants.X_OK).then(
      () => undefined,
      () => 'not-writable' as const,
    );
  }

  /** Where the next folder is made, and why it can't be. */
  private async parent(
    chosen?: string,
  ): Promise<{ parent: string; problem?: NewProjectFolder['problem'] }> {
    if (chosen?.trim()) {
      const typed = expandTilde(chosen.trim());
      if (!isAbsolute(typed))
        return { parent: typed, problem: 'missing-parent' };
      const parent = resolve(typed);
      const problem = await this.problem(parent);
      return { parent, ...(problem ? { problem } : {}) };
    }
    // Asked for by leaving the field empty.
    if (chosen !== undefined) return { parent: this.own() };
    const saved = this.last.read()?.parent;
    if (
      typeof saved === 'string' &&
      isAbsolute(saved) &&
      !(await this.problem(saved))
    )
      return { parent: saved };
    return { parent: this.own() };
  }

  private async free(parent: string) {
    const names = await namesIn(parent);
    const used = new Set(
      this.inUse().flatMap(({ workingDirectory }) =>
        workingDirectory
          ? [resolve(expandTilde(workingDirectory)).toLowerCase()]
          : [],
      ),
    );
    const own = parent === this.own();
    return (candidate: string) =>
      !names.has(candidate) &&
      !(own && candidate === COPIES_FOLDER) &&
      !used.has(join(parent, candidate).toLowerCase());
  }

  /** What a person is told before anything is made. */
  async propose(input: {
    name?: string;
    parent?: string;
  }): Promise<NewProjectFolder> {
    const { parent, problem } = await this.parent(input.parent);
    const name = input.name?.trim() ? projectFolderName(input.name) : undefined;
    const at = (folder?: string) =>
      shortenHome(folder ? join(parent, folder) : parent);
    const usual =
      parent === this.own() ? {} : { usual: shortenHome(this.own()) };
    if (problem || !name)
      return {
        parent: at(),
        folder: at(name),
        ...usual,
        ...(problem && { problem }),
      };
    const isFree = await this.free(parent);
    const folder = [...candidates(name)].find(isFree) ?? name;
    return {
      parent: at(),
      folder: at(folder),
      ...usual,
      // Only what can be used instead: a folder that is really there.
      ...(folder !== name && (await isDirectory(join(parent, name)))
        ? { taken: name }
        : {}),
    };
  }

  /** The place for a folder, there and writable. Refuses with the reason. */
  async prepareParent(chosen?: string): Promise<string> {
    const { parent, problem } = await this.parent(chosen);
    if (problem) throw new ProjectPlaceError(problem);
    try {
      await makeFolder(parent, this.own());
    } catch {
      throw new ProjectPlaceError('not-writable');
    }
    return parent;
  }

  /**
   * Makes the first free folder for `name`; two that ask at once get two. Tells
   * the name before it makes it, for a caller that has to find it again.
   */
  async claim(
    input: { name: string; parent?: string },
    announce: (folder: string) => void = () => {},
  ): Promise<string> {
    const parent = await this.prepareParent(input.parent);
    const name = projectFolderName(input.name);
    const isFree = await this.free(parent);
    for (const candidate of candidates(name)) {
      if (!isFree(candidate)) continue;
      const folder = join(parent, candidate);
      announce(folder);
      try {
        await mkdir(folder);
        return folder;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST')
          throw new ProjectPlaceError('not-writable');
      }
    }
    throw new ProjectPlaceError('not-writable');
  }

  /**
   * Gives a finished folder its place under the first free name. Nothing is
   * replaced: the name is claimed by an empty folder first, which only that
   * rename can take, or on Windows by the rename itself. Tells the name before
   * the move, for a caller that has to find the folder again.
   */
  async moveIn(
    finished: string,
    projectName: string,
    announce: (folder: string) => void = () => {},
  ): Promise<string> {
    const parent = dirname(finished);
    const name = projectFolderName(projectName);
    const isFree = await this.free(parent);
    const windows = process.platform === 'win32';
    for (const candidate of candidates(name)) {
      if (!isFree(candidate)) continue;
      const folder = join(parent, candidate);
      try {
        if (!windows) await mkdir(folder);
        else if (await exists(folder)) continue;
      } catch (error) {
        if (errorCode(error) === 'EEXIST') continue;
        throw error;
      }
      try {
        announce(folder);
        await rename(finished, folder);
        return folder;
      } catch (error) {
        // Somebody put something in it, or on Windows took the name.
        const taken = await exists(folder);
        if (!windows) await rmdir(folder).catch(() => {});
        if (!taken || !(await exists(finished))) throw error;
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(errorCode(error) ?? ''))
          throw error;
      }
    }
    throw new ProjectPlaceError('not-writable');
  }
}

/** Makes the folder for separate copies, by the same rule. */
export async function makeCopiesFolder(folder: string): Promise<void> {
  let own: string | undefined;
  try {
    own = stationProjectsFolder(resolveHomeDir());
  } catch {
    // Without a data folder of its own nothing lies in Station's.
  }
  await makeFolder(folder, own);
}

/**
 * Where a repository's separate copies go. In Station's own folder all share
 * one, so that every Project is one folder there; elsewhere they stay in a
 * folder beside the repository.
 */
export function copiesFolderOf(repoRoot: string): string {
  const parent = dirname(repoRoot);
  let own: string[] = [];
  try {
    const folder = stationProjectsFolder(resolveHomeDir());
    // A repository's top comes from Git, with links resolved.
    own = [folder, canonicalPathThroughExistingAncestor(folder)];
  } catch {
    // Without a data folder of its own nothing lies in Station's.
  }
  const beside = join(parent, `${basename(repoRoot)}-worktrees`);
  // A repository that had copies before they shared a folder keeps its own:
  // a Task finds its copy again by this path.
  return own.includes(parent) && !existsSync(beside)
    ? join(parent, COPIES_FOLDER, basename(repoRoot))
    : beside;
}
