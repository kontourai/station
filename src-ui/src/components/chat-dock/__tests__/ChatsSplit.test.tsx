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
import { beforeEach, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../../../app-shell/chat-workspace-preview';
import { KeyboardShortcutsProvider } from '../../../contexts/KeyboardShortcutsContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import { ChatsSplit } from '../ChatsSplit';

vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

beforeEach(() => localStorage.clear());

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

test('beside panels in a small window the list gives way, and leaves again once a chat is picked', () => {
  const at = (workspaceWidth: number) => (
    <ChatWorkspacePreviewContext.Provider
      value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, workspaceWidth }}
    >
      <Workspace />
    </ChatWorkspacePreviewContext.Provider>
  );
  const { rerender } = render(at(1000));
  const toggle = () =>
    screen.getByRole('button', { name: /(Show|Hide) chats/ });
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  rerender(at(480));
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle());
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(screen.getByText('Idle chat'));
  expect(screen.getByRole('article', { name: 'Open chat' }).textContent).toBe(
    'Idle chat',
  );
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  rerender(at(1000));
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
});

test('a hidden list stays hidden when the page loads again, until it is shown', () => {
  const list = () => document.querySelector<HTMLElement>('.chats-split__list');
  const press = (name: RegExp) =>
    fireEvent.click(screen.getByRole('button', { name }));
  const first = render(<Workspace />);
  press(/Hide chats/);
  expect(list()?.hidden).toBe(true);
  first.unmount();
  const second = render(<Workspace />);
  expect(list()?.hidden).toBe(true);
  press(/Show chats/);
  second.unmount();
  render(<Workspace />);
  expect(list()?.hidden).toBe(false);
});
