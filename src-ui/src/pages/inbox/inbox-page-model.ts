import {
  type AttentionItem,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { Notification } from '@kontourai/station-contracts/notification';
import { failedTurnPairs } from '../../components/notifications/failed-turn-pairs';
import {
  type InboxUpdate,
  inboxUpdates,
} from '../../components/notifications/inbox-updates';
import { isDeferredNotification } from '../../components/notifications/snooze';
import type { IncomingRow } from './held-rows';

/** Stored updates that say something went wrong; the rest is finished work. */
const FAILED_CATEGORIES: ReadonlySet<string> = new Set([
  'turn-failed',
  'job-failure',
  'scheduler-unhealthy',
]);

export type NeedsYouEntry =
  | { kind: 'request'; item: AttentionItem }
  | { kind: 'update'; update: InboxUpdate };

export interface InboxLists {
  needsYou: IncomingRow<NeedsYouEntry>[];
  finished: IncomingRow<Notification>[];
  snoozedItems: AttentionItem[];
  snoozedNotifications: Notification[];
}

/**
 * The Inbox's lists from its two reads. What waits for a person comes first:
 * requests, then what failed or stopped. A stored update that only repeats a
 * failed chat already listed is left out.
 */
export function inboxLists(
  items: readonly AttentionItem[],
  notifications: readonly Notification[],
  snoozeEnabled: boolean,
): InboxLists {
  const paired = new Set(
    [...failedTurnPairs(items, notifications).values()].flat(),
  );
  const stored = notifications.filter((item) => !paired.has(item.id));
  const deferred = (item: Notification) =>
    snoozeEnabled && isDeferredNotification(item);
  const updates = inboxUpdates(
    items,
    stored.filter((item) => !deferred(item)),
    paired,
  );
  const failed = (row: InboxUpdate) =>
    row.kind === 'attention' || FAILED_CATEGORIES.has(row.item.category);
  return {
    needsYou: [
      ...items.filter(isNeedsYouAttentionItem).map((item) => ({
        key: `request:${requestInstanceKey(item)}`,
        item: { kind: 'request' as const, item },
      })),
      ...updates.filter(failed).map((update) => ({
        key: `${update.kind}:${update.id}`,
        item: { kind: 'update' as const, update },
      })),
    ],
    finished: updates.flatMap((row) =>
      row.kind === 'notification' && !failed(row)
        ? [{ key: `notification:${row.id}`, item: row.item }]
        : [],
    ),
    snoozedItems: snoozeEnabled
      ? items.filter((item) => item.snoozedUntil && !item.acknowledgedAt)
      : [],
    snoozedNotifications: stored.filter(deferred),
  };
}

const metadataSlug = (item: Notification) => {
  const slug = item.metadata?.projectSlug;
  return typeof slug === 'string' && slug ? slug : undefined;
};

export function entryProject(entry: NeedsYouEntry): string | undefined {
  if (entry.kind === 'request') return entry.item.projectSlug;
  return entry.update.kind === 'attention'
    ? entry.update.item.projectSlug
    : metadataSlug(entry.update.item);
}

export const finishedProject = metadataSlug;

/** The request an exact link names, whatever state it is in. */
export function linkedRequest(
  items: readonly AttentionItem[],
  params: URLSearchParams,
): { named: boolean; item?: AttentionItem; missing?: string } {
  // A link to another Station's request is resolved there, not here.
  if (params.has('station')) return { named: false };
  const find = (
    parameter: string,
    kind: AttentionItem['kind'],
    idOf: (item: AttentionItem) => string | undefined,
    missing: string,
  ) => {
    const id = params.get(parameter);
    return id
      ? {
          named: true,
          item: items.find((item) => item.kind === kind && idOf(item) === id),
          missing,
        }
      : undefined;
  };
  return (
    find(
      'approval',
      'approval',
      (item) =>
        item.kind === 'approval' ? item.source.notificationId : undefined,
      'That approval request is no longer available.',
    ) ??
    find(
      'pairing',
      'device-pairing',
      (item) =>
        item.kind === 'device-pairing' ? item.source.requestId : undefined,
      'That pairing request is no longer available.',
    ) ??
    find(
      'toolRequest',
      'tool-request',
      (item) =>
        item.kind === 'tool-request' ? item.source.requestId : undefined,
      'That tool request is no longer available.',
    ) ?? { named: false }
  );
}
