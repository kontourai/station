/** Whole phrases for one and for several, with `{count}` where the number goes. */
export interface CountPhrases {
  readonly one: string;
  readonly other: string;
}

/**
 * Pick a whole phrase for a count. The phrase is never built from a noun and an
 * "s", so a translation can reorder it and the verb always agrees.
 *
 *   countPhrase(2, { one: '{count} rule was removed.', other: '{count} rules were removed.' })
 */
export function countPhrase(count: number, phrases: CountPhrases): string {
  const phrase = count === 1 ? phrases.one : phrases.other;
  return phrase.replaceAll('{count}', count.toLocaleString('en-US'));
}

// British list style: the product writes "A, B and C" without a final comma.
const names = new Intl.ListFormat('en-GB', { type: 'conjunction' });

/** Names in a row: "Maya", "Maya and Jonas", "Maya, Priya and Jonas". */
export function listNames(items: readonly string[]): string {
  return names.format(items);
}
