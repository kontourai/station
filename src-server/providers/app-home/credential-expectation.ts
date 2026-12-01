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
 * The expectation did not hold, or could not be checked. A definitive refusal:
 * nothing was launched. The message names no account and no path.
 */
export class CredentialSelectionChangedError extends SessionStartRefusedError {
  constructor(reason: string) {
    super(
      `This engine would not run on the account you signed in (${reason}). Nothing was sent. Check the account and send again.`,
      EXECUTION_CREDENTIAL_CHANGED_CODE,
    );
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
  pinnedProfileRef?: string,
): void {
  if (!selection)
    throw new CredentialSelectionChangedError(
      'the selection could not be read',
    );
  const effective = pinnedProfileRef ?? selection.activeProfileRef;
  if (effective !== expected.profileRef)
    throw new CredentialSelectionChangedError(
      pinnedProfileRef
        ? 'the Agent selects a saved account'
        : 'another account is now the one sessions run on',
    );
  if (expected.profileRef === null && !pinnedProfileRef && selection.launch)
    throw new CredentialSelectionChangedError(
      'the engine now authenticates with something other than the account you signed in',
    );
  if (
    expected.profileRef === null &&
    expected.namespace !== undefined &&
    selection.namespace !== expected.namespace
  )
    throw new CredentialSelectionChangedError(
      'the engine keeps its sign-in somewhere else',
    );
}
