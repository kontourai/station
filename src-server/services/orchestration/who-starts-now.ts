import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';

/**
 * Who a start or a message comes from at this moment, as far as Station knows:
 *
 * - `station`: Station by itself, or nobody can say from where. Never somebody
 *   in person.
 * - `person`: somebody writes in the chat now. Said only where the chat's own
 *   address has ruled out an Agent, a delegation and a start in the background.
 * - `unsure`: a device or the owner's credential, by another way. It may be the
 *   person, or an Agent that uses what is theirs.
 *
 * Ask for the one answer that is needed: what only a person may hear goes to
 * `person`, what only Station's own work is held to goes to `station`.
 */
export type StartsNow = 'station' | 'person' | 'unsure';

export function whoStartsNow(
  context: { readonly clientOrigin?: ClientOrigin } | undefined,
  internal?: { readonly personChatStart?: boolean },
): StartsNow {
  const kind = context?.clientOrigin?.actor.kind;
  if (kind === 'internal' || kind === 'unknown') return 'station';
  return internal?.personChatStart === true ? 'person' : 'unsure';
}
