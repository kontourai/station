/**
 * What a first snapshot of a folder would hold and leave out. It writes only
 * in a temporary folder of its own, and starts nothing the folder names.
 */
import { createHash } from 'node:crypto';
import { constants, existsSync, realpathSync, type Stats } from 'node:fs';
import { access, lstat, mkdir, open, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import type { TrackChangesRefusal } from '@kontourai/station-contracts/track-changes';
import { mapWithConcurrency } from '../../../utils/bounded-async.js';
import { isCanonicalPathWithin } from '../../../utils/path-containment.js';
import { MAX_EXCLUDE_BYTES } from '../git-read-repository.js';
import { closedFolders } from '../workspace-diff-service.js';
import {
  cleanGit,
  type Git,
  initHistory,
  names,
  type PersonSettings,
} from './clean-git.js';
import {
  BUILDING,
  holdsSecret,
  LARGE_FILE_BYTES,
  MADE_AGAIN,
  OTHER_SYSTEMS,
  OWN_FOLDERS,
  oftenSecret,
  ruleFor,
} from './stays-out.js';

const MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Contents are looked at only at the beginning, and only of small files. */
const LOOK_INTO_BYTES = 256 * 1024;
const BEGINNING_BYTES = 16 * 1024;
const HEADER = '# Left out when Station started tracking changes here.';

export class Refused extends Error {
  constructor(
    readonly reason: TrackChangesRefusal,
    readonly about: { path?: string; found?: number; limit?: number } = {},
  ) {
    super(reason);
    this.name = 'Refused';
  }
}

export interface Look {
  /** Exactly what a press saves, and as what. */
  files: ReadonlyMap<string, 'file' | 'link'>;
  /** Everything that stays out, for the person to read. */
  leavesOut: string[];
  /** The history's own ignore rules. */
  rules: string;
  /** Another folder, or other files in it or left out: another number. */
  fingerprint: string;
}

function canonical(path: string | undefined): string | undefined {
  try {
    return path && realpathSync.native(path);
  } catch {
    return undefined;
  }
}

const SYSTEM_FOLDERS =
  process.platform === 'win32'
    ? [
        process.env.SystemRoot,
        process.env.ProgramFiles,
        process.env.ProgramData,
      ]
    : ['/bin', '/etc', '/usr', '/System', '/Library', '/Applications'];

/** Where disks and shares appear: `/Volumes/Backup`, `/media/kim/Backup`. */
const DISK = /^\/(?:Volumes|mnt)\/[^/]+$|^\/(?:run\/)?media(?:\/[^/]+){1,2}$/;

/** A disk or share that appears here; in a container that can be a Project. */
async function isMounted(folder: string): Promise<boolean> {
  if (process.platform === 'win32') return false;
  if (['/.dockerenv', '/run/.containerenv'].some((mark) => existsSync(mark)))
    return false;
  return (await lstat(folder)).dev !== (await lstat(dirname(folder))).dev;
}

export async function assertPlace(
  folder: string,
  stationHome: string,
): Promise<void> {
  const home = canonical(homedir());
  if (
    folder === parse(folder).root ||
    DISK.test(folder) ||
    (home && isCanonicalPathWithin(folder, home)) ||
    SYSTEM_FOLDERS.some((path) => {
      const system = canonical(path);
      return system !== undefined && isCanonicalPathWithin(system, folder);
    }) ||
    (await isMounted(folder))
  )
    throw new Refused('not-a-project-folder');
  const own = canonical(stationHome);
  if (
    own &&
    (isCanonicalPathWithin(own, folder) || isCanonicalPathWithin(folder, own))
  )
    throw new Refused('station-folder');
  for (let at = folder; ; at = dirname(at)) {
    for (const name of OTHER_SYSTEMS)
      if (existsSync(join(at, name)))
        throw new Refused('other-version-control');
    if (dirname(at) === at) return;
  }
}

/** Repositories and other systems inside, by the names git lists. */
function assertNothingInside(
  folder: string,
  files: readonly string[],
  ignored: readonly string[],
): void {
  for (const path of files) {
    const at = path.slice(0, path.lastIndexOf('/') + 1);
    // Git doesn't look into a repository, and lists it as a folder.
    if (path === at) throw new Refused('repositories-inside', { path });
    // Git's own files right in the folder: a repository without a checkout.
    if (
      path === `${at}HEAD` &&
      ['objects', 'refs'].every((name) => existsSync(join(folder, at, name)))
    )
      throw new Refused('repositories-inside', { path: at });
  }
  // Jujutsu has git ignore its folder.
  for (const path of [...files, ...ignored]) {
    const parts = path.split('/');
    const at = parts.findIndex((name) => OTHER_SYSTEMS.has(name));
    if (at >= 0)
      throw new Refused('other-version-control', {
        path: parts.slice(0, at).join('/'),
      });
  }
}

/** The files and folders git leaves out here, by whoever's rule. */
async function ignoredIn(git: Git): Promise<string[]> {
  const ignored = names(
    await git([
      'ls-files',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '-z',
    ]),
  );
  // Git names a folder and what is in it when nothing else is in it.
  return ignored.filter(
    (path, at) => !(path.endsWith('/') && ignored[at + 1]?.startsWith(path)),
  );
}

/** Git would run a tool on some files, or save them as something else. */
async function assertPlainFiles(git: Git, files: string[]): Promise<void> {
  if (files.length === 0) return;
  const said = (
    await git(
      [
        'check-attr',
        '-z',
        '--stdin',
        'filter',
        'working-tree-encoding',
        'ident',
      ],
      `${files.join('\0')}\0`,
    )
  ).split('\0');
  for (let at = 0; at + 2 < said.length; at += 3)
    if (!['unspecified', 'unset'].includes(said[at + 2] as string))
      throw new Refused('needs-other-tools', { path: said[at] });
}

async function beginningOf(at: string): Promise<Buffer> {
  const file = await open(at, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const bytes = Buffer.alloc(BEGINNING_BYTES);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

const kindOf = (stat: Stats) =>
  stat.isSymbolicLink() ? 'link' : stat.isFile() ? 'file' : 'other';

export async function lookAt(
  folder: string,
  scratch: string,
  person: PersonSettings,
  maxFiles: number,
): Promise<Look> {
  // Ignore rules can only be read by git, in a repository: a throwaway one.
  await initHistory(scratch, scratch);
  const gitDir = join(scratch, '.git');
  await mkdir(join(gitDir, 'info'), { recursive: true });
  const known = [HEADER, ...OWN_FOLDERS, ...MADE_AGAIN];
  await writeFile(join(gitDir, 'info', 'exclude'), `${known.join('\n')}\n`);
  const git = cleanGit(folder, gitDir, scratch, person.excludesFile);
  let closed: string | undefined;
  const found = names(
    await git(
      ['ls-files', '--others', '--exclude-standard', '-z'],
      undefined,
      (said) => {
        closed = closedFolders(said)[0];
      },
    ),
  );
  const ignored = await ignoredIn(git);
  assertNothingInside(folder, found, ignored);
  if (closed !== undefined) throw new Refused('unreadable', { path: closed });
  if (found.length > maxFiles)
    throw new Refused('too-many-files', {
      found: found.length,
      limit: maxFiles,
    });
  const held: string[] = [];
  const kinds = new Map<string, 'file' | 'link'>();
  let bytes = 0;
  await mapWithConcurrency(found, 64, async (path) => {
    if (oftenSecret(path)) {
      held.push(path);
      return;
    }
    const at = join(folder, path);
    const stat = await lstat(at).catch(() => null);
    if (!stat) return;
    const kind = kindOf(stat);
    if (kind === 'other') return;
    if (kind === 'file') {
      if (stat.size > LARGE_FILE_BYTES) {
        held.push(path);
        return;
      }
      await access(at, constants.R_OK).catch(() => {
        throw new Refused('unreadable', { path });
      });
      if (
        stat.size <= LOOK_INTO_BYTES &&
        holdsSecret(path, (await beginningOf(at)).toString('latin1'))
      ) {
        held.push(path);
        return;
      }
      bytes += stat.size;
    }
    kinds.set(path, kind);
  });
  if (bytes > MAX_BYTES) throw new Refused('too-large');
  const files = [...kinds].sort(([a], [b]) => (a < b ? -1 : 1));
  await assertPlainFiles(
    git,
    files.map(([path]) => path),
  );
  held.sort();
  const rules = `${[...known, ...held.flatMap(ruleFor)].join('\n')}\n`;
  // The Changes view reads no more of them than that.
  if (Buffer.byteLength(rules) > MAX_EXCLUDE_BYTES)
    throw new Refused('too-many-left-out', { found: held.length });
  const leavesOut = [
    ...held,
    ...ignored.filter((path) => !BUILDING.test(path.slice(0, -1))),
  ];
  const { dev, ino } = await lstat(folder);
  return {
    files: new Map(files),
    leavesOut,
    rules,
    fingerprint: createHash('sha256')
      .update(JSON.stringify([folder, dev, ino, files, leavesOut]))
      .digest('hex'),
  };
}
