/**
 * Reads a shell command into the simple commands it runs, for the
 * destructive-command guard (`destructive-commands.ts`).
 *
 * `splitShellCommandChains` answers a different question: it drops quoting
 * and reports heredoc bodies as commands, which is right for a check that
 * asks a person when unsure. A rule that always refuses needs both, so that
 * `rm -rf '~'` (a folder named `~`) and a document that mentions `rm -rf /`
 * are not refused.
 *
 * Lexical only. Nothing is expanded or run.
 */

/** A quoted or escaped character that would otherwise expand is marked. */
const LITERAL: Readonly<Record<string, string>> = {
  '~': '\ue000',
  $: '\ue001',
  '*': '\ue002',
  '?': '\ue003',
  '[': '\ue004',
  '{': '\ue005',
};
const UNMARKED = new Map(
  Object.entries(LITERAL).map(([plain, mark]) => [mark, plain]),
);
/** Text only the running shell knows (`$(…)`, backticks). */
export const UNKNOWN_TEXT = '\ue00f';

const mark = (ch: string) => LITERAL[ch] ?? ch;

/** The word as the program receives it, marks removed. */
export const plainWord = (word: string): string =>
  word.replace(/[\ue000-\ue005]/g, (ch) => UNMARKED.get(ch) ?? ch);

export type ShellStep =
  | {
      kind: 'command';
      words: string[];
      /** A heredoc or here-string body. */
      stdin?: string;
      /** Reads the previous command's output (`|`). */
      piped?: true;
    }
  | { kind: 'open' }
  | { kind: 'close' };

function closingParen(text: string, from: number): number {
  let depth = 1;
  let quote = '';
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '\\' && quote !== "'") i += 1;
    else if (quote) quote = ch === quote ? '' : quote;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')' && --depth === 0) return i;
  }
  return text.length;
}

/** Substitutions inside substitutions are read this deep. */
const MAX_SUBSTITUTION_DEPTH = 6;

export function readShellSteps(text: string, depth = 0): ShellStep[] {
  const steps: ShellStep[] = [];
  const substitutions: string[] = [];
  const heredocs: Array<{
    end: string;
    strip: boolean;
    command: { stdin?: string };
  }> = [];
  let command: Extract<ShellStep, { kind: 'command' }> = {
    kind: 'command',
    words: [],
  };
  let word: string | undefined;
  /** What the next word is, when a redirection operator precedes it. */
  let redirect: 'file' | 'heredoc' | 'heredoc-strip' | 'string' | undefined;

  const endWord = () => {
    if (word === undefined) return;
    if (redirect === 'heredoc' || redirect === 'heredoc-strip')
      heredocs.push({
        end: plainWord(word),
        strip: redirect === 'heredoc-strip',
        command,
      });
    else if (redirect === 'string') command.stdin = plainWord(word);
    else if (redirect === undefined) command.words.push(word);
    redirect = undefined;
    word = undefined;
  };
  const endCommand = () => {
    endWord();
    redirect = undefined;
    if (command.words.length > 0) steps.push(command);
    command = { kind: 'command', words: [] };
  };
  /** A `$(…)` or backtick at `i`: records what it runs, returns its end. */
  const substitution = (i: number): number | undefined => {
    if (text[i] === '`') {
      let end = i + 1;
      while (end < text.length && text[end] !== '`')
        end += text[end] === '\\' ? 2 : 1;
      substitutions.push(text.slice(i + 1, end).replace(/\\([`$\\])/g, '$1'));
      word = (word ?? '') + UNKNOWN_TEXT;
      return end;
    }
    if (text[i] === '$' && text[i + 1] === '(') {
      const end = closingParen(text, i + 2);
      // `$((…))` is arithmetic and runs nothing itself.
      if (text[i + 2] !== '(') substitutions.push(text.slice(i + 2, end));
      word = (word ?? '') + UNKNOWN_TEXT;
      return end;
    }
    return undefined;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '\\') {
      const next = text[i + 1];
      i += 1;
      // A backslash-newline is removed by the shell.
      if (next !== undefined && next !== '\n') word = (word ?? '') + mark(next);
    } else if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      const stop = end === -1 ? text.length : end;
      word = (word ?? '') + Array.from(text.slice(i + 1, stop), mark).join('');
      i = stop;
    } else if (ch === '"') {
      word ??= '';
      for (i += 1; i < text.length && text[i] !== '"'; i += 1) {
        const inner = text[i]!;
        if (inner === '\\' && '"\\$`\n'.includes(text[i + 1] ?? ' ')) {
          i += 1;
          if (text[i] !== '\n') word += mark(text[i]!);
          continue;
        }
        const end = substitution(i);
        if (end !== undefined) i = end;
        // `$` still expands inside double quotes; `~` and globs do not.
        // The brace of `${NAME}` belongs to the expansion.
        else if (inner === '$' || (inner === '{' && text[i - 1] === '$'))
          word += inner;
        else word += mark(inner);
      }
    } else if (ch === '`' || (ch === '$' && text[i + 1] === '(')) {
      i = substitution(i) ?? i;
    } else if (ch === '#' && word === undefined) {
      const end = text.indexOf('\n', i);
      i = (end === -1 ? text.length : end) - 1;
    } else if (ch === '\n') {
      endCommand();
      for (const { end, strip, command: owner } of heredocs.splice(0)) {
        const body: string[] = [];
        while (i + 1 < text.length) {
          const stop = text.indexOf('\n', i + 1);
          const line = text.slice(i + 1, stop === -1 ? undefined : stop);
          i = stop === -1 ? text.length : stop;
          if ((strip ? line.replace(/^\t+/, '') : line) === end) break;
          body.push(line);
        }
        owner.stdin = body.join('\n');
      }
    } else if (ch === '<' || ch === '>') {
      // `2>file`: the digits are the redirection's, not an argument.
      if (word !== undefined && /^\d+$/.test(word)) word = undefined;
      endWord();
      if (text.startsWith('<<<', i)) {
        redirect = 'string';
        i += 2;
      } else if (text.startsWith('<<', i)) {
        const strip = text[i + 2] === '-';
        redirect = strip ? 'heredoc-strip' : 'heredoc';
        i += strip ? 2 : 1;
      } else {
        redirect = 'file';
        while ('<>&|'.includes(text[i + 1] ?? ' ')) i += 1;
      }
    } else if (ch === '&' && text[i + 1] === '>') {
      endWord();
    } else if (ch === '|' && text[i + 1] !== '|' && text[i - 1] !== '|') {
      endCommand();
      command.piped = true;
    } else if (ch === ';' || ch === '&' || ch === '|') {
      endCommand();
    } else if (ch === '(' || ch === ')') {
      endCommand();
      steps.push({ kind: ch === '(' ? 'open' : 'close' });
    } else if (/\s/.test(ch)) {
      endWord();
    } else {
      word = (word ?? '') + ch;
    }
  }
  endCommand();
  if (depth >= MAX_SUBSTITUTION_DEPTH) return steps;
  for (const inner of substitutions) {
    steps.push({ kind: 'open' });
    // Not spread into `push`: a long script has more steps than arguments fit.
    for (const step of readShellSteps(inner, depth + 1)) steps.push(step);
    steps.push({ kind: 'close' });
  }
  return steps;
}
