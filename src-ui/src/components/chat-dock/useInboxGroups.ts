import { matchLinkedPullRequests } from '@kontourai/station-contracts/conversation-pull-request-links';
import { useMemo, useSyncExternalStore } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useLinkedPullRequestsPreview } from '../../hooks/useLinkedPullRequestsPreview';
import {
  readSnoozes,
  snoozesVersion,
  subscribeSnoozes,
} from '../../utils/activity-snooze-store';
import {
  finishedAtOf,
  workAttentionCount,
} from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts, WorkFactsById } from '../../views/home/work-facts';
import { workStatus } from '../../views/home/work-status';
import { useInboxPins } from '../inbox-row/useInboxRowIdentityActions';
import { useInboxScope } from './InboxScopeFilter';
import { useInboxDismissals } from './inbox-dismissals';
import {
  groupMobileActivity,
  type MobileActivityGroup,
} from './mobile-activity-groups';
import { useConversationWorkState } from './useConversationWorkState';

/**
 * THE inbox's groups, from its live sources: the items with brief lifecycle
 * churn held (`useHeldLifecycles`) and the snooze map re-read on every
 * snooze write in this tab. The desktop inbox panel renders these, and the
 * inbox toggle's "Show chats, 3 need you" counts attention in the Needs attention and Pinned groups,
 * so snoozing a row and then hiding the inbox cannot leave the toggle
 * counting a row the panel no longer shows.
 */
export function useInboxGroups(
  items: HomeWorkItem[],
  now: number,
  workFacts?: WorkFactsById,
  query = '',
) {
  const { namespace } = useAuthorityPersistence();
  const { pins } = useInboxPins();
  const term = query.trim().toLocaleLowerCase();
  // Linked pull requests preview: `5593`, `#5593`, `owner/repo#5593`, a pull
  // request URL or title words also find the chat that links it.
  const pullRequestSearch = useLinkedPullRequestsPreview();
  const { matchingItems, rowFacts } = useMemo(() => {
    if (!term) return { matchingItems: items, rowFacts: workFacts };
    // Put the matching link first for display only. Keep every other link
    // available in the chooser, in its original order.
    let reordered: Map<string, WorkFacts> | undefined;
    const matchingItems = items.filter((item) => {
      const facts = workFacts?.get(item.id);
      const links = facts?.pullRequests;
      const match =
        pullRequestSearch && links && matchLinkedPullRequests(term, links)[0];
      if (match && links) {
        reordered ??= new Map(workFacts);
        reordered.set(item.id, {
          ...facts,
          matchedPullRequest: match,
          pullRequests:
            match === links[0]
              ? links
              : [match, ...links.filter((link) => link !== match)],
        });
      }
      return (
        match ||
        [
          item.title,
          item.projectLabel,
          item.agentLabel,
          item.environmentLabel,
          facts?.station?.label,
        ].some((value) => value?.toLocaleLowerCase().includes(term))
      );
    });
    return { matchingItems, rowFacts: reordered ?? workFacts };
  }, [items, term, workFacts, pullRequestSearch]);
  const includeDismissed = Boolean(term);
  const { visible, dismissed } = useInboxDismissals(matchingItems, workFacts);
  const state = useConversationWorkState();
  const resolution = useMemo(
    () => (state.supported ? new Set(Object.keys(state.settled)) : undefined),
    [state.supported, state.settled],
  );
  const version = useSyncExternalStore(
    subscribeSnoozes,
    snoozesVersion,
    snoozesVersion,
  );
  // `version` is the dependency that re-reads the map after a write.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the change signal for readSnoozes
  const snoozed = useMemo(
    () => readSnoozes(now, namespace),
    [now, version, namespace],
  );
  const windowed = Boolean(resolution) && !term;
  const settledAt = state.settled;
  const groups = useMemo<MobileActivityGroup[]>(
    () => [
      ...groupMobileActivity(
        visible,
        now,
        snoozed,
        workFacts,
        resolution,
        pins,
      ).map((group) => (windowed ? windowShelf(group, now, settledAt) : group)),
      ...(includeDismissed && dismissed.length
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
      visible,
      now,
      snoozed,
      pins,
      workFacts,
      dismissed,
      resolution,
      includeDismissed,
      windowed,
      settledAt,
    ],
  );
  return { groups, rowFacts };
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

/** Counts visible Inbox work that needs attention, including pinned work. */
export function useInboxNeedsYouCount(
  items: HomeWorkItem[],
  now: number,
  workFacts?: WorkFactsById,
): number {
  // The same facts the inbox reads: without them this count's dismissal read
  // would see an engine-opened turn as waking a row, and restore it.
  const { groups } = useInboxGroups(items, now, workFacts);
  return groups.reduce(
    (count, group) =>
      group.id === 'needsYou' || group.id === 'pinned'
        ? count +
          workAttentionCount(group.items, now, group.childrenById, workFacts)
        : count,
    0,
  );
}

/**
 * How many rows the inbox shows as Running: its own scope filter, then its
 * own groups (held lifecycles included), so the toggle's "N working" badge
 * is a count of exactly the rows that say Running. Not the dock's open chat
 * tabs, which miss chats running elsewhere and, after a reload, every chat
 * whose local state has not caught up yet.
 */
export function useInboxWorkingCount(
  items: HomeWorkItem[],
  now: number,
  workFacts?: WorkFactsById,
): number {
  const scope = useInboxScope(items, now, workFacts);
  const { groups } = useInboxGroups(scope.items, now, workFacts);
  const working = new Set<string>();
  for (const group of groups) {
    for (const root of group.items) {
      for (const item of [root, ...(group.childrenById?.get(root.id) ?? [])]) {
        if (
          item.kind !== 'task' &&
          workStatus(item, now, workFacts?.get(item.id)).lane === 'running'
        )
          working.add(
            item.kind === 'remote-session'
              ? item.id
              : (item.conversationId ?? item.id),
          );
      }
    }
  }
  return working.size;
}
