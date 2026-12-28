// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { DockShellChrome } from '../../../hooks/useDockShellChrome';

vi.mock('../../../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: () => '',
  useShortcutDisplayLookup: () => () => '',
}));

import { ChatWorkspaceHeader } from '../ChatWorkspaceHeader';
import { MobileDockHeaderLeadingContext } from '../MobileDockHeaderLeading';

interface Scene {
  phone?: boolean;
  open?: boolean;
  maximized?: boolean;
  /** A pane with no dock around it (the Chats page). */
  fullscreen?: boolean;
  showing?: 'chat' | 'start' | 'none';
  /** The Chats list where the chat would be (a phone, a narrow dock). */
  inboxOpen?: boolean;
  /** The Chats list as a column beside the chat. */
  inboxColumn?: boolean;
  inboxBeside?: boolean;
  changes?: boolean;
  /**
   * What the menu has to list. A chat's own rows by default; `pane` is what
   * is left without a chat (the region's other pane); `none` is nothing.
   */
  rows?: 'chat' | 'pane' | 'none';
  /** Chats working, and whether the one on screen is among them. */
  working?: number;
  workingHere?: boolean;
  othersNeedYou?: number;
  unread?: number;
  /** A phone host puts a control of its own at the bar's start. */
  hostLeading?: boolean;
  untitled?: boolean;
}

const onNewChat = vi.fn();
const toggleDockMaximize = vi.fn();
const onSwitchPane = vi.fn();

function renderBar(scene: Scene) {
  const rows = scene.rows ?? 'chat';
  const chrome = {
    canMaximize: true,
    isDockMaximized: scene.maximized ?? false,
    isDockOpen: scene.open ?? true,
    availableDockSlotPlacements: ['bottom'],
    effectiveDockSlotPlacement: 'bottom',
    toggleDockMaximize,
    setRegionOpen: vi.fn(),
    onHeaderDragPointerDown: vi.fn(),
    onHeaderDragClickCapture: vi.fn(),
  } as unknown as DockShellChrome;
  render(
    <MobileDockHeaderLeadingContext.Provider
      value={
        scene.hostLeading ? (
          <button type="button" aria-label="Switch tool, current: Chat" />
        ) : null
      }
    >
      <ChatWorkspaceHeader
        chrome={chrome}
        title={scene.untitled ? 'New chat' : 'A chat'}
        untitled={scene.untitled}
        isMobile={scene.phone ?? false}
        fullscreen={scene.fullscreen ?? false}
        paletteAnchor={createRef()}
        inbox={{
          column: scene.inboxColumn ?? false,
          open: scene.inboxOpen ?? false,
          needsYou: 0,
          othersNeedYou: scene.othersNeedYou,
          working: scene.working ?? 0,
          workingHere: scene.workingHere,
          unread: scene.unread ?? 0,
          trigger: createRef(),
          onToggle: vi.fn(),
        }}
        details={
          rows === 'chat'
            ? { open: false, trigger: createRef(), onOpen: vi.fn() }
            : undefined
        }
        changes={
          scene.changes ? { count: 2, open: false, onOpen: vi.fn() } : undefined
        }
        codingLayout={{ label: 'Open in Coding', onSelect: vi.fn() }}
        showing={scene.showing}
        inboxBeside={scene.inboxBeside}
        onNewChat={onNewChat}
        actions={
          rows === 'chat'
            ? [{ key: 'rename', label: 'Rename', onSelect: vi.fn() }]
            : rows === 'pane'
              ? [
                  {
                    key: 'switch-pane-terminal',
                    group: 'dock' as const,
                    label: 'Switch to Terminal',
                    onSelect: onSwitchPane,
                  },
                ]
              : []
        }
      />
    </MobileDockHeaderLeadingContext.Provider>,
  );
}

/** The controls beside the title, by name, in the order they stand. */
const bar = () =>
  Array.from(
    document.querySelectorAll('.chat-workspace-header__actions button'),
  ).map((button) => button.getAttribute('aria-label'));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('beside its list an empty chat has no name, and a named one is set off from “Chats”', () => {
  const beside = { inboxColumn: true, inboxOpen: true };
  const zone = () =>
    document.querySelector<HTMLElement>('.chat-workspace-header__title-zone')!;
  renderBar({ ...beside, untitled: true });
  expect(zone().textContent).toBe('');
  expect(zone().dataset.besideList).toBeUndefined();
  cleanup();
  renderBar(beside);
  expect(zone().textContent).toBe('A chat');
  expect(zone().dataset.besideList).toBeDefined();
  cleanup();
  // Without the list beside it, the name is all that says what this is.
  renderBar({ untitled: true });
  expect(zone().textContent).toBe('New chat');
});

describe('the Chat workspace bar’s actions in each state of the dock', () => {
  // A phone: Back, the title and three controls at most, the size control
  // last, in the corner, in the document as on screen.
  test.each<[string, Scene, string[]]>([
    [
      'open at half on a chat',
      { phone: true },
      ['More', 'New chat', 'Full screen chat'],
    ],
    [
      'open at full on a chat',
      { phone: true, maximized: true },
      ['More', 'New chat', 'Restore chat size'],
    ],
    [
      'a chat with changed files keeps three controls',
      { phone: true, maximized: true, changes: true },
      ['More', 'New chat', 'Restore chat size'],
    ],
    [
      'open on the start composer, with another pane to switch to',
      { phone: true, maximized: true, showing: 'start', rows: 'pane' },
      ['More', 'Restore chat size'],
    ],
    [
      'open on the start composer with nothing to list',
      { phone: true, maximized: true, showing: 'start', rows: 'none' },
      ['Restore chat size'],
    ],
    [
      'open with no chat, with another pane to switch to',
      { phone: true, maximized: true, showing: 'none', rows: 'pane' },
      ['More', 'New chat', 'Restore chat size'],
    ],
    [
      'open with no chat and nothing to list',
      { phone: true, maximized: true, showing: 'none', rows: 'none' },
      ['New chat', 'Restore chat size'],
    ],
  ])('a phone, %s', (_name, scene, expected) => {
    renderBar(scene);
    expect(bar()).toEqual(expected);
  });

  test('from a draft on a phone the menu reaches the region’s other pane', () => {
    renderBar({ phone: true, maximized: true, showing: 'start', rows: 'pane' });
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'More' })).getByRole(
        'menuitem',
        { name: 'Switch to Terminal' },
      ),
    );
    expect(onSwitchPane).toHaveBeenCalledOnce();
  });

  test.each<[string, Scene]>([
    ['a phone’s draft', { phone: true, showing: 'start', rows: 'none' }],
    ['a phone with no chat', { phone: true, showing: 'none', rows: 'none' }],
    ['a computer’s draft', { showing: 'start', rows: 'none' }],
    ['a computer with no chat', { showing: 'none', rows: 'none' }],
  ])('%s with nothing to list draws no menu button', (_name, scene) => {
    renderBar(scene);
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    expect(
      document.querySelector('.chat-workspace-header__actions [aria-haspopup]'),
    ).toBeNull();
  });

  // A computer keeps Open in Coding and the changes count before the three,
  // its menu in every state but the inbox list, and Hide chat at the edge.
  test.each<[string, Scene, string[]]>([
    [
      'open on a chat',
      {},
      ['Open in Coding', 'New chat', 'Full screen chat', 'More', 'Hide chat'],
    ],
    [
      'maximized on a chat with changed files',
      { maximized: true, changes: true },
      [
        'Open in Coding',
        'Changes: 2 files',
        'New chat',
        'Restore chat size',
        'More',
        'Hide chat',
      ],
    ],
    [
      'a chat with the inbox column beside it',
      { inboxColumn: true, inboxOpen: true },
      ['Open in Coding', 'Full screen chat', 'More', 'Hide chat'],
    ],
    [
      'a narrow dock on the inbox list',
      { inboxOpen: true },
      ['Full screen chat', 'Hide chat'],
    ],
    [
      'open on the start composer',
      { showing: 'start' },
      ['Open in Coding', 'Full screen chat', 'More', 'Hide chat'],
    ],
    [
      'open with no chat and nothing to list',
      { showing: 'none', rows: 'none' },
      ['Open in Coding', 'New chat', 'Full screen chat', 'Hide chat'],
    ],
    [
      'collapsed on a chat',
      { open: false },
      ['Open in Coding', 'New chat', 'Full screen chat', 'More', 'Show chat'],
    ],
    [
      'the Chats page, whose list has New chat',
      { fullscreen: true, inboxBeside: true },
      ['Open in Coding', 'More'],
    ],
  ])('a computer, %s', (_name, scene, expected) => {
    renderBar(scene);
    expect(bar()).toEqual(expected);
  });

  // A layout's centre and the Chats page are not a dock: there is nothing to
  // size, so a phone there offers no size control (in the Coding centre it
  // changed only the address).
  test('a phone’s full-screen placement has no size control', () => {
    renderBar({ phone: true, fullscreen: true });
    expect(bar()).toEqual(['More', 'New chat']);
    expect(
      screen.queryByRole('button', {
        name: /Full screen chat|Restore chat size/,
      }),
    ).toBeNull();
  });

  // A phone host's own leading control (the Coding view's tool picker) leads
  // this bar as it leads the dock's own, so no chat screen is without it.
  test('a phone host’s leading control leads the bar, before Back', () => {
    renderBar({ phone: true, fullscreen: true, hostLeading: true });
    const controls = Array.from(
      document.querySelectorAll('.chat-workspace-header button'),
    ).map((button) => button.getAttribute('aria-label'));
    expect(controls.slice(0, 2)).toEqual([
      'Switch tool, current: Chat',
      'Back to chats',
    ]);
  });

  test('a computer’s bar does not draw a phone host’s control', () => {
    renderBar({ fullscreen: true, hostLeading: true });
    expect(
      screen.queryByRole('button', { name: 'Switch tool, current: Chat' }),
    ).toBeNull();
  });

  test('New chat and the size control do what they say', () => {
    renderBar({ phone: true, maximized: true });
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(onNewChat).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Restore chat size' }));
    expect(toggleDockMaximize).toHaveBeenCalledOnce();
  });
});

describe('a phone’s Back to chats says what the chats behind this one are doing', () => {
  const back = () => screen.getByRole('button', { name: 'Back to chats' });
  const described = () =>
    document.getElementById(back().getAttribute('aria-describedby') ?? '')
      ?.textContent;
  const mark = () =>
    back().querySelector('.chats-mark')?.getAttribute('data-mark');

  test('another chat working draws a working row’s ring and says so', () => {
    renderBar({ phone: true, working: 1 });
    expect(mark()).toBe('working');
    expect(described()).toBe('1 other chat working');
    expect(back().getAttribute('title')).toBe(
      'Back to chats, 1 other chat working',
    );
  });

  test('the chat on screen working alone draws no mark', () => {
    renderBar({ phone: true, working: 1, workingHere: true });
    expect(mark()).toBeUndefined();
    expect(back().getAttribute('aria-describedby')).toBeNull();
    expect(back().getAttribute('title')).toBe('Back to chats');
  });

  test('this chat and two others working, with unread replies: one mark, for the working ones', () => {
    renderBar({ phone: true, working: 3, workingHere: true, unread: 4 });
    expect(mark()).toBe('working');
    expect(back().querySelectorAll('.chats-mark')).toHaveLength(1);
    expect(back().querySelector('.chats-mark')?.textContent).toBe('');
    expect(described()).toBe('2 other chats working, 4 have new replies');
  });

  test('another chat that needs the person comes before all else', () => {
    renderBar({ phone: true, othersNeedYou: 2, working: 1, unread: 9 });
    expect(mark()).toBe('needs-you');
    expect(described()).toBe(
      '2 other chats need you, 1 working, 9 have new replies',
    );
  });

  test('a computer’s toggle counts every working chat in words, and draws one mark', () => {
    renderBar({ working: 1, workingHere: true, unread: 3 });
    const toggle = screen.getByRole('button', {
      name: 'Show chats, 1 working, 3 unread',
    });
    const marks = [...toggle.querySelectorAll('.chats-mark')];
    expect(marks.map((mark) => mark.getAttribute('data-mark'))).toEqual([
      'working',
    ]);
    expect(toggle.textContent).toBe('');
  });
});
