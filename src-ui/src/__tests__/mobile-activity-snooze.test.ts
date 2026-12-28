import { describe, expect, it } from 'vitest';
import { groupMobileActivity } from '../components/chat-dock/mobile-activity-groups';
import { snoozeChoices } from '../components/inbox-row/snooze-presets';
import type { HomeWorkItem } from '../views/home/home-view-model';

const item = (over: Partial<HomeWorkItem>): HomeWorkItem =>
  ({
    id: 'a',
    kind: 'chat',
    kindLabel: 'Direct chat',
    title: 't',
    projectLabel: 'p',
    agentLabel: 'a',
    modelLabel: 'm',
    updatedAt: 0,
    lifecycleLabel: 'Recent',
    ...over,
  }) as HomeWorkItem;

/** A group's members; a live group absent because it is empty reads `[]`. */
const membersOf = (
  groups: ReturnType<typeof groupMobileActivity>,
  id: string,
): HomeWorkItem[] => groups.find((g) => g.id === id)?.items ?? [];

describe('delegated family order', () => {
  it('keeps a family at its earliest member position in its destination lane', () => {
    const entries = [
      item({ id: 'child', lifecycleLabel: 'Needs attention' }),
      item({ id: 'older', lifecycleLabel: 'Needs attention' }),
      item({ id: 'oldest', lifecycleLabel: 'Needs attention' }),
      item({ id: 'parent', lifecycleLabel: 'Completed' }),
    ];
    const groups = groupMobileActivity(
      entries,
      1_000_000,
      {},
      new Map([['child', { runRootId: 'parent' }]]),
    );
    expect(membersOf(groups, 'needsYou').map((entry) => entry.id)).toEqual([
      'parent',
      'older',
      'oldest',
    ]);
  });
});

describe('groupMobileActivity snooze', () => {
  const NOW = 1_000_000;
  it('a live snooze wins over an otherwise-active item', () => {
    const groups = groupMobileActivity(
      [item({ id: 'x', lifecycleLabel: 'Running' })],
      NOW,
      { x: NOW + 1000 },
    );
    expect(groups.find((g) => g.id === 'snoozed')?.items).toHaveLength(1);
    expect(membersOf(groups, 'running')).toHaveLength(0);
    // An empty live group is omitted, not printed as an empty header.
    expect(groups.some((g) => g.id === 'running')).toBe(false);
  });
  it('a lapsed snooze returns the item to its natural group', () => {
    const groups = groupMobileActivity(
      [item({ id: 'x', lifecycleLabel: 'Running' })],
      NOW,
      { x: NOW - 1 },
    );
    expect(membersOf(groups, 'running')).toHaveLength(1);
    expect(groups.find((g) => g.id === 'snoozed')?.items).toHaveLength(0);
  });

  it('keeps an old completed conversation in Just finished until it is viewed after finishing', () => {
    const completed = item({
      id: 'conversation-1',
      lifecycleLabel: 'Completed',
      updatedAt: NOW - 24 * 60 * 60 * 1000,
      conversationUpdatedAt: '2026-08-02T20:00:00.000Z',
      // Last viewed while it was still working.
      acknowledgedAt: NOW - 25 * 60 * 60 * 1000,
    });
    const unseen = groupMobileActivity([completed], NOW);
    expect(unseen.find((g) => g.id === 'settled')?.items).toEqual([completed]);

    const acknowledged = groupMobileActivity(
      [
        {
          ...completed,
          acknowledgedAt: Date.parse('2026-08-02T20:00:00.000Z'),
        },
      ],
      NOW,
    );
    expect(acknowledged.find((g) => g.id === 'settled')?.items).toEqual([]);
    expect(
      acknowledged
        .find((g) => g.id === 'earlier')
        ?.items.map((entry) => entry.id),
    ).toEqual(['conversation-1']);
  });

  // archive#1311 (opposite direction from archive#1295's original
  // report): a Station-native/bedrock direct chat re-synthesizes a FRESH
  // `chatSessionId` on every reopen (`useOpenConversation`'s
  // `${agentSlug}:${Date.now}` branch) while its `conversationId` (== the
  // item's `id` here) stays constant. Keying the snooze on `chatSessionId`
  // would lose it on every close+reopen — `item.id` (which already prefers
  // the conversationId) must be what wins, unaffected by chatSessionId
  // churning underneath it.
  it('a snooze on a reopened chat survives even though chatSessionId is re-synthesized on every reopen', () => {
    const beforeReopen = item({
      id: 'conv-stable',
      chatSessionId: 'agent-1:1000',
      lifecycleLabel: 'Running',
    });
    const firstGroups = groupMobileActivity([beforeReopen], NOW, {
      'conv-stable': NOW + 1000,
    });
    expect(firstGroups.find((g) => g.id === 'snoozed')?.items).toEqual([
      beforeReopen,
    ]);

    // Reopened: same conversationId (`id`), but a brand-new synthesized
    // `chatSessionId` — exactly what `useOpenConversation`'s bedrock/
    // Station-native branch produces on every reopen.
    const afterReopen = item({
      id: 'conv-stable',
      chatSessionId: 'agent-1:2000',
      lifecycleLabel: 'Running',
    });
    const secondGroups = groupMobileActivity([afterReopen], NOW, {
      'conv-stable': NOW + 1000,
    });
    expect(secondGroups.find((g) => g.id === 'snoozed')?.items).toEqual([
      afterReopen,
    ]);
    expect(membersOf(secondGroups, 'running')).toHaveLength(0);
  });

  // A stale snooze keyed by an id the item no longer carries at all must not
  // falsely apply.
  it('a snooze entry matching neither the current id does not apply', () => {
    const chatItem = item({
      id: 'conv-123',
      chatSessionId: 'store-key-1',
      lifecycleLabel: 'Running',
    });
    const groups = groupMobileActivity([chatItem], NOW, {
      'unrelated-key': NOW + 1000,
    });
    expect(membersOf(groups, 'running')).toEqual([chatItem]);
    expect(groups.find((g) => g.id === 'snoozed')?.items).toHaveLength(0);
  });
});

/**
 * archive#1783 — the mobile grouping is derived from `lifecycleLabel`, so the
 * `'Unanswerable'` label added to `orchestrationLifecycleLabel` reaches this
 * surface without a second derivation.
 *
 * archive#3227 A6 changed WHERE such an item files: the groups now come from
 * the shared lane partition (`partitionHomeWorkItems`), whose live lanes
 * mean "not finished" — and archive#1783's own desktop adjudication was that an
 * unanswerable session did not finish, it stopped being reachable. So it
 * never sits under Needs you or Working. Without settlement, "Not started"
 * holds only what nobody has begun, so the row is filed by its age and
 * carries its basis (`unanswerableNotice` + the translated "Can't answer
 * here" status) itself.
 */
describe('groupMobileActivity answerability (station#1783, re-adjudicated by #3227 A6)', () => {
  const NOW = 1_000_000;

  it('an Unanswerable item is filed by its age, with nothing claimed to be running, waiting or unbegun', () => {
    const groups = groupMobileActivity(
      [item({ id: 'dead', lifecycleLabel: 'Unanswerable', updatedAt: NOW })],
      NOW,
    );
    expect(membersOf(groups, 'settled').map((i) => i.id)).toEqual(['dead']);
    for (const live of ['needsYou', 'running', 'idle'])
      expect(membersOf(groups, live)).toEqual([]);
  });

  it('...and it is not dropped or double-filed — it lands in exactly one real group', () => {
    // Annotate/de-prioritize, never filter: the row still exists, carrying
    // `unanswerableNotice`, in exactly one group.
    const groups = groupMobileActivity(
      [item({ id: 'dead', lifecycleLabel: 'Unanswerable', updatedAt: NOW })],
      NOW,
    );
    expect(groups.flatMap((g) => g.items).map((i) => i.id)).toEqual(['dead']);
  });

  it('control: a Needs attention item is Needs you', () => {
    const groups = groupMobileActivity(
      [item({ id: 'live', lifecycleLabel: 'Needs attention' })],
      NOW,
    );
    expect(membersOf(groups, 'needsYou')).toHaveLength(1);
  });

  it('next-9am stays calendar-correct across a DST boundary', () => {
    // US DST spring-forward 2026-03-08: 02:00 -> 03:00. Adding 24h of
    // milliseconds would land at 10am; setting calendar fields must not.
    const beforeSpring = new Date(2026, 2, 7, 22, 0, 0); // Mar 7, 10pm local
    const tomorrow = snoozeChoices(beforeSpring.getTime()).find(
      (choice) => choice.label === 'Tomorrow morning',
    );
    const wake = new Date(tomorrow?.wakeAt ?? 0);
    expect(wake.getHours()).toBe(9);
    expect(wake.getDate()).toBe(8);
    // The label says the day already.
    expect(tomorrow?.hint).toMatch(/^9:00/);
  });
});

describe('Open and Settled conversation responsibility', () => {
  const now = 1_000_000;
  it('keeps completed and failed turns Open until explicitly settled, preserving Needs attention', () => {
    const entries = [
      item({
        id: 'done',
        conversationId: 'conv-done',
        lifecycleLabel: 'Completed',
      }),
      item({ id: 'failed', lifecycleLabel: 'Failed' }),
      item({ id: 'approval', lifecycleLabel: 'Needs attention' }),
    ];
    const groups = groupMobileActivity(entries, now, {}, undefined, new Set());
    expect(membersOf(groups, 'open').map((entry) => entry.id)).toEqual([
      'done',
      'failed',
    ]);
    expect(membersOf(groups, 'needsYou').map((entry) => entry.id)).toEqual([
      'approval',
    ]);
    expect(membersOf(groups, 'settled')).toEqual([]);
  });
  it('settles by durable conversation identity and reopens without deleting or dismissing', () => {
    const entry = item({
      id: 'tab-new',
      conversationId: 'durable',
      lifecycleLabel: 'Completed',
    });
    expect(
      membersOf(
        groupMobileActivity([entry], now, {}, undefined, new Set(['durable'])),
        'settled',
      ),
    ).toEqual([entry]);
    expect(
      membersOf(
        groupMobileActivity([entry], now, {}, undefined, new Set()),
        'open',
      ),
    ).toEqual([entry]);
  });
  it('moves a pinned conversation to Settled and restores its pin on reopen', () => {
    const entry = item({ id: 'pinned', conversationId: 'saved-chat' });
    const pins = { pinned: { pinnedAt: now } };
    const grouped = (resolution: ReadonlySet<string>) =>
      groupMobileActivity([entry], now, {}, undefined, resolution, pins);

    const settled = grouped(new Set(['saved-chat']));
    expect(membersOf(settled, 'settled')).toEqual([entry]);
    expect(membersOf(settled, 'pinned')).toEqual([]);

    const reopened = grouped(new Set());
    expect(membersOf(reopened, 'settled')).toEqual([]);
    expect(membersOf(reopened, 'pinned')).toEqual([entry]);
  });
  it('uses closed Task state for settlement, while active work and snoozes stay actionable', () => {
    const entries = [
      item({
        id: 'task',
        kind: 'task',
        kindLabel: 'Task · To do',
        lifecycleLabel: 'Completed',
      }),
      item({ id: 'running', lifecycleLabel: 'Running' }),
      item({ id: 'snoozed', lifecycleLabel: 'Completed' }),
    ];
    const groups = groupMobileActivity(
      entries,
      now,
      { snoozed: now + 1000 },
      undefined,
      new Set(['running', 'snoozed']),
    );
    expect(membersOf(groups, 'settled').map((entry) => entry.id)).toEqual([
      'task',
    ]);
    expect(membersOf(groups, 'running').map((entry) => entry.id)).toEqual([
      'running',
    ]);
    expect(membersOf(groups, 'open')).toEqual([]);
    expect(membersOf(groups, 'snoozed').map((entry) => entry.id)).toEqual([
      'snoozed',
    ]);
    expect(groups.map((group) => group.label)).toEqual([
      'Needs you',
      'Working',
      'Open',
      'Snoozed',
      'Third-party',
      'Settled',
    ]);
  });
});

describe('what each shelf holds, one row per state', () => {
  const now = 100 * 60 * 60 * 1000;
  const MINUTES = 60 * 1000;
  const HOURS = 60 * MINUTES;
  const row = (
    id: string,
    lifecycleLabel: HomeWorkItem['lifecycleLabel'],
    age = 5 * MINUTES,
    over: Partial<HomeWorkItem> = {},
  ) => item({ id, lifecycleLabel, updatedAt: now - age, ...over });
  const task = { kind: 'task', kindLabel: 'Task · To do' } as const;
  const entries = [
    row('ask', 'Needs attention'),
    row('busy', 'Running'),
    row('draft', 'Draft', 3 * HOURS),
    row('task-unbegun', 'Ready', 3 * HOURS, task),
    row('task-begun', 'Ready', 4 * MINUTES, { ...task, taskSessionId: 'run' }),
    row('done', 'Completed', 6 * MINUTES),
    row('resumed', 'Ready', 5 * MINUTES),
    row('unreachable', 'Unanswerable', 7 * MINUTES),
    row('done-before', 'Completed', 3 * HOURS),
    row('resumed-before', 'Recent', 2 * HOURS),
  ];
  const shelves = (resolution?: ReadonlySet<string>) =>
    groupMobileActivity(entries, now, {}, undefined, resolution)
      .filter((group) => group.items.length)
      .map((group) => [group.label, group.items.map((entry) => entry.id)]);

  it('keeps Not started to drafts and Tasks without a run, and files the rest by age', () => {
    expect(shelves()).toEqual([
      ['Needs you', ['ask']],
      ['Working', ['busy']],
      ['Not started', ['draft', 'task-unbegun']],
      ['Just finished', ['task-begun', 'resumed', 'done', 'unreachable']],
      ['Earlier', ['resumed-before', 'done-before']],
    ]);
  });

  it('calls the shelf Open when chats are settled by hand, and keeps all unsettled rows on it', () => {
    expect(shelves(new Set(['done-before']))).toEqual([
      ['Needs you', ['ask']],
      ['Working', ['busy']],
      [
        'Open',
        [
          'draft',
          'task-unbegun',
          'task-begun',
          'done',
          'resumed',
          'unreachable',
          'resumed-before',
        ],
      ],
      ['Settled', ['done-before']],
    ]);
  });
});
