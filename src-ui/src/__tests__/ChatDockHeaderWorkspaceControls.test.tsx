/**
 * @vitest-environment jsdom
 *
 * archive#3309: the tab strip (`ChatDockTabBar`) is retired on
 * desktop and its controls fold into `ChatDockHeader` behind the optional
 * `workspaceControls` prop. These tests carry forward the strip's pinned
 * contracts (archive#1064: the chevron-affordance names and the
 * Background-tasks button behavior) against their new host, and pin the new
 * one-bar rule: no controls while the pane is collapsed.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    isDockOpen: true,
    isDockMaximized: false,
    setDockState: vi.fn(),
    dockMode: 'bottom',
  }),
}));

vi.mock('../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: () => '',
  useShortcutDisplayLookup: () => (_id: string) => '',
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => undefined,
}));

import { APPEARANCE_HOOKS } from '@kontourai/station-contracts/custom-appearance';
import {
  ChatDockHeader,
  type ChatDockWorkspaceControls as WorkspaceControls,
} from '../components/chat-dock/ChatDockHeader';
import { RegionChromeSlotsContext } from '../workspace-panes/RegionChromeSlots';

/** A custom-appearance hook selector, from the contract (APPEARANCE_HOOKS). */
const appearanceHook = (id: string) =>
  APPEARANCE_HOOKS.find((hook) => hook.id === id)!.selector;

function workspaceControls(
  overrides: Partial<WorkspaceControls> = {},
): WorkspaceControls {
  return {
    showInboxToggle: true,
    isInboxOpen: true,
    onToggleInbox: vi.fn(),
    backgroundTasksTriggerRef: createRef<HTMLButtonElement>(),
    backgroundTasksRunningCount: 0,
    isBackgroundTasksOpen: false,
    onToggleBackgroundTasks: vi.fn(),
    onOpenConversation: vi.fn(),
    onNewChat: vi.fn(),
    ...overrides,
  };
}

function renderHeader(
  overrides: Partial<React.ComponentProps<typeof ChatDockHeader>> = {},
) {
  const props: React.ComponentProps<typeof ChatDockHeader> = {
    chatControls: {
      sessions: [],
      unreadCount: 0,
      focusSession: vi.fn(),
      onNewChat: vi.fn(),
      setShowChatSettings: vi.fn(),
    },
    // The region's controls (placement, maximize, visibility) left this
    // header for the region bar with #2046 2b; only the pane's own toolbar
    // props remain.
    regionVisible: true,
    ...overrides,
  };
  return {
    ...render(<ChatDockHeader {...props} />),
    props,
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

/** The list toggle is direct; secondary panel actions stay in More. */
function openMoreMenu() {
  // By prefix: the trigger's name carries a running-task count when there is
  // one (M2), so an exact match would silently stop finding it.
  fireEvent.click(screen.getByRole('button', { name: /^More dock actions/ }));
  return screen.getByRole('menu', { name: 'More dock actions' });
}

describe('header inbox toggle (from #1064 AC1/AC2)', () => {
  test('open state renders "Hide chats" checked', async () => {
    const controls = workspaceControls();
    renderHeader({ workspaceControls: controls });
    const row = await screen.findByRole('button', {
      name: 'Hide chats',
    });
    expect(row.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(row);
    expect(controls.onToggleInbox).toHaveBeenCalledTimes(1);
  });

  test('renders the chat-header custom-appearance hook', async () => {
    renderHeader({ workspaceControls: workspaceControls() });
    const toggle = await screen.findByRole('button', {
      name: 'Hide chats',
    });
    expect(
      document.querySelector(appearanceHook('chat-header'))?.contains(toggle),
    ).toBe(true);
  });

  test('collapsed state renders "Show chats" unchecked', async () => {
    renderHeader({
      workspaceControls: workspaceControls({ isInboxOpen: false }),
    });
    const row = await screen.findByRole('button', {
      name: 'Show chats',
    });
    expect(row.getAttribute('aria-pressed')).toBe('false');
  });

  test('a hidden inbox names what it holds for you on its one toggle', async () => {
    renderHeader({
      workspaceControls: workspaceControls({
        isInboxOpen: false,
        inboxNeedsYouCount: 3,
      }),
    });
    const toggle = await screen.findByRole('button', {
      name: 'Show chats, 3 need you',
    });
    expect(toggle.getAttribute('title')).toBe('Show chats, 3 need you');
  });

  test('an open inbox is just "Hide chats", whatever it holds', async () => {
    renderHeader({
      workspaceControls: workspaceControls({ inboxNeedsYouCount: 3 }),
    });
    expect(
      await screen.findByRole('button', { name: 'Hide chats' }),
    ).toBeTruthy();
  });

  test('offers no chat-list row when showInboxToggle is false (right-mode gate)', () => {
    renderHeader({
      workspaceControls: workspaceControls({ showInboxToggle: false }),
    });
    openMoreMenu();

    expect(screen.queryByRole('button', { name: 'Hide chats' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show chats' })).toBeNull();
    // Its neighbours are still there, so an empty menu cannot pass this.
    expect(
      screen.getByRole('menuitem', { name: 'Background tasks' }),
    ).toBeTruthy();
  });
});

describe('header background tasks button (from #1064 AC3)', () => {
  test('keeps its label and the dialog semantics its row promises', async () => {
    const controls = workspaceControls({ isBackgroundTasksOpen: true });
    renderHeader({ workspaceControls: controls });
    openMoreMenu();

    const row = await screen.findByRole('menuitem', {
      name: 'Background tasks',
    });
    expect(row.getAttribute('aria-haspopup')).toBe('dialog');
    expect(row.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(row);
    expect(controls.onToggleBackgroundTasks).toHaveBeenCalledTimes(1);
  });

  /**
   * #2050: where a side dock region exists the row places the Agents PANE,
   * so the dialog semantics must go with the sheet. A row announcing
   * `haspopup="dialog"` and an expanded state while it opens a tab would
   * describe an interaction that does not happen — and `aria-expanded`
   * would then be a state nothing ever changes. Reverting the conditional
   * spread in `ChatDockHeader` reds both assertions.
   */
  test('drops the dialog semantics when the row opens the Agents pane', async () => {
    const controls = workspaceControls({
      isBackgroundTasksOpen: true,
      backgroundTasksOpensPane: true,
    });
    renderHeader({ workspaceControls: controls });
    openMoreMenu();

    const row = await screen.findByRole('menuitem', {
      name: 'Background tasks',
    });
    expect(row.getAttribute('aria-haspopup')).toBeNull();
    expect(row.getAttribute('aria-expanded')).toBeNull();
    fireEvent.click(row);
    expect(controls.onToggleBackgroundTasks).toHaveBeenCalledTimes(1);
  });

  test('shows the running-count variant label when tasks are running', async () => {
    renderHeader({
      workspaceControls: workspaceControls({
        backgroundTasksRunningCount: 3,
      }),
    });
    openMoreMenu();

    expect(
      await screen.findByRole('menuitem', {
        name: 'Background tasks — 3 running',
      }),
    ).toBeTruthy();
  });

  /**
   * M2: folding this row into the menu took its running-count badge off the bar
   * with it, and a count that exists only inside a CLOSED menu is not a signal —
   * nothing on screen said work was running. It rides the trigger now, in both
   * channels: a painted badge and the trigger's own accessible name (the badge
   * is `aria-hidden`, so the name is what a screen reader gets).
   */
  test('surfaces the running count on the closed menu’s trigger, in both channels', () => {
    renderHeader({
      workspaceControls: workspaceControls({
        backgroundTasksRunningCount: 3,
      }),
    });

    const trigger = screen.getByRole('button', {
      name: 'More dock actions — 3 background tasks running',
    });
    expect(trigger.querySelector('.chat-dock__more-badge')?.textContent).toBe(
      '3',
    );
    // Closed: the count is readable without opening anything.
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('a single running task is not pluralised, and zero shows no badge at all', () => {
    const { unmount } = renderHeader({
      workspaceControls: workspaceControls({
        backgroundTasksRunningCount: 1,
      }),
    });
    expect(
      screen.getByRole('button', {
        name: 'More dock actions — 1 background task running',
      }),
    ).toBeTruthy();
    unmount();

    renderHeader({ workspaceControls: workspaceControls() });
    const trigger = screen.getByRole('button', { name: 'More dock actions' });
    // An empty "0" is worse than nothing.
    expect(trigger.querySelector('.chat-dock__more-badge')).toBeNull();
  });

  /**
   * M1: the inventory's host arrives with a lazily loaded chunk and can fail to
   * arrive at all. `toggleSessionInventoryOccurrence` refuses without its
   * registration, and the header used to discard that boolean — so the row
   * looked pressable and silently did nothing. It is disabled until the
   * registration exists, derived from the registration itself.
   */
  test('the session inventory row refuses to look pressable before its host registers', () => {
    renderHeader({
      workspaceControls: workspaceControls({
        sessionInventory: {
          hostId: 'session-inventory:test',
          chatStoreId: 'chat-1',
          executionId: 'exec-1',
          executionRead: 'present',
          mountRef: createRef<HTMLDivElement>(),
          dockMode: 'bottom',
          fullscreen: false,
        },
      }),
    });
    openMoreMenu();

    // The label says why, rather than leaving a dead row to guess at. The host
    // never registers here: this suite's `useHostRequestAuthorityScope` stub
    // returns undefined, which is also the real "no authority yet" case.
    const row = screen.getByRole('menuitem', {
      name: 'Chat inventory — loading',
    });
    expect(row.textContent).toContain('loading');
    expect(row.hasAttribute('disabled')).toBe(true);
  });

  /**
   * The sheet anchors to the control that opened it. That used to be this
   * button; it is the More menu's trigger now, and an unpopulated ref sends
   * `ResponsiveDialogSurface` to its un-anchored fallback — a silently
   * mispositioned sheet, not an error.
   */
  test('adopts the caller\u2019s trigger ref so the sheet still anchors to the control that opened it', () => {
    const controls = workspaceControls();
    renderHeader({ workspaceControls: controls });

    expect(controls.backgroundTasksTriggerRef.current).toBe(
      screen.getByLabelText('More dock actions'),
    );
  });
});

describe('one-bar rule (#3309)', () => {
  test('New is the bar’s one labelled action; Open is the ⋯ menu’s first row (B1)', async () => {
    const controls = workspaceControls({ isInboxOpen: false });
    renderHeader({ workspaceControls: controls });

    fireEvent.click(await screen.findByRole('button', { name: 'New chat' }));
    expect(controls.onNewChat).toHaveBeenCalledTimes(1);
    expect(screen.queryByTitle('Open Conversation')).toBeNull();

    const menu = openMoreMenu();
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: /^Open chat…/ }),
    );
    expect(controls.onOpenConversation).toHaveBeenCalledTimes(1);
  });

  test('keeps left workspace controls before identity and New in right actions', async () => {
    renderHeader({
      chatIdentity: <span data-testid="chat-identity">Identity</span>,
      workspaceControls: workspaceControls({ isInboxOpen: false }),
    });
    const header = document.querySelector('.chat-dock__header')!;
    const left = header.querySelector('.chat-dock__title')!;
    const right = header.querySelector('.chat-dock__header-actions')!;
    expect(
      left.contains(await screen.findByRole('button', { name: 'New chat' })),
    ).toBe(false);
    expect(left.contains(screen.getByTestId('chat-identity'))).toBe(true);
    expect(
      right.contains(screen.getByRole('button', { name: 'New chat' })),
    ).toBe(true);
    // #1536 F: the folded commands' one control belongs to the actions cluster
    // too, not to the identity's side of the bar.
    expect(right.contains(screen.getByLabelText('More dock actions'))).toBe(
      true,
    );
  });

  test('a collapsed pane offers none of the workspace controls', async () => {
    const { props, rerender } = renderHeader({
      workspaceControls: workspaceControls({ isInboxOpen: false }),
    });
    expect(
      await screen.findByRole('button', { name: 'New chat' }),
    ).toBeTruthy();
    expect(screen.queryByTitle('Open Conversation')).toBeNull();
    rerender(<ChatDockHeader {...props} workspaceControls={undefined} />);

    expect(screen.queryByTitle('New chat')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
    // With every pane command gone, Chat settings — the dock's own command, not
    // the pane's — is the only one left to fold, so there is no ⋯ at all and it
    // renders inline (D2). That is also why the two rows below are absent from
    // a menu that no longer exists.
    expect(
      screen.queryByRole('button', { name: /^More dock actions/ }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Chat settings' })).toBeTruthy();
    expect(
      screen.queryByRole('menuitemcheckbox', { name: 'Hide chats' }),
    ).toBeNull();
    expect(
      screen.queryByRole('menuitem', { name: 'Background tasks' }),
    ).toBeNull();
  });

  /**
   * #1536 F: "1 session" is the state you are always in with one chat open — a
   * count that never counts anything, in a bar that could not fit the
   * conversation's own title. The rail enumerates sessions either way.
   */
  test('shows no session count at all: the inbox enumerates chats (V13)', () => {
    const session = (id: string) => ({ id, title: id, status: 'idle' });

    const { unmount } = renderHeader({
      chatControls: {
        sessions: [session('a')],
        unreadCount: 0,
        focusSession: vi.fn(),
        onNewChat: vi.fn(),
        setShowChatSettings: vi.fn(),
      },
    });
    expect(document.querySelector('.chat-dock__counter')).toBeNull();
    unmount();

    renderHeader({
      chatControls: {
        sessions: [session('a'), session('b')],
        unreadCount: 0,
        focusSession: vi.fn(),
        onNewChat: vi.fn(),
        setShowChatSettings: vi.fn(),
      },
    });
    expect(document.querySelector('.chat-dock__counter')).toBeNull();
  });

  /**
   * H3: the two early returns in `ChatDockHeaderMoreMenu` (no rows, one row
   * rendered inline) unmount the portal without clearing the open state. A
   * collapse takes every pane command away and leaves Chat settings alone, so
   * the real 3→1→3 sequence — ⌘D with the menu open, then re-expand — used to
   * come back with a menu nobody pressed, anchored to a rect measured before the
   * collapse. Driven through the real component, because the defect is in the
   * interaction between its state and its branches, not in either alone.
   */
  test('collapsing with the menu open does not re-open it on the way back', async () => {
    const controls = workspaceControls();
    const { rerender, props } = renderHeader({ workspaceControls: controls });

    openMoreMenu();
    expect(
      screen.getByRole('menu', { name: 'More dock actions' }),
    ).toBeTruthy();

    // The collapse: `ChatDock` stops passing `workspaceControls` while the pane
    // is closed, which leaves Chat settings as the only folded command.
    rerender(<ChatDockHeader {...props} workspaceControls={undefined} />);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Chat settings' })).toBeTruthy();

    // And back. Nothing pressed the trigger, so nothing should be open.
    rerender(<ChatDockHeader {...props} workspaceControls={controls} />);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: /^More dock actions/ })
        .getAttribute('aria-expanded'),
    ).toBe('false');
  });

  /**
   * The open-pane half of #928 C2b's control-set pin (the collapsed half is in
   * `ChatDockHeaderCollapse.test.tsx`). Two deletions meet in this row —
   * C2b's occupant picker and #1536 F's gear plus two keycaps — and "one
   * control per state" is what five buttons were traded for, so the set is
   * pinned by accessible name rather than left to be eroded a control at a time.
   *
   * aria-label OR text content: an icon-only control is named by its label and a
   * text control by its text.
   */
  test('an open pane offers exactly these controls, by accessible name', async () => {
    renderHeader({ workspaceControls: workspaceControls() });
    await screen.findByRole('button', { name: /^More dock actions/ });

    expect(
      screen
        .getAllByRole('button')
        .map(
          (button) =>
            button.getAttribute('aria-label') ?? button.textContent ?? '',
        ),
    ).toEqual([
      // New uses the shared creation action's explicit accessible name.
      // The placement grab, maximize and the visibility chevron that used to
      // bracket these are the REGION's since #2046 2b and render in the
      // region bar (`RegionChromeBar.test.tsx` pins them there).
      'Hide chats',
      // Chat settings came back out of the menu as the bar's one gear.
      'Chat settings',
      'More dock actions',
    ]);
    expect(screen.queryByLabelText('Hide Chat')).toBeNull();
    // Chat settings is the bar's gear, and so not also a row of the menu.
    fireEvent.click(screen.getByRole('button', { name: /^More dock actions/ }));
    expect(
      screen.queryByRole('menuitem', { name: 'Chat settings' }),
    ).toBeNull();
  });

  test('the context meter is not a header control: it lives in the composer', () => {
    renderHeader({ workspaceControls: workspaceControls() });
    expect(document.querySelector('.context-meter')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Context / })).toBeNull();
  });
});

describe('New chat belongs to the visible inbox toolbar', () => {
  test('omits a duplicate header action while the inbox is open', async () => {
    const { props, rerender } = renderHeader({
      workspaceControls: workspaceControls(),
    });
    await screen.findByRole('button', { name: /^More dock actions/ });
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
    expect(document.querySelector('.chat-dock__project-context')).toBeNull();
    rerender(
      <ChatDockHeader
        {...props}
        workspaceControls={workspaceControls({ isInboxOpen: false })}
      />,
    );
    expect(
      await screen.findByRole('button', { name: 'New chat' }),
    ).toBeTruthy();
  });
});

// The dock rule (`dockChromeActions`) as this bar draws it. The region bar
// owns the size control and this bar's menu holds the region's commands, so
// New chat is the one of the three this bar places.
describe('New chat on an open bar follows what the pane holds', () => {
  const chatControls = (showing?: 'chat' | 'start' | 'none') => ({
    sessions: [],
    unreadCount: 0,
    focusSession: vi.fn(),
    onNewChat: vi.fn(),
    showing,
    setShowChatSettings: vi.fn(),
  });
  test.each([
    ['a chat', 'chat', true],
    ['no chat', 'none', true],
    ['the start composer', 'start', false],
  ] as const)('%s', async (_name, showing, offered) => {
    renderHeader({
      chatControls: chatControls(showing),
      workspaceControls: workspaceControls({ isInboxOpen: false }),
    });
    await screen.findByRole('button', { name: /^More dock actions/ });
    if (offered)
      expect(
        await screen.findByRole('button', { name: 'New chat' }),
      ).toBeTruthy();
    else expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
  });
});

describe('working chats ride the inbox toggle and the one More menu', () => {
  const working = (id: string, title: string) => ({
    id,
    title,
    status: 'sending',
  });

  function renderWorking(
    controls: Partial<WorkspaceControls> = {},
    unreadCount = 0,
  ) {
    const focusSession = vi.fn();
    renderHeader({
      chatControls: {
        sessions: [
          working('a', 'First chat'),
          { id: 'idle', title: 'Idle chat', status: 'idle' },
          working('b', 'Second chat'),
        ],
        unreadCount,
        focusSession,
        onNewChat: vi.fn(),
        setShowChatSettings: vi.fn(),
      },
      workspaceControls: workspaceControls(controls),
    });
    return { focusSession };
  }

  test('the inbox toggle shows the working count and names it', async () => {
    renderWorking({ isInboxOpen: false, inboxNeedsYouCount: 1 }, 2);
    const toggle = await screen.findByRole('button', {
      name: 'Show chats, 2 chats are working, 1 needs you, 2 unread chats',
    });
    expect(toggle.querySelector('.chat-dock__inbox-working')?.textContent).toBe(
      '2',
    );
    expect(toggle.hasAttribute('data-unread')).toBe(true);
    // The bar's old "N chats working" dropdown and unread pill are gone.
    expect(
      screen.queryByRole('button', { name: /chats? (is|are) working$/ }),
    ).toBeNull();
    expect(document.querySelector('.chat-dock__badge')).toBeNull();
  });

  test('the working chats are the More menu’s first rows, and choosing one focuses it', async () => {
    const { focusSession } = renderWorking();
    await screen.findByRole('button', { name: /^More dock actions/ });
    const menu = openMoreMenu();
    const rows = within(menu)
      .getAllByRole('menuitem')
      .map((row) => row.textContent);
    expect(rows.slice(0, 2)).toEqual(['First chat', 'Second chat']);
    expect(rows).not.toContain('Idle chat');
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: 'Second chat' }),
    );
    expect(focusSession).toHaveBeenCalledWith('b');
  });

  test('the toggle’s number is the inbox’s Running rows when the dock has them, not the open tabs', async () => {
    renderWorking({ isInboxOpen: true, inboxWorkingCount: 3 });
    const toggle = await screen.findByRole('button', {
      name: 'Hide chats, 3 chats are working',
    });
    expect(toggle.querySelector('.chat-dock__inbox-working')?.textContent).toBe(
      '3',
    );
  });

  test('beside a numbered toggle the background-task count is a dot, not a second number', async () => {
    renderWorking({ backgroundTasksRunningCount: 1 });
    const trigger = await screen.findByRole('button', {
      name: 'More dock actions — 1 background task running',
    });
    expect(trigger.querySelector('.chat-dock__more-badge')).toBeNull();
    expect(
      trigger.querySelector('.action-overflow__status-dot'),
    ).not.toBeNull();
    // The toggle keeps its number.
    expect(
      document.querySelector('.chat-dock__inbox-working')?.textContent,
    ).toBe('2');
  });

  test('without an inbox toggle the More trigger carries the counts', async () => {
    renderWorking({ showInboxToggle: false }, 1);
    await screen.findByRole('button', { name: /^More dock actions/ });
    const trigger = screen.getByRole('button', {
      name: 'More dock actions — 2 chats are working, 1 unread chat',
    });
    expect(
      trigger.querySelector('.action-overflow__status-dot'),
    ).not.toBeNull();
  });
});

describe('the region’s commands fold into the More menu', () => {
  test('rows the region host offers are appended, and the bar is told to drop its buttons', async () => {
    const release = vi.fn();
    const absorb = vi.fn(() => release);
    const maximize = vi.fn();
    const leading = document.createElement('div');
    const trailing = document.createElement('div');
    document.body.append(leading, trailing);
    const { unmount } = render(
      <RegionChromeSlotsContext.Provider
        value={{
          leading,
          trailing,
          regionMenu: {
            actions: [
              {
                key: 'region-maximize',
                label: 'Maximize',
                separatorBefore: true,
                onSelect: maximize,
              },
            ],
            absorb,
          },
        }}
      >
        <ChatDockHeader
          chatControls={{
            sessions: [],
            unreadCount: 0,
            focusSession: vi.fn(),
            onNewChat: vi.fn(),
            setShowChatSettings: vi.fn(),
          }}
          workspaceControls={workspaceControls()}
          regionVisible
        />
      </RegionChromeSlotsContext.Provider>,
    );
    expect(absorb).toHaveBeenCalledTimes(1);
    await within(trailing).findByRole('button', { name: /^More dock actions/ });
    fireEvent.click(
      within(trailing).getByRole('button', { name: /^More dock actions/ }),
    );
    const menu = screen.getByRole('menu', { name: 'More dock actions' });
    const rows = within(menu).getAllByRole('menuitem');
    expect(rows.at(-1)?.textContent).toBe('Maximize');
    fireEvent.click(rows.at(-1)!);
    expect(maximize).toHaveBeenCalledTimes(1);
    unmount();
    expect(release).toHaveBeenCalledTimes(1);
    leading.remove();
    trailing.remove();
  });
});

describe('ChatDockHeader More menu groups', () => {
  test('while the This chat card is beside the transcript, the menu drops what the card carries', () => {
    const controls = workspaceControls();
    renderHeader({
      workspaceControls: controls,
      backgroundTasksBadgeHidden: true,
      moreActions: [
        {
          key: 'turn-into-task',
          label: 'New Task from this',
          onSelect: vi.fn(),
        },
      ],
    });
    expect(controls.backgroundTasksTriggerRef.current).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^More dock actions/ }));
    const menu = screen.getByRole('menu');
    expect(
      within(menu).queryByRole('menuitem', { name: /Background tasks/ }),
    ).toBeNull();
    expect(
      within(menu).queryByRole('menuitem', { name: 'Chat settings' }),
    ).toBeNull();
    // Chat settings is the bar's gear instead, one press.
    expect(screen.getByRole('button', { name: 'Chat settings' })).toBeTruthy();
  });

  test('rows render by group — switch, this chat, copy, about — with one separator per boundary', () => {
    renderHeader({
      workspaceControls: workspaceControls(),
      // Listed out of order on purpose: the header owns the order.
      moreActions: [
        {
          key: 'copy-thread-id',
          group: 'copy',
          label: 'Copy chat ID',
          onSelect: vi.fn(),
        },
        {
          key: 'input-origin',
          group: 'about',
          label: 'From a Task',
          disabled: true,
          onSelect: vi.fn(),
        },
        {
          key: 'panel-files',
          group: 'chat',
          label: 'Changed files',
          checked: false,
          onSelect: vi.fn(),
        },
        {
          key: 'turn-into-task',
          label: 'New Task from this',
          onSelect: vi.fn(),
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: /^More dock actions/ }));
    const menu = screen.getByRole('menu');
    const rows = Array.from(
      menu.querySelectorAll(
        '[role^="menuitem"], hr.action-overflow__separator',
      ),
    ).map((node) => (node.tagName === 'HR' ? '—' : node.textContent?.trim()));
    expect(rows).toEqual([
      expect.stringMatching(/^Open chat…/),
      '—',
      'Changed files',
      'New Task from this',
      'Background tasks',
      '—',
      'Copy chat ID',
      '—',
      'From a Task',
    ]);
    // A panel toggle reports its state.
    expect(
      within(menu)
        .getByRole('menuitemcheckbox', { name: 'Changed files' })
        .getAttribute('aria-checked'),
    ).toBe('false');
  });
});
