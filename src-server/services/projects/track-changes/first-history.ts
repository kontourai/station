/**
 * The first history of a folder, from nothing to in place.
 *
 * It is made completely in a new folder of its owner alone, beside the files:
 * the snapshot, its list, its rules. Only then does it become `.git`, in one
 * step that fails when something is there. Until that step the folder has no
 * history, and after it Station writes nothing into it. A record in Station's
 * home names what a hard stop could leave behind, so that and nothing else is
 * cleared later; and it says which history is Station's own, for the undo.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { TRACK_CHANGES_START } from '@kontourai/station-contracts/track-changes';
import { verifyWindowsPrivateTree } from '@kontourai/station-shared/windows-file-security';
import { checkRepositoryConfig } from '../git-repository-config.js';
import { cleanGit, initHistory, names } from './clean-git.js';
import type { Look } from './look.js';
import { BUILDING } from './stays-out.js';

const windows = process.platform === 'win32';

/** The folder isn't as it was when the person looked at it. */
export class Changed extends Error {}
/** Only the owner may read a history, and this disk can't promise that. */
export class NotPrivate extends Error {}
/** Somebody made a history here in the meantime: that one counts. */
export class AlreadyThere extends Error {}

interface Made {
  /** The `.git` folder itself: another one in its place is not Station's. */
  dev: number;
  ino: number;
  commit: string;
  branch: string;
  leavesOut: string[];
}
interface FolderRecord {
  folder: string;
  /** Where a history is being made, until it is in place. */
  building?: string;
  /** An empty `.git` may be Station's: it was about to put its own there. */
  placing?: true;
  made?: Made;
}

const recordOf = (stationHome: string, folder: string) =>
  join(
    stationHome,
    'track-changes',
    `${createHash('sha256').update(folder).digest('hex')}.json`,
  );

async function readRecord(
  stationHome: string,
  folder: string,
): Promise<FolderRecord | null> {
  try {
    const record = JSON.parse(
      await readFile(recordOf(stationHome, folder), 'utf8'),
    ) as FolderRecord;
    return record.folder === folder ? record : null;
  } catch {
    return null;
  }
}

async function writeRecord(
  stationHome: string,
  record: FolderRecord,
): Promise<void> {
  const at = recordOf(stationHome, record.folder);
  await mkdir(join(stationHome, 'track-changes'), {
    recursive: true,
    mode: 0o700,
  });
  const next = `${at}.${randomUUID().slice(0, 8)}`;
  await writeFile(next, JSON.stringify(record), { mode: 0o600 });
  await rename(next, at);
}

const statOf = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
const isEmpty = async (path: string) => (await readdir(path)).length === 0;

/**
 * Whether the folder has something called `.git`: a folder, a file or a link.
 * Station's own empty one, left by a hard stop in its last step, is none.
 */
export async function hasHistory(
  stationHome: string,
  folder: string,
): Promise<boolean> {
  const at = join(folder, '.git');
  const stat = await statOf(at);
  if (!stat) return false;
  return !(
    stat.isDirectory() &&
    (await readRecord(stationHome, folder))?.placing &&
    (await isEmpty(at))
  );
}

/** Clears what an earlier start of this Station left, by its exact name. */
async function clearLeftover(
  stationHome: string,
  folder: string,
): Promise<void> {
  const record = await readRecord(stationHome, folder);
  if (record?.building && BUILDING.test(record.building)) {
    const at = join(folder, record.building);
    if ((await statOf(at))?.isDirectory())
      await rm(at, { recursive: true, force: true, maxRetries: 5 });
  }
  // `rmdir` takes only an empty one.
  if (record?.placing) await rmdir(join(folder, '.git')).catch(() => undefined);
}

/** A new folder that only its owner may enter, from its first moment. */
async function makePrivate(at: string): Promise<void> {
  if (windows) {
    try {
      verifyWindowsPrivateTree(at, true);
    } catch (error) {
      throw new NotPrivate((error as Error).message);
    }
    return;
  }
  await mkdir(at, { mode: 0o700 });
  await chmod(at, 0o700);
  await assertPrivate(at);
}

async function assertPrivate(at: string): Promise<void> {
  const stat = await lstat(at);
  if (
    !stat.isDirectory() ||
    (stat.mode & 0o077) !== 0 ||
    stat.uid !== process.getuid?.()
  )
    throw new NotPrivate('others may read it');
}

/** The snapshot holds the listed files, each as what it was, and no other. */
function assertSaved(listed: Look['files'], answer: string): void {
  const saved = names(answer);
  if (
    saved.length !== listed.size ||
    saved.some((entry) => {
      const kind = entry.startsWith('100')
        ? 'file'
        : entry.startsWith('120')
          ? 'link'
          : 'other';
      return listed.get(entry.slice(entry.indexOf('\t') + 1)) !== kind;
    })
  )
    throw new Changed('the snapshot is not the list');
}

export interface FirstHistory {
  folder: string;
  stationHome: string;
  /** A temporary folder of Station's own. */
  scratch: string;
  look: Look;
  branch: string;
  /** Asked again just before the history gets its place. */
  assertAllowed: () => Promise<void>;
  step: (name: string) => Promise<void>;
}

export async function makeFirstHistory({
  folder,
  stationHome,
  scratch,
  look,
  branch,
  assertAllowed,
  step,
}: FirstHistory): Promise<void> {
  await clearLeftover(stationHome, folder);
  const building = `.station-history-new-${randomUUID().slice(0, 8)}`;
  const room = join(folder, building);
  const gitDir = join(room, '.git');
  const place = join(folder, '.git');
  await writeRecord(stationHome, { folder, building });
  let taken = false;
  try {
    await step('room');
    await makePrivate(room);
    await makePrivate(gitDir);
    await step('init');
    await initHistory(room, scratch, branch);
    await step('initialized');
    await mkdir(join(gitDir, 'info'), { recursive: true });
    await writeFile(join(gitDir, 'info', 'exclude'), look.rules);
    const git = cleanGit(folder, gitDir, scratch);
    await step('add');
    if (look.files.size > 0) {
      const paths = join(scratch, 'paths');
      await writeFile(paths, [...look.files.keys()].join('\0'));
      await git([
        'add',
        `--pathspec-from-file=${paths}`,
        '--pathspec-file-nul',
      ]).catch(async (error) => {
        for (const path of look.files.keys())
          if (!(await statOf(join(folder, path)))) throw new Changed(path);
        throw error;
      });
    }
    await step('indexed');
    assertSaved(look.files, await git(['ls-files', '--stage', '-z']));
    await step('commit');
    const tree = (await git(['write-tree'])).trim();
    const commit = (
      await git(['commit-tree', tree, '-m', TRACK_CHANGES_START.message])
    ).trim();
    await step('commit-object');
    await git(
      ['update-ref', '--stdin'],
      `create refs/heads/${branch} ${commit}\n`,
    );
    await step('place');
    await assertAllowed();
    const { dev, ino } = await lstat(gitDir);
    const made = { dev, ino, commit, branch, leavesOut: look.leavesOut };
    await writeRecord(stationHome, { folder, building, placing: true, made });
    await putInPlace(gitDir, place, step, () => {
      taken = true;
    });
  } catch (error) {
    // Nothing has happened: Station's own things go, and only those.
    if (taken) await rmdir(place).catch(() => undefined);
    await rm(room, { recursive: true, force: true, maxRetries: 5 });
    await rm(recordOf(stationHome, folder), { force: true });
    throw error;
  }
  await finishPlacing(stationHome, folder);
}

/** The history is in place: the room it was made in goes, and is forgotten. */
export async function finishPlacing(
  stationHome: string,
  folder: string,
): Promise<void> {
  const record = await readRecord(stationHome, folder);
  if (!record?.building || !record.made || !BUILDING.test(record.building))
    return;
  try {
    await rmdir(join(folder, record.building)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      },
    );
    await writeRecord(stationHome, { folder, made: record.made });
  } catch {
    // The next look tries again.
  }
}

/** In one step, and only where nothing is. */
async function putInPlace(
  gitDir: string,
  place: string,
  step: (name: string) => Promise<void>,
  taken: () => void,
): Promise<void> {
  if (windows) {
    // Windows never puts a folder over another. A virus scanner may hold a
    // new file for a moment.
    for (let attempt = 1; ; attempt += 1)
      try {
        if (await statOf(place)) throw new AlreadyThere();
        await step('take');
        await rename(gitDir, place);
        return;
      } catch (error) {
        if (error instanceof AlreadyThere || (await statOf(place)))
          throw new AlreadyThere();
        if (attempt === 20) throw error;
        await pause(100);
      }
  }
  // `mkdir` takes the place, or fails; then the finished folder goes over the
  // empty one, which the system refuses once anything is in it.
  await mkdir(place, { mode: 0o700 }).catch((error) => {
    throw error.code === 'EEXIST' ? new AlreadyThere() : error;
  });
  taken();
  await step('take');
  await rename(gitDir, place).catch((error) => {
    throw ['ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(error.code)
      ? new AlreadyThere()
      : error;
  });
}

/**
 * The history here when it is the one Station made and nothing has been saved
 * since, on any branch, in any stash or from anywhere else; null otherwise.
 */
export async function ownFirstHistory(
  stationHome: string,
  folder: string,
  scratch: string,
): Promise<Made | null> {
  const made = (await readRecord(stationHome, folder))?.made;
  const gitDir = join(folder, '.git');
  const stat = await statOf(gitDir);
  if (
    !made ||
    !stat?.isDirectory() ||
    stat.dev !== made.dev ||
    stat.ino !== made.ino
  )
    return null;
  const config = await checkRepositoryConfig(folder, 'write', [
    `--git-dir=${gitDir}`,
    `--work-tree=${folder}`,
  ]);
  if (!config.ok || (await statOf(join(gitDir, 'worktrees')))) return null;
  const git = cleanGit(folder, gitDir, scratch);
  const refused = () => '';
  const [refs, head, commits, remotes, staged] = await Promise.all([
    git(['for-each-ref', '--format=%(refname) %(objectname)']).catch(refused),
    git(['symbolic-ref', '--quiet', 'HEAD']).catch(refused),
    git(['rev-list', '--all', '--reflog', '--count']).catch(refused),
    git([
      'config',
      '--local',
      '--name-only',
      '--get-regexp',
      '^remote\\.',
    ]).then(
      () => 'some',
      (error: { code?: unknown }) => (error.code === 1 ? 'none' : 'unknown'),
    ),
    git(['diff-index', '--cached', '--quiet', made.commit]).then(
      () => 'none',
      () => 'some',
    ),
  ]);
  return refs === `refs/heads/${made.branch} ${made.commit}\n` &&
    head.trim() === `refs/heads/${made.branch}` &&
    commits.trim() === '1' &&
    remotes === 'none' &&
    staged === 'none'
    ? made
    : null;
}

/** Moves Station's own first history aside, under a dated name. Deletes nothing. */
export async function setAside(
  stationHome: string,
  folder: string,
): Promise<string> {
  const when = new Date().toISOString().slice(0, 19).replaceAll(':', '');
  const kept = `.station-history-${when}`;
  if (await statOf(join(folder, kept))) throw new Error('try again');
  await rename(join(folder, '.git'), join(folder, kept));
  await rm(recordOf(stationHome, folder), { force: true });
  return kept;
}
