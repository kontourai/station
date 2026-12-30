/**
 * RD-2: whether this personal Station has a person besides the operator. The
 * one definition the device owner decision, automations and access tokens
 * share.
 *
 * Another person is any of:
 * - an active device tied to an account, or to a Tailscale login that isn't on
 *   record as the operator's (`DevicePairingService.whoseLogin`) and isn't this
 *   computer's own;
 * - an active device tied to nobody that asked under a login which is somebody
 *   else's, or which isn't known although this computer's own login is;
 * - an active Project member or a Station group assignment, other than the
 *   operator;
 * - a local account (a guest account for Project sharing, including one with
 *   a pending invitation or removed from every Project). None is exempt, not
 *   even one named as this computer's login: an open invitation lets anyone
 *   choose the name, and in production `emailVerified` is only an OIDC
 *   provider's claim, never mailbox control Station checked
 *   (`localAccountPeople`).
 *
 * A store that cannot be read may hold another person, so it counts as one.
 * Local accounts are opt-in, so a one-person Station has none.
 */
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../identity/principal-resolver.js';

/** Where the membership and group facts come from; a throw is unknown. */
export interface StationPeopleSources {
  readonly memberPrincipalIds: () => readonly string[];
  readonly groupPrincipalIds: () => readonly string[];
  /** How many local accounts count as people (`localAccountPeople`). */
  readonly localAccounts: () => number;
  /**
   * Whether anybody but the owner ever was a guest here: a Project member,
   * removed ones included, an invitation in any state, or a guest account,
   * switched off or not. Whether sharing is on now makes no difference.
   */
  readonly earlierGuests: (
    isOwner: (principalId: string) => boolean,
  ) => boolean;
  /**
   * The Tailscale logins that chats and automations were made under before this
   * start, as principal ids. Somebody can have reached an older Station that
   * way without a device it still knows.
   */
  readonly recordedLogins: () => readonly string[];
  /**
   * How many chats and automations are on record for these ids. Counting reads
   * every chat's start, so an answer is kept for minutes unless asked `now`.
   */
  readonly recordedUnder?: (
    ids: ReadonlySet<string>,
    now?: boolean,
  ) => {
    readonly chats: number;
    readonly automations: number;
  };
  /** Include revoked members and invitations before a Project can disappear. */
  readonly sharingHistory?: () => {
    readonly memberIds: readonly string[];
    readonly invited: boolean;
    readonly accounts: number;
  };
}

/**
 * The local account count for the rule: the inbox counts enabled accounts;
 * the one-time startup decision also counts disabled ones, whose older
 * phones may still be in the registry. Every account counts as a person.
 */
export function localAccountPeople(
  list: () => readonly { readonly disabled: boolean }[],
  options: { readonly includeDisabled: boolean },
): () => number {
  return () =>
    list().filter((account) => options.includeDisabled || !account.disabled)
      .length;
}

/** Whose the Tailscale logins here are; see `DevicePairingService`. */
export interface LoginOwners {
  whoseLogin(login: string): 'owners' | 'anothers' | 'open';
  /** This computer's own, `undefined` until it was read. */
  ownLogin(): string | undefined;
}

export interface StationPeopleFacts
  extends Omit<StationPeopleSources, 'earlierGuests' | 'recordedLogins'> {
  readonly devices: () => readonly PairedDevice[];
  readonly logins: LoginOwners;
}

const LOGIN_RECORD = 'human:tailscale-serve:';

/** The Tailscale login in a recorded principal id, lower case. */
export function recordedLogin(principalId: string): string | undefined {
  return principalId.startsWith(LOGIN_RECORD)
    ? principalId.slice(LOGIN_RECORD.length).toLowerCase()
    : undefined;
}

/**
 * The Tailscale login (lower case) a device came with: the one it is tied to,
 * or, tied to nobody, the one it asked under.
 */
export function deviceLogin(
  device: Pick<PairedDevice, 'principalBinding' | 'requester'>,
): string | undefined {
  const binding = device.principalBinding;
  if (binding)
    return 'kind' in binding ? undefined : binding.subject.toLowerCase();
  return device.requester?.provider === 'tailscale-serve'
    ? device.requester.login.toLowerCase()
    : undefined;
}

/** Whether a login is, or may be, somebody other than the owner. */
export function loginMayBeAnothers(
  { whoseLogin, ownLogin }: LoginOwners,
  login: string,
): boolean {
  const whose = whoseLogin(login);
  return whose === 'anothers' || (whose === 'open' && login !== ownLogin());
}

/** Whether a device says that somebody other than the owner is here. */
export function deviceIsAnothers(
  device: PairedDevice,
  logins: LoginOwners,
): boolean {
  const login = deviceLogin(device);
  if (login === undefined) return device.principalBinding !== undefined;
  // Before this computer's own login was read, a device tied to nobody goes on
  // as it did.
  return !device.principalBinding && logins.ownLogin() === undefined
    ? logins.whoseLogin(login) === 'anothers'
    : loginMayBeAnothers(logins, login);
}

export function stationHasOtherPeople(facts: StationPeopleFacts): boolean {
  try {
    const other = (id: string) => {
      const login = recordedLogin(id);
      return (
        id !== LOCAL_OPERATOR_PRINCIPAL_ID &&
        (login === undefined || loginMayBeAnothers(facts.logins, login))
      );
    };
    return (
      facts
        .devices()
        .some(
          (device) =>
            device.revokedAt === null &&
            device.kind === 'device' &&
            deviceIsAnothers(device, facts.logins),
        ) ||
      facts.memberPrincipalIds().some(other) ||
      facts.groupPrincipalIds().some(other) ||
      facts.localAccounts() > 0
    );
  } catch {
    return true;
  }
}
