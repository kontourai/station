/** @vitest-environment jsdom */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    isDockOpen: true,
    isDockMaximized: false,
    setDockState: vi.fn(),
    dockMode: 'bottom',
    pathname: '/',
  }),
}));
const SHORTCUT_DISPLAY: Record<string, string> = {
  'dock.openConversation': '⌘O',
  'dock.newChat': '⌘T',
};
vi.mock('../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: (id: string) => SHORTCUT_DISPLAY[id] ?? '',
  useShortcutDisplayLookup: () => (id: string) => SHORTCUT_DISPLAY[id] ?? '',
}));

import { ChatDockHeader } from '../components/chat-dock/ChatDockHeader';
import { ChildChatCoveredContext } from '../components/chat-dock/ChildChatNavigationContext';
import { RegionChromeSlotsContext } from '../workspace-panes/RegionChromeSlots';

test('only the dock title opens the existing More menu and Escape runs no command', () => {
  const rename = vi.fn();
  render(
    <ChatDockHeader
      regionVisible
      chatIdentity={
        <>
          <span className="chat-dock__active-identity-title">Harbor notes</span>
          <span>Project context</span>
        </>
      }
      moreActions={[
        { key: 'rename', label: 'Rename', onSelect: rename },
        { key: 'copy', label: 'Copy link', onSelect: vi.fn() },
      ]}
    />,
  );
  expect(fireEvent.contextMenu(screen.getByText('Project context'))).toBe(true);
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.contextMenu(screen.getByText('Harbor notes'), {
    button: 2,
    clientX: 60,
    clientY: 45,
  });
  const menu = screen.getByRole('menu', { name: 'More dock actions' });
  expect(menu.style.left).toBe('60px');
  fireEvent.keyDown(within(menu).getByRole('menuitem', { name: 'Rename' }), {
    key: 'Escape',
  });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(rename).not.toHaveBeenCalled();
});

function workspaceControls(isInboxOpen = false) {
  return {
    showInboxToggle: true,
    isInboxOpen,
    onToggleInbox: vi.fn(),
    backgroundTasksTriggerRef: createRef<HTMLButtonElement>(),
    backgroundTasksRunningCount: 0,
    isBackgroundTasksOpen: false,
    onToggleBackgroundTasks: vi.fn(),
    onOpenConversation: vi.fn(),
    onNewChat: vi.fn(),
  };
}

/**
 * #3046: a bar that names the pane (the Coding layout's breadcrumb) takes
 * the full-screen Chat's toolbar into its slots — no second bar, no second
 * title. Its one verb, New, gives up its word for a name and a tooltip that
 * carries the chord. There is no Open (the inbox sits beside Chat) and no
 * session count (the inbox enumerates the chats).
 */
describe('ChatDockHeader in a bar that names the pane', () => {
  test('leaves the conversation bar free of repeated assistant and future-chat context while retaining actions', async () => {
    const leading = document.createElement('span');
    const trailing = document.createElement('span');
    document.body.append(leading, trailing);
    try {
      const { container } = render(
        <RegionChromeSlotsContext.Provider
          value={{ leading, trailing, namesPane: true }}
        >
          <ChatDockHeader
            fullscreen
            chatIdentity={<span>Dev Agent Chat</span>}
            chatControls={{
              sessions: [
                { id: 'a', title: 'One', status: 'idle' },
                { id: 'b', title: 'Two', status: 'idle' },
              ],
              unreadCount: 0,
              focusSession: vi.fn(),
              onNewChat: vi.fn(),
              onOpenDetails: vi.fn(),
            }}
            workspaceControls={workspaceControls()}
            regionVisible
          />
        </RegionChromeSlotsContext.Provider>,
      );
      expect(container.querySelector('.chat-dock__header')).toBeNull();
      // No session count anywhere in the bar: the inbox enumerates them.
      expect(trailing.textContent).not.toMatch(/sessions?/i);
      // The bar names the list, and no chat of it.
      expect(leading.textContent).toBe('Chats');

      // The verbs arrive with a lazily loaded chunk; a cold transform of it
      // can take seconds in this runner.
      const create = await within(trailing).findByRole(
        'button',
        { name: 'New chat' },
        { timeout: 15_000 },
      );
      // The shared creation action, icon-only: no word, a name and a tip.
      expect(create.classList).toContain('new-chat-action');
      expect(create.textContent).toBe('');
      const tip = (button: HTMLElement) =>
        button.parentElement?.querySelector('[role="tooltip"]')?.textContent;
      expect(tip(create)).toBe('New chat (⌘T)');
      // One verb, not two: no Open beside it. The Details gear ("Open chat
      // details") is about the chat on screen, not a second way to a chat.
      expect(
        within(trailing).queryByRole('button', {
          name: /^Open(?! chat details$)/,
        }),
      ).toBeNull();
      expect(
        within(trailing).getByRole('button', { name: 'Open chat details' }),
      ).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/\bsessions?\b/i);
      // The dock's own menu still rides the bar.
      expect(
        within(trailing).getByRole('button', { name: 'More dock actions' }),
      ).toBeTruthy();
    } finally {
      leading.remove();
      trailing.remove();
    }
  });

  test('keeps an imported chat origin visible in the named conversation bar', () => {
    const leading = document.createElement('span');
    document.body.append(leading);
    try {
      render(
        <RegionChromeSlotsContext.Provider
          value={{ leading, trailing: null, namesPane: true }}
        >
          <ChatDockHeader
            fullscreen
            retainIdentityInNamedPane
            chatIdentity={<span>Started in Codex</span>}
            regionVisible
          />
        </RegionChromeSlotsContext.Provider>,
      );
      expect(leading.textContent).toBe('Started in Codex');
    } finally {
      leading.remove();
    }
  });

  test('a region bar that does not name the pane leaves a full-screen Chat its own bar and its words', async () => {
    const leading = document.createElement('span');
    const trailing = document.createElement('span');
    document.body.append(leading, trailing);
    try {
      const { container } = render(
        <RegionChromeSlotsContext.Provider value={{ leading, trailing }}>
          <ChatDockHeader
            fullscreen
            chatIdentity={<span>Dev Agent Chat</span>}
            workspaceControls={workspaceControls()}
            regionVisible
          />
        </RegionChromeSlotsContext.Provider>,
      );
      expect(container.querySelector('.chat-dock__header')).not.toBeNull();
      expect(container.textContent).toContain('Dev Agent Chat');
      expect(
        await screen.findByRole(
          'button',
          { name: 'New chat' },
          { timeout: 15_000 },
        ),
      ).toBeTruthy();
      expect(screen.queryByText('New')).toBeNull();
      // Open is a row of the overflow menu.
      expect(screen.queryByText('Open')).toBeNull();
    } finally {
      leading.remove();
      trailing.remove();
    }
  });
});

describe('ChatDockHeader while a subagent covers the chat', () => {
  const header = (covered: boolean) => (
    <ChildChatCoveredContext.Provider value={covered}>
      <ChatDockHeader
        chatIdentity={<span>Morning triage</span>}
        sessionContextChip={<span data-testid="session-chip">Done</span>}
        regionVisible
      />
    </ChildChatCoveredContext.Provider>
  );

  test('the parent’s session chip is hidden, and returns with the chat', () => {
    const { rerender } = render(header(false));
    expect(screen.getByTestId('session-chip').textContent).toBe('Done');
    rerender(header(true));
    // The chip states the parent's activity, not the subagent's on screen.
    expect(screen.queryByTestId('session-chip')).toBeNull();
    expect(screen.getByText('Morning triage')).toBeTruthy();
    rerender(header(false));
    expect(screen.getByTestId('session-chip')).toBeTruthy();
  });
});
