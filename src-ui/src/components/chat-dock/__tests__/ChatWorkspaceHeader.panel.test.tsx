// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { DockShellChrome } from '../../../hooks/useDockShellChrome';
import { RegionChromeSlotsContext } from '../../../workspace-panes/RegionChromeSlots';

vi.mock('../../../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: () => '',
  useShortcutDisplayLookup: () => () => '',
}));

import { ChatWorkspaceHeader } from '../ChatWorkspaceHeader';

const PANEL = 'panel-header';

/** The chat's own toolbar is only as wide as its buttons; the row is not. */
function showInPanel(rowWidth: number, props: object = {}, open = true) {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(
    function (this: Element) {
      return this.classList.contains(PANEL) ? rowWidth : 140;
    },
  );
  const row = document.createElement('div');
  row.className = PANEL;
  const start = document.createElement('span');
  row.append(start);
  const onTitle = vi.fn();
  const onMenu = vi.fn();
  const onMark = vi.fn();
  const onWork = vi.fn();
  document.body.append(row);
  const { unmount } = render(
    <RegionChromeSlotsContext.Provider
      value={{
        start,
        leading: row,
        trailing: null,
        panel: { onTitle, onMenu, onMark, onWork },
      }}
    >
      <ChatWorkspaceHeader
        chrome={
          {
            canMaximize: true,
            isDockMaximized: false,
            isDockOpen: open,
            effectiveDockSlotPlacement: 'bottom',
            onHeaderDragPointerDown: vi.fn(),
            onHeaderDragClickCapture: vi.fn(),
          } as unknown as DockShellChrome
        }
        title="A chat"
        isMobile={false}
        fullscreen={false}
        paletteAnchor={createRef()}
        changes={{ count: 2, open: false, onOpen: vi.fn() }}
        actions={[]}
        {...props}
      />
    </RegionChromeSlotsContext.Provider>,
  );
  return { start, onMark, onMenu, onTitle, onWork, unmount };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test('a wide panel keeps the changed-file count in its header', () => {
  const { onTitle, unmount } = showInPanel(1200);
  expect(
    screen.getByRole('button', { name: 'Changes: 2 files' }).textContent,
  ).toBe('2 files');
  // The tab carries the chat's name, and gives it up with the chat.
  expect(onTitle.mock.calls).toEqual([['A chat']]);
  expect(screen.queryByText('A chat')).toBeNull();
  unmount();
  expect(onTitle).toHaveBeenLastCalledWith(null);
});

test('a side panel shortens the count, and only the narrowest folds it away', () => {
  showInPanel(400);
  expect(
    screen.getByRole('button', { name: 'Changes: 2 files' }).textContent,
  ).toBe('2');
  cleanup();
  document.body.replaceChildren();
  showInPanel(320);
  expect(screen.queryByRole('button', { name: /^Changes/ })).toBeNull();
});

const inbox = (props: object = {}) => ({
  column: true,
  open: false,
  needsYou: 0,
  working: 2,
  unread: 0,
  trigger: createRef<HTMLButtonElement>(),
  onToggle: vi.fn(),
  ...props,
});

test('the way to the chats stands before the tabs', () => {
  const { start } = showInPanel(1200, { inbox: inbox() });
  expect(start.querySelectorAll('.chat-dock__inbox-toggle')).toHaveLength(1);
  expect(document.querySelectorAll('.chat-dock__inbox-toggle')).toHaveLength(1);
});

test('the list in place of a chat has its own menu, so the row keeps the tab’s', () => {
  const { onMenu, onTitle } = showInPanel(420, {
    inbox: inbox({ column: false, open: true }),
  });
  expect(onTitle).toHaveBeenLastCalledWith('Chats');
  expect(onMenu).toHaveBeenLastCalledWith(false);
});

test('a hidden panel says how many chats work and offers New chat, once', () => {
  const { onTitle } = showInPanel(
    1200,
    { inbox: inbox(), showing: 'start', onNewChat: vi.fn(), title: 'New chat' },
    false,
  );
  expect(screen.getByText('2 working')).toBeTruthy();
  expect(
    screen.getAllByRole('button').map((button) => button.ariaLabel),
  ).toEqual(['New chat']);
  // No chat yet, so its tab is plain Chat.
  expect(onTitle).toHaveBeenLastCalledWith(null);
});

test('what leaves this chat is in the menu, once each, and still works', () => {
  const onNewChat = vi.fn();
  const onSelect = vi.fn();
  showInPanel(1200, {
    onNewChat,
    codingLayout: { label: 'Open in Coding', onSelect },
  });
  expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open in Coding' })).toBeNull();
  for (const [name, action] of [
    ['New chat', onNewChat],
    ['Open in Coding', onSelect],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name }));
    expect(action).toHaveBeenCalledTimes(1);
  }
});

test('a closed panel says what its button has to say without a bar', () => {
  const { onMark, onWork, unmount } = showInPanel(
    1200,
    { inbox: inbox({ needsYou: 1 }) },
    false,
  );
  expect(onWork).toHaveBeenLastCalledWith({ needsYou: true, working: 2 });
  // Its bar says the same: another chat needs the person.
  expect(onMark).toHaveBeenLastCalledWith('needs-you');
  unmount();
  expect(onWork).toHaveBeenLastCalledWith(null);
  expect(onMark).toHaveBeenLastCalledWith(null);
});

test('an open panel speaks only for the chat it shows', () => {
  const { onMark, onWork } = showInPanel(1200, {
    inbox: inbox({ needsYou: 1 }),
  });
  expect(onWork.mock.calls.every(([work]) => work === null)).toBe(true);
  expect(onMark).toHaveBeenLastCalledWith(null);
});
