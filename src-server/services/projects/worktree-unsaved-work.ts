import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { WorktreeUnsavedWork } from '@kontourai/station-contracts/workspace-isolation';
import {
  isCanonicalPathWithin,
  isMissingPathError,
} from '../../utils/path-containment.js';
import type { LiveRepository } from './git-read-repository.js';
import {
  exists,
  ignoredWork,
  isOwnFolder,
  MAX_FOLDERS_LOOK_MS,
  type NamedFiles,
} from './worktree-ignored-work.js';

/**
 * What only the folder of one separate copy (a Git worktree) has. Station
 * removes a folder without a person only when no file in it is unsaved, so
 * anything that can't be read throws: an unanswered question is never
 * "nothing there". Commits stay on their branch and cost next to nothing.
 */

type RunGit = (
  args: string[],
  options: { env: NodeJS.ProcessEnv; allowCodes?: number[]; input?: string },
) => Promise<{ stdout: string; code: number }>;

const MAX_NAMES = 50;
const MAX_REFLOG_BYTES = 16 * 1024 * 1024;
const NO_REPLACE = { GIT_NO_REPLACE_OBJECTS: '1' };

/**
 * A branch's own place among Station's references. Only a short sign of its
 * name is in it: with the name itself some would get longer than the branch's
 * own reference, and too long for Windows.
 */
const placeOf = (branch: string) =>
  createHash('sha256').update(branch).digest('hex').slice(0, 16);
/** Where Station keeps commits that aren't worth a branch in anybody's list. */
export const leftRefs = (branch: string): string =>
  `refs/station/left/${placeOf(branch)}`;
/** Which numbered branches of this one Station made: `<place>/<number>`. */
export const namedRefs = (branch: string): string =>
  `refs/station/named/${placeOf(branch)}`;

/**
 * Settings that would hide something from Git's own looks at a folder: a new
 * file, or a change that kept the file's size and time.
 */
export const SEE_EVERYTHING = [
  '-c',
  'status.showUntrackedFiles=all',
  // It finds new files by their folder's time, which can be set back.
  '-c',
  'core.untrackedCache=false',
  '-c',
  'core.trustctime=true',
  '-c',
  'core.checkStat=default',
];

/**
 * Where two build tools put the packages they download as Git repositories:
 * exactly there, beside the file that shows the tool made the place.
 */
const TOOL_CHECKOUTS = [
  { place: /^(.*\/)?\.build\/checkouts\/[^/]+\/$/s, beside: 'Package.swift' },
  { place: /^(.*\/)?_deps\/[^/]+-src\/$/s, beside: 'CMakeCache.txt' },
];

async function isToolCheckout(copy: string, folder: string): Promise<boolean> {
  for (const { place, beside } of TOOL_CHECKOUTS) {
    const found = place.exec(folder);
    if (!found) continue;
    const proof = await exists(join(copy, found[1] ?? '', beside));
    if (proof?.isFile()) return true;
  }
  return false;
}

/**
 * Git repositories somebody made inside the copy. Git says nothing about one
 * among installed packages, or in a folder that has a tracked file, so Station
 * looks into every folder itself. It runs no Git there and can't tell what is
 * only in one. A submodule's place is left out, because `movedSubmodules` and
 * its record speak for it. Two at a time leave the server's other reading room.
 */
async function repositoriesInside(
  copy: string,
  submodules: readonly string[],
): Promise<string[]> {
  const top = await realpath(copy);
  const found: string[] = [];
  const waiting = [''];
  const elsewhere = new Set(submodules.map((path) => `${path}/`));
  const until = performance.now() + MAX_FOLDERS_LOOK_MS;
  const look = async (folder: string) => {
    if (elsewhere.has(folder) || (await isToolCheckout(copy, folder))) return;
    const children = await readdir(join(copy, folder), { withFileTypes: true });
    // A folder, or the file a submodule or another worktree has.
    if (folder && children.some(({ name }) => name.toLowerCase() === '.git')) {
      found.push(folder);
      return;
    }
    for (const child of children)
      if (
        child.name.toLowerCase() !== '.git' &&
        (await isOwnFolder(join(top, folder, child.name), child))
      )
        waiting.push(`${folder}${child.name}/`);
  };
  while (waiting.length > 0) {
    await Promise.all(waiting.splice(-2).map(look));
    if (performance.now() > until)
      throw new Error('The folders could not be looked through in time.');
  }
  return found.sort();
}

/** `git status -z` entries as their two state letters and path. */
function* statusEntries(stdout: string): Generator<[string, string]> {
  const fields = stdout.split('\0').filter(Boolean);
  for (let at = 0; at < fields.length; at += 1) {
    const state = fields[at]!.slice(0, 2);
    yield [state, fields[at]!.slice(3)];
    // A renamed or copied file names where it came from in the next field.
    if (/[RC]/.test(state)) at += 1;
  }
}

/**
 * Names Git gave, which can be in another encoding than UTF-8. One that didn't
 * survive the reading stands for something else, so nothing is said about it.
 */
function namesIn(stdout: string, wanted = /./s): string[] {
  const names = stdout.split('\0').filter((name) => wanted.test(name));
  if (names.some((name) => name.includes('\uFFFD')))
    throw new Error('Git has a name here that is not in UTF-8.');
  return names;
}

/**
 * Changed files `git status` leaves out: the index can mark them
 * `assume-unchanged` or `skip-worktree`, and it trusts a file that kept its
 * size and time. A fresh index knows neither, so Git reads every file.
 * `thorough: false` only asks about the marked ones, which costs little.
 */
async function hiddenChanges(
  git: RunGit,
  worktree: LiveRepository,
  known: ReadonlySet<string>,
  thorough: boolean,
): Promise<string[]> {
  const repo = ['-C', worktree.top, ...worktree.repoArgs];
  const env = { ...worktree.env, ...NO_REPLACE };
  const listed = await git([...repo, 'ls-files', '-v', '-z'], { env });
  const marked = new Set<string>();
  const skipped = new Set<string>();
  for (const entry of listed.stdout.split('\0')) {
    if (/^(?:[a-z]|S)/.test(entry)) marked.add(entry.slice(2));
    if (/^S/i.test(entry)) skipped.add(entry.slice(2));
  }
  if (marked.size === 0 && !thorough) return [];
  const sparse =
    skipped.size > 0 &&
    (
      await git(
        [...repo, 'config', '--type=bool', '--get', 'core.sparseCheckout'],
        { env, allowCodes: [0, 1] },
      )
    ).stdout.trim() === 'true';
  const folder = await mkdtemp(join(tmpdir(), 'station-worktree-look-'));
  try {
    const fresh = { ...env, GIT_INDEX_FILE: join(folder, 'index') };
    await git([...repo, 'read-tree', 'HEAD'], { env: fresh });
    const looking = {
      ...fresh,
      ...(await withoutFilterPrograms(git, repo, env)),
    };
    const status = await git(
      [
        ...repo,
        'status',
        '--porcelain',
        '-z',
        '--no-renames',
        '--untracked-files=no',
      ],
      { env: looking },
    );
    const differing = new Map<string, string>();
    for (const [state, file] of statusEntries(status.stdout))
      differing.set(file, state);
    const gone: string[] = [];
    const candidates: string[] = [];
    for (const [file, state] of differing) {
      if (known.has(file)) continue;
      // A sparse checkout leaves its marked files out of the folder.
      if (!state.includes('D')) candidates.push(file);
      else if (!sparse || !skipped.has(file)) gone.push(file);
    }
    // Git reads any words in `$Id: … $` as none, and calls the file unchanged.
    const named = namesIn(listed.stdout).map((entry) => entry.slice(2));
    const attributes = (
      await git([...repo, 'check-attr', '--stdin', '-z', 'ident'], {
        env,
        input: named.map((file) => `${file}\0`).join(''),
      })
    ).stdout.split('\0');
    for (let at = 0; at + 2 < attributes.length; at += 3) {
      const file = attributes[at]!;
      if (attributes[at + 2] !== 'set') continue;
      if (known.has(file) || differing.has(file)) continue;
      if (await exists(join(worktree.top, file))) candidates.push(file);
    }
    const modes = new Set([...marked].filter((file) => differing.has(file)));
    return [
      ...gone,
      ...(await reallyDifferent(git, worktree, candidates, {
        modes,
        folder,
        looking,
      })),
    ];
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Environment that keeps every configured filter program out of a Git command.
 * No program can say that a file is saved: one can drop a part of it, keep it
 * where it goes with the folder, or read the very file it is asked about.
 */
async function withoutFilterPrograms(
  git: RunGit,
  repo: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  // Picked out here: Git's own search can pass over a name that isn't in UTF-8.
  const listed = await git(
    [...repo, 'config', '--null', '--name-only', '--list'],
    { env },
  );
  const drivers = new Set(
    namesIn(
      listed.stdout,
      /^filter\..*\.(?:clean|smudge|process|required)$/s,
    ).map((name) => name.slice(0, name.lastIndexOf('.'))),
  );
  // Through the environment, not `-c`: a name can have a `=` in it.
  const settings = [...drivers].flatMap((driver) => [
    [`${driver}.clean`, ''],
    [`${driver}.smudge`, ''],
    [`${driver}.process`, ''],
    [`${driver}.required`, 'false'],
  ]);
  const start = Number(env.GIT_CONFIG_COUNT) || 0;
  return Object.fromEntries([
    ['GIT_CONFIG_COUNT', String(start + settings.length)],
    ...settings.flatMap(([key, value], at) => [
      [`GIT_CONFIG_KEY_${start + at}`, key],
      [`GIT_CONFIG_VALUE_${start + at}`, value],
    ]),
  ]);
}

/**
 * Which of these files have something that is nowhere else. A file is saved
 * when its bytes are the ones in Git or in the LFS store, or the ones Git
 * itself writes when it checks the file out: line endings, encoding, `$Id$`.
 */
async function reallyDifferent(
  git: RunGit,
  worktree: LiveRepository,
  files: readonly string[],
  {
    modes,
    folder,
    looking,
  }: {
    /** Marked ones that differ: with the same bytes, their mode changed. */
    modes: ReadonlySet<string>;
    /** Station's own temporary folder. */
    folder: string;
    /** Git reads a fresh index of HEAD there, and runs no filter program. */
    looking: NodeJS.ProcessEnv;
  },
): Promise<string[]> {
  if (files.length === 0) return [];
  const repo = ['-C', worktree.top, ...worktree.repoArgs];
  const env = { ...worktree.env, ...NO_REPLACE };
  const committed = new Map(
    (await git([...repo, 'ls-tree', '-r', '-z', 'HEAD'], { env })).stdout
      .split('\0')
      .flatMap((entry) => {
        const found = /^100\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
        return found ? [[found[2]!, found[1]!] as const] : [];
      }),
  );
  // Only plain files are read. One name per line, so one with a line break
  // counts as different.
  const plain: Array<{ file: string; blob: string }> = [];
  for (const file of files) {
    const blob = committed.get(file);
    const stat = await lstat(join(worktree.top, file));
    if (blob && stat.isFile() && !/[\r\n]/.test(file))
      plain.push({ file, blob });
  }
  if (plain.length === 0) return [...files];
  const lines = async (args: string[], input: string) =>
    (await git([...repo, ...args], { env, input })).stdout.split('\n');
  // `./` keeps Git from reading a name that starts with a quote as quoted.
  const raw = await lines(
    ['hash-object', '--no-filters', '--stdin-paths'],
    plain.map(({ file }) => `./${file}\n`).join(''),
  );
  const sizes = await lines(
    ['cat-file', '--batch-check=%(objectsize)'],
    plain.map(({ blob }) => `${blob}\n`).join(''),
  );
  const same = new Set<string>();
  const converted: string[] = [];
  for (const [at, { file, blob }] of plain.entries()) {
    if (raw[at] === blob) {
      if (!modes.has(file)) same.add(file);
      continue;
    }
    // A pointer is small. A larger blob isn't one, and isn't read.
    const content =
      Number(sizes[at]) < 1024
        ? lfsContent(
            (await git([...repo, 'cat-file', 'blob', blob], { env })).stdout,
          )
        : undefined;
    if (!content) converted.push(file);
    else if (await isInLfs(git, worktree, file, content)) same.add(file);
  }
  // As this computer writes line endings, and as an agent does on Windows.
  const endings = [[], ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf']];
  for (const [at, settings] of endings.entries()) {
    const left = converted.filter((file) => !same.has(file));
    if (left.length === 0) break;
    const out = join(folder, `checkout-${at}`);
    // One that can't be written is missing there, and counts as different.
    await git(
      [
        ...repo,
        ...settings,
        'checkout-index',
        '-z',
        '--stdin',
        `--prefix=${out}/`,
      ],
      {
        env: looking,
        input: left.map((file) => `${file}\0`).join(''),
        allowCodes: [0, 1, 128],
      },
    );
    for (const file of left)
      if (
        await isSameFile(
          join(worktree.top, file),
          join(out, file),
          modes.has(file),
        )
      )
        same.add(file);
  }
  return files.filter((file) => !same.has(file));
}

/** With `mode`, both can be run as a program or neither. */
async function isSameFile(here: string, again: string, mode: boolean) {
  const [one, other] = [await lstat(here), await exists(again)];
  return (
    other?.isFile() === true &&
    one.size === other.size &&
    (!mode || (one.mode & 0o100) === (other.mode & 0o100)) &&
    (await digestOf(here)) === (await digestOf(again))
  );
}

async function digestOf(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/** The digest of the content that a Git LFS pointer names. */
const lfsContent = (blob: string): string | undefined =>
  /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n(?:[^\n]*\n)*?oid sha256:([0-9a-f]{64})\nsize \d+\n(?:[^\n]*\n)*$/.exec(
    blob,
  )?.[1];

/**
 * Whether the file has exactly this content, and the repository's own LFS
 * store as well. Git has only the pointer, so without that copy the file would
 * be the only one.
 */
async function isInLfs(
  git: RunGit,
  worktree: LiveRepository,
  file: string,
  oid: string,
): Promise<boolean> {
  const moved = (
    await git(
      [
        '-C',
        worktree.top,
        ...worktree.repoArgs,
        'config',
        '--get',
        'lfs.storage',
      ],
      { env: { ...worktree.env, ...NO_REPLACE }, allowCodes: [0, 1] },
    )
  ).stdout.trim();
  const store = resolve(worktree.commonDir, moved || 'lfs', 'objects');
  // Where it really is: a link could lead back into what goes.
  const stored = await realpath(
    join(store, oid.slice(0, 2), oid.slice(2, 4), oid),
  ).catch(() => undefined);
  return (
    stored !== undefined &&
    !isCanonicalPathWithin(await realpath(worktree.top), stored) &&
    !isCanonicalPathWithin(await realpath(worktree.gitDir), stored) &&
    (await digestOf(join(worktree.top, file))) === oid &&
    (await digestOf(stored)) === oid
  );
}

/**
 * Submodules a copy points elsewhere than its commit does. Station's Git
 * calls never look at submodules (`git-exec.ts`), so nothing else says it.
 */
async function movedSubmodules(
  git: RunGit,
  repo: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<{ moved: string[]; all: string[] }> {
  const read = async (args: string[], format: RegExp) =>
    new Map(
      (await git([...repo, ...args], { env })).stdout
        .split('\0')
        .flatMap((entry) => {
          const found = format.exec(entry);
          return found ? [[found[2]!, found[1]!] as const] : [];
        }),
    );
  const staged = await read(
    ['ls-files', '--stage', '-z'],
    /^160000 ([0-9a-f]+) \d\t([\s\S]+)$/,
  );
  const committed = await read(
    ['ls-tree', '-r', '-z', 'HEAD'],
    /^160000 commit ([0-9a-f]+)\t([\s\S]+)$/,
  );
  const all = [...new Set([...staged.keys(), ...committed.keys()])];
  return {
    all,
    moved: all.filter((path) => staged.get(path) !== committed.get(path)),
  };
}

/** The files a copy's folder has in no commit, and which of them Git ignores. */
export async function unsavedFiles(
  git: RunGit,
  worktree: LiveRepository,
  project: string,
  { thorough, named }: { thorough: boolean; named: NamedFiles },
): Promise<{
  changed: string[];
  ignored: string[];
  repositories: string[];
  buildFolders: string[];
}> {
  const listed = await git(
    [
      '-C',
      worktree.top,
      ...SEE_EVERYTHING,
      ...worktree.repoArgs,
      'status',
      '--porcelain',
      '-z',
      '--untracked-files=all',
      // A folder the rules name stays one entry: installed packages would
      // otherwise be listed file by file.
      '--ignored=matching',
    ],
    { env: { ...worktree.env, ...NO_REPLACE } },
  );
  const changed = new Set<string>();
  const ignored: string[] = [];
  for (const [state, file] of statusEntries(listed.stdout))
    if (state === '!!') ignored.push(file);
    else changed.add(file);
  const submodules = await movedSubmodules(
    git,
    ['-C', worktree.top, ...worktree.repoArgs],
    { ...worktree.env, ...NO_REPLACE },
  );
  // Before Git reads the files, so that look is not the older one.
  const repositories = thorough
    ? await repositoriesInside(worktree.top, submodules.all)
    : [];
  // Git names the folder of one that is neither ignored nor beside its files.
  for (const folder of repositories) changed.delete(folder);
  for (const file of await hiddenChanges(git, worktree, changed, thorough))
    changed.add(file);
  for (const path of submodules.moved) changed.add(path);
  // One that was never set up is an empty folder. Files in it are nobody's,
  // and neither is a file or a link in its place.
  for (const path of submodules.all) {
    const place = join(worktree.top, path);
    const there = await exists(place);
    if (there && (!there.isDirectory() || (await readdir(place)).length > 0))
      changed.add(path);
  }
  return {
    changed: [...changed],
    ...(await ignoredWork({
      copy: worktree.top,
      project,
      // Git lists the files beside a tracked one themselves.
      entries: ignored.filter(
        (file) => !repositories.some((folder) => file.startsWith(folder)),
      ),
      repositories: new Set(repositories),
      named,
      readCommitted: async () => {
        const { stdout } = await git(
          [
            '-C',
            worktree.top,
            ...worktree.repoArgs,
            'ls-tree',
            '-r',
            '-z',
            'HEAD',
          ],
          { env: { ...worktree.env, ...NO_REPLACE } },
        );
        return new Set(
          stdout
            .split('\0')
            .flatMap(
              (entry) => /^\d+ blob ([0-9a-f]+)\t/.exec(entry)?.[1] ?? [],
            ),
        );
      },
    })),
    repositories,
  };
}

/** Staged files of a copy whose folder is gone: only Git's record has them. */
export async function stagedFiles(
  git: RunGit,
  repository: LiveRepository,
  recordDir: string,
): Promise<string[]> {
  const listed = await git(
    [
      `--git-dir=${recordDir}`,
      'diff-index',
      '--cached',
      '--name-only',
      '-z',
      '--no-renames',
      'HEAD',
    ],
    { env: { ...repository.env, ...NO_REPLACE } },
  );
  const { moved } = await movedSubmodules(git, [`--git-dir=${recordDir}`], {
    ...repository.env,
    ...NO_REPLACE,
  });
  return [...listed.stdout.split('\0').filter(Boolean), ...moved];
}

const UNFINISHED = [
  'MERGE_HEAD',
  'MERGE_AUTOSTASH',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'rebase-merge',
  'rebase-apply',
  'sequencer',
  'BISECT_LOG',
];

/** Whether a merge, pick, rebase or bisect in the copy isn't finished. */
export async function hasUnfinishedOperation(
  recordDir: string,
): Promise<boolean> {
  const names = await readdir(recordDir);
  return UNFINISHED.some((name) => names.includes(name));
}

type LogEntry = { from: string; to: string; what: string };

/** Git's own log of a ref, or undefined where there is none to read. */
async function reflog(path: string): Promise<LogEntry[] | undefined> {
  let text: string;
  try {
    if ((await lstat(path)).size > MAX_REFLOG_BYTES)
      throw new Error('The Git history of this copy is too long to read.');
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    throw error;
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      // The words at the end are optional: `update-ref` writes none.
      const entry =
        /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [^\t]*(?:\t(.*))?$/.exec(line);
      if (!entry)
        throw new Error('The Git history of this copy is unreadable.');
      return { from: entry[1]!, to: entry[2]!, what: entry[3] ?? '' };
    });
}

/**
 * The commits a person would look for: made while no branch was checked out.
 * Read from Git's words, so it only decides what is SHOWN, never what is kept.
 */
function madeOnNoBranch(log: readonly LogEntry[], ref: string): Set<string> {
  const made = new Set<string>();
  let rebased: string[] | undefined;
  const keepSteps = () => {
    for (const commit of rebased ?? []) made.add(commit);
    rebased = undefined;
  };
  for (const { to, what } of log) {
    const step = /^(?:rebase|pull)\b[^(]*\((start|finish|abort)\)/.exec(
      what,
    )?.[1];
    if (step === 'start') rebased = [];
    // The steps of a rebase of its own are the branch's, not the person's.
    else if (step === 'abort' || (step && what.endsWith(ref)))
      rebased = undefined;
    else if (step) keepSteps();
    else if (/^(?:checkout|clone|branch|reset)\b.*: /.test(what)) keepSteps();
    else if (/^(?:merge|pull)\b.*: Fast-forward$/.test(what)) continue;
    else if (rebased) rebased.push(to);
    else made.add(to);
  }
  keepSteps();
  return made;
}

/**
 * Every commit HEAD was at in this copy that no branch and no tag has. Git
 * remembers them only in the copy's own record, which goes with its folder.
 * What the copy's branch itself gave up (an amend, a reset) is not among them.
 * `shown` are the ones to give a branch; the `rest` is kept out of sight.
 */
export async function looseCommits(
  git: RunGit,
  repository: LiveRepository,
  recordDir: string,
  branch: string,
): Promise<{ shown: string[]; rest: string[] }> {
  const ref = `refs/heads/${branch}`;
  const log = await reflog(join(recordDir, 'logs', 'HEAD'));
  // Git writes this log unless it is told not to. Without it nobody knows.
  if (!log?.length) throw new Error('Git has no history of this copy.');
  const seen = new Set(log.flatMap(({ from, to }) => [from, to]));
  for (const { from, to } of (await reflog(
    join(repository.commonDir, 'logs', ...ref.split('/')),
  )) ?? [])
    for (const commit of [from, to]) seen.delete(commit);
  const candidates = [...seen].filter((commit) => !/^0+$/.test(commit));
  if (candidates.length === 0) return { shown: [], rest: [] };
  const repo = ['-C', repository.top, ...repository.repoArgs];
  const env = { ...repository.env, ...NO_REPLACE };
  const lines = async (args: string[]) =>
    (await git([...repo, ...args], { env })).stdout.split('\n').filter(Boolean);
  // One that Git has already cleared away can't be lost again.
  const present = await lines([
    'rev-list',
    '--no-walk',
    '--ignore-missing',
    ...candidates,
  ]);
  if (present.length === 0) return { shown: [], rest: [] };
  const without = async (...places: string[]) => {
    const found = new Set(
      await lines(['rev-list', ...present, '--not', ...places]),
    );
    return present.filter((commit) => found.has(commit));
  };
  const made = madeOnNoBranch(log, ref);
  const shown = (await without('--branches', '--tags')).filter((commit) =>
    made.has(commit),
  );
  const rest = await without(
    '--branches',
    '--tags',
    `--glob=${leftRefs(branch)}/*`,
  );
  return {
    // One name for the newest of a line is enough: it holds the older ones.
    shown:
      shown.length > 1
        ? await lines(['merge-base', '--independent', ...shown])
        : shown,
    rest: rest.filter((commit) => !made.has(commit)),
  };
}

/**
 * How many commits a discard of the branch takes with it: none of the base
 * branch, of another local branch or of a remote as last fetched has them.
 */
export async function commitsOnlyHere(
  git: RunGit,
  repository: LiveRepository,
  input: {
    branch: string;
    commits: readonly string[];
    /** Commits that stay, whatever the discard takes. */
    staying?: readonly string[];
  },
): Promise<number> {
  if (input.commits.length === 0) return 0;
  const counted = await git(
    [
      '-C',
      repository.top,
      ...repository.repoArgs,
      'rev-list',
      '--count',
      ...input.commits,
      '--not',
      ...(input.staying ?? []),
      '--remotes',
      // A pattern for `--branches` is a name without `refs/heads/`; with it,
      // the branch would count as another one that has its own commits.
      `--exclude=${input.branch}`,
      '--branches',
    ],
    { env: { ...repository.env, ...NO_REPLACE } },
  );
  const count = counted.stdout.trim();
  if (!/^\d+$/.test(count))
    throw new Error('Git did not say which commits only this copy has.');
  return Number(count);
}

/** The counts and names for a person; ignored files first, they surprise. */
export function describeUnsaved(input: {
  changed: readonly string[];
  ignored: readonly string[];
  repositories: readonly string[];
  buildFolders?: readonly string[];
  commits: number;
}): WorktreeUnsavedWork {
  const { repositories, ignored, changed, buildFolders = [] } = input;
  const names = [...repositories, ...ignored, ...changed];
  return {
    files: names.length,
    commits: input.commits,
    ...(ignored.length > 0 ? { ignored: ignored.length } : {}),
    ...(repositories.length > 0 ? { repositories: repositories.length } : {}),
    ...(names.length > 0 ? { names: names.slice(0, MAX_NAMES) } : {}),
    ...(buildFolders.length > 0
      ? { buildFolders: buildFolders.slice(0, MAX_NAMES) }
      : {}),
  };
}
