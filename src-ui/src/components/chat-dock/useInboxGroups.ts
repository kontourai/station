import { useMemo } from 'react';
import type { SnoozeMap } from '../../utils/activity-snooze-store';
import { finishedAtOf } from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { workStatus } from '../../views/home/work-status';
import { useInboxPins } from '../inbox-row/useInboxRowIdentityActions';
import { useInboxScope } from './InboxScopeFilter';
import { useInboxDismissals } from './inbox-dismissals';
import { listedChats } from './listed-chats';
import {
  groupMobileActivity,
  type MobileActivityGroup,
} from './mobile-activity-groups';
import { savedFileChatOf } from './savedFileChats';
import { useConversationWorkState } from './useConversationWorkState';
import { useWorkSnoozes } from './useWorkSnoozes';

/**
 * THE inbox's groups, from its live sources: the items with brief lifecycle
 * churn held (`useHeldLifecycles`) and the snooze map re-read on every
 * snooze write in this tab. How many need the person is the bell's number
 * (`useNeedsYou`), not a count of these rows.
 */
export function useInboxGroups(
  items: HomeWorkItem[],
  now: number,
  workFacts?: WorkFactsById,
  searching = false,
): MobileActivityGroup[] {
  const { pins } = useInboxPins(items, workFacts);
  const { visible, dismissed } = useInboxDismissals(items, workFacts);
  const state = useConversationWorkState();
  const resolution = useMemo(
    () =>
      state.supported
        ? new Set([
            ...Object.keys(state.settled),
            // A chat kept as a file has nothing left to settle.
            ...items.filter(savedFileChatOf).map((item) => item.id),
          ])
        : undefined,
    [state.supported, state.settled, items],
  );
  const putOff = useWorkSnoozes(items, now, workFacts);
  const snoozed = useMemo(
    () => withoutUnsent(putOff, workFacts),
    [putOff, workFacts],
  );
  const shown = useMemo(
    () =>
      searching
        ? visible
        : listedChats(visible, now, workFacts, pins, snoozed, state.snoozes),
    [searching, visible, now, workFacts, pins, snoozed, state.snoozes],
  );
  const windowed = Boolean(resolution) && !searching;
  const settledAt = state.settled;
  return useMemo<MobileActivityGroup[]>(
    () => [
      ...groupMobileActivity(
        shown,
        now,
        snoozed,
        workFacts,
        resolution,
        pins,
      ).map((group) =>
        windowed
          ? windowShelf(withChatsOnly(group), now, settledAt)
          : searching
            ? group
            : withChatsOnly(group),
      ),
      ...(searching && dismissed.length
        ? [
            {
              id: 'dismissed' as const,
              // Rows marked done on this device, or hidden on the host.
              label: 'Marked done',
              items: dismissed,
            },
          ]
        : []),
    ],
    [
      shown,
      now,
      snoozed,
      pins,
      workFacts,
      dismissed,
      resolution,
      searching,
      windowed,
      settledAt,
    ],
  );
}

/**
 * A message that was not sent brings its chat back early: what the person put
 * off is what the chat asks, not their own words. The bell counts it, too.
 */
function withoutUnsent(snoozed: SnoozeMap, facts?: WorkFactsById): SnoozeMap {
  const kept = Object.entries(snoozed).filter(
    ([id]) => !facts?.get(id)?.notSent,
  );
  return kept.length === Object.keys(snoozed).length
    ? snoozed
    : Object.fromEntries(kept);
}

const ASKED_FOR: ReadonlySet<MobileActivityGroup['id']> = new Set([
  'pinned',
  'needsYou',
  'running',
  'snoozed',
]);

/**
 * A list of chats holds a Task only once it has one. Before that it stands on
 * its Project's page; here dozens of them would push the chats out of sight.
 * One that needs the person, or that they pinned or snoozed, stays, and
 * searching finds every one.
 */
function withChatsOnly(group: MobileActivityGroup): MobileActivityGroup {
  if (ASKED_FOR.has(group.id)) return group;
  const items = group.items.filter(
    (item) =>
      item.kind !== 'task' ||
      Boolean(item.taskSessionId) ||
      Boolean(group.childrenById?.get(item.id)?.length),
  );
  return items.length === group.items.length ? group : { ...group, items };
}

/** How far back the Settled and Third-party shelves reach before "Show older". */
export const INBOX_SHELF_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * When a row joined its shelf: a conversation's settlement record, else
 * (Tasks, or no record) when its work ended. A third-party Session's last
 * activity.
 */
function shelfTime(
  group: MobileActivityGroup,
  item: HomeWorkItem,
  settledAt: Readonly<Record<string, string>>,
) {
  if (group.id === 'external') return item.updatedAt;
  const record = settledAt[item.conversationId ?? item.id];
  const parsed = record === undefined ? Number.NaN : Date.parse(record);
  return Number.isFinite(parsed) ? parsed : finishedAtOf(item);
}

function windowShelf(
  group: MobileActivityGroup,
  now: number,
  settledAt: Readonly<Record<string, string>>,
): MobileActivityGroup {
  if (group.id !== 'settled' && group.id !== 'external') return group;
  const items: HomeWorkItem[] = [];
  const older: HomeWorkItem[] = [];
  for (const item of group.items)
    (now - shelfTime(group, item, settledAt) > INBOX_SHELF_WINDOW_MS
      ? older
      : items
    ).push(item);
  return older.length ? { ...group, items, older } : group;
}

/** What a Running row is counted under: once for each conversation. */
export function inboxWorkingKey(item: HomeWorkItem): string {
  return item.kind === 'remote-session'
    ? item.id
    : (item.conversationId ?? item.id);
}

/**
 * The rows the inbox shows as Running, by `inboxWorkingKey`: its own scope
 * filter, then its own groups (held lifecycles included), so the toggle's "N
 * working" badge is a count of exactly the rows that say Running. Not the
 * dock's open chat tabs, which miss chats running elsewhere and, after a
 * reload, every chat whose local state has not caught up yet.
 */
export function useInboxWorking(
  items: HomeWorkItem[],
  now: number,
  workFacts?: WorkFactsById,
): ReadonlySet<string> {
  const scope = useInboxScope(items, now, workFacts);
  const groups = useInboxGroups(scope.items, now, workFacts);
  const working = new Set<string>();
  for (const group of groups) {
    for (const root of group.items) {
      for (const item of [root, ...(group.childrenById?.get(root.id) ?? [])]) {
        if (
          item.kind !== 'task' &&
          workStatus(item, now, workFacts?.get(item.id)).lane === 'running'
        )
          working.add(inboxWorkingKey(item));
      }
    }
  }
  return working;
}
