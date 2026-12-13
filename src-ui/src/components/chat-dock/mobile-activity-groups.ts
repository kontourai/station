import type { SnoozeMap } from '../../utils/activity-snooze-store';
import type { readInboxPins } from '../../utils/inbox-pin-store';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import {
  type LiveLaneId,
  partitionHomeWorkItems,
} from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';

export type MobileActivityGroupId =
  | 'pinned'
  | 'open'
  | 'external'
  | LiveLaneId
  | 'settled'
  | 'snoozed'
  | 'earlier'
  | 'dismissed';

export interface MobileActivityGroup {
  id: MobileActivityGroupId;
  label: string;
  items: HomeWorkItem[];
  /**
   * Rows past the shelf's recency window (`INBOX_SHELF_WINDOW_MS`), shown
   * behind a "Show older" row. Search leaves every row in `items`.
   */
  older?: HomeWorkItem[];
  childrenById?: ReadonlyMap<string, readonly HomeWorkItem[]>;
}

/** Inbox shelves reuse the shared status partition; drafts stay with open work. */
export function groupMobileActivity(
  items: HomeWorkItem[],
  now: number,
  snoozed: SnoozeMap = {},
  workFacts?: WorkFactsById,
  resolution?: ReadonlySet<string>,
  pins: ReturnType<typeof readInboxPins> = {},
): MobileActivityGroup[] {
  const pinnedAt = (item: HomeWorkItem) => {
    const key = item.environmentId
      ? JSON.stringify([item.environmentId, item.id])
      : item.id;
    return Object.hasOwn(pins, key) ? pins[key].pinnedAt : undefined;
  };
  const partition = partitionHomeWorkItems({
    items,
    now,
    workFacts,
    resolution,
    shouldFoldMember: (member, root) =>
      pinnedAt(member) === undefined || pinnedAt(root) !== undefined,
    snoozedUntil: new Map(Object.entries(snoozed)),
  });

  const openIds = new Set(
    [...partition.idle, ...(partition.drafts ?? [])].map((item) => item.id),
  );
  const groups: MobileActivityGroup[] = [
    {
      id: 'needsYou',
      label: WORK_STATUS_WORDS.needsYou,
      items: partition.needsYou,
    },
    {
      id: 'running',
      label: WORK_STATUS_WORDS.working,
      items: partition.running,
    },
    {
      id: resolution ? 'open' : 'idle',
      label: WORK_STATUS_WORDS.idle,
      items: items.filter((item) => openIds.has(item.id)),
    },
    ...(!resolution
      ? [
          {
            id: 'settled' as const,
            label: 'Just finished',
            items: partition.recentlyFinished,
          },
        ]
      : []),
    { id: 'snoozed', label: 'Snoozed', items: partition.snoozed },
    { id: 'external', label: 'Third-party', items: partition.external ?? [] },
    {
      id: resolution ? 'settled' : 'earlier',
      // Nothing on the earlier shelf is settled unless settlement is on.
      label: resolution ? 'Settled' : 'Earlier',
      items: partition.settled,
    },
  ];
  const pinned: HomeWorkItem[] = [];
  for (const group of groups) {
    if (group.id === 'snoozed' || (resolution && group.id === 'settled'))
      continue;
    group.items = group.items.filter((item) => {
      if (pinnedAt(item) === undefined) return true;
      pinned.push(item);
      return false;
    });
  }
  if (pinned.length) {
    pinned.sort(
      (a, b) =>
        (pinnedAt(b) ?? 0) - (pinnedAt(a) ?? 0) || b.updatedAt - a.updatedAt,
    );
    groups.unshift({ id: 'pinned', label: 'Pinned', items: pinned });
  }
  return groups
    .filter(
      (group) =>
        resolution ||
        !['needsYou', 'running', 'idle', 'external'].includes(group.id) ||
        group.items.length > 0,
    )
    .map((group) => ({
      ...group,
      childrenById: partition.childrenById,
    }));
}
