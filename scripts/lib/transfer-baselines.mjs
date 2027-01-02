import { spawnSync } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { rmDirSyncRetrying } from '../../packages/shared/src/fs-windows-compat.ts';
import { execFileSyncBounded } from './bounded-capture.mjs';
import { sanitizedGitEnvironment } from './git-environment.mjs';

/**
 * Transfer-gate baselines: naming, reuse, and reclamation (#2355).
 *
 * `--prepare-baseline` creates one detached sibling worktree per `main` tip.
 * Main moves many times a day and nothing removed the old ones, so they
 * accumulated without bound (35 on the reference Mac). This module owns the
 * one question both reuse and pruning ask: which registered worktrees are
 * baselines this gate created, and which of those are safe to remove?
 *
 * Every removal requires ALL of: a registered worktree of this repository,
 * a detached HEAD, the gate's own canonical directory name, not locked, a
 * HEAD outside the keep set, and no live process observed using it. A tree
 * that fails any one of those is left alone and never reported as pruned.
 */

/**
 * The one place a baseline's directory name is spelled.
 *
 * `scripts/worktree-hygiene.mjs` also has to recognise these to report them,
 * and a prefix restated in two files is the drift this repository has been
 * bitten by before. A reader of the inventory cannot otherwise tell a
 * regenerable baseline from a bisect or a review pin: both are detached HEADs.
 */
export const TRANSFER_BASELINE_PREFIX = '4294-transfer-baseline-';

/** Set to `0`/`false`/`off`/`no` to keep stale baselines (opt-out). */
export const TRANSFER_BASELINE_PRUNE_ENV = 'STATION_TRANSFER_BASELINE_PRUNE';

/**
 * A baseline used or created this recently is never pruned. A sibling
 * session's gate reads its baseline from STATION_TRANSFER_BASELINE_ROOT and
 * its capture child runs from the candidate, so a live gate can be invisible
 * to a cwd/argv probe; the gate therefore touches a marker at the start of
 * every run and before every baseline capture. A whole pre-push hook takes
 * minutes on a loaded host (three ~28s captures plus typecheck lanes), and a
 * freshly prepared baseline then waits through a multi-minute dependency
 * install, so 30 minutes leaves wide margin while still reclaiming the
 * baselines that pile up over a day.
 */
const TRANSFER_BASELINE_RECENT_USE_MS = 30 * 60_000;

const LAST_USED_MARKER = 'station-transfer-gate-last-used';

/**
 * The worktree's private git admin directory (`.git/worktrees/<name>`),
 * read from its `.git` file. The marker lives there, not in the working tree,
 * because the gate refuses a baseline whose `git status` shows anything.
 */
function worktreeAdminDir(root) {
  try {
    const pointer = readFileSync(join(root, '.git'), 'utf8').match(
      /^gitdir:\s*(.+?)\s*$/m,
    );
    return pointer ? resolve(root, pointer[1]) : null;
  } catch {
    return null;
  }
}

/** Record that a transfer gate is using `root` now. Best effort. */
export function touchTransferBaselineMarker(root) {
  const admin = worktreeAdminDir(root);
  if (!admin) return false;
  try {
    writeFileSync(
      join(admin, LAST_USED_MARKER),
      `${new Date().toISOString()}\n`,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * The most recent sign of use or creation: the gate's marker, the admin
 * directory, or the `.git` file (both written when the worktree is added).
 */
function lastUseMs(root) {
  const admin = worktreeAdminDir(root);
  const candidates = [join(root, '.git')];
  if (admin) candidates.push(admin, join(admin, LAST_USED_MARKER));
  let latest = 0;
  for (const path of candidates) {
    try {
      latest = Math.max(latest, statSync(path).mtimeMs);
    } catch {
      // Absent marker: never used by a gate that knew to mark it.
    }
  }
  return latest;
}

/**
 * The base SHA a path names, or null when the path is not a baseline.
 *
 * Deliberately derives nothing from the filesystem: this answers "what does
 * this NAME claim", so a caller can compare that claim against the worktree's
 * actual HEAD rather than trusting the directory name.
 */
export function transferBaselineShaFromPath(path) {
  const name = basename(String(path).replace(/[/]+$/, ''));
  if (!name.startsWith(TRANSFER_BASELINE_PREFIX)) return null;
  const sha = name.slice(TRANSFER_BASELINE_PREFIX.length);
  // Any abbreviation git itself would print (7+), not only the twelve the
  // gate writes: agents following the docs created nine-character names,
  // and a fixed length made the gate refuse a verified baseline at exactly
  // the SHA it needed (#2925).
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha : null;
}

/**
 * The SHA a REUSABLE baseline's name claims, or null.
 *
 * Wider than `transferBaselineShaFromPath`, which also decides what pruning
 * may delete: lanes name their own baselines `<lane>-transfer-baseline-<sha>`
 * (sometimes with a `-<date>` tail), and reusing one is safe because reuse
 * requires its HEAD to equal the base exactly and its dependencies to verify.
 * Deleting one is not, so pruning keeps the gate's own prefix.
 */
function reusableBaselineShaFromPath(path) {
  const name = basename(String(path).replace(/[/]+$/, ''));
  const match = name.match(
    /(?:^|[-_])transfer-baseline-([0-9a-f]{7,40})(?:-[^/]*)?$/,
  );
  return match ? match[1] : null;
}

function transferBaselinePruneEnabled(env = process.env) {
  const raw = String(env[TRANSFER_BASELINE_PRUNE_ENV] ?? '')
    .trim()
    .toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

/**
 * `git worktree list --porcelain -z`. Kept local rather than imported from
 * `worktree-hygiene.mjs` because that module imports the gate, which imports
 * this one; this parser also needs the `detached`/`locked` attributes.
 */
function parseWorktreePorcelain(porcelain) {
  const entries = [];
  for (const line of porcelain.split(porcelain.includes('\0') ? '\0' : '\n')) {
    const space = line.indexOf(' ');
    const key = space === -1 ? line : line.slice(0, space);
    const value = space === -1 ? '' : line.slice(space + 1);
    if (key === 'worktree')
      entries.push({ path: value, head: null, branch: null });
    const current = entries.at(-1);
    if (!current || key === 'worktree') continue;
    if (key === 'HEAD') current.head = value.trim();
    else if (key === 'branch') current.branch = value;
    // `detached`, `locked [reason]`, `prunable [reason]`: presence is the fact.
    else if (['detached', 'locked', 'prunable'].includes(key))
      current[key] = true;
  }
  return entries.map((entry, index) => ({
    detached: false,
    locked: false,
    prunable: false,
    ...entry,
    isPrimary: index === 0,
  }));
}

function gitSync(root, args) {
  return execFileSyncBounded('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: sanitizedGitEnvironment(process.env),
    windowsHide: true,
  });
}

/**
 * The merge base with `mainSha` of every registered branch worktree: the
 * baseline each other lane's transfer gate compares against. Pruning keeps
 * these, so preparing one lane's baseline never deletes a sibling lane's
 * still-valid one (#2925).
 * @param {{ repoRoot: string, mainSha: string | null, worktrees?: ReturnType<typeof listRegisteredWorktrees>, git?: typeof gitSync }} input
 */
export function laneMergeBases({
  repoRoot,
  mainSha,
  worktrees = listRegisteredWorktrees(repoRoot),
  git = gitSync,
}) {
  if (!mainSha) return [];
  const bases = new Set();
  for (const worktree of worktrees) {
    if (!worktree.branch || typeof worktree.head !== 'string') continue;
    try {
      bases.add(git(repoRoot, ['merge-base', mainSha, worktree.head]).trim());
    } catch {
      // Unrelated history has no base to keep.
    }
  }
  return [...bases];
}

export function listRegisteredWorktrees(repoRoot, git = gitSync) {
  return parseWorktreePorcelain(
    git(repoRoot, ['worktree', 'list', '--porcelain', '-z']),
  );
}

function realOrSelf(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * A registered worktree this gate created: canonical name, detached, not the
 * primary checkout, not locked, and a HEAD that still agrees with the SHA its
 * name claims. The name alone is only a claim: a baseline someone re-pointed
 * for other work is no longer the regenerable tree the gate made.
 */
function isOwnedTransferBaseline(worktree) {
  const claimed = transferBaselineShaFromPath(worktree.path);
  return (
    claimed !== null &&
    !worktree.isPrimary &&
    worktree.detached === true &&
    !worktree.branch &&
    !worktree.locked &&
    typeof worktree.head === 'string' &&
    worktree.head.startsWith(claimed)
  );
}

/** A detached, unlocked linked worktree whose name claims its own HEAD. */
function isReusableBaseline(worktree) {
  const claimed = reusableBaselineShaFromPath(worktree.path);
  return (
    claimed !== null &&
    !worktree.isPrimary &&
    worktree.detached === true &&
    !worktree.branch &&
    !worktree.locked &&
    typeof worktree.head === 'string' &&
    worktree.head.startsWith(claimed)
  );
}

/**
 * The first baseline already at exactly `baseSha` whose dependencies verify,
 * or null: the gate's own first, then any lane-named
 * `…transfer-baseline-<sha>` worktree whose HEAD matches its name.
 * `verify(path)` throws (or returns false) to reject.
 */
export function findReusableBaseline({ worktrees, baseSha, verify, log }) {
  // The gate's own baselines first, then lane-named ones.
  const candidates = [
    ...worktrees.filter(isOwnedTransferBaseline),
    ...worktrees.filter(
      (worktree) =>
        !isOwnedTransferBaseline(worktree) && isReusableBaseline(worktree),
    ),
  ];
  for (const worktree of candidates) {
    // Exactly the base: never a different commit, whatever its name claims.
    if (worktree.head !== baseSha || !existsSync(worktree.path)) continue;
    try {
      if (verify(worktree.path) === false) continue;
    } catch (error) {
      log?.(
        `Not reusing ${worktree.path}: ${error instanceof Error ? error.message : error}`,
      );
      continue;
    }
    return worktree.path;
  }
  return null;
}

/** Owned baselines whose HEAD is outside `keepShas`, excluding given paths. */
function selectStaleBaselines({ worktrees, keepShas, excludePaths = [] }) {
  const keep = new Set(keepShas.filter(Boolean));
  const excluded = new Set(excludePaths.map(realOrSelf));
  return worktrees.filter(
    (worktree) =>
      isOwnedTransferBaseline(worktree) &&
      worktree.head !== null &&
      !keep.has(worktree.head) &&
      !excluded.has(realOrSelf(worktree.path)),
  );
}

function within(path, root) {
  return (
    path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
  );
}

/**
 * Process cwds on this host, or null when they cannot be read. Linux reads
 * `/proc/<pid>/cwd`; macOS and other POSIX hosts ask `lsof -d cwd`, which
 * lists only each process's cwd and so avoids `lsof +D`'s full tree walk.
 */
function readProcessCwds({ platform = process.platform } = {}) {
  return platform === 'linux' && existsSync('/proc')
    ? readProcCwds()
    : readLsofCwds();
}

function readProcCwds() {
  const cwds = [];
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      cwds.push({ pid: Number(pid), path: readlinkSync(`/proc/${pid}/cwd`) });
    } catch {
      // Another user's process or one that just exited: not observable.
    }
  }
  return cwds;
}

function readLsofCwds() {
  const result = spawnSync('lsof', ['-n', '-P', '-d', 'cwd', '-F', 'pn'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  // Any failure makes the answer unknown, even with partial stdout: a
  // truncated or killed listing can omit exactly the process that matters.
  // (Measured on the reference Mac: exit 0 in ~0.15-0.3s.)
  if (result.error || result.status !== 0 || result.signal || !result.stdout)
    return null;
  const cwds = [];
  let pid = null;
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== null)
      cwds.push({ pid, path: line.slice(1) });
  }
  return cwds;
}

/** Full command lines of live processes, or null when unreadable. */
function readProcessCommands() {
  const result = spawnSync('ps', ['-A', '-ww', '-o', 'pid=,command='], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error || result.status !== 0 || result.signal || !result.stdout)
    return null;
  return result.stdout
    .split('\n')
    .map((line) => line.match(/^\s*(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), command: match[2] }));
}

const BASELINE_ROOT_ENV = 'STATION_TRANSFER_BASELINE_ROOT';

/**
 * Per-process environment text, or null when it cannot be read. This is how
 * a sibling session's pre-push gate names its baseline: through the
 * environment, never argv or cwd. Linux yields `/proc/<pid>/environ` one
 * process at a time (another user's process is unreadable and cannot be using
 * this user's baseline); elsewhere `ps -E` appends each environment to its
 * command line, and only lines mentioning the variable are handed on.
 */
function readProcessEnvironmentTexts({ platform = process.platform } = {}) {
  if (platform === 'linux' && existsSync('/proc')) {
    const pids = readdirSync('/proc').filter((name) => /^\d+$/.test(name));
    return (function* procEnvirons() {
      for (const pid of pids) {
        try {
          yield {
            pid: Number(pid),
            text: readFileSync(`/proc/${pid}/environ`, 'utf8'),
          };
        } catch {
          // Another user's process or one that just exited.
        }
      }
    })();
  }
  const result = spawnSync('ps', ['-A', '-E', '-ww', '-o', 'pid=,command='], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error || result.status !== 0 || result.signal || !result.stdout)
    return null;
  return result.stdout
    .split('\n')
    .filter((line) => line.includes(`${BASELINE_ROOT_ENV}=`))
    .map((line) => line.match(/^\s*(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), text: match[2] }));
}

/** Whether `text` assigns the baseline-root variable to `form` or inside it. */
function namesBaselineRoot(text, form) {
  const key = `${BASELINE_ROOT_ENV}=`;
  for (let at = text.indexOf(key); at !== -1; at = text.indexOf(key, at + 1)) {
    const value = text.slice(at + key.length);
    const next = value.charAt(form.length);
    if (
      value.startsWith(form) &&
      (next === '' || next === ' ' || next === '\0' || next === sep)
    )
      return true;
  }
  return false;
}

/**
 * `{ pid, form }` for each process whose STATION_TRANSFER_BASELINE_ROOT names
 * one of `forms`, or null when environments cannot be read. Environments
 * carry credentials, so this is the only thing kept: each text is matched in
 * memory and dropped, and nothing from it is logged or returned beyond the
 * pid and which of the caller's own paths it named.
 */
function readBaselineRootClaims(forms, readTexts) {
  const texts = readTexts();
  if (texts === null) return null;
  const claims = [];
  for (const { pid, text } of texts) {
    for (const form of forms)
      if (namesBaselineRoot(text, form)) claims.push({ pid, form });
  }
  return claims;
}

/**
 * Which of `paths` a live process is using, as a Map path → reason, or null
 * when the host cannot answer (the caller must then remove nothing).
 *
 * "Using" means a process cwd inside the tree, or a command line naming it.
 * The second matters because the capture child runs with the CANDIDATE as
 * its cwd and receives the baseline as an argument.
 */
export function findPathsInUse(
  paths,
  {
    cwds = readProcessCwds(),
    commands = readProcessCommands(),
    readEnvironments = readProcessEnvironmentTexts,
    selfPid = process.pid,
  } = {},
) {
  if (cwds === null || commands === null) return null;
  const allForms = paths.flatMap((path) => [path, realOrSelf(path)]);
  const claims = readBaselineRootClaims(
    [...new Set(allForms)],
    readEnvironments,
  );
  if (claims === null) return null;
  const inUse = new Map();
  for (const path of paths) {
    const forms = [...new Set([path, realOrSelf(path)])];
    const cwd = cwds.find(
      (entry) =>
        entry.pid !== selfPid &&
        forms.some((form) => within(realOrSelf(entry.path), form)),
    );
    if (cwd) {
      inUse.set(path, `process ${cwd.pid} has its cwd inside`);
      continue;
    }
    const command = commands.find(
      (entry) =>
        entry.pid !== selfPid &&
        forms.some((form) => entry.command.includes(form)),
    );
    if (command) {
      inUse.set(path, `process ${command.pid} names it`);
      continue;
    }
    const environment = claims.find(
      (claim) => claim.pid !== selfPid && forms.includes(claim.form),
    );
    if (environment)
      inUse.set(
        path,
        `process ${environment.pid} has ${BASELINE_ROOT_ENV} set to it`,
      );
  }
  return inUse;
}

/**
 * Some installs leave read-only directories, which make both `rm -rf` and
 * `git worktree remove` fail with a bare "Directory not empty". Only
 * DIRECTORIES are touched: pnpm hard-links files from its shared store, so a
 * file chmod would change the mode of every other checkout's copy too.
 */
function makeDirectoriesWritable(path) {
  return spawnSync(
    'find',
    [
      path,
      '-type',
      'd',
      '!',
      '-perm',
      '-u+w',
      '-exec',
      'chmod',
      'u+rwx',
      '{}',
      '+',
    ],
    { stdio: 'ignore', windowsHide: true },
  );
}

/** @typedef {(repoRoot: string, path: string) => { status: number | null, stderr?: string }} GitRemove */

/** @type {GitRemove} */
function gitWorktreeRemove(repoRoot, path) {
  return spawnSync(
    'git',
    ['-C', repoRoot, 'worktree', 'remove', '--force', path],
    {
      encoding: 'utf8',
      env: sanitizedGitEnvironment(process.env),
      windowsHide: true,
    },
  );
}

/**
 * `git worktree remove` can unregister a tree and then fail on its last
 * `rmdir` when something writes into it mid-removal (macOS Finder recreating
 * `.DS_Store` was observed live), leaving an orphan directory git no longer
 * knows. The path was already proven an owned, stale, unused baseline, so
 * finish the job once git has let go of it; while git still lists it, report
 * the failure instead.
 */
/**
 * @param {string} repoRoot
 * @param {string} path
 * @param {GitRemove} [runGitRemove]
 */
function removeWorktree(repoRoot, path, runGitRemove = gitWorktreeRemove) {
  makeDirectoriesWritable(path);
  const result = runGitRemove(repoRoot, path);
  if (result.status === 0) return;
  const stillRegistered = listRegisteredWorktrees(repoRoot).some(
    (entry) => realOrSelf(entry.path) === realOrSelf(path),
  );
  if (stillRegistered || !existsSync(path))
    throw new Error((result.stderr || `git exited ${result.status}`).trim());
  makeDirectoriesWritable(path);
  rmDirSyncRetrying(path, { maxRetries: 3, retryDelay: 100 });
}

/**
 * Remove owned baselines that are stale and unused. Returns what happened so
 * a caller can report it; never throws for a single tree it could not remove,
 * because a failed cleanup must not fail the baseline the caller just made.
 */
export function pruneStaleTransferBaselines({
  repoRoot,
  keepShas,
  excludePaths = [],
  env = process.env,
  platform = process.platform,
  log = (line) => console.log(line),
  listWorktrees = () => listRegisteredWorktrees(repoRoot),
  pathsInUse = findPathsInUse,
  runGitRemove = /** @type {GitRemove} */ (gitWorktreeRemove),
  remove = (path) => removeWorktree(repoRoot, path, runGitRemove),
  prune = () => gitSync(repoRoot, ['worktree', 'prune']),
  now = Date.now,
  recentUseMs = TRANSFER_BASELINE_RECENT_USE_MS,
}) {
  /** @type {{ pruned: string[], kept: { path: string, reason: string }[], failed: { path: string, error: string }[], skipped: string | null }} */
  const outcome = { pruned: [], kept: [], failed: [], skipped: null };
  if (!transferBaselinePruneEnabled(env)) {
    outcome.skipped = `${TRANSFER_BASELINE_PRUNE_ENV} disables pruning`;
    return outcome;
  }
  if (platform === 'win32') {
    // No cheap, reliable in-use probe here, so do not guess.
    outcome.skipped = 'in-use check unavailable on Windows';
    log(
      'Skipped pruning stale transfer baselines: in-use check unavailable on Windows.',
    );
    return outcome;
  }
  const stale = selectStaleBaselines({
    worktrees: listWorktrees(),
    keepShas,
    excludePaths,
  });
  if (stale.length === 0) return outcome;
  for (const worktree of stale) {
    const idleMs = now() - lastUseMs(worktree.path);
    if (idleMs < recentUseMs) {
      const reason = `used or created ${Math.max(0, Math.round(idleMs / 60_000))} min ago`;
      outcome.kept.push({ path: worktree.path, reason });
      log(`Kept stale transfer baseline (${reason}): ${worktree.path}`);
      continue;
    }
    // Probe immediately before EACH removal, not once for the loop: a
    // removal takes seconds, and a session can start using the next tree in
    // that time. One lsof costs ~0.15-0.4s.
    const inUse = pathsInUse([worktree.path]);
    if (inUse === null) {
      outcome.skipped = 'could not read live process state';
      log(
        'Stopped pruning stale transfer baselines: could not read live process state.',
      );
      break;
    }
    const reason = inUse.get(worktree.path);
    if (reason) {
      outcome.kept.push({ path: worktree.path, reason });
      log(`Kept stale transfer baseline in use (${reason}): ${worktree.path}`);
      continue;
    }
    try {
      remove(worktree.path);
      outcome.pruned.push(worktree.path);
      log(`Pruned stale transfer baseline: ${worktree.path}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcome.failed.push({ path: worktree.path, error: message });
      log(`Could not prune transfer baseline ${worktree.path}: ${message}`);
    }
  }
  if (outcome.pruned.length > 0) {
    try {
      prune();
    } catch {
      // Metadata of a removed tree is already gone; prune is housekeeping.
    }
  }
  return outcome;
}
