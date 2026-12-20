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

describe('chatDraftsStore', () => {
  beforeEach(() => {
    localStorage.clear();
    portableDraftsStore.clear();
    vi.restoreAllMocks();
  });

  const openTab = async () => {
    vi.resetModules();
    const { chatDraftsStore: chat } = await import(
      '../contexts/chat-drafts-store'
    );
    const { portableDraftsStore: prompts } = await import(
      '../contexts/portable-drafts-store'
    );
    return { chat, prompts };
  };

  test('autosave keeps a prompt saved by another tab before the first prompt read', async () => {
    vi.resetModules();
    const { chatDraftsStore: reader } = await import(
      '../contexts/chat-drafts-store'
    );
    const saved = await portableDraftsStore.stash(
      'Review',
      'Check this chart',
      [image('chart.png')],
    );
    reader.set('another', 'Still editing');
    const stored = JSON.parse(
      localStorage.getItem('station:chat-drafts:v1') ?? '{}',
    );
    expect(stored.sessions.another.text).toBe('Still editing');
    expect(stored.portable).toEqual([saved]);

    const { portableDraftsStore: unopened } = await import(
      '../contexts/portable-drafts-store'
    );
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
    vi.resetModules();
    const { chatDraftsStore: reloaded } = await import(
      '../contexts/chat-drafts-store'
    );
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
    vi.resetModules();
    const { chatDraftsStore: afterSend } = await import(
      '../contexts/chat-drafts-store'
    );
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
    'keeps the latest edits across reload at the twenty draft limit (clock step %i ms)',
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
        expect(Object.keys(tab.chat.getSnapshot())).toHaveLength(20);
        for (const [id, expected] of [
          ['second', 'second'],
          ['first', 'first'],
          ['draft-0', 'revised'],
          ['draft-1', ''],
          ['draft-2', ''],
        ] as const) {
          expect.soft(tab.chat.get(id)).toBe(expected);
          expect
            .soft(tab.chat.getActivityDraft('station-a', id))
            .toBe(expected);
        }
        const saved = tab.prompts.getSnapshot();
        expect(saved).toHaveLength(20);
        expect
          .soft(saved.slice(0, 2).map((draft) => draft.name))
          .toEqual(['second', 'first']);
        expect.soft(saved.at(-1)?.name).toBe('draft-2');
      }
    },
  );

  test('truncates each draft to twenty thousand characters', () => {
    chatDraftsStore.set('session-a', 'x'.repeat(20_100));
    expect(chatDraftsStore.get('session-a')).toHaveLength(20_000);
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

    const firstWrite = JSON.parse(writes[0]);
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
        portable: [
          {
            id: 'p1',
            name: 'old build',
            text: 'kept',
            createdAt: 1,
            attachments: [image('good.png'), { name: 'bad.png' }, 'x', null],
            droppedImageNames: ['a.png', 5],
            unreadableImageNames: [{}],
          },
        ],
      }),
    );
    vi.resetModules();
    const { portableDraftsStore: reloaded } = await import(
      '../contexts/portable-drafts-store'
    );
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
      expect(JSON.parse(localStorage.getItem(key)!).portable).toEqual(before);
      await save();
      const reloaded = await openTab();
      const saved = reloaded.prompts.getSnapshot();
      expect(saved).toHaveLength(20);
      expect(saved[0]).toMatchObject({
        name: 'Review',
        text: 'words',
        attachments,
      });
      expect(saved.slice(1)).toEqual(before.slice(0, 19));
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
});
