import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readSnoozes, writeSnooze } from '../utils/activity-snooze-store';

import {
  isInboxPinned,
  pinInboxItem,
  readInboxPins,
} from '../utils/inbox-pin-store';

let ActiveChatsStore: typeof import('../contexts/active-chats-store').ActiveChatsStore;

/** A real in-memory `localStorage` double — the outer `beforeEach`'s stub is
 * a no-op (`getItem: => null`), which cannot observe a migration. */
class MemoryLocalStorage {
  private values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

class MemoryStorage {
  private values = new Map<string, string>();

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

describe('ActiveChatsStore', () => {
  test('a name a person gave titles every open chat on it, survives a reload, and is undone when cleared', () => {
    const storage = new MemoryStorage();
    const store = new ActiveChatsStore({ storage });
    store.initChat('mine', {
      agentSlug: 'dev',
      agentName: 'Dev',
      title: 'Automatic title',
    });
    store.assignConversationId('mine', 'conv-1');
    store.initChat('other', {
      agentSlug: 'dev',
      agentName: 'Dev',
      title: 'Another chat',
    });
    store.assignConversationId('other', 'conv-2');
    const titles = (from: typeof store) =>
      ['mine', 'other'].map((id) => from.getSnapshot()[id]?.title);
    const session = { conversationId: 'conv-1', displayTitle: 'Friday notes' };

    // An automatic title from the server never replaces what a chat shows.
    store.applyConversationName(session);
    expect(titles(store)).toEqual(['Automatic title', 'Another chat']);

    store.applyConversationName({ ...session, titleSource: 'user' });
    expect(titles(store)).toEqual(['Friday notes', 'Another chat']);
    store.flushPendingSave();
    const reloaded = new ActiveChatsStore({ storage });
    expect(titles(reloaded)).toEqual(['Friday notes', 'Another chat']);

    reloaded.applyConversationName({
      ...session,
      displayTitle: 'Weekly release notes',
    });
    expect(titles(reloaded)).toEqual(['Weekly release notes', 'Another chat']);
  });

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
    });
    ({ ActiveChatsStore } = await import('../contexts/active-chats-store'));
  });

  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test('reopened chats retain known activity and its sequence fence until a newer carrier arrives', () => {
    const store = new ActiveChatsStore({ storage: new MemoryStorage() });
    const metadata = {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title: 'Conversation',
      conversationId: 'conv',
    };
    store.initChat('first', metadata);
    store.initChat('second', metadata);
    store.applyConversationActivity({
      conversationId: 'conv',
      asOfSequence: 10,
    });
    store.removeChat('first');
    store.initChat('third', metadata);
    expect(store.getSnapshot().third.conversationActivity?.asOfSequence).toBe(
      10,
    );
    store.removeChat('second');
    store.removeChat('third');
    store.initChat('reopened', metadata);
    expect(
      store.getSnapshot().reopened.conversationActivity?.asOfSequence,
    ).toBe(10);
    store.applyConversationActivity({
      conversationId: 'conv',
      asOfSequence: 9,
    });
    expect(
      store.getSnapshot().reopened.conversationActivity?.asOfSequence,
    ).toBe(10);
    store.applyConversationActivity({
      conversationId: 'conv',
      asOfSequence: 11,
    });
    expect(
      store.getSnapshot().reopened.conversationActivity?.asOfSequence,
    ).toBe(11);
  });

  test('composer draft capabilities are revision-bound and single-use', () => {
    const store = new ActiveChatsStore({ storage: new MemoryStorage() });
    store.initChat('chat');
    store.updateChat('chat', { input: 'original' });
    const prior = store.captureComposerDraft('chat')!;
    expect(prior.isCurrent()).toBe(true);
    store.updateChat('chat', { input: 'changed' });
    store.updateChat('chat', { input: 'original' });
    expect(prior.isCurrent()).toBe(false);
    expect(prior.replaceInputIfUnchanged('stale')).toBe(false);
    const current = store.captureComposerDraft('chat')!;
    store.updateChat('chat', { isProcessingStep: true });
    expect(current.isCurrent()).toBe(true);
    expect(current.replaceInputIfUnchanged('fresh')).toBe(true);
    expect(current.isCurrent()).toBe(false);
    expect(current.replaceInputIfUnchanged('twice')).toBe(false);
    expect(store.getSnapshot().chat.input).toBe('fresh');
  });

  test.each(['clear', 'history', 'attachments', 'replacement'])(
    'invalidates captured composer draft after %s',
    (operation) => {
      const store = new ActiveChatsStore({ storage: new MemoryStorage() });
      store.initChat('chat');
      store.updateChat('chat', {
        input: 'original',
        inputHistory: ['history'],
      });
      const draft = store.captureComposerDraft('chat')!;
      if (operation === 'clear') store.clearInput('chat');
      if (operation === 'history') {
        store.navigateHistoryUp('chat');
        store.navigateHistoryDown('chat');
      }
      if (operation === 'attachments')
        store.updateChat('chat', { attachments: [] });
      if (operation === 'replacement') {
        store.removeChat('chat');
        store.initChat('chat');
      }
      expect(draft.replaceInputIfUnchanged('stale')).toBe(false);
      expect(draft.isCurrent()).toBe(false);
    },
  );

  test('rehydrates persisted session metadata', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      'activeChats',
      JSON.stringify([
        {
          sessionId: 'agent:1',
          conversationId: 'conv-1',
          agentSlug: 'planner',
          model: 'sonnet',
          projectSlug: 'proj',
          inputHistory: ['/resume'],
        },
      ]),
    );

    const store = new ActiveChatsStore({ storage });

    const chats = store.getSnapshot();
    expect(Object.keys(chats)).toEqual(['agent:1']);
    expect(chats['agent:1']).toMatchObject({
      inputHistory: ['/resume'],
      agentSlug: 'planner',
      conversationId: 'conv-1',
      conversationOpenPending: true,
      model: 'sonnet',
      projectSlug: 'proj',
      peerChat: undefined,
      peerChatInvalid: false,
    });
  });

  // archive#1795: initChat stamps the real creation time through the
  // store's own clock, not a literal 0 — the floor `latestChatTimestamp`
  // (home-view-model.ts) needs for a chat with no messages yet.
  test("initChat stamps a fresh chat with the store clock's current time as createdAt", () => {
    // A distinct injected clock, deliberately DIFFERENT from the fake system
    // time above it: proves the store threads its own `now` into
    // `createDefaultChatState` rather than relying on that function's own
    // `Date.now` default parameter (which would silently agree with the
    // real/faked system clock and mask a regression where the store forgot
    // to pass its clock through).
    vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));
    const injectedNow = Date.parse('2026-08-02T12:00:00Z');
    const store = new ActiveChatsStore({
      storage: new MemoryStorage(),
      now: () => injectedNow,
    });
    store.initChat('agent:fresh', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Planner Chat',
    });

    expect(store.getSnapshot()['agent:fresh'].createdAt).toBe(injectedNow);
  });

  test('navigates input history and restores unsent input', () => {
    const store = new ActiveChatsStore({ storage: new MemoryStorage() });
    store.initChat('agent:2', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Planner Chat',
    });
    store.addToInputHistory('agent:2', 'first');
    store.addToInputHistory('agent:2', 'second');
    store.updateChat('agent:2', { input: 'draft' });
    expect(store.getSnapshot()['agent:2'].inputHistory).toEqual([
      'first',
      'second',
    ]);

    store.navigateHistoryUp('agent:2');
    expect(store.getSnapshot()['agent:2']).toMatchObject({
      input: 'second',
      historyIndex: 1,
      savedInput: 'draft',
    });

    store.navigateHistoryUp('agent:2');
    expect(store.getSnapshot()['agent:2']).toMatchObject({
      input: 'first',
      historyIndex: 0,
    });

    store.navigateHistoryDown('agent:2');
    expect(store.getSnapshot()['agent:2']).toMatchObject({
      input: 'second',
      historyIndex: 1,
    });

    store.navigateHistoryDown('agent:2');
    expect(store.getSnapshot()['agent:2']).toMatchObject({
      input: 'draft',
      historyIndex: -1,
      savedInput: undefined,
    });
  });

  test('uses the persisted conversation id when ordering ephemeral messages', () => {
    const store = new ActiveChatsStore({
      storage: new MemoryStorage(),
      now: () => 100,
      randomId: () => 'seed',
      getBackendMessages: (agentSlug, conversationId) => {
        expect(agentSlug).toBe('planner');
        expect(conversationId).toBe('conv-42');
        return [{ timestamp: '2026-01-01T00:00:05.000Z' }];
      },
    });

    store.initChat('planner:session', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Planner Chat',
      conversationId: 'conv-42',
    });
    store.addEphemeralMessage('planner:session', {
      role: 'system',
      endsWhen: 'dismissed',
      content: 'queued',
    });

    expect(
      store.getSnapshot()['planner:session'].ephemeralMessages?.[0],
    ).toMatchObject({
      id: 'ephemeral-100-seed',
      content: 'queued',
      ephemeral: true,
      timestamp: new Date('2026-01-01T00:00:05.000Z').getTime() + 1,
    });
  });

  test('a turn-bound notice goes with the turn state it described, and nothing else does', () => {
    const store = new ActiveChatsStore({
      storage: new MemoryStorage(),
      now: () => 100,
      randomId: () => 'seed',
      getBackendMessages: () => [],
    });
    store.initChat('chat', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Chat',
    });
    // A turn is running but has not reported its id yet.
    store.updateChat('chat', { status: 'sending' });
    for (const [endsWhen, content] of [
      ['turn-started', 'Wait for the turn to start'],
      ['turn-idle', 'Send it after the turn finishes'],
      ['next-send', 'Model selected'],
      ['dismissed', 'Not sent'],
    ] as const)
      store.addEphemeralMessage('chat', {
        role: 'system',
        endsWhen,
        content,
      });
    const contents = () =>
      store.getSnapshot().chat.ephemeralMessages?.map((m) => m.content);

    // An unrelated update while nothing changed keeps every notice.
    store.updateChat('chat', { input: 'draft' });
    expect(contents()).toEqual([
      'Wait for the turn to start',
      'Send it after the turn finishes',
      'Model selected',
      'Not sent',
    ]);

    // The turn started: only the notice that waited for that goes.
    store.updateChat('chat', {
      status: 'idle',
      orchestrationTurnOpen: true,
      openTurnId: 'turn-1',
    });
    expect(contents()).toEqual([
      'Send it after the turn finishes',
      'Model selected',
      'Not sent',
    ]);

    // The turn ended: the turn-bound notice goes; the others stay.
    store.updateChat('chat', {
      orchestrationTurnOpen: false,
      openTurnId: undefined,
    });
    expect(contents()).toEqual(['Model selected', 'Not sent']);
  });

  test('reorders queued messages, notifies subscribers, and persists the new order (#613, UX audit T3)', () => {
    const storage = new MemoryStorage();
    const setItemSpy = vi.spyOn(storage, 'setItem');
    const store = new ActiveChatsStore({ storage });
    store.initChat('agent:3', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Planner Chat',
      conversationId: 'conv-3',
    });
    store.updateChat('agent:3', { queuedMessages: ['a', 'b', 'c'] });
    // Drain whatever init/update already scheduled so the assertion below
    // isolates reorder's own (lack of) persist scheduling.
    vi.runAllTimers();
    setItemSpy.mockClear();

    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.reorderQueuedMessage('agent:3', 0, 2);

    expect(store.getSnapshot()['agent:3'].queuedMessages).toEqual([
      'b',
      'c',
      'a',
    ]);
    // Subscribers still re-render on reorder...
    expect(listener).toHaveBeenCalledTimes(1);

    //.and, since made the queue persisted content, reorder now
    // schedules a write like its sibling remove/edit/clear mutators. This
    // assertion previously pinned the opposite, which was correct only while
    // the queue was session-local: a reload otherwise restores an order the
    // user has already changed.
    vi.runAllTimers();
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(String(setItemSpy.mock.calls[0]?.[1])).toContain('"b","c","a"');

    unsubscribe();
  });

  test('ignores reorder for an unknown session', () => {
    const store = new ActiveChatsStore({ storage: new MemoryStorage() });
    expect(() =>
      store.reorderQueuedMessage('missing-session', 0, 1),
    ).not.toThrow();
  });

  test('persists only conversation-backed sessions after debounced updates', () => {
    const storage = new MemoryStorage();
    const store = new ActiveChatsStore({ storage });
    store.initChat('draft:1', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Draft',
    });
    store.initChat('chat:1', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Saved',
      conversationId: 'conv-1',
    });
    store.updateChat('chat:1', { model: 'sonnet' });

    vi.runAllTimers();

    expect(JSON.parse(storage.getItem('activeChats') || '[]')).toEqual([
      expect.objectContaining({
        sessionId: 'chat:1',
        conversationId: 'conv-1',
        model: 'sonnet',
      }),
    ]);
  });

  test('persists canonical conversation identity synchronously', () => {
    const storage = new MemoryStorage();
    const store = new ActiveChatsStore({ storage });
    store.initChat('runtime:1', {
      agentSlug: 'claude',
      agentName: 'Claude Runtime',
      title: 'Runtime chat',
      provider: 'claude',
    });

    store.assignConversationId('runtime:1', 'runtime:1');

    expect(JSON.parse(storage.getItem('activeChats') || '[]')).toEqual([
      expect.objectContaining({
        sessionId: 'runtime:1',
        conversationId: 'runtime:1',
        provider: 'claude',
      }),
    ]);
  });

  // archive#1311 a snooze set while a brand-new chat's
  // `HomeWorkItem.id` still reads as its local store key (no conversationId
  // yet) must not silently detach the moment `assignConversationId` flips
  // the canonical id over to the server-assigned conversationId.
  test('assignConversationId migrates an existing snooze from the pre-promotion store key to the new conversationId', () => {
    vi.stubGlobal('localStorage', new MemoryLocalStorage());
    const now = Date.now();
    writeSnooze('draft:1', now + 30 * 60 * 1000, now);

    const storage = new MemoryStorage();
    const store = new ActiveChatsStore({ storage });
    store.initChat('draft:1', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Draft',
    });

    store.assignConversationId('draft:1', 'conv-999');

    const snoozes = readSnoozes(now);
    expect(snoozes['conv-999']).toBeDefined();
    expect(snoozes['draft:1']).toBeUndefined();
  });

  test('assignConversationId carries a draft pin over to the promoted conversation', () => {
    vi.stubGlobal('localStorage', new MemoryLocalStorage());
    const store = new ActiveChatsStore({ storage: new MemoryStorage() });
    store.initChat('draft:pin', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Draft',
    });
    pinInboxItem({ id: 'draft:pin' });
    const previous = readInboxPins()['draft:pin'];

    store.assignConversationId('draft:pin', 'conversation-pinned');

    const pins = readInboxPins();
    expect(isInboxPinned({ id: 'draft:pin' }, pins)).toBe(false);
    expect(pins['conversation-pinned']).toEqual(previous);
  });

  // No live snooze under the old key: assignConversationId must not
  // fabricate one under the new key either.
  test('assignConversationId is a no-op for snoozing when nothing was snoozed under the old key', () => {
    vi.stubGlobal('localStorage', new MemoryLocalStorage());
    const now = Date.now();

    const storage = new MemoryStorage();
    const store = new ActiveChatsStore({ storage });
    store.initChat('draft:2', {
      agentSlug: 'planner',
      agentName: 'Planner',
      title: 'Draft',
    });

    store.assignConversationId('draft:2', 'conv-888');

    const snoozes = readSnoozes(now);
    expect(snoozes['conv-888']).toBeUndefined();
    expect(snoozes['draft:2']).toBeUndefined();
  });
});

// The previous round's test called
// `serializeActiveChats`/`hydrateActiveChats` DIRECTLY, which bypasses the
// store's persistence decision entirely — so it passed while enqueueing a
// follow-up called `notify(false)` and scheduled no write at all. These drive
// the real store against a real storage double, which is the only place the
// defect was observable.
describe('ActiveChatsStore queued follow-up retention (UX audit T3)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
    });
    ({ ActiveChatsStore } = await import('../contexts/active-chats-store'));
  });
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function storeWith(storage: MemoryStorage) {
    const store = new ActiveChatsStore({ storage });
    store.initChat('agent:q', {
      agentSlug: 'claude',
      agentName: 'Claude Code',
      title: 'New chat',
      conversationId: 'conv-q',
    });
    vi.advanceTimersByTime(400);
    return store;
  }

  test('enqueueing a follow-up schedules a write a new store hydrates', () => {
    const storage = new MemoryStorage();
    const store = storeWith(storage);

    store.updateChat('agent:q', {
      queuedMessages: ['and then run the tests'],
    });
    vi.advanceTimersByTime(400);

    const restored = new ActiveChatsStore({ storage });
    expect(restored.getSnapshot()['agent:q']?.queuedMessages).toEqual([
      'and then run the tests',
    ]);
  });

  test('a recorded drain refusal survives with the message it is holding', () => {
    const storage = new MemoryStorage();
    const store = storeWith(storage);

    store.updateChat('agent:q', {
      queuedMessages: ['keep this follow-up'],
      queuedMessageFailure: {
        message: 'This conversation was started without a workspace.',
        code: 'continuation_workspace_unbound',
        at: 1,
      },
    });
    vi.advanceTimersByTime(400);

    const restored = new ActiveChatsStore({ storage });
    const chat = restored.getSnapshot()['agent:q'];
    expect(chat?.queuedMessages).toEqual(['keep this follow-up']);
    expect(chat?.queuedMessageFailure?.code).toBe(
      'continuation_workspace_unbound',
    );
  });

  // archive#3706: a Dismiss writes ONLY `unsentMessages`, and
  // that field was missing from mergeChatUpdates' shouldPersist list — so the
  // dismiss scheduled no storage write and a dismissed row RESURRECTED on
  // reload. Driven through the real store because that is the only layer the
  // defect was observable at (the direct serialize/hydrate tests passed
  // throughout, same as the note above).
  test('recording and dismissing an unsent record both persist', () => {
    const storage = new MemoryStorage();
    const store = storeWith(storage);

    store.updateChat('agent:q', {
      unsentMessages: [
        { id: 'u-1', content: 'refused text', reason: 'Refused.', at: 1 },
        { id: 'u-2', content: 'second refused', reason: 'Refused.', at: 2 },
      ],
    });
    vi.advanceTimersByTime(400);
    expect(
      new ActiveChatsStore({ storage }).getSnapshot()['agent:q']
        ?.unsentMessages,
    ).toHaveLength(2);

    // The dismiss: exactly what UnsentMessages.tsx writes — this field alone.
    store.updateChat('agent:q', {
      unsentMessages: [
        { id: 'u-2', content: 'second refused', reason: 'Refused.', at: 2 },
      ],
    });
    vi.advanceTimersByTime(400);

    const restored = new ActiveChatsStore({ storage });
    expect(
      restored.getSnapshot()['agent:q']?.unsentMessages?.map((r) => r.id),
    ).toEqual(['u-2']);
  });

  test('editing, reordering, removing and clearing the queue all persist', () => {
    const storage = new MemoryStorage();
    const store = storeWith(storage);
    store.updateChat('agent:q', { queuedMessages: ['one', 'two'] });
    vi.advanceTimersByTime(400);

    store.editQueuedMessage('agent:q', 1, 'two-edited');
    vi.advanceTimersByTime(400);
    expect(
      new ActiveChatsStore({ storage }).getSnapshot()['agent:q']
        ?.queuedMessages,
    ).toEqual(['one', 'two-edited']);

    store.reorderQueuedMessage('agent:q', 0, 1);
    vi.advanceTimersByTime(400);
    expect(
      new ActiveChatsStore({ storage }).getSnapshot()['agent:q']
        ?.queuedMessages,
    ).toEqual(['two-edited', 'one']);

    store.removeQueuedMessage('agent:q', 0);
    vi.advanceTimersByTime(400);
    expect(
      new ActiveChatsStore({ storage }).getSnapshot()['agent:q']
        ?.queuedMessages,
    ).toEqual(['one']);

    store.clearQueue('agent:q');
    vi.advanceTimersByTime(400);
    expect(
      new ActiveChatsStore({ storage }).getSnapshot()['agent:q']
        ?.queuedMessages,
    ).toEqual([]);
  });

  test('the queue is bounded by count, oldest first, and says what it dropped', () => {
    const storage = new MemoryStorage();
    const store = storeWith(storage);

    store.updateChat('agent:q', {
      queuedMessages: Array.from({ length: 52 }, (_, i) => `msg-${i}`),
    });
    vi.advanceTimersByTime(400);

    const chat = store.getSnapshot()['agent:q'];
    expect(chat?.queuedMessages).toHaveLength(50);
    expect(chat?.queuedMessages?.[0]).toBe('msg-2');
    expect(chat?.queuedMessages?.at(-1)).toBe('msg-51');
    const notice = chat?.ephemeralMessages?.at(-1)?.content ?? '';
    expect(notice).toContain('oldest 2 were removed');
    expect(notice).toContain('msg-0');
    expect(notice).toContain('msg-1');
  });

  test('the queue is bounded by size, and never discards the only message', () => {
    const storage = new MemoryStorage();
    const store = storeWith(storage);

    store.updateChat('agent:q', {
      queuedMessages: ['x'.repeat(40_000), 'y'.repeat(40_000)],
    });
    vi.advanceTimersByTime(400);
    expect(store.getSnapshot()['agent:q']?.queuedMessages).toEqual([
      'y'.repeat(40_000),
    ]);

    store.updateChat('agent:q', { queuedMessages: ['z'.repeat(200_000)] });
    expect(store.getSnapshot()['agent:q']?.queuedMessages).toHaveLength(1);
  });

  // The latch was store-wide, so a write
  // that failed while no chat held a queue consumed it, and every queue
  // created afterwards stayed silent until some write happened to succeed.
  test('a queue created after the first refused write is still told', () => {
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const store = new ActiveChatsStore({ storage: refusing });
    // The first refused write happens with NO queue anywhere.
    store.initChat('agent:q', {
      agentSlug: 'claude',
      agentName: 'Claude Code',
      title: 'New chat',
      conversationId: 'conv-q',
    });
    vi.advanceTimersByTime(400);
    expect(
      (store.getSnapshot()['agent:q']?.ephemeralMessages ?? []).length,
    ).toBe(0);

    // Only now does this chat acquire a queue.
    store.updateChat('agent:q', { queuedMessages: ['unsaved follow-up'] });
    vi.advanceTimersByTime(400);

    const notices = (
      store.getSnapshot()['agent:q']?.ephemeralMessages ?? []
    ).map((message) => message.content);
    expect(
      notices.some((text) => /will not survive a reload/i.test(text ?? '')),
    ).toBe(true);
    expect(
      notices.filter((text) => /will not survive a reload/i.test(text ?? ''))
        .length,
    ).toBe(1);
  });

  test('a second chat that acquires a queue mid-failure-run is told too', () => {
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const store = new ActiveChatsStore({ storage: refusing });
    for (const id of ['agent:a', 'agent:b']) {
      store.initChat(id, {
        agentSlug: 'claude',
        agentName: 'Claude Code',
        title: 'New chat',
        conversationId: `conv-${id}`,
      });
    }
    store.updateChat('agent:a', { queuedMessages: ['first'] });
    vi.advanceTimersByTime(400);
    store.updateChat('agent:b', { queuedMessages: ['second'] });
    vi.advanceTimersByTime(400);

    for (const id of ['agent:a', 'agent:b']) {
      const notices = (store.getSnapshot()[id]?.ephemeralMessages ?? []).map(
        (message) => message.content,
      );
      expect(
        notices.filter((text) => /will not survive a reload/i.test(text ?? ''))
          .length,
      ).toBe(1);
    }
  });

  test('a refused write is reported in the chat holding the queue, not only the console', () => {
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const store = new ActiveChatsStore({ storage: refusing });
    store.initChat('agent:q', {
      agentSlug: 'claude',
      agentName: 'Claude Code',
      title: 'New chat',
      conversationId: 'conv-q',
    });
    store.updateChat('agent:q', { queuedMessages: ['unsaved follow-up'] });
    vi.advanceTimersByTime(400);

    const notices = (
      store.getSnapshot()['agent:q']?.ephemeralMessages ?? []
    ).map((message) => message.content);
    expect(
      notices.some((text) => /will not survive a reload/i.test(text)),
    ).toBe(true);
  });
});

/**
 * archive#3782/archive#3765. `?chat=` and sessionStorage must name the SAME chat, so
 * the id the dock stamps and the id the serializer persists come from one
 * derivation rather than from two call sites that each pick a fallback.
 */
describe('activeChatDurableId', () => {
  test('is the conversation id once the first successful turn promoted the chat', async () => {
    const { activeChatDurableId, serializeActiveChats } = await import(
      '../contexts/active-chats-state'
    );
    const promoted = {
      'claude:1787505679249': {
        conversationId: 'claude:1787505679249',
        agentSlug: 'claude',
        messages: [],
      },
    } as never;

    expect(
      activeChatDurableId('claude:1787505679249', {
        conversationId: 'claude:1787505679249',
      }),
    ).toBe('claude:1787505679249');
    expect(serializeActiveChats(promoted)).toHaveLength(1);
  });

  test('falls back to the session id — never null — for a chat with no conversation yet', async () => {
    const { activeChatDurableId, serializeActiveChats } = await import(
      '../contexts/active-chats-state'
    );

    expect(activeChatDurableId('claude:1787505679249', undefined)).toBe(
      'claude:1787505679249',
    );
    expect(
      activeChatDurableId('claude:1787505679249', { conversationId: '' }),
    ).toBe('claude:1787505679249');
    // The unpromoted chat is deliberately NOT persisted: a durable identity is
    // what makes it restorable, and it does not have one yet.
    expect(
      serializeActiveChats({
        'claude:1787505679249': { agentSlug: 'claude', messages: [] },
      } as never),
    ).toEqual([]);
  });
});

/**
 * #6116: open chats belong to the Station they were opened on. A host chat
 * carries no Station identity of its own, so before this a chat opened on
 * one Station stayed listed — its title in the dock — after switching to
 * another.
 */
describe('ActiveChatsStore.switchStation', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', new MemoryLocalStorage());
    ({ ActiveChatsStore } = await import('../contexts/active-chats-store'));
  });

  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const open = (
    store: InstanceType<typeof ActiveChatsStore>,
    key: string,
    title: string,
  ) =>
    store.initChat(key, {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title,
      conversationId: `conv-${key}`,
    });
  const titles = (store: InstanceType<typeof ActiveChatsStore>) =>
    Object.values(store.getSnapshot()).map((chat) => chat.title);

  test("another Station shows none of this one's chats, and switching back restores them", () => {
    const storage = new MemoryLocalStorage();
    const store = new ActiveChatsStore({ storage });
    store.switchStation('ns-a');
    open(store, 'a1', 'Release notes on A');
    open(store, 'a2', 'Deploy on A');
    const removed: string[] = [];
    store.onChatRemoved((key) => removed.push(key));

    store.switchStation('ns-b');
    expect(titles(store)).toEqual([]);
    open(store, 'b1', 'Triage on B');

    store.switchStation('ns-a');
    expect(titles(store)).toEqual(['Release notes on A', 'Deploy on A']);
    // Put away, not closed: nothing that closing a chat tears down ran.
    expect(removed).toEqual([]);

    store.switchStation('ns-b');
    expect(titles(store)).toEqual(['Triage on B']);
  });

  test('text typed but not sent on one Station is still there after a round trip', () => {
    const store = new ActiveChatsStore({ storage: new MemoryLocalStorage() });
    store.switchStation('ns-a');
    open(store, 'a1', 'Release notes on A');
    store.updateChat('a1', { input: 'half a thought' });
    store.switchStation('ns-b');
    store.switchStation('ns-a');
    expect(store.getSnapshot().a1?.input).toBe('half a thought');
    // Re-opened against the Station, not frozen as it was put away.
    expect(store.getSnapshot().a1?.conversationOpenPending).toBe(true);
  });

  test('re-verifying the same Station keeps its chats exactly as they are', () => {
    const storage = new MemoryLocalStorage();
    const store = new ActiveChatsStore({ storage });
    store.switchStation('ns-a');
    open(store, 'a1', 'Release notes on A');
    const before = store.getSnapshot();
    store.switchStation('ns-a');
    expect(store.getSnapshot()).toBe(before);
  });

  test('the first Station a document verifies adopts what it already holds', () => {
    // Saved before owners were recorded, or a reload of the same Station.
    const storage = new MemoryLocalStorage();
    storage.setItem(
      'activeChats',
      JSON.stringify([
        { sessionId: 'a1', conversationId: 'conv-a1', agentSlug: 'assistant' },
      ]),
    );
    const store = new ActiveChatsStore({ storage });
    store.switchStation('ns-a');
    expect(Object.keys(store.getSnapshot())).toEqual(['a1']);
  });

  test('a reload straight after a switch restores the entered Station, not the one left', () => {
    const storage = new MemoryLocalStorage();
    const store = new ActiveChatsStore({ storage });
    store.switchStation('ns-a');
    open(store, 'a1', 'Release notes on A');
    store.switchStation('ns-b');
    // No debounce elapses: the reload is immediate.
    const reloaded = new ActiveChatsStore({ storage });
    reloaded.switchStation('ns-b');
    expect(Object.keys(reloaded.getSnapshot())).toEqual([]);
    reloaded.switchStation('ns-a');
    expect(Object.keys(reloaded.getSnapshot())).toEqual(['a1']);
  });

  test('a refused write leaves the stored owner matching the stored list, so a reload swaps again instead of adopting', () => {
    const storage = new MemoryLocalStorage();
    const store = new ActiveChatsStore({ storage });
    store.switchStation('ns-a');
    open(store, 'a1', 'Release notes on A');
    vi.runAllTimers();
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      if (key === 'activeChats') throw new Error('QuotaExceededError');
      setItem(key, value);
    };
    store.switchStation('ns-b');
    expect(titles(store)).toEqual([]);
    // A re-verify of the same Station in this tab changes nothing.
    open(store, 'b1', 'Triage on B');
    store.switchStation('ns-b');
    expect(titles(store)).toEqual(['Triage on B']);
    storage.setItem = setItem;
    // The tab reloads with A's chats still under `activeChats`.
    const reloaded = new ActiveChatsStore({ storage });
    reloaded.switchStation('ns-b');
    expect(titles(reloaded)).toEqual([]);
    reloaded.switchStation('ns-a');
    expect(titles(reloaded)).toEqual(['Release notes on A']);
  });

  test('a later save that gets through records its owner with it', () => {
    const storage = new MemoryLocalStorage();
    const store = new ActiveChatsStore({ storage });
    store.switchStation('ns-a');
    open(store, 'a1', 'Release notes on A');
    vi.runAllTimers();
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      if (key === 'activeChats') throw new Error('QuotaExceededError');
      setItem(key, value);
    };
    store.switchStation('ns-b');
    storage.setItem = setItem;
    // Space frees up; B's next change is saved by the ordinary debounce.
    open(store, 'b1', 'Triage on B');
    vi.runAllTimers();
    const reloaded = new ActiveChatsStore({ storage });
    reloaded.switchStation('ns-b');
    expect(titles(reloaded)).toEqual(['Triage on B']);
    reloaded.switchStation('ns-a');
    expect(titles(reloaded)).toEqual(['Release notes on A']);
  });

  test("a refused stash write still brings this tab's chats back", () => {
    const storage = new MemoryLocalStorage();
    const store = new ActiveChatsStore({ storage });
    store.switchStation('ns-a');
    open(store, 'a1', 'Release notes on A');
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      if (key.startsWith('activeChats.station:'))
        throw new Error('QuotaExceededError');
      setItem(key, value);
    };
    store.switchStation('ns-b');
    store.switchStation('ns-a');
    expect(titles(store)).toEqual(['Release notes on A']);
  });
});
