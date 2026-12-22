/**
 * #256: refuses a shell command that wipes `/` or the home folder, and names
 * one that deletes cloud resources for good so a person is asked first.
 *
 * The rules are data (`destructive-commands.json`). This reads a command into
 * the programs it runs and compares them with those rules.
 *
 * A guard against accidents, NOT a sandbox. It reads the command's text and
 * does not run or expand it, so it does not see a path held in a variable
 * other than `$HOME`, a command built at run time (`$(…)` output, `xargs`
 * input, a script file, another language's delete call), or a command run
 * on another host or in a container. OS confinement is the boundary for a
 * command that means to do harm.
 */
import os from 'node:os';
import path from 'node:path';
import rules from './destructive-commands.json' with { type: 'json' };
import {
  plainWord,
  readShellSteps,
  type ShellStep,
  UNKNOWN_TEXT,
} from './destructive-shell-words.js';

export interface DestructiveCommandVerdict {
  /** `refuse` in every approval mode; `ask` where a person can answer. */
  action: 'refuse' | 'ask';
  /** The rule's id in `destructive-commands.json`. */
  ruleId: string;
  why: string;
}

export interface DestructiveCommandContext {
  /** The folder the command starts in, where the engine reports one. */
  cwd?: string;
  /** Defaults to this machine's home folder. */
  home?: string;
}

interface CloudRule {
  id: string;
  cli: string;
  command: string[];
  verbs: string[];
  onlyWith?: string[];
}
interface CloudCli {
  valueOptions: string[];
  harmlessWith: string[];
  skipWords?: string[];
}
const CLOUD_CLIS: Record<string, CloudCli> = rules.cloud.clis;
const CLOUD_RULES: CloudRule[] = rules.cloud.rules;

const MAX_NESTING = 6;

/**
 * Programs that run the command in their arguments. `value`: short options
 * that take a value. `long`: long ones that take it as the next word.
 * `inert`: options with which nothing is run. `positional`: arguments before
 * the command.
 */
const LAUNCHERS: Readonly<
  Record<
    string,
    { value?: string; long?: string[]; inert?: string; positional?: number }
  >
> = {
  sudo: {
    value: 'CDghpRrTtUu',
    long: [
      '--user',
      '--group',
      '--chdir',
      '--host',
      '--prompt',
      '--close-from',
      '--command-timeout',
      '--other-user',
      '--role',
      '--type',
      '--chroot',
    ],
    inert: 'leVv',
  },
  doas: { value: 'Cu' },
  env: { value: 'uCPa', long: ['--unset', '--chdir', '--argv0'] },
  command: { inert: 'vV' },
  builtin: {},
  exec: { value: 'a' },
  nohup: {},
  setsid: {},
  time: { value: 'fo' },
  nice: { value: 'n', long: ['--adjustment'] },
  ionice: { value: 'cnpPu' },
  timeout: { value: 'ks', long: ['--kill-after', '--signal'], positional: 1 },
  stdbuf: { value: 'ioe', long: ['--input', '--output', '--error'] },
  caffeinate: { value: 'tw' },
  busybox: {},
};
const SHELLS: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ash',
  'ksh',
  'fish',
]);
/** Shell words that can stand before a command's program. */
const KEYWORDS: ReadonlySet<string> = new Set([
  'if',
  'then',
  'elif',
  'else',
  'while',
  'until',
  'do',
  '!',
  '{',
]);
const isAssignment = (word: string) => /^[A-Za-z_]\w*\+?=/.test(word);
const programName = (word: string) => path.posix.basename(plainWord(word));

/** What one simple command runs, its launchers read past. */
function launched(
  words: readonly string[],
): { program: string; args: string[] } | { script: string } | undefined {
  let index = 0;
  while (
    index < words.length &&
    (KEYWORDS.has(words[index]!) || isAssignment(words[index]!))
  )
    index += 1;
  while (index < words.length) {
    const program = programName(words[index]!);
    const launcher = Object.hasOwn(LAUNCHERS, program)
      ? LAUNCHERS[program]!
      : undefined;
    if (!launcher) return { program, args: words.slice(index + 1) };
    index += 1;
    while (index < words.length) {
      const word = plainWord(words[index]!);
      if (word === '--') {
        index += 1;
        break;
      }
      if (word.startsWith('--')) {
        if (program === 'env' && word.startsWith('--split-string'))
          return {
            script: word.includes('=')
              ? word.slice(word.indexOf('=') + 1)
              : plainWord(words[index + 1] ?? ''),
          };
        index += launcher.long?.includes(word) ? 2 : 1;
        continue;
      }
      if (word.startsWith('-') && word.length > 1) {
        // `-nu root`: letters are read in turn; one that takes a value takes
        // the rest of the word, or the next word when nothing is left.
        let takesNext = false;
        for (let at = 1; at < word.length; at += 1) {
          const letter = word[at]!;
          if (launcher.inert?.includes(letter)) return undefined;
          if (program === 'env' && letter === 'S')
            return {
              script: [
                word.slice(at + 1),
                ...words.slice(index + 1).map(plainWord),
              ].join(' '),
            };
          if (launcher.value?.includes(letter)) {
            takesNext = at === word.length - 1;
            break;
          }
        }
        index += takesNext ? 2 : 1;
        continue;
      }
      if (word === '-' || isAssignment(word)) {
        index += 1;
        continue;
      }
      break;
    }
    index += launcher.positional ?? 0;
  }
  return undefined;
}

/** The script a shell invocation runs: `-c`'s payload, else its stdin. */
function shellScript(args: readonly string[], stdin?: string) {
  let sawC = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = plainWord(args[index]!);
    if (/^[-+]/.test(arg) && arg !== '--') {
      if (/^-[a-zA-Z]*c/.test(arg)) sawC = true;
      if (/^[-+][a-zA-Z]*o$/.test(arg)) index += 1;
      continue;
    }
    if (arg === '--') continue;
    // Without `-c` the first operand is a script file, which is not read.
    return sawC ? arg : undefined;
  }
  return sawC ? undefined : stdin;
}

const HOME_VARIABLE = /\$(?:HOME(?!\w)|\{HOME(?::?[-?=+][^}]*)?\})/g;
/** A last path segment that names everything in its folder (`*`, `{*,.*}`). */
const EVERYTHING = /\/(?=[^/]*\*)[*?.{},![\]]+$/;

/** The absolute path a word names, or undefined when only the shell knows. */
function namedPath(
  word: string,
  cwd: string | undefined,
  home: string,
): string | undefined {
  let text = word.replace(/^~(?=\/|$)/, () => home);
  text = text.replace(HOME_VARIABLE, () => home);
  if (text.includes('$') || text.includes(UNKNOWN_TEXT)) return undefined;
  if (!text) return undefined;
  if (!text.startsWith('/')) {
    if (cwd === undefined) return undefined;
    text = `${cwd}/${text}`;
  }
  text = text.replace(/\/+$/, '') || '/';
  // `{*,.*}` leaves the folder it empties: `~/*` is the home folder.
  text = text.replace(EVERYTHING, '') || '/';
  return path.posix.normalize(plainWord(text)).replace(/(.)\/+$/, '$1');
}

const comparable = (value: string) =>
  process.platform === 'darwin' ? value.toLowerCase() : value;

/** `/`, the home folder, or a folder the home folder is inside. */
function holdsHome(target: string | undefined, home: string): boolean {
  if (target === undefined) return false;
  if (target === '/') return true;
  return `${comparable(home)}/`.startsWith(`${comparable(target)}/`);
}

function wipe(
  program: string,
  args: readonly string[],
  names: (word: string) => boolean,
): string | undefined {
  const { rm, find } = rules.wipe.programs;
  if (program === 'rm') {
    let recursive = false;
    let options = true;
    const targets: string[] = [];
    for (const word of args) {
      const arg = plainWord(word);
      if (options && arg === '--') options = false;
      else if (options && arg === '--help') return undefined;
      else if (options && arg.startsWith('--'))
        // getopt reads any unique prefix of a long option.
        recursive ||= arg.length > 2 && rm.recursiveLong.startsWith(arg);
      else if (options && arg.startsWith('-') && arg.length > 1)
        recursive ||= rm.recursiveShort.some((flag) => arg.includes(flag));
      else targets.push(word);
    }
    return recursive && targets.some(names) ? rm.id : undefined;
  }
  if (program !== 'find') return undefined;
  let index = 0;
  while (/^-[HLP]$/.test(args[index] ?? '')) index += 1;
  const starts: string[] = [];
  while (index < args.length && !/^[-(!]/.test(args[index]!))
    starts.push(args[index++]!);
  let deletes = false;
  for (; index < args.length; index += 1) {
    const arg = args[index]!;
    if (find.deleteActions.includes(arg)) deletes = true;
    else if (find.execActions.includes(arg)) {
      const run = launched(args.slice(index + 1));
      if (!run || !('program' in run) || run.program !== 'rm') return undefined;
      deletes = true;
      break;
    } else if (find.neutralOptions.includes(arg)) index += 1;
    // Any other test narrows what is deleted: that is not a wipe.
    else if (!find.neutralFlags.includes(arg)) return undefined;
  }
  return deletes && starts.some(names) ? find.id : undefined;
}

function cloudDelete(program: string, args: readonly string[]) {
  if (!Object.hasOwn(CLOUD_CLIS, program)) return undefined;
  const cli = CLOUD_CLIS[program]!;
  const words = args.map(plainWord);
  if (words.some((word) => cli.harmlessWith.includes(word))) return undefined;
  const operands: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (word.startsWith('-')) {
      if (cli.valueOptions.includes(word)) index += 1;
    } else if (operands.length > 0 || !cli.skipWords?.includes(word))
      operands.push(word);
  }
  return CLOUD_RULES.find(
    (rule) =>
      rule.cli === program &&
      rule.command.every((word, at) => operands[at] === word) &&
      rule.verbs.includes(operands[rule.command.length] ?? '') &&
      (!rule.onlyWith || rule.onlyWith.some((flag) => words.includes(flag))),
  )?.id;
}

function inspect(
  steps: readonly ShellStep[],
  startCwd: string | undefined,
  home: string,
  depth: number,
): DestructiveCommandVerdict | undefined {
  let cwd = startCwd;
  const outer: Array<string | undefined> = [];
  let ask: DestructiveCommandVerdict | undefined;
  for (const step of steps) {
    if (step.kind === 'open') {
      outer.push(cwd);
      continue;
    }
    if (step.kind === 'close') {
      if (outer.length > 0) cwd = outer.pop();
      continue;
    }
    const run = launched(step.words);
    if (!run) continue;
    let script: string | undefined;
    if ('script' in run) script = run.script;
    else if (SHELLS.has(run.program))
      script = shellScript(run.args, step.stdin);
    else if (run.program === 'eval') script = run.args.map(plainWord).join(' ');
    if (script !== undefined) {
      const inner =
        depth < MAX_NESTING
          ? inspect(readShellSteps(script), cwd, home, depth + 1)
          : undefined;
      if (inner?.action === 'refuse') return inner;
      ask ??= inner;
      continue;
    }
    if (!('program' in run)) continue;
    const { program, args } = run;
    if (program === 'cd' || program === 'pushd') {
      const target = args.find((arg) => !/^-./.test(arg));
      cwd = target === undefined ? home : namedPath(target, cwd, home);
      continue;
    }
    const wiped = wipe(program, args, (word) =>
      holdsHome(namedPath(word, cwd, home), home),
    );
    if (wiped) return { action: 'refuse', ruleId: wiped, why: rules.wipe.why };
    const deleted = cloudDelete(program, args);
    if (deleted)
      ask ??= { action: 'ask', ruleId: deleted, why: rules.cloud.why };
  }
  return ask;
}

/** The command a tool call carries, whatever the tool is called. */
export function commandOfToolCall(
  toolArgs: unknown,
): string | readonly string[] | undefined {
  if (!toolArgs || typeof toolArgs !== 'object') return undefined;
  const record = toolArgs as Record<string, unknown>;
  for (const key of ['command', 'cmd']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((part) => typeof part === 'string')
    )
      return value as string[];
  }
  return undefined;
}

export function destructiveCommandVerdict(
  toolArgs: unknown,
  context: DestructiveCommandContext = {},
): DestructiveCommandVerdict | undefined {
  const command = commandOfToolCall(toolArgs);
  if (command === undefined) return undefined;
  const home =
    path.posix.normalize(context.home ?? os.homedir()).replace(/\/+$/, '') ||
    '/';
  const steps: ShellStep[] =
    typeof command === 'string'
      ? readShellSteps(command)
      : // An argv runs as given: no shell expands its words. `~` and `$HOME`
        // are still read as the home folder, the likelier intent.
        [{ kind: 'command', words: [...command] }];
  return inspect(steps, context.cwd, home, 0);
}
