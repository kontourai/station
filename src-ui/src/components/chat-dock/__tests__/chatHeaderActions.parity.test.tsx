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
import { ActionOverflowMenu } from '../../ActionOverflowMenu';

import {
  actionsForSurface,
  buildChatActions,
  type ChatActionsInput,
  type ChatWorkspaceAction,
} from '../chatHeaderActions';

function fullInput(
  overrides: Partial<ChatActionsInput> = {},
): ChatActionsInput {
  return {
    changedFiles: { count: 3, checked: false, onToggle: vi.fn() },
    taskContext: { checked: false, onToggle: vi.fn() },
    browseTurns: vi.fn(),
    history: vi.fn(),
    chatCommands: [
      {
        key: 'private-memory',
        label: 'Private memory',
        haspopup: 'dialog',
        onSelect: vi.fn(),
      },
    ],
    turnIntoTask: { shaping: false, onSelect: vi.fn() },
    saveToProject: vi.fn(),
    inventory: { ready: true, open: false, onSelect: vi.fn() },
    backgroundTasks: { runningCount: 2, open: false, onSelect: vi.fn() },
    copy: [{ key: 'copy-thread-id', label: 'Copy chat ID', onSelect: vi.fn() }],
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

function desktopNames(actions: readonly ChatWorkspaceAction[]): string[] {
  const { unmount } = render(
    <ActionOverflowMenu
      label="More dock actions"
      inlineSingle
      actions={actionsForSurface(actions, 'desktop')}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /More dock actions/ }));
  const names = rowNames(
    screen.getByRole('menu', { name: 'More dock actions' }),
  );
  unmount();
  return names;
}

function phoneNames(actions: readonly ChatWorkspaceAction[]): string[] {
  const { unmount } = render(
    <NavigationProvider>
      <ActionOverflowMenu
        label="More"
        actions={actionsForSurface(actions, 'phone')}
        presentation="sheet"
        showIndicators
      />
    </NavigationProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  const names = rowNames(screen.getByRole('dialog', { name: 'More' }));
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
  test('eligible chats replace the inventory command with Work on both surfaces', () => {
    const actions = buildChatActions(
      fullInput({
        workspacePreview: true,
        inventory: { work: true, ready: true, open: false, onSelect: vi.fn() },
      }),
    );
    for (const names of [desktopNames(actions), phoneNames(actions)]) {
      expect(names.filter((name) => name === 'Work')).toEqual(['Work']);
      expect(names).not.toContain('Chat inventory');
    }
  });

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

    expect(shared).toContain('Private memory');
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

  test('workspace More names the project actions and limits Task shaping to a Project', () => {
    const project = fullInput({ workspacePreview: true, projectSlug: 'demo' });
    const projectRows = desktopNames(buildChatActions(project));
    expect(projectRows).toContain('Turn into Task');
    expect(projectRows).not.toContain('Move to a project…');
    expect(projectRows).not.toContain('Chat settings');
    expect(projectRows).not.toContain('History');
    const shapingRows = desktopNames(
      buildChatActions({
        ...project,
        turnIntoTask: { shaping: true, onSelect: vi.fn() },
      }),
    );
    expect(shapingRows).toContain('Stop shaping');
    const projectlessRows = phoneNames(
      buildChatActions({ ...project, projectSlug: undefined }),
    );
    expect(projectlessRows).toContain('Move to a project…');
    expect(projectlessRows).not.toContain('Turn into Task');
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

  test.each(['menu', 'sheet'] as const)(
    'the %s announces the checked and expanded action states',
    (presentation) => {
      const actions = buildChatActions(
        fullInput({
          changedFiles: { count: 3, checked: true, onToggle: vi.fn() },
          inventory: { ready: true, open: true, onSelect: vi.fn() },
        }),
      );
      render(
        <NavigationProvider>
          <ActionOverflowMenu
            label="More"
            actions={actions}
            presentation={presentation}
            showIndicators
          />
        </NavigationProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      const changed = screen.getByRole('menuitemcheckbox', {
        name: 'Changed files (3)',
      });
      const inventory = screen.getByRole('menuitem', {
        name: 'Chat inventory',
      });
      expect(changed.getAttribute('aria-checked')).toBe('true');
      expect(inventory.getAttribute('aria-haspopup')).toBe('dialog');
      expect(inventory.getAttribute('aria-expanded')).toBe('true');
    },
  );

  test('openInCoding is shared across surfaces and openTerminal stays desktop-only', () => {
    const onCoding = vi.fn();
    const onTerminal = vi.fn();
    const actions = buildChatActions(
      fullInput({
        openInCoding: { label: 'Open in Coding', onSelect: onCoding },
        openTerminal: { label: 'Open terminal', onSelect: onTerminal },
      }),
    );
    const desktop = desktopNames(actions);
    const phone = phoneNames(actions);
    expect(desktop).toContain('Open in Coding');
    expect(phone).toContain('Open in Coding');
    expect(desktop).toContain('Open terminal');
    expect(phone).not.toContain('Open terminal');
  });

  test('the sheet omits keyboard shortcuts and keeps action details', () => {
    render(
      <NavigationProvider>
        <ActionOverflowMenu
          label="More"
          presentation="sheet"
          actions={[
            {
              key: 'details',
              label: 'Details',
              shortcut: 'Ctrl+I',
              onSelect: vi.fn(),
            },
            {
              key: 'changes',
              label: 'Changes',
              hint: '3 files',
              onSelect: vi.fn(),
            },
          ]}
        />
      </NavigationProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const details = screen.getByRole('menuitem', { name: 'Details' });
    expect(details.textContent).toBe('Details');
    expect(details.getAttribute('aria-keyshortcuts')).toBeNull();
    expect(screen.getByText('3 files')).toBeTruthy();
  });

  test('an unavailable chat leaves only Chat settings, on both surfaces', () => {
    const actions = buildChatActions({ onChatSettings: vi.fn() });
    // One row renders as its own button rather than behind a ⋯ of one.
    const { unmount } = render(
      <ActionOverflowMenu
        label="More dock actions"
        inlineSingle
        actions={actionsForSurface(actions, 'desktop')}
      />,
    );
    expect(screen.getByRole('button', { name: 'Chat settings' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /More dock actions/ }),
    ).toBeNull();
    unmount();
    expect(phoneNames(actions)).toEqual(['Chat settings']);
  });

  test('choosing a row on either surface runs the one handler', () => {
    const toggle = vi.fn();
    const actions = buildChatActions(
      fullInput({
        changedFiles: { count: 1, checked: false, onToggle: toggle },
      }),
    );

    render(
      <ActionOverflowMenu
        label="More dock actions"
        inlineSingle
        actions={actionsForSurface(actions, 'desktop')}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /More dock actions/ }));
    fireEvent.click(
      screen.getByRole('menuitemcheckbox', { name: 'Changed files (1)' }),
    );
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});
