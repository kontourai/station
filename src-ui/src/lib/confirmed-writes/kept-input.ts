/**
 * What a person typed into a form whose change is not settled yet, kept in
 * this browser tab so that a reload or leaving the screen does not lose it.
 *
 * Only for forms that ask for it, and never for a secret field: the content is
 * readable by anything that runs on this page. It goes when the tab closes.
 */

const PREFIX = 'station:unsettled:';

export interface KeptInput<I> {
  input: I;
  /** When the person sent it. Without it, it counts as long ago. */
  askedAt?: number;
  /** The attempt it belongs to: a newer one from the same place replaces it. */
  attempt?: string;
  /** The Station refused it or was started again without it: what it said. */
  notSaved?: { said: string; retryable: boolean };
}

export function readKeptInput<I>(key: string): KeptInput<I> | undefined {
  try {
    const kept = JSON.parse(sessionStorage.getItem(PREFIX + key) ?? 'null');
    return kept && typeof kept === 'object' && 'input' in kept
      ? kept
      : undefined;
  } catch {
    return undefined;
  }
}

export function keepInput<I>(key: string, kept: KeptInput<I>): void {
  try {
    sessionStorage.setItem(PREFIX + key, JSON.stringify(kept));
  } catch {
    // No room or no storage: the form on screen still has it.
  }
}

/** With `attempt`, only while it is still that attempt's. */
export function forgetInput(key: string, attempt?: string): void {
  try {
    if (attempt !== undefined && readKeptInput(key)?.attempt !== attempt)
      return;
    sessionStorage.removeItem(PREFIX + key);
  } catch {
    // Nothing was kept then.
  }
}

/** Whose form it is: the Station and the person on it. */
interface KeptAuthority {
  apiBase: string;
  authorityKey: string;
  draftRecoveryKey?: string;
}
const owner = (authority: KeptAuthority) => [
  authority.apiBase,
  authority.draftRecoveryKey ?? authority.authorityKey,
];

/** One form of one person on one Station. */
export function keptInputKey(
  authority: KeptAuthority,
  ...form: string[]
): string {
  return JSON.stringify([...owner(authority), ...form]);
}
