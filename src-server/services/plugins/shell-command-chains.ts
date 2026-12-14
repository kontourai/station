/**
 * Shell command chain segmenter (`command_chains: each`).
 *
 * Splits a shell command string (or argv array) into individual simple-command
 * word arrays across chain operators (`&&`, `||`, `;`, `|`, `&`, newlines),
 * extracts command-substitution payloads (`$(...)`, backticks), and
 * recursively unpacks shell wrapper payloads (`sh -c`, `bash -o pipefail -c`,
 * `cmd.exe /c`, `powershell -Command`, `eval`).
 *
 * Pure lexical analysis: never executes the command. Reports `unparseable`
 * whenever quotes, substitutions, dynamic expansions (`$VAR`, `${...}`, `$'...'`),
 * unextracted shell invocations (e.g. `echo ... | sh`, `sh <<< ...`,
 * `find -exec sh`), or recursion depth prevent static resolution so security
 * callers fail closed.
 */

import path from 'node:path';

export interface ShellCommandChainResult {
  segments: string[][];
  unparseable: boolean;
}

const DEFAULT_MAX_DEPTH = 4;

const POSIX_SHELL_INTERPRETERS: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ash',
  'ksh',
  'mksh',
  'fish',
  'sh.exe',
  'bash.exe',
  'zsh.exe',
]);

const WINDOWS_CMD_INTERPRETERS: ReadonlySet<string> = new Set([
  'cmd',
  'cmd.exe',
]);

const POWERSHELL_INTERPRETERS: ReadonlySet<string> = new Set([
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
]);

const ALL_SHELL_INTERPRETERS: ReadonlySet<string> = new Set([
  ...POSIX_SHELL_INTERPRETERS,
  ...WINDOWS_CMD_INTERPRETERS,
  ...POWERSHELL_INTERPRETERS,
]);

/** Prefix wrappers whose flags may consume a following value argument. */
const WRAPPER_VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  env: new Set(['-u', '--unset', '-C', '--chdir']),
  exec: new Set(['-a']),
  sudo: new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U']),
  doas: new Set(['-u', '-C']),
  nice: new Set(['-n', '--adjustment']),
  timeout: new Set(['-k', '-s', '--kill-after', '--signal']),
  stdbuf: new Set(['-i', '-o', '-e', '--input', '--output', '--error']),
  setsid: new Set([]),
  command: new Set([]),
  nohup: new Set([]),
  time: new Set([]),
  busybox: new Set([]),
};

const POSITIONAL_ARG_WRAPPERS: ReadonlySet<string> = new Set(['timeout']);

function baseCommandName(word: string): string {
  return path.posix.basename(word.replaceAll('\\', '/')).toLowerCase();
}

function isEnvAssignment(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
}

/**
 * Inspect a parsed simple-command word list for nested shell payloads
 * (`sh -c "..."`, `bash -o pipefail -c "..."`, `cmd.exe /c "..."`,
 * `powershell -Command "..."`, `eval "..."`).
 *
 * Also returns `unresolvedShell: true` when a shell interpreter or `eval`
 * appears anywhere in the segment without a statically extracted payload
 * (e.g. `echo ... | sh`, `sh <<< ...`, `find -exec sh ...`, `su -c ...`).
 */
function extractNestedShellPayloads(segment: readonly string[]): {
  payloads: string[];
  unresolvedShell: boolean;
} {
  let index = 0;
  // Skip leading env assignments and known wrapper commands (`env`, `sudo`,
  // `timeout 10`, `exec -a name`, `busybox`, etc.).
  while (index < segment.length) {
    const word = segment[index]!;
    if (isEnvAssignment(word)) {
      index += 1;
      continue;
    }
    const base = baseCommandName(word);
    if (Object.hasOwn(WRAPPER_VALUE_FLAGS, base)) {
      const valueFlags = WRAPPER_VALUE_FLAGS[base]!;
      index += 1;
      while (index < segment.length) {
        const arg = segment[index]!;
        if (arg === '--') {
          index += 1;
          break;
        }
        if (base === 'env') {
          if (arg === '-S' || arg === '--split-string') {
            const splitArg = segment[index + 1];
            if (splitArg && splitArg.trim().length > 0) {
              return { payloads: [splitArg], unresolvedShell: false };
            }
            return { payloads: [], unresolvedShell: true };
          }
          if (arg.startsWith('--split-string=')) {
            const splitArg = arg.slice('--split-string='.length);
            if (splitArg.trim().length > 0) {
              return { payloads: [splitArg], unresolvedShell: false };
            }
            return { payloads: [], unresolvedShell: true };
          }
          if (/^-[a-zA-Z]*S/.test(arg)) {
            const sIndex = arg.indexOf('S');
            const attached = arg.slice(sIndex + 1);
            const splitArg =
              attached.length > 0 ? attached : segment[index + 1];
            if (splitArg && splitArg.trim().length > 0) {
              return { payloads: [splitArg], unresolvedShell: false };
            }
            return { payloads: [], unresolvedShell: true };
          }
        }
        if (arg.startsWith('-')) {
          index += valueFlags.has(arg) ? 2 : 1;
          continue;
        }
        if (base === 'env' && isEnvAssignment(arg)) {
          index += 1;
          continue;
        }
        break;
      }
      if (POSITIONAL_ARG_WRAPPERS.has(base) && index < segment.length) {
        // e.g. `timeout 10 sh -c ...` — skip the duration positional argument.
        index += 1;
      }
      continue;
    }
    break;
  }

  const payloads: string[] = [];
  let extractedFromHead = false;

  if (index < segment.length) {
    const program = baseCommandName(segment[index]!);

    if (program === 'eval') {
      const rest = segment
        .slice(index + 1)
        .join(' ')
        .trim();
      if (rest.length > 0) {
        payloads.push(rest);
        extractedFromHead = true;
      }
    } else if (POSIX_SHELL_INTERPRETERS.has(program)) {
      let sawC = false;
      for (let cursor = index + 1; cursor < segment.length; cursor += 1) {
        const arg = segment[cursor]!;
        if (arg === '--') {
          if (sawC) {
            const payload = segment[cursor + 1];
            if (payload && payload.trim().length > 0) {
              payloads.push(payload);
              extractedFromHead = true;
            }
          }
          break;
        }
        if (sawC) {
          if (arg === '-o' || arg === '+o') {
            cursor += 1;
            continue;
          }
          if (arg.startsWith('-') || arg.startsWith('+')) {
            continue;
          }
          if (arg.trim().length > 0) {
            payloads.push(arg);
            extractedFromHead = true;
          }
          break;
        }
        if (!arg.startsWith('-') && !arg.startsWith('+')) break;
        // `-o <opt>` / `+o <opt>` take a following option name before `-c`.
        if (arg === '-o' || arg === '+o') {
          cursor += 1;
          continue;
        }
        if (arg === '-c' || (/^-[a-zA-Z]+$/.test(arg) && arg.includes('c'))) {
          sawC = true;
        }
      }
    } else if (WINDOWS_CMD_INTERPRETERS.has(program)) {
      for (let cursor = index + 1; cursor < segment.length; cursor += 1) {
        const lower = segment[cursor]!.toLowerCase();
        if (lower === '/c' || lower === '/k') {
          const rest = segment
            .slice(cursor + 1)
            .join(' ')
            .trim();
          if (rest.length > 0) {
            payloads.push(rest);
            extractedFromHead = true;
          }
          break;
        }
      }
    } else if (POWERSHELL_INTERPRETERS.has(program)) {
      for (let cursor = index + 1; cursor < segment.length; cursor += 1) {
        const lower = segment[cursor]!.toLowerCase();
        if (
          lower === '-c' ||
          lower === '-command' ||
          lower === '/c' ||
          lower === '/command'
        ) {
          const rest = segment
            .slice(cursor + 1)
            .join(' ')
            .trim();
          if (rest.length > 0) {
            payloads.push(rest);
            extractedFromHead = true;
          }
          break;
        }
      }
    }
  }

  // Fail closed if any shell interpreter, `eval`, `su`, `xargs`, or `find -exec`
  // invokes a shell without a statically extracted payload.
  const hasShellToken = segment.some((word) => {
    const base = baseCommandName(word);
    return ALL_SHELL_INTERPRETERS.has(base) || base === 'eval' || base === 'su';
  });
  const unresolvedShell = hasShellToken && !extractedFromHead;

  return { payloads, unresolvedShell };
}

/**
 * Find the matching closing `)` for a `$(` starting at `openParenIndex`,
 * respecting nested parentheses, quotes, and escapes.
 */
function findMatchingCommandSubEnd(
  command: string,
  openParenIndex: number,
): number {
  let depth = 1;
  let quote: '"' | "'" | undefined;
  for (let i = openParenIndex + 1; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = undefined;
      else if (ch === '\\' && quote === '"' && i + 1 < command.length) i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '\\' && i + 1 < command.length) {
      i += 1;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Find the matching closing backtick starting after `openTickIndex`.
 */
function findMatchingBacktickEnd(
  command: string,
  openTickIndex: number,
): number {
  for (let i = openTickIndex + 1; i < command.length; i += 1) {
    const ch = command[i]!;
    if (ch === '\\' && i + 1 < command.length) {
      i += 1;
      continue;
    }
    if (ch === '`') return i;
  }
  return -1;
}

function parseChain(
  command: string,
  depth: number,
  maxDepth: number,
): ShellCommandChainResult {
  if (depth > maxDepth) {
    return { segments: [], unparseable: true };
  }

  const segments: string[][] = [];
  const nestedPayloads: string[] = [];
  let currentSegment: string[] = [];
  let currentWord = '';
  let wordStarted = false;
  let quote: '"' | "'" | undefined;
  let unparseable = false;

  const flushWord = () => {
    if (currentWord.length > 0) {
      currentSegment.push(currentWord);
      currentWord = '';
    }
    wordStarted = false;
  };

  const flushSegment = () => {
    flushWord();
    if (currentSegment.length > 0) {
      segments.push(currentSegment);
      const { payloads, unresolvedShell } =
        extractNestedShellPayloads(currentSegment);
      for (const payload of payloads) {
        nestedPayloads.push(payload);
      }
      if (unresolvedShell) {
        unparseable = true;
      }
      currentSegment = [];
    }
  };

  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index]!;

    if (quote === "'") {
      if (ch === "'") {
        quote = undefined;
      } else {
        currentWord += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = undefined;
      } else if (ch === '\\' && index + 1 < command.length) {
        const next = command[index + 1]!;
        // Backslash-newline line continuation is removed by the shell.
        if (next === '\n') {
          index += 1;
        } else if (next === '\r' && command[index + 2] === '\n') {
          index += 2;
        } else {
          currentWord += command[++index];
        }
      } else if (ch === '$' && command[index + 1] === '(') {
        const end = findMatchingCommandSubEnd(command, index + 1);
        if (end === -1) {
          unparseable = true;
          break;
        }
        // Substitution embedded inside a larger word can construct dynamic paths.
        if (
          currentWord.length > 0 ||
          (end + 1 < command.length && !/[\s"';&|<>()]/.test(command[end + 1]!))
        ) {
          unparseable = true;
        }
        const inner = command.slice(index + 2, end).trim();
        if (inner.length > 0) nestedPayloads.push(inner);
        index = end;
      } else if (ch === '`') {
        const end = findMatchingBacktickEnd(command, index);
        if (end === -1) {
          unparseable = true;
          break;
        }
        if (
          currentWord.length > 0 ||
          (end + 1 < command.length && !/[\s"';&|<>()]/.test(command[end + 1]!))
        ) {
          unparseable = true;
        }
        const inner = command.slice(index + 1, end).trim();
        if (inner.length > 0) nestedPayloads.push(inner);
        index = end;
      } else if (
        ch === '$' &&
        index + 1 < command.length &&
        /[A-Za-z_{?*@#0-9]/.test(command[index + 1]!)
      ) {
        // Variable expansion inside double quotes cannot be resolved statically.
        unparseable = true;
        currentWord += ch;
      } else {
        currentWord += ch;
      }
      continue;
    }

    // Outside quotes.
    if (ch === '#' && !wordStarted) {
      // Unquoted shell comment at the start of a word runs to end of line.
      // `""#` or `''#` already started a word, so `#` is a literal character.
      while (index < command.length && command[index] !== '\n') {
        index += 1;
      }
      flushSegment();
      continue;
    }
    if (ch === '"' || ch === "'") {
      wordStarted = true;
      quote = ch;
      continue;
    }
    if (ch === '\\' && index + 1 < command.length) {
      wordStarted = true;
      const next = command[index + 1]!;
      // Backslash-newline line continuation is removed by the shell.
      if (next === '\n') {
        index += 1;
      } else if (next === '\r' && command[index + 2] === '\n') {
        index += 2;
      } else {
        currentWord += command[++index];
      }
      continue;
    }
    if (ch === '*' || ch === '?' || ch === '[' || ch === '{') {
      // Unquoted glob or brace expansion can expand to protected paths.
      wordStarted = true;
      unparseable = true;
      currentWord += ch;
      continue;
    }
    if (ch === '$' && command[index + 1] === '(') {
      const end = findMatchingCommandSubEnd(command, index + 1);
      if (end === -1) {
        unparseable = true;
        break;
      }
      if (
        currentWord.length > 0 ||
        (end + 1 < command.length && !/[\s;&|<>()]/.test(command[end + 1]!))
      ) {
        unparseable = true;
      }
      flushWord();
      const inner = command.slice(index + 2, end).trim();
      if (inner.length > 0) nestedPayloads.push(inner);
      index = end;
      continue;
    }
    if (ch === '$' && command[index + 1] === "'") {
      // ANSI-C quoting `$'...'` can encode arbitrary bytes (`\x2e`).
      unparseable = true;
      currentWord += ch;
      continue;
    }
    if (
      ch === '$' &&
      index + 1 < command.length &&
      /[A-Za-z_{?*@#0-9]/.test(command[index + 1]!)
    ) {
      // Dynamic variable expansion cannot be resolved statically.
      unparseable = true;
      currentWord += ch;
      continue;
    }
    if (ch === '`') {
      const end = findMatchingBacktickEnd(command, index);
      if (end === -1) {
        unparseable = true;
        break;
      }
      if (
        currentWord.length > 0 ||
        (end + 1 < command.length && !/[\s;&|<>()]/.test(command[end + 1]!))
      ) {
        unparseable = true;
      }
      flushWord();
      const inner = command.slice(index + 1, end).trim();
      if (inner.length > 0) nestedPayloads.push(inner);
      index = end;
      continue;
    }
    if (ch === '&' || ch === '|') {
      flushSegment();
      if (command[index + 1] === ch) {
        index += 1;
      }
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      flushSegment();
      continue;
    }
    if (ch === '(' || ch === ')' || ch === '<' || ch === '>') {
      flushWord();
      continue;
    }
    if (/\s/.test(ch)) {
      flushWord();
      continue;
    }
    wordStarted = true;
    currentWord += ch;
  }

  if (quote !== undefined) {
    unparseable = true;
  }
  flushSegment();

  for (const payload of nestedPayloads) {
    const nested = parseChain(payload, depth + 1, maxDepth);
    segments.push(...nested.segments);
    if (nested.unparseable) {
      unparseable = true;
    }
  }

  return { segments, unparseable };
}

/**
 * Split a shell command string or argv list into individual simple commands,
 * including commands hidden inside chains, substitutions, and shell wrappers.
 */
export function splitShellCommandChains(
  command: string | readonly string[],
  maxDepth: number = DEFAULT_MAX_DEPTH,
): ShellCommandChainResult {
  if (typeof command === 'string') {
    return parseChain(command, 0, maxDepth);
  }
  const words = command.filter(
    (part): part is string => typeof part === 'string',
  );
  if (words.length === 0) {
    return { segments: [], unparseable: false };
  }
  const segments: string[][] = [words];
  const { payloads, unresolvedShell } = extractNestedShellPayloads(words);
  let unparseable = unresolvedShell;
  for (const payload of payloads) {
    const nested = parseChain(payload, 1, maxDepth);
    segments.push(...nested.segments);
    if (nested.unparseable) {
      unparseable = true;
    }
  }
  // Also parse any argv element carrying embedded shell syntax (whitespace or
  // operators) so wrapped argv forms (`sudo sh -c ...`, `cmd.exe /c ...`,
  // `powershell.exe -Command ...`, `bash -o pipefail -c ...`) never slip past.
  for (const word of words) {
    if (/[\s;&|<>()`$]/.test(word)) {
      const nested = parseChain(word, 1, maxDepth);
      segments.push(...nested.segments);
      if (nested.unparseable) {
        unparseable = true;
      }
    }
  }
  return { segments, unparseable };
}
