import { describeStationFailure } from '../../utils/stationFailure';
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
 * One failed read under the held list: which read, when it last answered
 * (0 if never) and how it failed.
 */
export type InboxFailedRead = readonly [
  read: keyof InboxReadErrors,
  retainedAt: number,
  failure: string,
];

/**
 * The reads whose latest answer failed, sorted by read, each with its own
 * last answer's time and its classified failure. The "couldn't refresh"
 * warning is keyed on these: a hidden warning comes back when a different
 * read fails or a failed read's retained answer changes, and stays hidden
 * while healthy reads refresh around it.
 */
export function inboxFailedReads(
  reads: {
    [read in keyof InboxReadErrors]: {
      failed: boolean;
      error: unknown;
      retainedAt?: number;
    };
  },
): InboxFailedRead[] {
  return (Object.keys(reads) as (keyof InboxReadErrors)[])
    .sort()
    .flatMap((read) =>
      reads[read].failed
        ? [
            [
              read,
              reads[read].retainedAt ?? 0,
              describeStationFailure(reads[read].error).title,
            ] as const,
          ]
        : [],
    );
}

/** The dock's one "couldn't refresh" warning, shared by desktop and phone. */
export const INBOX_REFRESH_WARNING = {
  id: 'inbox-chats',
  label: 'Chats could not be refreshed',
} as const;

/**
 * The warning's fingerprint: the failed reads alone. The list's newest held
 * time is not part of it, because it moves whenever a healthy read refreshes.
 */
export function inboxRefreshFingerprint(
  failedReads: readonly InboxFailedRead[],
): string {
  return JSON.stringify(failedReads);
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
