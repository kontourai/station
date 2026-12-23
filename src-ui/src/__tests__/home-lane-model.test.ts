import { describe, expect, it } from 'vitest';
import { groupMobileActivity } from '../components/chat-dock/mobile-activity-groups';
import { HOME_LIFECYCLE_LABELS } from '../utils/lifecycle-priority';
import {
  computeStableActiveOrder,
  foldRepeatedTasks,
  type HomeLaneItem,
  isTerminalLifecycle,
  orderItemsByKeys,
  partitionHomeWorkItems,
  sortSettledTail,
  sortSnoozedShelf,
  TERMINAL_LINGER_MS,
  withStableIds,
} from '../views/home/home-lane-model';
import type { HomeWorkItem } from '../views/home/home-view-model';

/** Every live-lane member, for assertions that only care "not live". */
function live<T extends HomeWorkItem>(partition: {
  needsYou: T[];
  running: T[];
  idle: T[];
}): T[] {
  return [...partition.needsYou, ...partition.running, ...partition.idle];
}

/** Defaults `stableId` to `id` — these tests exercise ordering/partition
 * behavior, not the identity-alias mechanism itself (see the dedicated
 * `withStableIds` describe block below for that). */
function item(
  over: Partial<HomeWorkItem> & { id: string; stableId?: string },
): HomeLaneItem {
  return {
    kind: 'chat',
    kindLabel: 'Direct chat',
    title: `${over.id} title`,
    projectLabel: 'p',
    agentLabel: 'a',
    modelLabel: 'm',
    updatedAt: 0,
    lifecycleLabel: 'Recent',
    ...over,
    stableId: over.stableId ?? over.id,
  };
}

it('places each family at its first highest-priority member and keeps snoozed children independent', () => {
  const rows = ['a1', 'alone', 'b1', 'a2', 'sleep', 'a', 'b'].map((id) =>
    item({ id, lifecycleLabel: id.length === 1 ? 'Recent' : 'Running' }),
  );
  const workFacts = new Map(
    ['a1', 'a2', 'b1', 'sleep'].map((id) => [
      id,
      { runRootId: id === 'b1' ? 'b' : 'a' },
    ]),
  );
  const grouped = partitionHomeWorkItems({
    items: rows,
    now: 100,
    workFacts,
    snoozedUntil: new Map([['sleep', 200]]),
  });
  expect(grouped.running.map((row) => row.id)).toEqual(['a', 'alone', 'b']);
  expect(grouped.childrenById.get('a')?.map((row) => row.id)).toEqual([
    'a1',
    'a2',
  ]);
  expect(grouped.snoozed.map((row) => row.id)).toEqual(['sleep']);
  expect(grouped.idle).toEqual([]);
});

describe('ready local delegation completion', () => {
  it('shares an unread result across both shelves and returns a read result to open work', () => {
    const now = 24 * 60 * 60 * 1000;
    const result = item({
      id: 'task:unseen-delegation',
      kind: 'orchestration',
      kindLabel: 'Session',
      lifecycleLabel: 'Completed',
      unread: true,
    });
    const running = item({ id: 'active-child', lifecycleLabel: 'Running' });
    const draft = item({ id: 'unsent-draft', lifecycleLabel: 'Draft' });
    const otherCompletion = item({
      id: 'normal-completion',
      lifecycleLabel: 'Completed',
      unread: true,
    });
    const workFacts = new Map([
      [result.id, { resumableDelegationResult: true as const }],
    ]);
    const partition = (entries: HomeWorkItem[]) =>
      partitionHomeWorkItems({
        items: entries,
        now,
        snoozedUntil: new Map(),
        workFacts,
      });
    const grouped = (entries: HomeWorkItem[], label: string) =>
      groupMobileActivity(entries, now, {}, workFacts).find(
        (group) => group.label === label,
      )?.items;
    const items = [result, running, draft, otherCompletion];
    expect(partition(items).recentlyFinished).toEqual([result]);
    expect(grouped(items, 'Just finished')).toEqual([result]);
    expect(partition(items).running).toEqual([running]);
    expect(partition(items).drafts).toEqual([draft]);
    expect(partition(items).settled).toEqual([otherCompletion]);

    const read = { ...result, unread: false };
    expect(partition([read]).idle).toEqual([read]);
    expect(grouped([read], 'Idle')).toEqual([read]);
  });
});

describe('external conversation classification', () => {
  it('does not promote imported history into a live lane even when its persisted lifecycle says Running', () => {
    const external = item({
      id: 'external',
      lifecycleLabel: 'Running',
      updatedAt: 1000,
      controlMode: 'read-only-attached',
    });
    const partition = partitionHomeWorkItems({
      items: [external],
      now: 2000,
      snoozedUntil: new Map(),
    });
    expect(live(partition)).toEqual([]);
    expect(partition.external).toEqual([external]);
    expect(
      groupMobileActivity([external], 2000, {}).find(
        (group) => group.id === 'external',
      )?.items,
    ).toEqual([external]);
  });
});

describe('computeStableActiveOrder (AC1 ordering invariant)', () => {
  it('never reorders the active lane on status churn — only lane entry moves a row', () => {
    const now = 1_000_000;
    const a = item({ id: 'a', lifecycleLabel: 'Running', updatedAt: now });
    const b = item({ id: 'b', lifecycleLabel: 'Ready', updatedAt: now - 1000 });
    const c = item({
      id: 'c',
      lifecycleLabel: 'Needs attention',
      updatedAt: now - 2000,
    });

    // Initial mount: no previous order, so items enter recency-ordered.
    let order = computeStableActiveOrder([], [a, b, c]);
    expect(order).toEqual(['a', 'b', 'c']);

    // Feed a sequence of status flips on the SAME set of ids. None of these
    // transitions leave the active lane (Running/Ready/Needs attention are
    // all still "active"), so the row order must not move even though the
    // recency-based comparator that seeded initial order would reshuffle
    // them if re-applied.
    const flips: HomeLaneItem[][] = [
      [
        { ...a, lifecycleLabel: 'Needs attention', updatedAt: now + 1 },
        { ...b, lifecycleLabel: 'Running', updatedAt: now + 2 },
        { ...c, lifecycleLabel: 'Ready', updatedAt: now + 3 },
      ],
      [
        { ...a, lifecycleLabel: 'Running', updatedAt: now + 10 },
        { ...b, lifecycleLabel: 'Needs attention', updatedAt: now + 11 },
        { ...c, lifecycleLabel: 'Running', updatedAt: now + 12 },
      ],
      [
        { ...a, lifecycleLabel: 'Ready', updatedAt: now + 20 },
        { ...b, lifecycleLabel: 'Ready', updatedAt: now + 21 },
        { ...c, lifecycleLabel: 'Needs attention', updatedAt: now + 999 },
      ],
    ];

    for (const flip of flips) {
      order = computeStableActiveOrder(order, flip);
      expect(order).toEqual(['a', 'b', 'c']);
    }
  });

  it('inserts a genuinely new item at the top, ahead of existing stable rows', () => {
    const now = 1_000_000;
    const a = item({ id: 'a', updatedAt: now - 5000 });
    const b = item({ id: 'b', updatedAt: now - 6000 });
    let order = computeStableActiveOrder([], [a, b]);
    expect(order).toEqual(['a', 'b']);

    const d = item({ id: 'd', updatedAt: now });
    order = computeStableActiveOrder(order, [a, b, d]);
    expect(order).toEqual(['d', 'a', 'b']);

    // A further status flip on all three must still not reorder them.
    order = computeStableActiveOrder(order, [
      { ...a, lifecycleLabel: 'Running', updatedAt: now + 1 },
      { ...b, lifecycleLabel: 'Needs attention', updatedAt: now + 2 },
      { ...d, lifecycleLabel: 'Ready', updatedAt: now + 3 },
    ]);
    expect(order).toEqual(['d', 'a', 'b']);
  });

  it('drops an id that leaves the active lane and never resurrects its slot', () => {
    const now = 1_000_000;
    const a = item({ id: 'a', updatedAt: now });
    const b = item({ id: 'b', updatedAt: now - 1 });
    const c = item({ id: 'c', updatedAt: now - 2 });
    let order = computeStableActiveOrder([], [a, b, c]);
    expect(order).toEqual(['a', 'b', 'c']);

    // b leaves the lane (settled/snoozed elsewhere).
    order = computeStableActiveOrder(order, [a, c]);
    expect(order).toEqual(['a', 'c']);

    // If b later returns (e.g. woke from snooze) it re-enters as new, at top.
    order = computeStableActiveOrder(order, [a, c, b], new Set(['b']));
    expect(order).toEqual(['b', 'a', 'c']);
  });
});

describe('orderItemsByKeys', () => {
  it('realizes a stable id order back into HomeWorkItem rows', () => {
    const a = item({ id: 'a' });
    const b = item({ id: 'b' });
    expect(orderItemsByKeys([b, a], ['a', 'b'])).toEqual([a, b]);
  });
});

describe('isTerminalLifecycle', () => {
  it('treats Completed and Failed as terminal for the linger window', () => {
    expect(isTerminalLifecycle('Completed')).toBe(true);
    expect(isTerminalLifecycle('Failed')).toBe(true);
    expect(isTerminalLifecycle('Needs attention')).toBe(false);
    expect(isTerminalLifecycle('Running')).toBe(false);
    expect(isTerminalLifecycle('Ready')).toBe(false);
    expect(isTerminalLifecycle('Recent')).toBe(false);
    expect(isTerminalLifecycle('Current')).toBe(false);
  });
});

describe('partitionHomeWorkItems (AC3 linger + snooze partition)', () => {
  const now = 1_000_000;

  it('keeps a freshly-terminal item in Recently finished, never a live lane', () => {
    const a = item({ id: 'a', lifecycleLabel: 'Completed', updatedAt: now });
    const partition = partitionHomeWorkItems({
      items: [a],
      now,
      snoozedUntil: new Map(),
    });
    const { recentlyFinished, settled } = partition;
    expect(live(partition)).toEqual([]);
    expect(recentlyFinished).toEqual([a]);
    expect(settled).toEqual([]);
  });

  it('moves a terminal item to the settled tail once T minutes have elapsed', () => {
    const a = item({
      id: 'a',
      lifecycleLabel: 'Completed',
      updatedAt: now,
      terminalAt: now - (TERMINAL_LINGER_MS - 1),
    });
    const justUnder = partitionHomeWorkItems({
      items: [a],
      now,
      snoozedUntil: new Map(),
    });
    expect(live(justUnder)).toEqual([]);
    expect(justUnder.recentlyFinished).toEqual([a]);
    expect(justUnder.settled).toEqual([]);

    // The recorded finish time decides, not later activity (`updatedAt`).
    const finishedEarlier = { ...a, terminalAt: now - TERMINAL_LINGER_MS };
    const atOrOver = partitionHomeWorkItems({
      items: [finishedEarlier],
      now,
      snoozedUntil: new Map(),
    });
    expect(live(atOrOver)).toEqual([]);
    expect(atOrOver.recentlyFinished).toEqual([]);
    expect(atOrOver.settled).toEqual([finishedEarlier]);
  });

  it('treats a failed item as terminal without conflating it with attention work', () => {
    const failed = item({
      id: 'failed',
      lifecycleLabel: 'Failed',
      terminalAt: now,
    });
    const attention = item({
      id: 'attention',
      lifecycleLabel: 'Needs attention',
    });
    const partition = partitionHomeWorkItems({
      items: [failed, attention],
      now,
      snoozedUntil: new Map(),
    });
    expect(partition.recentlyFinished).toEqual([failed]);
    expect(partition.needsYou).toEqual([attention]);
    expect(partition.running).toEqual([]);
    expect(partition.idle).toEqual([]);
  });

  describe('#4266: Just finished = finished in the last 15 minutes, or after the last view, until viewed', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const finishedAt = now - 3 * DAY;
    const finished = (over: Partial<HomeWorkItem> = {}) =>
      item({
        id: 'conversation-1',
        lifecycleLabel: 'Completed',
        // Later bookkeeping moved `updatedAt`; the finish time did not.
        updatedAt: now - 60_000,
        terminalAt: finishedAt,
        conversationUpdatedAt: '2026-08-02T20:00:00.000Z',
        ...over,
      });
    const laneOf = (entry: HomeLaneItem) => {
      const partition = partitionHomeWorkItems({
        items: [entry],
        now,
        snoozedUntil: new Map(),
      });
      if (partition.recentlyFinished.includes(entry)) return 'just finished';
      if (partition.settled.includes(entry)) return 'earlier';
      return 'other';
    };

    it('finished after the last view: Just finished, days later', () => {
      expect(laneOf(finished({ acknowledgedAt: finishedAt - 1 }))).toBe(
        'just finished',
      );
    });

    it('viewed at or after it finished: Earlier', () => {
      expect(laneOf(finished({ acknowledgedAt: finishedAt }))).toBe('earlier');
      expect(laneOf(finished({ acknowledgedAt: finishedAt + DAY }))).toBe(
        'earlier',
      );
    });

    it('no view on record: only the 15-minute rule, so old history does not flood the lane', () => {
      expect(laneOf(finished())).toBe('earlier');
      expect(
        laneOf(finished({ terminalAt: now - (TERMINAL_LINGER_MS - 1) })),
      ).toBe('just finished');
    });

    it('finished within 15 minutes: Just finished even when already viewed', () => {
      const recent = now - 60_000;
      expect(
        laneOf(finished({ terminalAt: recent, acknowledgedAt: recent + 1 })),
      ).toBe('just finished');
    });

    it('without a recorded finish time, falls back to updatedAt', () => {
      expect(
        laneOf(
          finished({
            terminalAt: undefined,
            updatedAt: now - 2 * TERMINAL_LINGER_MS,
          }),
        ),
      ).toBe('earlier');
      expect(
        laneOf(
          finished({
            terminalAt: undefined,
            updatedAt: now - 2 * TERMINAL_LINGER_MS,
            acknowledgedAt: now - 3 * TERMINAL_LINGER_MS,
          }),
        ),
      ).toBe('just finished');
    });
  });

  it('a live snooze wins over every other classification', () => {
    const a = item({ id: 'a', lifecycleLabel: 'Running', updatedAt: now });
    const partition = partitionHomeWorkItems({
      items: [a],
      now,
      snoozedUntil: new Map([['a', now + 1000]]),
    });
    const { snoozed } = partition;
    expect(live(partition)).toEqual([]);
    expect(snoozed).toEqual([a]);
  });

  /**
   * The owner's report: "'Active' feels incorrect when there's no activity".
   * Every lifecycle label is pinned to its lane here as a LITERAL table, not
   * derived from the status ladder (`workStatus`), so collapsing the split back into one live
   * bucket (or moving an idle label under Running) fails a named row.
   */
  it.each([
    ['Needs attention', 'needsYou'],
    ['Running', 'running'],
    ['Ready', 'idle'],
    ['Recent', 'idle'],
    ['Current', 'idle'],
    ['Unanswerable', 'idle'],
    ['Draft', 'drafts'],
    ['Completed', 'recentlyFinished'],
    ['Failed', 'recentlyFinished'],
    ['Stopped', 'recentlyFinished'],
  ] as const)('files lifecycle %s under %s', (lifecycleLabel, lane) => {
    const a = item({ id: 'a', lifecycleLabel, updatedAt: now });
    const partition = partitionHomeWorkItems({
      items: [a],
      now,
      snoozedUntil: new Map(),
    });
    const lanes: Record<string, readonly HomeLaneItem[]> = {
      needsYou: partition.needsYou,
      running: partition.running,
      idle: partition.idle,
      drafts: partition.drafts ?? [],
      recentlyFinished: partition.recentlyFinished,
      snoozed: partition.snoozed,
      settled: partition.settled,
      external: partition.external ?? [],
    };
    const holding = Object.entries(lanes)
      .filter(([, members]) => members.includes(a))
      .map(([name]) => name);
    expect(holding).toEqual([lane]);
  });

  it('the lifecycle table above covers every lifecycle label', () => {
    // A new label must be filed deliberately, not fall into Idle unread.
    expect([...HOME_LIFECYCLE_LABELS].sort()).toEqual(
      [
        'Completed',
        'Current',
        'Draft',
        'Failed',
        'Needs attention',
        'Ready',
        'Recent',
        'Running',
        'Stopped',
        'Unanswerable',
      ].sort(),
    );
  });

  it('a lapsed snooze returns the item to its natural lane', () => {
    const a = item({ id: 'a', lifecycleLabel: 'Running', updatedAt: now });
    const { running, snoozed } = partitionHomeWorkItems({
      items: [a],
      now,
      snoozedUntil: new Map([['a', now - 1]]),
    });
    expect(running).toEqual([a]);
    expect(snoozed).toEqual([]);
  });
});

/**
 * archive#3227 A6: every group label ("Needs you", "Running", "Idle", ...) must mean ONE
 * thing. Desktop Home partitions through `partitionHomeWorkItems`; the mobile
 * switcher/inbox groups through `groupMobileActivity`, which used to carry a
 * private `Running`/`Needs attention` predicate and its own 10-minute window
 * so one device read "Active now 14" on Home and "Active now 1" on the
 * switcher, with the difference filed under "Just finished" having finished
 * nothing. These tests pin the INVARIANT (bucket-for-bucket agreement on a
 * mixed fixture, and one shared linger window), not spot values, so any
 * future re-fork of the predicate or the window fails here.
 */
describe('desktop/mobile lane agreement (station#3227 A6)', () => {
  const now = 10_000_000;
  const HOUR = 60 * 60 * 1000;

  // One of everything: every non-terminal label, terminal work on both sides
  // of the linger window, conversation-backed terminal work in both
  // acknowledgement states, and a live snooze.
  const mixed: HomeWorkItem[] = [
    item({ id: 'running', lifecycleLabel: 'Running', updatedAt: now }),
    item({
      id: 'attention',
      lifecycleLabel: 'Needs attention',
      updatedAt: now,
    }),
    item({ id: 'ready', lifecycleLabel: 'Ready', updatedAt: now - HOUR }),
    // The audit's exact symptom: an idle-but-open chat, an hour old. The old
    // mobile grouping filed it under "Just finished"/"Earlier"; it finished
    // nothing.
    item({
      id: 'idle-recent',
      lifecycleLabel: 'Recent',
      updatedAt: now - HOUR,
    }),
    item({
      id: 'unanswerable',
      lifecycleLabel: 'Unanswerable',
      updatedAt: now - HOUR,
    }),
    item({
      id: 'fresh-done',
      lifecycleLabel: 'Completed',
      updatedAt: now - 60_000,
    }),
    item({
      id: 'old-done',
      lifecycleLabel: 'Completed',
      updatedAt: now - 2 * HOUR,
    }),
    item({
      id: 'conv-unseen',
      lifecycleLabel: 'Completed',
      updatedAt: now - 24 * HOUR,
      conversationUpdatedAt: '2026-08-02T20:00:00.000Z',
      // Viewed before it finished: it finished after the last view.
      acknowledgedAt: now - 25 * HOUR,
    }),
    item({
      id: 'conv-acked',
      lifecycleLabel: 'Completed',
      updatedAt: now - 24 * HOUR,
      conversationUpdatedAt: '2026-08-02T20:00:00.000Z',
      acknowledgedAt: Date.parse('2026-08-02T20:00:00.000Z'),
    }),
    item({
      id: 'fresh-failed',
      lifecycleLabel: 'Failed',
      updatedAt: now - 60_000,
    }),
    item({ id: 'snoozed-running', lifecycleLabel: 'Running', updatedAt: now }),
  ];
  const snoozeWake = now + 60_000;

  function desktopPartition() {
    // The same wiring `useHomeWorkLanes` performs.
    return partitionHomeWorkItems({
      items: withStableIds(mixed, new Map()),
      now,
      snoozedUntil: new Map([['snoozed-running', snoozeWake]]),
    });
  }

  function mobileGroups() {
    return groupMobileActivity(mixed, now, { 'snoozed-running': snoozeWake });
  }

  const ids = (entries: readonly HomeWorkItem[]) =>
    entries.map((entry) => entry.id);
  const mobileIds = (groupId: string) =>
    ids(mobileGroups().find((group) => group.id === groupId)?.items ?? []);

  it('desktop and mobile agree bucket-for-bucket on a mixed fixture', () => {
    const desktop = desktopPartition();
    expect(mobileIds('needsYou')).toEqual(ids(desktop.needsYou));
    expect(mobileIds('running')).toEqual(ids(desktop.running));
    expect(mobileIds('idle')).toEqual(ids(desktop.idle));
    expect(mobileIds('settled')).toEqual(ids(desktop.recentlyFinished));
    expect(mobileIds('snoozed')).toEqual(ids(desktop.snoozed));
    expect(mobileIds('earlier')).toEqual(ids(desktop.settled));
  });

  it('the live lanes split by what is happening — idle/unanswerable work is Idle, not Running, and terminal work is never live', () => {
    expect(mobileIds('needsYou')).toEqual(['attention']);
    expect(mobileIds('running')).toEqual(['running']);
    expect(mobileIds('idle')).toEqual(['ready', 'idle-recent', 'unanswerable']);
    expect(mobileIds('settled')).toEqual([
      'fresh-done',
      'conv-unseen',
      'fresh-failed',
    ]);
    expect(mobileIds('earlier')).toEqual(['old-done', 'conv-acked']);
  });

  it('both surfaces settle non-conversation terminal work at the SAME shared linger boundary', () => {
    // Just under the window: "Just finished" on both. The old mobile
    // 10-minute window would already have filed this under "Earlier".
    const justUnder = item({
      id: 'done',
      lifecycleLabel: 'Completed',
      updatedAt: now - (TERMINAL_LINGER_MS - 1),
    });
    // At the window: settled/"Earlier" on both.
    const atBoundary = item({
      id: 'done',
      lifecycleLabel: 'Completed',
      updatedAt: now - TERMINAL_LINGER_MS,
    });

    for (const [fixture, finishedBucket, earlierBucket] of [
      [justUnder, ['done'], []],
      [atBoundary, [], ['done']],
    ] as const) {
      const desktop = partitionHomeWorkItems({
        items: withStableIds([fixture], new Map()),
        now,
        snoozedUntil: new Map(),
      });
      const mobile = groupMobileActivity([fixture], now);
      expect(ids(desktop.recentlyFinished)).toEqual(finishedBucket);
      expect(ids(desktop.settled)).toEqual(earlierBucket);
      expect(
        ids(mobile.find((group) => group.id === 'settled')?.items ?? []),
      ).toEqual(finishedBucket);
      expect(
        ids(mobile.find((group) => group.id === 'earlier')?.items ?? []),
      ).toEqual(earlierBucket);
    }
  });
});

describe('sortSnoozedShelf', () => {
  it('sorts the collapsed shelf by wake time ascending', () => {
    const a = item({ id: 'a' });
    const b = item({ id: 'b' });
    const c = item({ id: 'c' });
    const snoozedUntil = new Map([
      ['a', 3000],
      ['b', 1000],
      ['c', 2000],
    ]);
    expect(sortSnoozedShelf([a, b, c], snoozedUntil)).toEqual([b, c, a]);
  });
});

describe('sortSettledTail', () => {
  it('sorts the settled tail by when work ended, most recent first', () => {
    // `c` was active most recently, but `b` finished most recently.
    const a = item({ id: 'a', terminalAt: 1000, updatedAt: 1000 });
    const b = item({ id: 'b', terminalAt: 3000, updatedAt: 3000 });
    const c = item({ id: 'c', terminalAt: 2000, updatedAt: 9000 });
    const untimed = item({ id: 'untimed', updatedAt: 2500 });
    expect(sortSettledTail([a, b, c, untimed])).toEqual([b, untimed, c, a]);
  });
});

describe('withStableIds (AC1 identity-alias fix, review finding)', () => {
  it('keeps the same stable id when `id` changes but `chatSessionId` persists', () => {
    const aliasMap = new Map<string, string>();
    const [before] = withStableIds(
      [
        {
          ...item({ id: 'local-1' }),
          kind: 'chat',
          chatSessionId: 'local-1',
        },
      ],
      aliasMap,
    );
    expect(before.stableId).toBe('local-1');

    const [after] = withStableIds(
      [
        {
          ...item({ id: 'conv-99' }),
          kind: 'chat',
          chatSessionId: 'local-1',
        },
      ],
      aliasMap,
    );
    expect(after.id).toBe('conv-99');
    expect(after.stableId).toBe('local-1');
  });

  it('keeps the same stable id when a persisted-task correlation swaps the item', () => {
    const aliasMap = new Map<string, string>();
    const [before] = withStableIds(
      [
        {
          ...item({ id: 'thread-1' }),
          kind: 'orchestration',
          orchestrationThreadId: 'thread-1',
        },
      ],
      aliasMap,
    );
    expect(before.stableId).toBe('thread-1');

    const [after] = withStableIds(
      [
        {
          ...item({ id: 'task-42' }),
          kind: 'task',
          taskSessionId: 'thread-1',
        },
      ],
      aliasMap,
    );
    expect(after.id).toBe('task-42');
    expect(after.stableId).toBe('thread-1');
  });

  it('assigns a fresh stable id to a genuinely new item', () => {
    const aliasMap = new Map<string, string>();
    const [resolved] = withStableIds([item({ id: 'brand-new' })], aliasMap);
    expect(resolved.stableId).toBe('brand-new');
  });

  it('prunes aliases for canonical ids no longer reachable from any item', () => {
    const aliasMap = new Map<string, string>();
    withStableIds([{ ...item({ id: 'a' }), chatSessionId: 'a' }], aliasMap);
    expect(aliasMap.size).toBeGreaterThan(0);

    withStableIds([], aliasMap);
    expect(aliasMap.size).toBe(0);
  });

  // archive#1097: a remote-session item's `id` is namespaced
  // (`remote:<environmentId>:<threadId>`) and it never sets
  // `orchestrationThreadId`/`chatSessionId`/`taskSessionId` (see
  // `home-view-model.ts`'s `buildSessionWorkItem`), so even a raw threadId
  // collision between a local orchestration item and a remote one — which
  // this test forces on purpose — can never alias the two under a shared
  // stable id.
  it('never aliases a remote-session item with a local item that happens to share the same raw thread id', () => {
    const aliasMap = new Map<string, string>();
    const [local, remote] = withStableIds(
      [
        {
          ...item({ id: 'thread-1' }),
          kind: 'orchestration',
          orchestrationThreadId: 'thread-1',
        },
        {
          ...item({ id: 'remote:env-a:thread-1' }),
          kind: 'remote-session',
          environmentId: 'env-a',
          environmentLabel: 'Home media',
        },
      ],
      aliasMap,
    );
    expect(local.stableId).toBe('thread-1');
    expect(remote.stableId).toBe('remote:env-a:thread-1');
    expect(local.stableId).not.toBe(remote.stableId);
  });
});

describe('foldRepeatedTasks', () => {
  const review = (id: string, over: Partial<HomeWorkItem> = {}) =>
    item({
      id,
      kind: 'task',
      kindLabel: 'Task · In review',
      title: 'Automation: Main qualification red',
      projectSlug: 'station',
      projectLabel: 'station',
      agentLabel: 'main-repair',
      lifecycleLabel: 'Needs attention',
      ...over,
    });

  it('folds the Tasks a row cannot tell apart at the first one, and keeps every Task', () => {
    const chat = item({
      id: 'chat',
      title: 'Automation: Main qualification red',
    });
    const folds = foldRepeatedTasks([
      review('a'),
      chat,
      review('b'),
      review('c'),
    ]);
    expect(folds.map((fold) => fold.items.map((task) => task.id))).toEqual([
      ['a', 'b', 'c'],
      ['chat'],
    ]);
    // The same key whichever Task leads, so an open fold stays open.
    expect(foldRepeatedTasks([review('c'), review('a')])[0].key).toBe(
      folds[0].key,
    );
    expect(folds[1].key).toBe('chat');
  });

  it('keeps apart Tasks that differ in a fact the row shows', () => {
    const folds = foldRepeatedTasks([
      review('a'),
      review('status', { kindLabel: 'Task · Blocked' }),
      review('project', { projectSlug: 'other', projectLabel: 'other' }),
      review('agent', { agentLabel: 'triage' }),
      review('title', { title: 'Automation: Nightly red' }),
    ]);
    expect(folds.map((fold) => fold.key)).toEqual([
      'a',
      'status',
      'project',
      'agent',
      'title',
    ]);
  });

  it('never folds chats, and leaves a Task the host holds out on its own row', () => {
    const chats = [
      item({ id: 'one', title: 'Continue' }),
      item({ id: 'two', title: 'Continue' }),
    ];
    expect(foldRepeatedTasks(chats).map((fold) => fold.key)).toEqual([
      'one',
      'two',
    ]);
    const folds = foldRepeatedTasks(
      [review('a'), review('asked'), review('c')],
      (task) => task.id === 'asked',
    );
    expect(folds.map((fold) => fold.items.map((task) => task.id))).toEqual([
      ['a', 'c'],
      ['asked'],
    ]);
  });
});
