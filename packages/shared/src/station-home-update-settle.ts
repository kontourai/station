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
  mkdirSync,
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
  findKeptEarlierCopy,
  inspectStationHomeUpdateCopies,
  keepCurrentStationHomeData,
  keepEarlierStationHomeData,
  keepRestoredBackup,
  measureStationHomeState,
  restoreStationHomeUpdateBackup,
  type StationHomeUpdateCopies,
  setBackupAside,
  stationHomeDataFormat,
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
  const keptDir = keptHomeDataDirectory(hold.homeDir, hold.backupDir);
  if (hold.state === 'settling')
    // Decided already; what is asked is only whether to go on without the
    // earlier copy, which is damaged or gone. That needs nothing.
    return {
      hold,
      keptDir,
      earlier: null,
      current: {
        ...measureStationHomeState(hold.homeDir),
        homeSchemaVersion: stationHomeDataFormat(hold.homeDir),
        missing: { files: 0, bytes: 0 },
        partlyKeptAside: false,
        isEarlierData: false,
      },
      problems: { earlier: 'earlier-unreadable' },
      missingBytes: { earlier: 0, current: 0 },
    };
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
    keptDir,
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

/**
 * Closes the launcher's record in a form every launcher accepts. The last
 * step: whatever stops before it leaves a record no launcher acts on, and
 * `finishStationHomeUpdateChoice` comes here again.
 */
function closeLauncherRecord(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
): void {
  // Launchers from before this one delete every backup the record does not
  // name. Usually there is none.
  const others = updateBackups(hold.installRoot).filter(
    (path) => path !== hold.backupDir,
  );
  for (const other of others) keepOtherBackup(hold.homeDir, other);
  const { state: path } = serviceUpdatePaths(hold.installRoot);
  const { settling: _settling, ...state } = readLauncherRecord(path);
  const update = state.update;
  if (!isObjectRecord(update) || !hold.fromVersion || !hold.targetVersion) {
    writeJsonDurably(path, {
      protocol: SERVICE_LAUNCHER_PROTOCOL,
      activeVersion: currentVersion(hold.installRoot),
    });
    others.forEach(removeSpareBackup);
    return;
  }
  writeJsonDurably(path, {
    ...state,
    protocol: SERVICE_LAUNCHER_PROTOCOL,
    activeVersion: hold.fromVersion,
    update: {
      id: update.id,
      fromVersion: hold.fromVersion,
      targetVersion: hold.targetVersion,
      ...(typeof update.requestId === 'string'
        ? { requestId: update.requestId }
        : {}),
      status: choice === 'earlier' ? 'rolled-back' : 'failed',
      reason:
        choice === 'earlier' ? 'earlier-data-chosen' : 'current-data-chosen',
      startedAt: update.startedAt,
      backedUpAt: update.backedUpAt,
      trialStartedAt: update.trialStartedAt,
      restored: choice === 'earlier' ? 'yes' : 'no',
      attempts: Number.isInteger(update.attempts) ? update.attempts : 0,
      finishedAt: new Date().toISOString(),
    },
  });
  others.forEach(removeSpareBackup);
}

/** Not part of the choice, so it never keeps the record from being closed. */
function keepOtherBackup(homeDir: string, backupDir: string): void {
  try {
    keepEarlierStationHomeData(homeDir, backupDir);
  } catch (error) {
    // Not enough room beside the home, say. It is safe from launchers here.
    console.error(
      `An older backup could not be kept with your data (${(error as Error).message}). It is in ${setBackupAside(backupDir)}`,
    );
  }
}

/** One whose every byte is kept with the home, or in it; on another volume it
 * was copied there. The update is settled, so failing to is no failure. */
function removeSpareBackup(backupDir: string): void {
  try {
    rmSync(backupDir, { recursive: true, force: true });
  } catch (error) {
    console.error(`could not remove ${backupDir}: ${(error as Error).message}`);
  }
}

function readLauncherRecord(path: string): Record<string, unknown> {
  const state: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isObjectRecord(state)) throw new Error(`${path} is not a record`);
  return state;
}

/**
 * Writes the launcher's record in a form that no launcher acts on, for as
 * long as the person's data is in two places. One that starts then, say after
 * a power cut, would run its restore, and an earlier version's deletes what
 * it finds in the home. The record still names the update, and now the choice
 * too, so the home stays held until that is finished. Returns how to put it
 * back.
 */
function parkLauncherRecord(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
): () => void {
  const { state: path } = serviceUpdatePaths(hold.installRoot);
  const park = (state: Record<string, unknown>) =>
    writeJsonDurably(path, {
      ...state,
      protocol: SERVICE_LAUNCHER_SETTLING,
      settling: choice,
    });
  if (hold.state === 'unreadable') {
    // A record that nobody can read is kept beside the data. The one written
    // in its place is as good while nothing is decided, so it can stay.
    const keptDir = keptHomeDataDirectory(hold.homeDir, hold.backupDir);
    mkdirSync(keptDir, { recursive: true, mode: 0o700 });
    if (existsSync(path))
      copyFileSync(path, join(keptDir, 'service-state.damaged.json'));
    park({
      activeVersion: currentVersion(hold.installRoot),
      update: { id: hold.updateId, status: 'needs-operator' },
    });
    return () => undefined;
  }
  const state = readLauncherRecord(path);
  park(state);
  if (!hold.fromVersion || !hold.targetVersion) return () => undefined;
  const { settling: _settling, ...before } = state;
  return () =>
    writeJsonDurably(path, { ...before, protocol: SERVICE_LAUNCHER_PROTOCOL });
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
 * manager. Returns where the copy that was not chosen is kept; null when it
 * is damaged or gone, and the person went on without it.
 */
export function settleStationHomeUpdate(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
): { keptCopy: string | null } {
  const release = acquireLauncherLock(hold.installRoot);
  try {
    const now = readStationHomeUpdateHold(hold.homeDir);
    if (now?.updateId !== hold.updateId)
      throw new StationHomeUpdateAlreadySettledError();
    if (now.state === 'settling') {
      if (choice === 'earlier')
        throw new Error('the earlier copy is damaged or gone');
      closeLauncherRecord(now, recordedChoice(now));
      return { keptCopy: null };
    }
    let applied: { keptCopy: string; backupIsSpare: boolean };
    const unpark = parkLauncherRecord(now, choice);
    try {
      applied = applyChoice(now, choice);
    } catch (error) {
      if (!dataIsSplit(now)) unpark();
      throw error;
    }
    closeLauncherRecord(now, choice);
    if (applied.backupIsSpare) removeSpareBackup(now.backupDir);
    return { keptCopy: applied.keptCopy };
  } finally {
    release();
  }
}

/** The choice that was being applied when the record was parked. */
function recordedChoice(hold: StationHomeUpdateHold): StationHomeUpdateChoice {
  const { state } = serviceUpdatePaths(hold.installRoot);
  return readLauncherRecord(state).settling === 'earlier'
    ? 'earlier'
    : 'current';
}

export interface FinishedStationHomeUpdateChoice {
  hold: StationHomeUpdateHold;
  choice: StationHomeUpdateChoice;
  keptCopy: string;
  /** The service's version can read the format of the data. */
  serviceCanUseIt: boolean;
}

/**
 * Closes a choice whose data is all in place, but whose record is not closed:
 * Station stopped right before that. Only when the earlier copy is kept
 * whole. Otherwise it changes nothing, the home stays held, and a person is
 * shown what there is. Null when there was nothing to finish.
 */
function finishStationHomeUpdateChoice(
  homeDir: string,
): FinishedStationHomeUpdateChoice | null {
  const found = readStationHomeUpdateHold(homeDir);
  if (found?.state !== 'settling') return null;
  const release = acquireLauncherLock(found.installRoot);
  try {
    const hold = readStationHomeUpdateHold(homeDir);
    if (hold?.state !== 'settling' || hold.updateId !== found.updateId)
      return null;
    const earlier = findKeptEarlierCopy(hold.homeDir, hold.backupDir);
    if (!earlier) return null;
    const choice = recordedChoice(hold);
    closeLauncherRecord(hold, choice);
    return {
      hold,
      choice,
      keptCopy: earlier.path,
      serviceCanUseIt:
        (stationHomeDataFormat(hold.homeDir) ?? 0) <= earlier.homeSchemaVersion,
    };
  } finally {
    release();
  }
}

function applyChoice(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
): { keptCopy: string; backupIsSpare: boolean } {
  if (choice === 'current')
    return { keptCopy: keepCurrentStationHomeData(hold), backupIsSpare: true };
  const { replacedDir, wholeBackup } = restoreStationHomeUpdateBackup({
    homeDir: hold.homeDir,
    backupDir: hold.backupDir,
    chosenByPerson: true,
  });
  return {
    keptCopy: replacedDir,
    backupIsSpare:
      wholeBackup || keepRestoredBackup(hold.homeDir, hold.backupDir),
  };
}

/** The same, once a service that was just stopped has let go of the update. */
export async function settleStationHomeUpdateWhenReleased(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
  timeoutMs?: number,
): Promise<{ keptCopy: string | null }> {
  return whenReleased(() => settleStationHomeUpdate(hold, choice), timeoutMs);
}

/** The same: a launcher holds the lock also while it refuses to start. */
export async function finishStationHomeUpdateChoiceWhenReleased(
  homeDir: string,
  timeoutMs?: number,
): Promise<FinishedStationHomeUpdateChoice | null> {
  return whenReleased(() => finishStationHomeUpdateChoice(homeDir), timeoutMs);
}

async function whenReleased<T>(act: () => T, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return act();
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
