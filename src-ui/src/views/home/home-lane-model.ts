import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import {
  compareTaskRecency,
  type HomeWorkItem,
  isTerminalLifecycle,
} from './home-view-model';
import type { WorkFactsById } from './work-facts';
import {
  hasUnseenDelegationResult,
  type LiveLaneId,
  workStatus,
} from './work-status';

export type { LiveLaneId };

/**
 * Position-stable live lanes + snooze/linger model for the Home work list
 * (archive#1099). Every function here is pure and `now`-injected so the
 * invariants are testable without faking timers; the stateful glue (refs,
 * localStorage, a re-render tick) lives in `useHomeWorkLanes.ts`.
 *
 * Design reference (issue archive#1099, competitor analysis): the live lanes
 * never reorder on activity — rows hold position from entry until a
 * lifecycle transition (settle/snooze, or Running -> Idle) moves them out of
 * the lane; new items enter at the top.
 */

/**
 * How long finished work stays in "Just finished" on time alone (#4266).
 *
 * Finished work is in "Just finished" while it finished less than this long
 * ago, OR while it finished after the person last viewed it
 * (`partitionHomeWorkItems`). THE one window (archive#3227 A6): desktop Home
 * lanes, the Sessions lanes and the mobile activity groups all classify
 * through `partitionHomeWorkItems`, so this constant is its only home.
 */
export const TERMINAL_LINGER_MS = 15 * 60 * 1000;

/**
 * When the work finished: the server's recorded terminal time, else its
 * last activity (`updatedAt`) — for terminal work that is when it stopped,
 * and it can only err towards finishing later.
 */
export function finishedAtOf(
  item: Pick<HomeWorkItem, 'terminalAt' | 'updatedAt'>,
): number {
  return item.terminalAt ?? item.updatedAt;
}

/** How long a "woke from snooze" pill stays visible after a snooze lapses. */
export const WOKE_PILL_WINDOW_MS = 15 * 60 * 1000;

export { isTerminalLifecycle };

/**
 * The three live lanes, named by what is actually happening (the owner's
 * "'Active' feels incorrect when there's no activity"). Before this split
 * every unfinished row sat under one "Active now" heading, so an idle
 * `Ready` session read as active — a label nothing computed.
 *
 * - `needsYou`: `Needs attention` — an approval, question, review or block
 *   that YOU can discharge (the fold is already gated on answerability), or
 *   an offline-queued send (`chat.status === 'queued'`) waiting on the
 *   connection.
 * - `running`: `Running` — a turn or reported child work is in flight.
 * - `idle`: everything else that is live — `Ready`/`Recent`/`Current` (no
 *   turn in flight, nothing asked, not finished) and `Unanswerable`. The
 *   last is here, not in Needs you, because nothing on this Station can act
 *   on it (archive#1783), and not in a finished lane because it did not
 *   finish; its own "Can't answer here" chip and basis notice say why it is
 *   quiet. Idle is the only word all four share without claiming more: it
 *   is not "your turn", because an idle session may simply be done from
 *   your point of view, and the fold cannot tell.
 */
/** The live lanes' words — one set for Home, Sessions and the inbox. */
/*
 * Which lane an item sits in is the status ladder's answer (`workStatus` in
 * `work-status.ts`, #3042), never a second reading of `lifecycleLabel` here:
 * the row's status line and its lane come from one call.
 */
export const LIVE_LANE_LABELS: Record<LiveLaneId, string> = {
  needsYou: WORK_STATUS_WORDS.needsYou,
  running: WORK_STATUS_WORDS.working,
  idle: WORK_STATUS_WORDS.idle,
};

/**
 * A `HomeWorkItem` with a logical identity that survives the two known
 * `id`-changing promotions on the default path (archive#1099):
 *
 * (a) `useActiveChatSessionMessaging.ts`'s `assignConversationId` flips a
 *     chat's `id` from its local session key to the server-assigned
 *     conversationId on the first message.
 * (b) `mergeHomeWorkItems` drops a chat/orchestration item and replaces it
 *     with a differently-keyed task item once a durable Task's `sessionId`
 *     correlates to the same underlying session.
 *
 * Both transitions still share at least one of `id`/`chatSessionId`/
 * `taskSessionId`/`orchestrationThreadId` with the item's prior appearance —
 * `chatSessionId` survives (a) unconditionally (it is the chat store's own
 * key, never reassigned); in (b) the new task item's `taskSessionId` equals
 * whichever key `isPersistedTaskCorrelation` just matched on, which is
 * exactly the prior item's `id` or `chatSessionId`. `withStableIds` aliases
 * every one of an item's identity keys onto the first-seen canonical id, so
 * ordering/list keys stay anchored across both promotions without needing
 * to know in advance which one occurred.
 *
 * Not persisted: the alias map (like `orderRef`) lives only in
 * `useHomeWorkLanes`'s in-memory refs, so a reload rebuilds live-lane
 * position from recency, same as a brand-new session. scope is status
 * churn within a session, not surviving a reload.
 */
export interface HomeLaneItem extends HomeWorkItem {
  readonly stableId: string;
}

function identityKeysFor(item: HomeWorkItem): string[] {
  const keys = [item.id];
  if (item.chatSessionId) keys.push(item.chatSessionId);
  if (item.taskSessionId) keys.push(item.taskSessionId);
  if (item.orchestrationThreadId) keys.push(item.orchestrationThreadId);
  return keys;
}

/**
 * Resolves each item's stable logical identity against `aliasMap`, which is
 * mutated in place — an accumulator the caller (`useHomeWorkLanes`) holds
 * across renders, the same ref-cache pattern as `orderRef`.
 * Also prunes aliases for canonical ids no longer reachable from any item in
 * this call, so the map cannot grow without bound as chats/sessions/tasks
 * come and go.
 */
export function withStableIds(
  items: readonly HomeWorkItem[],
  aliasMap: Map<string, string>,
): HomeLaneItem[] {
  const result: HomeLaneItem[] = [];
  const seenCanonicals = new Set<string>();

  for (const item of items) {
    const keys = identityKeysFor(item);
    let canonical: string | undefined;
    for (const key of keys) {
      const existing = aliasMap.get(key);
      if (existing !== undefined) {
        canonical = existing;
        break;
      }
    }
    if (canonical === undefined) canonical = item.id;
    for (const key of keys) aliasMap.set(key, canonical);
    seenCanonicals.add(canonical);
    result.push({ ...item, stableId: canonical });
  }

  for (const [key, canonical] of [...aliasMap]) {
    if (!seenCanonicals.has(canonical)) aliasMap.delete(key);
  }

  return result;
}

/**
 * Generic over the item type (defaulting to `HomeLaneItem`) because the
 * partition only reads `id`/`lifecycleLabel`/`terminalAt`/`updatedAt`/
 * `acknowledgedAt` — the mobile activity groups (archive#3227 A6) hand it
 * bare `HomeWorkItem`s and must get the SAME object references back, while
 * desktop callers keep their `stableId`-carrying lane items.
 */
interface LaneInputs<T extends HomeWorkItem = HomeLaneItem> {
  items: readonly T[];
  now: number;
  /** item id -> epoch ms at which a live snooze lapses. */
  snoozedUntil: ReadonlyMap<string, number>;
  workFacts?: WorkFactsById;
  /** Explicit personal resolution, when the Open/Settled preview is enabled. */
  resolution?: ReadonlySet<string>;
  shouldFoldMember?: (member: T, root: T) => boolean;
}

interface LanePartition<T extends HomeWorkItem = HomeLaneItem> {
  /** Live lanes — see `workStatus`. Always present, possibly empty. */
  childrenById: ReadonlyMap<string, readonly T[]>;
  needsYou: T[];
  running: T[];
  idle: T[];
  external?: T[];
  /**
   * #2310: sessions nothing has been sent to (`lifecycleLabel === 'Draft'`,
   * the server's lineage-aware fold). Not a live lane — nothing is running,
   * asking or waiting — and not a finished lane either, because nothing finished. Present
   * only when non-empty, like `external`; every consumer renders it, so a
   * draft stays findable, openable and closable.
   */
  drafts?: T[];
  recentlyFinished: T[];
  snoozed: T[];
  settled: T[];
}

export function partitionHomeWorkItems<T extends HomeWorkItem>({
  items,
  now,
  snoozedUntil,
  workFacts,
  resolution,
  shouldFoldMember,
}: LaneInputs<T>): LanePartition<T> {
  const live: Record<LiveLaneId, T[]> = {
    needsYou: [],
    running: [],
    idle: [],
  };
  const external: T[] = [];
  const drafts: T[] = [];
  const recentlyFinished: T[] = [];
  const snoozed: T[] = [];
  const settled: T[] = [];

  for (const item of items) {
    // A live snooze wins over every other classification, matching the
    // mobile inbox's rule (mobile-activity-groups.ts) — snoozing something
    // still running is the entire point of the verb. Deliberately keyed by
    // the raw `item.id`, not `stableId` — snooze keying is
    // out of scope for the identity-alias fix above (a smaller, disclosed
    // residual risk: an item snoozed/lingering right as its id promotes
    // could momentarily lose that state under its new id).
    const wakeAt = snoozedUntil.get(item.id);
    if (wakeAt !== undefined && wakeAt > now) {
      snoozed.push(item);
      continue;
    }
    const facts = workFacts?.get(item.id);
    const { lane } = workStatus(item, now, facts);
    if (lane === 'external') {
      external.push(item);
      continue;
    }
    if (lane === 'drafts') {
      drafts.push(item);
      continue;
    }
    if (resolution && lane !== 'needsYou' && lane !== 'running') {
      const resolved =
        item.kind === 'task'
          ? lane === 'finished'
          : workFacts?.get(item.id)?.hostDetails !== false &&
            resolution.has(item.conversationId ?? item.id);
      (resolved ? settled : live.idle).push(item);
      continue;
    }
    if (lane === 'finished') {
      // #4266: Just finished while it finished in the last
      // `TERMINAL_LINGER_MS`, or after the person last viewed it, and until
      // they view it again. The last view is per person, not per device
      // (`conversationAcknowledgementKey` on the server).
      //
      // A ready delegation can carry an explicit unread result before the
      // person has ever opened it. Otherwise, with no view on record, only
      // the time rule applies. Absence is ambiguous — history from before views were recorded, a thread an
      // automation started that nobody watches, an entry trimmed from the
      // bounded store — and treating it as "never viewed" would park the
      // whole finished history here, which is the defect this replaced. A
      // thread the person started or watched has a view on record: the open
      // chat pane records one while it is visible (`useAcknowledgeVisibleConversation`).
      const finishedAt = finishedAtOf(item);
      const unseen =
        hasUnseenDelegationResult(item, facts) ||
        (item.acknowledgedAt !== undefined && item.acknowledgedAt < finishedAt);
      (now - finishedAt < TERMINAL_LINGER_MS || unseen
        ? recentlyFinished
        : settled
      ).push(item);
      continue;
    }
    live[lane].push(item);
  }

  const lanes = [
    live.needsYou,
    live.running,
    live.idle,
    drafts,
    recentlyFinished,
    snoozed,
    settled,
    external,
  ];
  const snoozedIds = new Set(snoozed.map((item) => item.id));
  const family = new Map<string, T>();
  const byId = new Map(items.map((item) => [item.id, item]));
  const childrenById = new Map<string, T[]>();
  for (const item of items) {
    let rootId = item.id;
    const visited = new Set<string>();
    while (workFacts?.get(rootId)?.runRootId && !visited.has(rootId)) {
      visited.add(rootId);
      rootId = workFacts.get(rootId)!.runRootId!;
    }
    const root = byId.get(rootId);
    if (!root || visited.has(rootId) || root === item) continue;
    if (shouldFoldMember && !shouldFoldMember(item, root)) continue;
    // A snoozed member keeps its own shelf and wake control. In particular,
    // snoozing a parent must never conceal an unsnoozed child's approval.
    if (snoozedIds.has(item.id) || snoozedIds.has(rootId)) continue;
    family.set(item.id, root);
    family.set(rootId, root);
    const children = childrenById.get(rootId) ?? [];
    children.push(item);
    childrenById.set(rootId, children);
  }
  // Lanes are in priority order. The first member encountered reserves the
  // family's position, including when a child is more urgent than its root.
  if (family.size) {
    const placed = new Set<string>();
    for (const lane of lanes) {
      let write = 0;
      for (const item of lane) {
        const root = family.get(item.id);
        if (root) {
          if (placed.has(root.id)) continue;
          placed.add(root.id);
        }
        lane[write++] = root ?? item;
      }
      lane.length = write;
    }
  }
  return {
    childrenById,
    needsYou: live.needsYou,
    running: live.running,
    idle: live.idle,
    recentlyFinished,
    snoozed,
    settled,
    ...(external.length ? { external } : {}),
    ...(drafts.length ? { drafts } : {}),
  };
}

/**
 * ordering invariant: status churn never reorders the live lanes.
 *
 * Computed over the UNION of the live lanes (needsYou/running/idle) and then
 * filtered per lane, so a row keeps its relative position among its lane
 * peers. Moving between live lanes (Running -> Idle when a turn ends) is a
 * lifecycle transition, which archive#1099 always allowed to move a row.
 *
 * `previousOrder` is the caller's last committed order (a list of
 * `HomeLaneItem.stableId` — NOT `HomeWorkItem.id`; the raw `id` can change
 * out from under a still-visible row, see `withStableIds` above). Stable ids
 * still present in `activeItems` keep their prior relative position exactly
 * recomputing this every render on the same set of stable ids is a no-op
 * regardless of how many times a row's `lifecycleLabel`, `updatedAt`, or
 * even its raw `id` changed in between. A stable id not in `previousOrder`
 * enters by what the page knows of it. One it has shown before (`seen`: woken,
 * reopened, resumed) goes to the top. One it has not takes its place by
 * recency (`compareTaskRecency`): Home's reads answer in any order, and older
 * work that loads last must not land above a chat that is waiting.
 */
export function computeStableActiveOrder(
  previousOrder: readonly string[],
  activeItems: readonly HomeLaneItem[],
  seen: ReadonlySet<string> = new Set(),
): string[] {
  const byStableId = new Map(activeItems.map((item) => [item.stableId, item]));
  const order = previousOrder.flatMap((id) => byStableId.get(id) ?? []);
  const kept = new Set(order);
  const incoming = activeItems
    .filter((item) => !kept.has(item))
    .sort((a, b) => compareTaskRecency(b, a));
  for (const item of incoming) {
    const at = seen.has(item.stableId)
      ? 0
      : order.findIndex((one) => compareTaskRecency(item, one) < 0);
    order.splice(at < 0 ? order.length : at, 0, item);
  }
  return order.map(({ stableId }) => stableId);
}

export function orderItemsByKeys(
  items: readonly HomeLaneItem[],
  order: readonly string[],
): HomeLaneItem[] {
  const byStableId = new Map(items.map((item) => [item.stableId, item]));
  const ordered: HomeLaneItem[] = [];
  for (const id of order) {
    const item = byStableId.get(id);
    if (item) ordered.push(item);
  }
  return ordered;
}

/** Collapsed snoozed shelf, sorted by wake time (soonest first). */
export function sortSnoozedShelf(
  items: readonly HomeLaneItem[],
  snoozedUntil: ReadonlyMap<string, number>,
): HomeLaneItem[] {
  return [...items].sort(
    (left, right) =>
      (snoozedUntil.get(left.id) ?? Number.POSITIVE_INFINITY) -
      (snoozedUntil.get(right.id) ?? Number.POSITIVE_INFINITY),
  );
}

/** Paginated settled tail, sorted by when work ended (most recent first). */
export function sortSettledTail<T extends HomeWorkItem>(
  items: readonly T[],
): T[] {
  return [...items].sort(
    (left, right) => finishedAtOf(right) - finishedAtOf(left),
  );
}

/** Short relative label for a future wake time ("in 12m", "in 3h", "in 2d"). */
export function formatWakeTime(wakeAt: number, now: number): string {
  const diffMs = Math.max(0, wakeAt - now);
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  const days = Math.round(hours / 24);
  return `in ${days}d`;
}

/** One line of a lane: a row, or the Tasks that read the same on a row. */
export interface LaneRowFold<T> {
  /** Stable across membership changes: the fold's key, else the row's id. */
  key: string;
  items: T[];
}

/**
 * Folds the Tasks in one lane that a row cannot tell apart: the same title,
 * Project, agent and status word. A rule that starts a Task per event names
 * every one of them alike, so eight of them were eight identical rows. They
 * are still separate Tasks: the fold only groups them, at the first one's
 * place, and the host lists them with a fact that differs (when each was
 * created).
 *
 * `keepOwnRow` holds a Task out of every fold (`foldWaitingTasks`).
 */
export function foldRepeatedTasks<T extends HomeWorkItem>(
  items: readonly T[],
  keepOwnRow: (item: T) => boolean = () => false,
): LaneRowFold<T>[] {
  const folds: LaneRowFold<T>[] = [];
  const byKey = new Map<string, LaneRowFold<T>>();
  for (const item of items) {
    if (item.kind !== 'task' || keepOwnRow(item)) {
      folds.push({ key: item.id, items: [item] });
      continue;
    }
    const key = `repeated:${JSON.stringify([
      item.title,
      item.projectSlug ?? item.projectLabel,
      item.agentLabel,
      item.kindLabel,
    ])}`;
    const fold = byKey.get(key);
    if (fold) fold.items.push(item);
    else {
      const created = { key, items: [item] };
      byKey.set(key, created);
      folds.push(created);
    }
  }
  // A Task alone is a row like any other, under its own id.
  for (const fold of folds) {
    if (fold.items.length === 1) fold.key = fold.items[0].id;
  }
  return folds;
}

/**
 * The lines of "Needs you". A Task whose own work chat needs the person keeps
 * its line: a fold is shut until opened, and a request is never behind one.
 */
export function foldWaitingTasks<T extends HomeWorkItem>(
  items: readonly T[],
  childrenById: ReadonlyMap<string, readonly HomeWorkItem[]>,
  now: number,
): LaneRowFold<T>[] {
  return foldRepeatedTasks(items, (task) =>
    Boolean(
      childrenById
        .get(task.id)
        ?.some((member) => workStatus(member, now).lane === 'needsYou'),
    ),
  );
}

/** Count actionable members, not only folded roots. */
export function workAttentionCount(
  items: readonly HomeWorkItem[],
  now: number,
  childrenById?: ReadonlyMap<string, readonly HomeWorkItem[]>,
  workFacts?: WorkFactsById,
): number {
  return items.reduce(
    (count, item) =>
      count +
      [item, ...(childrenById?.get(item.id) ?? [])].filter(
        (member) =>
          workStatus(member, now, workFacts?.get(member.id)).lane ===
          'needsYou',
      ).length,
    0,
  );
}
