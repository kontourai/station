/**
 * Puts a home back to its update backup IN PLACE (#2675 slice D), and never
 * deletes what the home holds.
 *
 * Every `state` entry is moved into the home's kept data
 * (station-home-kept-data.ts), then every file the backup holds is copied back
 * and verified against its hash, and every symbolic link it recorded is
 * created again with its recorded text. `live` entries (the service
 * manifests, the process registry, logs) and `external` ones (users'
 * repositories, the browser's bytes) are never touched, which is why this is
 * not `restoreStationHomeBackup`: that one swaps the whole home directory for
 * the backup and would drop them.
 *
 * Links are created last, after every file and directory: no copy can ever
 * write through one, whatever its target. Their targets are restored as
 * recorded, not checked for containment: they are the home's own links from
 * before the trial (a plugin draft's `node_modules` links into the version
 * that built it, outside the home, by design), and nothing here follows them.
 *
 * Each step is recorded before it starts, so any number of interruptions,
 * also of the undo itself, leaves a home the next attempt can put right:
 *
 *   attempted -> moving -> copying -> replaced
 *       ^----------'          |
 *       '------- moving <-----'   (the copies are removed first)
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fsyncDirectorySync, fsyncFileSync } from './fs-windows-compat.js';
import {
  archiveInternals as archive,
  STATION_HOME_BACKUP_MANIFEST,
  STATION_HOME_RECOVERY_RECORD,
  StationHomeArchiveError,
  type StationHomeBackupFile,
  type StationHomeBackupManifest,
  type StationHomeBackupSymlink,
  type StationHomeRestoreOptions,
} from './station-home-archive.js';
import {
  KEPT_EARLIER_COPY,
  type KeptHomeDataRecord,
  keptHomeDataDirectory,
  newKeptHomeDataRecord,
  nextKeptName,
  readKeptHomeDataRecord,
  StationHomeNewerDataError,
  writeKeptHomeDataRecord,
} from './station-home-kept-data.js';
import { acquireStationHomeMaintenanceLease } from './station-home-lifecycle.js';
import {
  canonicalStationHome,
  STATION_HOME_SCHEMA_FILE,
} from './station-home-schema.js';
import {
  containsExternalStationHomePath,
  isExternalStationHomePath,
  isLiveStationHomeRoot,
} from './station-home-store-registry.js';

function fail(message: string, cause?: unknown): never {
  throw new StationHomeArchiveError(message, { cause });
}

/** Smaller than a backup's: refusing a restore leaves someone without Station. */
const RESTORE_FREE_SPACE_MARGIN_BYTES = 16 * 1024 * 1024;
const COMPARE_BUFFER_BYTES = 64 * 1024;

export interface StationHomeUpdateRestoreOptions
  extends Pick<
    StationHomeRestoreOptions,
    'maxFiles' | 'maxBytes' | 'maxFileBytes' | 'lifecycleHooks'
  > {
  homeDir: string;
  backupDir: string;
  /**
   * A person chose the earlier data, knowing the home may have changed since.
   * An automatic restore stops instead (`StationHomeNewerDataError`).
   */
  chosenByPerson?: boolean;
  /** Private fault seam: runs after the state entries are moved aside. */
  afterRemove?: () => void;
  /** Private fault seam: the free-space probe. */
  statfs?: (directory: string) => { bavail: number; bsize: number };
}

// --- the home's state --------------------------------------------------------

/**
 * Calls `visit` for each whole `state` entry of a home, the unit a restore
 * replaces: the recovery fence and `live` roots are left alone, and a real
 * directory that holds an `external` path is descended into instead (so
 * `browser/` gives up its Station files but keeps `browser/profiles`).
 */
function visitUpdateState(
  directory: string,
  visit: (path: string, segments: string[]) => void,
  parentSegments: string[] = [],
): void {
  for (const name of readdirSync(directory).sort()) {
    const segments = [...parentSegments, name];
    if (
      parentSegments.length === 0 &&
      (isLiveStationHomeRoot(name) || name === STATION_HOME_RECOVERY_RECORD)
    )
      continue;
    const path = join(directory, name);
    const isDirectory = isRealDirectory(path);
    if (isExternalStationHomePath(segments, lstatSync(path).isDirectory()))
      continue;
    if (containsExternalStationHomePath(segments) && isDirectory)
      visitUpdateState(path, visit, segments);
    else visit(path, segments);
  }
}

function isRealDirectory(path: string): boolean {
  const stats = lstatSync(path);
  return stats.isDirectory() && !stats.isSymbolicLink();
}

/** Every file and link below `path`, itself included when it is one. */
function visitLeaves(
  path: string,
  segments: string[],
  visit: (path: string, segments: string[]) => void,
): void {
  if (!isRealDirectory(path)) {
    visit(path, segments);
    return;
  }
  for (const name of readdirSync(path).sort())
    visitLeaves(join(path, name), [...segments, name], visit);
}

/**
 * What the home's `state` holds, by path, size and modification time. Cheap
 * enough to take before every restore, and a Station that ran on the home
 * always changes it. Renaming an entry aside and back does not.
 */
export function stationHomeStateFingerprint(homeDir: string): string {
  const hash = createHash('sha256');
  visitUpdateState(homeDir, (path, segments) => {
    hash.update(`${JSON.stringify(segments)}\n`);
    visitLeaves(path, segments, (leaf, leafSegments) => {
      const stats = lstatSync(leaf);
      hash.update(
        `${JSON.stringify([leafSegments, stats.size, stats.mtimeMs])}\n`,
      );
    });
  });
  return hash.digest('hex');
}

/** Moves every `state` entry aside, by rename: no space, no half files. */
function moveStateAside(homeDir: string, destination: string): void {
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  visitUpdateState(homeDir, (path, segments) => {
    const target = join(destination, ...segments);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    renameSync(path, target);
  });
  fsyncDirectorySync(destination);
  fsyncDirectorySync(homeDir);
}

/**
 * The inverse. Never overwrites: an entry the home has meanwhile stays where
 * it was moved to. Returns whether there was one.
 */
function moveStateBack(
  source: string,
  homeDir: string,
  parentSegments: string[] = [],
): boolean {
  let conflict = false;
  for (const name of readdirSync(source)) {
    const segments = [...parentSegments, name];
    const from = join(source, name);
    const to = join(homeDir, name);
    if (!existsLink(to)) renameSync(from, to);
    else if (
      containsExternalStationHomePath(segments) &&
      isRealDirectory(from) &&
      isRealDirectory(to)
    ) {
      // Descended into on the way out; its parts go back one by one.
      if (moveStateBack(from, to, segments)) conflict = true;
    } else conflict = true;
  }
  fsyncDirectorySync(homeDir);
  if (readdirSync(source).length === 0)
    rmSync(source, { recursive: true, force: true });
  return conflict;
}

/** existsSync follows a link; a dangling one is still something. */
function existsLink(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function startsAs(path: string, size: number, whole: string): boolean {
  const left = openSync(path, 'r');
  const right = openSync(whole, 'r');
  try {
    const a = Buffer.alloc(COMPARE_BUFFER_BYTES);
    const b = Buffer.alloc(COMPARE_BUFFER_BYTES);
    for (let offset = 0; offset < size; ) {
      const length = Math.min(a.length, size - offset);
      const read = readSync(left, a, 0, length, offset);
      if (read === 0 || readSync(right, b, 0, read, offset) !== read)
        return false;
      if (!a.subarray(0, read).equals(b.subarray(0, read))) return false;
      offset += read;
    }
    return true;
  } finally {
    closeSync(left);
    closeSync(right);
  }
}

/**
 * Whether the home's `state` is only what an interrupted restore had copied
 * by then: the backup's paths, and each file its bytes, or the start of them
 * where the copy was cut off.
 */
function holdsOnlyCopies(
  homeDir: string,
  contentRoot: string,
  manifest: StationHomeBackupManifest,
): boolean {
  const files = new Map(
    manifest.files.map((file) => [JSON.stringify(file.path), file]),
  );
  const links = new Map(
    (manifest.symlinks ?? []).map((link) => [
      JSON.stringify(link.path),
      link.target,
    ]),
  );
  let only = true;
  visitUpdateState(homeDir, (path, segments) =>
    visitLeaves(path, segments, (leaf, leafSegments) => {
      if (!only) return;
      const key = JSON.stringify(leafSegments);
      const stats = lstatSync(leaf);
      const expected = files.get(key);
      if (stats.isSymbolicLink()) only = links.get(key) === readlinkSync(leaf);
      else
        only =
          expected !== undefined &&
          stats.size <= expected.size &&
          startsAs(
            leaf,
            stats.size,
            archive.pathFor(contentRoot, leafSegments),
          );
    }),
  );
  return only;
}

// --- the restore -------------------------------------------------------------

interface RestorePlan {
  homeDir: string;
  backupDir: string;
  contentRoot: string;
  keptDir: string;
  manifest: StationHomeBackupManifest;
  files: StationHomeBackupFile[];
  links: StationHomeBackupSymlink[];
  directories: string[][] | undefined;
  options: StationHomeUpdateRestoreOptions;
}

/** Reads and proves the backup; touches nothing. */
function planRestore(options: StationHomeUpdateRestoreOptions): RestorePlan {
  const homeDir = canonicalStationHome(options.homeDir);
  const backupDir = realpathSync(resolve(options.backupDir));
  archive.assertExternalPath(homeDir, backupDir);
  const manifest = archive.validateBackupDirectory(
    backupDir,
    archive.canonicalLimits(options, 'update'),
    'update',
  );
  // A backup written under another registry may hold an entry that is live
  // or external now; those are this home's, so they are left as they are.
  for (const entry of [...manifest.files, ...(manifest.symlinks ?? [])])
    archive.assertRecoveryMetadataPath(entry.path);
  if (manifest.symlinks?.some((link) => archive.recoveryPath(link.path)))
    fail('backup recovery metadata must be a regular file');
  return {
    homeDir,
    backupDir,
    contentRoot: join(backupDir, 'home'),
    keptDir: keptHomeDataDirectory(homeDir, backupDir),
    manifest,
    files: manifest.files.filter(
      (file) =>
        !archive.outsideUpdate(file.path) && !archive.recoveryPath(file.path),
    ),
    links: (manifest.symlinks ?? []).filter(
      (link) => !archive.outsideUpdate(link.path),
    ),
    directories: manifest.directories?.filter(
      (path) => !archive.outsideUpdate(path, true),
    ),
    options,
  };
}

/** Everything that could refuse the restore, before anything moves. */
function assertRestorable(plan: RestorePlan): void {
  const stats = lstatSync(plan.homeDir);
  if (!stats.isDirectory() || stats.isSymbolicLink())
    fail('Station home must be a regular directory');
  archive.assertRestoreTargets(plan.homeDir, plan);
  archive.assertFreeSpace(
    plan.homeDir,
    plan.files.map((file) => file.size),
    plan.options.statfs,
    'the earlier data beside the current data',
    RESTORE_FREE_SPACE_MARGIN_BYTES,
  );
}

function copyBackupIntoHome(plan: RestorePlan): void {
  const target = (segments: readonly string[]) =>
    archive.pathFor(plan.homeDir, segments);
  archive.restoreDirectories((plan.directories ?? []).map(target));
  for (const file of plan.files) {
    const path = target(file.path);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    copyFileSync(
      archive.pathFor(plan.contentRoot, file.path),
      path,
      constants.COPYFILE_EXCL,
    );
    if (process.platform !== 'win32') chmodSync(path, file.mode);
    fsyncFileSync(path);
  }
  for (const link of plan.links) {
    const path = target(link.path);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    symlinkSync(link.target, path, archive.symlinkType(link));
  }
}

/**
 * Undoes a restore that stopped partway, so the home is what it was before.
 * While it was moving, nothing had been copied: what was moved goes back
 * beside what never was. While it was copying, the home held only copies,
 * which go first, unless someone used the half-restored home since: then that
 * is theirs, and stays. `ours` skips that question for a restore that failed
 * just now, under its own lease. Returns the record as it now stands.
 */
function undoRestore(
  { homeDir, keptDir, contentRoot, manifest }: RestorePlan,
  ours: boolean,
): KeptHomeDataRecord | null {
  let record = readKeptHomeDataRecord(keptDir);
  const write = (change: Partial<KeptHomeDataRecord>) => {
    if (!record) return;
    record = { ...record, ...change };
    writeKeptHomeDataRecord(keptDir, record);
  };
  if (record?.phase === 'copying') {
    if (!ours && !holdsOnlyCopies(homeDir, contentRoot, manifest)) {
      write({ phase: 'attempted', newerData: true });
      return record;
    }
    visitUpdateState(homeDir, (path) =>
      rmSync(path, { recursive: true, force: true }),
    );
    // From here all that is left is the person's own, in two places. Without
    // this, a second interruption would take what is back for copies.
    write({ phase: 'moving' });
  }
  if (record?.phase === 'moving') {
    const moved = join(keptDir, record.replaced);
    const conflict = existsSync(moved) && moveStateBack(moved, homeDir);
    write({ phase: 'attempted', newerData: record.newerData || conflict });
  }
  return record;
}

/** Moves the home's data aside and the backup in, or changes nothing. */
function replaceState(plan: RestorePlan, before: KeptHomeDataRecord): string {
  const { homeDir, keptDir } = plan;
  let record: KeptHomeDataRecord = {
    ...before,
    phase: 'moving',
    replaced: nextKeptName(keptDir, 'replaced'),
  };
  const write = (change: Partial<KeptHomeDataRecord>) => {
    record = { ...record, ...change };
    writeKeptHomeDataRecord(keptDir, record);
  };
  const recovery = archive.recoveryRecord(plan.manifest);
  write({});
  try {
    // The negative activation fence, before any authority state is replaced:
    // authority from the snapshot must never become current again.
    archive.publishRecoveryRecord(homeDir, recovery);
    moveStateAside(homeDir, join(keptDir, record.replaced));
    write({ phase: 'copying' });
    plan.options.afterRemove?.();
    copyBackupIntoHome(plan);
    archive.assertRestored(
      homeDir,
      plan,
      recovery,
      archive.canonicalLimits(plan.options, 'update'),
    );
    write({
      phase: 'replaced',
      restoredFingerprint: stationHomeStateFingerprint(homeDir),
    });
  } catch (error) {
    undoRestore(plan, true);
    throw error;
  }
  return join(keptDir, record.replaced);
}

/**
 * The restore a rollback runs, and the one a person chooses. The first
 * attempt records what the home held, so a later automatic one can tell that
 * someone has used the home since; it then changes nothing.
 */
export function restoreStationHomeUpdateBackup(
  options: StationHomeUpdateRestoreOptions,
): { manifest: StationHomeBackupManifest; replacedDir: string } {
  const plan = planRestore(options);
  const { homeDir, backupDir, keptDir, manifest } = plan;
  return underLease(options, homeDir, 'restore', () => {
    let record = undoRestore(plan, false);
    const fingerprint = stationHomeStateFingerprint(homeDir);
    if (
      record?.phase === 'replaced' &&
      record.restoredFingerprint === fingerprint
    )
      // Done before; only the caller's note of it was lost.
      return { manifest, replacedDir: join(keptDir, record.replaced) };
    if (record && !options.chosenByPerson) {
      if (record.fingerprint !== fingerprint && !record.newerData) {
        record = { ...record, newerData: true };
        writeKeptHomeDataRecord(keptDir, record);
      }
      if (record.newerData)
        throw new StationHomeNewerDataError(homeDir, backupDir);
    }
    if (!record) {
      record = newKeptHomeDataRecord(fingerprint, manifest.createdAt);
      writeKeptHomeDataRecord(keptDir, record);
    }
    assertRestorable(plan);
    return { manifest, replacedDir: replaceState(plan, record) };
  });
}

function underLease<T>(
  options: Pick<StationHomeUpdateRestoreOptions, 'lifecycleHooks'>,
  homeDir: string,
  what: string,
  act: () => T,
): T {
  let release: () => void;
  try {
    release = acquireStationHomeMaintenanceLease(
      homeDir,
      options.lifecycleHooks,
    ).release;
  } catch (error) {
    fail(
      `Station home must be inactive before ${what}; stop every instance and retry`,
      error,
    );
  }
  try {
    return act();
  } catch (error) {
    if (
      error instanceof StationHomeArchiveError ||
      error instanceof StationHomeNewerDataError
    )
      throw error;
    fail('update backup could not be restored', error);
  } finally {
    release();
  }
}

// --- the earlier copy --------------------------------------------------------

/** Whether `copy` is this backup, whole: its list and every byte it lists. */
function isWholeCopy(copy: string, backupDir: string): boolean {
  const list = (directory: string) =>
    readFileSync(join(directory, STATION_HOME_BACKUP_MANIFEST));
  try {
    if (!list(copy).equals(list(backupDir))) return false;
    archive.validateBackupDirectory(
      copy,
      archive.canonicalLimits({}, 'update'),
      'update',
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies the backup to another volume. The original stays until the copy is
 * on disk and every byte of it has been read back; a copy that fails is
 * removed, so a retry on a nearly full disk does not find it fuller.
 */
function copyAcrossVolumes(backupDir: string, earlier: string): void {
  const partial = `${earlier}.${randomUUID()}.tmp`;
  const sizes: number[] = [];
  visitLeaves(backupDir, [], (leaf) => sizes.push(lstatSync(leaf).size));
  archive.assertFreeSpace(
    dirname(earlier),
    sizes,
    undefined,
    'a copy of the earlier data',
    RESTORE_FREE_SPACE_MARGIN_BYTES,
  );
  try {
    cpSync(backupDir, partial, { recursive: true, verbatimSymlinks: true });
    visitLeaves(partial, [], (leaf) => {
      if (!lstatSync(leaf).isSymbolicLink()) fsyncFileSync(leaf);
    });
    archive.syncDirectoryTree(partial);
    if (!isWholeCopy(partial, backupDir))
      fail('the copy of the earlier data did not match it');
    renameSync(partial, earlier);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
}

function crossesVolumes(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EXDEV';
}

/**
 * Takes the backup out of the launcher's folder, where the next start deletes
 * it, and keeps it with the home. Returns where it is.
 */
export function keepEarlierStationHomeData(
  requestedHome: string,
  requestedBackup: string,
): string {
  const backupDir = realpathSync(resolve(requestedBackup));
  const keptDir = keptHomeDataDirectory(
    canonicalStationHome(requestedHome),
    backupDir,
  );
  const earlier = join(keptDir, KEPT_EARLIER_COPY);
  mkdirSync(keptDir, { recursive: true, mode: 0o700 });
  if (existsLink(earlier)) {
    // Kept by an attempt that stopped before its caller could note it, or cut
    // short by a power loss. Only every byte tells which.
    if (isWholeCopy(earlier, backupDir)) return earlier;
    renameSync(earlier, join(keptDir, nextKeptName(keptDir, 'damaged')));
  }
  try {
    renameSync(backupDir, earlier);
  } catch (error) {
    if (!crossesVolumes(error)) throw error;
    copyAcrossVolumes(backupDir, earlier);
  }
  fsyncDirectorySync(keptDir);
  return earlier;
}

/**
 * Keeps the backup a finished restore was made from. The home itself is now
 * the earlier data, proven by hash, so when a second copy does not fit on its
 * disk that is no reason to fail; the backup stays where it was.
 */
export function keepRestoredBackup(homeDir: string, backupDir: string): void {
  try {
    keepEarlierStationHomeData(homeDir, backupDir);
  } catch (error) {
    console.error(
      `Station could not keep a second copy of the earlier data: ${(error as Error).message}`,
    );
  }
}

/**
 * Keeps the home as it is and the earlier copy with it, out of reach of the
 * launcher that would put it back. "The current data" is all of it, so a
 * restore that stopped partway is undone first.
 */
export function keepCurrentStationHomeData(
  options: Pick<
    StationHomeUpdateRestoreOptions,
    'homeDir' | 'backupDir' | 'lifecycleHooks'
  >,
): string {
  const homeDir = canonicalStationHome(options.homeDir);
  const backupDir = realpathSync(resolve(options.backupDir));
  const keptDir = keptHomeDataDirectory(homeDir, backupDir);
  return underLease(options, homeDir, 'this', () => {
    const phase = readKeptHomeDataRecord(keptDir)?.phase;
    if (phase === 'moving' || phase === 'copying')
      undoRestore(planRestore(options), false);
    if (!readKeptHomeDataRecord(keptDir))
      writeKeptHomeDataRecord(
        keptDir,
        newKeptHomeDataRecord(stationHomeStateFingerprint(homeDir), ''),
      );
    return keepEarlierStationHomeData(homeDir, backupDir);
  });
}

// --- what a person chooses between -------------------------------------------

export interface StationHomeUpdateCopies {
  /** Null when the earlier copy's own list cannot be read. */
  earlier: { from: string; homeSchemaVersion: number; bytes: number } | null;
  /** The home as it is, or as undoing an interrupted restore will leave it. */
  current: {
    /** The newest change to the home's own state; null for an empty one. */
    changedAt: string | null;
    bytes: number;
    /** Null when nothing says which format the data has. */
    homeSchemaVersion: number | null;
    /** Files of the earlier copy that are gone, or cut short. */
    missing: { files: number; bytes: number };
  };
}

function readManifest(backupDir: string): StationHomeBackupManifest | null {
  try {
    return archive.strictManifest(
      JSON.parse(
        readFileSync(join(backupDir, STATION_HOME_BACKUP_MANIFEST), 'utf8'),
      ),
      archive.canonicalLimits({}, 'update'),
      'update',
    );
  } catch {
    return null;
  }
}

/** Where the current data is, home first: a stopped restore splits it. */
function currentDataRoots(
  homeDir: string,
  backupDir: string,
  manifest: StationHomeBackupManifest | null,
): string[] {
  const keptDir = keptHomeDataDirectory(homeDir, backupDir);
  const record = readKeptHomeDataRecord(keptDir);
  if (record?.phase !== 'moving' && record?.phase !== 'copying')
    return [homeDir];
  const moved = join(keptDir, record.replaced);
  if (!existsSync(moved)) return [homeDir];
  if (record.phase === 'moving') return [homeDir, moved];
  return manifest && holdsOnlyCopies(homeDir, join(backupDir, 'home'), manifest)
    ? [moved]
    : [homeDir];
}

function schemaVersionIn(roots: string[]): number | null {
  for (const root of roots) {
    try {
      const { version } = JSON.parse(
        readFileSync(join(root, STATION_HOME_SCHEMA_FILE), 'utf8'),
      );
      if (Number.isSafeInteger(version)) return version;
    } catch {
      // Not in this part of the home.
    }
  }
  return null;
}

function measureState(roots: string[]): {
  bytes: number;
  changedAt: string | null;
} {
  let bytes = 0;
  let changed = 0;
  for (const root of roots)
    visitUpdateState(root, (path, segments) =>
      visitLeaves(path, segments, (leaf) => {
        const stats = lstatSync(leaf);
        bytes += stats.size;
        changed = Math.max(changed, stats.mtimeMs);
      }),
    );
  return {
    bytes,
    changedAt: changed === 0 ? null : new Date(changed).toISOString(),
  };
}

/** The data Station uses now, to compare a kept copy with. */
export function measureStationHomeState(homeDir: string) {
  return measureState([homeDir]);
}

/** Changes nothing. */
export function inspectStationHomeUpdateCopies(
  homeDir: string,
  backupDir: string,
): StationHomeUpdateCopies {
  const manifest = readManifest(backupDir);
  const roots = currentDataRoots(homeDir, backupDir, manifest);
  const state = measureState(roots);
  const isThere = (file: StationHomeBackupFile) =>
    roots.some((root) => {
      const path = archive.pathFor(root, file.path);
      if (!existsSync(path)) return false;
      const size = lstatSync(path).size;
      // Shorter AND the start of the earlier bytes: a copy that was cut off.
      return (
        size >= file.size ||
        !startsAs(
          path,
          size,
          archive.pathFor(join(backupDir, 'home'), file.path),
        )
      );
    });
  const missing = (manifest?.files ?? []).filter(
    (file) =>
      !archive.outsideUpdate(file.path) &&
      !archive.recoveryPath(file.path) &&
      !isThere(file),
  );
  return {
    earlier: manifest && {
      from: manifest.createdAt,
      homeSchemaVersion: manifest.homeSchemaVersion,
      bytes: manifest.totalBytes,
    },
    current: {
      ...state,
      homeSchemaVersion: schemaVersionIn(roots),
      missing: {
        files: missing.length,
        bytes: missing.reduce((total, file) => total + file.size, 0),
      },
    },
  };
}
