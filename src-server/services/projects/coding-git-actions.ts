import { createHash } from 'node:crypto';
import {
  lstat,
  mkdtemp,
  open,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { guardChildStdin } from '../../utils/child-stdin.js';
import {
  execGit,
  type GitHardeningOptions,
  killGitProcessTree,
  spawnGit,
} from '../../utils/git-exec.js';
import {
  type GitDirectoryVerdict,
  gitDirectoryInsideProject,
  repositoryArgs,
} from './git-directory-confinement.js';
import {
  type GitRemoteRefusal,
  privateKeyInContent,
  redactRemoteUrl,
  secretLookingPathReason,
  validateGitRemoteUrl,
} from './git-guards.js';
import { type GitName, NAMES, textOf } from './git-names.js';
import { checkRepositoryConfig } from './git-repository-config.js';
import { stationsGitHubToolFor } from './stations-github-tool.js';
import { jjWorkspace } from './version-control.js';

export type CodingGitRefusal =
  | { code: 'repository-config-refused'; keys: string[] }
  | { code: 'repository-config-unreadable' }
  | { code: 'git-dir-outside-project'; reason: string }
  | { code: 'secrets'; files: Array<{ path: string; reason: string }> }
  | { code: 'nothing-to-commit' }
  | { code: 'changes-moved' }
  | { code: 'partial-merge' }
  | { code: 'no-author' }
  | { code: 'unresolved-conflicts' }
  | { code: 'too-many-changes' }
  | { code: 'uses-jj' }
  | { code: 'detached-head' }
  | { code: 'invalid-branch' }
  | { code: 'invalid-remote-name' }
  | { code: 'remote-missing'; remote: string }
  | { code: `remote-${GitRemoteRefusal}`; remote: string; url: string };

export type CodingGitOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; refusal: CodingGitRefusal };

/** A git command that ran and failed (a hook, a rejected push, …). */
class CodingGitCommandError extends Error {
  constructor(
    readonly command: string,
    readonly detail: string,
  ) {
    super(detail || `git ${command} failed`);
    this.name = 'CodingGitCommandError';
  }
}

/** More than this many changed paths is refused: commit those from a
 * terminal, where `.gitignore` mistakes are visible. */
const MAX_COMMIT_PATHS = 5000;
const MAX_DETAIL = 4000;
// git allows `/` in a remote name (`team/fork`).
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const BRANCH_NAME = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/;

/** git's own words for a failure (its stderr), never the command line. */
function failureDetail(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr;
  const text =
    typeof stderr === 'string' && stderr.trim()
      ? stderr.trim()
      : error instanceof Error
        ? error.message.split('\n').slice(1).join('\n').trim()
        : '';
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
}

async function git(
  root: string,
  args: string[],
  options: {
    timeout?: number;
    hardening?: GitHardeningOptions;
    env?: NodeJS.ProcessEnv;
    encoding?: 'utf-8' | 'latin1';
  } = {},
): Promise<string> {
  try {
    const { stdout } = await execGit([...repositoryArgs(root), ...args], {
      cwd: root,
      encoding: options.encoding ?? 'utf-8',
      timeout: options.timeout ?? 30_000,
      maxBuffer: 16 * 1024 * 1024,
      ...(options.env ? { env: options.env } : {}),
      ...(options.hardening ? { hardening: options.hardening } : {}),
    });
    return stdout;
  } catch (error) {
    throw new CodingGitCommandError(args[0] ?? 'git', failureDetail(error));
  }
}

/** `git config --get <key>`, or `undefined` when unset. */
async function configValue(
  root: string,
  key: string,
): Promise<string | undefined> {
  try {
    const { stdout } = await execGit(
      [...repositoryArgs(root), 'config', '--get', key],
      { cwd: root, encoding: 'utf-8', timeout: 10_000 },
    );
    return stdout.trim() || undefined;
  } catch {
    return undefined; // exit 1: unset
  }
}

interface ChangedPath {
  path: string;
  /** Porcelain v1 XY, index first and working tree second. */
  status: string;
}

/** Every path `commit` would record: staged, unstaged and untracked. */
export async function readWorkspaceChangedPaths(
  runGit: (args: string[]) => Promise<string>,
): Promise<ChangedPath[]> {
  return (await readChangedPaths(runGit)).changes;
}

async function readChangedPaths(
  runGit: (args: string[]) => Promise<string>,
): Promise<{ changes: ChangedPath[]; nested: string[] }> {
  const output = await runGit([
    'status',
    '--porcelain=v1',
    // Keep both sides of a rename as independent paths for collision checks.
    '--no-renames',
    '-z',
    '--untracked-files=all',
    '--ignore-submodules=all',
  ]);
  const changes: ChangedPath[] = [];
  for (const token of output.split('\0')) {
    if (token.length < 4) continue;
    const status = token.slice(0, 2);
    const path = token.slice(3);
    changes.push({ path, status });
  }
  // A path ending in `/` is an untracked folder git did not look inside: a
  // nested repository. `git add` would record that repository's HEAD commit
  // as a submodule entry, and a nested `.git` file can name any repository
  // on this computer, so its commit id would be published. Never added.
  return {
    changes: changes.filter(({ path }) => path !== '' && !path.endsWith('/')),
    nested: changes
      .filter(({ path }) => path.endsWith('/'))
      .map(({ path }) => path.slice(0, -1)),
  };
}

/** One file a commit would record, as the person choosing sees it. */
export interface CommitFile {
  path: string;
  change: 'new' | 'changed' | 'deleted';
  /** Some or all of the change is already in git's staging area. */
  staged: boolean;
  /** Why this new file should not be chosen without a look. */
  concern?: string;
}

interface CommitFiles {
  files: CommitFile[];
  nested: string[];
  /** How many changed files have a name that is no text. */
  unnamed: number;
  revision: string;
  /** Git's own list behind it: each name, and how it changed. */
  changes: ReadonlyMap<GitName, string>;
}

/**
 * What `commit` would record now, and a `revision` that names it. The list a
 * person sees and the commit they press for both come from here: a commit
 * whose revision is not the one shown is refused (`changes-moved`).
 *
 * `runGit` answers in bytes (`NAMES`). A name that is no text can't be shown or
 * chosen, so it counts in `unnamed` and is part of the revision.
 */
export async function readCommitFiles(
  root: string,
  runGit: (args: string[]) => Promise<string>,
): Promise<CommitFiles> {
  const { changes, nested } = await readChangedPaths(runGit);
  const unnamed = new Set<GitName>();
  const files = new Map<string, CommitFile>();
  const digest = createHash('sha256');
  // The folder is part of it: two copies of one repository can hold the same
  // change, and a commit shown for one must not record the other.
  digest.update(`${await realpath(root)}\0`);
  digest.update(
    await runGit(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => ''),
  );
  for (const { path: name, status } of changes) {
    const [index, folder] = status;
    const text = textOf(name);
    if (text === null) unnamed.add(name);
    // For the revision alone: any text that is this name and no other.
    const path = text ?? `\0${name}`;
    const seen = files.get(path);
    // A file staged as deleted and then written again is listed twice.
    const change = seen
      ? 'changed'
      : status === '??' || (index === 'A' && folder !== 'D')
        ? 'new'
        : index === 'D' || folder === 'D'
          ? 'deleted'
          : 'changed';
    const staged = seen?.staged || (index !== ' ' && index !== '?');
    digest.update(`\0${status}\0${path}`);
    // Added and removed again: the commit records nothing for it.
    const concern = change === 'new' ? secretLookingPathReason(path) : null;
    if (status !== 'AD' && text !== null)
      files.set(path, { path, change, staged, ...(concern && { concern }) });
    try {
      // The commit records the folder's content, so an edit that leaves the
      // status alone still has to change the revision.
      const stat = await lstat(
        Buffer.concat([
          Buffer.from(join(root, sep)),
          Buffer.from(name, 'latin1'),
        ]),
        { bigint: true },
      );
      digest.update(
        `\0${stat.mode}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
      );
    } catch {
      digest.update('\0gone');
    }
  }
  return {
    files: [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
    // Repositories of their own inside this one; never part of the commit.
    nested: nested.map(textOf).filter((path) => path !== null),
    unnamed: unnamed.size,
    revision: digest.digest('hex'),
    changes: new Map(changes.map(({ path, status }) => [path, status])),
  };
}

export interface CommitResult {
  sha: string;
  /** Files a hook changed or added while committing, if any. */
  changedByHook: string[];
}

/** What the person was shown, and which of it they chose. */
export interface CommitChoice {
  revision: string;
  paths: readonly string[];
}

/** Whether the person told git who they are; it would otherwise guess. */
async function configuredAuthor(root: string): Promise<boolean> {
  return (
    !!(process.env.GIT_AUTHOR_NAME || (await configValue(root, 'user.name'))) &&
    !!(process.env.GIT_AUTHOR_EMAIL || (await configValue(root, 'user.email')))
  );
}

/** A merge, cherry-pick or revert that has not been committed yet. */
async function operationInProgress(root: string): Promise<boolean> {
  for (const ref of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    try {
      await git(root, ['rev-parse', '--verify', '--quiet', ref]);
      return true;
    } catch {
      // Not this one.
    }
  }
  return false;
}

/** A git command's environment that reads and writes `index` instead. */
function usingIndex(index: string): NodeJS.ProcessEnv {
  return { GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: '1' };
}

/**
 * Makes the person's own index agree with the commit for the files in it.
 * A file they left out keeps whatever they had staged.
 */
async function settleIndex(
  root: string,
  scratch: string,
  paths: ReadonlySet<string>,
): Promise<void> {
  const list = join(scratch, 'committed');
  await writeFile(list, `${[...paths].join('\0')}\0`, { mode: 0o600 });
  await git(
    root,
    [
      'reset',
      '-q',
      'HEAD',
      `--pathspec-from-file=${list}`,
      '--pathspec-file-nul',
    ],
    { timeout: 120_000, env: { GIT_LITERAL_PATHSPECS: '1' } },
  );
}

async function containsPrivateKey(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(64 * 1024);
    let carry = '';
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return false;
      const text = carry + buffer.toString('latin1', 0, bytesRead);
      if (privateKeyInContent(text)) return true;
      // Long enough to hold a whole BEGIN line split across two reads.
      carry = text.slice(-100);
    }
  } finally {
    await handle.close();
  }
}

async function secretFiles(
  root: string,
  changes: readonly ChangedPath[],
): Promise<Array<{ path: string; reason: string }>> {
  const found: Array<{ path: string; reason: string }> = [];
  for (const change of changes) {
    // Removing a secret from the repository is never refused.
    if (change.status[1] === 'D' || change.status === 'D ') continue;
    const byName = secretLookingPathReason(change.path);
    if (byName) {
      found.push({ path: change.path, reason: byName });
      continue;
    }
    const file = join(root, change.path);
    let isFile = false;
    try {
      // lstat: a symbolic link is committed as its link text, not the file
      // it points at.
      isFile = (await lstat(file)).isFile();
    } catch {
      continue; // gone since status: its deletion is what gets committed
    }
    if (isFile && (await containsPrivateKey(file))) {
      found.push({ path: change.path, reason: 'contains a private key' });
    }
  }
  return found;
}

/** `git add -A` for exactly `paths`, taken literally, fed on stdin. */
function addPaths(
  root: string,
  paths: readonly string[],
  index: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawnGit(
      [
        ...repositoryArgs(root),
        'add',
        '-A',
        '--pathspec-from-file=-',
        '--pathspec-file-nul',
      ],
      {
        cwd: root,
        env: usingIndex(index),
        stdio: ['pipe', 'ignore', 'pipe'],
        // Part of the operator's Commit: `git add` runs the index hook in a
        // terminal too.
        hardening: { operatorHooks: true },
      },
    );
    let stderr = '';
    let killed = false;
    // Bounded like every other call here: a hook or filter that never
    // returns must not hold the request open.
    const timer = setTimeout(() => {
      killed = true;
      killGitProcessTree(child, 'SIGKILL');
    }, 120_000);
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < MAX_DETAIL) stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // #776: git can exit before reading every path (a failing hook or
    // filter). The write then fails with EPIPE on stdin itself, which would be
    // an uncaught exception without this listener.
    const stdinError = child.stdin
      ? guardChildStdin(child.stdin)
      : () => undefined;
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && !killed && !stdinError()) resolve();
      else
        reject(
          new CodingGitCommandError(
            'add',
            killed
              ? 'git add did not finish in time and was stopped'
              : stderr.trim() ||
                  (stdinError() ? 'git add did not read every path' : ''),
          ),
        );
    });
    child.stdin?.end(`${paths.join('\0')}\0`);
  });
}

/** Where a commit or push may act. Both folders are symlink-resolved. */
export interface RepositoryScope {
  /** The Project's folder; the repository is it or inside it. */
  projectRoot: string;
  /** The repository's own folder, when it is a worktree of the Project's. */
  copy?: string;
}

/**
 * The refusals both actions make before running anything: a git directory
 * outside the Project (a `.git` file pointing elsewhere), then repository
 * config Station will not run git with.
 */
async function refuseByConfig(
  root: string,
  scope: Partial<RepositoryScope> | undefined,
): Promise<
  | { refusal: CodingGitRefusal }
  | { location: Exclude<GitDirectoryVerdict, { verdict: 'outside' }> }
> {
  if (typeof scope?.projectRoot !== 'string') {
    return {
      refusal: { code: 'git-dir-outside-project', reason: 'no Project folder' },
    };
  }
  const location = await gitDirectoryInsideProject(
    root,
    scope.projectRoot,
    scope.copy ? { alsoMemberWritable: [scope.copy] } : {},
  );
  if (location.verdict === 'outside') {
    return {
      refusal: { code: 'git-dir-outside-project', reason: location.reason },
    };
  }
  const verdict = await checkRepositoryConfig(
    root,
    'write',
    repositoryArgs(root),
  );
  if (verdict.ok) return { location };
  return {
    refusal:
      verdict.code === 'repository-config-refused'
        ? { code: verdict.code, keys: verdict.keys }
        : { code: verdict.code },
  };
}

/**
 * What both actions answer when the repository is not the one that was
 * checked any more. Asked immediately before the step that writes: the
 * checks take several git calls, and a `.git` (or a folder above it)
 * swapped meanwhile would otherwise be followed. A swap in the moment
 * between this and git opening the path is still followed.
 */
const CHANGED_WHILE_CHECKING: CodingGitRefusal = {
  code: 'git-dir-outside-project',
  reason: '.git changed while Station was checking it',
};

/**
 * Commits the chosen files in `root` with `message`, after the refusals in
 * the header. `choice` names what the person was shown: if the folder no
 * longer matches it, nothing is committed. A file left out keeps its change,
 * and stays staged if it was. Returns the new commit's id.
 */
export async function commitRepository(
  root: string,
  message: string,
  choice: CommitChoice,
  scope: RepositoryScope,
): Promise<CodingGitOutcome<CommitResult>> {
  const checked = await refuseByConfig(root, scope);
  if ('refusal' in checked) return { ok: false, refusal: checked.refusal };
  if (await jjWorkspace(root))
    return { ok: false, refusal: { code: 'uses-jj' } };

  const all = await readWorkspaceChangedPaths((args) => git(root, args));
  if (all.length === 0) {
    return { ok: false, refusal: { code: 'nothing-to-commit' } };
  }
  const chosen = new Set(choice.paths);
  const changes = all.filter(({ path }) => chosen.has(path));
  if (changes.length === 0) {
    return { ok: false, refusal: { code: 'changes-moved' } };
  }
  if (changes.length > MAX_COMMIT_PATHS) {
    return { ok: false, refusal: { code: 'too-many-changes' } };
  }
  // Adding an unmerged path would mark the working copy as the resolution.
  if (
    all.some(
      ({ status }) =>
        status.includes('U') || status === 'AA' || status === 'DD',
    )
  ) {
    return { ok: false, refusal: { code: 'unresolved-conflicts' } };
  }
  const secrets = await secretFiles(root, changes);
  if (secrets.length > 0) {
    return { ok: false, refusal: { code: 'secrets', files: secrets } };
  }

  if (!(await checked.location.unchanged())) {
    return { ok: false, refusal: CHANGED_WHILE_CHECKING };
  }
  const shown = async () => {
    const now = await readCommitFiles(root, (args) => git(root, args, NAMES));
    return now.revision === choice.revision ? now.files : null;
  };
  const files = await shown();
  const listed = new Set(files?.map(({ path }) => path));
  if (!files || choice.paths.some((path) => !listed.has(path))) {
    return { ok: false, refusal: { code: 'changes-moved' } };
  }
  const everything = files.every(({ path }) => chosen.has(path));
  // Git records a merge as a whole or not at all.
  if (!everything && (await operationInProgress(root))) {
    return { ok: false, refusal: { code: 'partial-merge' } };
  }
  try {
    await git(root, ['symbolic-ref', '--quiet', 'HEAD']);
  } catch {
    return { ok: false, refusal: { code: 'detached-head' } };
  }
  if (!(await configuredAuthor(root))) {
    return { ok: false, refusal: { code: 'no-author' } };
  }

  // The commit is built in an index of its own: the last commit plus the
  // chosen files. The folder is compared with what was shown before and after
  // git reads those files, so what is committed is what was compared, and a
  // commit that fails leaves the person's own index alone.
  const scratch = await mkdtemp(join(tmpdir(), 'station-commit-'));
  try {
    const index = join(scratch, 'index');
    const own = { env: usingIndex(index), timeout: 120_000 };
    const born = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
      .then(() => true)
      .catch(() => false);
    await git(root, ['read-tree', born ? 'HEAD' : '--empty'], own);
    await addPaths(root, [...chosen], index);
    if (!(await shown())) {
      return { ok: false, refusal: { code: 'changes-moved' } };
    }
    // The object store and git directory must still be the ones checked.
    if (!(await checked.location.sameIdentity())) {
      return { ok: false, refusal: CHANGED_WHILE_CHECKING };
    }
    const tree = (await git(root, ['write-tree'], own)).trim();
    if (await jjWorkspace(root))
      return { ok: false, refusal: { code: 'uses-jj' } };
    await git(root, ['commit', '-q', '-m', message], {
      ...own,
      // As in the operator's terminal: the repository's hooks run, and the
      // operator's own signing applies (`gpg.*` in the repository's config
      // was refused above).
      hardening: { operatorSigning: true, operatorHooks: true },
    });
    const sha = (await git(root, ['rev-parse', 'HEAD'])).trim();
    const changedByHook = (
      await git(root, [
        'diff-tree',
        '-r',
        '-z',
        '--name-only',
        '--no-renames',
        tree,
        sha,
      ])
    )
      .split('\0')
      .filter(Boolean);
    await settleIndex(root, scratch, new Set([...chosen, ...changedByHook]));
    return { ok: true, value: { sha, changedByHook } };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export interface PushRequest {
  remote?: string;
  branch?: string;
  setUpstream?: boolean;
}

/**
 * Pushes a branch (the current one by default) to its remote's validated
 * URL. See the header.
 */
export async function pushRepository(
  root: string,
  request: PushRequest,
  options: RepositoryScope & {
    /** TEST ONLY (see `createCodingRoutes`): a validated https address
     * that a test's global `insteadOf` routes to a bare repository on disk. */
    allowFileProtocol?: boolean;
  },
): Promise<CodingGitOutcome<{ output: string; remote: string }>> {
  const checked = await refuseByConfig(root, options);
  if ('refusal' in checked) return { ok: false, refusal: checked.refusal };
  if (await jjWorkspace(root))
    return { ok: false, refusal: { code: 'uses-jj' } };

  let branch = request.branch;
  if (branch === undefined) {
    try {
      branch = (
        await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
      ).trim();
    } catch {
      return { ok: false, refusal: { code: 'detached-head' } };
    }
  }
  if (!BRANCH_NAME.test(branch) || branch.includes('..')) {
    return { ok: false, refusal: { code: 'invalid-branch' } };
  }
  let commit: string;
  try {
    commit = (
      await git(root, [
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/heads/${branch}^{commit}`,
      ])
    ).trim();
  } catch {
    return { ok: false, refusal: { code: 'invalid-branch' } };
  }

  // The remote plain `git push` would pick for this branch.
  const remote =
    request.remote ??
    (await configValue(root, `branch.${branch}.pushRemote`)) ??
    (await configValue(root, 'remote.pushDefault')) ??
    (await configValue(root, `branch.${branch}.remote`)) ??
    'origin';
  if (
    !REMOTE_NAME.test(remote) ||
    remote.includes('..') ||
    remote.endsWith('/')
  ) {
    return { ok: false, refusal: { code: 'invalid-remote-name' } };
  }
  // The address as the repository configures it. Not `remote get-url`,
  // which applies `insteadOf` rewrites: the repository's own rewrites are
  // refused above, and the operator's global ones apply at push time by
  // design (and only ever reach https or ssh).
  const url =
    (await configValue(root, `remote.${remote}.pushurl`)) ??
    (await configValue(root, `remote.${remote}.url`));
  if (url === undefined) {
    return { ok: false, refusal: { code: 'remote-missing', remote } };
  }
  const verdict = validateGitRemoteUrl(url);
  if (!verdict.ok) {
    return {
      ok: false,
      refusal: {
        code: `remote-${verdict.code}`,
        remote,
        url: redactRemoteUrl(url),
      },
    };
  }

  const githubTool = await stationsGitHubToolFor(url);
  if (!(await checked.location.unchanged())) {
    return { ok: false, refusal: CHANGED_WHILE_CHECKING };
  }
  if (await jjWorkspace(root))
    return { ok: false, refusal: { code: 'uses-jj' } };
  const output = await git(
    root,
    ['push', '--porcelain', '--', url, `${commit}:refs/heads/${branch}`],
    {
      timeout: 120_000,
      // The operator's Push runs `pre-push` as in a terminal.
      hardening: {
        operatorHooks: true,
        ...(githubTool ? { githubTool } : {}),
        ...(options.allowFileProtocol === true
          ? { allowFileProtocol: true }
          : {}),
      },
    },
  );

  // What `git push <remote>` would have recorded: the remote-tracking ref,
  // and, when asked and not already set, the branch's upstream.
  await git(root, ['update-ref', `refs/remotes/${remote}/${branch}`, commit]);
  if (
    request.setUpstream &&
    (await configValue(root, `branch.${branch}.remote`)) === undefined
  ) {
    await git(root, ['config', `branch.${branch}.remote`, remote]);
    await git(root, [
      'config',
      `branch.${branch}.merge`,
      `refs/heads/${branch}`,
    ]);
  }
  return { ok: true, value: { output: output.trim(), remote } };
}
