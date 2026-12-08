/**
 * Shell command chain segmenter (`command_chains: each`).
 *
 * Splits a shell command string (or argv array) into individual simple-command
 * word arrays across chain operators (`&&`, `||`, `;`, `|`, `&`, newlines),
 * extracts command-substitution payloads (`$(...)`, backticks), and
 * recursively unpacks shell wrapper payloads (`sh -c`, `bash -lc`, `eval`).
 *
 * Pure lexical analysis: never executes the command. Reports `unparseable`
 * when quotes, substitutions, or recursion depth exceed bounds so security
 * callers can fail closed.
 */

import path from 'node:path';

export interface ShellCommandChainResult {
  segments: string[][];
  unparseable: boolean;
}

const DEFAULT_MAX_DEPTH = 4;

const SHELL_INTERPRETERS: ReadonlySet<string> = new Set([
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

const WRAPPER_PREFIX_COMMANDS: ReadonlySet<string> = new Set([
  'env',
  'command',
  'exec',
  'nohup',
  'time',
]);

function baseCommandName(word: string): string {
  return path.posix.basename(word.replaceAll('\\', '/')).toLowerCase();
}

function isEnvAssignment(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
}

/**
 * Inspect a parsed simple-command word list for nested shell payloads
 * (`sh -c "..."`, `bash -lc "..."`, `eval "..."`).
 */
function extractNestedShellPayloads(segment: readonly string[]): string[] {
  let index = 0;
  // Skip leading env assignments and prefix wrappers (`env`, `command`, `exec`).
  while (index < segment.length) {
    const word = segment[index]!;
    if (isEnvAssignment(word)) {
      index += 1;
      continue;
    }
    const base = baseCommandName(word);
    if (WRAPPER_PREFIX_COMMANDS.has(base)) {
      index += 1;
      // Skip short flags on `env` (e.g. `env -i`, `env -u VAR`).
      while (index < segment.length && segment[index]!.startsWith('-')) {
        const flag = segment[index]!;
        index += flag === '-u' || flag === '--unset' ? 2 : 1;
      }
      continue;
    }
    break;
  }

  if (index >= segment.length) return [];
  const program = baseCommandName(segment[index]!);

  if (program === 'eval') {
    const rest = segment
      .slice(index + 1)
      .join(' ')
      .trim();
    return rest.length > 0 ? [rest] : [];
  }

  if (!SHELL_INTERPRETERS.has(program)) return [];

  const payloads: string[] = [];
  for (let cursor = index + 1; cursor < segment.length; cursor += 1) {
    const arg = segment[cursor]!;
    if (arg === '--') break;
    if (!arg.startsWith('-')) break;
    // `-c` or combined short options such as `-lc`, `-ec`, `-xc`.
    if (arg === '-c' || (/^-[a-zA-Z]+$/.test(arg) && arg.includes('c'))) {
      const payload = segment[cursor + 1];
      if (payload && payload.trim().length > 0) {
        payloads.push(payload);
      }
      break;
    }
  }
  return payloads;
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
  let quote: '"' | "'" | undefined;
  let unparseable = false;

  const flushWord = () => {
    if (currentWord.length > 0) {
      currentSegment.push(currentWord);
      currentWord = '';
    }
  };

  const flushSegment = () => {
    flushWord();
    if (currentSegment.length > 0) {
      segments.push(currentSegment);
      for (const payload of extractNestedShellPayloads(currentSegment)) {
        nestedPayloads.push(payload);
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
        currentWord += command[++index];
      } else if (ch === '$' && command[index + 1] === '(') {
        const end = findMatchingCommandSubEnd(command, index + 1);
        if (end === -1) {
          unparseable = true;
          break;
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
        const inner = command.slice(index + 1, end).trim();
        if (inner.length > 0) nestedPayloads.push(inner);
        index = end;
      } else {
        currentWord += ch;
      }
      continue;
    }

    // Outside quotes.
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '\\' && index + 1 < command.length) {
      currentWord += command[++index];
      continue;
    }
    if (ch === '$' && command[index + 1] === '(') {
      const end = findMatchingCommandSubEnd(command, index + 1);
      if (end === -1) {
        unparseable = true;
        break;
      }
      flushWord();
      const inner = command.slice(index + 2, end).trim();
      if (inner.length > 0) nestedPayloads.push(inner);
      index = end;
      continue;
    }
    if (ch === '`') {
      const end = findMatchingBacktickEnd(command, index);
      if (end === -1) {
        unparseable = true;
        break;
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
 * including commands hidden inside chains, substitutions, and `sh -c`/`eval`.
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
  let unparseable = false;
  for (const payload of extractNestedShellPayloads(words)) {
    const nested = parseChain(payload, 1, maxDepth);
    segments.push(...nested.segments);
    if (nested.unparseable) {
      unparseable = true;
    }
  }
  return { segments, unparseable };
}
