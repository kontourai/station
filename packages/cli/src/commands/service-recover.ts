/**
 * `station service recover`: a failed update whose earlier data was not put
 * back, settled by a person. Without `--use` it only shows the two copies;
 * the desktop app offers the same choice in a dialog.
 */
import {
  type KeptHomeData,
  listKeptHomeData,
  removeKeptHomeData,
} from '@kontourai/station-shared/station-home-kept-data';
import {
  readStationHomeUpdateHold,
  stationHomeUpdateRecoverCommand,
} from '@kontourai/station-shared/station-home-update-hold';
import {
  readStationHomeUpdateChoices,
  type StationHomeUpdateChoice,
  type StationHomeUpdateChoiceProblem,
  type StationHomeUpdateChoices,
  StationUpdateLauncherBusyError,
  settleStationHomeUpdate,
} from '@kontourai/station-shared/station-home-update-settle';

export interface ServiceRecoverDependencies {
  stopService: (instance: string) => Promise<void>;
  startService: (instance: string) => Promise<void>;
  /** How long a stopped service may take to let go of the update. */
  releaseTimeoutMs?: number;
}

const PROBLEMS: Record<StationHomeUpdateChoiceProblem, string> = {
  'earlier-unreadable': 'the earlier copy cannot be read',
  'current-too-new':
    "the update changed the data's format, and the version this service goes back to cannot read it",
  'current-incomplete':
    'the restore stopped partway, and the data cannot be opened as it is',
};

function size(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

const when = (iso: string | null) =>
  iso === null ? 'an unknown time' : new Date(iso).toLocaleString();

function printChoices(choices: StationHomeUpdateChoices): void {
  const { hold, earlier, current, problems } = choices;
  const target = hold.targetVersion ? ` to Station ${hold.targetVersion}` : '';
  console.log("Your data hasn't been restored");
  console.log(
    `The update${target} didn't finish, and your earlier data wasn't put back. Station is staying closed until you choose, so nothing gets overwritten.`,
  );
  console.log('');
  const command = stationHomeUpdateRecoverCommand(hold);
  const offer = (choice: StationHomeUpdateChoice, lines: string[]) => {
    for (const line of lines) console.log(line);
    const problem = problems[choice];
    console.log(
      problem
        ? `  Not available: ${PROBLEMS[problem]}.`
        : `  ${command ?? 'station service recover, naming this service and its folder, with'} --use=${choice}`,
    );
    console.log('');
  };
  offer('earlier', [
    `Restore earlier data${earlier ? `: from ${when(earlier.from)}, before the update (${size(earlier.bytes)})` : ''}`,
    "  Anything added since then won't be in Station, but a copy is kept.",
  ]);
  offer('current', [
    `Use current data: last changed ${when(current.changedAt)} (${size(current.bytes)})`,
    ...(current.missing.files > 0
      ? [
          `  Some data from before the update is missing: ${current.missing.files} ${current.missing.files === 1 ? 'file' : 'files'}, ${size(current.missing.bytes)}.`,
        ]
      : []),
    '  The earlier copy is kept.',
  ]);
  console.log(`The other copy is kept in ${choices.keptDir}`);
}

/** What is kept beside this home, and how to remove it. */
export function describeKeptHomeData(kept: readonly KeptHomeData[]): string[] {
  return kept.flatMap((entry) => [
    `${size(entry.bytes)} from ${when(entry.since)}: ${entry.path}`,
    entry.inUse
      ? '  needed to finish a restore'
      : `  remove it with: station service recover --remove-kept=${entry.id} (and this --base)`,
  ]);
}

/** For `service status`: the command that settles the home, and its copies. */
export function readServiceRecovery(homeDir: string): {
  command: string | null;
  kept: KeptHomeData[];
} {
  const hold = readStationHomeUpdateHold(homeDir);
  return {
    command: hold && stationHomeUpdateRecoverCommand(hold),
    kept: listKeptHomeData(homeDir),
  };
}

function flag(args: string[], name: string): string | undefined {
  return args
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
}

export async function runServiceRecover(
  args: string[],
  homeDir: string,
  dependencies: ServiceRecoverDependencies,
): Promise<void> {
  const remove = flag(args, 'remove-kept');
  if (remove !== undefined) {
    const removed = removeKeptHomeData(homeDir, remove);
    console.log(`✓ Removed ${size(removed.bytes)} from ${removed.path}`);
    return;
  }
  const use = flag(args, 'use');
  if (use !== undefined && use !== 'earlier' && use !== 'current')
    throw new Error('--use takes earlier or current');
  const hold = readStationHomeUpdateHold(homeDir);
  if (!hold) {
    console.log(`No update of ${homeDir} is waiting for a decision.`);
    for (const line of describeKeptHomeData(listKeptHomeData(homeDir)))
      console.log(line);
    return;
  }
  const choices = readStationHomeUpdateChoices(hold, 'service');
  if (use === undefined) {
    if (args.includes('--json')) console.log(JSON.stringify(choices, null, 2));
    else printChoices(choices);
    // Nothing was decided: a script must not read this as recovered.
    process.exitCode = 1;
    return;
  }
  const problem = choices.problems[use];
  if (problem) throw new Error(`Nothing was changed: ${PROBLEMS[problem]}`);
  // Through the service manager: a launcher that is only killed is started
  // again, and an installed one restores on every start.
  await dependencies.stopService(hold.instance);
  const deadline = Date.now() + (dependencies.releaseTimeoutMs ?? 30_000);
  let keptCopy: string;
  for (;;) {
    try {
      ({ keptCopy } = settleStationHomeUpdate(hold, use));
      break;
    } catch (error) {
      if (
        !(error instanceof StationUpdateLauncherBusyError) ||
        Date.now() > deadline
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  // The stop above reports a service that did not run as a failure.
  process.exitCode = 0;
  console.log(
    use === 'earlier'
      ? `✓ Restored your earlier data. What it replaced is kept in ${keptCopy}`
      : `✓ Using your current data. The earlier copy is kept in ${keptCopy}`,
  );
  await dependencies.startService(hold.instance);
}
