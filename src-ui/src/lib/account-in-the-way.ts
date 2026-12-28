import type { CurrentDeviceNoun } from '@kontourai/station-connect/current-device';
import { StationHttpError } from '@kontourai/station-sdk/client';

/**
 * How an account signed in here stands in the way of this device:
 *
 * - `signed-in`: an account whose sign-in holds. Signed out, the device is
 *   what it was before.
 * - `owner-only`: the same, met inside a page: Station goes on answering this
 *   account, and only this one thing is the owner's.
 * - `run-out`: a sign-in that no longer holds. The same way out.
 * - `someone-else`: the device is connected for another account than this one.
 *
 * Undefined: no account is in the way, or signing out wouldn't help.
 */
export type AccountInTheWay =
  | 'signed-in'
  | 'owner-only'
  | 'run-out'
  | 'someone-else';

export function accountInTheWay(error: unknown): AccountInTheWay | undefined {
  if (
    !(error instanceof StationHttpError) ||
    (error.status !== 401 && error.status !== 403)
  )
    return undefined;
  const details = (error.details ?? {}) as {
    accountSignOutHelps?: unknown;
    connectedForSomeoneElse?: unknown;
  };
  const helps = details.accountSignOutHelps === true;
  switch (error.code) {
    case 'account_identity_conflict':
      if (details.connectedForSomeoneElse === true) return 'someone-else';
      return helps ? 'signed-in' : undefined;
    case 'station_owner_only':
      return helps ? 'owner-only' : undefined;
    case 'account_authentication_invalid':
      return helps ? 'run-out' : undefined;
    default:
      return undefined;
  }
}

/** What a person reads then. `name` only where Station told whose it is. */
export function accountInTheWayWords(
  kind: AccountInTheWay,
  { sentenceStart }: CurrentDeviceNoun,
  name?: string,
): { title: string; description: string } {
  const who = name
    ? `You’re signed in as ${name}`
    : 'An account is signed in here';
  switch (kind) {
    case 'signed-in':
      return {
        title: who,
        description: 'Sign out to go on using Station here.',
      };
    case 'owner-only':
      return {
        title: 'Only this Station’s owner can do this',
        description: `${who}. If this is your own Station, sign out here to use it as its owner.`,
      };
    case 'run-out':
      return {
        title: 'This sign-in no longer works',
        description: 'Sign out of it to go on using Station here.',
      };
    case 'someone-else':
      return {
        title: `${sentenceStart} is connected for someone else`,
        description: `Use another ${sentenceStart.replace('This ', '')}. If this one is yours, sign out here and sign in with your own account.`,
      };
  }
}
