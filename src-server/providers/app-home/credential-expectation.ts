/**
 * The precondition a foreground first send carries about the credential it
 * runs on (`ExecutionTarget.expectedCredential`), judged where an adapter
 * actually selects its credential and launch environment.
 *
 * The execution-target resolver checks the same precondition early, from its
 * own read of the connection's settings. That read and the one the adapter's
 * environment is built from are two reads, so a settings change in between
 * would pass the early check and still launch on the new selection. The
 * adapters therefore hand the expectation to the app-home and connection
 * environment resolvers, which compare it with the settings snapshot they are
 * about to build the spawn environment from and refuse with the same code
 * before anything launches.
 */

import { EXECUTION_CREDENTIAL_CHANGED_CODE } from '@kontourai/station-contracts/execution-target';
import type { ProviderSessionStartInput } from '@kontourai/station-contracts/provider';
import { SessionStartRefusedError } from '../adapter-shape.js';

export type CredentialExpectation = NonNullable<
  ProviderSessionStartInput['expectedCredential']
>;

/** What the connection's saved settings select for a start that names no account. */
export interface CredentialSelection {
  /** The active saved account, or `null` for the default account. */
  activeProfileRef: string | null;
  /** The default account's opaque namespace, when it has one. */
  namespace?: string;
  /**
   * Present only when what authenticates a launch is not the engine's CLI
   * login: a Connect through proxy key, or an explicit credential in the
   * connection's environment. A sign-in to the default account is not what such
   * a launch runs on.
   */
  launch?: 'proxy' | 'override';
}

/**
 * Why a start that was shown an account is refused: one plain sentence each,
 * the whole message (the code is the machine-readable part). They name no
 * account, no path and no Agent, and each already says nothing was sent, so the
 * client shows the sentence as it is.
 */
export const CREDENTIAL_REFUSAL_TEXT = {
  proxy:
    'The connection now goes through a saved proxy and would use its key, not the account you signed in to. Nothing was sent.',
  override:
    'The connection’s custom settings now give the engine a key of its own, not the account you signed in to. Nothing was sent.',
  'agent-account':
    'The Agent now selects a saved account, not the one you signed in to. Nothing was sent.',
  'other-account':
    'Another account is now the one chats use, not the one you signed in to. Nothing was sent.',
  namespace:
    'The engine now keeps its sign-in somewhere else, not where you signed in. Nothing was sent.',
  unreadable:
    'Station couldn’t check which account this would run on. Nothing was sent.',
} as const;

export type CredentialRefusalReason = keyof typeof CREDENTIAL_REFUSAL_TEXT;

/**
 * The expectation did not hold, or could not be checked. A definitive refusal:
 * nothing was launched.
 */
export class CredentialSelectionChangedError extends SessionStartRefusedError {
  constructor(reason: CredentialRefusalReason) {
    super(CREDENTIAL_REFUSAL_TEXT[reason], EXECUTION_CREDENTIAL_CHANGED_CODE);
    this.name = 'CredentialSelectionChangedError';
  }
}

/**
 * Judges `expected` against one selection read. `pinnedProfileRef` is the
 * account the start names itself (the Agent's pin): it wins over the
 * connection's active account, exactly as it does when the environment is
 * built. Throws {@link CredentialSelectionChangedError}.
 */
export function assertCredentialExpectation(
  expected: CredentialExpectation,
  selection: CredentialSelection | undefined,
  pinnedProfileRef?: string | null,
): void {
  if (!selection) throw new CredentialSelectionChangedError('unreadable');
  // `null` names the default account outright; only an absent ref follows the
  // connection's active account.
  const effective =
    pinnedProfileRef === undefined
      ? selection.activeProfileRef
      : pinnedProfileRef;
  if (effective !== expected.profileRef)
    throw new CredentialSelectionChangedError(
      pinnedProfileRef ? 'agent-account' : 'other-account',
    );
  if (expected.profileRef === null && !pinnedProfileRef && selection.launch)
    throw new CredentialSelectionChangedError(
      selection.launch === 'proxy' ? 'proxy' : 'override',
    );
  if (
    expected.profileRef === null &&
    expected.namespace !== undefined &&
    selection.namespace !== expected.namespace
  )
    throw new CredentialSelectionChangedError('namespace');
}
