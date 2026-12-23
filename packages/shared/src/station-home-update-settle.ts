/**
 * Settles a failed update the way a person chose (station-home-update-hold.ts
 * says when one is needed): put the earlier data back, or use the current
 * data. Either way the other copy is kept, and the launcher's own record is
 * closed, so no launcher, new or already installed, tries the restore again.
 *
 * The launcher's lock decides who may act. A launcher holds it for as long as
 * it runs, also while it waits after giving up, so the service has to be
 * stopped through its service manager first: one that is only killed is
 * started again and restores. Holding the lock here keeps a launcher that
 * does start, and a second window, from acting at the same time.
 */
import { randomUUID } from 'node:crypto';
import {
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { writeJsonDurably } from './durable-json-file.js';
import { isObjectRecord } from './object-record.js';
import {
  lookupProcessBirthFingerprint,
  resolveOwnProcessIdentity,
} from './process-identity.mjs';
import {
  SERVICE_LAUNCHER_PROTOCOL,
  SERVICE_LAUNCHER_SETTLING,
  serviceUpdatePaths,
} from './service-launcher-protocol.js';
import {
  keptHomeDataDirectory,
  readKeptHomeDataRecord,
} from './station-home-kept-data.js';
import { STATION_HOME_SCHEMA_VERSION } from './station-home-schema.js';
import {
  readStationHomeUpdateHold,
  type StationHomeUpdateHold,
  updateBackups,
} from './station-home-update-hold.js';
import {
  inspectStationHomeUpdateCopies,
  keepCurrentStationHomeData,
  keepEarlierStationHomeData,
  keepRestoredBackup,
  restoreStationHomeUpdateBackup,
  type StationHomeUpdateCopies,
} from './station-home-update-restore.js';

export type StationHomeUpdateChoice = 'earlier' | 'current';

/** Why a choice is not offered. */
export type StationHomeUpdateChoiceProblem =
  /** The earlier copy's own list of files cannot be read. */
  | 'earlier-unreadable'
  /** The Station that would open the current data cannot read its format. */
  | 'current-too-new'
  /** The current data has lost the file that says what it is. */
  | 'current-incomplete'
  /** The home's disk is too full for it (`missingBytes`). */
  | 'no-room';

export interface StationHomeUpdateChoices extends StationHomeUpdateCopies {
  hold: StationHomeUpdateHold;
  problems: Partial<
    Record<StationHomeUpdateChoice, StationHomeUpdateChoiceProblem>
  >;
  /** Where the copy that is not chosen will be. */
  keptDir: string;
}

/**
 * What can be chosen, read without changing anything. `openedBy` is who opens
 * the home next: this Station (the desktop app, with its own server), or the
 * service's previous version, which reads no newer format than its own.
 */
export function readStationHomeUpdateChoices(
  hold: StationHomeUpdateHold,
  openedBy: 'this-station' | 'service',
): StationHomeUpdateChoices {
  const copies = inspectStationHomeUpdateCopies(hold.homeDir, hold.backupDir);
  const problems: StationHomeUpdateChoices['problems'] = {};
  if (!copies.earlier) problems.earlier = 'earlier-unreadable';
  const readable =
    openedBy === 'service' && copies.earlier
      ? Math.min(copies.earlier.homeSchemaVersion, STATION_HOME_SCHEMA_VERSION)
      : STATION_HOME_SCHEMA_VERSION;
  // As the home will be once a stopped restore is undone, which choosing it
  // does first.
  const format = copies.current.homeSchemaVersion;
  if (format === null) problems.current = 'current-incomplete';
  else if (format > readable) problems.current = 'current-too-new';
  for (const choice of ['earlier', 'current'] as const)
    if (copies.missingBytes[choice] > 0) problems[choice] ??= 'no-room';
  return {
    ...copies,
    hold,
    problems,
    keptDir: keptHomeDataDirectory(hold.homeDir, hold.backupDir),
  };
}

/** The service is running, starting, or being settled by someone else. */
export class StationUpdateLauncherBusyError extends Error {
  readonly code = 'STATION_UPDATE_LAUNCHER_BUSY';

  constructor(installRoot: string) {
    super(
      `STATION_UPDATE_LAUNCHER_BUSY: the service of ${installRoot} is still running, or another window is settling this update. Nothing was changed`,
    );
    this.name = 'StationUpdateLauncherBusyError';
  }
}

/** Another window, or the launcher, settled it first. */
export class StationHomeUpdateAlreadySettledError extends Error {
  readonly code = 'STATION_HOME_UPDATE_ALREADY_SETTLED';

  constructor() {
    super(
      'STATION_HOME_UPDATE_ALREADY_SETTLED: this update was settled in the meantime. Nothing was changed',
    );
    this.name = 'StationHomeUpdateAlreadySettledError';
  }
}

/** The launcher's grace for a lock that is still being written. */
const UNREADABLE_LOCK_GRACE_MS = 10_000;

function lockIsHeld(path: string): boolean {
  let holder: unknown;
  try {
    holder = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    holder = undefined;
  }
  if (
    !isObjectRecord(holder) ||
    !Number.isInteger(holder.pid) ||
    typeof holder.birth !== 'string'
  )
    return Date.now() - statSync(path).mtimeMs < UNREADABLE_LOCK_GRACE_MS;
  const pid = holder.pid as number;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
  }
  const birth = lookupProcessBirthFingerprint(pid);
  // Unknown is held: only another start time proves the pid was reused.
  return birth == null || birth === holder.birth;
}

/** Whether a launcher of this install is running, or a choice being applied. */
export function updateLauncherIsRunning(installRoot: string): boolean {
  const lock = join(
    serviceUpdatePaths(installRoot).runtime,
    'service-state.lock',
  );
  return existsSync(lock) && lockIsHeld(lock);
}

/**
 * Publishes `source` as `target`, which must not exist (EEXIST). A volume
 * without hard links gets an exclusive create, as in the launcher.
 */
function createExclusively(source: string, target: string): void {
  try {
    linkSync(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error;
    copyFileSync(source, target, constants.COPYFILE_EXCL);
  }
}

/**
 * The launcher's own lock (`acquireStateLock` in station-launcher.mjs), in its
 * format, so launchers already installed respect it.
 */
function acquireLauncherLock(installRoot: string): () => void {
  const lock = join(
    serviceUpdatePaths(installRoot).runtime,
    'service-state.lock',
  );
  const own = resolveOwnProcessIdentity(process.pid);
  if (own.state !== 'exact')
    throw new Error("this process's own start time could not be read");
  const token = randomUUID();
  const staged = `${lock}.${process.pid}.${token}.tmp`;
  writeFileSync(
    staged,
    `${JSON.stringify({ pid: process.pid, birth: own.identity.start, token })}\n`,
    { mode: 0o600, flag: 'wx' },
  );
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        createExclusively(staged, lock);
        return () => {
          try {
            if (JSON.parse(readFileSync(lock, 'utf8')).token === token)
              unlinkSync(lock);
          } catch {
            // Already gone, or someone else's: leave it.
          }
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      try {
        const judged = readFileSync(lock, 'utf8');
        if (lockIsHeld(lock)) break;
        // Remove it only if it is still the lock that was judged stale.
        const aside = `${lock}.stale.${process.pid}.${randomUUID()}`;
        renameSync(lock, aside);
        if (readFileSync(aside, 'utf8') !== judged) {
          try {
            createExclusively(aside, lock);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          }
        }
        rmSync(aside, { force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    throw new StationUpdateLauncherBusyError(installRoot);
  } finally {
    rmSync(staged, { force: true });
  }
}

/** The version `current` names, for a record that cannot say. */
function currentVersion(installRoot: string): string {
  const current = realpathSync(join(installRoot, 'current'));
  if (dirname(current) !== realpathSync(join(installRoot, 'versions')))
    throw new Error(`${installRoot}/current names no installed version`);
  return basename(current);
}

/** Closes the launcher's record in a form every launcher accepts. */
function closeLauncherRecord(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
  keptDir: string,
): void {
  const { state: path } = serviceUpdatePaths(hold.installRoot);
  let state: unknown;
  try {
    state = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // Damaged: kept beside the data, and replaced by one that can be read.
    if (existsSync(path))
      copyFileSync(path, join(keptDir, 'service-state.damaged.json'));
  }
  const update = isObjectRecord(state) ? state.update : undefined;
  if (
    !isObjectRecord(state) ||
    !isObjectRecord(update) ||
    hold.state === 'unreadable'
  ) {
    writeJsonDurably(path, {
      protocol: SERVICE_LAUNCHER_PROTOCOL,
      activeVersion: currentVersion(hold.installRoot),
    });
    return;
  }
  writeJsonDurably(path, {
    ...state,
    protocol: SERVICE_LAUNCHER_PROTOCOL,
    activeVersion: update.fromVersion,
    update: {
      id: update.id,
      fromVersion: update.fromVersion,
      targetVersion: update.targetVersion,
      ...(typeof update.requestId === 'string'
        ? { requestId: update.requestId }
        : {}),
      status: choice === 'earlier' ? 'rolled-back' : 'failed',
      reason:
        choice === 'earlier' ? 'earlier-data-chosen' : 'current-data-chosen',
      attempts: update.attempts,
      finishedAt: new Date().toISOString(),
    },
  });
}

/**
 * Writes the launcher's record in a form that no launcher acts on, for as
 * long as the person's data is in two places. One that starts then, say after
 * a power cut, would run its restore, and an earlier version's deletes what
 * it finds in the home. Everything else in the record stays readable, so the
 * home stays held. Returns how to put it back.
 */
function parkLauncherRecord(hold: StationHomeUpdateHold): () => void {
  // Already one that launchers refuse.
  if (hold.state === 'unreadable') return () => undefined;
  const { state: path } = serviceUpdatePaths(hold.installRoot);
  const state: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isObjectRecord(state)) throw new Error(`${path} is not a record`);
  writeJsonDurably(path, { ...state, protocol: SERVICE_LAUNCHER_SETTLING });
  return () =>
    writeJsonDurably(path, { ...state, protocol: SERVICE_LAUNCHER_PROTOCOL });
}

/** The person's data may be in two places: a restore stopped partway. */
function dataIsSplit(hold: StationHomeUpdateHold): boolean {
  const record = readKeptHomeDataRecord(
    keptHomeDataDirectory(hold.homeDir, hold.backupDir),
  );
  return (
    record === 'damaged' ||
    record?.phase === 'moving' ||
    record?.phase === 'copying'
  );
}

/**
 * Applies the choice. The caller has stopped the service through its service
 * manager. Returns where the copy that was not chosen is kept.
 */
export function settleStationHomeUpdate(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
): { keptCopy: string } {
  const release = acquireLauncherLock(hold.installRoot);
  try {
    if (readStationHomeUpdateHold(hold.homeDir)?.updateId !== hold.updateId)
      throw new StationHomeUpdateAlreadySettledError();
    let keptCopy: string;
    const unpark = parkLauncherRecord(hold);
    try {
      keptCopy = applyChoice(hold, choice);
    } catch (error) {
      if (!dataIsSplit(hold)) unpark();
      throw error;
    }
    // The launcher sweeps every backup its record does not name.
    if (hold.state === 'unreadable')
      for (const other of updateBackups(hold.installRoot))
        if (other !== hold.backupDir)
          keepEarlierStationHomeData(hold.homeDir, other);
    closeLauncherRecord(
      hold,
      choice,
      keptHomeDataDirectory(hold.homeDir, hold.backupDir),
    );
    return { keptCopy };
  } finally {
    release();
  }
}

function applyChoice(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
): string {
  if (choice === 'current') return keepCurrentStationHomeData(hold);
  const { replacedDir, wholeBackup } = restoreStationHomeUpdateBackup({
    homeDir: hold.homeDir,
    backupDir: hold.backupDir,
    chosenByPerson: true,
  });
  if (!wholeBackup) keepRestoredBackup(hold.homeDir, hold.backupDir);
  return replacedDir;
}

/** The same, once a service that was just stopped has let go of the update. */
export async function settleStationHomeUpdateWhenReleased(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
  timeoutMs = 30_000,
): Promise<{ keptCopy: string }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return settleStationHomeUpdate(hold, choice);
    } catch (error) {
      if (
        !(error instanceof StationUpdateLauncherBusyError) ||
        Date.now() > deadline
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}
