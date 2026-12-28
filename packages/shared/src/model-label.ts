const VERSION_DOT = /(?<=\d)\.(?=\d)/g;
const UPPERCASE_PARTS = new Set(['gpt', 'glm']);

/**
 * A model id made readable WITHOUT claiming a name the catalog never gave:
 * 'claude-opus-5[1m]' → 'Claude Opus 5 (1M)'. Reached only when no catalog entry
 * exists for the id; an entry's own `name` always wins.
 *
 * Only hyphenated slugs are transformed. A provider-qualified id carries dots,
 * colons or slashes — `us.anthropic.claude-sonnet-4-5-20250929-v1:0`,
 * `openai/gpt-5` — and splitting those on '-' produces
 * "Us.anthropic.claude Sonnet 4 5 20250929 V1:0", which is not a prettier name
 * but a fabricated one. For those the id itself is the most honest thing we
 * have, so it is returned unchanged (archive#3391).
 *
 * Hyphenated version digits read as one version: 'claude-opus-5-5' is
 * "Claude Opus 5.5" and 'claude-3-5-sonnet' "Claude 3.5 Sonnet". A date stamp
 * ('-20250929') stays a word of its own.
 *
 * A dot BETWEEN DIGITS is a version number, not a provider qualifier
 * (#4402): `gpt-6.1-sol` reads "GPT 6.1 Sol" — the Codex catalog's own name —
 * where the transcript used to print the raw id because the dot alone sent
 * it down the provider-qualified path. Any other dot still does.
 */
export function prettifyModelId(modelId: string): string {
  const id = modelId.trim();
  if (
    !id ||
    /^claude-$/i.test(id) ||
    /[:/]/.test(id) ||
    id.replace(VERSION_DOT, '').includes('.')
  )
    return id;
  const oneM = /\[1m\]$/i.test(id);
  const base = id
    .replace(/\[1m\]$/i, '')
    .split('-')
    // A short number after a number is the version's minor part:
    // 'opus-5-5' reads as 'Opus 5.5'. Keep a date stamp separate.
    .reduce<string[]>((parts, part) => {
      const previous = parts.at(-1);
      if (
        previous !== undefined &&
        /^\d{1,2}$/.test(part) &&
        /^\d{1,2}$/.test(previous)
      )
        parts[parts.length - 1] = `${previous}.${part}`;
      else parts.push(part);
      return parts;
    }, [])
    .map((part) =>
      UPPERCASE_PARTS.has(part.toLowerCase())
        ? part.toUpperCase()
        : part
          ? part[0].toUpperCase() + part.slice(1)
          : part,
    )
    .join(' ');
  const label = oneM ? `${base} (1M)` : base;
  return label.trim() || id;
}

/** Names that say which model they are. A deployment's own name does not. */
export const KNOWN_FAMILY =
  /^(claude|gpt|o\d|gemini|gemma|glm|qwen|llama|mistral|deepseek|grok|kimi)/;

/** A message about a refused or rerouted model must preserve an unknown selector. */
export function modelInMessage(id: string): string {
  return KNOWN_FAMILY.test(id.toLowerCase()) ? prettifyModelId(id) : id;
}

/** Only the Claude mark beside this button can stand in for the family name. */
export function modelLabelParts(label: string) {
  const family = /^Claude (?=\S)/i.exec(label)?.[0] ?? '';
  return { family, rest: label.slice(family.length) };
}
