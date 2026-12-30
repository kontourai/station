import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  type Dirent,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import {
  lstat as lstatAsync,
  readdir as readdirAsync,
  readFile as readFileAsync,
  unlink as unlinkAsync,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { setTimeout as sleepAsync } from 'node:timers/promises';
import { fsyncDirectorySync } from './fs-windows-compat.js';
import {
  describeProcessBirthProbe,
  describeRecentProcessBirthProbeFailures,
  lookupProcessBirthFingerprintCached,
  lookupProcessBirthFingerprintCachedAsync,
  ownProcessBirthProbeSchedule,
  PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS,
} from './process-identity.mjs';
import {
  appendWindowsPrivateJournal,
  readWindowsPrivateFile,
} from './windows-file-security.js';

export const LIFECYCLE_EVENT_VERSION = 1 as const;
export const DEFAULT_LIFECYCLE_JOURNAL_MAX_BYTES = 10 * 1024 * 1024;
// 1.5s (was 1s): under heavy host load `ps` can miss a short deadline for a
// perfectly healthy pid, and a spurious null fails the lifecycle lock closed
// (#1057). Kept deliberately small because these lookups run synchronously on
// the main thread — including inside the lock's reclaim loop, which performs
// several per acquisition — so resilience comes from the bounded RETRY at the
// two own-pid acquisition entry points, not from a long single deadline.
export { PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS };

export type LifecycleIdentity = {
  instanceId: string;
  sha: string;
  bootId: string;
  pid: number;
};

/**
 * Why a server observed its own shutdown. The supervisor reasons come from
 * the process supervisor: a drain it requested, or its IPC channel closing.
 */
export const LIFECYCLE_SHUTDOWN_REASONS = Object.freeze([
  'SIGINT',
  'SIGTERM',
  'uncaughtException',
  'startup_failure',
  'stdout_epipe',
  'supervisor_drain',
  'supervisor_disconnect',
] as const);
export type LifecycleShutdownReason =
  (typeof LIFECYCLE_SHUTDOWN_REASONS)[number];

export type StopIntent =
  | 'promotion'
  | 'operator_stop'
  | 'recovery'
  | 'rollback';

/**
 * Written by a core server generation running under the process supervisor.
 * The instance record names the supervisor, which outlives generations, so a
 * generation's events name it here: they belong to the instance whose pid is
 * `pid`, while the event's own `pid` (and, after a handoff into a new build,
 * its `sha`) is the generation's. Events without it, from a direct start or
 * an older server, match by their own pid and sha.
 */
export type LifecycleSupervisor = { pid: number; generation: number };

export type LifecycleEvent = LifecycleIdentity & {
  version: 1;
  eventId?: string;
  supervisor?: LifecycleSupervisor;
  timestamp: string;
  type:
    | 'started'
    | 'stop_intent'
    | 'stop_result'
    | 'shutdown_observed'
    | 'process_exit';
  intent?: StopIntent;
  operationId?: string;
  expiresAt?: string;
  result?: 'completed' | 'already_absent' | 'failed';
  reason?: LifecycleShutdownReason;
  exitCode?: number | null;
  signal?: string | null;
  sender?: 'unknown';
};

export type ExitClassification =
  | 'expected_promotion'
  | 'operator_stop'
  | 'expected_recovery_stop'
  | 'expected_rollback'
  | 'unexpected_signal'
  /** The process supervisor asked this generation to drain, and it did. */
  | 'supervisor_drain'
  /** The process supervisor's IPC channel closed, so this generation left. */
  | 'supervisor_disconnect'
  | 'crash'
  | 'crash_unobserved';

function validateIdentity(value: Partial<LifecycleIdentity>): void {
  if (
    !value.instanceId ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.instanceId)
  ) {
    throw new Error('invalid lifecycle instanceId');
  }
  if (!value.sha || !/^(?:[0-9a-f]{40,64}|unknown)$/i.test(value.sha)) {
    throw new Error('invalid lifecycle SHA');
  }
  if (!value.bootId || !/^[0-9a-f-]{36}$/i.test(value.bootId)) {
    throw new Error('invalid lifecycle boot ID');
  }
  if (!Number.isInteger(value.pid) || (value.pid ?? 0) < 1) {
    throw new Error('invalid lifecycle PID');
  }
}

export function parseLifecycleEvent(value: unknown): LifecycleEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('lifecycle event must be an object');
  }
  const event = value as LifecycleEvent;
  validateIdentity(event);
  if (event.version !== LIFECYCLE_EVENT_VERSION)
    throw new Error('unsupported lifecycle event version');
  if (
    ![
      'started',
      'stop_intent',
      'stop_result',
      'shutdown_observed',
      'process_exit',
    ].includes(event.type)
  ) {
    throw new Error('invalid lifecycle event type');
  }
  if (!Number.isFinite(Date.parse(event.timestamp)))
    throw new Error('invalid lifecycle timestamp');
  if (
    event.type === 'stop_intent' &&
    !['promotion', 'operator_stop', 'recovery', 'rollback'].includes(
      event.intent ?? '',
    )
  ) {
    throw new Error('invalid lifecycle stop intent');
  }
  if (event.type === 'stop_intent') {
    if (
      !event.operationId ||
      !Number.isFinite(Date.parse(event.expiresAt ?? ''))
    ) {
      throw new Error('stop intent requires operationId and expiresAt');
    }
  }
  if (
    event.type === 'stop_result' &&
    (!event.operationId ||
      !['completed', 'already_absent', 'failed'].includes(event.result ?? ''))
  ) {
    throw new Error('stop result requires operationId and result');
  }
  if (
    event.type === 'shutdown_observed' &&
    !(LIFECYCLE_SHUTDOWN_REASONS as readonly string[]).includes(
      event.reason ?? '',
    )
  ) {
    throw new Error('invalid lifecycle shutdown reason');
  }
  if (event.sender !== undefined && event.sender !== 'unknown')
    throw new Error('unsupported lifecycle sender identity');
  if (
    event.supervisor !== undefined &&
    (typeof event.supervisor !== 'object' ||
      event.supervisor === null ||
      !Number.isInteger(event.supervisor.pid) ||
      event.supervisor.pid < 1 ||
      !Number.isInteger(event.supervisor.generation) ||
      event.supervisor.generation < 1)
  ) {
    throw new Error('invalid lifecycle supervisor identity');
  }
  return event;
}

function openJournal(file: string): number {
  if (!isAbsolute(file))
    throw new Error('lifecycle journal path must be absolute');
  const fd = openSync(
    file,
    constants.O_RDWR |
      constants.O_APPEND |
      constants.O_CREAT |
      (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  const info = fstatSync(fd);
  if (!info.isFile()) {
    closeSync(fd);
    throw new Error('lifecycle journal must be a regular file');
  }
  if (typeof process.getuid === 'function' && info.uid !== process.getuid()) {
    closeSync(fd);
    throw new Error('lifecycle journal must be owned by the current user');
  }
  fchmodSync(fd, 0o600);
  return fd;
}

function readExistingJournal(file: string): string {
  if (process.platform === 'win32') {
    return readWindowsPrivateFile(file, 2 ** 31 - 1).toString('utf8');
  }
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      (typeof process.getuid === 'function' && info.uid !== process.getuid()) ||
      (info.mode & 0o077) !== 0
    ) {
      throw new Error(
        'retained lifecycle journal is not a private current-user file',
      );
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// ---------------------------------------------------------------------------
// Lock algorithm core (#2646).
//
// The acquisition/reclaim algorithm is written ONCE as generator functions
// that yield their only two slow effects — sleeping and process
// birth-fingerprint lookups — to a driver. The sync driver (CLI and
// process-exit paths) interprets sleeps as `Atomics.wait` and lookups as the
// synchronous child-process probe, exactly as before; the async driver
// (server request paths) interprets sleeps as `await setTimeout` and lookups
// as the promisified probe, so a contended acquisition yields the event loop
// instead of freezing it for the whole wait. Every other correctness-bearing
// operation (linkSync publication, guard/claim election, quarantine
// compare-deletes, fsync) is fast synchronous fs work and stays inline, so
// both drivers speak the byte-identical on-disk lock/guard/claim protocol and
// sync and async holders interoperate.
//
// Birth-lookup effects carry a `source`:
// - 'lock'    → the acquisition's injectable lookup (`options.birthFingerprint`
//               when provided, else the cached default) — mirrors the old
//               `birthLookup` parameter threading.
// - 'default' → always the cached default lookup — mirrors the call sites
//               that hard-coded `processBirthFingerprint`.
// Both default paths share the short-TTL fingerprint cache in
// process-identity.mjs; `fresh: true` bypasses it (see `ownerAliveGen`).
// ---------------------------------------------------------------------------

type BirthSource = 'lock' | 'default';

// `probe` carries the own-process schedule's per-attempt budget; absent, the
// lookup uses the short arbitrary-pid default.
type BirthProbe = { timeoutMs?: number; windowsShell?: string };

type LockEffect =
  | { kind: 'sleep'; ms: number; signal?: AbortSignal }
  | {
      kind: 'birth';
      pid: number;
      source: BirthSource;
      fresh?: boolean;
      probe?: BirthProbe;
    };

type LockGen<T> = Generator<LockEffect, T, string | null | undefined>;

function* lookupBirth(
  pid: number,
  source: BirthSource,
  fresh = false,
  probe?: BirthProbe,
): LockGen<string | null> {
  return (yield { kind: 'birth', pid, source, fresh, probe }) ?? null;
}

function* sleep(ms: number, signal?: AbortSignal): LockGen<void> {
  yield { kind: 'sleep', ms, signal };
}

export type LockInspection = {
  owner: { pid: number; birth: string; token: string };
  ino: number;
  dev: number;
};

export function inspectLock(lock: string): LockInspection | null {
  let fd: number;
  try {
    fd = openSync(lock, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error('journal lock is not a regular file');
    const owner = JSON.parse(readFileSync(fd, 'utf8'));
    if (
      !owner.token ||
      !Number.isInteger(owner.pid) ||
      typeof owner.birth !== 'string' ||
      owner.birth.length === 0
    ) {
      throw new Error('journal lock metadata is invalid');
    }
    return { owner, ino: info.ino, dev: info.dev };
  } finally {
    closeSync(fd);
  }
}

/**
 * Replaces the old `lockOwnerAlive`/`ownerAliveWith` pair. A null lookup is
 * fail-safe (an owner with an unverifiable birth is treated as alive). A
 * cached MISMATCH is confirmed with a fresh probe before the owner is
 * declared dead: the cache entry could be the fingerprint of a previous
 * process that died and had its pid recycled within the TTL, and acting on it
 * would reclaim a live owner's lock.
 */
function* ownerAliveGen(
  owner: { pid: number; birth: string },
  source: BirthSource,
): LockGen<boolean> {
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  const currentBirth = yield* lookupBirth(owner.pid, source);
  if (!currentBirth || owner.birth === currentBirth) return true;
  const freshBirth = yield* lookupBirth(owner.pid, source, true);
  return !freshBirth || owner.birth === freshBirth;
}

/**
 * Read-only owner-liveness probe (exported for the lifecycle doctor's tenure
 * check, #2669). Same algorithm as the in-lock liveness checks: it runs
 * `ownerAliveGen` through the synchronous driver, so it shares the TTL
 * fingerprint cache and the fresh-probe-on-mismatch confirmation.
 */
export function lockOwnerAlive(owner: LockInspection['owner']): boolean {
  return runLockGenSync(ownerAliveGen(owner, 'default'), {});
}

/**
 * The exact name `acquireGen` gives its owner-record temporary:
 * `${path}.mutation.${randomUUID()}.tmp`. Nothing else in Station is named
 * this way, so a sweep matching it cannot reach another writer's file.
 */
const FILE_MUTATION_LOCK_TEMPORARY =
  /^.+\.mutation\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

/**
 * Far beyond any acquisition deadline (the longest, checkpoint restore, is 15
 * minutes): an acquirer removes its temporary before its deadline passes, so
 * a temporary this old has outlived every writer that could own it.
 */
export const FILE_MUTATION_LOCK_ORPHAN_MIN_AGE_MS = 24 * 60 * 60_000;

export interface FileMutationLockTemporarySweepOptions {
  minAgeMs?: number;
  /** Directory levels below `root` to visit (0 = `root` only). */
  maxDepth?: number;
  /** Directory entries examined before the sweep stops (`truncated`). */
  maxEntries?: number;
  now?: () => number;
}

export interface FileMutationLockTemporarySweep {
  removed: number;
  /** Old enough, but still hard-linked as a lock or naming a live owner. */
  retainedLive: number;
  failed: number;
  truncated: boolean;
}

/**
 * #4995: removes `*.mutation.<uuid>.tmp` lock temporaries a dead acquirer
 * left behind (a process killed, or a host that lost power, inside
 * `acquireGen`). A temporary is removed only when ALL hold:
 * - its name is exactly {@link FILE_MUTATION_LOCK_TEMPORARY};
 * - it is a regular, unlinked-elsewhere file (`nlink === 1`: a temporary
 *   that is currently the published lock is never touched);
 * - its mtime is at least `minAgeMs` old (default
 *   {@link FILE_MUTATION_LOCK_ORPHAN_MIN_AGE_MS});
 * - it does not name a live owner (an empty or unreadable record names none).
 * The walk is bounded by depth and entry count, never follows symlinks, and
 * never throws for one entry; it reports what it did and the caller decides
 * how to surface that.
 */
export async function sweepOrphanedFileMutationLockTemporaries(
  root: string,
  options: FileMutationLockTemporarySweepOptions = {},
): Promise<FileMutationLockTemporarySweep> {
  const minAgeMs = options.minAgeMs ?? FILE_MUTATION_LOCK_ORPHAN_MIN_AGE_MS;
  const maxDepth = options.maxDepth ?? 3;
  const maxEntries = options.maxEntries ?? 20_000;
  const now = options.now ?? Date.now;
  const result: FileMutationLockTemporarySweep = {
    removed: 0,
    retainedLive: 0,
    failed: 0,
    truncated: false,
  };
  let examined = 0;
  const pending: Array<{ directory: string; depth: number }> = [
    { directory: root, depth: 0 },
  ];
  while (pending.length > 0) {
    const { directory, depth } = pending.shift()!;
    let entries: Dirent[];
    try {
      entries = await readdirAsync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++examined > maxEntries) {
        result.truncated = true;
        return result;
      }
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth)
          pending.push({ directory: path, depth: depth + 1 });
        continue;
      }
      if (!entry.isFile() || !FILE_MUTATION_LOCK_TEMPORARY.test(entry.name))
        continue;
      try {
        const info = await lstatAsync(path);
        if (!info.isFile() || now() - info.mtimeMs < minAgeMs) continue;
        if (info.nlink !== 1 || (await temporaryNamesLiveOwner(path))) {
          result.retainedLive += 1;
          continue;
        }
        await unlinkAsync(path);
        result.removed += 1;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          result.failed += 1;
      }
    }
  }
  return result;
}

async function temporaryNamesLiveOwner(path: string): Promise<boolean> {
  let owner: { pid?: unknown; birth?: unknown };
  try {
    owner = JSON.parse(await readFileAsync(path, 'utf8'));
  } catch {
    // Zero bytes or a torn record: the acquirer died before it finished
    // writing who it was, so nothing can be waiting on this file.
    return false;
  }
  if (
    !Number.isInteger(owner?.pid) ||
    typeof owner.birth !== 'string' ||
    owner.birth.length === 0
  )
    return false;
  return runLockGenAsync(
    ownerAliveGen({ pid: owner.pid as number, birth: owner.birth }, 'default'),
    {},
  );
}

/**
 * Tokens of the lock, guard and claim files this process has finished with
 * and may not have removed yet. Every such file names a live owner (this
 * process), so nobody else may ever clear it: a failed removal would hold the
 * lock until this process exits. Tokens are random per file, so an entry can
 * only ever match a file this very process published, never another live
 * process's or one left by an earlier process with a reused id.
 */
const relinquished = new Set<string>();
/** Lock paths with a removal being retried in the background. */
const relinquishing = new Set<string>();
const RELINQUISH_RETRY_MIN_MS = 50;
const RELINQUISH_RETRY_MAX_MS = 1_000;

/**
 * Removes whatever of this process's relinquished files still stands at
 * `lock`. True once nothing of it blocks another acquirer.
 */
function* clearRelinquishedGen(
  lock: string,
  options: FileMutationLockOptions,
): LockGen<boolean> {
  removeRelinquishedGuard(lock);
  // Reading the claims removes this process's relinquished ones.
  const claims = yield* activeClaimsGen(lock, undefined);
  const observed = inspectLock(lock);
  if (observed && relinquished.has(observed.owner.token)) {
    yield* guardedDeleteLockGen(lock, observed, options);
    const left = inspectLock(lock);
    if (left && relinquished.has(left.owner.token)) return false;
  }
  return !claims.some((claim) => relinquished.has(claim.owner.token));
}

function removeRelinquishedGuard(lock: string): boolean {
  const guard = inspectGuard(`${lock}.guard`);
  if (!guard || !relinquished.has(guard.owner.token)) return false;
  deleteGuard(`${lock}.guard`, guard);
  return true;
}

/**
 * Keeps retrying a removal that failed, so other processes waiting for the
 * lock are not blocked until this one next wants it. The timer never keeps
 * the process alive: exiting makes the files a dead owner's, which any
 * acquirer reclaims.
 */
function retryRelinquish(
  lock: string,
  options: FileMutationLockOptions,
  cause?: unknown,
): void {
  if (relinquishing.has(lock)) return;
  relinquishing.add(lock);
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  const reason =
    cause === undefined
      ? 'another process is checking it'
      : (code ?? (cause instanceof Error ? cause.message : 'unknown error'));
  console.warn(
    `[file-lock] Could not release ${basename(lock)} (${reason}); retrying until it is released.`,
  );
  const attempt = (delayMs: number) => {
    setTimeout(async () => {
      let cleared = false;
      try {
        cleared = await runLockGenAsync(
          clearRelinquishedGen(lock, options),
          options,
        );
      } catch {
        // Reported once above; the next attempt is the handling.
      }
      if (cleared) relinquishing.delete(lock);
      else attempt(Math.min(delayMs * 2, RELINQUISH_RETRY_MAX_MS));
    }, delayMs).unref();
  };
  attempt(RELINQUISH_RETRY_MIN_MS);
}

/**
 * Writes one complete owner record to a new private file. A failed write
 * (ENOSPC, EDQUOT, EIO) closes and removes the partial file.
 */
function writeOwnerRecord(path: string, text: string): void {
  const fd = openSync(
    path,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    try {
      rmSync(path, { force: true });
    } catch {
      // Never mask why the write failed.
    }
    throw error;
  }
}

function sameLock(left: LockInspection | null, right: LockInspection): boolean {
  return Boolean(
    left &&
      left.ino === right.ino &&
      left.dev === right.dev &&
      left.owner.token === right.owner.token &&
      left.owner.pid === right.owner.pid &&
      left.owner.birth === right.owner.birth,
  );
}

function sameOptionalLock(
  left: LockInspection | null,
  right: LockInspection | null,
): boolean {
  return right === null ? left === null : sameLock(left, right);
}

export type FileMutationLockOptions = {
  timeoutMs?: number;
  claimLeaseMs?: number;
  electionMs?: number;
  birthFingerprint?: (pid: number) => string | null;
  hooks?: {
    afterStaleInspect?: (lock: string, observed: LockInspection) => void;
    afterGuardAcquired?: (lock: string, observed: LockInspection) => void;
    afterClaimPublished?: (lock: string) => void;
    afterElectionWon?: (lock: string) => void;
  };
};

type GuardInspection = LockInspection & {
  owner: LockInspection['owner'] & {
    createdAt: number;
    expiresAt: number;
    guarded: LockInspection;
  };
};

type ClaimInspection = {
  path: string;
  owner: {
    token: string;
    pid: number;
    birth: string;
    createdAt: number;
    expiresAt: number;
    guardIno: number;
    guardDev: number;
    guardToken: string;
  };
  ino: number;
  dev: number;
};

function inspectGuard(path: string): GuardInspection | null {
  const inspected = inspectLock(path) as GuardInspection | null;
  if (!inspected) return null;
  const guarded = inspected.owner.guarded;
  if (
    !Number.isFinite(inspected.owner.createdAt) ||
    !Number.isFinite(inspected.owner.expiresAt) ||
    !guarded ||
    !Number.isInteger(guarded.ino) ||
    !Number.isInteger(guarded.dev) ||
    !guarded.owner?.token ||
    !guarded.owner?.birth
  ) {
    throw new Error('lock guard metadata is invalid');
  }
  return inspected;
}

function sameGuard(
  left: GuardInspection | null,
  right: GuardInspection,
): boolean {
  return Boolean(
    left &&
      left.ino === right.ino &&
      left.dev === right.dev &&
      left.owner.token === right.owner.token &&
      left.owner.pid === right.owner.pid &&
      left.owner.birth === right.owner.birth,
  );
}

function inspectClaim(path: string): ClaimInspection | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    const owner = JSON.parse(readFileSync(fd, 'utf8'));
    if (
      !info.isFile() ||
      !owner.token ||
      !owner.birth ||
      !Number.isInteger(owner.pid) ||
      !Number.isFinite(owner.createdAt) ||
      !Number.isFinite(owner.expiresAt)
    )
      throw new Error('guard reclamation claim metadata is invalid');
    return { path, owner, ino: info.ino, dev: info.dev };
  } finally {
    closeSync(fd);
  }
}

function sameClaim(
  left: ClaimInspection | null,
  right: ClaimInspection,
): boolean {
  return Boolean(
    left &&
      left.ino === right.ino &&
      left.dev === right.dev &&
      left.owner.token === right.owner.token,
  );
}

function* deleteClaimGen(
  claim: ClaimInspection,
  source: BirthSource = 'default',
  requireExpiredDead = false,
): LockGen<void> {
  const current = inspectClaim(claim.path);
  if (!sameClaim(current, claim)) return;
  if (
    requireExpiredDead &&
    current &&
    (current.owner.expiresAt > Date.now() ||
      (yield* ownerAliveGen(current.owner, source)))
  )
    return;
  const quarantine = `${claim.path}.stale-${randomUUID()}`;
  renameSync(claim.path, quarantine);
  if (!sameClaim(inspectClaim(quarantine), claim)) {
    if (!existsSync(claim.path) && existsSync(quarantine)) {
      renameSync(quarantine, claim.path);
    }
    throw new Error('guard reclamation claim changed during cleanup');
  }
  rmSync(quarantine, { force: true });
}

function* activeClaimsGen(
  lock: string,
  guard: GuardInspection | undefined,
  source: BirthSource = 'default',
): LockGen<ClaimInspection[]> {
  const directory = `${lock}.guard.claims`;
  if (!existsSync(directory)) return [];
  const now = Date.now();
  const claims: ClaimInspection[] = [];
  for (const entry of readdirSync(directory)) {
    if (!entry.endsWith('.claim')) continue;
    const claim = inspectClaim(join(directory, entry));
    if (!claim) continue;
    if (relinquished.has(claim.owner.token)) {
      yield* deleteClaimGen(claim, source);
      relinquished.delete(claim.owner.token);
      continue;
    }
    // Expiry makes a dead claim collectible; it never revokes a live owner's authority.
    if (claim.owner.expiresAt <= now) {
      if (!(yield* ownerAliveGen(claim.owner, source))) {
        yield* deleteClaimGen(claim, source, true);
        continue;
      }
    }
    if (
      !guard ||
      (claim.owner.guardIno === guard.ino &&
        claim.owner.guardDev === guard.dev &&
        claim.owner.guardToken === guard.owner.token)
    )
      claims.push(claim);
  }
  return claims.sort(
    (left, right) =>
      left.owner.createdAt - right.owner.createdAt ||
      left.owner.token.localeCompare(right.owner.token),
  );
}

function* claimStillAuthoritativeGen(
  lock: string,
  guard: GuardInspection,
  claim: ClaimInspection,
  source: BirthSource,
): LockGen<boolean> {
  const current = inspectClaim(claim.path);
  if (!current || !sameClaim(current, claim)) return false;
  if (current.owner.pid !== process.pid) return false;
  // Own-pid compare: our own fingerprint is stable for the process lifetime,
  // so a cached value needs no fresh-probe confirmation here.
  if ((yield* lookupBirth(process.pid, source)) !== current.owner.birth)
    return false;
  if (!sameGuard(inspectGuard(`${lock}.guard`), guard)) return false;
  return sameClaim(
    (yield* activeClaimsGen(lock, guard, source))[0] ?? null,
    current,
  );
}

function publishGuard(
  lock: string,
  observed: LockInspection,
  birth: string,
): GuardInspection | null {
  const guardPath = `${lock}.guard`;
  const token = randomUUID();
  const temporary = `${guardPath}.${token}.tmp`;
  writeOwnerRecord(
    temporary,
    JSON.stringify({
      token,
      pid: process.pid,
      birth,
      createdAt: Date.now(),
      expiresAt: Date.now() + 5_000,
      guarded: observed,
    }),
  );
  try {
    linkSync(temporary, guardPath);
    // Published, but the caller holds it only once this read returns it.
    relinquished.add(token);
    const guard = inspectGuard(guardPath);
    relinquished.delete(token);
    return guard;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return null;
  } finally {
    rmSync(temporary, { force: true });
  }
}

function deleteGuard(path: string, observed: GuardInspection): void {
  // Until this returns the guard may still stand with nobody using it.
  relinquished.add(observed.owner.token);
  if (sameGuard(inspectGuard(path), observed)) moveAsideGuard(path, observed);
  relinquished.delete(observed.owner.token);
}

function moveAsideGuard(path: string, observed: GuardInspection): void {
  const quarantine = `${path}.stale-${randomUUID()}`;
  renameSync(path, quarantine);
  if (!sameGuard(inspectGuard(quarantine), observed)) {
    if (!existsSync(path) && existsSync(quarantine))
      renameSync(quarantine, path);
    throw new Error('lock guard changed during compare-delete');
  }
  rmSync(quarantine, { force: true });
}

function* reclaimOrphanGuardGen(
  lock: string,
  options: FileMutationLockOptions,
  birth: string,
): LockGen<boolean> {
  const guardPath = `${lock}.guard`;
  const guard = inspectGuard(guardPath);
  if (!guard) return true;
  if (yield* ownerAliveGen(guard.owner, 'lock')) return false;
  const directory = `${guardPath}.claims`;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const token = randomUUID();
  const claimPath = join(directory, `${token}.claim`);
  const claimTemporary = `${claimPath}.tmp`;
  const createdAt = Date.now();
  writeOwnerRecord(
    claimTemporary,
    JSON.stringify({
      token,
      pid: process.pid,
      birth,
      createdAt,
      expiresAt: createdAt + (options.claimLeaseMs ?? 250),
      guardIno: guard.ino,
      guardDev: guard.dev,
      guardToken: guard.owner.token,
    }),
  );
  try {
    linkSync(claimTemporary, claimPath);
  } finally {
    rmSync(claimTemporary, { force: true });
  }
  relinquished.add(token);
  const ownClaim = inspectClaim(claimPath);
  relinquished.delete(token);
  if (!ownClaim) throw new Error('failed to publish guard reclamation claim');
  options.hooks?.afterClaimPublished?.(lock);
  yield* sleep(options.electionMs ?? 15);
  const winner = (yield* activeClaimsGen(lock, guard, 'lock'))[0];
  if (!sameClaim(winner ?? null, ownClaim)) {
    yield* relinquishClaimGen(ownClaim);
    return false;
  }
  options.hooks?.afterElectionWon?.(lock);
  try {
    if (
      !(yield* claimStillAuthoritativeGen(lock, guard, ownClaim, 'lock')) ||
      (yield* ownerAliveGen(guard.owner, 'lock'))
    )
      return false;
    const canonical = inspectLock(lock);
    if (sameLock(canonical, guard.owner.guarded)) {
      if (
        !(yield* claimStillAuthoritativeGen(lock, guard, ownClaim, 'lock')) ||
        !sameLock(inspectLock(lock), guard.owner.guarded)
      )
        return false;
      const quarantine = `${lock}.orphan-${randomUUID()}`;
      renameSync(lock, quarantine);
      if (
        !(yield* claimStillAuthoritativeGen(lock, guard, ownClaim, 'lock')) ||
        inspectLock(lock) !== null ||
        !sameLock(inspectLock(quarantine), guard.owner.guarded)
      ) {
        if (!existsSync(lock) && existsSync(quarantine))
          renameSync(quarantine, lock);
        return false;
      }
      rmSync(quarantine, { force: true });
    }
    if (!(yield* claimStillAuthoritativeGen(lock, guard, ownClaim, 'lock')))
      return false;
    const canonicalBeforeGuardDelete = inspectLock(lock);
    if (sameLock(canonicalBeforeGuardDelete, guard.owner.guarded)) return false;
    const guardQuarantine = `${guardPath}.stale-${randomUUID()}`;
    renameSync(guardPath, guardQuarantine);
    const currentClaim = inspectClaim(ownClaim.path);
    if (
      !currentClaim ||
      !sameClaim(currentClaim, ownClaim) ||
      (yield* lookupBirth(process.pid, 'lock')) !== ownClaim.owner.birth ||
      !sameClaim(
        (yield* activeClaimsGen(lock, guard, 'lock'))[0] ?? null,
        ownClaim,
      ) ||
      !sameGuard(inspectGuard(guardQuarantine), guard) ||
      !sameOptionalLock(inspectLock(lock), canonicalBeforeGuardDelete)
    ) {
      if (!existsSync(guardPath) && existsSync(guardQuarantine)) {
        renameSync(guardQuarantine, guardPath);
      }
      return false;
    }
    rmSync(guardQuarantine, { force: true });
    return true;
  } finally {
    yield* relinquishClaimGen(ownClaim);
  }
}

function* relinquishClaimGen(claim: ClaimInspection): LockGen<void> {
  relinquished.add(claim.owner.token);
  yield* deleteClaimGen(claim);
  relinquished.delete(claim.owner.token);
}

/**
 * Own-pid birth resolution for lock/guard ownership. An injected
 * `birthFingerprint` (tests) stays single-call; the default path retries a
 * spurious null against a live process (#1057) on the same own-process
 * schedule as `resolveOwnProcessIdentity` — on Windows its long cold-start
 * budget and pwsh retry (#2675) — but through the driver so the async
 * acquisition path probes without blocking the event loop. Only this own-pid
 * lookup gets the long budget; in-loop reclaim lookups stay short.
 */
function* ownBirthGen(
  options: FileMutationLockOptions,
): LockGen<string | null> {
  if (options.birthFingerprint) {
    return yield* lookupBirth(process.pid, 'lock');
  }
  const schedule = ownProcessBirthProbeSchedule();
  for (const [attempt, probe] of schedule.attempts.entries()) {
    const birth = yield* lookupBirth(process.pid, 'default', false, probe);
    if (birth) return birth;
    // A dead process legitimately has no fingerprint — that null is the
    // correct answer and must not be retried away.
    if (!processExists(process.pid)) return null;
    if (attempt < schedule.attempts.length - 1)
      yield* sleep(schedule.retryDelayMs);
  }
  return null;
}

/**
 * This computer did not say when this very process started, however long it
 * was asked. A lock without it could not be told from somebody else's, so
 * none is taken. For a person first; what was asked is the cause.
 */
export class OwnStartTimeUnknownError extends Error {
  readonly name = 'OwnStartTimeUnknownError';
  constructor(cause: Error) {
    super(
      'Station can’t safely use its data right now: this computer is too busy, or something keeps Station from looking up its own process. Try again in a moment.',
      { cause },
    );
  }
}

function missingOwnBirthError(
  purpose: 'guard' | 'lock',
  options: FileMutationLockOptions,
): Error {
  const probe = options.birthFingerprint
    ? 'injected birth fingerprint'
    : describeProcessBirthProbe();
  const failures = options.birthFingerprint
    ? ''
    : describeRecentProcessBirthProbeFailures(process.pid);
  const technical = new Error(
    `process birth fingerprint is required for ${purpose} ownership: ${probe} returned no start time for pid ${process.pid}${failures ? ` (${failures})` : ''}`,
  );
  return new OwnStartTimeUnknownError(technical);
}

function* guardedDeleteLockGen(
  lock: string,
  observed: LockInspection,
  options: FileMutationLockOptions,
): LockGen<boolean> {
  if ((yield* activeClaimsGen(lock, undefined)).length > 0) return false;
  // Own-pid, fail-closed: retry spurious lookup failures (#1057). Injected
  // fingerprints (tests) stay single-call.
  const birth = yield* ownBirthGen(options);
  if (!birth) throw missingOwnBirthError('guard', options);
  const guardPath = `${lock}.guard`;
  const guard = publishGuard(lock, observed, birth);
  if (!guard) return false;
  try {
    options.hooks?.afterGuardAcquired?.(lock, observed);
    if (!sameGuard(inspectGuard(guardPath), guard)) return false;
    if (!sameLock(inspectLock(lock), observed)) return false;
    const quarantine = `${lock}.stale-${randomUUID()}`;
    renameSync(lock, quarantine);
    const moved = inspectLock(quarantine);
    if (!sameLock(moved, observed)) {
      if (!existsSync(lock) && existsSync(quarantine))
        renameSync(quarantine, lock);
      throw new Error('journal lock changed during compare-delete');
    }
    // Gone from its published name, which is all that ever held it.
    relinquished.delete(observed.owner.token);
    rmSync(quarantine, { force: true });
    return true;
  } finally {
    deleteGuard(guardPath, guard);
  }
}

function* deletePublishedUnderExistingGuardGen(
  lock: string,
  owned: LockInspection,
): LockGen<void> {
  if (
    (!existsSync(`${lock}.guard`) &&
      (yield* activeClaimsGen(lock, undefined)).length === 0) ||
    !sameLock(inspectLock(lock), owned)
  )
    return;
  const quarantine = `${lock}.aborted-${randomUUID()}`;
  renameSync(lock, quarantine);
  if (!sameLock(inspectLock(quarantine), owned)) {
    if (!existsSync(lock) && existsSync(quarantine))
      renameSync(quarantine, lock);
    throw new Error('published lock changed during guarded abort');
  }
  rmSync(quarantine, { force: true });
}

function* acquireGen(
  lock: string,
  options: FileMutationLockOptions,
  signal?: AbortSignal,
): LockGen<LockInspection> {
  signal?.throwIfAborted();
  const timeoutMs = options.timeoutMs ?? 10_000;
  // Own-pid, fail-closed: retry spurious lookup failures (#1057). Injected
  // fingerprints (tests) stay single-call; the in-loop reclaim lookups stay
  // single-attempt (their null is fail-safe).
  const birth = yield* ownBirthGen(options);
  signal?.throwIfAborted();
  if (!birth) throw missingOwnBirthError('lock', options);
  const token = randomUUID();
  const temporary = `${lock}.${token}.tmp`;
  const deadline = Date.now() + timeoutMs;
  // #4995: this temporary carries the candidate owner record and is hard-
  // linked onto `lock` to publish it. Every exit — success, deadline, or an
  // error thrown anywhere below (a failed write, a non-EEXIST link error, a
  // compare-delete that refused) — removes it; before, only the success and
  // deadline paths did, and each other failure left one
  // `<file>.mutation.<uuid>.tmp` behind for good. A process that dies inside
  // this function still leaves one; `sweepOrphanedFileMutationLockTemporaries`
  // reclaims those at startup.
  try {
    writeLockTemporary(temporary, birth, token);
    return yield* acquireWithTemporaryGen(
      lock,
      temporary,
      birth,
      deadline,
      options,
      signal,
    );
  } catch (error) {
    // The caller gets no release function, so whatever this attempt
    // published is this function's to give back.
    if (mayHavePublished(lock, token)) relinquished.add(token);
    if (relinquishedStands(lock)) retryRelinquish(lock, options, error);
    throw error;
  } finally {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Never mask the acquisition's own outcome; the startup sweep is the
      // backstop for a temporary this could not remove.
    }
  }
}

/** Whether a file this process relinquished may still block `lock`. */
function relinquishedStands(lock: string): boolean {
  if (relinquished.size === 0) return false;
  try {
    return (
      relinquished.has(inspectLock(lock)?.owner.token ?? '') ||
      relinquished.has(inspectGuard(`${lock}.guard`)?.owner.token ?? '') ||
      [...relinquished].some((token) =>
        existsSync(join(`${lock}.guard.claims`, `${token}.claim`)),
      )
    );
  } catch {
    return true;
  }
}

function mayHavePublished(lock: string, token: string): boolean {
  try {
    return inspectLock(lock)?.owner.token === token;
  } catch {
    return true;
  }
}

function writeLockTemporary(
  temporary: string,
  birth: string,
  token: string,
): void {
  writeOwnerRecord(
    temporary,
    `${JSON.stringify({
      version: 1,
      pid: process.pid,
      birth,
      token,
      acquiredAt: new Date().toISOString(),
    })}\n`,
  );
}

function* acquireWithTemporaryGen(
  lock: string,
  temporary: string,
  birth: string,
  deadline: number,
  options: FileMutationLockOptions,
  signal?: AbortSignal,
): LockGen<LockInspection> {
  while (true) {
    signal?.throwIfAborted();
    if (existsSync(`${lock}.guard`)) {
      try {
        if (removeRelinquishedGuard(lock)) continue;
        if (yield* reclaimOrphanGuardGen(lock, options, birth)) continue;
      } catch {
        // Invalid or unverifiable guard ownership fails closed.
      }
      signal?.throwIfAborted();
      if (Date.now() >= deadline) {
        throw new Error('lifecycle journal lock guard is held');
      }
      yield* sleep(10, signal);
      continue;
    }
    const activeClaims = yield* activeClaimsGen(lock, undefined);
    signal?.throwIfAborted();
    if (activeClaims.length > 0) {
      if (Date.now() >= deadline) {
        throw new Error('lifecycle journal guard reclamation is active');
      }
      yield* sleep(10, signal);
      continue;
    }
    try {
      linkSync(temporary, lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let observed: LockInspection | null = null;
      try {
        observed = inspectLock(lock);
      } catch {
        // Atomic publication makes this transient; retry rather than reclaim.
      }
      if (
        observed &&
        (relinquished.has(observed.owner.token) ||
          !(yield* ownerAliveGen(observed.owner, 'default')))
      ) {
        signal?.throwIfAborted();
        options.hooks?.afterStaleInspect?.(lock, observed);
        yield* guardedDeleteLockGen(lock, observed, options);
        continue;
      }
      signal?.throwIfAborted();
      if (Date.now() >= deadline) {
        throw new Error('lifecycle journal lock is held by a live process');
      }
      yield* sleep(10, signal);
      continue;
    }
    const owned = inspectLock(lock);
    if (!owned) throw new Error('published lifecycle lock disappeared');
    if (
      existsSync(`${lock}.guard`) ||
      (yield* activeClaimsGen(lock, undefined)).length > 0
    ) {
      while (
        (existsSync(`${lock}.guard`) ||
          (yield* activeClaimsGen(lock, undefined)).length > 0) &&
        Date.now() < deadline
      ) {
        yield* sleep(10);
      }
      if (sameLock(inspectLock(lock), owned)) {
        yield* guardedDeleteLockGen(lock, owned, options);
      }
      if (Date.now() >= deadline && sameLock(inspectLock(lock), owned)) {
        yield* deletePublishedUnderExistingGuardGen(lock, owned);
        throw new Error('lifecycle journal lock guard is held');
      }
      continue;
    }
    return owned;
  }
}

function resolveBirthEffectSync(
  effect: Extract<LockEffect, { kind: 'birth' }>,
  options: FileMutationLockOptions,
): string | null {
  if (effect.source === 'lock' && options.birthFingerprint)
    return options.birthFingerprint(effect.pid);
  return lookupProcessBirthFingerprintCached(effect.pid, {
    fresh: effect.fresh,
    ...effect.probe,
  });
}

function runLockGenSync<T>(
  generator: LockGen<T>,
  options: FileMutationLockOptions,
): T {
  let step = generator.next();
  while (!step.done) {
    const effect = step.value;
    if (effect.kind === 'sleep') {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, effect.ms);
      step = generator.next();
      continue;
    }
    let birth: string | null;
    try {
      birth = resolveBirthEffectSync(effect, options);
    } catch (error) {
      step = generator.throw(error);
      continue;
    }
    step = generator.next(birth);
  }
  return step.value;
}

async function runLockGenAsync<T>(
  generator: LockGen<T>,
  options: FileMutationLockOptions,
): Promise<T> {
  let step = generator.next();
  while (!step.done) {
    const effect = step.value;
    if (effect.kind === 'sleep') {
      try {
        await sleepAsync(effect.ms, undefined, { signal: effect.signal });
      } catch (error) {
        step = generator.throw(
          effect.signal?.aborted ? effect.signal.reason : error,
        );
        continue;
      }
      step = generator.next();
      continue;
    }
    let birth: string | null;
    try {
      birth =
        effect.source === 'lock' && options.birthFingerprint
          ? options.birthFingerprint(effect.pid)
          : await lookupProcessBirthFingerprintCachedAsync(effect.pid, {
              fresh: effect.fresh,
              ...effect.probe,
            });
    } catch (error) {
      step = generator.throw(error);
      continue;
    }
    step = generator.next(birth);
  }
  return step.value;
}

export function acquireFileMutationLock(
  lock: string,
  options: FileMutationLockOptions = {},
): () => void {
  const owned = runLockGenSync(acquireGen(lock, options), options);
  return () => {
    relinquished.add(owned.owner.token);
    try {
      if (runLockGenSync(clearRelinquishedGen(lock, options), options))
        relinquished.delete(owned.owner.token);
      else retryRelinquish(lock, options);
    } catch (error) {
      retryRelinquish(lock, options, error);
    }
  };
}

/**
 * The seam a store injects its cross-process mutation lock through.
 *
 * Async-compatible (archive#2646): the default every store uses is
 * {@link acquireFileMutationLockAsync}, so a contended acquisition yields the
 * event loop — but the union also admits the SYNCHRONOUS shape, because a
 * sync test fake stays assignable (awaiting a non-promise is a no-op) and
 * {@link acquireFileMutationLock} still satisfies it.
 */
export type FileMutationLock = (
  lockPath: string,
) => (() => void | Promise<void>) | Promise<() => void | Promise<void>>;

/**
 * Async twin of `acquireFileMutationLock` (#2646): same algorithm, same
 * on-disk lock/guard/claim protocol (sync and async holders interoperate),
 * same deadline semantics and error messages — but a contended acquisition
 * awaits its retry sleeps and performs its process-liveness probes with the
 * promisified child-process probe, so the server's event loop keeps serving
 * requests while this caller waits. Server-side request/boot paths should
 * prefer this variant; short-lived CLI and process-exit paths may keep the
 * sync form. An AbortSignal cancels admission before publication. Once a
 * publication or guard transaction begins, its cleanup runs to completion.
 * A successful acquisition always requires release, even after abort.
 */
export async function acquireFileMutationLockAsync(
  lock: string,
  options: FileMutationLockOptions & { signal?: AbortSignal } = {},
): Promise<() => Promise<void>> {
  const owned = await runLockGenAsync(
    acquireGen(lock, options, options.signal),
    options,
  );
  return async () => {
    relinquished.add(owned.owner.token);
    try {
      if (await runLockGenAsync(clearRelinquishedGen(lock, options), options))
        relinquished.delete(owned.owner.token);
      else retryRelinquish(lock, options);
    } catch (error) {
      retryRelinquish(lock, options, error);
    }
  };
}

function acquireJournalLock(
  file: string,
  options: FileMutationLockOptions = {},
): () => void {
  return acquireFileMutationLock(`${file}.lock`, options);
}

function copyDescriptor(source: number, target: number): void {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let position = 0;
  while (true) {
    const count = readSync(source, buffer, 0, buffer.length, position);
    if (count === 0) break;
    let written = 0;
    while (written < count)
      written += writeSync(target, buffer, written, count - written);
    position += count;
  }
}

function rotateDescriptor(file: string, fd: number): void {
  const opened = fstatSync(fd);
  const temporary = join(
    dirname(file),
    `.lifecycle-journal-${randomUUID()}.tmp`,
  );
  let tempFd: number | null = null;
  try {
    tempFd = openSync(
      temporary,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    copyDescriptor(fd, tempFd);
    fsyncSync(tempFd);
    closeSync(tempFd);
    tempFd = null;
    renameSync(temporary, `${file}.previous`);
    // `.previous` is durable HISTORY — readJournal reads it back alongside the
    // live file — so unlike this module's link-based guard claims it is not
    // ephemeral coordination that a dead process takes with it. Without this
    // a power loss after the rename loses the rotated half of the journal and
    // the reader just sees a shorter history (station#3215 delta review).
    fsyncDirectorySync(dirname(file));
    const current = lstatSync(file);
    if (
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.ino !== opened.ino ||
      current.dev !== opened.dev
    ) {
      throw new Error('lifecycle journal pathname changed during rotation');
    }
    // libuv can't ftruncate a descriptor opened with O_APPEND on Windows
    // (EPERM) - open a separate, non-append descriptor to the same file
    // just for the truncate. O_APPEND always seeks to end-of-file before
    // each write at the OS level, so the original `fd` needs no position
    // adjustment once the file is empty.
    const truncateFd = openSync(file, constants.O_RDWR);
    try {
      ftruncateSync(truncateFd, 0);
      fsyncSync(truncateFd);
    } finally {
      closeSync(truncateFd);
    }
  } finally {
    if (tempFd !== null) closeSync(tempFd);
    rmSync(temporary, { force: true });
  }
}

export function appendLifecycleEvent(
  file: string,
  input: Omit<LifecycleEvent, 'version' | 'eventId'> & {
    version?: 1;
    eventId?: string;
  },
  options: {
    maxBytes?: number;
    lockTimeoutMs?: number;
    lockOptions?: FileMutationLockOptions;
  } = {},
): LifecycleEvent {
  const event = parseLifecycleEvent({
    ...input,
    eventId: input.eventId ?? randomUUID(),
    version: LIFECYCLE_EVENT_VERSION,
  });
  const line = `${JSON.stringify(event)}\n`;
  const release = acquireJournalLock(file, {
    ...options.lockOptions,
    timeoutMs: options.lockTimeoutMs ?? options.lockOptions?.timeoutMs,
  });
  let fd: number | null = null;
  try {
    if (process.platform === 'win32') {
      if (!isAbsolute(file))
        throw new Error('lifecycle journal path must be absolute');
      appendWindowsPrivateJournal(
        file,
        line,
        options.maxBytes ?? DEFAULT_LIFECYCLE_JOURNAL_MAX_BYTES,
      );
      return event;
    }
    fd = openJournal(file);
    if (
      fstatSync(fd).size + Buffer.byteLength(line) >
      (options.maxBytes ?? DEFAULT_LIFECYCLE_JOURNAL_MAX_BYTES)
    ) {
      rotateDescriptor(file, fd);
    }
    writeSync(fd, line);
    fsyncSync(fd);
  } finally {
    if (fd !== null) closeSync(fd);
    release();
  }
  return event;
}

export function readLifecycleEvents(
  file: string,
  limit = 200,
): LifecycleEvent[] {
  const release = acquireJournalLock(file);
  try {
    const sources = [`${file}.previous`, file]
      .filter((candidate) => existsSync(candidate))
      .flatMap((candidate) => readExistingJournal(candidate).split('\n'));
    const seen = new Set<string>();
    return sources
      .filter(Boolean)
      .map((line) => parseLifecycleEvent(JSON.parse(line)))
      .filter((event) => {
        const key = event.eventId ?? JSON.stringify(event);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(-Math.max(1, limit));
  } finally {
    release();
  }
}

function sameIdentity(
  event: LifecycleEvent,
  identity: LifecycleIdentity,
): boolean {
  if (
    event.instanceId !== identity.instanceId ||
    event.bootId !== identity.bootId
  )
    return false;
  // A supervised generation's own pid and build change at each handoff; it
  // belongs to the instance its supervisor runs (see LifecycleSupervisor).
  if (event.supervisor) return event.supervisor.pid === identity.pid;
  return event.sha === identity.sha && event.pid === identity.pid;
}

/**
 * The events that speak for how the instance ended. Under the supervisor
 * every generation before the newest one drained for a handoff (or crashed
 * and was restarted): its exit is not the instance's. Events the CLI wrote
 * (start, stop intents and results) carry no generation and always count.
 */
function instanceEvents(matching: LifecycleEvent[]): LifecycleEvent[] {
  let newest = 0;
  for (const event of matching)
    newest = Math.max(newest, event.supervisor?.generation ?? 0);
  return matching.filter(
    (event) => !event.supervisor || event.supervisor.generation === newest,
  );
}

export function classifyLifecycleExit(
  events: LifecycleEvent[],
  identity: LifecycleIdentity,
): {
  classification: ExitClassification;
  event: LifecycleEvent | null;
  intent: StopIntent | null;
  sender: 'unknown';
} {
  const matching = instanceEvents(
    events.filter((event) => sameIdentity(event, identity)),
  );
  const intentEvent = [...matching]
    .reverse()
    .find((event) => event.type === 'stop_intent');
  const intent = intentEvent?.intent ?? null;
  const actual =
    [...matching]
      .reverse()
      .find(
        (event) =>
          event.type === 'process_exit' || event.type === 'shutdown_observed',
      ) ?? null;
  const observedSignal = [...matching]
    .reverse()
    .find(
      (event) =>
        event.type === 'shutdown_observed' &&
        (event.reason === 'SIGINT' || event.reason === 'SIGTERM'),
    );
  const expected: Partial<Record<StopIntent, ExitClassification>> = {
    promotion: 'expected_promotion',
    operator_stop: 'operator_stop',
    recovery: 'expected_recovery_stop',
    rollback: 'expected_rollback',
  };
  const result = intentEvent?.operationId
    ? matching.find(
        (event) =>
          event.type === 'stop_result' &&
          event.operationId === intentEvent.operationId,
      )
    : undefined;
  const actualAt = actual ? Date.parse(actual.timestamp) : Number.NaN;
  const intentValid =
    Boolean(intent && intentEvent?.operationId) &&
    (result?.result === 'completed' || result?.result === 'already_absent') &&
    Number.isFinite(actualAt) &&
    actualAt >= Date.parse(intentEvent!.timestamp) &&
    actualAt <= Date.parse(result!.timestamp) &&
    actualAt <= Date.parse(intentEvent!.expiresAt!);
  if (intentValid)
    return {
      classification: expected[intent!]!,
      event: actual,
      intent,
      sender: 'unknown',
    };
  if (!actual)
    return {
      classification: 'crash_unobserved',
      event: null,
      intent: null,
      sender: 'unknown',
    };
  const supervisorShutdown = [...matching]
    .reverse()
    .find(
      (event) =>
        event.type === 'shutdown_observed' &&
        (event.reason === 'supervisor_drain' ||
          event.reason === 'supervisor_disconnect'),
    );
  // A drain the supervisor asked for ends in exit 0; a non-zero exit after
  // it is a crash. A lost supervisor channel exits 1 by design, so any
  // unsignalled exit after it is that disconnect.
  const drainedCleanly =
    supervisorShutdown?.reason === 'supervisor_drain' &&
    (actual.type !== 'process_exit' || actual.exitCode === 0);
  if (
    supervisorShutdown &&
    !actual.signal &&
    (supervisorShutdown.reason === 'supervisor_disconnect' || drainedCleanly)
  ) {
    return {
      classification:
        supervisorShutdown.reason === 'supervisor_drain'
          ? 'supervisor_drain'
          : 'supervisor_disconnect',
      event: actual,
      intent: null,
      sender: 'unknown',
    };
  }
  if (observedSignal || actual.signal) {
    return {
      classification: 'unexpected_signal',
      event: actual,
      intent: null,
      sender: 'unknown',
    };
  }
  return {
    classification: 'crash',
    event: actual,
    intent: null,
    sender: 'unknown',
  };
}
