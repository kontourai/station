import { useLayoutEffect, useMemo, useRef } from 'react';
import { useListedChats } from '../../components/chat-dock/listed-chats';
import { useWorkDone } from '../../components/chat-dock/useWorkDone';
import {
  useChangeWorkSnooze,
  useWorkSnoozes,
} from '../../components/chat-dock/useWorkSnoozes';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { migrateSnoozeKeys } from '../../utils/activity-snooze-store';
import { workItemPromotions } from '../../utils/work-item-promotion';
import {
  computeStableActiveOrder,
  type HomeLaneItem,
  orderItemsByKeys,
  partitionHomeWorkItems,
  sortSettledTail,
  sortSnoozedShelf,
  WOKE_PILL_WINDOW_MS,
  withStableIds,
} from './home-lane-model';
import type { HomeWorkItem } from './home-view-model';
import type { WorkFactsById } from './work-facts';

export interface HomeWorkLanes {
  childrenById: ReadonlyMap<string, readonly HomeLaneItem[]>;
  /** Live lanes (`workStatus`), each in position-stable order. */
  needsYou: HomeLaneItem[];
  running: HomeLaneItem[];
  idle: HomeLaneItem[];
  external?: HomeLaneItem[];
  /** #2310: never-prompted sessions — see `partitionHomeWorkItems`. */
  drafts?: HomeLaneItem[];
  recentlyFinished: HomeLaneItem[];
  snoozed: HomeLaneItem[];
  settled: HomeLaneItem[];
  /**
   * Chats the person marked done, out of the lanes above until they are
   * reopened. One that is running or needs the person stays in its lane.
   * Present only when non-empty, like `drafts`.
   */
  done?: HomeLaneItem[];
  /**
   * Chats asked in a channel or a Task, which are in no lane
   * (`useListedChats`). Present only when non-empty.
   */
  askedElsewhere?: HomeWorkItem[];
  snoozedUntil: ReadonlyMap<string, number>;
  now: number;
  isWoken: (id: string) => boolean;
  snooze: (id: string, wakeAt: number) => void;
  wake: (id: string) => void;
}

/**
 * Derives the Home lanes (needs you / running / idle / finished / snoozed /
 * settled) plus a position-stable order for the live lanes.
 *
 * `identityAliasRef`, `orderRef`, and `wokeAtRef` are
 * mutated during render rather than via `setState`. That is safe here
 * specifically because each update is a pure, idempotent function of this
 * render's `items`/`now`: with the same inputs it always converges to the
 * same final ref state, so React StrictMode's double-invocation of the
 * render body cannot leave the refs in a divergent state (the second pass is
 * either a no-op or repeats the first pass's assignment). This is the same
 * class of exception React's own docs carve out for ref-cached derivations,
 * not a general license to write refs during render. It also does not, by
 * itself, extend to React's concurrent-rendering features — a render that
 * mutates these refs and is then interrupted/discarded (time-slicing,
 * `useTransition`, offscreen prerendering) still leaves the mutation applied
 * even though that render never committed; StrictMode's synchronous
 * double-invocation is the only concurrency shape this argument covers.
 */
export function useHomeWorkLanes(
  items: HomeWorkItem[],
  workFacts?: WorkFactsById,
): HomeWorkLanes {
  // Lane windows re-derive on the shared coarse clock, so terminal linger /
  // snooze wake / pill expiry progress without another prop change forcing
  // it — and every Home surface ages on the same tick.
  const { namespace } = useAuthorityPersistence();
  const now = useCoarseNow();
  const snoozeMap = useWorkSnoozes(items, now, workFacts);
  const listed = useListedChats(items, now, workFacts);
  const askedElsewhere = useMemo(() => {
    const inList = new Set(listed);
    return items.filter((item) => !inList.has(item));
  }, [items, listed]);
  const isDone = useWorkDone(workFacts);
  const changeSnooze = useChangeWorkSnooze();
  const update = (id: string, until: number | null) => {
    const item = items.find((item) => item.id === id);
    if (item) changeSnooze(item, until, workFacts?.get(id));
  };
  useLayoutEffect(() => {
    const pairs = workItemPromotions(items, workFacts);
    migrateSnoozeKeys(pairs, now, namespace);
  }, [items, workFacts, now, namespace]);
  const identityAliasRef = useRef(new Map<string, string>());
  const orderRef = useRef<string[]>([]);
  const wokeAtRef = useRef(new Map<string, number>());
  const prevSnoozedIdsRef = useRef(new Set<string>());
  /** Ids an explicit `wake` call is about to remove from the snoozed lane.
   * The render-time diff below cannot otherwise tell that transition apart
   * from a natural TTL lapse (both just look like "left the snoozed set"),
   * and an explicit wake should dismiss silently rather than show a pill. */
  const explicitWakeRef = useRef(new Set<string>());

  const snoozedUntil = useMemo(
    () => new Map(Object.entries(snoozeMap)),
    [snoozeMap],
  );

  // Resolve each item's stable identity BEFORE anything else keys off it —
  // `laneItems[i].id` may differ from `items[i].id` in a future render even
  // for "the same" row (conversationId promotion, task correlation forming);
  // `.stableId` is what stays constant.
  // Rows held before this render: one that returns is not a late load.
  const seen = new Set(identityAliasRef.current.values());
  const laneItems = withStableIds(listed, identityAliasRef.current);
  const presentIds = new Set(laneItems.map((item) => item.id));

  const partition = partitionHomeWorkItems({
    items: laneItems,
    workFacts,
    now,
    snoozedUntil,
  });

  const done: HomeLaneItem[] = [];
  for (const lane of [
    'idle',
    'recentlyFinished',
    'settled',
    'external',
  ] as const) {
    const items = partition[lane] ?? [];
    const marked = items.filter(isDone);
    if (marked.length) {
      done.push(...marked);
      partition[lane] = items.filter((item) => !isDone(item));
    }
  }

  // "Woke from snooze" pill: any id that was in the snoozed lane last time
  // this hook ran and is not this time (natural lapse or an explicit
  // `wake`) gets a pill for WOKE_PILL_WINDOW_MS.
  const currentSnoozedIds = new Set(partition.snoozed.map((item) => item.id));
  for (const id of prevSnoozedIdsRef.current) {
    if (!currentSnoozedIds.has(id) && presentIds.has(id)) {
      if (explicitWakeRef.current.has(id)) {
        explicitWakeRef.current.delete(id);
      } else {
        wokeAtRef.current.set(id, now);
      }
    }
  }
  prevSnoozedIdsRef.current = currentSnoozedIds;
  for (const [id, wokeAt] of [...wokeAtRef.current]) {
    if (now - wokeAt > WOKE_PILL_WINDOW_MS || !presentIds.has(id)) {
      wokeAtRef.current.delete(id);
    }
  }

  // One order over the union of the live lanes, then filtered per lane: a
  // row keeps its place among its lane peers across status churn, and a
  // Running -> Idle transition does not re-enter it as "new" at the top.
  orderRef.current = computeStableActiveOrder(
    orderRef.current,
    [...partition.needsYou, ...partition.running, ...partition.idle],
    seen,
  );
  const needsYou = orderItemsByKeys(partition.needsYou, orderRef.current);
  const running = orderItemsByKeys(partition.running, orderRef.current);
  const idle = orderItemsByKeys(partition.idle, orderRef.current);
  const recentlyFinished = sortSettledTail(partition.recentlyFinished);
  const snoozed = sortSnoozedShelf(partition.snoozed, snoozedUntil);
  const settled = sortSettledTail(partition.settled);

  return {
    childrenById: partition.childrenById,
    external: partition.external,
    drafts: partition.drafts,
    needsYou,
    running,
    idle,
    recentlyFinished,
    snoozed,
    settled,
    ...(done.length ? { done: sortSettledTail(done) } : {}),
    ...(askedElsewhere.length ? { askedElsewhere } : {}),
    snoozedUntil,
    now,
    isWoken: (id: string) => wokeAtRef.current.has(id),
    snooze: (id: string, wakeAt: number) => {
      update(id, wakeAt);
    },
    wake: (id: string) => {
      // An explicit wake dismisses silently rather than showing "woke from
      // snooze" for something the user just un-snoozed themselves.
      wokeAtRef.current.delete(id);
      explicitWakeRef.current.add(id);
      update(id, null);
    },
  };
}
