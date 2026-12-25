/**
 * The Station home's update restore marker (#3851, agreed with the process
 * supervisor lane, packages/supervisor).
 *
 * A supervised apply backs up the home (`createStationHomeUpdateBackup`)
 * and writes this marker BEFORE it hands off to the next release. The
 * supervisor alone then promotes or rolls back. Whichever release boots
 * next reads the marker before the home schema gate
 * (`consumeStationHomeRestoreMarker`, called from src-server/index.ts) and
 * DERIVES what happened from which release it is:
 *
 * - it is the marker's from-release: the handoff was rolled back, and the
 *   target may have migrated the home, so the home is restored from the
 *   backup and the marker cleared;
 * - it is the target release: nothing yet; the commit outcome clears the
 *   marker (`clearStationHomeRestoreMarker`, which the supervisor link calls
 *   on a committed handoff);
 * - anything else (an unreadable marker, a marker naming neither release):
 *   boot is refused. Starting on a home that may have been migrated by a
 *   release that is not running is the failure this exists to prevent.
 *
 * The desktop installer writes this marker before trialling a managed
 * host. The fixed service launcher owns its own rollback journal.
 *
 * The marker is `update-restore.json` at the home's top level, a `live` root
 * in the store registry: a backup leaves it out and a restore leaves it
 * alone, so restoring the home cannot erase the record of why it was
 * restored.
 */
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  clearStationHomeRestoreMarker,
  markStationHomeRestoreFailed,
  readStationHomeRestoreMarker,
  type StationHomeRestoreDecision,
  type StationHomeRestoreMarker,
  type StationHomeRestoreMarkerRead,
  type StationReleaseIdentity,
  stationHomeRestoreMarkerPath,
} from './station-home-restore-record.js';
import { restoreStationHomeUpdateBackup } from './station-home-update-restore.js';

export * from './station-home-restore-record.js';

function sameRelease(
  left: StationReleaseIdentity,
  right: StationReleaseIdentity,
): boolean {
  if (left.version !== right.version) return false;
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  return real(left.root) === real(right.root);
}

/** What a booting release must do about the marker; see the header. */
export function decideStationHomeRestore(
  read: StationHomeRestoreMarkerRead,
  running: StationReleaseIdentity | null,
): StationHomeRestoreDecision {
  if (read.kind === 'absent') return { action: 'none' };
  if (read.kind === 'invalid')
    return {
      action: 'refuse',
      reason: `the update restore marker ${read.reason}`,
    };
  const { marker } = read;
  if (
    running &&
    sameRelease(running, marker.fromRelease) &&
    marker.restoreFailed
  )
    return {
      action: 'refuse',
      reason: `an earlier boot could not restore the home from ${marker.backupDir} (${marker.restoreFailed.error}); it is not tried again automatically`,
      marker,
    };
  if (running && sameRelease(running, marker.fromRelease))
    return existsSync(marker.backupDir)
      ? { action: 'restore', marker }
      : {
          action: 'refuse',
          reason: `the update was rolled back, but the home backup ${marker.backupDir} the marker names is missing`,
          marker,
        };
  if (running && sameRelease(running, marker.targetRelease))
    return { action: 'await-commit', marker };
  return {
    action: 'refuse',
    reason: `the update restore marker names ${marker.fromRelease.version} (${marker.fromRelease.root}) and ${marker.targetRelease.version} (${marker.targetRelease.root}), and this is ${
      running
        ? `${running.version} (${running.root})`
        : 'a release that cannot state its identity'
    }`,
    marker,
  };
}

/**
 * How an operator restores the home by hand (round 2 item 3), in order:
 * stop the service, so its manager does not start this release (and its
 * boot) again meanwhile; restore with the from-release's own CLI (its store
 * registry decides what the backup holds), the one command that reads this
 * backup format; remove the marker; start the service. The CLI entry is
 * the release's own: `bin/station` (`bin\station.cmd` on Windows) in an
 * archive version, `station` at a source checkout's root.
 */
export function stationHomeRestoreRecovery(
  homeDir: string,
  marker: StationHomeRestoreMarker | undefined,
  options: { platform?: NodeJS.Platform; instance?: string } = {},
): string {
  const windows = (options.platform ?? process.platform) === 'win32';
  const markerPath = stationHomeRestoreMarkerPath(homeDir);
  const instance = options.instance ?? '<instance>';
  const remove = windows ? `del "${markerPath}"` : `rm "${markerPath}"`;
  // `--base` names the home, where a service installed with --home or
  // --base keeps its manifest (round 3 item 4).
  const service = `--instance=${instance} --base="${homeDir}"`;
  const stop = `  1. Stop the service so it does not start Station again meanwhile: station service stop ${service}`;
  const start = `Start it again: station service start ${service}`;
  if (!marker)
    return [
      stop,
      `  2. Read ${markerPath} for the backup it names, and restore the home from it; or, if the home is right for the release you are starting, skip this.`,
      `  3. Remove the marker: ${remove}`,
      `  4. ${start}`,
    ].join('\n');
  const archiveEntry = existsSync(
    join(marker.fromRelease.root, 'bin', 'station.mjs'),
  );
  // A source checkout ships only its bash `station` script, which Windows
  // runs through Git Bash (round 3 item 5).
  const entry = archiveEntry
    ? windows
      ? `"${marker.fromRelease.root}\\bin\\station.cmd"`
      : `"${join(marker.fromRelease.root, 'bin', 'station')}"`
    : windows
      ? `bash "${marker.fromRelease.root}/station"`
      : `"${join(marker.fromRelease.root, 'station')}"`;
  // WSL's bash, first on PATH on some hosts, does not take these Windows
  // paths (round 4 item 5).
  const where = windows && !archiveEntry ? ' (in Git Bash, not WSL)' : '';
  return [
    stop,
    `  2. Restore the home from ${marker.backupDir} with ${marker.fromRelease.version}'s own CLI${where}:`,
    `     ${entry} service update-home restore --backup-dir="${marker.backupDir}" --base="${homeDir}"`,
    `     (If the home is right for the release you are starting, ${marker.targetRelease.version}, skip this.)`,
    `  3. Remove the marker: ${remove}`,
    `  4. ${start}`,
  ].join('\n');
}

/** Thrown at boot when the marker forbids starting on this home. */
export class StationHomeRestoreRefusedError extends Error {
  constructor(
    homeDir: string,
    reason: string,
    marker?: StationHomeRestoreMarker,
    options: { platform?: NodeJS.Platform; instance?: string } = {},
  ) {
    super(
      `Station will not start on ${homeDir}: ${reason}. The home may hold changes from a release that is not running. To recover:\n${stationHomeRestoreRecovery(homeDir, marker, options)}`,
    );
    this.name = 'StationHomeRestoreRefusedError';
  }
}

/**
 * The boot-time consumer: runs before the home schema gate. Restores and
 * clears on a rollback boot, does nothing otherwise, and throws
 * `StationHomeRestoreRefusedError` when it must refuse. A failed restore
 * throws too and leaves the marker, so the next boot tries again.
 */
export function consumeStationHomeRestoreMarker(input: {
  homeDir: string;
  /** Resolved only when a marker is present. */
  running: () => StationReleaseIdentity | null;
  restore?: typeof restoreStationHomeUpdateBackup;
  /** For the recovery text: the service instance and the host platform. */
  instance?: string;
  platform?: NodeJS.Platform;
}): StationHomeRestoreDecision['action'] {
  const recovery = { instance: input.instance, platform: input.platform };
  const read = readStationHomeRestoreMarker(input.homeDir);
  if (read.kind === 'absent') return 'none';
  const decision = decideStationHomeRestore(read, input.running());
  if (decision.action === 'refuse')
    throw new StationHomeRestoreRefusedError(
      input.homeDir,
      decision.reason,
      decision.marker,
      recovery,
    );
  if (decision.action === 'restore') {
    try {
      (input.restore ?? restoreStationHomeUpdateBackup)({
        homeDir: input.homeDir,
        backupDir: decision.marker.backupDir,
      });
    } catch (error) {
      // Recorded on the marker, so the next boot refuses instead of trying
      // again beside the operator (round 2 item 3); the operator gets the
      // same way back as for any other refusal.
      const message = (error as Error).message;
      try {
        markStationHomeRestoreFailed(input.homeDir, decision.marker, message);
      } catch {
        // The refusal below still stops this boot.
      }
      throw new StationHomeRestoreRefusedError(
        input.homeDir,
        `restoring the home from ${decision.marker.backupDir} failed (${message})`,
        decision.marker,
        recovery,
      );
    }
    clearStationHomeRestoreMarker(input.homeDir);
  }
  return decision.action;
}
