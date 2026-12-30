import type { SnoozeMap } from '../../utils/activity-snooze-store';
import type { readInboxPins } from '../../utils/inbox-pin-store';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import {
  type LiveLaneId,
  partitionHomeWorkItems,
  TERMINAL_LINGER_MS,
} from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { workStatus } from '../../views/home/work-status';

export type MobileActivityGroupId =
  | 'pinned'
  | 'open'
  | 'external'
  | LiveLaneId
  | 'settled'
  | 'snoozed'
  | 'earlier'
  | 'dismissed'
  /** Rows whose state nobody knows yet (`useLastKnownStates`). */
  | 'unsorted';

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
  /** Until when each row is put off, on the snoozed shelf. */
  until?: ReadonlyMap<string, number>;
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

  // Without settlement this shelf is for what nobody has begun: drafts, and
  // Tasks without a run. What did run and only rests now, a chat that was
  // resumed or can only be read here, stands with the finished work by its age.
  const rested = resolution
    ? []
    : partition.idle.filter(
        (item) => item.kind !== 'task' || Boolean(item.taskSessionId),
      );
  const restedIds = new Set(rested.map((item) => item.id));
  const openIds = new Set(
    [...partition.idle, ...(partition.drafts ?? [])]
      .map((item) => item.id)
      .filter((id) => !restedIds.has(id)),
  );
  // A blocked Task that asks nothing has not finished, however lately it
  // stopped. One that is up for review has: its agent is done.
  const justRested = (item: HomeWorkItem) =>
    workStatus(item, now, workFacts?.get(item.id)).rung !== 'blocked' &&
    now - item.updatedAt < TERMINAL_LINGER_MS;
  const withRested = (finished: HomeWorkItem[], more: HomeWorkItem[]) =>
    more.length
      ? [...finished, ...more].sort((a, b) => b.updatedAt - a.updatedAt)
      : finished;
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
      label: resolution ? 'Open' : 'Not started',
      items: items.filter((item) => openIds.has(item.id)),
    },
    ...(!resolution
      ? [
          {
            id: 'settled' as const,
            label: 'Just finished',
            items: withRested(
              partition.recentlyFinished,
              rested.filter(justRested),
            ),
          },
        ]
      : []),
    {
      id: 'snoozed',
      label: 'Snoozed',
      items: partition.snoozed,
      until: new Map(Object.entries(snoozed)),
    },
    { id: 'external', label: 'Third-party', items: partition.external ?? [] },
    {
      id: resolution ? 'settled' : 'earlier',
      // Nothing on the earlier shelf is settled unless settlement is on.
      label: resolution ? 'Settled' : 'Earlier',
      items: withRested(
        partition.settled,
        rested.filter((item) => !justRested(item)),
      ),
    },
  ];
  const pinned: HomeWorkItem[] = [];
  // A pinned chat that asks something stands with everything else that waits
  // for the person, and is back under Pinned once it is answered.
  const asks = (item: HomeWorkItem) =>
    [item, ...(partition.childrenById.get(item.id) ?? [])].some(
      ({ id }) => (workFacts?.get(id)?.openRequests ?? 0) > 0,
    );
  for (const group of groups) {
    if (group.id === 'snoozed' || (resolution && group.id === 'settled'))
      continue;
    group.items = group.items.filter((item) => {
      if (pinnedAt(item) === undefined) return true;
      if (group.id === 'needsYou' && asks(item)) return true;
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

/** The groups that follow Just finished in the order above. */
const AFTER_JUST_FINISHED: ReadonlySet<MobileActivityGroupId> = new Set([
  'snoozed',
  'external',
  'earlier',
]);

/**
 * The groups with the open chat's row where the person last saw it. Reading a
 * finished chat, or fifteen minutes passing, would move its row from Just
 * finished to Earlier under their eyes; it may move once another chat is open.
 * `finished` holds the rows this list last showed as just finished, and is
 * brought up to date here.
 */
export function keepOpenRowInPlace(
  groups: MobileActivityGroup[],
  finished: Set<string>,
  holdsOpen: (group: MobileActivityGroup, item: HomeWorkItem) => boolean,
): MobileActivityGroup[] {
  const earlier = groups.find((group) => group.id === 'earlier');
  const kept = earlier?.items.find(
    (item) => finished.has(item.id) && holdsOpen(earlier, item),
  );
  let result = groups;
  if (earlier && kept) {
    const shelf = groups.find((group) => group.id === 'settled') ?? {
      ...earlier,
      id: 'settled' as const,
      label: 'Just finished',
      items: [],
    };
    const at = shelf.items.findIndex((item) => item.updatedAt < kept.updatedAt);
    const items = [...shelf.items];
    items.splice(at < 0 ? items.length : at, 0, kept);
    // Both groups stay where they stand: without a saved order the headings
    // follow this one. A filter can have left Just finished out.
    const place = groups.includes(shelf)
      ? groups.indexOf(shelf)
      : groups.findIndex((group) => AFTER_JUST_FINISHED.has(group.id));
    result = groups.map((group) =>
      group === earlier
        ? { ...earlier, items: earlier.items.filter((item) => item !== kept) }
        : group,
    );
    result.splice(place, groups.includes(shelf) ? 1 : 0, { ...shelf, items });
  }
  // A row a filter or search takes away for a moment keeps its place.
  for (const group of result)
    for (const item of group.items)
      if (group.id === 'settled') finished.add(item.id);
      else finished.delete(item.id);
  return result;
}
