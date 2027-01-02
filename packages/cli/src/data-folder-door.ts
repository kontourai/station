/**
 * Every command that may use Station's data folder passes here first. The
 * folder is closed to other accounts before anything is written; what happens
 * when that fails depends on one question: does the command itself write a key
 * or a sign-in? Nobody is locked out of the rest.
 */
import {
  DATA_FOLDER_WAIT,
  onDataFolderWait,
} from '@kontourai/station-shared/data-folder-wait';
import {
  askWhoseDataFolder,
  type StationHomeClosing,
} from '@kontourai/station-shared/station-home-folder';
import { isLeftAlone } from '@kontourai/station-shared/station-home-place';
import { closeMarkedStationHomeSync } from '@kontourai/station-shared/station-home-schema';
import { homeIsLocked } from '@kontourai/station-supervisor/home-lock';

type Rule =
  /** Writes a key or a sign-in: nothing is written into an open folder. */
  | 'stop'
  /** Goes on and says so in one line. */
  | 'warn'
  /** Only talks to a running Station, which tells the owner itself. */
  | 'none';

type RuleFor = Rule | ((args: readonly string[]) => Rule);

const actions =
  (stops: readonly string[], otherwise: Rule = 'warn') =>
  (args: readonly string[]): Rule => {
    // Anywhere in the line, one after the other: an option's value can stand
    // before them. Stopping once too often does no harm.
    const has = (stop: string) => {
      let from = 0;
      return stop.split(' ').every((word) => {
        from = args.indexOf(word, from) + 1;
        return from > 0;
      });
    };
    return stops.some(has) ? 'stop' : otherwise;
  };

/** Actions that write a key or a sign-in, by the words that the help uses. */
export const KEY_WRITERS = {
  config: ['set'],
  setup: ['import'],
  environment: ['credential rotate', 'reset', 'peers add', 'peers remove'],
} as const;

/**
 * The commands with a rule of their own. `import --status` only reads. Pairing
 * (`stations pair`, `setup hosted`, `--pair`) isn't among them: it keeps the
 * sign-in in the system's keyring, never in a file (`ProfileCredentialStore`).
 */
const RULES: Readonly<Record<string, RuleFor>> = {
  config: actions(KEY_WRITERS.config),
  registry: (args) =>
    args.some((arg) => !arg.startsWith('-')) ? 'stop' : 'warn',
  import: (args) => (args.includes('--status') ? 'warn' : 'stop'),
  setup: actions(KEY_WRITERS.setup),
  environment: actions(KEY_WRITERS.environment),
};

function closeDataFolder(home: string): StationHomeClosing {
  let running = true;
  try {
    running = homeIsLocked(home);
  } catch {
    // Can't be told: as if one runs, so that no agent loses its access.
  }
  return closeMarkedStationHomeSync(home, { running });
}

export function dataFolderRule(
  command: string,
  args: readonly string[],
  local: ReadonlySet<string>,
): Rule {
  const rule = RULES[command];
  if (rule) return typeof rule === 'function' ? rule(args) : rule;
  return local.has(command) ? 'warn' : 'none';
}

export function describeOpenDataFolder(
  {
    reason,
    path,
    name = 'another account',
    others,
  }: Extract<StationHomeClosing, { state: 'open' }>,
  stopped: boolean,
): string {
  const inside = others
    ? `${others.files ?? 'Some'} files or folders in Station's data folder belong to ${others.name ?? 'other accounts'}. They stay as they are. Whoever uses such an account can read and change them.${others.changed ? ` Closing the folder around it changed who may open ${others.changed}.` : ''}`
    : '';
  const whoever =
    'Whoever uses that account can read them and sign in to this Station as you.';
  const says = {
    keys: `Your saved keys are in ${path}, which belongs to ${name}. ${whoever}`,
    someone: `Station's data folder ${path} belongs to ${name}. Your chats and saved keys are in it. ${whoever}`,
    network: `Station's data folder ${path} is on a network drive. Station can't check who can open it there, and your chats can be damaged.`,
    drive: `Station's data folder ${path} is on a drive that can't keep others out. Whoever can use the drive can read your chats and saved keys.`,
    owner: `Other accounts on this computer can open Station's data folder, and Station couldn't close it: it belongs to another account. Make ${path} yours.`,
    refused: `Other accounts on this computer can open Station's data folder, and Station couldn't close it. Check who may open ${path}.`,
    unsure: `Station couldn't verify who can open ${path}.`,
    others: `One of them: ${path}.`,
  }[reason];
  return [
    ...(reason === 'others' ? [inside, says] : [says, inside]),
    stopped ? 'This command did nothing else. Then run it again.' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Throws for a command that would write a key into an open folder. Once for
 * each command, about the one folder that it works in.
 */
export function passDataFolderDoor(
  command: string,
  args: readonly string[],
  local: ReadonlySet<string>,
  home: string,
  io: {
    ask?: (home: string) => void;
    close?: (home: string) => StationHomeClosing;
    warn?: (line: string) => void;
  } = {},
): void {
  const rule = dataFolderRule(command, args, local);
  if (rule === 'none') return;
  (io.ask ?? askWhoseDataFolder)(home);
  const warn = io.warn ?? ((line: string) => console.error(line));
  onDataFolderWait((state) => {
    if (state === 'long') warn(DATA_FOLDER_WAIT);
  });
  let closing: StationHomeClosing;
  try {
    closing = (io.close ?? closeDataFolder)(home);
  } catch (error) {
    // Stopping, backing up and looking still work then; a start refuses.
    if (rule === 'stop') throw error;
    warn(`Warning: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (closing.state !== 'open') return;
  // Where Station leaves everything as it is, it goes on as before.
  const goesOn =
    isLeftAlone(home) || ['keys', 'others'].includes(closing.reason);
  if (rule === 'stop' && !goesOn)
    throw new Error(describeOpenDataFolder(closing, true));
  warn(`Warning: ${describeOpenDataFolder(closing, false)}`);
}
