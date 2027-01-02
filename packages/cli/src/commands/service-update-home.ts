import { isAbsolute } from 'node:path';
import { createStationHomeUpdateBackup } from '@kontourai/station-shared/station-home-archive';
import { reportStationHomeProgressOnStderr } from '@kontourai/station-shared/station-home-progress';
import { restoreStationHomeUpdateBackup } from '@kontourai/station-shared/station-home-update-restore';
import { reserveHomeForLauncher } from './service-liveness.js';

/**
 * `station service update-home <backup|restore> --backup-dir=<dir>`: the
 * home snapshot of a supervised update (#2675 slice D). The fixed launcher
 * runs it with the version it is leaving (backup) or returning to (restore),
 * so the store registry that decides what is product data is always that
 * version's own, never one frozen into the launcher. Not a user command.
 *
 * `reserve` holds the home for a launcher that started again mid-update.
 *
 * Prints one JSON line on success; any failure throws, and the CLI exits
 * nonzero, which is what the launcher acts on.
 */
export function runServiceUpdateHome(args: string[], homeDir: string): void {
  try {
    runUpdateHome(args, homeDir);
  } catch (error) {
    // The launcher logs one line of this; it must name the cause (a
    // Windows backup failed with only "backup could not be created").
    throw new Error(describeWithCauses(error));
  }
}

function describeWithCauses(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current !== undefined && depth < 5; depth += 1) {
    parts.push(current instanceof Error ? current.message : String(current));
    current = current instanceof Error ? current.cause : undefined;
  }
  return parts.join(': ');
}

/** The home is in use, so the launcher waits; every other failure is 1. */
const HOME_IN_USE_EXIT_CODE = 75;

function runUpdateHome(args: string[], homeDir: string): void {
  const [verb] = args;
  if (verb === 'reserve') {
    const flag = (name: string) =>
      args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
    const launcherPid = Number(flag('launcher-pid'));
    const instanceName = flag('instance');
    if (!instanceName || !Number.isInteger(launcherPid) || launcherPid < 1)
      throw new Error('reserve needs --instance and --launcher-pid');
    const claim = reserveHomeForLauncher(homeDir, instanceName, launcherPid);
    if (!claim.won) process.exitCode = HOME_IN_USE_EXIT_CODE;
    process.stdout.write(
      `${JSON.stringify({ ok: claim.won, verb, ...(claim.won ? {} : { reason: claim.reason }) })}\n`,
    );
    return;
  }
  const backupDir = args
    .find((arg) => arg.startsWith('--backup-dir='))
    ?.slice('--backup-dir='.length);
  if ((verb !== 'backup' && verb !== 'restore') || !backupDir) {
    throw new Error(
      'Usage: station service update-home <backup|restore> --backup-dir=<absolute path> --base=<home>',
    );
  }
  if (!isAbsolute(backupDir)) {
    throw new Error('--backup-dir must be an absolute path');
  }
  // Whoever runs this waits for as long as it gets somewhere.
  reportStationHomeProgressOnStderr();
  if (verb === 'backup') {
    const { manifest, reused } = createStationHomeUpdateBackup({
      homeDir,
      backupDir,
    });
    process.stdout.write(
      `${JSON.stringify({ ok: true, verb, reused, files: manifest.files.length })}\n`,
    );
    return;
  }
  // The backup is left where it is: what ran this may stop before it notes the
  // result and ask again. It deletes it then, which loses nothing, since the
  // home now holds all of it.
  const { manifest } = restoreStationHomeUpdateBackup({ homeDir, backupDir });
  process.stdout.write(
    `${JSON.stringify({ ok: true, verb, files: manifest.files.length })}\n`,
  );
}
