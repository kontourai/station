/** @vitest-environment jsdom */

import { beforeEach, describe, expect, test, vi } from 'vitest';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { portableDraftsStore } from '../contexts/portable-drafts-store';
import type { FileAttachment } from '../types';

const image = (name: string): FileAttachment => ({
  id: name,
  name,
  type: 'image/png',
  size: 3,
  data: 'abc',
});

const OWNER = 'env=home|person=human:local:operator';
const GUEST = 'env=home|person=human:account:sam';

describe('chatDraftsStore', () => {
  beforeEach(() => {
    localStorage.clear();
    chatDraftsStore.setPerson(undefined);
    chatDraftsStore.setPerson(OWNER);
    vi.restoreAllMocks();
  });

  /** What is stored for the person of these tests. */
  const own = (
    stored = localStorage.getItem('station:chat-drafts:v1') ?? '{}',
  ) => JSON.parse(stored).people[OWNER];

  const openTab = async (person: string | null = OWNER) => {
    vi.resetModules();
    const { chatDraftsStore: chat } = await import(
      '../contexts/chat-drafts-store'
    );
    if (person) chat.setPerson(person);
    const { portableDraftsStore: prompts } = await import(
      '../contexts/portable-drafts-store'
    );
    return { chat, prompts };
  };

  test('autosave keeps a prompt saved by another tab before the first prompt read', async () => {
    const { chat: reader } = await openTab();
    const saved = await portableDraftsStore.stash(
      'Review',
      'Check this chart',
      [image('chart.png')],
    );
    reader.set('another', 'Still editing');
    const stored = own();
    expect(stored.sessions.another.text).toBe('Still editing');
    expect(stored.portable).toEqual([saved]);

    const { prompts: unopened } = await openTab();
    expect(unopened.getSnapshot()).toEqual([saved]);
    expect(unopened.getSnapshot()[0].attachments).toEqual([image('chart.png')]);
  });

  test('an unrelated edit in a stale tab cannot restore cleared text or prompts', async () => {
    const first = await openTab();
    first.chat.set('discard', 'clear me');
    first.chat.setActivityDraft('station-a', 'chat', 'clear here too');
    await first.prompts.stash('discard', 'old', []);
    const stale = await openTab();
    first.chat.clear('discard');
    first.chat.clearActivityDraft('station-a', 'chat');
    first.prompts.clear();
    first.chat.setActivityDraft('station-b', 'chat', 'keep me');
    await first.prompts.stash('keep', 'new', []);
    stale.chat.set('other', 'a new message');
    const cold = await openTab();
    expect(cold.chat.get('discard')).toBe('');
    expect(cold.chat.get('other')).toBe('a new message');
    expect(cold.chat.getActivityDraft('station-a', 'chat')).toBe('');
    expect(cold.chat.getActivityDraft('station-b', 'chat')).toBe('keep me');
    expect(cold.prompts.getSnapshot().map((draft) => draft.text)).toEqual([
      'new',
    ]);
  });

  test('a stale tab never writes through a failed read or drops unsaved text', async () => {
    const first = await openTab();
    const stale = await openTab();
    first.chat.set('safe', 'other tab');
    const get = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new DOMException('Cannot read', 'SecurityError');
      });
    try {
      stale.chat.set('mine', 'in memory');
      await expect(
        stale.prompts.stash('blocked', 'unwritten', []),
      ).rejects.toThrow();
    } finally {
      get.mockRestore();
    }
    await stale.prompts.stash('saved', 'separate', []);
    expect(stale.chat.get('mine')).toBe('in memory');
    const cold = await openTab();
    expect(cold.chat.get('safe')).toBe('other tab');
    expect(cold.prompts.getSnapshot().map((draft) => draft.text)).toEqual([
      'separate',
    ]);
  });

  test('a refused automatic write stays editable while another tab clears its draft', async () => {
    const first = await openTab();
    first.chat.set('discard', 'discard me');
    const other = await openTab();
    const blocked = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('Full', 'QuotaExceededError');
      });
    try {
      other.chat.set('edit', 'keep working');
    } finally {
      blocked.mockRestore();
    }
    first.chat.clear('discard');
    await other.prompts.stash('name', 'copy', []);
    expect(other.chat.get('edit')).toBe('keep working');
    other.chat.set('edit', 'keep working here');
    const cold = await openTab();
    expect(cold.chat.get('discard')).toBe('');
    expect(cold.chat.get('edit')).toBe('keep working here');
    expect(cold.prompts.getSnapshot()).toMatchObject([{ name: 'name' }]);
  });

  test('a deferred image cannot overwrite a newer prompt saved in the same millisecond', async () => {
    const first = await openTab();
    const other = await openTab();
    vi.spyOn(Date, 'now').mockReturnValue(100);
    await first.prompts.stash(
      'old',
      'discarded',
      [image('old.png')],
      async (file) => {
        other.prompts.clear();
        await other.prompts.stash('new', 'keep', [image('new.png')]);
        return file;
      },
    );
    const cold = await openTab();
    expect(cold.prompts.getSnapshot()).toMatchObject([
      { name: 'new', attachments: [{ name: 'new.png' }] },
    ]);
  });

  test('chat and Station-scoped Activity drafts survive fresh reads and clear after send', async () => {
    chatDraftsStore.set('session-a', 'unsent message');
    chatDraftsStore.setActivityDraft(
      'https://station-a.example',
      'same-session',
      'A follow-up',
    );
    chatDraftsStore.setActivityDraft(
      'https://station-b.example',
      'same-session',
      'B follow-up',
    );
    const { chat: reloaded } = await openTab();
    expect(reloaded.get('session-a')).toBe('unsent message');
    expect(
      reloaded.getActivityDraft('https://station-a.example', 'same-session'),
    ).toBe('A follow-up');
    expect(
      reloaded.getActivityDraft('https://station-b.example', 'same-session'),
    ).toBe('B follow-up');
    expect(Object.keys(reloaded.getSnapshot())).toEqual(['session-a']);

    reloaded.clear('session-a');
    reloaded.clearActivityDraft('https://station-a.example', 'same-session');
    const { chat: afterSend } = await openTab();
    expect(afterSend.get('session-a')).toBe('');
    expect(
      afterSend.getActivityDraft('https://station-a.example', 'same-session'),
    ).toBe('');
    expect(
      afterSend.getActivityDraft('https://station-b.example', 'same-session'),
    ).toBe('B follow-up');
    // The statically imported instance still holds the draft in memory.
    chatDraftsStore.clear('session-a');
    chatDraftsStore.clearActivityDraft(
      'https://station-a.example',
      'same-session',
    );
    chatDraftsStore.clearActivityDraft(
      'https://station-b.example',
      'same-session',
    );
  });

  test.each([1, 0, -60_000])(
    'keeps every draft across reload, however many (clock step %i ms)',
    async (step) => {
      const { chat, prompts } = await openTab();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(200_000);
      const write = async (id: string) => {
        chat.set(id, id);
        chat.setActivityDraft('station-a', id, id);
        await prompts.stash(id, id, []);
      };
      try {
        for (let index = 0; index < 20; index++) {
          clock.mockReturnValue(200_000 + (step === 0 ? 0 : index));
          await write(`draft-${index}`);
        }
        const now = step === 0 ? 200_000 : 200_019;
        clock.mockReturnValue(now + step);
        chat.set('draft-0', 'revised');
        chat.setActivityDraft('station-a', 'draft-0', 'revised');
        await write('first');
        clock.mockReturnValue(now + 2 * step);
        await write('second');
      } finally {
        clock.mockRestore();
      }
      for (const tab of [{ chat, prompts }, await openTab()]) {
        expect(Object.keys(tab.chat.getSnapshot())).toHaveLength(22);
        for (const [id, expected] of [
          ['second', 'second'],
          ['first', 'first'],
          ['draft-0', 'revised'],
          ['draft-1', 'draft-1'],
          ['draft-2', 'draft-2'],
        ] as const) {
          expect.soft(tab.chat.get(id)).toBe(expected);
          expect
            .soft(tab.chat.getActivityDraft('station-a', id))
            .toBe(expected);
        }
        const saved = tab.prompts.getSnapshot();
        expect(saved).toHaveLength(22);
        expect
          .soft(saved.slice(0, 2).map((draft) => draft.name))
          .toEqual(['second', 'first']);
        expect.soft(saved.at(-1)?.name).toBe('draft-0');
      }
    },
  );

  const long = `${'x'.repeat(200_000)} the last words`;

  test('a long text comes back whole after a reload, also as a saved draft', async () => {
    chatDraftsStore.set('session-a', long);
    chatDraftsStore.setActivityDraft('station-a', 'thread', long);
    await portableDraftsStore.stash('Log', long, []);
    const tab = await openTab();
    expect(tab.chat.get('session-a')).toBe(long);
    expect(tab.chat.getActivityDraft('station-a', 'thread')).toBe(long);
    expect(tab.prompts.getSnapshot()[0].text).toBe(long);
  });

  test('a text without room says so, and leaves the other drafts alone', async () => {
    chatDraftsStore.set('other', 'still here');
    const setItem = Storage.prototype.setItem;
    const full = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(function (this: Storage, key, value) {
        if (value.length > 100_000)
          throw new DOMException('no room', 'QuotaExceededError');
        setItem.call(this, key, value);
      });
    try {
      chatDraftsStore.set('session-a', long);
      expect(chatDraftsStore.get('session-a')).toBe(long);
      expect(chatDraftsStore.hasNoRoom('session-a')).toBe(true);
      expect(chatDraftsStore.hasNoRoom('other')).toBe(false);
      await expect(portableDraftsStore.stash('Log', long, [])).rejects.toThrow(
        'Draft storage unavailable',
      );
      expect((await openTab()).chat.get('other')).toBe('still here');
      chatDraftsStore.set('session-a', 'short again');
      expect(chatDraftsStore.hasNoRoom('session-a')).toBe(false);
    } finally {
      full.mockRestore();
    }
  });

  test('deleting a saved draft makes room for the text that had none', async () => {
    await portableDraftsStore.stash('Old log', 'y'.repeat(150_000), []);
    const setItem = Storage.prototype.setItem;
    const full = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(function (this: Storage, key, value) {
        if (value.length > 250_000)
          throw new DOMException('no room', 'QuotaExceededError');
        setItem.call(this, key, value);
      });
    try {
      chatDraftsStore.set('session-a', long);
      expect(chatDraftsStore.hasNoRoom('session-a')).toBe(true);
      const [old] = portableDraftsStore.getSnapshot();
      portableDraftsStore.remove(old.id);
      expect(portableDraftsStore.getSnapshot()).toEqual([]);
      expect(chatDraftsStore.hasNoRoom('session-a')).toBe(false);
      expect((await openTab()).chat.get('session-a')).toBe(long);
      // Its room is taken now: it can't come back, and nothing else goes.
      expect(() => portableDraftsStore.putBack(old, 0)).toThrow();
      expect((await openTab()).chat.get('session-a')).toBe(long);
    } finally {
      full.mockRestore();
    }
  });

  test('persists text before image encoding and classifies an encoding failure', async () => {
    const writes: string[] = [];
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      writes.push(value);
      setItem.call(this, key, value);
    });

    await portableDraftsStore.stash(
      'Crash-safe prompt',
      'words survive',
      [image('broken.png')],
      async () => {
        throw new Error('decode failed');
      },
    );

    const firstWrite = own(writes[0]);
    expect(firstWrite.portable[0]).toMatchObject({
      text: 'words survive',
      attachments: [],
      unreadableImageNames: [],
    });
    expect(portableDraftsStore.getSnapshot()[0]).toMatchObject({
      text: 'words survive',
      unreadableImageNames: ['broken.png'],
    });
  });

  test('keeps dropped and unreadable names distinct', async () => {
    // Five images fit in a stash; the sixth is dropped by name.
    const attachments = Array.from({ length: 6 }, (_, index) =>
      image(`image-${index}.png`),
    );
    const draft = await portableDraftsStore.stash(
      'Image outcomes',
      'prompt',
      attachments,
      async (attachment) => {
        if (attachment.name === 'image-0.png') throw new Error('bad bytes');
        return attachment;
      },
    );
    expect(draft.unreadableImageNames).toEqual(['image-0.png']);
    expect(draft.droppedImageNames).toEqual(['image-5.png']);
  });

  // A reload into a newer build reads whatever an older one wrote. One
  // attachment entry in another shape used to reach the composer and throw
  // inside render (`type.startsWith`), taking the chat pane down with it.
  test('drops portable draft attachments that are not the shape the composer reads', async () => {
    localStorage.setItem(
      'station:chat-drafts:v1',
      JSON.stringify({
        sessions: {},
        people: {
          [OWNER]: {
            portable: [
              {
                id: 'p1',
                name: 'old build',
                text: 'kept',
                createdAt: 1,
                attachments: [
                  image('good.png'),
                  { name: 'bad.png' },
                  'x',
                  null,
                ],
                droppedImageNames: ['a.png', 5],
                unreadableImageNames: [{}],
              },
            ],
          },
        },
      }),
    );
    const { prompts: reloaded } = await openTab();
    const [draft] = reloaded.getSnapshot();
    expect(draft?.text).toBe('kept');
    expect(draft?.attachments).toEqual([image('good.png')]);
    expect(draft?.droppedImageNames).toEqual(['a.png']);
    expect(draft?.unreadableImageNames).toEqual([]);
  });

  test.each([false, true])(
    'a refused save leaves all twenty prompts intact and retries once (image: %s)',
    async (includeImage) => {
      for (let i = 0; i < 20; i++)
        await portableDraftsStore.stash(`entry-${i}`, 'saved', []);
      const before = portableDraftsStore.getSnapshot();
      const key = 'station:chat-drafts:v1';
      const original = localStorage.getItem(key);
      const attachments = includeImage ? [image('diagram.png')] : [];
      const save = () =>
        portableDraftsStore.stash('Review', 'words', attachments);
      const write = Storage.prototype.setItem;
      const storage = vi
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation(function (this: Storage, name, value) {
          if (name === key && (!includeImage || value.includes('diagram.png')))
            throw new DOMException('Storage full', 'QuotaExceededError');
          write.call(this, name, value);
        });
      try {
        await expect(save()).rejects.toThrow();
        expect(portableDraftsStore.getSnapshot()).toBe(before);
        expect(localStorage.getItem(key)).toBe(original);
      } finally {
        storage.mockRestore();
      }
      // An unrelated automatic write must not flush a rejected prompt.
      chatDraftsStore.set('ordinary', 'other text');
      expect(own().portable).toEqual(before);
      await save();
      const reloaded = await openTab();
      const saved = reloaded.prompts.getSnapshot();
      expect(saved).toHaveLength(before.length + 1);
      expect(saved[0]).toMatchObject({
        name: 'Review',
        text: 'words',
        attachments,
      });
      expect(saved.slice(1)).toEqual(before);
      expect(reloaded.chat.get('ordinary')).toBe('other text');
    },
  );

  test('portable records structurally cannot carry execution selection', async () => {
    const draft = await portableDraftsStore.stash('Portable', 'move me', []);
    for (const key of [
      'model',
      'engine',
      'provider',
      'connectionId',
      'agentConnectionId',
    ]) {
      expect(draft).not.toHaveProperty(key);
    }
  });

  test('drafts belong to the person who wrote them', async () => {
    chatDraftsStore.set('shared', 'words of one');
    chatDraftsStore.setActivityDraft('station-a', 'thread', 'and more');
    await portableDraftsStore.stash('Mine', 'saved by one', []);

    chatDraftsStore.setPerson(GUEST);
    expect(chatDraftsStore.getSnapshot()).toEqual({});
    expect(chatDraftsStore.getActivityDraft('station-a', 'thread')).toBe('');
    expect(portableDraftsStore.getSnapshot()).toEqual([]);
    chatDraftsStore.set('shared', 'words of the other');

    for (const [person, text, saved] of [
      [OWNER, 'words of one', 1],
      [GUEST, 'words of the other', 0],
    ] as const) {
      const tab = await openTab(person);
      expect(tab.chat.get('shared')).toBe(text);
      expect(tab.prompts.getSnapshot()).toHaveLength(saved);
    }
  });

  test('nobody confirmed: nothing is offered or stored, and what is typed waits', async () => {
    chatDraftsStore.set('chat', 'written before');
    const tab = await openTab(null);
    expect(tab.chat.get('chat')).toBe('');
    const stored = localStorage.getItem('station:chat-drafts:v1');
    tab.chat.set('chat', 'typed meanwhile');
    expect(localStorage.getItem('station:chat-drafts:v1')).toBe(stored);
    tab.chat.setPerson(OWNER);
    expect(tab.chat.get('chat')).toBe('typed meanwhile');
    // The earlier text of the same box is not lost either.
    expect(tab.prompts.getSnapshot().map(({ text }) => text)).toEqual([
      'written before',
    ]);
    // Not known again, and then somebody else: theirs is empty.
    tab.chat.setPerson(undefined);
    tab.chat.set('chat', 'typed without a name');
    tab.chat.setPerson(GUEST);
    expect(tab.chat.get('chat')).toBe('');
  });

  test('drafts without a name are the Station owner’s to look through', async () => {
    const legacy = {
      sessions: { chat: { text: 'an unsent text', updatedAt: 2 } },
      activitySessions: {},
      portable: [
        {
          id: 'p1',
          name: 'A prompt',
          text: 'a saved text',
          createdAt: 1,
          attachments: [],
          droppedImageNames: [],
          unreadableImageNames: [],
        },
      ],
    };
    localStorage.setItem('station:chat-drafts:v1', JSON.stringify(legacy));
    const guest = await openTab(GUEST);
    expect(guest.prompts.getSnapshot()).toEqual([]);
    guest.chat.set('other', 'a word');

    const owner = await openTab(OWNER);
    expect(owner.chat.getSnapshot()).toEqual({});
    expect(
      owner.prompts
        .getSnapshot()
        .map(({ text, fromBefore }) => [text, fromBefore]),
    ).toEqual([
      ['a saved text', true],
      ['an unsent text', true],
    ]);
    // The chat it stood in says where it is now, until it is taken out.
    expect(owner.chat.hasTextFromBefore('chat')).toBe(true);
    expect(guest.chat.hasTextFromBefore('chat')).toBe(false);
    const [saved, unsent] = owner.prompts.getSnapshot();
    owner.prompts.remove(saved.id);
    owner.prompts.remove(unsent.id);
    expect(owner.chat.hasTextFromBefore('chat')).toBe(false);
    owner.prompts.putBack(unsent, 0);
    // Put back it is a saved draft like any other, and can be deleted again.
    const [again] = (await openTab(OWNER)).prompts.getSnapshot();
    expect(again.text).toBe('an unsent text');
    expect(again.fromBefore).toBeUndefined();
    owner.prompts.remove(again.id);
    expect((await openTab(OWNER)).prompts.getSnapshot()).toEqual([]);
    expect((await openTab(GUEST)).chat.get('other')).toBe('a word');
  });

  test('an unsent text goes with its chat when that is deleted here', async () => {
    chatDraftsStore.set('window-1', 'in the chat', 'conversation');
    chatDraftsStore.set('window-1', 'in the chat, later');
    chatDraftsStore.set('window-2', 'in another one', 'other');
    chatDraftsStore.set('window-3', 'in no chat yet');
    chatDraftsStore.clearChat('conversation');
    expect(Object.keys((await openTab()).chat.getSnapshot())).toEqual([
      'window-2',
      'window-3',
    ]);
  });

  test('quotes of a refused Station go from every draft, the words stay', async () => {
    const { forgetChatQuotes } = await import('../lib/forgetChatQuotes');
    const quote = (origin: string) => ({ origin, unreadable: true });
    localStorage.setItem(
      'station:chat-drafts:v1',
      JSON.stringify({
        sessions: { a: { text: 'words', updatedAt: 1, quotes: [quote('x')] } },
        activitySessions: {},
        portable: [],
        people: {
          [GUEST]: {
            sessions: {
              b: { text: '', updatedAt: 1, quotes: [quote('x')] },
              c: { text: 'mine', updatedAt: 1 },
            },
            activitySessions: {},
            portable: [
              { id: 'p', text: 'saved', attachments: [], quotes: [quote('x')] },
            ],
          },
        },
      }),
    );
    forgetChatQuotes('https://station.example');
    const stored = JSON.parse(localStorage.getItem('station:chat-drafts:v1')!);
    expect(stored.sessions.a).toMatchObject({ text: 'words', quotes: [] });
    expect(Object.keys(stored.people[GUEST].sessions)).toEqual(['c']);
    expect(stored.people[GUEST].portable[0]).toMatchObject({
      text: 'saved',
      quotes: [],
    });
  });

  describe('forgetting a Station that refused this browser', () => {
    const A = 'http://station-a.test';
    const B = 'http://station-b.test';
    const terminal = (origin: string, excerpt: string) => ({
      version: 1 as const,
      kind: 'terminal' as const,
      origin,
      cwd: '/work',
      excerpt,
    });
    const excerpt = (origin: string, id: string) => ({
      version: 2 as const,
      kind: 'citation' as const,
      id,
      origin,
      source: 'answer' as const,
      sessionId: 'session-a',
      turnId: 'turn-a',
      messageId: 'answer-a',
      revision: 'a'.repeat(64),
      text: `answer of ${id}`,
      prefix: 'before ',
      suffix: ' after',
      start: 7,
    });
    const at = (id: string) => `@[q:1|${id}] `;
    const forget = () => import('../lib/forgetChatQuotes');

    test('its quotes go with their places, the words and other Stations’ quotes stay', async () => {
      const { forgetChatQuotes, hasChatQuotesFrom } = await forget();
      chatDraftsStore.addQuote('words', terminal(A, 'output of A'));
      chatDraftsStore.addQuote('words', terminal(B, 'output of B'));
      chatDraftsStore.addQuote('words', excerpt(A, 'aaaaaa'));
      chatDraftsStore.addQuote('words', excerpt(B, 'bbbbbb'));
      chatDraftsStore.set(
        'words',
        `Compare ${at('aaaaaa')}with ${at('bbbbbb')}please`,
      );
      chatDraftsStore.set('only', at('cccccc'));
      chatDraftsStore.addQuote('only', excerpt(A, 'cccccc'));
      await portableDraftsStore.stash(
        'Saved',
        `See ${at('dddddd')}now`,
        [],
        undefined,
        [excerpt(A, 'dddddd')],
      );
      await portableDraftsStore.stash('Only', at('eeeeee'), [], undefined, [
        excerpt(A, 'eeeeee'),
      ]);
      expect([hasChatQuotesFrom(A), hasChatQuotesFrom(B)]).toEqual([
        true,
        true,
      ]);

      // Whoever is signed in now, everybody's drafts are looked through.
      chatDraftsStore.setPerson(GUEST);
      expect(hasChatQuotesFrom(A)).toBe(true);
      forgetChatQuotes(A);
      expect([hasChatQuotesFrom(A), hasChatQuotesFrom(B)]).toEqual([
        false,
        true,
      ]);

      const { chat, prompts } = await openTab();
      expect(chat.get('words')).toBe(`Compare with ${at('bbbbbb')}please`);
      expect(chat.getQuotes('words')).toEqual([
        terminal(B, 'output of B'),
        excerpt(B, 'bbbbbb'),
      ]);
      expect(chat.hasDraft('only')).toBe(false);
      expect(prompts.getSnapshot().map(({ text }) => text)).toEqual([
        'See now',
      ]);
      expect(localStorage.getItem('station:chat-drafts:v1')).not.toContain(A);
    });
  });
});

describe('forgetChatQuotes', () => {
  beforeEach(() => localStorage.clear());

  const terminalQuote = (origin: string, excerpt: string) => ({
    version: 1 as const,
    kind: 'terminal' as const,
    origin,
    cwd: '/private/work/secret',
    excerpt,
  });

  test("a refusal drops the refusing Station's quotes, keeps words and other Stations'", async () => {
    vi.resetModules();
    const { chatDraftsStore: chat } = await import(
      '../contexts/chat-drafts-store'
    );
    chat.setPerson(OWNER);
    const { forgetChatQuotes } = await import('../lib/forgetChatQuotes');
    const A = 'http://station-a.test';
    const B = 'http://station-b.test';
    // One draft with the person's words plus a quote from each Station.
    chat.set('chat-1', 'my own words');
    chat.addQuote('chat-1', terminalQuote(A, 'secret A output'));
    chat.addQuote('chat-1', terminalQuote(B, 'B output'));
    // A second draft that is only the refusing Station's quote.
    chat.addQuote('chat-2', terminalQuote(A, 'only A'));

    forgetChatQuotes(A);

    // The person's words stay; A's quote is gone; B's stays.
    expect(chat.get('chat-1')).toBe('my own words');
    const kept = chat.getQuotes('chat-1');
    expect(kept.map((q) => (q as { excerpt: string }).excerpt)).toEqual([
      'B output',
    ]);
    // The quote-only draft is removed entirely.
    expect(chat.hasDraft('chat-2')).toBe(false);

    // It persisted: a fresh tab sees the same.
    vi.resetModules();
    const { chatDraftsStore: reopened } = await import(
      '../contexts/chat-drafts-store'
    );
    reopened.setPerson(OWNER);
    expect(reopened.get('chat-1')).toBe('my own words');
    expect(reopened.getQuotes('chat-1')).toHaveLength(1);
    expect(reopened.hasDraft('chat-2')).toBe(false);
  });

  test('with storage full, words held only in memory outlast another Station’s refusal', async () => {
    vi.resetModules();
    const { chatDraftsStore: chat } = await import(
      '../contexts/chat-drafts-store'
    );
    chat.setPerson(OWNER);
    const { forgetChatQuotes } = await import('../lib/forgetChatQuotes');
    const B = 'http://station-b.test';
    chat.set('chat-1', 'saved before');
    const full = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
    try {
      chat.set('chat-1', 'the newer words');
      chat.addQuote('chat-1', terminalQuote(B, 'B output'));
      chat.addQuote('chat-1', terminalQuote('http://station-a.test', 'A'));
      chat.set('chat-2', 'never saved');
      forgetChatQuotes(B);
    } finally {
      full.mockRestore();
    }
    expect(chat.get('chat-1')).toBe('the newer words');
    expect(chat.get('chat-2')).toBe('never saved');
    expect(
      chat.getQuotes('chat-1').map((q) => (q as { excerpt: string }).excerpt),
    ).toEqual(['A']);
  });

  test('a quote whose origin cannot be read is removed on a refusal', async () => {
    vi.resetModules();
    const { chatDraftsStore: chat } = await import(
      '../contexts/chat-drafts-store'
    );
    chat.setPerson(OWNER);
    chat.set('chat-3', 'words');
    chat.addQuote('chat-3', terminalQuote('http://a.test', 'a'));
    // Corrupt the stored quote so its origin cannot be parsed.
    const raw = JSON.parse(
      localStorage.getItem('station:chat-drafts:v1') || '{}',
    );
    raw.people[OWNER].sessions['chat-3'].quotes = [{ garbage: true }];
    localStorage.setItem('station:chat-drafts:v1', JSON.stringify(raw));

    vi.resetModules();
    const { chatDraftsStore: reopened } = await import(
      '../contexts/chat-drafts-store'
    );
    reopened.setPerson(OWNER);
    const { forgetChatQuotes: forget } = await import(
      '../lib/forgetChatQuotes'
    );
    forget('http://other.test');
    expect(reopened.get('chat-3')).toBe('words');
    expect(reopened.getQuotes('chat-3')).toHaveLength(0);
  });

  test('drafts kept under "Saved drafts" lose its quotes too, and keep words and files', async () => {
    vi.resetModules();
    const { portableDraftsStore: saved } = await import(
      '../contexts/portable-drafts-store'
    );
    (await import('../contexts/chat-drafts-store')).chatDraftsStore.setPerson(
      OWNER,
    );
    const { forgetChatQuotes, hasChatQuotesFrom } = await import(
      '../lib/forgetChatQuotes'
    );
    const A = 'http://station-a.test';
    const B = 'http://station-b.test';
    const file = {
      id: 'file-1',
      name: 'notes.txt',
      type: 'text/plain',
      size: 5,
      data: 'data:text/plain;base64,aGVsbG8=',
    };
    await saved.stash('Words', 'my own words', [file], undefined, [
      terminalQuote(A, 'secret A output'),
      terminalQuote(B, 'B output'),
    ]);
    await saved.stash('Only a quote', '', [], undefined, [
      terminalQuote(A, 'only A'),
    ]);
    await saved.stash('File and quote', '', [file], undefined, [
      terminalQuote(A, 'beside a file'),
    ]);
    expect(hasChatQuotesFrom(A)).toBe(true);

    forgetChatQuotes(A);

    const left = [
      { name: 'File and quote', text: '', attachments: [file], quotes: [] },
      {
        name: 'Words',
        text: 'my own words',
        attachments: [file],
        quotes: [terminalQuote(B, 'B output')],
      },
    ];
    expect(saved.getSnapshot()).toMatchObject(left);
    expect(hasChatQuotesFrom(A)).toBe(false);
    expect(hasChatQuotesFrom(B)).toBe(true);

    // Nothing of that Station is left in storage, and a fresh tab agrees.
    const stored = localStorage.getItem('station:chat-drafts:v1') ?? '';
    expect(stored).not.toContain(A);
    expect(stored).not.toContain('only A');
    vi.resetModules();
    const { portableDraftsStore: reopened } = await import(
      '../contexts/portable-drafts-store'
    );
    (await import('../contexts/chat-drafts-store')).chatDraftsStore.setPerson(
      OWNER,
    );
    expect(reopened.getSnapshot()).toMatchObject(left);
  });

  const excerpt = (origin: string, id: string) => ({
    version: 2 as const,
    kind: 'citation' as const,
    id,
    origin,
    source: 'answer' as const,
    sessionId: 'session-a',
    turnId: 'turn-a',
    messageId: 'answer-a',
    revision: 'a'.repeat(64),
    text: `answer of ${id}`,
    prefix: 'before ',
    suffix: ' after',
    start: 7,
  });

  test('an answer excerpt goes with its marker in the text', async () => {
    vi.resetModules();
    const { chatDraftsStore: chat } = await import(
      '../contexts/chat-drafts-store'
    );
    chat.setPerson(OWNER);
    const { portableDraftsStore: saved } = await import(
      '../contexts/portable-drafts-store'
    );
    const { forgetChatQuotes } = await import('../lib/forgetChatQuotes');
    const A = 'http://station-a.test';
    const B = 'http://station-b.test';
    const only = '@[q:1|quotea1] ';
    const words = 'Compare @[q:1|quotea1] with @[q:2|quoteb1] please';
    chat.set('only', only);
    chat.addQuote('only', excerpt(A, 'quotea1'));
    chat.set('words', words);
    chat.addQuote('words', excerpt(A, 'quotea1'));
    chat.addQuote('words', excerpt(B, 'quoteb1'));
    await saved.stash('Only', only, [], undefined, [excerpt(A, 'quotea1')]);
    await saved.stash('Words', words, [], undefined, [
      excerpt(A, 'quotea1'),
      excerpt(B, 'quoteb1'),
    ]);

    forgetChatQuotes(A);

    const left = {
      text: 'Compare with @[q:2|quoteb1] please',
      quotes: [excerpt(B, 'quoteb1')],
    };
    expect(Object.keys(chat.getSnapshot())).toEqual(['words']);
    expect(chat.getSnapshot().words).toMatchObject(left);
    expect(saved.getSnapshot()).toHaveLength(1);
    expect(saved.getSnapshot()[0]).toMatchObject({ name: 'Words', ...left });
    expect(localStorage.getItem('station:chat-drafts:v1')).not.toContain(
      'quotea1',
    );
  });

  test('with storage full, saved drafts lose its quotes on the page, and in storage at the next refusal', async () => {
    vi.resetModules();
    const { portableDraftsStore: saved } = await import(
      '../contexts/portable-drafts-store'
    );
    (await import('../contexts/chat-drafts-store')).chatDraftsStore.setPerson(
      OWNER,
    );
    const { forgetChatQuotes, hasChatQuotesFrom } = await import(
      '../lib/forgetChatQuotes'
    );
    const A = 'http://station-a.test';
    await saved.stash('Words', 'my own words', [], undefined, [
      terminalQuote(A, 'secret A output'),
    ]);
    const full = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
    try {
      forgetChatQuotes(A);
    } finally {
      full.mockRestore();
    }
    expect(saved.getSnapshot()).toMatchObject([
      { text: 'my own words', quotes: [] },
    ]);
    // Storage still has it, so the next refusal finds it and tries again.
    expect(hasChatQuotesFrom(A)).toBe(true);
    forgetChatQuotes(A);
    expect(hasChatQuotesFrom(A)).toBe(false);
    expect(localStorage.getItem('station:chat-drafts:v1')).not.toContain(A);
  });
});
