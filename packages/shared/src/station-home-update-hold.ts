/**
 * Whether a Station home is waiting for a failed update to be settled.
 *
 * The fixed service launcher (packaging/portable-server/bin/station-launcher.mjs)
 * backs the home up, trials the next version on it and, when the trial fails,
 * puts the backup back. While that is unfinished the home may hold the trial's
 * writes, or half of a restore, and a later launcher start puts the backup
 * back over whatever is there. A Station started on it meanwhile would lose
 * everything done in it, so nothing but that launcher's own child may.
 *
 * This reads only what launchers already write, because the launcher file is
 * fixed at `service install`: the home's service manifests
 * (`<home>/service/*.json`) name the install root, whose
 * `runtime/service-state.json` is the launcher's record and whose
 * `runtime/update-backups/<update id>` is the earlier copy of the home.
 *
 * What makes a hold is that earlier copy. Without one no restore can happen,
 * so a record that is stale, damaged or about another home never blocks a
 * healthy Station: a manifest naming a removed install, a copied or moved
 * home, or an update that never made a backup is not a hold. The exception is
 * a record that says a choice is being applied: that moves the copy away.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { isObjectRecord } from './object-record.js';
import {
  resolveOwnProcessIdentity,
  WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS,
  WINDOWS_OWN_PROCESS_BIRTH_RETRY_TIMEOUT_MS,
} from './process-identity.mjs';
import {
  installedVersionCanRecover,
  readServiceLauncherContext,
  SERVICE_LAUNCHER_SETTLING,
  serviceUpdatePaths,
} from './service-launcher-protocol.js';
import { windowsPowerShellProgram } from './windows-system-utility.mjs';

/** Starts the refusal's line; the desktop app matches it to stop retrying. */
export const STATION_HOME_UPDATE_UNFINISHED = 'STATION_HOME_UPDATE_UNFINISHED';

const UPDATE_ID = /^[0-9a-f-]{36}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

export interface StationHomeUpdateHold {
  homeDir: string;
  /** The service whose launcher owns the unfinished update. */
  instance: string;
  installRoot: string;
  updateId: string;
  /** The copy of the home from before the update. */
  backupDir: string;
  /** Absent when the launcher's record cannot be read. */
  fromVersion?: string;
  targetVersion?: string;
  /**
   * `unreadable`: a backup is there, but not a record that explains it. The
   * launcher would sweep every other one, so a choice keeps them all.
   *
   * `settling`: a choice was applied, and Station stopped before it closed
   * the record. The backup is with the kept copies already, and no launcher
   * starts until the record is closed (`finishStationHomeUpdateChoice`).
   */
  state: 'pending' | 'needs-operator' | 'unreadable' | 'settling';
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Archive services registered for exactly this home, by install root. */
function launcherServices(
  homeDir: string,
): { instance: string; installRoot: string }[] {
  let names: string[];
  try {
    names = readdirSync(join(homeDir, 'service')).sort();
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    if (!name.endsWith('.json')) return [];
    const manifest = readJson(join(homeDir, 'service', name));
    if (
      !isObjectRecord(manifest) ||
      manifest.platform !== process.platform ||
      typeof manifest.installRoot !== 'string' ||
      manifest.installRoot === ''
    )
      return [];
    // A copied or moved home carries the original's manifest: that service's
    // launcher restores the original, never this one.
    if (
      typeof manifest.baseDir === 'string' &&
      realOrSelf(manifest.baseDir) !== realOrSelf(homeDir)
    )
      return [];
    return [
      {
        instance:
          typeof manifest.instanceId === 'string'
            ? manifest.instanceId
            : basename(name, '.json'),
        installRoot: manifest.installRoot,
      },
    ];
  });
}

function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Completed backups; a staging copy's name (`.<id>.…tmp`) is not one. */
export function updateBackups(installRoot: string): string[] {
  const root = join(serviceUpdatePaths(installRoot).runtime, 'update-backups');
  try {
    return readdirSync(root)
      .filter((name) => UPDATE_ID.test(name) && isDirectory(join(root, name)))
      .map((name) => join(root, name));
  } catch {
    return [];
  }
}

function holdOf(
  homeDir: string,
  service: { instance: string; installRoot: string },
): StationHomeUpdateHold | null {
  const backups = updateBackups(service.installRoot);
  const { state: statePath, runtime } = serviceUpdatePaths(service.installRoot);
  const state = readJson(statePath);
  const update = isObjectRecord(state) ? state.update : undefined;
  if (
    isObjectRecord(update) &&
    typeof update.id === 'string' &&
    typeof update.status === 'string'
  ) {
    // A settled update whose backup the launcher has not swept yet.
    if (update.status !== 'pending' && update.status !== 'needs-operator')
      return null;
    const backupDir = backups.find((path) => basename(path) === update.id);
    const settling =
      !backupDir &&
      isObjectRecord(state) &&
      state.protocol === SERVICE_LAUNCHER_SETTLING &&
      UPDATE_ID.test(update.id);
    if (!backupDir && !settling) return null;
    const version = (value: unknown) =>
      typeof value === 'string' && VERSION.test(value) ? value : undefined;
    return {
      homeDir,
      ...service,
      updateId: update.id,
      // Where it was: its name also names its kept copies.
      backupDir: backupDir ?? join(runtime, 'update-backups', update.id),
      fromVersion: version(update.fromVersion),
      targetVersion: version(update.targetVersion),
      state: settling ? 'settling' : update.status,
    };
  }
  if (backups.length === 0) return null;
  // A readable record with no update: the backup is a leftover.
  if (
    isObjectRecord(state) &&
    state.update === undefined &&
    'protocol' in state
  )
    return null;
  // No record says which copy matters; the person decides, and every copy is
  // kept whatever they choose.
  const [backupDir] = backups;
  return {
    homeDir,
    ...service,
    updateId: basename(backupDir),
    backupDir,
    state: 'unreadable',
  };
}

/** The unfinished update this home is waiting for, or null. Read-only. */
export function readStationHomeUpdateHold(
  homeDir: string,
): StationHomeUpdateHold | null {
  for (const service of launcherServices(homeDir)) {
    if (!existsSync(service.installRoot)) continue;
    const hold = holdOf(homeDir, service);
    if (hold) return hold;
  }
  return null;
}

export interface LauncherAncestryDependencies {
  /** This process holds a live channel to the process supervisor. */
  supervised?: boolean;
  env?: NodeJS.ProcessEnv;
  parentPid?: number;
  parentOf?: (pid: number) => number | null;
  birthOf?: (pid: number) => string | null | undefined;
}

/** By path where there is one: a service may run with a bare PATH. */
function systemProgram(path: string, name: string): string {
  return existsSync(path) ? path : name;
}

function parentOfProcess(pid: number): number | null {
  const [program, args] =
    process.platform === 'win32'
      ? [
          systemProgram(
            join(
              process.env.SystemRoot ?? 'C:\\Windows',
              'System32/WindowsPowerShell/v1.0/powershell.exe',
            ),
            'powershell.exe',
          ),
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            windowsPowerShellProgram(
              // Needs no module, whose first load can take longer than the rest.
              `([wmi]"Win32_Process.Handle='${pid}'").ParentProcessId`,
            ),
          ],
        ]
      : [systemProgram('/bin/ps', 'ps'), ['-o', 'ppid=', '-p', String(pid)]];
  // Not finding out refuses a good update, and PowerShell's first start on a
  // slow computer can take longer than the first limit.
  for (const timeout of [
    WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS,
    WINDOWS_OWN_PROCESS_BIRTH_RETRY_TIMEOUT_MS,
  ]) {
    const probe = spawnSync(program, args, {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
    });
    const parent = Number(probe.stdout?.trim());
    if (probe.status === 0 && Number.isInteger(parent) && parent > 0)
      return parent;
    // It answered, so asking again would not change it.
    if (probe.status !== null) return null;
  }
  return null;
}

/** When a process started, with the patience a process has for its own. */
function birthOfProcess(pid: number): string | null {
  const probe = resolveOwnProcessIdentity(pid);
  return probe.state === 'exact' ? probe.identity.start : null;
}

/**
 * Whether this process is the server the held update's own launcher is
 * trialling. The environment alone cannot say so: any process a Station
 * starts can inherit or set a variable. The operating system's parent links
 * can: the launcher that holds the install's lock started `service run`,
 * which started this process, or, in a shipped archive, started the process
 * supervisor that forked it. That one extra level counts only for a process
 * with a live channel to that supervisor. A server started from a shell the
 * trialled Station opened has no such channel, and more levels in between.
 */
export function startedByHoldingLauncher(
  hold: StationHomeUpdateHold,
  dependencies: LauncherAncestryDependencies = {},
): boolean {
  const context = readServiceLauncherContext(dependencies.env ?? process.env);
  if (
    context?.role !== 'trial' ||
    context.updateId !== hold.updateId ||
    realOrSelf(context.installRoot) !== realOrSelf(hold.installRoot)
  )
    return false;
  const lock = readJson(
    join(serviceUpdatePaths(hold.installRoot).runtime, 'service-state.lock'),
  );
  if (!isObjectRecord(lock) || typeof lock.pid !== 'number') return false;
  const parentOf = dependencies.parentOf ?? parentOfProcess;
  const parent = dependencies.parentPid ?? process.ppid;
  let ancestor = parentOf(parent);
  if (ancestor !== lock.pid && ancestor !== null && dependencies.supervised)
    ancestor = parentOf(ancestor);
  if (ancestor !== lock.pid) return false;
  const birthOf = dependencies.birthOf ?? birthOfProcess;
  return typeof lock.birth === 'string' && birthOf(lock.pid) === lock.birth;
}

export class StationHomeUpdateUnfinishedError extends Error {
  readonly code = STATION_HOME_UPDATE_UNFINISHED;

  constructor(readonly hold: StationHomeUpdateHold) {
    super(describeStationHomeUpdateHold(hold));
    this.name = 'StationHomeUpdateUnfinishedError';
  }
}

/**
 * `value` as one word a person can paste into their shell, or null when that
 * is not certain (a control character, or a quote on Windows, whose shells
 * disagree about escaping one).
 */
function pasteable(value: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is the test
  if (value === '' || /[\u0000-\u001f\u007f]/.test(value)) return null;
  if (/^[A-Za-z0-9_./:@%+,-]+$/.test(value)) return value;
  if (process.platform === 'win32')
    return /["%$`!]/.test(value) ? null : `"${value}"`;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The command that settles the hold, by the installed version's own path: the
 * name on the PATH differs by channel and may belong to another install. Null
 * when that version is too old to have it, or when it cannot be pasted.
 */
export function stationHomeUpdateRecoverCommand(
  hold: StationHomeUpdateHold,
): string | null {
  if (!installedVersionCanRecover(hold.installRoot)) return null;
  const program = pasteable(
    join(
      hold.installRoot,
      'current',
      'bin',
      process.platform === 'win32' ? 'station.cmd' : 'station',
    ),
  );
  const base = pasteable(hold.homeDir);
  if (!program || !base) return null;
  // PowerShell takes a quoted path for text unless it is called.
  const call = program.startsWith('"') ? '& ' : '';
  return `${call}${program} service recover --base=${base}`;
}

/** What to do, for a person who may have no command that can do it yet. */
export function describeStationHomeUpdateRecovery(
  hold: StationHomeUpdateHold,
): string {
  const command = stationHomeUpdateRecoverCommand(hold);
  const aim =
    hold.state === 'settling' ? 'finish it' : 'choose which data to use';
  return command
    ? `To ${aim}, run${process.platform === 'win32' ? ' in PowerShell' : ''}: ${command}`
    : `To ${aim}, open the Station desktop app, or run the current Station installer: it switches nothing and prints the command to use`;
}

/** What happened, for every command that refuses because of it. */
export function describeStationHomeUpdateState(
  hold: StationHomeUpdateHold,
): string {
  return hold.state === 'settling'
    ? 'Station stopped while it was finishing your choice about a failed update'
    : "its last update didn't finish, and your earlier data wasn't put back";
}

/** One line that starts with the code, then what happened and what to do. */
export function describeStationHomeUpdateHold(
  hold: StationHomeUpdateHold,
): string {
  if (hold.state === 'settling')
    return `${STATION_HOME_UPDATE_UNFINISHED}: ${describeStationHomeUpdateState(hold)}. Station is staying closed until that is done. ${describeStationHomeUpdateRecovery(hold)}`;
  const target = hold.targetVersion ? ` to Station ${hold.targetVersion}` : '';
  return (
    `${STATION_HOME_UPDATE_UNFINISHED}: The update${target} didn't finish, and your earlier data wasn't put back. ` +
    `Station is staying closed so nothing gets overwritten. Don't restart its service. ${describeStationHomeUpdateRecovery(hold)}`
  );
}

/** The boot gate: runs before anything reads or writes the home. */
export function assertStationHomeUpdateSettled(
  homeDir: string,
  dependencies: LauncherAncestryDependencies = {},
): void {
  const hold = readStationHomeUpdateHold(homeDir);
  if (hold && !startedByHoldingLauncher(hold, dependencies))
    throw new StationHomeUpdateUnfinishedError(hold);
}
