/**
 * A file's name as Git has it: bytes, one letter each (`latin1`). It is this
 * from Git's answer to the last comparison, so two names that differ in any
 * byte stay two. Only `textOf` turns one into text, to show it or to open it.
 */
export type GitName = string;

/** What Git is asked with, so that its answer is names in this form. */
export const NAMES = { encoding: 'latin1' } as const;

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The name as text, or null when it is none. */
export function textOf(name: GitName): string | null {
  try {
    return utf8.decode(Buffer.from(name, 'latin1'));
  } catch {
    return null;
  }
}

/**
 * The name behind the spelling Git uses inside a patch: plain, or in quotes
 * with escapes. With `core.quotePath=true` that spelling is ASCII and exact.
 */
export function fromPatch(spelled: string): GitName {
  if (!spelled.startsWith('"')) return spelled;
  const letters = 'abtnvfr';
  return spelled
    .slice(1, -1)
    .replace(/\\(?:([0-3][0-7]{2})|(.))/gs, (_all, octal, letter) => {
      if (octal) return String.fromCharCode(Number.parseInt(octal, 8));
      // `\a` is 7, and the others follow it in this order.
      const at = letters.indexOf(letter);
      return at < 0 ? letter : String.fromCharCode(7 + at);
    });
}
