/**
 * `station service recover`: a failed update whose earlier data was not put
 * back, settled by a person. Without `--use` it only shows the two copies;
 * the desktop app offers the same choice in a dialog.
 */
import {
  type KeptHomeData,
  listBackupsKeptAside,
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
import { measureStationHomeState } from '@kontourai/station-shared/station-home-update-restore';
import {
  type FinishedStationHomeUpdateChoice,
  finishStationHomeUpdateChoiceWhenReleased,
  readStationHomeUpdateChoices,
  type StationHomeUpdateChoice,
  type StationHomeUpdateChoices,
  settleStationHomeUpdateWhenReleased,
  updateLauncherIsRunning,
} from '@kontourai/station-shared/station-home-update-settle';

export interface ServiceRecoverDependencies {
  /** The service that `--instance` named. The home alone decides otherwise. */
  instance?: string;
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
  console.log(`${text.kept} ${choices.keptDir}`);
}

const COPY_NAMES: [RegExp, string][] = [
  [/^earlier$/, 'the data from before the update'],
  [/^replaced-/, 'the data the restore replaced'],
  [/^damaged-/, 'a damaged copy of the data from before the update'],
  [/^service-state/, "the update's own damaged record"],
];

function describeCopies({ copies }: KeptHomeData): string[] {
  return copies.map(({ name, bytes, from }) => {
    const what =
      COPY_NAMES.find(([pattern]) => pattern.test(name))?.[1] ?? name;
    return `${what}, from ${describeMoment(from)} (${describeBytes(bytes)})`;
  });
}

/**
 * What is kept with this home, for `service status`. It is in no home backup,
 * so its place is always said. How to delete it is said only when nothing is
 * undecided: until then any copy may turn out to be the good one.
 */
function describeKeptHomeData(
  kept: readonly KeptHomeData[],
  undecided: boolean,
): string[] {
  return kept.flatMap((entry) => [
    `${describeBytes(entry.bytes)} in ${entry.path}`,
    ...describeCopies(entry).map((line) => `- ${line}`),
    entry.inUse
      ? 'needed to finish a restore'
      : undecided
        ? 'one of these may be your only good copy: choose which data Station uses first'
        : `to delete it, run service recover with the same --base and --remove-kept=${entry.id}`,
  ]);
}

/** For `service status`: how to settle the home, and its kept copies. */
export function readServiceRecovery(
  homeDir: string,
  installRoot?: string,
): {
  advice: string | null;
  kept: string[];
} {
  const hold = readStationHomeUpdateHold(homeDir);
  return {
    advice: hold && describeStationHomeUpdateRecovery(hold),
    kept: [
      ...describeKeptHomeData(listKeptHomeData(homeDir), hold !== null),
      ...(installRoot ? listBackupsKeptAside(installRoot) : []).flatMap(
        ({ path, bytes }) => [
          `${bytes > 0 ? describeBytes(bytes) : 'a copy that cannot be read'} in ${path}`,
          '- the data from before an update, on the disk of the install',
          'when you no longer need it, delete that folder',
        ],
      ),
    ],
  };
}

/** Shows what would be deleted and what stays, and deletes on `--confirm`. */
function removeKept(homeDir: string, id: string, confirmed: boolean): void {
  if (readStationHomeUpdateHold(homeDir))
    throw new Error(
      'Nothing was deleted: one of the copies may be your only good one. First choose which data Station uses',
    );
  const kept = listKeptHomeData(homeDir).find((entry) => entry.id === id);
  if (!kept) throw new Error(`Nothing is kept as ${id} in ${homeDir}`);
  if (confirmed) {
    removeKeptHomeData(kept);
    console.log(`✓ Deleted ${describeBytes(kept.bytes)} from ${kept.path}`);
    return;
  }
  const current = measureStationHomeState(homeDir);
  console.log(`This deletes ${kept.path}, which cannot be undone:`);
  for (const line of describeCopies(kept)) console.log(`- ${line}`);
  console.log(
    `Station keeps using its current data, last changed ${describeMoment(current.changedAt)} (${describeBytes(current.bytes)}).`,
  );
  console.log('Nothing was deleted. To delete it, add --confirm');
  process.exitCode = 1;
}

/**
 * A choice made earlier whose last step was cut off is finished first: until
 * then the service cannot start. It says so when another one was asked for.
 */
async function reportFinishedChoice(
  { hold, choice, keptCopy, serviceCanUseIt }: FinishedStationHomeUpdateChoice,
  use: StationHomeUpdateChoice | undefined,
  json: boolean,
  dependencies: ServiceRecoverDependencies,
): Promise<void> {
  if (json) console.log(JSON.stringify({ finished: choice, keptCopy }));
  else
    console.log(
      `✓ Finished what you chose before: Station uses your ${choice} data. The copy from before the update is kept in ${keptCopy}`,
    );
  if (use !== undefined && use !== choice) {
    console.error(
      `--use=${use} was not applied: the choice was already made, and its data is in place.`,
    );
    process.exitCode = 1;
  }
  if (serviceCanUseIt) await dependencies.startService(hold.instance);
  else
    console.error(
      `The service was not started: its version of Station cannot read this data. Update it with the current Station installer, or open the Station desktop app.`,
    );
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
    removeKept(homeDir, remove, args.includes('--confirm'));
    return;
  }
  const use = flag(args, 'use');
  if (use !== undefined && use !== 'earlier' && use !== 'current')
    throw new Error('--use takes earlier or current');
  const updating = readStationHomeUpdateHold(homeDir)?.instance;
  if (dependencies.instance && updating && updating !== dependencies.instance)
    throw new Error(
      `Nothing was changed: the update of ${homeDir} belongs to the service ${updating}, not to ${dependencies.instance}`,
    );
  const finished = await finishStationHomeUpdateChoiceWhenReleased(
    homeDir,
    dependencies.releaseTimeoutMs,
  );
  if (finished)
    return reportFinishedChoice(
      finished,
      use,
      args.includes('--json'),
      dependencies,
    );
  const hold = readStationHomeUpdateHold(homeDir);
  if (!hold) {
    console.log(`No update of ${homeDir} is waiting for a decision.`);
    for (const line of readServiceRecovery(homeDir).kept) console.log(line);
    return;
  }
  const running =
    hold.state === 'pending' && updateLauncherIsRunning(hold.installRoot);
  if (running && use !== 'earlier') {
    console.log(
      `The update${hold.targetVersion ? ` to Station ${hold.targetVersion}` : ''} is still running and finishes by itself, or goes back.\nTo end it now and go back to your data from before the update, run this command again with --use=earlier`,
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
      `Nothing was changed: ${describeUpdateChoiceProblem(problem, choices.missingBytes[use])}`,
    );
  // Through the service manager: a launcher that is only killed is started
  // again, and an installed one restores on every start.
  await dependencies.stopService(hold.instance);
  if (
    running &&
    readStationHomeUpdateHold(homeDir)?.updateId !== hold.updateId
  ) {
    process.exitCode = 1;
    console.log(
      'The update was finished before it could be ended. Nothing was changed.',
    );
    await dependencies.startService(hold.instance);
    return;
  }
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
      : `✓ Using your current data.${keptCopy === null ? '' : ` The earlier copy is kept in ${keptCopy}`}`,
  );
  await dependencies.startService(hold.instance);
}
