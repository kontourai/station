/** The part of a declared skill variable substitution reads. */
export interface SubstitutableSkillVariable {
  name: string;
  default?: string;
}

export function expandCommandTemplate(
  template: string,
  values: ReadonlyMap<string, string>,
): string {
  if (!values.size) return template;
  const placeholders = Array.from(values.keys(), (name) =>
    `{{${name}}}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  return template.replace(
    new RegExp(placeholders.join('|'), 'g'),
    (placeholder) => values.get(placeholder.slice(2, -2)) ?? placeholder,
  );
}

type SkillVariableSubstitution =
  | { ok: true; content: string }
  | { ok: false; missing: string[] };

/**
 * Substitute a skill's `{{variables}}` — the ONE derivation shared by the
 * Test modal and the slash handler (the two used to disagree, and
 * both would substitute an empty string for a variable nobody supplied).
 *
 * A declared default applies when no value was provided. A CLEARED value
 * (stored as an empty or whitespace string, as the Test modal's inputs do
 * after typing and deleting) means "use the default", not "supply nothing":
 * the field's placeholder IS the default, so an empty field shows the value
 * the preview will use. A variable with neither a usable value nor a usable
 * default is REJECTED and named — never silently substituted, because an
 * empty gap is text the skill's author never wrote and the model cannot know
 * was meant to be blank.
 */
export function substituteSkillVariables(
  body: string,
  variables: readonly SubstitutableSkillVariable[],
  provided: Readonly<Record<string, string>> = {},
): SkillVariableSubstitution {
  const missing: string[] = [];
  const values = new Map<string, string>();
  for (const variable of variables) {
    const typed = provided[variable.name];
    // An explicitly empty value is no value: fall to the default (delta
    // review — clearing a Test field used to suppress the default until the
    // modal was closed).
    const value =
      typed !== undefined && typed.trim() !== '' ? typed : variable.default;
    // An empty declared default is not usable either; both read as missing.
    if (value === undefined || value.trim() === '') {
      missing.push(variable.name);
      continue;
    }
    if (!values.has(variable.name)) values.set(variable.name, value);
  }
  return missing.length > 0
    ? { ok: false, missing }
    : { ok: true, content: expandCommandTemplate(body, values) };
}

type ShellWords = { ok: true; words: string[] } | { ok: false; error: string };

/**
 * Split a typed command line the way a shell would — the ONE parser every
 * slash-command consumer uses (a plain whitespace split turned
 * `/release "release notes" prod` into three broken words).
 *
 * Double and single quotes group; inside double quotes a backslash escapes
 * the next character; inside single quotes everything is literal (POSIX);
 * outside quotes a backslash escapes the next character. An unterminated
 * quote is an error naming the quote, never a guess.
 */
export function parseShellWords(input: string): ShellWords {
  const words: string[] = [];
  let current = '';
  let hasWord = false;
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\n') {
      if (hasWord) {
        words.push(current);
        current = '';
        hasWord = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let closed = false;
      while (i < input.length) {
        const c = input[i];
        if (c === '\\' && quote === '"' && i + 1 < input.length) {
          current += input[i + 1];
          i += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          i += 1;
          break;
        }
        current += c;
        i += 1;
      }
      if (!closed) {
        return {
          ok: false,
          error: `A quote (${quote}) is opened and never closed`,
        };
      }
      hasWord = true;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      current += input[i + 1];
      hasWord = true;
      i += 2;
      continue;
    }
    current += ch;
    hasWord = true;
    i += 1;
  }
  if (hasWord) words.push(current);
  return { ok: true, words };
}

/** What a command still needs, in the words its author gave each value. */
export function neededValues(
  missing: readonly { name: string; description?: string }[],
): string {
  return missing
    .map(
      ({ name, description }) =>
        description?.trim().replace(/\.$/, '') || `a value for “${name}”`,
    )
    .join(', ');
}

type SkillVariableArgs =
  | { ok: true; provided: Record<string, string> }
  | { ok: false; error: string };

/**
 * Map parsed command words onto a skill's declared variables (
 * pure positional fill could not skip an earlier defaulted variable).
 *
 * A word whose `name=` prefix names a DECLARED variable assigns by name; every
 * other word is positional and fills the not-yet-named variables in
 * declaration order. A quoted value keeps its `=` bytes (`"a=b"` positional,
 * `env="a=b"` named) — a word that merely CONTAINS `=` is a positional value,
 * not a typo to reject. More positionals than variables left is an error
 * naming the surplus: silently dropping a typed value is the defect this
 * parser exists to close.
 */
export function assignSkillVariableArgs(
  variables: readonly SubstitutableSkillVariable[],
  args: readonly string[],
): SkillVariableArgs {
  const provided: Record<string, string> = {};
  const positional: string[] = [];
  const declared = new Set(variables.map((variable) => variable.name));
  for (const arg of args) {
    const eq = arg.indexOf('=');
    if (eq > 0 && declared.has(arg.slice(0, eq))) {
      provided[arg.slice(0, eq)] = arg.slice(eq + 1);
      continue;
    }
    positional.push(arg);
  }
  const unassigned = variables.filter(
    (variable) => !(variable.name in provided),
  );
  if (positional.length > unassigned.length) {
    return {
      ok: false,
      error: `takes ${variables.length || 'no'} value${variables.length === 1 ? '' : 's'}, so there is no place for “${positional[unassigned.length]}”`,
    };
  }
  unassigned.forEach((variable, index) => {
    provided[variable.name] = positional[index];
  });
  return { ok: true, provided };
}
