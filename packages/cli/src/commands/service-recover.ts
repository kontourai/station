/**
 * `station service recover`: a failed update whose earlier data was not put
 * back, settled by a person. Without `--use` it only shows the two copies;
 * the desktop app offers the same choice in a dialog.
 */
import {
  KEPT_DATA_HELD_REASONS,
  type KeptHomeData,
  listKeptHomeData,
  removeKeptHomeData,
} from '@kontourai/station-shared/station-home-kept-data';
import {
  describeBytes,
  describeMoment,
  describeStationHomeUpdateChoices,
  describeUpdateChoiceProblem,
} from '@kontourai/station-shared/station-home-update-copy';
import {
  describeStationHomeUpdateRecovery,
  readStationHomeUpdateHold,
} from '@kontourai/station-shared/station-home-update-hold';
import {
  readStationHomeUpdateChoices,
  type StationHomeUpdateChoices,
  settleStationHomeUpdateWhenReleased,
  updateLauncherIsRunning,
} from '@kontourai/station-shared/station-home-update-settle';

export interface ServiceRecoverDependencies {
  stopService: (instance: string) => Promise<void>;
  startService: (instance: string) => Promise<void>;
  /** How long a stopped service may take to let go of the update. */
  releaseTimeoutMs?: number;
}

function printChoices(choices: StationHomeUpdateChoices): void {
  const text = describeStationHomeUpdateChoices(choices);
  console.log(`${text.title}\n${text.summary}\n`);
  for (const choice of ['earlier', 'current'] as const) {
    const { heading, details, problem } = text.choices[choice];
    console.log(heading);
    for (const line of details) console.log(`  ${line}`);
    console.log(
      problem
        ? `  Not available: ${problem}.\n`
        : `  To use it, run this command again with --use=${choice}\n`,
    );
  }
  console.log(`The other copy is kept in ${choices.keptDir}`);
}

/** What is kept beside this home, and how to remove it. */
export function describeKeptHomeData(kept: readonly KeptHomeData[]): string[] {
  return kept.flatMap((entry) => [
    `${describeBytes(entry.bytes)} from ${describeMoment(entry.since)}: ${entry.path}`,
    entry.heldBy
      ? `kept for now: ${KEPT_DATA_HELD_REASONS[entry.heldBy]}`
      : `to delete it, run service recover with the same --base and --remove-kept=${entry.id}`,
  ]);
}

/** For `service status`: how to settle the home, and its kept copies. */
export function readServiceRecovery(homeDir: string): {
  advice: string | null;
  kept: KeptHomeData[];
} {
  const hold = readStationHomeUpdateHold(homeDir);
  return {
    advice: hold && describeStationHomeUpdateRecovery(hold),
    kept: listKeptHomeData(homeDir).map((kept) =>
      hold && !kept.heldBy ? { ...kept, heldBy: 'undecided' } : kept,
    ),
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
    // Also for a copy from an earlier update: until this one is settled, any
    // copy may turn out to be the good one.
    if (readStationHomeUpdateHold(homeDir))
      throw new Error(
        `nothing was removed: ${KEPT_DATA_HELD_REASONS.undecided}`,
      );
    const removed = removeKeptHomeData(homeDir, remove);
    console.log(
      `✓ Removed ${describeBytes(removed.bytes)} from ${removed.path}`,
    );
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
  if (hold.state === 'pending' && updateLauncherIsRunning(hold.installRoot)) {
    console.log(
      `The update${hold.targetVersion ? ` to Station ${hold.targetVersion}` : ''} is still running. Close Station if it is open on this computer, wait, then run this again.`,
    );
    process.exitCode = 1;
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
  if (problem)
    throw new Error(
      `Nothing was changed: ${describeUpdateChoiceProblem(problem)}`,
    );
  // Through the service manager: a launcher that is only killed is started
  // again, and an installed one restores on every start.
  await dependencies.stopService(hold.instance);
  const { keptCopy } = await settleStationHomeUpdateWhenReleased(
    hold,
    use,
    dependencies.releaseTimeoutMs,
  );
  // The stop above reports a service that did not run as a failure.
  process.exitCode = 0;
  console.log(
    use === 'earlier'
      ? `✓ Restored your earlier data. What it replaced is kept in ${keptCopy}`
      : `✓ Using your current data. The earlier copy is kept in ${keptCopy}`,
  );
  await dependencies.startService(hold.instance);
}
