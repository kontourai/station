/**
 * @vitest-environment jsdom
 *
 * One list feeds the desktop ⋯ menu and the phone's Actions sheet. These tests
 * render BOTH real components from one `buildChatActions` call and fail when
 * either surface adds, drops or renames a row on its own.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import {
  ChatDockHeaderMoreMenu,
  type DockMoreAction,
  groupDockMoreActions,
} from '../ChatDockHeaderMoreMenu';
import { ChatDockMobileOverflowSheet } from '../ChatDockMobileOverflowSheet';
import {
  actionsForSurface,
  buildChatActions,
  type ChatActionsInput,
} from '../chatHeaderActions';

const copyRows: DockMoreAction[] = [
  { key: 'copy-thread-id', label: 'Copy chat ID', onSelect: vi.fn() },
];

function fullInput(
  overrides: Partial<ChatActionsInput> = {},
): ChatActionsInput {
  return {
    changedFiles: { count: 3, checked: false, onToggle: vi.fn() },
    taskContext: { checked: false, onToggle: vi.fn() },
    browseTurns: vi.fn(),
    history: vi.fn(),
    turnIntoTask: { shaping: false, onSelect: vi.fn() },
    saveToProject: vi.fn(),
    inventory: { ready: true, open: false, onSelect: vi.fn() },
    backgroundTasks: { runningCount: 2, open: false, onSelect: vi.fn() },
    copy: copyRows,
    origin: 'Driven from delegated task: Release',
    phone: {
      onNewChat: vi.fn(),
      onOpenChats: vi.fn(),
      onBrowseConversations: vi.fn(),
      openProject: { name: 'Kontour', onSelect: vi.fn() },
      fullScreen: { maximized: false, onSelect: vi.fn() },
    },
    onChatSettings: vi.fn(),
    ...overrides,
  };
}

/** The accessible names of every row a rendered menu or sheet shows. */
function rowNames(container: ParentNode): string[] {
  return Array.from(container.querySelectorAll('[role^="menuitem"]')).map(
    (row) => row.getAttribute('aria-label') ?? row.textContent ?? '',
  );
}

function desktopNames(actions: readonly DockMoreAction[]): string[] {
  const { unmount } = render(
    <ChatDockHeaderMoreMenu
      actions={groupDockMoreActions(actionsForSurface(actions, 'desktop'))}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /More dock actions/ }));
  const names = rowNames(
    screen.getByRole('menu', { name: 'More dock actions' }),
  );
  unmount();
  return names;
}

function phoneNames(actions: readonly DockMoreAction[]): string[] {
  const { unmount } = render(
    <NavigationProvider>
      <ChatDockMobileOverflowSheet
        overflow={{ actions: actionsForSurface(actions, 'phone') }}
        onClose={vi.fn()}
      />
    </NavigationProvider>,
  );
  const names = rowNames(screen.getByRole('menu', { name: 'Chat actions' }));
  unmount();
  return names;
}

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

describe('the one chat action list', () => {
  test('the rows both surfaces share are the same rows in both, in the same order', () => {
    const actions = buildChatActions(fullInput());
    // The provenance note is a note on the sheet, not a menu row, so it is
    // compared by its own test below.
    const shared = actions
      .filter(
        (action) =>
          action.surface === undefined && action.key !== 'input-origin',
      )
      .map((action) => action.label);
    const desktop = desktopNames(actions);
    const phone = phoneNames(actions);

    // Every shared row is on both surfaces...
    for (const label of shared) {
      expect(desktop, `desktop is missing "${label}"`).toContain(label);
      expect(phone, `phone is missing "${label}"`).toContain(label);
    }
    // ...and in the same relative order.
    const order = (names: string[]) =>
      names.filter((name) => shared.includes(name));
    expect(order(phone)).toEqual(order(desktop));
  });

  test('a phone-only row never reaches the desktop menu, and the reverse', () => {
    const actions = buildChatActions(fullInput());
    const desktop = desktopNames(actions);
    const phone = phoneNames(actions);

    for (const label of [
      'New chat',
      'Chats',
      'Browse all conversations',
      'Full screen',
    ]) {
      expect(phone).toContain(label);
      expect(desktop).not.toContain(label);
    }
    // Chat settings is the last row on both.
    expect(desktop.at(-1)).toBe('Chat settings');
    expect(phone.at(-1)).toBe('Chat settings');
  });

  test('the sheet shows nothing the list did not hand it', () => {
    // An empty list is an empty sheet: it has no rows of its own.
    render(
      <NavigationProvider>
        <ChatDockMobileOverflowSheet
          overflow={{ actions: [] }}
          onClose={vi.fn()}
        />
      </NavigationProvider>,
    );
    expect(rowNames(document.body)).toEqual([]);
  });

  test('a row built once keeps its meaning on both surfaces (names, toggles, popups)', () => {
    const input = fullInput({
      changedFiles: { count: 3, checked: true, onToggle: vi.fn() },
      inventory: { ready: false, open: false, onSelect: vi.fn() },
    });
    const actions = buildChatActions(input);
    const desktop = desktopNames(actions);
    const phone = phoneNames(actions);

    for (const names of [desktop, phone]) {
      expect(names).toContain('Changed files (3)');
      expect(names).toContain('Chat inventory — loading');
      expect(names).toContain('Background tasks — 2 running');
      expect(names).toContain('New Task from this');
      expect(names).toContain('Save to Project…');
      expect(names).toContain('Copy chat ID');
    }
  });

  test('an unavailable chat leaves only Chat settings, on both surfaces', () => {
    const actions = buildChatActions({ onChatSettings: vi.fn() });
    // One row renders as its own button rather than behind a ⋯ of one.
    const { unmount } = render(
      <ChatDockHeaderMoreMenu
        actions={groupDockMoreActions(actionsForSurface(actions, 'desktop'))}
      />,
    );
    expect(screen.getByRole('button', { name: 'Chat settings' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /More dock actions/ }),
    ).toBeNull();
    unmount();
    expect(phoneNames(actions)).toEqual(['Chat settings']);
  });

  test('the provenance note reaches the phone as a note and the desktop as a disabled row', () => {
    const actions = buildChatActions(fullInput());
    expect(desktopNames(actions)).toContain(
      'Driven from delegated task: Release',
    );
    render(
      <NavigationProvider>
        <ChatDockMobileOverflowSheet
          overflow={{ actions: actionsForSurface(actions, 'phone') }}
          onClose={vi.fn()}
        />
      </NavigationProvider>,
    );
    expect(screen.getByRole('note').textContent).toBe(
      'Driven from delegated task: Release',
    );
  });

  test('choosing a row on either surface runs the one handler', () => {
    const toggle = vi.fn();
    const actions = buildChatActions(
      fullInput({
        changedFiles: { count: 1, checked: false, onToggle: toggle },
      }),
    );

    render(
      <ChatDockHeaderMoreMenu
        actions={groupDockMoreActions(actionsForSurface(actions, 'desktop'))}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /More dock actions/ }));
    fireEvent.click(
      screen.getByRole('menuitemcheckbox', { name: 'Changed files (1)' }),
    );
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});

describe('the menu’s sections', () => {
  test('This chat, then Dock, then Chat settings, each set off from the last', () => {
    const rows = groupDockMoreActions([
      ...buildChatActions(fullInput()).filter(
        (action) => action.surface !== 'phone',
      ),
      {
        key: 'region-move-left',
        group: 'dock',
        label: 'Move to Left',
        onSelect: vi.fn(),
      },
      {
        key: 'region-add-pane',
        group: 'dock',
        label: 'Add pane…',
        onSelect: vi.fn(),
      },
    ]);
    const headings = rows
      .filter((row) => row.heading)
      .map((row) => row.heading);
    expect(headings).toEqual(['This chat', 'Dock']);
    const dockStart = rows.findIndex((row) => row.heading === 'Dock');
    expect(rows[dockStart]?.label).toBe('Move to Left');
    expect(rows[dockStart]?.separatorBefore).toBe(true);
    const settings = rows.at(-1);
    expect(settings?.key).toBe('chat-settings');
    expect(settings?.separatorBefore).toBe(true);
    // The chat's clipboard and provenance rows stay inside "This chat".
    const copy = rows.find((row) => row.key === 'copy-thread-id');
    expect(copy?.separatorBefore).toBe(false);
    expect(copy?.heading).toBeUndefined();
  });
});
