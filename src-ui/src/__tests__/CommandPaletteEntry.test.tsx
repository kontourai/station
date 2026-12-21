/**
 * @vitest-environment jsdom
 */

/**
 * #4694: the visible palette entry; navigation-22: the empty palette (Go to,
 * Actions, Chats), its phone sheet and the footer's hints. The pill and the palette are mounted together and connected only
 * by the real `open-command-palette` window event, as in the app shell.
 * Touch emulation (a tapped, unfocused button) is covered in
 * `tests/command-palette.spec.ts`; here the explicit trigger is what proves
 * focus returns to the pill even when the tap did not focus it.
 */

import {
  ConnectionStore,
  ConnectionsProvider,
} from '@kontourai/station-connect';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../app-shell/chat-workspace-preview';
import { commandFrecencyStorage } from '../components/command-frecency-storage';
import {
  emptyQueryGroups,
  type PaletteCommand,
} from '../components/command-palette-utils';

const startup = vi.hoisted(() => ({
  active: false,
  onHandoff: undefined as (() => void) | undefined,
}));

vi.mock('../lib/startup-presentation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/startup-presentation')>()),
  initialStartupIsActive: () => startup.active,
  afterInitialStartup: (callback: () => void) => {
    startup.onHandoff = callback;
    return () => {
      startup.onHandoff = undefined;
    };
  },
}));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'palette-entry-test-authority',
    isCurrent: () => true,
  }),
}));

// Stable references, as the real query cache returns: a fresh array per
// render would re-run every effect keyed on these and never settle.
const sdkData = vi.hoisted(() => ({
  none: [] as unknown[],
  projects: [{ slug: 'alpha', name: 'Alpha' }],
  messages: { matches: [], instances: [] },
  paneCatalog: { descriptors: [], instances: [], availability: [] },
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useAgentsQuery: () => ({ data: sdkData.none }),
  useProjectsQuery: () => ({ data: sdkData.projects }),
  useSkillsQuery: () => ({ data: sdkData.none }),
  usePersonalLayoutsQuery: () => ({ data: sdkData.none }),
  useMessageSearchQuery: () => ({ data: sdkData.messages }),
  usePluginsQuery: () => ({ data: sdkData.none }),
  useServerCapabilitiesQuery: () => ({ data: undefined }),
  useFeaturePreviewsQuery: () => ({
    data: sdkData.none,
    isLoading: false,
    error: null,
  }),
}));

vi.mock('@kontourai/station-sdk/workspace-pane', () => ({
  useProjectWorkspacePanesQuery: () => ({
    data: sdkData.paneCatalog,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

const navigateMock = vi.fn();
const setProjectMock = vi.fn();
vi.mock('../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/NavigationContext')>()),
  useNavigation: () => ({
    navigate: navigateMock,
    setProject: setProjectMock,
    setDockState: vi.fn(),
    selectedProject: 'alpha',
    selectedProjectLayout: null,
    activeChat: null,
    activeConversation: null,
    isDockOpen: false,
  }),
}));
vi.mock('../contexts/RegionModelContext', () => ({}));
vi.mock('../components/project-sidebar/pill-region-open', () => ({
  useSidebarPillRegions: () => ({ regions: [], openInRegion: vi.fn() }),
}));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => vi.fn(),
  useShowSurfacePage: () => vi.fn(),
}));

let isMobileMock = false;
let paletteShortcut: string | undefined;
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isMobile: isMobileMock }),
}));
vi.mock('../hooks/useIsMobile', () => ({
  useIsMobile: () => isMobileMock,
}));

const newChat = vi.fn();
vi.mock('../contexts/KeyboardShortcutsContext', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../contexts/KeyboardShortcutsContext')
    >();
  const registry = () => ({
    getDisplay: (id: string) =>
      id === 'command-palette'
        ? (paletteShortcut ?? actual.formatShortcutChord(['cmd'], 'k', true))
        : '',
    getAllShortcuts: () => [
      {
        id: 'dock.newChat',
        key: 't',
        modifiers: ['cmd'],
        description: 'New chat',
        handler: newChat,
      },
      {
        id: 'app.newLayout',
        key: 'n',
        modifiers: ['cmd'],
        description: 'New project',
        handler: vi.fn(),
      },
      {
        id: 'app.shortcuts',
        key: '/',
        modifiers: ['cmd'],
        description: 'Show keyboard shortcuts',
        handler: vi.fn(),
      },
    ],
  });
  return {
    formatShortcutChord: actual.formatShortcutChord,
    evaluateShortcutWhen: () => true,
    useShortcutRegistry: registry,
    // The header pill reads its chord through the provider-optional hook.
    useOptionalShortcutRegistry: registry,
  };
});

// The ⌘K handler is the existing keyboard route; this file drives the pill.
vi.mock('../hooks/useKeyboardShortcut', () => ({
  useKeyboardShortcut: () => {},
}));

import { CommandPaletteHost } from '../components/CommandPaletteHost';
import { CommandPaletteEntry } from '../components/header/CommandPaletteEntry';

async function renderShell(chatWorkspace = false) {
  const values = new Map<string, string>();
  const store = new ConnectionStore({
    storage: {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => values.set(key, value),
      remove: (key) => values.delete(key),
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(['config'], {});
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionsProvider store={store}>
          <ChatWorkspacePreviewContext.Provider
            value={{
              ...DEFAULT_CHAT_WORKSPACE_PREVIEW,
              enabled: chatWorkspace,
            }}
          >
            <header>
              <CommandPaletteEntry />
            </header>
            <CommandPaletteHost />
          </ChatWorkspacePreviewContext.Provider>
        </ConnectionsProvider>
      </QueryClientProvider>,
    );
  });
}

const sectionLabels = () =>
  Array.from(
    document.querySelectorAll('.command-palette__group-label'),
    (node) => node.textContent,
  );
/** Row labels drawn under one group heading, in order. */
const groupRows = (label: string) => {
  const heading = Array.from(
    document.querySelectorAll('.command-palette__group-label'),
  ).find((node) => node.textContent === label);
  return Array.from(
    heading?.parentElement?.querySelectorAll('[role="option"]') ?? [],
    (option) =>
      option.querySelector('.command-palette__option-label')?.textContent ?? '',
  );
};
const highlighted = () =>
  document.getElementById(
    screen
      .getByRole('combobox', { name: 'Search' })
      .getAttribute('aria-activedescendant') ?? '',
  )?.textContent;

beforeEach(() => {
  isMobileMock = false;
  paletteShortcut = undefined;
  startup.active = false;
});

afterEach(() => {
  vi.unstubAllGlobals();
  commandFrecencyStorage.reset();
  navigateMock.mockReset();
  setProjectMock.mockReset();
  newChat.mockReset();
});

describe('CommandPaletteEntry (#4694)', () => {
  test('focuses search when startup releases an already opened palette', async () => {
    startup.active = true;
    await renderShell();
    const pill = screen.getByRole('button', {
      name: /^Search or run a command/,
    });
    fireEvent.click(pill);
    const search = within(
      await screen.findByRole('dialog', { name: 'Search this Station' }),
    ).getByRole('combobox', { name: 'Search' });

    // JSDOM cannot give the native launch dialog exclusive browser focus.
    search.blur();
    expect(document.activeElement).not.toBe(search);
    startup.active = false;
    act(() => startup.onHandoff?.());
    expect(document.activeElement).toBe(search);
  });

  test('the pill opens a keyboard-contained palette and Escape returns focus to it', async () => {
    await renderShell();
    const pill = screen.getByRole('button', {
      name: 'Search or run a command ⌘K',
    });
    expect(pill.textContent).toBe('Search or run a command ⌘K');
    expect(pill.title).toBe('Search or run a command (⌘K)');
    expect(screen.queryByRole('dialog')).toBeNull();

    // A tap need not focus the button; nothing here focuses it.
    expect(document.activeElement).not.toBe(pill);
    fireEvent.click(pill);
    const dialog = await screen.findByRole('dialog', {
      name: 'Search this Station',
    });
    const search = within(dialog).getByRole('combobox', { name: 'Search' });
    const first = within(dialog).getByRole('button', {
      name: 'Search tasks and messages',
    });
    expect(document.activeElement).toBe(search);

    const user = userEvent.setup();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(first);
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(first);
    await user.tab();
    expect(document.activeElement).toBe(first);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(pill));
  });

  test('clearing the shortcut leaves the desktop action without a keycap', async () => {
    paletteShortcut = 'Not set';
    await renderShell();
    const label = 'Search or run a command';
    const pill = screen.getByRole('button', { name: label });
    expect(pill.textContent).toBe(label);
    expect(pill.title).toBe(label);
    expect(pill.querySelector('kbd')).toBeNull();
  });

  test('on a phone it is a glyph-only control with the same name', async () => {
    isMobileMock = true;
    await renderShell();
    const pill = screen.getByRole('button', {
      name: 'Search or run a command',
    });
    expect(pill.textContent).toBe('');
    expect(pill.title).toBe('Search or run a command');
    fireEvent.click(pill);
    expect(
      await screen.findByRole('dialog', { name: 'Search this Station' }),
    ).toBeTruthy();
    // No keyboard to learn shortcuts for, and no footer to teach them: the
    // palette is a one-column bottom sheet (navigation-22).
    expect(groupRows('Actions')).toContain('New chat');
    expect(screen.queryByRole('list', { name: 'Palette keys' })).toBeNull();
    // ...and no row shows a chord either: the keys are hidden together.
    expect(document.querySelector('.command-palette__key')).toBeNull();
    expect(document.querySelector('.command-palette--sheet')).not.toBeNull();
    expect(
      document.querySelector('.command-palette__group-rows--columns'),
    ).toBeNull();
  });
});

describe('CommandPalette empty query (navigation-22)', () => {
  test('shows Go to then Actions, in two columns, navigable in drawn order', async () => {
    await renderShell();
    fireEvent.click(
      screen.getByRole('button', { name: /^Search or run a command/ }),
    );

    await screen.findByRole('dialog', { name: 'Search this Station' });
    expect(sectionLabels()).toEqual(['Go to', 'Actions']);
    // Go to and Actions run in two columns where there is room.
    expect(
      document.querySelectorAll('.command-palette__group-rows--columns'),
    ).toHaveLength(2);
    expect(groupRows('Go to')).toContain('Alpha');
    // The rest of the index is found by typing: no Suggestions, Recent or
    // Places, and no "Commands" group of every registered shortcut.
    expect(sectionLabels()).not.toContain('Suggestions');
    expect(sectionLabels()).not.toContain('Recent');
    expect(sectionLabels()).not.toContain('Places');
    expect(sectionLabels()).not.toContain('Commands');
    expect(
      screen
        .getAllByRole('option')
        .filter((option) => option.textContent?.startsWith('Alpha')),
    ).toHaveLength(1);

    const listbox = screen.getByRole('listbox');
    const newChatRow = within(listbox).getByRole('option', {
      name: /New chat/,
    });
    expect(newChatRow.querySelector('kbd')?.textContent).toMatch(
      /^(⌘T|Ctrl\+T)$/,
    );

    // The first row is Home; ArrowDown walks the rows in the order drawn, and
    // Enter runs exactly the highlighted row.
    expect(highlighted()).toContain('Home');
    const dialog = screen.getByRole('dialog');
    let guard = 0;
    while (!highlighted()?.startsWith('Alpha') && guard++ < 40) {
      fireEvent.keyDown(dialog, { key: 'ArrowDown' });
    }
    expect(highlighted()).toMatch(/^Alpha/);
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(setProjectMock).toHaveBeenCalledWith('alpha');
    expect(newChat).not.toHaveBeenCalled();
  });

  test.each([true, false])(
    'a typed query replaces the empty groups with Chat workspace %s',
    async (chatWorkspace) => {
      await renderShell(chatWorkspace);
      fireEvent.click(
        screen.getByRole('button', { name: /^Search or run a command/ }),
      );
      await screen.findByRole('dialog', { name: 'Search this Station' });
      expect(sectionLabels()).toContain('Go to');
      expect(
        screen.getByRole('button', {
          name: 'Search tasks and messages',
        }),
      ).toBeTruthy();

      fireEvent.change(screen.getByRole('combobox', { name: 'Search' }), {
        target: { value: 'alpha' },
      });
      const results = within(screen.getByRole('listbox'));
      expect(results.getAllByRole('option')[0]).toBe(
        results.getByRole('option', { name: /^Alpha/ }),
      );
      if (chatWorkspace) {
        expect(
          results.queryByRole('option', { name: /^Ask Station/ }),
        ).toBeNull();
      } else {
        expect(results.getAllByRole('option').at(-1)?.textContent).toBe(
          'Ask Station about “alpha”',
        );
      }
      expect(sectionLabels()).toEqual([]);
      expect(
        document.querySelector('.command-palette__group-rows--columns'),
      ).toBeNull();
    },
  );

  test('shows the footer: Move, Open, Open beside and the actions-only hint', async () => {
    await renderShell();
    fireEvent.click(
      screen.getByRole('button', { name: /^Search or run a command/ }),
    );
    const legend = await screen.findByRole('list', { name: 'Palette keys' });
    expect(legend.textContent).toContain('Move');
    expect(legend.textContent).toContain('Open beside');
    expect(legend.textContent).toContain('for actions only');
    // Global find closes from its own labelled control.
    expect(screen.getByRole('button', { name: 'Close search' })).toBeTruthy();
  });
});

describe('emptyQueryGroups', () => {
  const command = (id: string, group: string, extra = {}): PaletteCommand => ({
    id,
    label: id,
    group,
    run: () => {},
    ...extra,
  });
  const commands = [
    command('command:dock.newChat', 'Actions'),
    command('command:app.newLayout', 'Actions'),
    command('command:off', 'Actions', { disabled: true }),
    command('action:add-provider', 'Actions'),
    command('action:troubleshoot', 'Actions'),
    command('nav:settings', 'Go to', { goToOrder: 140 }),
    command('nav:home', 'Go to', { goToOrder: 10 }),
    command('nav:developer', 'Go to'),
    command('project:a', 'Go to', { goToOrder: 30 }),
    command('project:b', 'Go to', { goToOrder: 30 }),
    command('app:x', 'Go to', { goToOrder: 40 }),
    command('chat:1', 'Chats'),
    command('message:x', 'Messages'),
  ];

  test('orders Go to by place, leads Actions with the common ones, and lists each row once', () => {
    expect(
      emptyQueryGroups(commands).map((group) => [
        group.label,
        group.commands.map((row) => row.id),
      ]),
    ).toEqual([
      [
        'Go to',
        ['nav:home', 'project:a', 'project:b', 'app:x', 'nav:settings'],
      ],
      [
        'Actions',
        [
          'command:dock.newChat',
          'command:app.newLayout',
          'action:add-provider',
        ],
      ],
      ['Chats', ['chat:1']],
    ]);
  });

  test('leaves out what is found by typing, and caps Chats at six', () => {
    const rows = emptyQueryGroups(commands).flatMap((group) =>
      group.commands.map((row) => row.id),
    );
    expect(rows).not.toContain('nav:developer');
    expect(rows).not.toContain('action:troubleshoot');
    expect(rows).not.toContain('message:x');

    const many = Array.from({ length: 9 }, (_, index) =>
      command(`chat:${index}`, 'Chats'),
    );
    expect(
      emptyQueryGroups(many).find((group) => group.label === 'Chats')?.commands,
    ).toHaveLength(6);
  });

  test('is empty when there is nothing to list', () => {
    expect(emptyQueryGroups([])).toEqual([]);
  });
});
