/**
 * @vitest-environment jsdom
 */

import { act, renderHook } from '@testing-library/react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  dismissInboxItem,
  restoreInboxItems,
} from '../utils/inbox-dismissal-store';
import { TERMINAL_LINGER_MS } from '../views/home/home-lane-model';
import { loadHomeTaskStatus } from '../views/home/home-task-status-loader';
import {
  buildHomeWorkItems,
  type HomeWorkItem,
} from '../views/home/home-view-model';
import { useHomeWorkLanes } from '../views/home/useHomeWorkLanes';

function item(over: Partial<HomeWorkItem> & { id: string }): HomeWorkItem {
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
  };
}

const NOW = Date.parse('2026-07-28T15:00:00-06:00');

/** The live lanes in reading order (Needs you, Running, Idle). */
function liveOf<T extends HomeWorkItem>(lanes: {
  needsYou: readonly T[];
  running: readonly T[];
  idle: readonly T[];
}): T[] {
  return [...lanes.needsYou, ...lanes.running, ...lanes.idle];
}

// Durable Tasks are worded by a derivation Home loads once Tasks arrive
// (`home-task-status-loader.test.tsx` covers that wait); these tests read
// the loaded wording.
beforeAll(async () => {
  await loadHomeTaskStatus();
});

describe('useHomeWorkLanes', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('a chat marked done leaves its lane until reopened; one that moves again stays', () => {
    const idle = item({ id: 'idle', lifecycleLabel: 'Ready', updatedAt: NOW });
    const ended = item({
      id: 'ended',
      lifecycleLabel: 'Completed',
      updatedAt: NOW,
    });
    const busy = item({
      id: 'busy',
      lifecycleLabel: 'Running',
      updatedAt: NOW,
    });
    const { result, rerender } = renderHook(
      ({ items }: { items: HomeWorkItem[] }) => useHomeWorkLanes(items),
      { initialProps: { items: [idle, ended, busy] } },
    );
    expect(result.current.done).toBeUndefined();

    act(() => {
      for (const one of [idle, ended, busy]) dismissInboxItem(one);
    });
    expect(result.current.done?.map(({ id }) => id).sort()).toEqual([
      'ended',
      'idle',
    ]);
    expect(result.current.idle).toEqual([]);
    expect(result.current.recentlyFinished).toEqual([]);
    // Still running: putting it away in the chat list does not make it done.
    expect(result.current.running.map(({ id }) => id)).toEqual(['busy']);

    act(() => restoreInboxItems([ended]));
    expect(result.current.recentlyFinished.map(({ id }) => id)).toEqual([
      'ended',
    ]);

    // New activity brings a chat back without a Reopen.
    rerender({ items: [{ ...idle, updatedAt: NOW + 1 }, ended, busy] });
    expect(result.current.idle.map(({ id }) => id)).toEqual(['idle']);
    expect(result.current.done).toBeUndefined();
  });

  it('a chat asked in a channel is not in a lane, until it needs the person or they place it', () => {
    const own = item({ id: 'own', lifecycleLabel: 'Running', updatedAt: NOW });
    const asked = { ...own, id: 'asked' };
    const askedIn = {
      kind: 'channel',
      projectSlug: 'island',
      channelId: 'general',
      messageId: 'question',
    } as const;
    const facts = new Map([['asked', { askedIn }]]);
    const { result, rerender } = renderHook(
      ({ items }: { items: HomeWorkItem[] }) => useHomeWorkLanes(items, facts),
      { initialProps: { items: [own, asked] } },
    );
    expect(liveOf(result.current).map(({ id }) => id)).toEqual(['own']);
    expect(result.current.askedElsewhere).toEqual([asked]);

    rerender({
      items: [own, { ...asked, lifecycleLabel: 'Needs attention' }],
    });
    expect(result.current.needsYou.map(({ id }) => id)).toEqual(['asked']);
    expect(result.current.askedElsewhere).toBeUndefined();

    act(() => result.current.snooze('asked', NOW + 60 * 60_000));
    rerender({ items: [own, asked] });
    expect(result.current.snoozed.map(({ id }) => id)).toEqual(['asked']);
    expect(result.current.running.map(({ id }) => id)).toEqual(['own']);
  });

  it('older work that loads last goes under a chat that is waiting, whichever read answers first', () => {
    const approval = item({
      id: 'approval',
      lifecycleLabel: 'Needs attention',
      updatedAt: NOW - 9 * 60_000,
    });
    const oldTask = item({
      id: 'old-task',
      kind: 'task',
      lifecycleLabel: 'Needs attention',
      updatedAt: NOW - 8 * 3_600_000,
    });
    for (const [first, second] of [
      [approval, oldTask],
      [oldTask, approval],
    ]) {
      const { result, rerender, unmount } = renderHook(
        ({ items }: { items: HomeWorkItem[] }) => useHomeWorkLanes(items),
        { initialProps: { items: [first] } },
      );
      rerender({ items: [first, second] });
      expect(result.current.needsYou.map(({ id }) => id)).toEqual([
        'approval',
        'old-task',
      ]);
      unmount();
    }
  });

  it('a chat that comes back goes to the top, however old it is', () => {
    const newer = item({
      id: 'newer',
      lifecycleLabel: 'Ready',
      updatedAt: NOW,
    });
    const older = item({
      id: 'older',
      lifecycleLabel: 'Ready',
      updatedAt: NOW - 3_600_000,
    });
    const { result } = renderHook(() => useHomeWorkLanes([newer, older]));
    act(() => dismissInboxItem(older));
    act(() => restoreInboxItems([older]));
    expect(result.current.idle.map(({ id }) => id)).toEqual(['older', 'newer']);
  });

  it('AC1: status churn inside a live lane never reorders it', () => {
    // All three idle (Ready/Recent/Current are one lane); churning labels
    // and recency within it must not move a row.
    const a = item({ id: 'a', lifecycleLabel: 'Ready', updatedAt: NOW });
    const b = item({ id: 'b', lifecycleLabel: 'Recent', updatedAt: NOW - 1 });
    const c = item({ id: 'c', lifecycleLabel: 'Current', updatedAt: NOW - 2 });

    const { result, rerender } = renderHook(
      ({ items }: { items: HomeWorkItem[] }) => useHomeWorkLanes(items),
      { initialProps: { items: [a, b, c] } },
    );
    expect(result.current.idle.map((i) => i.id)).toEqual(['a', 'b', 'c']);

    rerender({
      items: [
        { ...c, lifecycleLabel: 'Ready', updatedAt: NOW + 5 },
        { ...b, lifecycleLabel: 'Current' },
        { ...a, lifecycleLabel: 'Recent' },
      ],
    });
    expect(result.current.idle.map((i) => i.id)).toEqual(['a', 'b', 'c']);

    // Both late rows tie b on time. Chat ids break the first tie, kind
    // breaks the second, and c keeps its place even though it is newest.
    const chat = item({ id: 'ab', updatedAt: b.updatedAt });
    const task = item({
      id: 'aa',
      kind: 'task',
      kindLabel: 'Task · In progress',
      lifecycleLabel: 'Ready',
      updatedAt: b.updatedAt,
    });
    rerender({ items: [{ ...c, updatedAt: NOW + 5 }, a, chat, b, task] });
    expect(result.current.idle.map((i) => i.id)).toEqual([
      'a',
      'ab',
      'b',
      'c',
      'aa',
    ]);
  });

  it('AC1: a row that moves Running -> Idle keeps its place among idle peers instead of re-entering at the top', () => {
    const a = item({ id: 'a', lifecycleLabel: 'Ready', updatedAt: NOW });
    const b = item({ id: 'b', lifecycleLabel: 'Ready', updatedAt: NOW - 1 });
    const c = item({ id: 'c', lifecycleLabel: 'Ready', updatedAt: NOW - 2 });

    const { result, rerender } = renderHook(
      ({ items }: { items: HomeWorkItem[] }) => useHomeWorkLanes(items),
      { initialProps: { items: [a, b, c] } },
    );
    expect(result.current.idle.map((i) => i.id)).toEqual(['a', 'b', 'c']);

    // A turn starts on c: it leaves Idle for Running...
    rerender({
      items: [a, b, { ...c, lifecycleLabel: 'Running', updatedAt: NOW + 10 }],
    });
    expect(result.current.running.map((i) => i.id)).toEqual(['c']);
    expect(result.current.idle.map((i) => i.id)).toEqual(['a', 'b']);

    // ...and when it ends, c returns to its old slot, newest or not.
    rerender({
      items: [a, b, { ...c, lifecycleLabel: 'Ready', updatedAt: NOW + 20 }],
    });
    expect(result.current.running).toEqual([]);
    expect(result.current.idle.map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('AC2: snooze/wake round-trip survives reload (a fresh hook instance reads the same localStorage)', () => {
    const a = item({ id: 'a', lifecycleLabel: 'Running', updatedAt: NOW });
    const first = renderHook(() => useHomeWorkLanes([a]));
    expect(first.result.current.running.map((i) => i.id)).toEqual(['a']);

    act(() => first.result.current.snooze('a', NOW + 60 * 60 * 1000));
    expect(first.result.current.snoozed.map((i) => i.id)).toEqual(['a']);
    expect(liveOf(first.result.current)).toEqual([]);

    // Simulate a reload: unmount and mount a brand new hook instance, which
    // must reconstruct state purely from localStorage.
    first.unmount();
    const reloaded = renderHook(() => useHomeWorkLanes([a]));
    expect(reloaded.result.current.snoozed.map((i) => i.id)).toEqual(['a']);
    expect(liveOf(reloaded.result.current)).toEqual([]);

    // Advance past the wake time and re-tick; the item returns to active
    // with a woke-from-snooze pill, and the wake also survives reload.
    act(() => {
      vi.advanceTimersByTime(61 * 60 * 1000);
    });
    reloaded.rerender();
    expect(reloaded.result.current.running.map((i) => i.id)).toEqual(['a']);
    expect(reloaded.result.current.isWoken('a')).toBe(true);

    reloaded.unmount();
    const afterWake = renderHook(() => useHomeWorkLanes([a]));
    expect(afterWake.result.current.snoozed).toEqual([]);
    expect(afterWake.result.current.running.map((i) => i.id)).toEqual(['a']);
  });

  it('AC2: an explicit wake() clears the snooze immediately and does not show a pill', () => {
    const a = item({ id: 'a', lifecycleLabel: 'Running', updatedAt: NOW });
    const { result } = renderHook(() => useHomeWorkLanes([a]));
    act(() => result.current.snooze('a', NOW + 60 * 60 * 1000));
    expect(result.current.snoozed.map((i) => i.id)).toEqual(['a']);

    act(() => result.current.wake('a'));
    expect(result.current.running.map((i) => i.id)).toEqual(['a']);
    expect(result.current.isWoken('a')).toBe(false);
  });

  it('AC3: a completed item appears in Recently finished for T minutes then settles', () => {
    const a = item({ id: 'a', lifecycleLabel: 'Completed', updatedAt: NOW });
    const { result, rerender } = renderHook(
      ({ items }: { items: HomeWorkItem[] }) => useHomeWorkLanes(items),
      { initialProps: { items: [a] } },
    );
    expect(liveOf(result.current)).toEqual([]);
    expect(result.current.recentlyFinished.map((i) => i.id)).toEqual(['a']);
    expect(result.current.settled).toEqual([]);

    act(() => {
      vi.advanceTimersByTime(TERMINAL_LINGER_MS - 1000);
    });
    rerender({ items: [a] });
    expect(liveOf(result.current)).toEqual([]);
    expect(result.current.recentlyFinished.map((i) => i.id)).toEqual(['a']);
    expect(result.current.settled).toEqual([]);

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    rerender({ items: [a] });
    expect(liveOf(result.current)).toEqual([]);
    expect(result.current.recentlyFinished).toEqual([]);
    expect(result.current.settled.map((i) => i.id)).toEqual(['a']);
  });

  it('AC3: a reload after the linger window lands finished work directly in settled', () => {
    const a = item({ id: 'a', lifecycleLabel: 'Completed', updatedAt: NOW });
    const first = renderHook(() => useHomeWorkLanes([a]));
    expect(liveOf(first.result.current)).toEqual([]);
    expect(first.result.current.recentlyFinished.map((i) => i.id)).toEqual([
      'a',
    ]);
    expect(first.result.current.settled).toEqual([]);
    first.unmount();

    // Simulate time passing while the tab was closed/reloaded: advance past
    // the linger window, then mount a FRESH hook instance. Nothing in
    // memory carries over; the item's own finish time decides.
    act(() => {
      vi.advanceTimersByTime(TERMINAL_LINGER_MS + 60_000);
    });
    const reloaded = renderHook(() => useHomeWorkLanes([a]));
    expect(liveOf(reloaded.result.current)).toEqual([]);
    expect(reloaded.result.current.recentlyFinished).toEqual([]);
    expect(reloaded.result.current.settled.map((i) => i.id)).toEqual(['a']);
  });

  it('AC3: a historical failure with a fresh terminal store starts in Earlier', () => {
    const failed = item({
      id: 'failed',
      lifecycleLabel: 'Failed',
      updatedAt: NOW - TERMINAL_LINGER_MS - 60_000,
    });

    const { result } = renderHook(() => useHomeWorkLanes([failed]));

    expect(result.current.recentlyFinished).toEqual([]);
    expect(result.current.settled.map((entry) => entry.id)).toEqual(['failed']);
  });

  it('a chat promoted from a local session key to a server conversationId does not reorder the live lanes', () => {
    // Both renders carry a second, unrelated session so the invariant under
    // test — the PROMOTED item's stable position — is distinguishable from
    // "only one item exists, order is trivially stable".
    const otherSession = {
      threadId: 'thread-other',
      provider: 'codex',
      status: 'ready',
      lifecycleState: 'running',
      hasActiveTurn: true,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      isLoaded: true,
      isPersisted: true,
      answerability: { answerable: true },
      eventCount: 1,
    };

    const before = buildHomeWorkItems({
      chats: {
        'local-1': {
          title: 'Ship the release',
          agentSlug: 'agent',
          messages: [{ timestamp: NOW }],
        },
      } as any,
      sessions: [otherSession] as any,
      agents: [{ slug: 'agent', name: 'Agent' }] as any,
    });
    expect(before.map((i) => i.id)).toEqual(
      expect.arrayContaining(['local-1', 'thread-other']),
    );

    const { result, rerender } = renderHook(
      ({ items }: { items: HomeWorkItem[] }) => useHomeWorkLanes(items),
      { initialProps: { items: before } },
    );
    const stableIdsBefore = liveOf(result.current).map((i) => i.stableId);
    expect(liveOf(result.current).map((i) => i.id)).toEqual(
      expect.arrayContaining(['local-1', 'thread-other']),
    );

    // The server assigns a conversationId on the first message
    // (`useActiveChatSessionMessaging.ts`'s `assignConversationId`) — the
    // chat's HomeWorkItem.id flips to it.
    const after = buildHomeWorkItems({
      chats: {
        'local-1': {
          conversationId: 'conv-99',
          title: 'Ship the release',
          agentSlug: 'agent',
          messages: [{ timestamp: NOW + 1000 }],
        },
      } as any,
      sessions: [{ ...otherSession, updatedAt: '2026-01-02' }] as any,
      agents: [{ slug: 'agent', name: 'Agent' }] as any,
    });
    expect(after.map((i) => i.id)).toEqual(
      expect.arrayContaining(['conv-99', 'thread-other']),
    );
    expect(after.map((i) => i.id)).not.toContain('local-1');

    rerender({ items: after });
    // The raw id really did change...
    expect(liveOf(result.current).map((i) => i.id)).toEqual(
      expect.arrayContaining(['conv-99', 'thread-other']),
    );
    //.but the stable id — and therefore the order — did not.
    expect(liveOf(result.current).map((i) => i.stableId)).toEqual(
      stableIdsBefore,
    );
  });

  it('a persisted-task correlation preserves identity and order within Idle', () => {
    const otherSession = {
      threadId: 'thread-other',
      provider: 'codex',
      status: 'ready',
      lifecycleState: 'running',
      hasActiveTurn: false,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-02',
      isLoaded: true,
      isPersisted: true,
      answerability: { answerable: true },
      eventCount: 1,
    };
    const correlatedSession = {
      threadId: 'thread-1',
      provider: 'codex',
      status: 'ready',
      lifecycleState: 'running',
      hasActiveTurn: false,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      isLoaded: true,
      isPersisted: true,
      answerability: { answerable: true },
      eventCount: 1,
    };

    const before = buildHomeWorkItems({
      chats: {},
      sessions: [correlatedSession, otherSession] as any,
      agents: [],
    });
    expect(before.map((i) => i.id)).toEqual(
      expect.arrayContaining(['thread-1', 'thread-other']),
    );

    const { result, rerender } = renderHook(
      ({ items }: { items: HomeWorkItem[] }) => useHomeWorkLanes(items),
      { initialProps: { items: before } },
    );
    expect(result.current.running).toEqual([]);
    expect(result.current.idle.map((entry) => entry.id)).toEqual([
      'thread-other',
      'thread-1',
    ]);
    const stableIdsBefore = result.current.idle.map((entry) => entry.stableId);

    // Keep both snapshots idle: Task progress does not establish a running turn.
    // The correlated row becomes newer, but must keep its established position.
    const after = buildHomeWorkItems({
      chats: {},
      sessions: [
        { ...correlatedSession, updatedAt: '2026-01-03' },
        { ...otherSession, updatedAt: '2026-01-02' },
      ] as any,
      tasks: [
        {
          id: 'task-42',
          projectId: 'p',
          title: 'Delegated review',
          status: 'in_progress',
          priority: 'normal',
          description: '',
          createdBy: 'user',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-03T00:00:00Z',
          sessionId: 'thread-1',
        },
      ] as any,
      agents: [],
    });
    expect(after.map((i) => i.id)).toEqual(
      expect.arrayContaining(['task-42', 'thread-other']),
    );
    expect(after.map((i) => i.id)).not.toContain('thread-1');

    rerender({ items: after });
    expect(result.current.running).toEqual([]);
    expect(result.current.idle.map((entry) => entry.id)).toEqual([
      'thread-other',
      'task-42',
    ]);
    expect(result.current.idle.map((entry) => entry.stableId)).toEqual(
      stableIdsBefore,
    );
  });
});
