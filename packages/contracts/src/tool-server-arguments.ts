const REFERENCE = /\$\{([a-z_][a-z0-9_]{0,127})\}/gi;
const TOKEN_PREFIX =
  /\b(?:gh[pousr]_|github_pat_|glpat-|sk_live_|rk_live_|sk-|xox[abeprs]-|AKIA|ASIA|AIza|ya29\.|npm_|hf_)[A-Za-z0-9_-]{8,}/;
const QUALIFIER =
  /^(?:max|min|limit|count|budget|size|length|type|mode|kind|name|id|url|uri|endpoint|host|server|issuer|audience|scope|header|env|var|file|path|dir|jar|store|stdin|prompt|command|helper|format|ttl)$/;
const CREDENTIAL =
  /^(?:tokens?|password|passwd|passphrase|secret|apikey|bearer|oauth2bearer|authorization|cookie|credentials?)$/;
const QUERY_CREDENTIAL =
  /^(?:key|apikey|auth|access_token|sig|signature|x-amz-signature|x-amz-credential|x-goog-signature)$/i;
const HEADER_FLAG = /^(?:-h(?:[=\s])?|--headers?(?:[=\s]|$))([\s\S]*)$/i;
const HEADER_PAIR = /^([a-z][a-z0-9_-]*)\s*:\s*([\s\S]*)$/i;
const HEADER_NAME = /^[a-z][a-z0-9_-]*$/i;
const INLINE_JSON = /^--[a-z][a-z0-9_-]*\s+([\[{][\s\S]*)$/i;
const FLAG = /^--([a-z][a-z0-9_-]*)(?:=([\s\S]*))?$/i;
const ASSIGNMENT = /^(?:-e)?([a-z_][a-z0-9_]*)=([\s\S]*)$/i;
const PATH = /^(?:\/|\.\.?\/|~\/|file:\/\/|[a-z]:[\\/])/i;
const URL_AUTHORITY = /^([a-z][a-z0-9+.-]*):\/\/([^/?#\s]+)/i;
const CREDENTIAL_URL_SCHEME =
  /^(?:https?|wss?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?)$/i;
const SCHEME = /\b(?:Bearer|Basic)\s+("[^"]*"|'[^']*'|[^"'\s,;}\]]+)/gi;
const TOKEN68 = /^[a-z0-9._~+/-]+={0,}$/i;
const SHELL_WORD = /(?:[^\s"';|&]+|"[^"]*"|'[^']*')+|[;&|]/g;

export const HIDDEN_ARGUMENT = '[Hidden tool-server argument]';
export const MISSING_TOOL_SERVER_ARGUMENT_VALUE =
  'A secure field used in the tool server arguments has no value. Open the tool server and fill in the missing secure field.';

export type ToolServerArgumentRule =
  | 'R1'
  | 'R2'
  | 'R3'
  | 'R4'
  | 'R5'
  | 'R6'
  | 'R7';
export type ToolServerArgumentRefusal = {
  rule: ToolServerArgumentRule;
  /** Zero-based value argument, or -1 for the command. */
  index: number;
};

export function secureReferenceNames(args: readonly string[]): string[] {
  return [
    ...new Set(
      args.flatMap((arg) =>
        [...arg.matchAll(REFERENCE)].map((match) => match[1]),
      ),
    ),
  ];
}

export function expandSecureArgumentReferences(
  args: readonly string[] | undefined,
  values: Readonly<Record<string, string>> | undefined,
  names: readonly string[] | undefined,
): string[] | undefined {
  return args?.map((arg) =>
    arg.replace(REFERENCE, (reference, name: string) =>
      names?.includes(name) &&
      values &&
      Object.prototype.hasOwnProperty.call(values, name)
        ? values[name]
        : reference,
    ),
  );
}

function credentialName(name: string): boolean {
  const words = name
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[-_]+/);
  if (words[0] === 'no' || words.some((word) => QUALIFIER.test(word)))
    return false;
  return words.some(
    (word, i) =>
      CREDENTIAL.test(word) ||
      (words[i + 1] === 'key' && /^(?:api|access|secret|private)$/.test(word)),
  );
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function unquote(value: string): string {
  const trimmed = value.trim();
  return trimmed.replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
}

function withoutSecureReferences(
  value: string,
  names: readonly string[],
): string {
  return value.replace(REFERENCE, (reference, name: string) =>
    names.includes(name) ? '' : reference,
  );
}

function material(value: string, names: readonly string[]): string {
  return unquote(withoutSecureReferences(value, names))
    .replace(/^(?:Bearer|Basic)(?:\s+|$)/i, '')
    .trim();
}

function schemeWithMaterial(value: string, names: readonly string[]): boolean {
  return [...withoutSecureReferences(value, names).matchAll(SCHEME)].some(
    ([, candidate]) => {
      const rest = unquote(candidate);
      return (
        rest.length >= 8 && TOKEN68.test(rest) && /[0-9._~+/=-]/.test(rest)
      );
    },
  );
}

function launchArgumentUrl(value: string, base?: string): URL | undefined {
  try {
    return new URL(value, base);
  } catch {
    return;
  }
}

function urlRule(
  value: string,
  names: readonly string[],
): ToolServerArgumentRule | undefined {
  const raw = unquote(value);
  const absolute = URL_AUTHORITY.exec(raw);
  if (!absolute && !/^(?:\/(?!\/)|[?#])[^\s]*[?#]|^[?#]/.test(raw)) return;
  const base = 'https://tool-server.invalid';
  let url = launchArgumentUrl(raw, absolute ? undefined : base);
  const authority = absolute?.[2] ?? '';
  const userinfoEnd = authority.lastIndexOf('@');
  let user = decode(url?.username ?? '');
  let password = decode(url?.password ?? '');
  if (!url) {
    if (!absolute || !CREDENTIAL_URL_SCHEME.test(absolute[1])) return;
    // The standard parser rejects MongoDB replica sets with multiple ports.
    const userinfo = userinfoEnd < 0 ? '' : authority.slice(0, userinfoEnd);
    const passwordStart = userinfo.indexOf(':');
    user = decode(
      passwordStart < 0 ? userinfo : userinfo.slice(0, passwordStart),
    );
    password = decode(
      passwordStart < 0 ? '' : userinfo.slice(passwordStart + 1),
    );
  }
  // An invalid URL tail does not invalidate the userinfo.
  const userinfoHasMaterial =
    material(password, names) ||
    (material(user, names) &&
      !secureReferenceNames([password]).some((name) => names.includes(name)));
  if (!url && absolute)
    url = launchArgumentUrl(base + raw.slice(absolute[0].length));

  const query = url ? [...url.searchParams] : [];
  const fragment = url
    ? [...new URLSearchParams(url.hash.slice(1).replace(/^\?/, ''))]
    : [];
  if (
    [
      user,
      password,
      decode(
        absolute ? authority.slice(userinfoEnd + 1) : (url?.hostname ?? ''),
      ),
      decode(url?.pathname ?? ''),
      decode(url?.hash ?? ''),
      ...[...query, ...fragment].flat(),
    ].some((component) =>
      TOKEN_PREFIX.test(withoutSecureReferences(component, names)),
    )
  )
    return 'R1';
  if (userinfoHasMaterial) return 'R4';
  for (const [name, val] of [...query, ...fragment]) {
    if (
      material(val, names) &&
      (QUERY_CREDENTIAL.test(name) ||
        credentialName(name) ||
        schemeWithMaterial(val, names))
    )
      return 'R4';
  }
}

function jsonValue(value: string): object | undefined {
  if (!/^[{[]/.test(value.trimStart())) return;
  try {
    return JSON.parse(value);
  } catch {
    return;
  }
}

function jsonRule(
  value: string,
  names: readonly string[],
): ToolServerArgumentRule | undefined {
  const root = jsonValue(value);
  if (!root) return;
  const pending = [root];
  while (pending.length > 0) {
    for (const [key, field] of Object.entries(pending.pop()!)) {
      if (typeof field === 'string') {
        if (TOKEN_PREFIX.test(withoutSecureReferences(field, names)))
          return 'R1';
        const url = urlRule(field, names);
        if (url) return url;
        if (credentialName(key) && material(field, names)) return 'R6';
        if (schemeWithMaterial(field, names)) return 'R2';
      } else if (field && typeof field === 'object') {
        pending.push(field);
      }
    }
  }
}

type ArgumentValue = { value: string; index: number };
function flagValue(
  args: readonly string[],
  index: number,
  inline?: string,
): ArgumentValue | undefined {
  if (inline !== undefined) return { value: inline, index };
  const next = args[index + 1];
  if (next !== undefined && !next.startsWith('-'))
    return { value: next, index: index + 1 };
}

function headerEntries(args: readonly string[], index: number) {
  const source = args[index].trim();
  const flag = HEADER_FLAG.exec(source);
  const input = flag
    ? flagValue(args, index, flag[1] || undefined)
    : { value: source, index };
  if (!input) return [];
  const value = unquote(input.value);
  const parsed = flag && jsonValue(value);
  if (parsed && !Array.isArray(parsed)) {
    return Object.entries(parsed).flatMap(([name, field]) =>
      typeof field === 'string'
        ? [{ name, value: field, index: input.index }]
        : [],
    );
  }
  const pair = HEADER_PAIR.exec(value);
  const name =
    pair?.[1] ?? (flag && HEADER_NAME.test(value) ? value : undefined);
  if (!name) return [];
  const field =
    pair?.[2] || (flag ? flagValue(args, input.index)?.value : '') || '';
  return [
    {
      name,
      value: field,
      index: !pair?.[2] && field ? input.index + 1 : input.index,
    },
  ];
}

function classifyArgumentList(
  args: readonly string[],
  names: readonly string[],
  command = false,
): ToolServerArgumentRefusal[] {
  const results = new Map<number, ToolServerArgumentRefusal>();
  function refuse(rule: ToolServerArgumentRule, index: number) {
    if (!results.has(index)) results.set(index, { rule, index });
  }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index].trim();
    const flag = FLAG.exec(arg);
    const value = flag?.[2] ?? arg;
    const url = urlRule(value, names);
    if (TOKEN_PREFIX.test(withoutSecureReferences(arg, names)) || url === 'R1')
      refuse('R1', index);
    for (const header of headerEntries(args, index)) {
      if (TOKEN_PREFIX.test(withoutSecureReferences(header.value, names)))
        refuse('R1', header.index);
      if (credentialName(header.name) && material(header.value, names))
        refuse('R3', header.index);
    }
    if (url === 'R4') refuse('R4', index);
    const assignment = ASSIGNMENT.exec(arg.replace(/^(?:--env|-e)=/, ''));
    if (
      assignment &&
      credentialName(assignment[1]) &&
      material(assignment[2], names)
    ) {
      refuse('R5', index);
    }
    if (!command) {
      const json = jsonRule(INLINE_JSON.exec(arg)?.[1] ?? value, names);
      if (json) refuse(json, index);
      if (flag && credentialName(flag[1])) {
        const field = flagValue(args, index, flag[2]);
        if (
          field &&
          !PATH.test(unquote(field.value)) &&
          material(field.value, names)
        ) {
          refuse('R7', field.index);
        }
      }
    }
    if (schemeWithMaterial(value, names)) refuse('R2', index);
    if (/^(?:Bearer|Basic)$/i.test(arg)) {
      const next = flagValue(args, index);
      if (next && schemeWithMaterial(`${arg} ${next.value}`, names))
        refuse('R2', next.index);
    }
  }
  return [...results.values()].sort((a, b) => a.index - b.index);
}

function classifyArguments(
  args: readonly string[],
  names: readonly string[],
  command?: string,
): ToolServerArgumentRefusal[] {
  try {
    if (command) {
      if (TOKEN_PREFIX.test(command)) return [{ rule: 'R1', index: -1 }];
      const tokens = (command.match(SHELL_WORD) ?? []).map((token) =>
        token.replace(/(["'])(.*?)\1/g, '$2'),
      );
      const first = classifyArgumentList(tokens, [], true)[0];
      if (first) return [{ rule: first.rule, index: -1 }];
    }
    return classifyArgumentList(args, names);
  } catch {
    console.warn('Could not classify tool server arguments.');
    return [];
  }
}

export function classifyToolServerLaunch(input: {
  command?: string;
  args?: readonly string[];
  secureEnvNames?: readonly string[];
}): { refusal?: ToolServerArgumentRefusal } {
  return {
    refusal: classifyArguments(
      input.args ?? [],
      input.secureEnvNames ?? [],
      input.command,
    )[0],
  };
}

export function hideRefusedArguments(
  args: readonly string[],
  secureEnvNames: readonly string[],
) {
  const hiddenIndexes = classifyArguments(args, secureEnvNames).map(
    ({ index }) => index,
  );
  return {
    args: args.map((arg, index) =>
      hiddenIndexes.includes(index) ? HIDDEN_ARGUMENT : arg,
    ),
    hiddenIndexes,
  };
}

type SuggestionKind =
  | 'flag'
  | 'positional'
  | 'header'
  | 'opaque'
  | 'unbacked-reference';

export function toolServerArgumentSuggestions(
  args: readonly string[],
  secureEnvNames: readonly string[],
): { index: number; kind: SuggestionKind }[] {
  const excluded = new Set(
    hideRefusedArguments(args, secureEnvNames).hiddenIndexes,
  );
  const suggestions = new Map<number, SuggestionKind>();
  for (const [index, arg] of args.entries()) {
    const references = secureReferenceNames([arg]);
    if (
      references.length &&
      references.every((name) => secureEnvNames.includes(name))
    )
      continue;
    const flag = FLAG.exec(arg);
    if (flag && /^(?:key|auth|pass)$/i.test(flag[1])) {
      const field = flagValue(args, index, flag[2]);
      if (field && material(field.value, secureEnvNames))
        suggestions.set(field.index, 'flag');
    }
    for (const header of headerEntries(args, index)) {
      if (
        !credentialName(header.name) &&
        !URL_AUTHORITY.test(args[header.index]) &&
        material(header.value, secureEnvNames).length >= 24
      ) {
        suggestions.set(header.index, 'header');
      }
    }
    if (/^[a-z0-9_.-]+:[a-z0-9_.-]+$/i.test(arg)) {
      suggestions.set(index, 'positional');
    }
    if (
      /^[a-z0-9+/=_-]{32,}$/i.test(arg) &&
      /[a-z]/i.test(arg) &&
      /[0-9]/.test(arg) &&
      !PATH.test(arg) &&
      !/^[a-z][a-z0-9._-]*\/[a-z][a-z0-9._-]*$/.test(arg)
    )
      suggestions.set(index, 'opaque');
    if (
      secureReferenceNames([arg]).some((name) => !secureEnvNames.includes(name))
    ) {
      suggestions.set(index, 'unbacked-reference');
    }
  }
  return [...suggestions].flatMap(([index, kind]) =>
    excluded.has(index) ? [] : [{ index, kind }],
  );
}

export type MoveToolServerArgument = { index: number; name: string };
