/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const setDockState = vi.fn();
const onNewChat = vi.fn();
const setShowChatSettings = vi.fn();
let isDockOpen = true;

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    isDockOpen,
    isDockMaximized: false,
    setDockState,
    dockMode: 'bottom',
    pathname: '/',
  }),
}));

// A real chord string, not '': `withShortcutHint` returns the bare label for an
// empty display, so a stub of '' makes every tooltip assertion vacuous.
const SHORTCUT_DISPLAY: Record<string, string> = {
  'dock.toggle': '⌘D',
  'dock.maximize': '⌃⌘M',
};
vi.mock('../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: (id: string) => SHORTCUT_DISPLAY[id] ?? '',
  useShortcutDisplayLookup: () => (id: string) => SHORTCUT_DISPLAY[id] ?? '',
}));

import {
  ChatDockHeader,
  type ChatDockWorkspaceControls,
} from '../components/chat-dock/ChatDockHeader';
import { RegionChromeSlotsContext } from '../workspace-panes/RegionChromeSlots';

/**
 * #2046 2b: the region's controls — placement grab, maximize, visibility
 * chevron, the click surface that collapses the bar — left this header for
 * the region bar (`RegionChromeBar`, pinned in `RegionChromeBar.test.tsx`
 * with the #795/#800/#1385 rules they carried). What this file still pins
 * is Chat's OWN toolbar: the collapsed "Start a chat" affordance (#800), the
 * folded Chat-settings command (#1536 F), the keycap-free bar, and the
 * control set the pane contributes — rendered inline (the full-screen
 * placement, or no region host) and into the region bar's slots (the dock).
 */
function renderHeader({
  fullscreen = false,
  chatIdentity,
  workspaceControls,
}: {
  fullscreen?: boolean;
  chatIdentity?: ReactNode;
  workspaceControls?: ChatDockWorkspaceControls;
} = {}) {
  return render(
    <ChatDockHeader
      chatIdentity={chatIdentity}
      chatControls={{
        sessions: [],
        unreadCount: 0,
        focusSession: vi.fn(),
        onNewChat,
        setShowChatSettings,
      }}
      fullscreen={fullscreen}
      regionVisible={isDockOpen}
      workspaceControls={workspaceControls}
    />,
  );
}

// archive#800: this label read "Start a chat" and carried a pointer cursor, but was
// inert text. It became a worded "Start a chat" button, which then sat beside
// the dock's "New chat" as a second name for one act. The collapsed bar now
// carries the same icon-only New chat action as every other chrome.
describe('collapsed dock New chat action (#800)', () => {
  beforeEach(() => {
    setDockState.mockClear();
    onNewChat.mockClear();
    setShowChatSettings.mockClear();
    window.localStorage.clear();
    isDockOpen = true;
  });

  test('is the icon-only New chat action, and it opens the start composer', () => {
    isDockOpen = false;
    renderHeader();

    const controls = screen.getAllByRole('button', { name: 'New chat' });
    expect(controls).toHaveLength(1);
    const [control] = controls;
    // Icon-only: the glyph and its accessible name, no worded label.
    expect(control.className).toContain('new-chat-action--icon');
    expect(control.textContent?.trim()).toBe('');
    // No second wording for the same act.
    expect(screen.queryByText('Start a chat')).toBeNull();
    fireEvent.click(control);

    expect(onNewChat).toHaveBeenCalledTimes(1);
    // Starting a chat must not double as a dock toggle.
    expect(setDockState).not.toHaveBeenCalled();
  });

  // The dock rule (`dockChromeActions`): a collapsed bar offers New chat
  // whatever it holds. It used to offer it only with no chat at all.
  test('a collapsed bar on a chat offers New chat too', () => {
    isDockOpen = false;
    renderHeader({ chatIdentity: <span>Release notes</span> });

    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(onNewChat).toHaveBeenCalledTimes(1);
  });

  // A layout's centre Chat (the Coding layout) is a full-screen placement
  // while the dock region it suspended reports itself hidden. It is on
  // screen, so it is not the collapsed bar: with Chats open beside it, the
  // list's New chat is the only one.
  test('a full-screen Chat with Chats beside it is not the collapsed bar and draws no New chat', () => {
    isDockOpen = false;
    renderHeader({
      fullscreen: true,
      chatIdentity: <span>Release notes</span>,
      workspaceControls: {
        showInboxToggle: true,
        isInboxOpen: true,
        onToggleInbox: vi.fn(),
        backgroundTasksTriggerRef: { current: null },
        backgroundTasksRunningCount: 0,
        isBackgroundTasksOpen: false,
        onToggleBackgroundTasks: vi.fn(),
        onOpenConversation: vi.fn(),
        onNewChat,
      },
    });

    expect(screen.getByRole('button', { name: /^Hide chats/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
  });

  // archive#800: the header renders unconditionally; without an open-state
  // guard an open, empty dock showed the bar's action beside the pane's own.
  test('yields to the open pane: the collapsed action is gone once the dock is open', () => {
    isDockOpen = true;
    const { container } = renderHeader();

    expect(container.querySelector('.chat-dock__collapsed-new')).toBeNull();
    expect(screen.queryByText('Start a chat')).toBeNull();
  });

  test('Chat settings is still one press', () => {
    isDockOpen = false;
    renderHeader();

    // The bar's named gear (it was #1536 F's lone folded row): one press,
    // and no ⋯ opening a list with nothing else in it.
    expect(
      screen.queryByRole('button', { name: /^More dock actions/ }),
    ).toBeNull();
    const settings = screen.getByRole('button', { name: 'Chat settings' });
    fireEvent.click(settings);
    expect(setShowChatSettings).toHaveBeenCalledTimes(1);
  });
});

/**
 * #928 C2b deleted the dock header's occupant picker; #1536 F folded the gear
 * and the pane commands into the More menu; #2046 2b moved the region's own
 * controls (the placement grab, maximize and the visibility chevron) out to
 * the region bar. This pins the control set the PANE still contributes, BY
 * ACCESSIBLE NAME, in order, so a header that loses (or gains, or renames) a
 * control reds here by name instead of shipping as a quiet chrome regression.
 *
 * Projected as aria-label OR text content, not aria-label alone: an
 * icon-only control is named by its label and a text control by its text, and
 * reading only the first scored the labelled text button as `''` — a set with a
 * hole in it still "matched" as long as the hole stayed the same size.
 */
describe('the Chat pane toolbar control set (#928 C2b, #2046 2b)', () => {
  beforeEach(() => {
    setDockState.mockClear();
    onNewChat.mockClear();
    setShowChatSettings.mockClear();
    isDockOpen = true;
  });

  const controlNames = (root: ParentNode = document) =>
    Array.from(root.querySelectorAll('button')).map(
      (button) => button.getAttribute('aria-label') ?? button.textContent ?? '',
    );

  test('an open dock pane offers exactly this control, by accessible name; the region controls are not its to offer', () => {
    renderHeader();
    expect(controlNames()).toEqual(['Chat settings']);
    expect(screen.queryByLabelText('Move the dock')).toBeNull();
    expect(screen.queryByLabelText(/dock region/)).toBeNull();
    expect(screen.queryByLabelText('Hide Chat')).toBeNull();
  });

  /**
   * Inside a region host the header renders no bar of its own: its two
   * clusters go INTO the region bar's slots. Reverting the portal (rendering
   * the inline bar under the region bar) fails the first assertion — a second
   * `.chat-dock__header` — and reverting the slot routing fails the second.
   */
  test('inside a region host it renders into the bar’s slots and no bar of its own', () => {
    const bar = document.createElement('div');
    bar.className = 'chat-dock__header';
    const leading = document.createElement('span');
    const trailing = document.createElement('span');
    bar.append(leading, trailing);
    document.body.append(bar);
    try {
      const { container } = render(
        <RegionChromeSlotsContext.Provider value={{ leading, trailing }}>
          <ChatDockHeader
            chatIdentity={<span>Active conversation</span>}
            chatControls={{
              sessions: [],
              unreadCount: 0,
              focusSession: vi.fn(),
              onNewChat,
              setShowChatSettings,
            }}
            regionVisible={false}
          />
        </RegionChromeSlotsContext.Provider>,
      );
      expect(container.querySelector('.chat-dock__header')).toBeNull();
      expect(leading.textContent).toContain('Active conversation');
      // A collapsed bar offers New chat beside the chat it names (the dock
      // rule, `dockChromeActions`), then the one folded command.
      expect(controlNames(trailing)).toEqual(['New chat', 'Chat settings']);
      // The full-screen placement has no region bar and keeps its own.
      render(
        <RegionChromeSlotsContext.Provider value={{ leading, trailing }}>
          <ChatDockHeader
            fullscreen
            chatControls={{
              sessions: [],
              unreadCount: 0,
              focusSession: vi.fn(),
              onNewChat,
              setShowChatSettings,
            }}
            regionVisible
          />
        </RegionChromeSlotsContext.Provider>,
      );
      expect(document.querySelectorAll('.chat-dock__header')).toHaveLength(2);
    } finally {
      bar.remove();
    }
  });

  /**
   * The open-pane half of this set — the ⋯ replacing that single command, plus
   * the pane's Open/New pair — lives in
   * `ChatDockHeaderWorkspaceControls.test.tsx`, whose harness already mocks what
   * the lazily loaded Open/New pair needs.
   */
});
