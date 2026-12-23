/**
 * The words for choosing between two copies of a home after a failed update,
 * shared by `station service recover` and the desktop app's dialog.
 */
import type {
  StationHomeUpdateChoice,
  StationHomeUpdateChoiceProblem,
  StationHomeUpdateChoices,
} from './station-home-update-settle.js';

/** Rounded up: freeing what it says has to be enough. */
export function describeBytesToFree(bytes: number): string {
  let step = 1;
  while (bytes / step >= 1000) step *= 1000;
  return describeBytes(
    step === 1 ? bytes : Math.ceil((bytes / step) * 10) * (step / 10),
  );
}

export function describeBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

export function describeMoment(
  iso: string | null,
  timeStyle: 'short' | 'medium' = 'short',
): string {
  return iso === null
    ? 'an unknown time'
    : new Date(iso).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle,
      });
}

export function describeUpdateChoiceProblem(
  problem: StationHomeUpdateChoiceProblem,
  missingBytes = 0,
): string {
  switch (problem) {
    case 'no-room':
      return `the disk with your Station data is too full. Free at least ${describeBytesToFree(missingBytes)}, then try again`;
    case 'earlier-unreadable':
      return 'the earlier copy cannot be read. This may be temporary: check the disk it is on and its permissions, then try again before you choose the current data';
    case 'current-too-new':
      return "the update changed the data's format, and this version of Station cannot read it";
    case 'current-incomplete':
      return 'the restore stopped partway, and the data cannot be opened as it is';
  }
}

export interface StationHomeUpdateChoiceText {
  title: string;
  summary: string;
  /** Says what is in the folder with the kept copies, before its path. */
  kept: string;
  choices: Record<
    StationHomeUpdateChoice,
    { heading: string; details: string[]; problem: string | null }
  >;
}

export function describeStationHomeUpdateChoices({
  hold,
  earlier,
  current,
  problems,
  missingBytes,
}: StationHomeUpdateChoices): StationHomeUpdateChoiceText {
  const target = hold.targetVersion ? ` to Station ${hold.targetVersion}` : '';
  const problem = (choice: StationHomeUpdateChoice) => {
    const found = problems[choice];
    return found
      ? describeUpdateChoiceProblem(found, missingBytes[choice])
      : null;
  };
  const { files, bytes } = current.missing;
  // The dates are what a person chooses by, so they may not read the same.
  const timeStyle =
    earlier &&
    describeMoment(earlier.from) === describeMoment(current.changedAt)
      ? 'medium'
      : 'short';
  const kept = 'The other copy is kept in:';
  if (hold.state === 'settling')
    return {
      kept: 'The copy from before the update should be in:',
      title: "Your choice wasn't finished",
      summary: `Station stopped while it was finishing your choice about the update${target}. The copy from before the update should be kept with your data, but it is damaged or gone. Station is staying closed until you decide.`,
      choices: {
        earlier: {
          heading: 'Restore earlier data',
          details: [],
          problem: problem('earlier'),
        },
        current: {
          heading: `Use current data: last changed ${describeMoment(current.changedAt)} (${describeBytes(current.bytes)})`,
          details: [
            'Station goes on with the data it has. Nothing in it changes.',
          ],
          problem: problem('current'),
        },
      },
    };
  if (current.isEarlierData)
    return {
      kept,
      title: "An update didn't finish",
      summary: `The update${target} didn't finish. Your earlier data is already back, but Station stopped before it could note that. Station is staying closed until you choose, so nothing gets overwritten.`,
      choices: {
        earlier: {
          heading: `Restore earlier data${earlier ? `: from ${describeMoment(earlier.from)}, before the update (${describeBytes(earlier.bytes)})` : ''}`,
          details: [
            'It is already back, so this only finishes the update.',
            "Anything added since then isn't in Station, but a copy is kept.",
          ],
          problem: problem('earlier'),
        },
        current: {
          heading: 'Use current data: the same earlier data',
          details: [
            'Choosing this changes nothing in Station. Anything added since the update is only in the folder with the kept copies.',
          ],
          problem: problem('current'),
        },
      },
    };
  return {
    kept,
    title: "Your data hasn't been restored",
    summary: `The update${target} didn't finish, and your earlier data wasn't put back. Station is staying closed until you choose, so nothing gets overwritten.`,
    choices: {
      earlier: {
        heading: `Restore earlier data${earlier ? `: from ${describeMoment(earlier.from, timeStyle)}, before the update (${describeBytes(earlier.bytes)})` : ''}`,
        details: [
          "Anything added since then won't be in Station, but a copy is kept.",
        ],
        problem: problem('earlier'),
      },
      current: {
        heading: `Use current data: last changed ${describeMoment(current.changedAt, timeStyle)} (${describeBytes(current.bytes)})`,
        details: [
          ...(files > 0
            ? [
                `Some data from before the update is missing: ${files} ${files === 1 ? 'file' : 'files'}, ${describeBytes(bytes)}.`,
              ]
            : []),
          ...(current.partlyKeptAside
            ? ['Some of your data is only in the folder with the kept copies.']
            : []),
          'The earlier copy is kept.',
        ],
        problem: problem('current'),
      },
    },
  };
}
