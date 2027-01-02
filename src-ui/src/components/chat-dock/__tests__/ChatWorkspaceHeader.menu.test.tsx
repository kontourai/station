/**
 * @vitest-environment jsdom
 *
 * The Chat workspace menu's grouping, through the real header: which rows the
 * phone's sheet shows first in which chat state, what each folded group holds,
 * and that the desktop menu lists the same groups in the same order.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import type { DockShellChrome } from '../../../hooks/useDockShellChrome';
import { COORDINATOR_PRODUCT_NAME } from '../../../lib/productNames';

vi.mock('../../../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: () => '',
  useShortcutDisplayLookup: () => () => '',
}));

import { ChatWorkspaceHeader } from '../ChatWorkspaceHeader';
import type {
  ChatActionsInput,
  ChatWorkspaceAction,
} from '../chatHeaderActions';
import { SIDE_CHAT_NEEDS_REPLY } from '../sideChat';

const HELD = 'This chat is part of an automation rule’s run.';

interface ChatState {
  /** The chat has a finished reply: a side chat and a fork have a source. */
  answered: boolean;
  /** A turn is running: Mark done waits and Switch agent says why. */
  working: boolean;
  /** The Open and Settled inbox preview is on. */
  settlement?: 'open' | 'settled';
  project?: boolean;
  developer?: boolean;
  held?: boolean;
  /** The dock's clipboard rows are handed to the menu. */
  copy?: boolean;
}

function dockMenu(
  state: ChatState,
  surface: 'phone' | 'desktop',
  handlers: Record<string, () => void> = {},
) {
  const on = (key: string) => handlers[key] ?? vi.fn();
  const project = state.project !== false;
  const chatActions: ChatActionsInput = {
    workspacePreview: true,
    projectSlug: project ? 'station' : undefined,
    openInCoding: { label: 'Open in Coding', onSelect: on('coding') },
    sideChat: {
      onSelect: on('side-chat'),
      disabledReason: state.held
        ? HELD
        : state.answered
          ? undefined
          : SIDE_CHAT_NEEDS_REPLY,
    },
    taskContext: project
      ? { checked: false, onToggle: on('context') }
      : undefined,
    browseTurns: on('turns'),
    turnIntoTask: { shaping: false, onSelect: on('task') },
    saveToProject: on('project'),
    chatCommands: [
      {
        key: 'put-in-orbit',
        label: 'Put in Orbit…',
        onSelect: on('orbit'),
      },
      {
        key: 'private-memory',
        label: 'Private memory',
        haspopup: 'dialog',
        onSelect: on('memory'),
      },
      {
        key: 'coordinator-designate',
        label: `Make this ${COORDINATOR_PRODUCT_NAME}`,
        onSelect: on('houston'),
      },
    ],
    phone:
      surface === 'phone'
        ? {
            onNewChat: on('new-chat'),
            openProject: project
              ? { name: 'Station', onSelect: on('open-project') }
              : undefined,
          }
        : undefined,
    onOpenInChats: on('chats'),
    onChatSettings: vi.fn(),
    ...(state.copy
      ? {
          copy: [
            {
              key: 'copy-thread-id',
              label: 'Copy chat ID',
              onSelect: on('copy-id'),
            },
            {
              key: 'copy-project-path',
              label: 'Copy folder path',
              onSelect: on('copy-path'),
            },
          ],
        }
      : {}),
  };
  const rows: ChatWorkspaceAction[] = [
    ...(surface === 'desktop'
      ? [{ key: 'new-chat', label: 'New chat', onSelect: on('new-chat') }]
      : []),
    {
      key: 'close-chat',
      group: 'settings',
      label: 'Close chat',
      onSelect: on('close'),
    },
    { key: 'summary', label: 'Add summary', onSelect: on('summary') },
    {
      key: 'switch-agent',
      label: 'Switch agent…',
      haspopup: 'dialog',
      disabled: state.working,
      disabledReason: state.working
        ? 'Wait for the current turn to finish.'
        : undefined,
      onSelect: on('switch'),
    },
    {
      key: 'fresh-context',
      label: 'Start fresh context…',
      haspopup: 'dialog',
      onSelect: on('fresh'),
    },
  ];
  if (state.settlement && (state.settlement === 'settled' || !state.working))
    rows.push({
      key: 'mark-done',
      label: state.settlement === 'settled' ? 'Reopen' : 'Mark done',
      onSelect: on('done'),
    });
  if (state.developer)
    rows.push({
      key: 'event-replay',
      group: 'developer',
      label: 'Event replay',
      onSelect: on('replay'),
    });
  rows.unshift({
    key: 'rename',
    label: 'Rename',
    haspopup: 'dialog',
    onSelect: on('rename'),
  });
  if (state.answered)
    rows.unshift({
      key: 'fork',
      label: 'New chat from here',
      onSelect: on('fork'),
    });
  return { chatActions, actions: rows };
}

function mount(
  state: ChatState,
  surface: 'phone' | 'desktop',
  handlers: Record<string, () => void> = {},
) {
  const chrome = {
    canMaximize: false,
    isDockMaximized: false,
    isDockOpen: true,
    availableDockSlotPlacements: ['bottom'],
    effectiveDockSlotPlacement: 'bottom',
    toggleDockMaximize: vi.fn(),
    setRegionOpen: vi.fn(),
    onHeaderDragPointerDown: vi.fn(),
    onHeaderDragClickCapture: vi.fn(),
  } as unknown as DockShellChrome;
  render(
    <NavigationProvider>
      <ChatWorkspaceHeader
        chrome={chrome}
        title="Tidy the inbox"
        isMobile={surface === 'phone'}
        fullscreen={surface === 'desktop'}
        paletteAnchor={createRef()}
        details={{
          open: false,
          trigger: createRef(),
          onOpen: handlers.details ?? vi.fn(),
        }}
        {...dockMenu(state, surface, handlers)}
      />
    </NavigationProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  return surface === 'phone'
    ? screen.getByRole('dialog', { name: 'More' })
    : screen.getByRole('menu', { name: 'More' });
}

test('the desktop title opens the same actions as More, except on Shift or touch', () => {
  const menu = mount({ answered: true, working: false }, 'desktop');
  const rows = shown(menu);
  fireEvent.keyDown(group(menu, 'Rename'), { key: 'Escape' });
  const title = screen.getByText('Tidy the inbox');
  expect(fireEvent.contextMenu(title, { button: 2, shiftKey: true })).toBe(
    true,
  );
  fireEvent.pointerDown(title, { button: 0, pointerType: 'touch' });
  expect(fireEvent.contextMenu(title)).toBe(true);
  fireEvent.pointerUp(title, { pointerType: 'touch' });
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.contextMenu(title, { button: 2, clientX: 42, clientY: 33 });
  const fromTitle = screen.getByRole('menu', { name: 'More' });
  expect(fromTitle.style.left).toBe('42px');
  expect(shown(fromTitle)).toEqual(rows);
});

test('a phone title keeps its existing gestures', () => {
  const sheet = mount({ answered: true, working: false }, 'phone');
  fireEvent.click(
    within(sheet).getByRole('button', { name: 'Close actions menu' }),
  );
  expect(fireEvent.contextMenu(screen.getByText('Tidy the inbox'))).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
});

/** A row's name: its label, without the value or mark drawn beside it. */
function nameOf(row: Element): string {
  const label = row.getAttribute('aria-label');
  if (label) return label;
  const copy = row.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]'))
    hidden.remove();
  return copy.textContent ?? '';
}

/** The rows on screen, in order; a folded group is one row. */
const shown = (surface: HTMLElement) =>
  Array.from(surface.querySelectorAll('[role^="menuitem"]')).map(nameOf);

const group = (surface: HTMLElement, name: string) =>
  within(surface).getByRole('menuitem', { name });

/** Open a folded group and return the rows inside it. */
function unfold(surface: HTMLElement, name: string): string[] {
  fireEvent.click(group(surface, name));
  return Array.from(
    within(surface)
      .getByRole('group', { name })
      .querySelectorAll('[role^="menuitem"]'),
  ).map(nameOf);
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

describe('the phone chat menu opens on a short first screen', () => {
  test('a chat whose first turn is running shows what it can do now, two folded groups, New chat and Close chat', () => {
    const sheet = mount({ answered: false, working: true }, 'phone');
    expect(shown(sheet)).toEqual([
      'Details',
      'Rename',
      'Jump to a turn…',
      'Make this a Task',
      'Agent',
      // Without a finished reply this is the one way on, so it stands alone.
      'Put in Orbit…',
      'View',
      'New chat',
      'Close chat',
    ]);
    for (const name of ['Agent', 'View'])
      expect(group(sheet, name).getAttribute('aria-expanded')).toBe('false');
    // The sheet is titled with the chat, so no heading repeats "This chat".
    expect(within(sheet).queryByText('This chat')).toBeNull();
  });

  test('a finished chat with the settled inbox on adds Mark done, and a settled one offers Reopen in its place', () => {
    const open = mount(
      { answered: true, working: false, settlement: 'open' },
      'phone',
    );
    expect(shown(open).slice(0, 5)).toEqual([
      'Details',
      'Rename',
      'Jump to a turn…',
      'Make this a Task',
      'Mark done',
    ]);
    cleanup();
    const settled = mount(
      { answered: true, working: true, settlement: 'settled' },
      'phone',
    );
    expect(shown(settled).slice(0, 5)).toEqual([
      'Details',
      'Rename',
      'Jump to a turn…',
      'Make this a Task',
      'Reopen',
    ]);
  });

  test('with developer tools on, the one Developer row stands in for a group of one', () => {
    const sheet = mount(
      { answered: true, working: false, developer: true },
      'phone',
    );
    expect(shown(sheet).slice(-4)).toEqual([
      'View',
      'Event replay',
      'New chat',
      'Close chat',
    ]);
    expect(
      within(sheet).queryByRole('menuitem', { name: 'Developer' }),
    ).toBeNull();
  });
});

describe('each folded group holds its own rows, one group open at a time', () => {
  test('Agent, Continue elsewhere and View hold every other action of a finished project chat', () => {
    const sheet = mount({ answered: true, working: false }, 'phone');
    expect(unfold(sheet, 'Agent')).toEqual([
      'Switch agent…',
      'Start fresh context…',
      'Private memory',
      `Make this ${COORDINATOR_PRODUCT_NAME}`,
    ]);
    // A chat's Station tools are its Agent's (#6067); the menu adds none.
    expect(
      within(sheet).queryByRole('menuitem', { name: /Station tools/ }),
    ).toBeNull();
    expect(unfold(sheet, 'Continue elsewhere')).toEqual([
      'Open a side chat',
      'New chat from here',
      'Put in Orbit…',
    ]);
    // Opening one group folds the last one.
    expect(group(sheet, 'Agent').getAttribute('aria-expanded')).toBe('false');
    expect(within(sheet).queryByRole('group', { name: 'Agent' })).toBeNull();
    expect(unfold(sheet, 'View')).toEqual([
      'Add summary',
      'Task context',
      'Open project',
      'Open in Chats',
      'Open in Coding',
    ]);
    fireEvent.click(group(sheet, 'View'));
    expect(within(sheet).queryByRole('group', { name: 'View' })).toBeNull();
  });

  test('a chat with no finished reply leaves out the side chat and the fork, and explains Switch agent', () => {
    const sheet = mount({ answered: false, working: true }, 'phone');
    expect(shown(sheet)).toContain('Put in Orbit…');
    for (const name of ['Open a side chat', 'New chat from here'])
      expect(shown(sheet)).not.toContain(name);
    unfold(sheet, 'Agent');
    const blocked = within(sheet).getByRole('menuitem', {
      name: 'Switch agent…',
    });
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    expect(
      document.getElementById(blocked.getAttribute('aria-describedby')!)
        ?.textContent,
    ).toBe('Wait for the current turn to finish.');
  });

  test('an automation chat keeps Open a side chat, refused with the reason', () => {
    const onSideChat = vi.fn();
    const sheet = mount(
      { answered: true, working: false, held: true },
      'phone',
      {
        'side-chat': onSideChat,
      },
    );
    unfold(sheet, 'Continue elsewhere');
    const row = within(sheet).getByRole('menuitem', {
      name: 'Open a side chat',
    });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(row.textContent).toContain(HELD);
    fireEvent.click(row);
    expect(onSideChat).not.toHaveBeenCalled();
  });

  test('a chat outside a project offers Move to a project… and no Task or project rows', () => {
    const sheet = mount(
      { answered: true, working: false, project: false },
      'phone',
    );
    expect(unfold(sheet, 'Continue elsewhere')).toEqual([
      'Open a side chat',
      'New chat from here',
      'Move to a project…',
      'Put in Orbit…',
    ]);
    expect(unfold(sheet, 'View')).toEqual([
      'Add summary',
      'Open in Chats',
      'Open in Coding',
    ]);
  });

  test('choosing a row inside a group runs its one handler and closes the sheet', () => {
    const onMemory = vi.fn();
    const sheet = mount({ answered: true, working: false }, 'phone', {
      memory: onMemory,
    });
    unfold(sheet, 'Agent');
    fireEvent.click(
      within(sheet).getByRole('menuitem', { name: 'Private memory' }),
    );
    expect(onMemory).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
    // Reopened, every group is folded again.
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(
      within(screen.getByRole('dialog', { name: 'More' })).queryByRole('group'),
    ).toBeNull();
  });
});

describe('the desktop menu lists the same groups under their names', () => {
  test('every row is listed, in the sheet’s order, with no folded row', () => {
    const state = {
      answered: true,
      working: false,
      settlement: 'open',
      developer: true,
    } as const;
    const menu = mount(state, 'desktop');
    const desktop = shown(menu);
    expect(
      Array.from(menu.querySelectorAll('.action-overflow__heading')).map(
        (heading) => heading.textContent,
      ),
    ).toEqual([
      'This chat',
      'Agent',
      'Continue elsewhere',
      'View',
      'Developer',
    ]);
    expect(desktop.slice(-3, -2)).toEqual(['Event replay']);
    expect(within(menu).queryByRole('menuitem', { name: 'Agent' })).toBeNull();

    cleanup();
    const sheet = mount(state, 'phone');
    const phone = shown(sheet).flatMap((name) =>
      ['Agent', 'Continue elsewhere', 'View'].includes(name)
        ? unfold(sheet, name)
        : [name],
    );
    // A phone alone opens the project from here; the wider bar has its own way.
    expect(phone.filter((name) => name !== 'Open project')).toEqual(desktop);
    expect(desktop.slice(-2)).toEqual(['New chat', 'Close chat']);
  });
});

describe('the Copy group', () => {
  test('the phone sheet folds the clipboard rows into Copy', () => {
    const sheet = mount(
      { answered: true, working: false, copy: true },
      'phone',
    );
    expect(unfold(sheet, 'Copy')).toEqual(['Copy chat ID', 'Copy folder path']);
  });

  test('the desktop menu lists the clipboard rows under a Copy heading', () => {
    const menu = mount(
      { answered: true, working: false, copy: true },
      'desktop',
    );
    expect(
      Array.from(menu.querySelectorAll('.action-overflow__heading')).map(
        (heading) => heading.textContent,
      ),
    ).toContain('Copy');
    expect(menu.textContent).toContain('Copy chat ID');
  });
});

describe('each row has its own mark', () => {
  test('no two rows of a group share a mark, and the information mark is Details’ alone', () => {
    const sheet = mount(
      { answered: true, working: false, settlement: 'open', developer: true },
      'phone',
    );
    const mark = (row: Element) =>
      row.querySelector('.menu-row__glyph path')?.getAttribute('d') ?? '';
    const marksOf = (rows: Element[]) =>
      rows.map((row) => [nameOf(row), mark(row)] as const);
    const top = marksOf(
      Array.from(
        sheet.querySelectorAll(
          '.action-overflow__sheet-rows > [role^="menuitem"]:not(.action-overflow__group)',
        ),
      ),
    );
    const groups = ['Agent', 'Continue elsewhere', 'View'].map((name) => {
      fireEvent.click(group(sheet, name));
      return marksOf(
        Array.from(
          within(sheet)
            .getByRole('group', { name })
            .querySelectorAll('[role^="menuitem"]'),
        ),
      );
    });
    const info = top.find(([name]) => name === 'Details')![1];
    expect(info).not.toBe('');
    for (const rows of [top.slice(0, 4), top.slice(4), ...groups]) {
      const marks = rows.map(([, d]) => d);
      expect(marks.every(Boolean), JSON.stringify(rows)).toBe(true);
      expect(new Set(marks).size, JSON.stringify(rows)).toBe(marks.length);
    }
    const borrowed = [...top, ...groups.flat()].filter(
      ([name, d]) => d === info && name !== 'Details',
    );
    expect(borrowed).toEqual([]);
  });
});
