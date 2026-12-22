/**
 * #256: refuses a shell command that wipes `/` or the home folder, and names
 * one that deletes cloud resources for good so a person is asked first.
 *
 * The rules are data (`destructive-commands.json`). This reads a command into
 * the programs it runs and compares them with those rules.
 *
 * A guard against accidents, NOT a sandbox. It reads the command's text and
 * does not run or expand it, so it does not see a path held in a variable
 * the command does not set itself (`$HOME` aside), a command built at run
 * time (`$(…)` output, a script's `$1`, most piped input, a script file,
 * another language's delete call), or a command run on another host or in a
 * container. OS confinement is the boundary for a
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
  /**
   * The one simple command the rule matched, its launchers and assignments
   * left out: all of the call a record needs, and none of its neighbours.
   */
  command: string;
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
  /** The word this CLI reads as a help request in place of an argument. */
  helpWord?: string;
  skipWords?: string[];
}
const CLOUD_CLIS: Record<string, CloudCli> = rules.cloud.clis;
const CLOUD_RULES: CloudRule[] = rules.cloud.rules;

const MAX_NESTING = 6;

/**
 * Programs that run the command in their arguments. `value`: short options
 * that take a value. `long`: long ones that take it as the next word. `cwd`:
 * options whose value is the folder the command starts in. `inert`: options
 * with which nothing is run. `positional`: arguments before the command.
 * `exact`: this program reads `-word` as one option, and these take a value.
 */
interface Launcher {
  value?: string;
  long?: string[];
  cwd?: string[];
  inert?: string;
  positional?: number;
  exact?: string[];
}
const LAUNCHERS: Readonly<Record<string, Launcher>> = {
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
    cwd: ['D', '--chdir'],
    inert: 'leVv',
  },
  doas: { value: 'Cu' },
  env: {
    value: 'uCPa',
    long: ['--unset', '--chdir', '--argv0'],
    cwd: ['C', '--chdir'],
  },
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
  arch: { exact: ['-arch', '-d', '-e'] },
  busybox: {},
};
/** `xargs`: its command gets further arguments from its input. */
const XARGS: Launcher = {
  value: 'adEIJLnPRSs',
  long: [
    '--arg-file',
    '--delimiter',
    '--max-args',
    '--max-chars',
    '--max-procs',
  ],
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
  'coproc',
  '!',
  '{',
]);
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/;
const isAssignment = (word: string) => ASSIGNMENT.test(word);
/** The program a word names; Homebrew's GNU tools drop their `g`. */
const programName = (word: string) =>
  path.posix
    .basename(plainWord(word))
    .replace(/^g(?=(?:rm|find|xargs|env|nice|nohup|stdbuf|timeout)$)/, '');

/**
 * Reads a launcher's own options from `words[start]` on. Returns where its
 * command starts, the folder it switches to, or a script it runs instead;
 * undefined when it runs nothing.
 */
function launcherOptions(
  program: string,
  launcher: Launcher,
  words: readonly string[],
  start: number,
): { index: number; cwd?: string; script?: string } | undefined {
  let index = start;
  let cwd: string | undefined;
  for (; index < words.length; index += 1) {
    const word = plainWord(words[index]!);
    if (word === '--') {
      index += 1;
      break;
    }
    if (launcher.exact && /^-./.test(word)) {
      if (launcher.exact.includes(word)) index += 1;
    } else if (word.startsWith('--')) {
      const [name, ...value] = word.split('=');
      if (program === 'env' && name === '--split-string')
        return {
          index,
          script: value.length
            ? value.join('=')
            : plainWord(words[index + 1] ?? ''),
        };
      const next = !value.length && launcher.long?.includes(name!);
      if (launcher.cwd?.includes(name!))
        cwd = next ? words[index + 1] : words[index]!.slice(name!.length + 1);
      if (next) index += 1;
    } else if (word.startsWith('-') && word.length > 1) {
      // `-nu root`: letters are read in turn; one that takes a value takes
      // the rest of the word, or the next word when nothing is left.
      for (let at = 1; at < word.length; at += 1) {
        const letter = word[at]!;
        if (launcher.inert?.includes(letter)) return undefined;
        if (program === 'env' && letter === 'S')
          return {
            index,
            script: [
              word.slice(at + 1),
              ...words.slice(index + 1).map(plainWord),
            ].join(' '),
          };
        if (!launcher.value?.includes(letter)) continue;
        const next = at === word.length - 1;
        if (launcher.cwd?.includes(letter))
          cwd = next ? words[index + 1] : words[index]!.slice(at + 1);
        if (next) index += 1;
        break;
      }
    } else if (word !== '-' && !isAssignment(word)) break;
  }
  return {
    index: index + (launcher.positional ?? 0),
    ...(cwd === undefined ? {} : { cwd }),
  };
}

type Launched = { folders: string[] } & (
  | { program: string; args: string[] }
  | { script: string }
);

/** What one simple command runs, its launchers read past. */
function launched(words: readonly string[]): Launched | undefined {
  let index = 0;
  // `function f { …`, `coproc NAME { …`: the body follows the name.
  if (words[0] === 'function') index = 2;
  else if (words[0] === 'coproc' && words[2] === '{') index = 2;
  while (
    index < words.length &&
    (KEYWORDS.has(words[index]!) || isAssignment(words[index]!))
  )
    index += 1;
  const folders: string[] = [];
  while (index < words.length) {
    const program = programName(words[index]!);
    const launcher = Object.hasOwn(LAUNCHERS, program)
      ? LAUNCHERS[program]!
      : undefined;
    if (!launcher) return { program, args: words.slice(index + 1), folders };
    const read = launcherOptions(program, launcher, words, index + 1);
    if (!read) return undefined;
    if (read.cwd !== undefined) folders.push(read.cwd);
    if (read.script !== undefined) return { script: read.script, folders };
    index = read.index;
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

function rmWipes(
  args: readonly string[],
  names: (word: string) => boolean,
  everyFile: boolean,
): boolean {
  const { rm } = rules.wipe.programs;
  let recursive = everyFile;
  let options = true;
  const targets: string[] = [];
  for (const word of args) {
    const arg = plainWord(word);
    if (options && arg === '--') options = false;
    else if (options && arg === '--help') return false;
    else if (options && arg.startsWith('--'))
      // getopt reads any unique prefix of a long option.
      recursive ||= arg.length > 2 && rm.recursiveLong.startsWith(arg);
    else if (options && arg.startsWith('-') && arg.length > 1)
      recursive ||= rm.recursiveShort.some((flag) => arg.includes(flag));
    else targets.push(word);
  }
  return recursive && targets.some(names);
}

const FIND = rules.wipe.programs.find;
/** `find`'s `{}`, also inside quotes, where its brace is marked literal. */
const FOUND_FILE = /[{\ue005]\}/;
const FOUND_FILES = /[{\ue005]\}/g;
const FIND_MATCH_ALL: Record<string, string[]> = FIND.matchAllTests;

/**
 * Where a `find` starts and what it does to every file it meets. Undefined
 * when a test narrows it: that is not a wipe.
 */
function unfilteredFind(
  args: readonly string[],
): { starts: string[]; deletes: boolean; runs?: string[] } | undefined {
  let index = 0;
  while (/^-[HLP]$/.test(args[index] ?? '')) index += 1;
  const starts: string[] = [];
  while (index < args.length && !/^[-(!]/.test(args[index]!))
    starts.push(args[index++]!);
  // GNU `find` starts where it runs when no folder is named.
  if (starts.length === 0) starts.push('.');
  let deletes = false;
  for (; index < args.length; index += 1) {
    const arg = args[index]!;
    if (FIND.deleteActions.includes(arg)) deletes = true;
    else if (FIND.execActions.includes(arg)) {
      const rest = args.slice(index + 1);
      const end = rest.findIndex((word) => word === ';' || word === '+');
      return { starts, deletes, runs: end < 0 ? rest : rest.slice(0, end) };
    } else if (
      FIND_MATCH_ALL[arg]?.includes(plainWord(args[index + 1] ?? '')) ||
      // `-type l` and the like leave files and folders alone.
      (arg === '-type' &&
        FIND.fileTypes.some((type) =>
          plainWord(args[index + 1] ?? '')
            .split(',')
            .includes(type),
        )) ||
      FIND.neutralOptions.includes(arg)
    )
      index += 1;
    else if (!FIND.neutralFlags.includes(arg)) return undefined;
  }
  return { starts, deletes };
}

function cloudDelete(program: string, args: readonly string[]) {
  if (!Object.hasOwn(CLOUD_CLIS, program)) return undefined;
  const cli = CLOUD_CLIS[program]!;
  const words = args.map(plainWord);
  /** Words that are not options; `value` when one may belong to an option. */
  const operands: Array<{ word: string; value: boolean }> = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (cli.harmlessWith.includes(word)) return undefined;
    if (word.startsWith('-')) {
      if (cli.valueOptions.includes(word)) index += 1;
    } else if (operands.length > 0 || !cli.skipWords?.includes(word))
      operands.push({
        word,
        value: index > 0 && /^-[^=]*$/.test(words[index - 1]!),
      });
  }
  const has = (flag: string) =>
    words.some((word) => word === flag || word === `${flag}=true`);
  return CLOUD_RULES.find((rule) => {
    if (rule.cli !== program) return false;
    let at = 0;
    for (const [index, operand] of operands.entries()) {
      if (at < rule.command.length) {
        if (operand.word === rule.command[at]) at += 1;
        // A value of an option these rules do not list.
        else if (!operand.value) return false;
      } else if (rule.verbs.includes(operand.word)) {
        const next = operands[index + 1];
        if (cli.helpWord && next?.word === cli.helpWord && !next.value)
          return false;
        return !rule.onlyWith || rule.onlyWith.some(has);
      } else if (!operand.value) return false;
    }
    return false;
  })?.id;
}

interface Inspection {
  cwd: string | undefined;
  home: string;
  depth: number;
  /** Values of variables the command itself sets, as written. */
  variables: Map<string, string[]>;
  /** The command runs once for each file under its target. */
  everyFile?: boolean;
}

/** A word with the command's own variables put in: one word per value. */
function withVariables(word: string, variables: Map<string, string[]>) {
  const name = /\$(?:\{(\w+)\}|(\w+))/.exec(word);
  const values = name && variables.get(name[1] ?? name[2]!);
  return values
    ? values.map(
        (value) =>
          word.slice(0, name.index) +
          value +
          word.slice(name.index + name[0].length),
      )
    : [word];
}

/** The text `xargs` replaces with its input: `-I {}`, `-I{}`, `-0I {}`. */
function replacedToken(options: readonly string[]): string | undefined {
  for (const [index, option] of options.map(plainWord).entries()) {
    const given = /^-[0oprtx]*I(.*)$/.exec(option);
    if (given) return given[1] || plainWord(options[index + 1] ?? '');
    const bare = /^(?:-i|--replace(?:=|$))(.*)$/.exec(option);
    if (bare) return bare[1] || '{}';
  }
  return undefined;
}

/** `export D=/`: the assignments these commands carry. */
const DECLARES = /^(?:export|local|readonly|declare|typeset)$/;
function assignments(words: readonly string[]): readonly string[] | undefined {
  const start = words.findIndex((word) => !KEYWORDS.has(word));
  const own = start < 0 ? [] : words.slice(start);
  const set = DECLARES.test(own[0] ?? '')
    ? own.slice(1).filter((word) => !word.startsWith('-'))
    : own;
  return set.length > 0 && set.every(isAssignment) ? set : undefined;
}

/** What a command prints, where its words say so. */
function printed(words: readonly string[], variables: Map<string, string[]>) {
  const run = launched(words);
  if (!run || !('program' in run)) return undefined;
  if (run.program === 'echo')
    return { words: run.args.filter((arg) => !/^-/.test(arg)) };
  if (run.program === 'printf') {
    const [format = '', ...rest] = run.args.filter((arg) => arg !== '--');
    const parts = format.split(/%[sbq]/);
    // The format repeats until its arguments are used up.
    const takes = parts.length - 1;
    const rounds = takes > 0 ? Math.max(1, Math.ceil(rest.length / takes)) : 1;
    const words = Array.from({ length: rounds }, (_, round) =>
      parts
        .map((part, at) =>
          at < takes ? part + (rest[round * takes + at] ?? '') : part,
        )
        .join(''),
    );
    return { words: [words.join('').replace(/\\n/g, '\n')] };
  }
  if (run.program !== 'find') return undefined;
  const found = unfilteredFind(
    run.args.flatMap((arg) => withVariables(arg, variables)),
  );
  return found && !found.runs && !found.deletes
    ? { words: found.starts, everyFile: true }
    : undefined;
}

function inspectCommand(
  step: Extract<ShellStep, { kind: 'command' }>,
  previous: Extract<ShellStep, { kind: 'command' }> | undefined,
  state: Inspection,
): DestructiveCommandVerdict | undefined {
  const words = step.words.flatMap((word) =>
    withVariables(word, state.variables),
  );
  const run = launched(words);
  if (!run) return undefined;
  const { home, depth } = state;
  let { cwd } = state;
  for (const folder of run.folders) cwd = namedPath(folder, cwd, home);
  const nested = (
    inner: readonly ShellStep[],
    more: Partial<Inspection> = {},
  ) =>
    depth < MAX_NESTING
      ? inspect(inner, {
          ...state,
          cwd,
          depth: depth + 1,
          variables: new Map(state.variables),
          ...more,
        })
      : undefined;
  const input = () =>
    step.piped && previous
      ? printed(previous.words, state.variables)
      : step.stdin === undefined
        ? undefined
        : { words: step.stdin.split(/\s+/).filter(Boolean) };

  if ('script' in run) return nested(readShellSteps(run.script));
  const { program, args } = run;
  const names = (word: string) => holdsHome(namedPath(word, cwd, home), home);
  const refused = (id: string): DestructiveCommandVerdict => ({
    action: 'refuse',
    ruleId: id,
    why: rules.wipe.why,
    command: [program, ...args].map(plainWord).join(' '),
  });
  if (SHELLS.has(program)) {
    const script = shellScript(
      args,
      step.piped ? input()?.words.map(plainWord).join(' ') : step.stdin,
    );
    return script === undefined ? undefined : nested(readShellSteps(script));
  }
  if (program === 'eval')
    return nested(readShellSteps(args.map(plainWord).join(' ')));
  if (program === 'xargs') {
    const read = launcherOptions('xargs', XARGS, args, 0);
    const given = input();
    if (!read || !given) return undefined;
    const token = replacedToken(args.slice(0, read.index));
    const command = args.slice(read.index);
    const filled = token
      ? command.flatMap((word) =>
          // Compared as the program receives them: either may be quoted.
          plainWord(word).includes(token)
            ? given.words.map((value) =>
                plainWord(word).replaceAll(token, () => value),
              )
            : [word],
        )
      : [
          ...command,
          ...given.words.flatMap((value) => value.split(/\s+/)).filter(Boolean),
        ];
    return nested(
      [{ kind: 'command', words: filled }],
      'everyFile' in given ? { everyFile: true } : {},
    );
  }
  if (program === 'rm')
    return rmWipes(args, names, state.everyFile === true)
      ? refused(rules.wipe.programs.rm.id)
      : undefined;
  if (program === 'find') {
    const found = unfilteredFind(args);
    if (!found || !found.starts.some(names)) return undefined;
    if (found.deletes) return refused(FIND.id);
    if (!found.runs) return undefined;
    // `find ~ -exec … {}`: the command as it runs on the folder itself.
    const runs = found.runs.flatMap((word) =>
      FOUND_FILE.test(word)
        ? found.starts.map((start) => word.replace(FOUND_FILES, () => start))
        : [word],
    );
    const inner = nested([{ kind: 'command', words: runs }], {
      everyFile: true,
    });
    return inner?.action === 'refuse' ? refused(FIND.id) : inner;
  }
  const deleted = cloudDelete(program, args);
  return deleted
    ? {
        action: 'ask',
        ruleId: deleted,
        why: rules.cloud.why,
        command: [program, ...args].map(plainWord).join(' '),
      }
    : undefined;
}

function inspect(
  steps: readonly ShellStep[],
  state: Inspection,
): DestructiveCommandVerdict | undefined {
  const { home, variables } = state;
  let { cwd } = state;
  const outer: Array<string | undefined> = [];
  let ask: DestructiveCommandVerdict | undefined;
  let previous: Extract<ShellStep, { kind: 'command' }> | undefined;
  for (const step of steps) {
    if (step.kind === 'open') {
      outer.push(cwd);
      continue;
    }
    if (step.kind === 'close') {
      if (outer.length > 0) cwd = outer.pop();
      continue;
    }
    const { words } = step;
    if (words[0] === 'for' && words[2] === 'in') {
      variables.set(words[1]!, words.slice(3));
    } else if (assignments(words)) {
      for (const word of assignments(words)!)
        variables.set(
          ASSIGNMENT.exec(word)![1]!,
          withVariables(word.slice(word.indexOf('=') + 1), variables),
        );
    } else {
      const run = launched(words);
      if (run && 'program' in run && /^(?:cd|pushd)$/.test(run.program)) {
        const target = run.args.find((arg) => !/^-./.test(arg));
        cwd =
          target === undefined
            ? home
            : namedPath(withVariables(target, variables)[0]!, cwd, home);
      } else {
        const found = inspectCommand(step, previous, { ...state, cwd });
        if (found?.action === 'refuse') return found;
        ask ??= found;
      }
    }
    previous = step;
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
  return inspect(steps, {
    cwd: context.cwd,
    home,
    depth: 0,
    variables: new Map(),
  });
}
