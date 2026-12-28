import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  emptyStationProfileStore,
  isStationProfileStore,
  type StationProfile,
  type StationProfileConfigurationState,
  type StationProfileCredentialRef,
  type StationProfileLocalService,
  type StationProfileSetupSource,
  type StationProfileStore,
} from '@kontourai/station-contracts';
import {
  fsyncDirectorySync,
  renamePathSyncRetrying,
} from '@kontourai/station-shared/fs-windows-compat';
import {
  lookupProcessBirthFingerprint,
  resolveOwnProcessIdentity,
} from '@kontourai/station-shared/process-identity';
import { resolveStationRoot } from '@kontourai/station-shared/runtime-path-resolver';
import { assertCredentialTransportAllowed } from './profile-credentials.js';
import {
  assertWindowsPathsTrusted,
  ensureWindowsDirectoriesTrusted,
  hardenWindowsPathsTrusted,
  runWindowsTrustCommand as windowsTrustRun,
} from './windows-path-trust.js';

function ensureWindowsProfileDirectories(home: string): void {
  ensureWindowsDirectoriesTrusted(windowsTrustRun, [
    home,
    join(home, 'config'),
  ]);
}

export const MAX_PROFILE_NAME_LENGTH = 64;
/** Another process holds the saved Stations, or one that ended just did. */
export const PROFILE_STORE_BUSY_CODE = 'PROFILE_STORE_BUSY';
const PROFILE_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const PROFILE_STORE_LOCK_STALE_MS = 5 * 60 * 1_000;
// How long a cold start keeps retrying while a LIVE sibling holds genesis
// (the deadline stops new retries; see the store-lock bound below for what can
// run past it). Wall-clock, not an attempt count: the winner's publication is several file and directory
// fsyncs, which on a busy or slow disk can outlast any fixed number of 10ms
// naps. 100 of them lasted about 3s on macOS (measured), where each nap also
// spawns `ps` for the stale-lock check, and less on Linux, where that check
// is a /proc read.
const PROFILE_STORE_GENESIS_WAIT_MS = 10_000;
// How long a write keeps retrying the profiles.json lock while a LIVE holder
// has it. The same wall-clock bound as genesis, for the same reason, and the
// same bound the native Desktop uses for this lock (src-desktop
// `PROFILE_LOCK_WAIT`): a CLI write racing a Desktop write must not lose
// merely because it arrived second. Both bounds stop new retries; a call can
// still run past them by a probe already in flight plus the final probe
// taken at expiry.
const PROFILE_STORE_LOCK_WAIT_MS = 10_000;
// The stale-lock probe creates and fsyncs a guard lock and, on macOS, spawns
// `ps` for the owner's birth. Running it on every 10ms nap competes with the
// very holder being waited for, so contention probes once immediately (a dead
// holder is still reclaimed at once) and then at this interval, plus once
// more before giving up. A holder that dies mid-wait is reclaimed within it.
const PROFILE_STORE_RECLAIM_PROBE_INTERVAL_MS = 250;
const PROFILE_STORE_LOCK_NAP_MS = 10;
const PROFILE_STORE_WRITE_TRIES = 3;

interface ProfileStoreLockTiming {
  genesisWaitMs: number;
  storeWaitMs: number;
  reclaimProbeIntervalMs: number;
}
const DEFAULT_PROFILE_STORE_LOCK_TIMING: Readonly<ProfileStoreLockTiming> =
  Object.freeze({
    genesisWaitMs: PROFILE_STORE_GENESIS_WAIT_MS,
    storeWaitMs: PROFILE_STORE_LOCK_WAIT_MS,
    reclaimProbeIntervalMs: PROFILE_STORE_RECLAIM_PROBE_INTERVAL_MS,
  });
let profileStoreLockTiming: ProfileStoreLockTiming = {
  ...DEFAULT_PROFILE_STORE_LOCK_TIMING,
};
let onReclaimProbeForTests:
  | ((path: string, reclaimed: boolean) => void)
  | undefined;
let profileLockOwnerBirth: { pid: number; birth: string } | undefined;

/**
 * Test-only seam: shorten the lock waits, observe stale-lock probes, and drop
 * the cached owner birth. Call with no argument to restore production values.
 */
export function setProfileStoreLockTimingForTests(
  overrides: Partial<ProfileStoreLockTiming> & {
    /** Called after each stale-lock probe with whether it reclaimed. */
    onReclaimProbe?: (path: string, reclaimed: boolean) => void;
  } = {},
): void {
  const { onReclaimProbe, ...timing } = overrides;
  profileStoreLockTiming = { ...DEFAULT_PROFILE_STORE_LOCK_TIMING, ...timing };
  onReclaimProbeForTests = onReclaimProbe;
  profileLockOwnerBirth = undefined;
}

function napSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}
// This root-scoped record survives a missing/moved config directory. Both the
// CLI and the native desktop check the same bytes before ever recreating the
// shared profile document.
const PROFILE_STORE_GENESIS_MARKER = '.station-profile-store-v1';
const PROFILE_STORE_GENESIS_SIGNATURE = 'station-profile-store-v1\n';

interface LegacyProfileStoreLock {
  schemaVersion: 1;
  pid: number;
  createdAt: number;
}

/** v2 binds a lock to the exact process incarnation, not only its PID. */
interface ProfileStoreLock {
  schemaVersion: 2;
  pid: number;
  birth: string;
  createdAt: number;
}

type ParsedProfileStoreLock = LegacyProfileStoreLock | ProfileStoreLock;

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasValidLockCommonFields(
  value: Record<string, unknown>,
): value is Record<string, unknown> & { pid: number; createdAt: number } {
  return (
    typeof value.pid === 'number' &&
    Number.isSafeInteger(value.pid) &&
    value.pid > 0 &&
    typeof value.createdAt === 'number' &&
    Number.isSafeInteger(value.createdAt) &&
    value.createdAt >= 0
  );
}

/** Shared native/CLI metadata location. It deliberately contains no secret. */
export function profilesPath(home: string = resolveStationRoot()): string {
  return join(home, 'config', 'profiles.json');
}

function profileStoreGenesisMarkerPath(home: string): string {
  return join(home, PROFILE_STORE_GENESIS_MARKER);
}

/** The root carries the durable missing-store fence, so it is a trust boundary too. */
function ensureTrustedProfileStoreRoot(home: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  assertWindowsPathsTrusted(windowsTrustRun, [
    { kind: 'directory', path: home },
  ]);
  const info = lstatSync(home);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (typeof process.getuid === 'function' && info.uid !== process.getuid())
  ) {
    throw new Error('saved Station root is not an owner-controlled directory');
  }
  if (typeof process.getuid === 'function') {
    chmodSync(home, 0o700);
    const hardened = lstatSync(home);
    if (
      !hardened.isDirectory() ||
      hardened.isSymbolicLink() ||
      hardened.uid !== process.getuid() ||
      (hardened.mode & 0o077) !== 0
    ) {
      throw new Error('saved Station root could not be secured owner-only');
    }
  }
}

function profileStoreGenesisMarkerExists(home: string): boolean {
  ensureTrustedProfileStoreRoot(home);
  const marker = profileStoreGenesisMarkerPath(home);
  try {
    const initial = lstatSync(marker);
    if (!initial.isFile() || initial.isSymbolicLink()) {
      throw new Error(
        'saved Station genesis marker is invalid or not owner-controlled',
      );
    }
    assertWindowsPathsTrusted(windowsTrustRun, [
      { kind: 'file', path: marker },
    ]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  let descriptor: number | undefined;
  try {
    descriptor = openSync(
      marker,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new Error(
      `saved Station genesis marker could not be read safely: ${(error as Error).message}`,
    );
  }
  try {
    const info = fstatSync(descriptor);
    if (
      !info.isFile() ||
      (typeof process.getuid === 'function' &&
        (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)) ||
      readFileSync(descriptor, 'utf8') !== PROFILE_STORE_GENESIS_SIGNATURE
    ) {
      throw new Error(
        'saved Station genesis marker is invalid or not owner-controlled',
      );
    }
  } finally {
    closeSync(descriptor);
  }
  return true;
}

/**
 * Entries of a root that are never saved-Station history: what the system's
 * file browsers leave, and installed releases and prebuilt-archive lifecycle
 * state (#2675), which are installer and process bookkeeping.
 */
function isBookkeeping(entry: string, info: Stats): boolean {
  // `lstat`: a link is neither a file nor a directory here.
  return info.isFile()
    ? ['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(entry)
    : info.isDirectory() && (entry === 'installs' || entry === 'state');
}

/**
 * The list's lock, its guard, or a temporary of either. The desktop app takes
 * the lock in the background while a first start is under way, and a process
 * that ended may have left one. It never says that a list was there.
 */
function isListLock(home: string, name: string): boolean {
  const path = join(dirname(profilesPath(home)), name);
  const lock = basename(lockPath(home));
  const rest = [reclaimGuardPathForLock(lock), lock]
    .filter((known) => name.startsWith(known))
    .map((known) => name.slice(known.length))[0];
  return (
    rest !== undefined &&
    (rest === '' || TEMPORARY_SUFFIX.test(rest)) &&
    // It may be released at this very moment.
    (lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? true)
  );
}

/** A markerless root may be born only before any runtime/cutover state exists. */
function profileStoreGenesisAdmissible(home: string): boolean {
  if (!existsSync(home)) return true;
  const root = lstatSync(home);
  if (!root.isDirectory() || root.isSymbolicLink()) return false;
  return readdirSync(home).every((entry) => {
    const candidate = lstatSync(join(home, entry));
    if (isBookkeeping(entry, candidate)) return true;
    if (!candidate.isDirectory() || candidate.isSymbolicLink()) return false;
    // CLI setup creates an empty config parent before first metadata
    // publication. It is not history by itself; any content but a lock is.
    if (entry === 'config')
      return readdirSync(join(home, entry)).every((name) =>
        isListLock(home, name),
      );
    // Homes in which no Station ever ran are no history either.
    return entry === 'instances' && holdsOnlyIdentities(join(home, entry));
  });
}

/** What setting up a Station's identity writes into `<home>/security/`. */
const IDENTITY_FILE =
  /^(environment\.json|revision-evidence-[0-9a-f-]{36}\.key|station-groups(-activated)?\.json)$/;

/**
 * Whether the homes below `instances/` hold identities and nothing else.
 * `station environment show` once wrote one into a home that no Station had
 * used, which then kept the first saved Station from being stored. A Station
 * that ran leaves more. (`holds_only_identities` in src-desktop/src/lib.rs.)
 */
function holdsOnlyIdentities(directory: string): boolean {
  const entries = readdirSync(directory);
  // An empty home is what a removed Station leaves, so it still counts.
  if (entries.length === 0) return false;
  return entries.every((entry) => {
    const stats = lstatSync(join(directory, entry));
    if (stats.isDirectory()) return holdsOnlyIdentities(join(directory, entry));
    return (
      stats.isFile() &&
      basename(directory) === 'security' &&
      IDENTITY_FILE.test(entry)
    );
  });
}

const TEMPORARY_SUFFIX =
  /^\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

/**
 * Creates an owner-only file at `path` with all of `contents`, or returns
 * false when something is already there. It is written and protected under a
 * temporary name and then linked into place, so a process ended at any moment
 * leaves either no file or a whole one. On Windows the protection step starts
 * PowerShell and can take seconds.
 *
 * This needs a file system with hard links, as the Station home's own locks
 * and the desktop app's first start do. A process ended between the link and
 * the removal leaves a second name; see `removeGenesisTemporaries`.
 */
function createWholeOwnerOnlyFile(path: string, contents: string): boolean {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(
      temporary,
      fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_EXCL |
        (fsConstants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      fchmodSync(fd, 0o600);
      hardenWindowsPathsTrusted(windowsTrustRun, [
        { kind: 'file', path: temporary },
      ]);
      writeFileSync(fd, contents, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(temporary, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Removes the temporaries of `path` that ended processes left behind. Callers
 * pass a minimum age unless they hold the lock every writer of `path` takes.
 */
function removeLeftTemporaries(path: string, minAgeMs: number): void {
  const directory = dirname(path);
  if (!existsSync(directory)) return;
  for (const name of readdirSync(directory)) {
    if (
      !name.startsWith(basename(path)) ||
      !TEMPORARY_SUFFIX.test(name.slice(basename(path).length))
    )
      continue;
    const temporary = join(directory, name);
    const info = lstatSync(temporary, { throwIfNoEntry: false });
    if (info?.isFile() && Date.now() - info.mtimeMs >= minAgeMs)
      rmSync(temporary, { force: true });
  }
}

function writeProfileStoreGenesisMarker(home: string): void {
  ensureTrustedProfileStoreRoot(home);
  const marker = profileStoreGenesisMarkerPath(home);
  if (existsSync(marker)) {
    profileStoreGenesisMarkerExists(home);
    return;
  }
  if (!createWholeOwnerOnlyFile(marker, PROFILE_STORE_GENESIS_SIGNATURE)) {
    profileStoreGenesisMarkerExists(home);
    return;
  }
  // A file fsync does not make its newly-created directory entry durable on
  // POSIX. Persist both the root entry and (when the root was just born) its
  // parent.
  fsyncDirectorySync(home);
  // `/tmp` is a lexical symlink to `/private/tmp` on macOS. Fsync the
  // resolved parent.
  fsyncDirectorySync(realpathSync(dirname(home)));
}

function withProfileStoreGenesisLock<T>(home: string, callback: () => T): T {
  const root = resolve(home);
  const parent = dirname(root);
  const path = join(
    parent,
    `.${basename(root)}.station-profile-store-genesis.json.lock`,
  );
  // The parent is the existing user-owned directory that contains the root;
  // never create config/ merely to coordinate genesis.
  // A live sibling Desktop or CLI initializer may not yet have published its
  // marker/document. Wait boundedly for that winner rather than turning a
  // healthy three-channel cold start into a spurious failure.
  const lock = acquireExclusiveProfileStoreLockWithin(
    path,
    profileStoreLockTiming.genesisWaitMs,
  );
  if (!lock) {
    throw Object.assign(
      new Error(
        lockThatStays(path) ??
          'saved Station genesis is busy; retry after the other client finishes.',
      ),
      { code: PROFILE_STORE_BUSY_CODE },
    );
  }
  try {
    return callback();
  } finally {
    try {
      releaseProfileStoreLock(lock);
    } catch {
      // A retained lock is a safe retryable fence.
    }
  }
}

/** The desktop app's first start writes its empty list under this name first. */
const DESKTOP_GENESIS_TEMPORARY =
  /^\.profiles-genesis-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

/**
 * Removes what a first start, here or in the desktop app, left under temporary
 * names. Both write them only under the genesis lock, which the caller holds,
 * so their age does not matter.
 */
function removeGenesisTemporaries(home: string): void {
  removeLeftTemporaries(profilesPath(home), 0);
  removeLeftTemporaries(profileStoreGenesisMarkerPath(home), 0);
}

/**
 * After the repair, for which an unfinished one is evidence, and never beside a
 * marker without a list, where nothing is touched.
 */
function removeDesktopGenesisTemporaries(home: string): void {
  const config = dirname(profilesPath(home));
  if (!existsSync(config)) return;
  for (const name of readdirSync(config)) {
    const path = join(config, name);
    if (DESKTOP_GENESIS_TEMPORARY.test(name) && lstatSync(path).isFile())
      rmSync(path);
  }
}

/**
 * What a first start of an earlier version left when it was ended before its
 * list was there, if that is certain: the marker or the empty list is
 * unfinished, also under the desktop app's temporary name.
 * Undefined for a whole marker alone, which a lost list leaves just the same.
 * A whole temporary says no more, because a first start that did finish leaves
 * one when it could not remove it. Undefined, too, when anything but
 * bookkeeping exists beside it. Only a person can tell then.
 */
function cutOffGenesisLeftovers(home: string): string[] | undefined {
  const marker = profileStoreGenesisMarkerPath(home);
  const config = dirname(profilesPath(home));
  const empty = JSON.stringify(emptyStationProfileStore());
  const beginningOf = (whole: string, path: string) => {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > whole.length) return undefined;
    const contents = readFileSync(path, 'utf8');
    return whole.startsWith(contents) ? contents : undefined;
  };
  const leftovers: string[] = [];
  let markerFound = false;
  let unfinished = false;
  for (const entry of readdirSync(home)) {
    const path = join(home, entry);
    if (path === marker) {
      const contents = beginningOf(PROFILE_STORE_GENESIS_SIGNATURE, path);
      if (contents === undefined) return undefined;
      markerFound = true;
      unfinished ||= contents !== PROFILE_STORE_GENESIS_SIGNATURE;
      continue;
    }
    const info = lstatSync(path);
    // Left where it is. An installation puts it there before the first start.
    if (isBookkeeping(entry, info)) continue;
    if (path !== config || !info.isDirectory()) return undefined;
    for (const name of readdirSync(config)) {
      if (isListLock(home, name)) continue;
      const file = join(config, name);
      const isList = file === profilesPath(home);
      if (!isList && !DESKTOP_GENESIS_TEMPORARY.test(name)) return undefined;
      // The desktop app writes no line break after it; the command does.
      const contents = beginningOf(`${empty}\n`, file);
      if (contents === undefined) return undefined;
      const whole = contents.trimEnd() === empty;
      // A whole empty list is a healthy one, not a leftover.
      if (isList && whole) return undefined;
      unfinished ||= !whole;
      leftovers.push(file);
    }
  }
  return markerFound && unfinished ? leftovers : undefined;
}

/** Runs under the genesis lock. */
function clearCutOffGenesis(home: string): void {
  const leftovers = cutOffGenesisLeftovers(home);
  if (!leftovers) return;
  // An unfinished marker is evidence of its own. It comes first and goes last,
  // so a repair that is itself cut off is found again.
  const marker = profileStoreGenesisMarkerPath(home);
  const fd = openSync(marker, 'r+');
  try {
    ftruncateSync(fd, 0);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (const path of leftovers) rmSync(path);
  rmSync(marker);
  console.warn(
    `Station finished a first start that had been cut off in ${home}. No saved Station existed yet.`,
  );
}

/**
 * Publish the empty shared document once, before a CLI/Desktop mutation can
 * author a channel-local row. A crash after marker creation is intentionally a
 * recovery condition, not permission to replace a potentially moved store.
 */
/**
 * Establish the shared profile document before a caller mutates a runtime
 * home. Local setup invokes this before service installation so its own fresh
 * runtime files cannot be mistaken for a cutover residue on first publish.
 */
export function ensureProfileStoreGenesis(
  home: string = resolveStationRoot(),
): void {
  // Establish the same no-reparse/current-user directory boundary before the
  // first marker or empty store exists. `writeProfileStore` already does this
  // for later publications through `acquireProfileStoreLock`; genesis cannot
  // wait until then because it is the code that creates those files.
  ensureWindowsProfileDirectories(home);
  ensureTrustedProfileStoreRoot(home);
  withProfileStoreGenesisLock(home, () => {
    const path = profilesPath(home);
    removeGenesisTemporaries(home);
    clearCutOffGenesis(home);
    const listExists = existsSync(path);
    const markerExists = profileStoreGenesisMarkerExists(home);
    if (listExists || !markerExists) removeDesktopGenesisTemporaries(home);
    if (listExists) {
      if (!markerExists) writeProfileStoreGenesisMarker(home);
      return;
    }
    if (markerExists || !profileStoreGenesisAdmissible(home)) {
      throw new Error(
        'saved Station metadata is missing from an initialized or in-progress shared root; restore profiles.json before changing saved Stations.',
      );
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // The document comes first and the marker last. A marker without a
    // document means a lost store and is refused above, so a genesis cut off
    // half-way must never leave one. The next genesis adds a missing marker.
    createWholeOwnerOnlyFile(
      path,
      `${JSON.stringify(emptyStationProfileStore())}\n`,
    );
    fsyncDirectorySync(dirname(path));
    fsyncDirectorySync(home);
    writeProfileStoreGenesisMarker(home);
  });
}

function assertTrustedProfileStoreParent(path: string): void {
  const parent = dirname(path);
  assertWindowsPathsTrusted(windowsTrustRun, [
    { kind: 'directory', path: parent },
  ]);
  const parentInfo = lstatSync(parent);
  if (
    !parentInfo.isDirectory() ||
    parentInfo.isSymbolicLink() ||
    (typeof process.getuid === 'function' &&
      (parentInfo.uid !== process.getuid() || (parentInfo.mode & 0o077) !== 0))
  ) {
    throw new Error(
      `saved Station metadata directory is not owner-controlled: ${parent}`,
    );
  }
}

/** Read an already-persisted document; absence is never silently interpreted here. */
function readPersistedProfileStore(
  home: string,
  missingMessage?: string,
): StationProfileStore {
  const path = profilesPath(home);
  assertTrustedProfileStoreParent(path);
  let fd: number | undefined;
  let parsed: unknown;
  try {
    const pathInfo = lstatSync(path);
    if (!pathInfo.isFile() || pathInfo.isSymbolicLink()) {
      throw new Error('saved Station store must be a regular non-symlink file');
    }
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      (typeof process.getuid === 'function' &&
        (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
    ) {
      throw new Error('untrusted ownership or permissions');
    }
    parsed = JSON.parse(readFileSync(fd, 'utf-8'));
  } catch (error) {
    if (missingMessage && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(missingMessage);
    }
    throw new Error(
      `saved Station metadata is corrupt or not owner-controlled: ${path}. Repair its contents, ownership, or permissions before continuing. (${(error as Error).message})`,
    );
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (!isStationProfileStore(parsed)) {
    throw new Error(
      `saved Station metadata has an unsupported or invalid shape: ${path}. Refusing to overwrite it.`,
    );
  }
  return parsed;
}

/** A bad or unknown profile file fails closed instead of being silently replaced. */
export function readProfileStore(
  home: string = resolveStationRoot(),
): StationProfileStore {
  const path = profilesPath(home);
  if (!existsSync(path)) return emptyStationProfileStore();
  return readPersistedProfileStore(home);
}

/** Atomic, owner-only metadata write: temp + fsync + rename. */
function lockPath(home: string): string {
  return `${profilesPath(home)}.lock`;
}

function reclaimGuardPathForLock(path: string): string {
  return `${path}.reclaim`;
}

function lockIsOwnedRegularFile(path: string): boolean {
  try {
    assertWindowsPathsTrusted(windowsTrustRun, [{ kind: 'file', path }]);
  } catch {
    return false;
  }
  const info = lstatSync(path);
  return (
    info.isFile() &&
    !info.isSymbolicLink() &&
    (typeof process.getuid !== 'function' ||
      (info.uid === process.getuid() && (info.mode & 0o777) === 0o600))
  );
}

function isStaleLockMtime(path: string): boolean {
  return Date.now() - lstatSync(path).mtimeMs >= PROFILE_STORE_LOCK_STALE_MS;
}

function parseProfileStoreLock(
  raw: string,
): ParsedProfileStoreLock | undefined {
  let candidate: unknown;
  try {
    candidate = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isUnknownRecord(candidate)) return undefined;
  const record = candidate;
  if (
    record.schemaVersion === 1 &&
    hasValidLockCommonFields(record) &&
    Object.keys(record).length === 3 &&
    ['schemaVersion', 'pid', 'createdAt'].every((key) => key in record)
  ) {
    return {
      schemaVersion: 1,
      pid: record.pid,
      createdAt: record.createdAt,
    };
  }
  if (
    record.schemaVersion === 2 &&
    hasValidLockCommonFields(record) &&
    typeof record.birth === 'string' &&
    record.birth.length > 0 &&
    record.birth.length <= 512 &&
    Object.keys(record).length === 4 &&
    ['schemaVersion', 'pid', 'birth', 'createdAt'].every((key) => key in record)
  ) {
    return {
      schemaVersion: 2,
      pid: record.pid,
      birth: record.birth,
      createdAt: record.createdAt,
    };
  }
  return undefined;
}

function ownerIsGoneOrReused(record: ProfileStoreLock): boolean {
  try {
    process.kill(record.pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
  // The shared authority returns null on an unavailable probe. That is not
  // proof of reuse, so the v2 lock remains fenced rather than reclaimed.
  const observed = lookupProcessBirthFingerprint(record.pid);
  return observed !== null && observed !== record.birth;
}

/**
 * Earlier versions protected a lock on Windows only after creating it. Ended in
 * between, they left an empty one without its protection, which would stay for
 * ever. An old one that this process could have made is free; every doubt
 * keeps it.
 */
function isAbandonedWindowsLock(path: string): boolean {
  if (process.platform !== 'win32') return false;
  const info = lstatSync(path);
  if (!info.isFile() || info.size !== 0 || !isStaleLockMtime(path))
    return false;
  try {
    assertWindowsPathsTrusted(windowsTrustRun, [
      { kind: 'file', path, policy: 'current-user-owned' },
    ]);
    return true;
  } catch {
    return false;
  }
}

/** What helps when waiting does not: an old empty lock of another owner. */
function lockThatStays(path: string): string | undefined {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size !== 0 || !isStaleLockMtime(path))
    return undefined;
  if (
    process.platform === 'win32'
      ? isAbandonedWindowsLock(path)
      : info.uid === process.getuid?.()
  )
    return undefined;
  return `Station found an old empty lock that it may not clear: ${path}. Delete this one empty file.`;
}

/** Exact also on Windows, where a file number does not fit into a `number`. */
function lockIdentity(path: string): {
  dev: bigint;
  ino: bigint;
  size: bigint;
} {
  const { dev, ino, size } = lstatSync(path, { bigint: true });
  return { dev, ino, size };
}

function isSameLock(
  path: string,
  known: ReturnType<typeof lockIdentity>,
): boolean {
  const { dev, ino, size } = lockIdentity(path);
  return dev === known.dev && ino === known.ino && size === known.size;
}

function reclaimableProfileStoreLock(
  path: string,
): ReturnType<typeof lockIdentity> | undefined {
  try {
    const before = lockIdentity(path);
    const isTrusted = (): boolean =>
      isAbandonedWindowsLock(path) || lockIsOwnedRegularFile(path);
    if (!isTrusted()) return undefined;
    const raw = readFileSync(path, 'utf-8');
    let reclaimable = false;
    if (raw.length === 0) {
      // A crash can leave a partially initialized owner-only lock before its
      // JSON identity is fsynced. Its age is the only safe recovery signal.
      reclaimable = isStaleLockMtime(path);
    } else {
      const record = parseProfileStoreLock(raw);
      if (!record) {
        // Only a torn, not a valid-but-unknown, record preserves the legacy
        // mtime recovery path. A complete closed-schema violation stays
        // fenced indefinitely rather than being silently reinterpreted.
        try {
          JSON.parse(raw);
          return undefined;
        } catch {
          reclaimable = isStaleLockMtime(path);
        }
      } else {
        reclaimable =
          record.schemaVersion === 2
            ? ownerIsGoneOrReused(record)
            : Date.now() - record.createdAt >= PROFILE_STORE_LOCK_STALE_MS &&
              (() => {
                try {
                  process.kill(record.pid, 0);
                  return false;
                } catch (error) {
                  return (error as NodeJS.ErrnoException).code === 'ESRCH';
                }
              })();
      }
    }
    if (!reclaimable || !isSameLock(path, before) || !isTrusted())
      return undefined;
    return before;
  } catch {
    // A malformed, foreign, or unreadable lock fails closed rather than being
    // removed by a different process.
    return undefined;
  }
}

function resolveProfileLockOwnerBirth(): string {
  // A process's birth never changes, so one successful lookup serves every
  // lock this process creates (genesis, reclaim guard, store lock).
  if (profileLockOwnerBirth?.pid === process.pid)
    return profileLockOwnerBirth.birth;
  // Our own birth is the identity other processes compare, through
  // lookupProcessBirthFingerprint, to decide whether our lock is stale, so it
  // is never invented. The shared own-process authority returns that same
  // fingerprint and owns the bounded retry for a probe that failed under load
  // (a macOS `ps` timeout; the slow first PowerShell start on Windows).
  const own = resolveOwnProcessIdentity(process.pid);
  if (own.state !== 'exact')
    throw new Error('saved Station lock process identity is unavailable');
  profileLockOwnerBirth = { pid: process.pid, birth: own.identity.start };
  return own.identity.start;
}

/** Far beyond any acquisition, so no live process can still need the file. */
const LOCK_TEMPORARY_MIN_AGE_MS = 24 * 60 * 60 * 1_000;

/** A lock this process took: where it is, and the exact words it wrote there. */
interface HeldProfileStoreLock {
  path: string;
  record: string;
}

/**
 * False only when the lock is certainly gone or another's. An earlier version
 * that was slow or asleep between making its lock and naming itself in it can
 * remove ours when it ends.
 */
function stillHoldsLock({ path, record }: HeldProfileStoreLock): boolean {
  try {
    return readFileSync(path, 'utf-8') === record;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** Removes the lock this process took, never one that took its place. */
function releaseProfileStoreLock(lock: HeldProfileStoreLock): void {
  if (stillHoldsLock(lock)) unlinkSync(lock.path);
}

/**
 * Puts this process's lock at `path`, or returns undefined when one is already
 * there. A lock made here always names its owner. An empty one was left by an
 * earlier version or by the desktop app.
 */
function createExclusiveProfileStoreLock(
  path: string,
): HeldProfileStoreLock | undefined {
  // Contention is the common failure, and answering it must stay cheap. The
  // link still decides.
  if (lstatSync(path, { throwIfNoEntry: false })) return undefined;
  // Resolve the identity before creating anything, so a slow or failed probe
  // never holds a lock.
  const birth = resolveProfileLockOwnerBirth();
  const record = `${JSON.stringify({
    schemaVersion: 2,
    pid: process.pid,
    birth,
    createdAt: Date.now(),
  } satisfies ProfileStoreLock)}\n`;
  return createWholeOwnerOnlyFile(path, record) ? { path, record } : undefined;
}

/**
 * A stale lock is never unlinked by competing inspectors. The exclusive
 * sibling guard makes validation + removal a one-reclaimer critical section;
 * a normal writer may still win the normal lock immediately afterwards.
 */
function reclaimStaleProfileStoreLockAt(path: string): boolean {
  const guardPath = reclaimGuardPathForLock(path);
  let guarded = createExclusiveProfileStoreLock(guardPath);
  const staleGuard = guarded
    ? undefined
    : reclaimableProfileStoreLock(guardPath);
  if (staleGuard) {
    try {
      if (!isSameLock(guardPath, staleGuard)) return false;
      unlinkSync(guardPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    guarded = createExclusiveProfileStoreLock(guardPath);
  }
  if (!guarded) return false;
  try {
    const staleLock = reclaimableProfileStoreLock(path);
    if (!staleLock) return false;
    if (!isSameLock(path, staleLock)) return false;
    unlinkSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  } finally {
    try {
      releaseProfileStoreLock(guarded);
    } catch {
      // A retained reclaim guard is safer than allowing competing reclaimers.
    }
  }
}

/**
 * Create `path` exclusively, waiting up to `waitMs` of wall-clock time for a
 * live holder to release it. At most one stale lock is reclaimed per
 * acquisition, and only through `reclaimStaleProfileStoreLockAt`, so the
 * stale rules are exactly those of a zero-wait acquisition. `waitMs` 0 is one
 * attempt, one probe, and (after a successful reclaim) one more attempt.
 */
function acquireExclusiveProfileStoreLockWithin(
  path: string,
  waitMs: number,
): HeldProfileStoreLock | undefined {
  const { reclaimProbeIntervalMs } = profileStoreLockTiming;
  const deadline = performance.now() + waitMs;
  let reclaimed = false;
  let nextProbeAt = Number.NEGATIVE_INFINITY;
  while (true) {
    const lock = createExclusiveProfileStoreLock(path);
    if (lock) {
      try {
        removeLeftTemporaries(path, LOCK_TEMPORARY_MIN_AGE_MS);
        removeLeftTemporaries(
          reclaimGuardPathForLock(path),
          LOCK_TEMPORARY_MIN_AGE_MS,
        );
      } catch {
        // Housekeeping must never cost the lock that was just taken.
      }
      return lock;
    }
    const now = performance.now();
    const expired = now >= deadline;
    if (!reclaimed && (now >= nextProbeAt || expired)) {
      nextProbeAt = now + reclaimProbeIntervalMs;
      const probeReclaimed = reclaimStaleProfileStoreLockAt(path);
      onReclaimProbeForTests?.(path, probeReclaimed);
      if (probeReclaimed) {
        reclaimed = true;
        continue;
      }
    }
    if (expired || performance.now() >= deadline) return undefined;
    napSync(
      Math.max(
        1,
        Math.min(PROFILE_STORE_LOCK_NAP_MS, deadline - performance.now()),
      ),
    );
  }
}

function acquireProfileStoreLock(
  home: string,
  waitMs: number,
): HeldProfileStoreLock {
  const path = lockPath(home);
  ensureWindowsProfileDirectories(home);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  assertTrustedProfileStoreParent(profilesPath(home));
  const lock = acquireExclusiveProfileStoreLockWithin(path, waitMs);
  if (!lock) {
    throw Object.assign(
      new Error(
        lockThatStays(path) ??
          `saved Station store is busy: ${path}. Retry after the other client finishes.`,
      ),
      { code: PROFILE_STORE_BUSY_CODE },
    );
  }
  try {
    assertWindowsPathsTrusted(windowsTrustRun, [{ kind: 'file', path }]);
    return lock;
  } catch (error) {
    try {
      releaseProfileStoreLock(lock);
    } catch {
      // Retaining an untrusted lock is safer than deleting an object that changed.
    }
    throw error;
  }
}

/**
 * Runs one synchronous decision/publish callback under the established
 * profiles.json sibling lock. Recovery coordinators that also need runtime
 * authority acquire maintenance -> registry -> profile, so a bounded registry
 * acquisition can never leave a profile lock stranded. They must not copy the
 * lock-file protocol.
 */
export function withProfileStoreLock<T>(
  callback: (stillOurs: () => boolean) => T,
  home: string = resolveStationRoot(),
  /**
   * Waiting is opt-in. Without it a live holder refuses at once, which is what
   * the Desktop's runtime preparation needs: it already holds the registry
   * lock and maintenance lease under a 10s watchdog and refuses its other
   * locks within 250ms, so it must not sit on them waiting for this one.
   */
  options: { waitForLiveHolder?: boolean } = {},
): T {
  const lock = acquireProfileStoreLock(
    home,
    options.waitForLiveHolder ? profileStoreLockTiming.storeWaitMs : 0,
  );
  try {
    return callback(() => stillHoldsLock(lock));
  } finally {
    try {
      releaseProfileStoreLock(lock);
    } catch {
      // A retained lock is safer than silently proceeding through a concurrent write.
    }
  }
}

/**
 * Atomic owner-only compare-and-swap write. Both CLI and native Desktop use
 * the sibling `.lock` protocol and the monotonic `revision`; a stale writer
 * fails instead of replacing a profile update it did not observe.
 */
export function writeProfileStore(
  store: StationProfileStore,
  home: string = resolveStationRoot(),
  expectedRevision: number = store.revision,
  /** Test-only interleaving seam; production callers omit it. */
  hooks: {
    afterGenesisAdmission?: () => void;
    beforePublish?: () => void;
  } = {},
): StationProfileStore {
  if (!isStationProfileStore(store)) {
    throw new Error('Refusing to write invalid saved Station metadata.');
  }
  ensureProfileStoreGenesis(home);
  hooks.afterGenesisAdmission?.();
  const path = profilesPath(home);
  const temporary = `${path}.${process.pid}.tmp`;
  let fd: number | undefined;
  /** Undefined when the lock was lost before the list was published. */
  const attempt = () =>
    withProfileStoreLock(
      (stillOurs) => {
        try {
          const actual = readPersistedProfileStore(
            home,
            'saved Station metadata disappeared during a write; refusing to recreate it.',
          );
          if (actual.revision !== expectedRevision) {
            throw new Error(
              `saved Station store changed concurrently (expected revision ${expectedRevision}, found ${actual.revision}). Re-read and retry.`,
            );
          }
          const next: StationProfileStore = {
            ...store,
            revision: actual.revision + 1,
          };
          if (existsSync(temporary)) unlinkSync(temporary);
          fd = openSync(
            temporary,
            fsConstants.O_WRONLY |
              fsConstants.O_CREAT |
              fsConstants.O_EXCL |
              (fsConstants.O_NOFOLLOW ?? 0),
            0o600,
          );
          fchmodSync(fd, 0o600);
          hardenWindowsPathsTrusted(windowsTrustRun, [
            { kind: 'file', path: temporary },
          ]);
          writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`, 'utf-8');
          fsyncSync(fd);
          closeSync(fd);
          fd = undefined;
          hooks.beforePublish?.();
          if (!stillOurs()) return undefined;
          // The open app reads the list without this lock. On Windows a file
          // that is being read cannot be replaced at that moment.
          renamePathSyncRetrying(temporary, path, {
            rename: renameSync,
            delayMs: 20,
          });
          return next;
        } finally {
          if (fd !== undefined) closeSync(fd);
          if (existsSync(temporary)) {
            try {
              unlinkSync(temporary);
            } catch {
              // best-effort cleanup only; never hide the primary write error
            }
          }
        }
      },
      home,
      { waitForLiveHolder: true },
    );
  // Whoever took the lock may have saved something. Begin again: the revision
  // then says whether this list may still be written.
  for (let tries = 0; tries < PROFILE_STORE_WRITE_TRIES; tries += 1) {
    const written = attempt();
    if (written) return written;
  }
  throw Object.assign(
    new Error(
      `saved Station store is busy: ${lockPath(home)}. Retry after the other client finishes.`,
    ),
    { code: PROFILE_STORE_BUSY_CODE },
  );
}

export function normalizeProfileEndpoint(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(
      `"${value}" is not a valid Station endpoint. Use a full http(s) URL.`,
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`"${value}" is not an http(s) Station endpoint.`);
  }
  if (
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'A Station endpoint must be a bare origin without credentials, path, query, or fragment.',
    );
  }
  return url.origin;
}

export function assertValidProfileName(name: string): string {
  if (!name || name.trim().length === 0)
    throw new Error('A Station name cannot be empty.');
  if (name.length > MAX_PROFILE_NAME_LENGTH) {
    throw new Error(
      `Invalid Station name "${name}": it must be ${MAX_PROFILE_NAME_LENGTH} characters or fewer.`,
    );
  }
  if (!PROFILE_NAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid Station name "${name}": use letters, digits, ".", "_", or "-", starting with a letter or digit.`,
    );
  }
  return name;
}

export function findProfile(
  name: string,
  home: string = resolveStationRoot(),
): StationProfile | undefined {
  const wanted = name.toLowerCase();
  return readProfileStore(home).profiles.find(
    (profile) => profile.name.toLowerCase() === wanted,
  );
}

export function resolveDefaultProfile(
  home: string = resolveStationRoot(),
): StationProfile | undefined {
  const store = readProfileStore(home);
  if (!store.defaultProfile) return undefined;
  return store.profiles.find(
    (profile) =>
      profile.name.toLowerCase() === store.defaultProfile!.toLowerCase(),
  );
}

/**
 * A canonical directory identity, stored only in the owner-controlled shared
 * saved Station store. No repository file participates in target selection.
 */
export function canonicalProjectDirectory(
  cwd: string = process.env.STATION_INVOKED_CWD || process.cwd(),
): string {
  const canonical = realpathSync(resolve(cwd));
  if (!statSync(canonical).isDirectory()) {
    throw new Error(
      `Project saved Station selection requires a directory: ${cwd}`,
    );
  }
  return canonical;
}

export function readProjectProfileSelection(
  cwd: string = process.env.STATION_INVOKED_CWD || process.cwd(),
  home: string = resolveStationRoot(),
): string | undefined {
  return readProfileStore(home).projectProfiles[canonicalProjectDirectory(cwd)];
}

export function resolveProjectProfile(
  cwd: string = process.env.STATION_INVOKED_CWD || process.cwd(),
  home: string = resolveStationRoot(),
): StationProfile | undefined {
  const selected = readProjectProfileSelection(cwd, home);
  if (!selected) return undefined;
  const profile = findProfile(selected, home);
  if (!profile) {
    throw new Error(
      `Project Station selection names no Station "${selected}". ${describeKnownProfiles(home)}`,
    );
  }
  return profile;
}

export function setProjectProfile(
  name: string,
  cwd: string = process.env.STATION_INVOKED_CWD || process.cwd(),
  home: string = resolveStationRoot(),
): StationProfile {
  const store = readProfileStore(home);
  const profile = store.profiles.find(
    (candidate) => candidate.name.toLowerCase() === name.toLowerCase(),
  );
  if (!profile) {
    throw new Error(
      `No Station named "${name}". ${describeKnownProfiles(home)}`,
    );
  }
  store.projectProfiles[canonicalProjectDirectory(cwd)] = profile.name;
  writeProfileStore(store, home);
  return profile;
}

export function clearProjectProfile(
  cwd: string = process.env.STATION_INVOKED_CWD || process.cwd(),
  home: string = resolveStationRoot(),
): void {
  const store = readProfileStore(home);
  const identity = canonicalProjectDirectory(cwd);
  if (!(identity in store.projectProfiles)) return;
  delete store.projectProfiles[identity];
  writeProfileStore(store, home);
}

export function describeKnownProfiles(
  home: string = resolveStationRoot(),
): string {
  const { profiles } = readProfileStore(home);
  if (profiles.length === 0)
    return 'No Stations are saved yet. Add one with: station stations add <name> <endpoint>';
  return `Known Stations: ${profiles
    .map((profile) => profile.name)
    .sort()
    .join(', ')}`;
}

export interface UpsertProfileInput {
  name: string;
  endpoint: string;
  credentialRef?: StationProfileCredentialRef;
  environmentId?: string;
  /**
   * Server-keyed credential-supersession identity (archive#1818) — minted
   * once by whichever surface first self-provisions this Station (desktop or
   * CLI local self-authorization) and persisted verbatim on every write
   * after that; see the contract doc on `StationProfile.clientInstanceId`.
   * When omitted, an existing profile's value is preserved under the same
   * condition its credential binding is.
   */
  clientInstanceId?: string;
  localService?: StationProfileLocalService;
  setupSource?: StationProfileSetupSource;
  configurationState?: StationProfileConfigurationState;
  makeDefault?: boolean;
  force?: boolean;
  /** Internal callers only: pairing/service setup proved the replacement binding. */
  verifiedBinding?: boolean;
  now?: number;
}

export interface UpsertProfileResult {
  profile: StationProfile;
  isDefault: boolean;
  replaced: boolean;
  /** The binding displaced by this exact metadata commit, if any. */
  previousProfile?: StationProfile;
}

function applyProfileUpsert(
  store: StationProfileStore,
  input: UpsertProfileInput,
  name: string,
  endpoint: string,
): UpsertProfileResult {
  const existingIndex = store.profiles.findIndex(
    (profile) => profile.name.toLowerCase() === name.toLowerCase(),
  );
  const existing =
    existingIndex >= 0 ? store.profiles[existingIndex] : undefined;
  if (existing && !input.force) {
    throw new Error(
      `A Station named "${existing.name}" already points at ${existing.endpoint}. Re-point it with --force or forget it first: station stations forget ${existing.name}`,
    );
  }
  const now = input.now ?? Date.now();
  const endpointChanged =
    existing !== undefined && existing.endpoint !== endpoint;
  const retainCredentialBinding =
    !endpointChanged ||
    (input.verifiedBinding === true &&
      input.credentialRef !== undefined &&
      input.environmentId !== undefined);
  // Local service identity is bound to the old loopback origin as tightly as
  // a bearer is. A verified pairing proves credentials, not that an old local
  // service instance now owns a different endpoint.
  const retainServiceBinding =
    !endpointChanged || input.localService !== undefined;
  const profile: StationProfile = {
    schemaVersion: 1,
    name,
    endpoint,
    ...(retainCredentialBinding && input.credentialRef
      ? { credentialRef: input.credentialRef }
      : retainCredentialBinding && existing?.credentialRef
        ? { credentialRef: existing.credentialRef }
        : {}),
    ...(retainCredentialBinding && input.environmentId
      ? { environmentId: input.environmentId }
      : retainCredentialBinding && existing?.environmentId
        ? { environmentId: existing.environmentId }
        : {}),
    // Same lifecycle as the credential binding: this id exists so a repeat
    // self-provision supersedes the grant the binding no longer references,
    // which is meaningless across an unverified endpoint replacement.
    ...(retainCredentialBinding && input.clientInstanceId
      ? { clientInstanceId: input.clientInstanceId }
      : retainCredentialBinding && existing?.clientInstanceId
        ? { clientInstanceId: existing.clientInstanceId }
        : {}),
    ...(retainServiceBinding && input.localService
      ? { localService: input.localService }
      : retainServiceBinding && existing?.localService
        ? { localService: existing.localService }
        : {}),
    setupSource: input.setupSource ?? existing?.setupSource ?? 'manual',
    configurationState:
      endpointChanged && !input.verifiedBinding
        ? 'unconfigured'
        : (input.configurationState ??
          existing?.configurationState ??
          'unconfigured'),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  if (existingIndex >= 0) store.profiles[existingIndex] = profile;
  else store.profiles.push(profile);
  if (input.makeDefault) store.defaultProfile = name;
  return {
    profile,
    isDefault: store.defaultProfile === name,
    replaced: Boolean(existing),
    ...(existing ? { previousProfile: existing } : {}),
  };
}

export function upsertProfile(
  input: UpsertProfileInput,
  home: string = resolveStationRoot(),
): UpsertProfileResult {
  const name = assertValidProfileName(input.name);
  const endpoint = normalizeProfileEndpoint(input.endpoint);
  if (input.credentialRef) assertCredentialTransportAllowed(endpoint);
  const store = readProfileStore(home);
  const result = applyProfileUpsert(store, input, name, endpoint);
  writeProfileStore(store, home);
  return result;
}

export function setDefaultProfile(
  name: string,
  home: string = resolveStationRoot(),
): StationProfile {
  const store = readProfileStore(home);
  const profile = store.profiles.find(
    (candidate) => candidate.name.toLowerCase() === name.toLowerCase(),
  );
  if (!profile)
    throw new Error(
      `No Station named "${name}". ${describeKnownProfiles(home)}`,
    );
  store.defaultProfile = profile.name;
  writeProfileStore(store, home);
  return profile;
}

/**
 * Selects an already-paired Station without minting/replacing a credential.
 * The exact pairing snapshot must still be current at commit time so an
 * already-paired shortcut cannot select a name that changed while it ran.
 */
export function selectPairedProfileAsDefault(
  expectedProfile: StationProfile,
  expectedDefaultProfile: string | null,
  home: string = resolveStationRoot(),
): StationProfile {
  const store = readProfileStore(home);
  const current = store.profiles.find(
    (profile) =>
      profile.name.toLowerCase() === expectedProfile.name.toLowerCase(),
  );
  if (!current || JSON.stringify(current) !== JSON.stringify(expectedProfile)) {
    throw new Error(
      `Station "${expectedProfile.name}" changed while pairing was in progress. Its newer binding was preserved.`,
    );
  }
  if (store.defaultProfile !== expectedDefaultProfile) {
    throw new Error(
      'The default Station changed while pairing was in progress. The newer selection was preserved.',
    );
  }
  if (store.defaultProfile?.toLowerCase() === current.name.toLowerCase()) {
    return current;
  }
  store.defaultProfile = current.name;
  writeProfileStore(store, home);
  return current;
}

export function removeProfile(
  name: string,
  home: string = resolveStationRoot(),
): { profile: StationProfile; wasDefault: boolean } {
  const store = readProfileStore(home);
  const index = store.profiles.findIndex(
    (candidate) => candidate.name.toLowerCase() === name.toLowerCase(),
  );
  if (index < 0)
    throw new Error(
      `No Station named "${name}". ${describeKnownProfiles(home)}`,
    );
  const [profile] = store.profiles.splice(index, 1);
  const wasDefault =
    store.defaultProfile?.toLowerCase() === profile.name.toLowerCase();
  if (wasDefault) store.defaultProfile = null;
  for (const [project, selected] of Object.entries(store.projectProfiles)) {
    if (selected.toLowerCase() === profile.name.toLowerCase()) {
      delete store.projectProfiles[project];
    }
  }
  writeProfileStore(store, home);
  return { profile, wasDefault };
}

export function suggestProfileName(
  endpoint: string,
  home: string = resolveStationRoot(),
): string {
  const hostname = new URL(endpoint).hostname
    .replace(/^\[/, '')
    .replace(/\]$/, '');
  const isIp =
    /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':');
  const base =
    (isIp
      ? hostname.replace(/:/g, '-')
      : hostname.replace(/^www\./, '').split('.')[0]
    )
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '')
      .replace(/[^a-z0-9]+$/, '')
      .slice(0, MAX_PROFILE_NAME_LENGTH) || 'station';
  const names = new Set(
    readProfileStore(home).profiles.map((profile) =>
      profile.name.toLowerCase(),
    ),
  );
  if (!names.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const candidate = `${base.slice(0, MAX_PROFILE_NAME_LENGTH - String(suffix).length - 1)}-${suffix}`;
    if (!names.has(candidate)) return candidate;
  }
  throw new Error(
    'Could not derive an unused Station name. Choose one with --station=<name>.',
  );
}

/** True only while a saved Station still owns this immutable keyring ref. */
export function isCredentialRefReferenced(
  ref: StationProfileCredentialRef,
  home: string = resolveStationRoot(),
): boolean {
  return readProfileStore(home).profiles.some(
    (profile) =>
      profile.credentialRef?.kind === ref.kind &&
      profile.credentialRef.id === ref.id,
  );
}

export function registerPairedProfile(
  endpoint: string,
  input: {
    name?: string;
    environmentId: string;
    credentialRef: StationProfileCredentialRef;
    /** Binding observed before the approval wait; stale approvals never win. */
    expectedProfile?: StationProfile;
    /** Default selection observed before a pairing that intends to replace it. */
    expectedDefaultProfile?: string | null;
    /** Setup is the only pairing caller that deliberately changes default. */
    makeDefault?: boolean;
    /** A pairing caller may re-point a named Station only after explicit consent. */
    allowEndpointReplacement?: boolean;
    setupSource?: StationProfileSetupSource;
    /** Local self-provision's supersession identity; see `UpsertProfileInput`. */
    clientInstanceId?: string;
    now?: number;
  },
  home: string = resolveStationRoot(),
): UpsertProfileResult {
  const normalizedEndpoint = normalizeProfileEndpoint(endpoint);
  assertCredentialTransportAllowed(normalizedEndpoint);
  const store = readProfileStore(home);
  const matched =
    store.profiles.find(
      (profile) =>
        profile.endpoint === normalizedEndpoint &&
        profile.environmentId === input.environmentId,
    ) ??
    store.profiles.find((profile) => profile.endpoint === normalizedEndpoint);
  const name =
    input.name ?? matched?.name ?? suggestProfileName(normalizedEndpoint, home);
  const existing = store.profiles.find(
    (profile) => profile.name.toLowerCase() === name.toLowerCase(),
  );
  if (
    input.expectedProfile &&
    JSON.stringify(existing) !== JSON.stringify(input.expectedProfile)
  ) {
    throw new Error(
      `Station "${name}" changed while pairing approval was pending. Its newer binding was preserved; rerun pairing if that is still intended.`,
    );
  }
  if (input.expectedProfile === undefined && input.name && existing) {
    throw new Error(
      `Station "${name}" was created while pairing approval was pending. Its binding was preserved; rerun pairing with --force if replacement is intended.`,
    );
  }
  if (
    input.makeDefault &&
    input.expectedDefaultProfile !== undefined &&
    store.defaultProfile !== input.expectedDefaultProfile
  ) {
    throw new Error(
      'The default Station changed while pairing approval was pending. The newer selection was preserved.',
    );
  }
  if (
    existing &&
    existing.endpoint !== normalizedEndpoint &&
    !input.allowEndpointReplacement
  ) {
    throw new Error(
      `Station "${existing.name}" points at ${existing.endpoint}; refusing to replace its credential binding with ${normalizedEndpoint}. Use station stations edit ${existing.name} ${normalizedEndpoint} --pair, or rerun with --force.`,
    );
  }
  const result = applyProfileUpsert(
    store,
    {
      name,
      endpoint: normalizedEndpoint,
      credentialRef: input.credentialRef,
      environmentId: input.environmentId,
      ...(input.clientInstanceId
        ? { clientInstanceId: input.clientInstanceId }
        : {}),
      setupSource: input.setupSource ?? 'paired',
      configurationState: 'configured',
      verifiedBinding: true,
      makeDefault: input.makeDefault,
      force: Boolean(existing),
      now: input.now,
    },
    assertValidProfileName(name),
    normalizedEndpoint,
  );
  writeProfileStore(store, home);
  return result;
}
