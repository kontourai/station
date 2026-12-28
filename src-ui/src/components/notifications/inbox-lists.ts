import {
  type AttentionItem,
  AUTOMATIONS_NOT_RUNNING,
  automationsNeedingPerson,
  isAttentionRequest,
  isNeedsYouAttentionItem,
  isPendingAttentionItem,
  isStandingAttentionKind,
  needsYouKey,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { Notification } from '@kontourai/station-contracts/notification';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { finishedAt } from '../needs/finished-result';
import { failedTurnPairs } from './failed-turn-pairs';
import { type InboxUpdate, inboxUpdates } from './inbox-updates';
import { isDeferredNotification } from './snooze';
import { unsentChat, unsentOnlyHere } from './unsent-here';
import type { UnsentMessage } from './unsent-messages';

/** An entry with the key its row keeps for as long as it is listed. */
export interface KeyedRow<T> {
  key: string;
  item: T;
}

export type NeedsYouEntry =
  | { kind: 'request'; item: AttentionItem }
  | {
      kind: 'update';
      update: Extract<InboxUpdate, { kind: 'attention' }>;
    }
  | { kind: 'automation'; job: SchedulerJob }
  | { kind: 'unsent'; message: UnsentMessage };

export interface InboxLists {
  needsYou: KeyedRow<NeedsYouEntry>[];
  finished: KeyedRow<Notification>[];
  /** Failures from before the Station counted them: listed apart, uncounted. */
  earlier: InboxUpdate[];
  /** True until something is set up; not a thing anyone can finish here. */
  standing: InboxUpdate[];
  snoozedItems: AttentionItem[];
  snoozedNotifications: Notification[];
}

/**
 * The Inbox's lists from its two reads. What waits for a person comes first:
 * requests, then what failed or stopped. Both are the entries the one rule
 * counts (`isNeedsYouAttentionItem`), so the list and every number agree. A
 * stored notice only says what happened at its time: it is finished work, or
 * left out while an entry says the same of now.
 */
export function inboxLists(
  items: readonly AttentionItem[],
  notifications: readonly Notification[],
  snoozeEnabled: boolean,
  /** Absent until the automations have been read. */
  jobs?: readonly SchedulerJob[],
  unsent: readonly UnsentMessage[] = [],
): InboxLists {
  const paired = new Set(
    [...failedTurnPairs(items, notifications).values()].flat(),
  );
  const needing = automationsNeedingPerson(jobs ?? [], items);
  const standsStill = items.some(
    (item) =>
      item.kind === 'notice' && item.source.kind === AUTOMATIONS_NOT_RUNNING,
  );
  const stored = notifications.filter(
    (item) =>
      !paired.has(item.id) &&
      !(standsStill && item.category === 'scheduler-unhealthy') &&
      !(jobs && isRunFailure(item) && !isPastFailure(item, needing)),
  );
  const deferred = (item: Notification) =>
    snoozeEnabled && isDeferredNotification(item);
  const updates = inboxUpdates(
    items,
    stored.filter((item) => !deferred(item)),
    paired,
  );
  const asUpdate = (item: AttentionItem) => ({
    kind: 'attention' as const,
    id: item.id,
    item,
  });
  const counted = items.filter(isNeedsYouAttentionItem);
  return {
    needsYou: [
      ...counted.filter(isAttentionRequest).map((item) => ({
        key: `request:${requestInstanceKey(item)}`,
        item: { kind: 'request' as const, item },
      })),
      ...unsentOnlyHere(unsent, items).map((message) => ({
        key: `unsent:${message.id}`,
        item: { kind: 'unsent' as const, message },
      })),
      ...counted
        .filter((item) => !isAttentionRequest(item))
        .map(asUpdate)
        .map((update) => ({
          key: `${update.kind}:${update.id}`,
          item: { kind: 'update' as const, update },
        })),
      ...needing.map((job) => ({
        key: `automation:${job.provider}:${job.name}`,
        item: { kind: 'automation' as const, job },
      })),
    ],
    earlier: items
      .filter((item) => item.earlier && isPendingAttentionItem(item))
      .map(asUpdate),
    standing: items
      .filter(
        (item) =>
          isStandingAttentionKind(item.kind) && isPendingAttentionItem(item),
      )
      .map(asUpdate),
    finished: updates
      .flatMap((row) =>
        row.kind === 'notification'
          ? [{ key: `notification:${row.id}`, item: row.item }]
          : [],
      )
      .sort(
        (a, b) =>
          Date.parse(finishedAt(b.item)) - Date.parse(finishedAt(a.item)),
      ),
    snoozedItems: snoozeEnabled
      ? items.filter((item) => item.snoozedUntil && !item.acknowledgedAt)
      : [],
    snoozedNotifications: stored.filter(deferred),
  };
}

/** What a row counts as, and stands under. */
function groupKey({ key, item }: KeyedRow<NeedsYouEntry>): string {
  if (item.kind === 'request') return needsYouKey(item.item);
  if (item.kind === 'update') return needsYouKey(item.update.item);
  if (item.kind === 'unsent') return unsentChat(item.message);
  return key;
}

/** The rows by chat, each chat at the place of its first row. */
export function groupByChat<Row extends KeyedRow<NeedsYouEntry>>(
  rows: readonly Row[],
): { key: string; rows: Row[] }[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = groupKey(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups].map(([key, own]) => ({ key, rows: own }));
}

/** How many things these rows are: a chat is one, however much it asks. */
export const countNeeds = (rows: readonly KeyedRow<NeedsYouEntry>[]): number =>
  groupByChat(rows).length;

const isRunFailure = (item: Notification) =>
  item.source === 'scheduler' && item.category === 'job-failure';

/**
 * A failed run of an automation that has worked since: it happened, and is
 * over. One that still fails has its own entry, and a notice that names no
 * automation says nothing its page doesn't.
 */
function isPastFailure(
  item: Notification,
  needing: readonly { name: string }[],
): boolean {
  const link = item.metadata?.link;
  const name =
    typeof link === 'string' &&
    new URLSearchParams(link.split('?')[1]).get('job');
  return Boolean(name) && !needing.some((job) => job.name === name);
}

const metadataSlug = (item: Notification) => {
  const slug = item.metadata?.projectSlug;
  return typeof slug === 'string' && slug ? slug : undefined;
};

export function entryProject(entry: NeedsYouEntry): string | undefined {
  if (entry.kind === 'request') return entry.item.projectSlug;
  if (entry.kind === 'automation') return undefined;
  if (entry.kind === 'unsent') return entry.message.projectSlug;
  return entry.update.item.projectSlug;
}

export const finishedProject = metadataSlug;

/**
 * A chat knows its request by the engine's own id. An entry that can't name
 * the request it stands for is still the one, if it is that chat's.
 */
function chatRequest(
  items: readonly AttentionItem[],
  requestId: string,
  thread: string | undefined,
): AttentionItem | undefined {
  const reference = (item: AttentionItem) =>
    item.kind === 'needs_input'
      ? item.inputReference
      : item.kind === 'approval' || item.kind === 'review_pending'
        ? item.requestReference
        : undefined;
  return (
    items.find((item) => {
      const its = reference(item);
      return (
        its?.requestId === requestId && (!thread || its.threadId === thread)
      );
    }) ??
    items.find(
      (item) =>
        thread !== undefined &&
        (item.kind === 'needs_input' || item.kind === 'review_pending') &&
        !reference(item) &&
        item.source.threadId === thread,
    )
  );
}

/** The request an exact link names, whatever state it is in. */
export function linkedRequest(
  items: readonly AttentionItem[],
  params: URLSearchParams,
): { key?: string; item?: AttentionItem; missing?: string } {
  // A link to another Station's request is resolved there, not here.
  if (params.has('station')) return {};
  const requestId = params.get('request');
  if (requestId) {
    const thread = params.get('thread') ?? undefined;
    return {
      key: `request:${thread ?? ''}:${requestId}`,
      item: chatRequest(items, requestId, thread),
      // It was answered, or its chat belongs to another Station.
      missing: "That request isn't waiting in this Inbox.",
    };
  }
  const find = (
    parameter: string,
    kind: AttentionItem['kind'],
    idOf: (item: AttentionItem) => string | undefined,
    missing: string,
  ) => {
    const id = params.get(parameter);
    return id
      ? {
          key: `${parameter}:${id}`,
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
    ) ??
    {}
  );
}
