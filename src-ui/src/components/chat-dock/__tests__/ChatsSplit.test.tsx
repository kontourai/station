// @vitest-environment jsdom

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { KeyboardShortcutsProvider } from '../../../contexts/KeyboardShortcutsContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import { ChatsSplit } from '../ChatsSplit';

vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

const NOW = Date.parse('2026-12-09T18:00:00Z');
const items: HomeWorkItem[] = (
  [
    ['First decision', 'Needs attention'],
    ['Second decision', 'Needs attention'],
    ['Working chat', 'Running'],
    ['Idle chat', 'Ready'],
  ] as const
).map(([title, lifecycleLabel], index) => ({
  id: String(index),
  kind: 'chat',
  kindLabel: 'Direct chat',
  title,
  projectLabel: 'Station',
  agentLabel: 'Coder',
  modelLabel: 'GPT-5',
  updatedAt: NOW - index * 10_000,
  lifecycleLabel,
  chatSessionId: String(index),
}));

function Workspace() {
  const [chat, setChat] = useState('2');
  return (
    <KeyboardShortcutsProvider>
      <ChatsSplit
        items={items}
        activeChatSessionId={chat}
        openChatSessionIds={items.map(({ id }) => id)}
        onFocusChat={setChat}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        onOpenHistory={vi.fn()}
        now={NOW}
      />
      <article aria-label="Open chat">
        {items.find(({ id }) => id === chat)?.title}
      </article>
      <textarea aria-label="Message" defaultValue={'First line\nSecond line'} />
    </KeyboardShortcutsProvider>
  );
}

test('Option arrows follow the displayed chats and Command J advances through the ones that need you', async () => {
  render(<Workspace />);
  const open = () =>
    screen.getByRole('article', { name: 'Open chat' }).textContent;
  const list = within(screen.getByRole('complementary', { name: 'Chats' }));
  expect(list.getByText('First decision')).toBeTruthy();
  expect(open()).toBe('Working chat');
  const draft = screen.getByRole('textbox', { name: 'Message' });
  draft.focus();
  for (const key of ['ArrowDown', 'ArrowUp']) {
    expect(fireEvent.keyDown(draft, { key, altKey: true })).toBe(true);
    expect(open()).toBe('Working chat');
  }
  draft.blur();
  fireEvent.keyDown(document.body, { key: 'ArrowDown', altKey: true });
  await waitFor(() => expect(open()).toBe('Idle chat'));
  fireEvent.keyDown(document.body, { key: 'ArrowUp', altKey: true });
  await waitFor(() => expect(open()).toBe('Working chat'));
  const primary = navigator.platform.toUpperCase().includes('MAC')
    ? { metaKey: true }
    : { ctrlKey: true };
  fireEvent.keyDown(document.body, { key: 'j', ...primary });
  await waitFor(() => expect(open()).toBe('First decision'));
  fireEvent.keyDown(document.body, { key: 'j', ...primary });
  await waitFor(() => expect(open()).toBe('Second decision'));
  fireEvent.keyDown(document.body, { key: '\\', ...primary });
  expect(screen.queryByRole('complementary', { name: 'Chats' })).toBeNull();
  expect(open()).toBe('Second decision');
  fireEvent.keyDown(document.body, { key: 'ArrowDown', altKey: true });
  expect(open()).toBe('Second decision');
  fireEvent.click(screen.getByRole('button', { name: /Show chats/ }));
  expect(screen.getByRole('complementary', { name: 'Chats' })).toBeTruthy();
});

test('the footer keeps a separate hint for each shortcut (#6184)', () => {
  render(<Workspace />);
  // The decision on #6184: previous and next are separately configurable,
  // so each keeps its own label and keycap rather than one merged hint.
  const hints = Array.from(
    document.querySelectorAll('.chats-split__footer > span'),
  ).map((hint) => ({
    label: hint.textContent
      ?.replace(hint.querySelector('kbd')?.textContent ?? '', '')
      .trim(),
    keycap: hint.querySelector('kbd.keycap')?.textContent,
  }));
  expect(hints.map(({ label }) => label)).toEqual([
    'Previous chat',
    'Next chat',
    'Next that needs you',
  ]);
  for (const { keycap } of hints) expect(keycap).toBeTruthy();
  const hide = screen.getByRole('button', { name: /Hide chats/ });
  expect(hide.querySelector('kbd.keycap')?.textContent).toBeTruthy();
});

test('the footer follows configured shortcuts and hides unbound hints', async () => {
  const previous = deviceSettingsStore.get('shortcutOverrides');
  try {
    render(<Workspace />);
    act(() =>
      deviceSettingsStore.set('shortcutOverrides', {
        ...previous,
        'chats.previous': null,
        'chats.next': { key: 'x', modifiers: ['alt'] },
        'chats.toggleList': null,
      }),
    );
    const next = screen.getByText('Next chat');
    expect(next.querySelector('kbd')?.textContent).toMatch(/[Xx]/);
    expect(screen.queryByText('Previous chat')).toBeNull();
    expect(screen.queryByText('Not set')).toBeNull();
    fireEvent.keyDown(document.body, { key: 'x', altKey: true });
    await waitFor(() =>
      expect(
        screen.getByRole('article', { name: 'Open chat' }).textContent,
      ).toBe('Idle chat'),
    );

    const hide = screen.getByRole('button', { name: 'Hide chats' });
    expect(hide.querySelector('kbd')).toBeNull();
    expect(hide.textContent).toBe('Hide chats');
    fireEvent.click(hide);
    fireEvent.keyDown(document.body, { key: 'x', altKey: true });
    expect(screen.getByRole('article', { name: 'Open chat' }).textContent).toBe(
      'Idle chat',
    );
  } finally {
    act(() => deviceSettingsStore.set('shortcutOverrides', previous));
  }
});
