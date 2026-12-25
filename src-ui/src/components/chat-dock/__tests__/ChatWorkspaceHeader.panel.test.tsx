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
function showInPanel(rowWidth: number, props: object = {}) {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(
    function (this: Element) {
      return this.classList.contains(PANEL) ? rowWidth : 140;
    },
  );
  const row = document.createElement('div');
  row.className = PANEL;
  const onTitle = vi.fn();
  document.body.append(row);
  const { unmount } = render(
    <RegionChromeSlotsContext.Provider
      value={{
        leading: row,
        trailing: null,
        panel: { onTitle, onMark: vi.fn() },
      }}
    >
      <ChatWorkspaceHeader
        chrome={
          {
            canMaximize: true,
            isDockMaximized: false,
            isDockOpen: true,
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
  return { onTitle, unmount };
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
