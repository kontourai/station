import { readFailureRetryable } from '../state';

/**
 * Every read the dock's list stands on. All four are required, so a read
 * added to the list cannot be left out of the Retry decision by forgetting it
 * at the call site.
 */
export interface InboxReadErrors {
  inventory: unknown;
  tasks: unknown;
  remote: unknown;
  orchestration: unknown;
}

/**
 * Whether the dock may offer to ask again (inline Retry, the overflow's
 * Refresh chats, the phone's Refresh and pull-to-refresh): unless a read that
 * failed names a refusal that asking again cannot change. One decision, the
 * shared one (`readFailureRetryable`), for every entry point.
 */
export function inboxRetryable(errors: InboxReadErrors): boolean {
  return Object.values(errors).every(
    (error) => error == null || readFailureRetryable(error),
  );
}

/**
 * The overflow's one Refresh chats action: present only when the list can be
 * refreshed here and asking again can help.
 */
export function refreshInboxActionList<T>(
  available: boolean,
  retryable: boolean,
  action: T,
): T[] {
  return available && retryable ? [action] : [];
}
