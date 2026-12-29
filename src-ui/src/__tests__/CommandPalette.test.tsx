import type { ApprovalAttentionItem } from '@kontourai/station-contracts/attention';
/**
 * @vitest-environment jsdom
 */

import {
  ConnectionStore,
  ConnectionsProvider,
} from '@kontourai/station-connect';
import {
  createWorkspaceCodingTerminalPaneInstance,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
} from '@kontourai/station-contracts/workspace-coding-panels';
import { WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR } from '@kontourai/station-contracts/workspace-file-preview';
import { paneAdaptationFromLayoutTab } from '@kontourai/station-contracts/workspace-pane-layout-adapter';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { commandFrecencyStorage } from '../components/command-frecency-storage';
import {
  fuzzyScore,
  type PaletteCommand,
  rankCommands,
} from '../components/command-palette-utils';
import { activeChatsStore } from '../contexts/active-chats-store';
import { navigationStore } from '../contexts/navigation-store';
import {
  openChatIdentitiesSnapshot,
  openChatsStore,
} from '../contexts/open-chats-store';
import { pluginRegistry } from '../core/PluginRegistry';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { REGION_SURFACE_REGISTRY } from '../regions/region-model';
import { findDialogWithControl } from './fixtures/dialog-with-control';

// --- SDK + navigation mocks ------------------------------------------------

let enableGlobalFind = false;
let agentsMock: any[] = [];
let appsMock: any[] = [];
let stationNameMock: string | undefined;
const openInRegionMock = vi.fn();
let projectsMock: any[] = [];
let skillsMock: any[] = [];
let pluginsMock: any[] = [];
let paneCatalogMock: any = {
  descriptors: [],
  instances: [],
  availability: [],
};
let selectedProjectLayoutMock: string | null = null;
let messageSearchMock: any = { matches: [], instances: [] };
let attentionProjection: unknown;
// The operator read the palette asks for Device hosts: no answer by default,
// as a refusal or a failed read leaves it.
const NO_OPERATOR_ANSWER = { data: undefined, isError: true };
let pluginVisibilityMock: any = NO_OPERATOR_ANSWER;
const registeredCommand = vi.fn();
let registeredShortcutAvailability: { disabled?: boolean; when?: unknown } = {};
let registeredShortcutIdentity = {
  id: 'app.registered',
  key: 'j',
  modifiers: ['cmd'] as ('cmd' | 'ctrl' | 'shift' | 'alt')[],
  description: 'Run registered command',
};
let additionalRegisteredShortcutIdentities: (typeof registeredShortcutIdentity)[] =
  [];
let shortcutWhenEnabled = true;

// Counts index rebuilds. `rankCommands` runs inside the palette's `useMemo`
// over `commands`, so a call here means the whole command list was rebuilt,
// reranked and regrouped — the work is about.
const indexRebuilds = vi.hoisted(() => ({ count: 0 }));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'ui-scope-test-authority',
    isCurrent: () => true,
  }),
}));

vi.mock('../components/command-palette-utils', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../components/command-palette-utils')
    >();
  return {
    ...actual,
    rankCommands: (query: string, commands: PaletteCommand[]) => {
      indexRebuilds.count += 1;
      return actual.rankCommands(query, commands);
    },
  };
});

/** Whether the viewer is known to be somebody else than the Station's owner. */
let viewerIsMember = false;
vi.mock('../hooks/useStationPolicyReadOnly', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../hooks/useStationPolicyReadOnly')
  >()),
  useIsStationMember: () => viewerIsMember,
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useAgentsQuery: () => ({ data: agentsMock }),
  useAttentionQuery: () => ({ data: attentionProjection }),
  useProjectsQuery: () => ({ data: projectsMock }),
  useSkillsQuery: () => ({ data: skillsMock }),
  usePersonalLayoutsQuery: () => ({ data: appsMock }),
  useMessageSearchQuery: () => ({ data: messageSearchMock }),
  // #1418/#1419: keep the plugin command rows' source inert here too, rather
  // than letting the real hook fetch in a test with no server.
  usePluginsQuery: () => ({ data: pluginsMock }),
  usePluginVisibilityQuery: () => pluginVisibilityMock,
  // Pane availability consumes deployment facts through the public SDK; this
  // palette test deliberately keeps that independent query inert.
  useServerCapabilitiesQuery: () => ({ data: undefined }),
  // archive#3313: surface visibility flags read the previews query; keep it
  // inert (no previews enabled) rather than letting the real hook fetch.
  useFeaturePreviewsQuery: () => ({
    data: enableGlobalFind ? [{ id: 'global-find', enabled: true }] : [],
    isLoading: false,
    error: null,
  }),
}));

vi.mock('@kontourai/station-sdk/workspace-pane', () => ({
  useProjectWorkspacePanesQuery: () => ({
    data: paneCatalogMock,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

const navigateMock = vi.fn();
const showSurfaceMock = vi.fn();
const showSurfacePageMock = vi.fn();
const setProjectMock = vi.fn();
const setDockStateMock = vi.fn();

vi.mock('../contexts/NavigationContext', async () => ({
  navigationStore: (await import('../contexts/navigation-store'))
    .navigationStore,
  // #1418/#1419 review, MEDIUM: `activeChat`/`activeConversation`/
  // `isDockOpen` are read live off the REAL navigationStore singleton
  // (subscribed, so a test's `navigationStore.setActiveChat`/`setDockState`
  // call is observed) — the palette's seed-composer availability now
  // depends on them. Every action stays the existing static spy.
  useNavigation: () => {
    const snapshot = useSyncExternalStore(
      navigationStore.subscribe,
      navigationStore.getSnapshot,
      navigationStore.getSnapshot,
    );
    return {
      navigate: navigateMock,
      setProject: setProjectMock,
      setDockState: setDockStateMock,
      selectedProject: 'alpha',
      selectedProjectLayout: selectedProjectLayoutMock,
      activeChat: snapshot.activeChat,
      activeConversation: snapshot.activeConversation,
      isDockOpen: snapshot.isDockOpen,
    };
  },
}));
vi.mock('../contexts/RegionModelContext', () => ({}));
// The regions an app may open beside, and the call that opens it.
vi.mock('../components/project-sidebar/pill-region-open', () => ({
  useSidebarPillRegions: () => ({
    regions: ['left', 'right', 'bottom'],
    openInRegion: openInRegionMock,
  }),
}));
vi.mock('../hooks/useActiveStationName', () => ({
  useActiveStationName: () => stationNameMock,
}));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurfaceMock,
  useShowSurfacePage: () => showSurfacePageMock,
}));

// #1418/#1419: the coordinator itself is unit-tested against a scripted
// transport (plugin-command-effect-coordinator.test.ts). Here the palette's
// OWN wiring is under test — which target/context it builds, and what its
// `apply` closure does — so the coordinator is a plain capture point.
const pluginCommandRunMock = vi.hoisted(() => vi.fn());
vi.mock('../components/plugin-command-effect-transport', () => ({
  getPluginCommandEffectCoordinator: () => ({
    runCommand: pluginCommandRunMock,
  }),
}));

let inDesktopApp = false;
let quitShortcut:
  | {
      id: string;
      key: string;
      modifiers: string[];
      description: string;
      handler: () => void;
    }
  | undefined;
const invokeDesktopCommand = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeDesktopCommand }));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    isMobile: false,
    isTauri: inDesktopApp,
    isDesktop: inDesktopApp,
    target: inDesktopApp ? 'windows' : 'web',
  }),
}));

vi.mock('../contexts/KeyboardShortcutsContext', async (importOriginal) => ({
  // The real chord spelling: the palette shows what the registry would.
  formatShortcutChord: (
    await importOriginal<
      typeof import('../contexts/KeyboardShortcutsContext')
    >()
  ).formatShortcutChord,
  evaluateShortcutWhen: () => shortcutWhenEnabled,
  useShortcutRegistry: () => ({
    getAllShortcuts: () => [
      ...(quitShortcut ? [quitShortcut] : []),
      {
        ...registeredShortcutIdentity,
        handler: registeredCommand,
        ...registeredShortcutAvailability,
      },
      ...additionalRegisteredShortcutIdentities.map((identity) => ({
        ...identity,
        handler: registeredCommand,
        ...registeredShortcutAvailability,
      })),
      // The real registry always carries these nine, whatever the session
      // count is — that is exactly SHELL-19's defect, so the harness has to
      // reproduce it or the assertion below proves nothing.
      ...Array.from({ length: 9 }, (_, index) => ({
        id: `dock.session${index + 1}`,
        key: String(index + 1),
        modifiers: ['cmd'],
        description: `Switch to session ${index + 1}`,
        handler: vi.fn(),
      })),
      {
        id: 'dock.newChat',
        key: 't',
        modifiers: ['cmd'],
        description: 'New chat',
        handler: vi.fn(),
      },
      {
        id: 'app.newLayout',
        key: 'n',
        modifiers: ['cmd'],
        description: 'New project',
        handler: vi.fn(),
      },
      {
        id: 'app.settings',
        key: ',',
        modifiers: ['cmd'],
        description: 'Toggle settings',
        handler: vi.fn(),
      },
    ],
  }),
}));

// Capture the registered ⌘K handler so tests can "open" the palette without a
// full KeyboardShortcutsProvider.
let openHandler: (() => void) | null = null;
vi.mock('../hooks/useKeyboardShortcut', () => ({
  useKeyboardShortcut: (
    id: string,
    key: string,
    modifiers: string[],
    description: string,
    handler: () => void,
    enabled = true,
  ) => {
    if (id === 'app.quit') {
      quitShortcut = enabled
        ? { id, key, modifiers, description, handler }
        : undefined;
    } else {
      openHandler = handler;
    }
  },
}));

import { CommandPaletteHost } from '../components/CommandPaletteHost';
import { MOBILE_MEDIA_QUERY } from '../hooks/useIsMobile';
import { DesktopWindowShortcuts } from '../platform/native/DesktopWindowShortcuts';

afterEach(() => {
  inDesktopApp = false;
  invokeDesktopCommand.mockClear();
  enableGlobalFind = false;
  indexRebuilds.count = 0;
  navigateMock.mockReset();
  showSurfaceMock.mockReset();
  showSurfacePageMock.mockReset();
  setProjectMock.mockReset();
  setDockStateMock.mockReset();
  registeredCommand.mockReset();
  openHandler = null;
  agentsMock = [];
  appsMock = [];
  stationNameMock = undefined;
  openInRegionMock.mockReset();
  projectsMock = [];
  skillsMock = [];
  viewerIsMember = false;
  pluginsMock = [];
  pluginCommandRunMock.mockReset();
  paneCatalogMock = { descriptors: [], instances: [], availability: [] };
  selectedProjectLayoutMock = null;
  messageSearchMock = { matches: [], instances: [] };
  attentionProjection = undefined;
  pluginVisibilityMock = NO_OPERATOR_ANSWER;
  registeredShortcutAvailability = {};
  registeredShortcutIdentity = {
    id: 'app.registered',
    key: 'j',
    modifiers: ['cmd'],
    description: 'Run registered command',
  };
  additionalRegisteredShortcutIdentities = [];
  shortcutWhenEnabled = true;
  commandFrecencyStorage.reset();
});

/**
 * The shape `handleTextDeltaEvent` writes per streamed token
 * (`streamHandlers.ts`): one `updateChat` carrying the growing assistant
 * message and a `sending` status. Nothing here is part of a chat's identity.
 */
function streamTokens(sessionId: string, count: number) {
  let content = '';
  for (let token = 0; token < count; token += 1) {
    content += `token ${token} `;
    activeChatsStore.updateChat(sessionId, {
      status: 'sending',
      streamingMessage: { role: 'assistant', content },
    } as never);
  }
}

/**
 * The same stream, but each token flushed in its OWN commit — which is what
 * a real stream does, one network event per token. Batching all of them into
 * a single `act` would collapse 25 store notifications into one re-render and
 * hide most of the cost this test exists to measure.
 */
async function streamTokensCommitted(sessionId: string, count: number) {
  let content = '';
  for (let token = 0; token < count; token += 1) {
    content += `token ${token} `;
    const next = content;
    await act(async () => {
      activeChatsStore.updateChat(sessionId, {
        status: 'sending',
        streamingMessage: { role: 'assistant', content: next },
      } as never);
    });
  }
}

/** Types into the palette: the rest of the index appears as you type. */
async function typeQuery(value: string) {
  fireEvent.change(screen.getByRole('combobox'), { target: { value } });
  await vi.waitFor(() =>
    expect(
      document.querySelector('[aria-label="Loading additional commands"]'),
    ).toBeNull(),
  );
}

async function open() {
  await act(async () => {
    openHandler?.();
  });
  await screen.findByRole('combobox', {
    name: /^(Search|Search commands, projects and chats)$/,
  });
}

/**
 * CommandPalette resolves workspace-pane availability, which reads the active
 * connection through the real provider boundary. Keep this harness aligned
 * with the application instead of replacing the hook under test.
 */
async function renderCommandPalette(
  options: { chatWorkspace?: boolean; composer?: React.ReactNode } = {},
) {
  const { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } =
    await import('../app-shell/chat-workspace-preview');
  const values = new Map<string, string>();
  const store = new ConnectionStore({
    storage: {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => values.set(key, value),
      remove: (key) => values.delete(key),
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnMount: false,
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
      },
    },
  });
  queryClient.setQueryData(['config'], {});
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionsProvider store={store}>
          <ChatWorkspacePreviewContext.Provider
            value={{
              ...DEFAULT_CHAT_WORKSPACE_PREVIEW,
              enabled: options.chatWorkspace ?? false,
            }}
          >
            <DesktopWindowShortcuts />
            {options.composer}
            <CommandPaletteHost />
          </ChatWorkspacePreviewContext.Provider>
        </ConnectionsProvider>
      </QueryClientProvider>,
    );
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

test('opens the command palette when cached attention has no items field', async () => {
  attentionProjection = [];
  await renderCommandPalette({ chatWorkspace: true });
  await open();
  expect(screen.getByRole('option', { name: /^New chat/ })).toBeTruthy();
  expect(
    screen.queryByRole('option', { name: /Review pending approvals/ }),
  ).toBeNull();
});

test.each([false, true])(
  'reads cached attention, which its Inbox results need, only once the palette is open (Chat workspace %s)',
  async (chatWorkspace) => {
    const readItems = vi.fn(() => []);
    attentionProjection = {
      get items() {
        return readItems();
      },
    };
    await renderCommandPalette({ chatWorkspace });
    expect(readItems).not.toHaveBeenCalled();

    await open();
    expect(screen.getByRole('option', { name: /^New chat/ })).toBeTruthy();
    expect(readItems).toHaveBeenCalled();
  },
);

test('runs the desktop quit command from the command palette', async () => {
  inDesktopApp = true;
  await renderCommandPalette();
  await open();
  const input = screen.getByRole('combobox', {
    name: 'Search commands, projects and chats',
  });
  await act(async () =>
    fireEvent.change(input, { target: { value: 'Quit Station' } }),
  );
  const quit = screen.getByRole('option', { name: /^Quit Station/ });
  expect(quit.textContent).toMatch(/Ctrl\s*\+?\s*Q/i);
  await act(async () => fireEvent.click(quit));
  await vi.waitFor(() =>
    expect(invokeDesktopCommand).toHaveBeenCalledWith('station_desktop_quit'),
  );
});

// --- fuzzy scorer ----------------------------------------------------------

describe('fuzzyScore', () => {
  test('exact match beats prefix beats subsequence', () => {
    const exact = fuzzyScore('agents', 'Agents');
    const prefix = fuzzyScore('age', 'Agents');
    const sub = fuzzyScore('ats', 'Agents');
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThanOrEqual(0);
  });

  test('returns -1 when not a subsequence', () => {
    expect(fuzzyScore('xyz', 'Agents')).toBe(-1);
  });

  test('empty query scores 0', () => {
    expect(fuzzyScore('', 'Agents')).toBe(0);
  });
});

describe('rankCommands', () => {
  const cmds: PaletteCommand[] = [
    { id: 'a', label: 'Agents', group: 'Navigation', run: vi.fn() },
    { id: 'm', label: 'Monitoring', group: 'Navigation', run: vi.fn() },
    {
      id: 's',
      label: 'Schedule',
      group: 'Navigation',
      keywords: ['cron'],
      run: vi.fn(),
    },
  ];

  test('ranks the closest label first', () => {
    const ranked = rankCommands('ag', cmds);
    expect(ranked[0].id).toBe('a');
  });

  test('matches via keywords', () => {
    const ranked = rankCommands('cron', cmds);
    expect(ranked.map((c) => c.id)).toContain('s');
  });

  test('a typed label outranks another command that claims it as a keyword', () => {
    // 6-OPS-31, measured: typing `monitor` returned ["Activity",
    // "Monitoring"] and Enter navigated to Activity — Activity's `keywords`
    // include monitoring terms and scored an exact 1000, while the surface
    // literally named Monitoring only scored a label prefix.
    const monitorish: PaletteCommand[] = [
      {
        id: 'activity',
        label: 'Activity',
        group: 'Navigation',
        keywords: ['activity', 'sessions', 'monitor', 'events'],
        run: vi.fn(),
      },
      {
        id: 'monitoring',
        label: 'Monitoring',
        group: 'Navigation',
        keywords: ['monitoring', 'observability', 'metrics'],
        run: vi.fn(),
      },
    ];
    expect(rankCommands('monitor', monitorish).map((c) => c.id)).toEqual([
      'monitoring',
      'activity',
    ]);
    // An exact label match still wins outright, and the keyword route still
    // finds a command whose label does not match at all.
    expect(rankCommands('activity', monitorish)[0].id).toBe('activity');
    expect(rankCommands('metrics', monitorish)[0].id).toBe('monitoring');
  });

  test('empty query keeps natural order', () => {
    const ranked = rankCommands('', cmds);
    expect(ranked.map((c) => c.id)).toEqual(['a', 'm', 's']);
  });

  test('drops non-matches', () => {
    const ranked = rankCommands('zzzz', cmds);
    expect(ranked).toHaveLength(0);
  });
});

// --- component behavior ----------------------------------------------------

describe('openChatIdentitiesSnapshot', () => {
  // The reference stability the palette's `useSyncExternalStore` depends on:
  // React bails out of an update when `getSnapshot` returns the same value,
  // so an identity-only projection that reallocated every call would defeat
  // the whole point of narrowing the subscription.
  test('keeps its reference until an identity or label actually changes', () => {
    activeChatsStore.initChat('session-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Refactor the parser',
    });
    try {
      const first = openChatIdentitiesSnapshot();
      expect(first).toEqual([
        {
          sessionId: 'session-alpha',
          label: 'Refactor the parser',
          agentSlug: 'claude',
        },
      ]);

      streamTokens('session-alpha', 10);
      expect(openChatIdentitiesSnapshot()).toBe(first);

      activeChatsStore.updateChat('session-alpha', { title: 'Renamed chat' });
      const renamed = openChatIdentitiesSnapshot();
      expect(renamed).not.toBe(first);
      expect(renamed[0].label).toBe('Renamed chat');

      activeChatsStore.initChat('session-beta', {
        agentSlug: 'codex',
        agentName: 'Codex',
        title: 'Second chat',
      });
      expect(openChatIdentitiesSnapshot()).not.toBe(renamed);
      expect(openChatIdentitiesSnapshot()).toHaveLength(2);
    } finally {
      activeChatsStore.removeChat('session-alpha');
      activeChatsStore.removeChat('session-beta');
    }
  });

  test('falls back to the agent slug, then to a bounded placeholder', () => {
    activeChatsStore.initChat('session-untitled', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: '',
    });
    activeChatsStore.initChat('session-bare');
    try {
      const byId = Object.fromEntries(
        openChatIdentitiesSnapshot().map((chat) => [
          chat.sessionId,
          chat.label,
        ]),
      );
      expect(byId['session-untitled']).toBe('claude');
      expect(byId['session-bare']).toBe('Untitled chat');
    } finally {
      activeChatsStore.removeChat('session-untitled');
      activeChatsStore.removeChat('session-bare');
    }
  });
});

describe('CommandPalette', () => {
  describe('Settings: Device hosts', () => {
    const searchHosts = async () => {
      deviceSettingsStore.set('developerToolsEnabled', true);
      await renderCommandPalette();
      await open();
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: 'device' },
      });
      // Another Developer-tools target answers the same query, so the Settings
      // catalog has loaded when it is on screen.
      await screen.findByRole('option', { name: /Settings: Device setup/i });
    };
    afterEach(() => deviceSettingsStore.set('developerToolsEnabled', false));

    test('is offered once the operator read answered, with Developer tools on', async () => {
      pluginVisibilityMock = {
        data: { principals: [] },
        isSuccess: true,
        isError: false,
      };
      await searchHosts();
      expect(
        screen.getByRole('option', { name: /Settings: Device hosts/i }),
      ).toBeTruthy();
    });

    // What the query reports when a refresh fails after an earlier success: it
    // keeps that success's data and reports the failure beside it.
    const STALE_DATA = { principals: [] };
    test.each([
      [
        'refused (403) after it had answered',
        {
          data: STALE_DATA,
          isSuccess: false,
          isError: true,
          error: new Error('forbidden'),
        },
      ],
      [
        'failed (500) after it had answered',
        {
          data: STALE_DATA,
          isSuccess: false,
          isError: true,
          error: new Error('Server error'),
        },
      ],
    ])(
      'stops being offered when the operator read is %s',
      async (_label, answer) => {
        pluginVisibilityMock = {
          data: STALE_DATA,
          isSuccess: true,
          isError: false,
        };
        await searchHosts();
        expect(
          screen.getByRole('option', { name: /Settings: Device hosts/i }),
        ).toBeTruthy();

        pluginVisibilityMock = answer;
        fireEvent.change(screen.getByRole('combobox'), {
          target: { value: 'devic' },
        });
        await screen.findByRole('option', { name: /Settings: Device setup/i });
        expect(
          screen.queryByRole('option', { name: /Settings: Device hosts/i }),
        ).toBeNull();
      },
    );

    test.each([
      [
        'refused (403)',
        { data: undefined, isError: true, error: new Error('forbidden') },
      ],
      [
        'failed (500)',
        { data: undefined, isError: true, error: new Error('Server error') },
      ],
      ['still pending', { data: undefined, isPending: true }],
    ])(
      'is not offered when the operator read is %s',
      async (_label, answer) => {
        pluginVisibilityMock = answer;
        await searchHosts();
        expect(
          screen.queryByRole('option', { name: /Settings: Device hosts/i }),
        ).toBeNull();
      },
    );
  });

  test.each([
    ['terminal shell', 'Terminal shell', 'host-runtime', 'terminal-shell'],
    [
      'username and password',
      'Accounts and sign-in',
      'system',
      'local-accounts',
    ],
  ])(
    'opens the matching Settings control for %s',
    async (query, title, view, highlight) => {
      await renderCommandPalette();
      await open();
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: query },
      });
      fireEvent.click(
        await screen.findByRole('option', {
          name: (name) => name.startsWith(`Settings: ${title}`),
        }),
      );
      expect(navigateMock).toHaveBeenCalledWith('/settings', {
        view,
        highlight,
      });
    },
  );

  test('identifies Your knowledge as personal and opens its Settings row', async () => {
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'your knowledge' },
    });

    const command = await screen.findByRole('option', {
      name: /Settings: Your knowledge/i,
    });
    expect(command.textContent).toContain('Managed by the Station operator.');
    fireEvent.click(command);

    expect(navigateMock).toHaveBeenCalledWith('/settings', {
      view: 'knowledge',
      highlight: 'personal-knowledge-store',
    });
  });

  test('searches message rows only after two characters and renders hostile excerpts as text', async () => {
    messageSearchMock = {
      matches: [
        {
          conversationId: 'older-session',
          messageId: 'older-message',
          agentSlug: 'claude',
          role: 'assistant',
          excerpt: '<img src=x onerror=alert(1)> cobalt albatross',
          engine: 'claude',
        },
      ],
      instances: [],
    };
    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');
    expect(input.getAttribute('aria-label')).toBe(
      'Search commands, projects and chats',
    );
    expect(input.getAttribute('placeholder')).toBe(
      'Search commands, projects and chats…',
    );
    fireEvent.change(input, { target: { value: 'c' } });
    expect(screen.queryByText(/cobalt albatross/)).toBeNull();
    fireEvent.change(input, { target: { value: 'co' } });
    expect(screen.getByText(/cobalt albatross/)).toBeTruthy();
    expect(screen.getByText(/Project: No project/)).toBeTruthy();
    expect(screen.getByText(/Engine: claude/)).toBeTruthy();
    // A React text node, not parsed model HTML: the hostile string is visible
    // verbatim and creates no image element.
    expect(screen.getByText(/<img src=x/)).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  test('advertises the chats that exist, not nine static session slots', async () => {
    // SHELL-19, measured: the palette listed "Switch to session 1" …
    // "Switch to session 9" as static commands with ONE session open, and
    // eight of those rows ran a handler that returns without doing anything.
    // "New chat" also appeared twice — once from ⌘T, once as an Action whose
    // `run` was byte-identical to "Open chat dock".
    activeChatsStore.initChat('session-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Refactor the parser',
    });
    try {
      await renderCommandPalette();
      await open();
      const labels = () =>
        screen
          .getAllByRole('option')
          .map((option) => option.textContent?.trim() ?? '');

      expect(labels().filter((l) => /^Switch to session/.test(l))).toEqual([]);
      expect(labels().filter((l) => l.startsWith('New chat'))).toHaveLength(1);

      const chatRow = screen
        .getAllByRole('option')
        .find((option) =>
          option.textContent?.startsWith('Refactor the parser'),
        );
      expect(chatRow).toBeTruthy();

      const focus = vi.fn();
      const unregister = openChatsStore.registerNavigation({
        focus,
      });
      fireEvent.click(chatRow!);
      expect(focus).toHaveBeenCalledWith({ sessionId: 'session-alpha' });
      unregister();
    } finally {
      activeChatsStore.removeChat('session-alpha');
    }
  });

  test('lists no chat rows when no chat is open', async () => {
    // The negative half of the derivation: a row exists iff a chat does.
    await renderCommandPalette();
    await open();
    expect(
      screen
        .getAllByRole('option')
        .map((option) => option.textContent?.trim() ?? '')
        .filter((label) => /Switch to session|Refactor the parser/.test(label)),
    ).toEqual([]);
  });

  test('a streaming chat does not rebuild the command index while the palette is closed', async () => {
    // `activeChatsStore` notifies per streamed token, and the palette used
    // to subscribe to that whole snapshot — so every token of every streaming
    // chat rebuilt, reranked and regrouped the entire command index, then the
    // component returned `null` because the palette was shut.
    activeChatsStore.initChat('session-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Refactor the parser',
    });
    try {
      await renderCommandPalette();
      // Deliberately NOT opened.
      const baseline = indexRebuilds.count;

      await streamTokensCommitted('session-alpha', 25);

      expect(indexRebuilds.count).toBe(baseline);
    } finally {
      activeChatsStore.removeChat('session-alpha');
    }
  });

  test('while open, only a chat identity change rebuilds the index', async () => {
    activeChatsStore.initChat('session-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Refactor the parser',
    });
    try {
      await renderCommandPalette();
      await open();
      const afterOpen = indexRebuilds.count;

      // Message-shaped churn: not part of a chat's identity.
      await streamTokensCommitted('session-alpha', 25);
      expect(indexRebuilds.count).toBe(afterOpen);

      // A title change IS an identity change, and must reach the row.
      await act(async () => {
        activeChatsStore.updateChat('session-alpha', {
          title: 'Renamed chat',
        });
      });
      expect(indexRebuilds.count).toBeGreaterThan(afterOpen);
      expect(
        screen
          .getAllByRole('option')
          .some((option) => option.textContent?.startsWith('Renamed chat')),
      ).toBe(true);
    } finally {
      activeChatsStore.removeChat('session-alpha');
    }
  });

  test('renders an unreachable Station distinctly from a searched-and-empty Station', async () => {
    messageSearchMock = {
      matches: [],
      instances: [
        { instanceId: 'empty', instanceName: 'Desk Station', status: 'empty' },
        {
          instanceId: 'down',
          instanceName: 'Remote Station',
          status: 'unreachable',
        },
      ],
    };
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'co' } });

    expect(screen.getByText('Desk Station: no matching messages')).toBeTruthy();
    expect(screen.getByText('Remote Station: unreachable')).toBeTruthy();
  });

  test('keeps remote message identity through selection and never invokes the local chat opener', async () => {
    messageSearchMock = {
      matches: [
        {
          conversationId: 'colliding-thread',
          messageId: 'remote-message',
          agentSlug: 'claude',
          role: 'assistant',
          excerpt: 'cobalt on a second Station',
          sourceInstanceId: 'env-second',
          sourceInstanceName: 'Second Station',
        },
      ],
      instances: [
        {
          instanceId: 'env-second',
          instanceName: 'Second Station',
          status: 'available',
        },
      ],
      deferredInstanceCount: 0,
    };
    const focusLocal = vi.fn();
    const focusRemote = vi.fn();
    const unregister = openChatsStore.registerNavigation({
      focus: focusLocal,
      focusRemote,
    });
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'co' } });

    expect(
      screen.getByText(
        /On Second Station .* Remote opening is not available here; review its connection/,
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('option', { name: /cobalt on a second Station/ }),
    );

    expect(focusRemote).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'colliding-thread',
        sourceInstanceId: 'env-second',
        sourceInstanceName: 'Second Station',
      }),
    );
    expect(focusLocal).not.toHaveBeenCalled();
    expect(
      screen.getByRole('dialog', { name: 'Command palette' }),
    ).toBeTruthy();
    unregister();
  });

  test('uses the Station id for an unnamed remote message and hides a source missing its id', async () => {
    const hit = {
      conversationId: 'collision',
      messageId: 'm',
      agentSlug: 'claude',
      role: 'assistant' as const,
      excerpt: 'cobalt unnamed',
    };
    messageSearchMock = {
      matches: [
        { ...hit, sourceInstanceId: 'peer' },
        { ...hit, excerpt: 'cobalt invalid', sourceInstanceName: 'remote' },
        { ...hit, excerpt: 'cobalt invalid id', sourceInstanceId: 42 },
        {
          ...hit,
          excerpt: 'cobalt malformed label',
          sourceInstanceId: 'other-peer',
          sourceInstanceName: {},
        },
      ],
      instances: [],
      deferredInstanceCount: 0,
    };
    const focus = vi.fn();
    const focusRemote = vi.fn();
    const unregister = openChatsStore.registerNavigation({
      focus,
      focusRemote,
    });
    try {
      await renderCommandPalette();
      await open();
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: 'co' },
      });
      expect(
        screen.queryByRole('option', { name: /cobalt invalid/ }),
      ).toBeNull();
      expect(
        screen.getByRole('option', { name: /cobalt malformed label/ })
          .textContent,
      ).toContain('On other-peer');
      fireEvent.click(screen.getByRole('option', { name: /cobalt unnamed/ }));
      expect(focus).not.toHaveBeenCalled();
      expect(focusRemote).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceInstanceId: 'peer',
          sourceInstanceName: 'peer',
        }),
      );
    } finally {
      unregister();
    }
  });

  test('summarizes deferred Stations instead of rendering one status span per peer', async () => {
    messageSearchMock = {
      matches: [],
      instances: [
        {
          instanceId: 'searched',
          instanceName: 'Desk Station',
          status: 'empty',
        },
      ],
      deferredInstanceCount: 984,
    };
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'co' } });

    expect(
      screen.getByText('984 more instances deferred by capacity limit'),
    ).toBeTruthy();
    expect(screen.queryByText(/not searched \(capacity limit\)/)).toBeNull();
  });

  test('opens on ⌘K handler and renders navigation commands', async () => {
    await renderCommandPalette();
    expect(screen.queryByRole('dialog')).toBeNull();
    await open();
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    expect(dialog).toBeTruthy();
    expect(screen.getByRole('option', { name: /Agents/ })).toBeTruthy();
    // The rest of the index appears as you type, not at once.
    expect(
      screen.queryByRole('option', { name: /Run registered command/ }),
    ).toBeNull();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'registered' },
    });
    expect(
      screen.getByRole('option', { name: /Run registered command/ }),
    ).toBeTruthy();
  });

  // #4407: rows carried a generic "Commands" tag; the chord is what a
  // palette row can teach.
  test('a shortcut-backed row shows its chord instead of a group tag', async () => {
    await renderCommandPalette();
    await open();
    const row = screen.getByRole('option', { name: /New chat/ });
    const chord = row.querySelector('kbd');
    expect(chord?.textContent).toMatch(/^(Ctrl\+T|⌘T)$/);
    expect(row.textContent).not.toContain('Commands');
  });

  test('the Developer destination explains itself', async () => {
    deviceSettingsStore.set('developerToolsEnabled', true);
    try {
      await renderCommandPalette();
      await open();
      await typeQuery('developer');
      expect(
        screen.getByRole('option', { name: /^Developer/ }).textContent,
      ).toContain('Logs, diagnostics and internals of this Station');
    } finally {
      deviceSettingsStore.set('developerToolsEnabled', false);
    }
  });

  test('only registered shell chords are offered; Activity has no chord', async () => {
    const chat = REGION_SURFACE_REGISTRY.get('chat');
    expect(REGION_SURFACE_REGISTRY.has('activity')).toBe(false);
    registeredShortcutIdentity = {
      id: chat!.shortcut!.id,
      key: chat!.shortcut!.key,
      modifiers: [...chat!.shortcut!.modifiers],
      description: 'Toggle Chat region',
    };
    additionalRegisteredShortcutIdentities = [];
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'region' },
    });
    expect(
      screen.queryByRole('option', { name: /Toggle Activity region/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: /Toggle Chat region/ }));
    expect(registeredCommand).toHaveBeenCalledTimes(1);
  });

  // #766 item 4: the Report-a-problem entry point is a palette action that
  // dispatches the host's open event; the dialog itself is lazily hosted by
  // DeferredAppOverlays.
  test('registers Report a problem and dispatches its open event', async () => {
    const { OPEN_REPORT_PROBLEM_EVENT } = await import(
      '../lib/troubleshootEvents'
    );
    const listener = vi.fn();
    window.addEventListener(OPEN_REPORT_PROBLEM_EVENT, listener);
    try {
      await renderCommandPalette();
      await open();
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: 'report a problem' },
      });
      fireEvent.click(screen.getByRole('option', { name: /Report a problem/ }));
      expect(listener).toHaveBeenCalledTimes(1);
      // The palette closes so the dialog is what the user sees next.
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      window.removeEventListener(OPEN_REPORT_PROBLEM_EVENT, listener);
    }
  });

  // #4470: the troubleshoot palette action dispatches the open event that
  // TroubleshootHost (deferred overlays) runs the start flow on.
  test('registers Troubleshoot an issue under its keywords and dispatches its open event', async () => {
    const { OPEN_TROUBLESHOOT_EVENT } = await import(
      '../lib/troubleshootEvents'
    );
    const listener = vi.fn();
    window.addEventListener(OPEN_TROUBLESHOOT_EVENT, listener);
    try {
      await renderCommandPalette();
      for (const keyword of ['triage', 'not working', 'crash', 'debug']) {
        await open();
        fireEvent.change(screen.getByRole('combobox'), {
          target: { value: keyword },
        });
        expect(
          screen.getByRole('option', { name: /Troubleshoot an issue/ }),
        ).toBeTruthy();
        fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
      }
      await open();
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: 'troubleshoot' },
      });
      fireEvent.click(
        screen.getByRole('option', { name: /Troubleshoot an issue/ }),
      );
      expect(listener).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      window.removeEventListener(OPEN_TROUBLESHOOT_EVENT, listener);
    }
  });

  // `navigation-22`: Boards and Layouts are not palette entries. Apps are the
  // viewer's own Boards, one Go to row each; making one is the sidebar's.
  test('offers no Board or Layout entry, empty or typed', async () => {
    await renderCommandPalette();
    await open();
    for (const typed of ['', 'board', 'layout', 'new board', 'kit', 'tour']) {
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: typed },
      });
      expect(
        screen.queryByRole('option', {
          name: /New Board|Boards?\b|Layouts?\b|Kits?\b|Take the tour/,
        }),
        `"${typed}" listed a retired entry`,
      ).toBeNull();
    }
  });

  test('a skill called new opens its saved detail from search', async () => {
    skillsMock = [{ name: 'new' }];
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'new' },
    });
    fireEvent.click(screen.getByText('new', { exact: true }));
    expect(navigateMock).toHaveBeenCalledWith('/skills/new%2Foverview');
  });

  test('Enter runs the highlighted command then closes', async () => {
    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');
    // Filter down to a single nav command so the highlight is deterministic.
    fireEvent.change(input, { target: { value: 'schedule' } });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });
    expect(navigateMock).toHaveBeenCalledWith('/automations');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('Home search offers its destination and Enter requests the Home page', async () => {
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'Home' },
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('status', { name: 'Loading additional commands' }),
      ).toBeNull(),
    );
    expect(
      screen.queryByText('Additional commands are unavailable.'),
    ).toBeNull();
    expect(screen.getByRole('option', { name: /^Home/ })).toBeTruthy();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });

    expect(showSurfacePageMock).toHaveBeenCalledTimes(1);
    expect(showSurfacePageMock).toHaveBeenCalledWith('home');
    expect(showSurfaceMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Activity is a place: its palette entry is the same verb as its sidebar
  // row — go to the page — not the contextual dock reveal.
  test('Activity is absent from palette navigation', async () => {
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'activity' },
    });
    expect(screen.queryByRole('option', { name: /^Activity/ })).toBeNull();
    expect(showSurfacePageMock).not.toHaveBeenCalled();
  });

  test('IME Enter does not run the highlighted command, then plain Enter does', async () => {
    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'schedule' } });
    fireEvent.keyDown(input, {
      key: 'Enter',
      isComposing: true,
      keyCode: 229,
    });
    expect(navigateMock).not.toHaveBeenCalled();
    expect(
      screen.getByRole('dialog', { name: 'Command palette' }),
    ).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(navigateMock).toHaveBeenCalledWith('/automations');
  });

  test('records keyboard and pointer selections exactly once each', async () => {
    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'registered command' } });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });
    // The keyboard path records exactly once on its own, so a double record
    // there cannot hide behind a pointer path that records nothing.
    expect(registeredCommand).toHaveBeenCalledTimes(1);
    expect(commandFrecencyStorage.read()).toEqual([
      expect.objectContaining({
        commandId: 'command:app.registered',
        count: 1,
      }),
    ]);

    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'registered command' },
    });
    fireEvent.click(
      screen.getByRole('option', { name: /Run registered command/ }),
    );

    expect(registeredCommand).toHaveBeenCalledTimes(2);
    expect(commandFrecencyStorage.read()).toEqual([
      expect.objectContaining({
        commandId: 'command:app.registered',
        count: 2,
      }),
    ]);
  });

  test('never invokes or records a disabled shared shortcut', async () => {
    registeredShortcutAvailability = { disabled: true };
    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'registered command' } });
    const option = screen.getByRole('option', {
      name: /Run registered command/,
    });

    expect(option.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });
    fireEvent.click(option);
    expect(registeredCommand).not.toHaveBeenCalled();
    expect(commandFrecencyStorage.read()).toEqual([]);
  });

  test('re-checks a shared shortcut when guard before pointer execution or recording', async () => {
    registeredShortcutAvailability = { when: 'terminalFocused' };
    shortcutWhenEnabled = true;
    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'registered command' } });
    const option = screen.getByRole('option', {
      name: /Run registered command/,
    });
    expect(option.getAttribute('aria-disabled')).toBeNull();

    // Mutation-power proof: availability changes after the row was indexed.
    // A projection-only fix would still call the raw handler here.
    shortcutWhenEnabled = false;
    fireEvent.click(option);
    expect(registeredCommand).not.toHaveBeenCalled();
    expect(commandFrecencyStorage.read()).toEqual([]);
  });

  test('Arrow keys move the highlight, and Enter runs the highlighted command', async () => {
    projectsMock = [
      { slug: 'alpha', name: 'Alpha' },
      { slug: 'alpine', name: 'Alpine' },
    ];
    await renderCommandPalette();
    const highlighted = () =>
      document.getElementById(
        screen.getByRole('combobox').getAttribute('aria-activedescendant') ??
          '',
      )?.textContent;

    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'alp' },
    });
    expect(highlighted()).toContain('Alpha');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowDown' });
    expect(highlighted()).toContain('Alpine');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });
    expect(setProjectMock).toHaveBeenCalledTimes(1);
    expect(setProjectMock).toHaveBeenLastCalledWith('alpine');

    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'alp' },
    });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowUp' });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });
    expect(setProjectMock).toHaveBeenCalledTimes(2);
    expect(setProjectMock).toHaveBeenLastCalledWith('alpha');
  });

  test('Esc closes the palette', async () => {
    await renderCommandPalette();
    await open();
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('keeps an unavailable pane in the listbox and reveals its bounded reason', async () => {
    paneCatalogMock = {
      descriptors: [
        {
          id: 'builtin:preview',
          name: 'Preview',
          description: 'Preview files',
          renderer: { kind: 'builtin-component', name: 'preview' },
          modes: [{ id: 'default' }],
        },
      ],
      instances: [{ descriptorId: 'builtin:preview', instanceId: 'preview-1' }],
      availability: [
        {
          descriptorId: 'builtin:preview',
          instanceId: 'preview-1',
          input: {
            rollout: 'available',
            distribution: 'enabled',
            requirements: { configuration: true },
            configuration: 'missing',
          },
          availability: {
            state: 'not-configured',
            reason: { code: 'configuration-missing', source: 'configuration' },
            action: { type: 'setup', code: 'complete-configuration' },
          },
        },
      ],
    };
    await renderCommandPalette();
    await open();
    await typeQuery('Preview');
    // Exact-prefix match: the palette now also contains a "Feature Previews"
    // navigation entry (archive#2961), which the loose /Preview/ regex matched too.
    // Anchored to the pane row's own accessible name ("Preview Temporarily
    // unavailable: … Workspace panes"): the palette also contains a "Feature
    // Previews" navigation entry (archive#2961), which the original loose /Preview/
    // regex matched as well.
    const option = screen.getByRole('option', {
      // Anchored to the pane row's accessible name (label + unavailability
      // note; accessible-name computation joins the spans without a space):
      // the palette also contains a "Feature Previews" navigation entry
      // (archive#2961), which the original loose /Preview/ regex matched as well.
      name: /^Preview ?Temporarily unavailable/,
    });
    expect(option.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(option);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain(
      'The pane renderer is currently unavailable.',
    );
    expect(navigateMock).not.toHaveBeenCalled();
    expect(commandFrecencyStorage.read()).toEqual([]);
  });

  test('a blocked plugin pane points to contextual extension review without navigating', async () => {
    const loadStatus = vi
      .spyOn(pluginRegistry, 'getLoadStatus')
      .mockReturnValue({
        state: 'degraded',
        failedPluginNames: [],
        failure: 'remote-isolation',
      });
    const reports = paneAdaptationFromLayoutTab(
      {
        id: 'reports',
        label: 'Reports',
        component: { kind: 'plugin-component', name: 'reports' },
      },
      {
        layoutSlug: 'reports',
        pluginId: 'reports',
        boundContext: { projectId: 'project-uuid' },
      },
    )!;
    paneCatalogMock = {
      descriptors: [reports.descriptor],
      instances: [reports.instance],
      availability: [
        {
          descriptorId: reports.descriptor.id,
          instanceId: reports.instance.instanceId,
          input: { rollout: 'available', distribution: 'enabled' },
        },
      ],
    };
    try {
      await renderCommandPalette();
      await open();
      await typeQuery('Reports');
      fireEvent.click(
        screen.getByRole('option', { name: /^Reports ?Extensions are off/ }),
      );
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(screen.getByRole('status').textContent).toContain(
        'Review extension access in this Project’s pane picker or the current Station’s details.',
      );
      expect(navigateMock).not.toHaveBeenCalled();
      expect(commandFrecencyStorage.read()).toEqual([]);
    } finally {
      loadStatus.mockRestore();
    }
  });

  test('a desktop-only settings command stays listed and explains its desktop boundary', async () => {
    // The palette lazily loads the real settings catalog on first query and
    // projects it through the platform profile. This file's mocked
    // usePlatformProfile returns { isMobile: false } with no isDesktop key, so
    // the row goes unavailable because `!undefined` is truthy — exactly the
    // shape a web/browser shell has, and the desktop reason must be the one
    // announced, not the mobile one.
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'Desktop app updates' },
    });
    const option = await screen.findByRole('option', {
      // Not the "Ask Station about …" row, which carries the typed words.
      name: (name) =>
        name.includes('Desktop app updates') && !name.startsWith('Ask Station'),
    });
    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(option.textContent).toContain('Available in the desktop app.');
    fireEvent.click(option);
    expect(screen.getByRole('status').textContent).toContain(
      'Available in the desktop app.',
    );
    expect(navigateMock).not.toHaveBeenCalled();
  });

  test('reset keeps the palette open, reports local feedback, and restores baseline history', async () => {
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'registered command' },
    });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });
    expect(commandFrecencyStorage.read()).toHaveLength(1);

    await open();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'reset command history' } });
    fireEvent.click(
      screen.getByRole('option', { name: /Reset command history/ }),
    );

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(
      screen.getByText('Command history reset on this device.'),
    ).toBeTruthy();
    expect(commandFrecencyStorage.read()).toEqual([]);
  });

  test('explains how to start File Preview when the Project has no preview instance', async () => {
    paneCatalogMock = {
      projectId: 'project-uuid',
      descriptors: [WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR],
      instances: [],
      availability: [
        {
          descriptorId: WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR.id,
          input: {
            rollout: 'available',
            distribution: 'enabled',
            context: { project: 'present' },
          },
        },
      ],
    };
    await renderCommandPalette();
    await open();
    await typeQuery('File Preview');
    const option = screen.getByRole('option', { name: /^File Preview/ });
    expect(option.textContent).toContain('How to open');
    fireEvent.click(option);
    expect(screen.getByRole('status').textContent).toContain(
      'Select a file in Files to preview it.',
    );
    expect(navigateMock).not.toHaveBeenCalled();
    expect(commandFrecencyStorage.read()).toEqual([]);
  });

  test('keeps an unplaced coming-soon descriptor in the command list', async () => {
    paneCatalogMock = {
      descriptors: [
        {
          id: 'builtin:browser-preview',
          name: 'Browser Preview',
          renderer: {
            kind: 'builtin-component',
            name: 'workspace-browser-preview',
          },
          modes: [{ id: 'default' }],
        },
      ],
      instances: [],
      availability: [
        {
          descriptorId: 'builtin:browser-preview',
          input: { rollout: 'coming-soon' },
          availability: {
            state: 'coming-soon',
            reason: { code: 'coming-soon', source: 'product-rollout' },
            action: { type: 'learn-more', code: 'view-rollout' },
          },
        },
      ],
    };
    await renderCommandPalette();
    await open();
    await typeQuery('Browser Preview');

    const option = screen.getByRole('option', { name: /^Browser Preview/ });
    expect(option.textContent).toContain('Coming soon');
    fireEvent.click(option);
    expect(screen.getByRole('status').textContent).toContain(
      'This pane has not rolled out yet.',
    );
    expect(navigateMock).not.toHaveBeenCalled();
  });

  test('opens a layout-bound pane through its exact selected Project layout', async () => {
    selectedProjectLayoutMock = 'coding';
    paneCatalogMock = {
      projectId: 'project-uuid',
      descriptors: [WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR],
      instances: [
        {
          descriptorId: 'pane:builtin:coding:file-browser',
          instanceId: 'workspace-files',
        },
      ],
      availability: [
        {
          descriptorId: 'pane:builtin:coding:file-browser',
          instanceId: 'workspace-files',
          input: {
            rollout: 'available',
            distribution: 'enabled',
            context: { project: 'present', workspace: 'present' },
          },
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
        },
      ],
    };
    await renderCommandPalette();
    await open();
    await typeQuery('Files');

    fireEvent.click(screen.getByRole('option', { name: /^Files/ }));

    expect(navigateMock).toHaveBeenCalledWith(
      '/projects/alpha/layouts/coding/panes/pane%3Abuiltin%3Acoding%3Afile-browser/workspace-files',
    );
  });

  test('Terminal opens beside a Project without a layout, unless the dock shows another Project', async () => {
    const instance = createWorkspaceCodingTerminalPaneInstance('project-uuid');
    if (!instance) throw new Error('Expected a Terminal occurrence');
    paneCatalogMock = {
      projectId: 'project-uuid',
      descriptors: [WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR],
      instances: [instance],
      availability: [
        {
          descriptorId: instance.descriptorId,
          instanceId: instance.instanceId,
          input: {
            rollout: 'available',
            distribution: 'enabled',
            context: { project: 'present', workspace: 'present' },
          },
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
        },
      ],
    };
    deviceSettingsStore.set('chatDockProjectSlug', 'another-project');
    try {
      await renderCommandPalette();
      await open();
      await typeQuery('Terminal');
      expect(
        screen.getByRole('option', { name: /^Terminal/ }).textContent,
      ).toContain('Layout needed');
      cleanup();

      deviceSettingsStore.set('chatDockProjectSlug', null);
      await renderCommandPalette();
      await open();
      await typeQuery('Terminal');
      const option = screen.getByRole('option', { name: /^Terminal/ });
      expect(option.getAttribute('aria-disabled')).not.toBe('true');
      fireEvent.click(option);
      expect(openInRegionMock).toHaveBeenCalledWith('coding:terminal', 'right');
      expect(navigateMock).not.toHaveBeenCalled();
    } finally {
      deviceSettingsStore.set('chatDockProjectSlug', null);
    }
  });

  test('keeps a layout-bound pane visible and explains why it cannot open without a selected layout', async () => {
    paneCatalogMock = {
      projectId: 'project-uuid',
      descriptors: [WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR],
      instances: [
        {
          descriptorId: 'pane:builtin:coding:terminal',
          instanceId: 'workspace-terminal',
        },
      ],
      availability: [
        {
          descriptorId: 'pane:builtin:coding:terminal',
          instanceId: 'workspace-terminal',
          input: {
            rollout: 'available',
            distribution: 'enabled',
            context: { project: 'present', workspace: 'present' },
          },
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
        },
      ],
    };
    await renderCommandPalette();
    await open();
    await typeQuery('Terminal');

    const option = screen.getByRole('option', { name: /^Terminal/ });
    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(option.textContent).toContain('Layout needed');
    fireEvent.click(option);

    expect(screen.getByRole('status').textContent).toContain(
      'Open this Project layout before using this pane.',
    );
    expect(navigateMock).not.toHaveBeenCalled();
  });

  test('opens the Coding renderer through its exact selected Project layout', async () => {
    selectedProjectLayoutMock = 'coding';
    const coding = paneAdaptationFromLayoutTab(
      {
        id: 'coding',
        label: 'Coding',
        component: { kind: 'builtin-component', name: 'coding' },
      },
      {
        layoutSlug: 'coding',
        instanceScope: 'project:project-uuid:source:builtin:coding',
        modeContextRequirement: { project: true, source: true },
        boundContext: {
          projectId: 'project-uuid',
          sourceId: 'builtin:coding',
        },
      },
    )!;
    paneCatalogMock = {
      projectId: 'project-uuid',
      descriptors: [coding.descriptor],
      instances: [coding.instance],
      availability: [
        {
          descriptorId: coding.descriptor.id,
          instanceId: coding.instance.instanceId,
          input: {
            rollout: 'available',
            distribution: 'enabled',
            context: { project: 'present' },
          },
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
        },
      ],
    };
    await renderCommandPalette();
    await open();
    await typeQuery('Coding');

    fireEvent.click(screen.getByRole('option', { name: /^Coding/ }));

    expect(navigateMock).toHaveBeenCalledWith(
      `/projects/alpha/layouts/coding/panes/${encodeURIComponent(coding.descriptor.id)}/${encodeURIComponent(coding.instance.instanceId)}`,
    );
  });
});

// --- active option is announced --------------------------------------------

/**
 * Focus never leaves the combobox while the arrows move the highlight, so
 * `aria-activedescendant` is the ONLY channel telling a screen reader which
 * option is current. The option ids already existed and nothing pointed at
 * them: arrowing through results announced nothing at all.
 */
describe('CommandPalette active-option announcement', () => {
  test('the combobox points at the highlighted option, and follows the arrows', async () => {
    projectsMock = [
      { slug: 'alpha', name: 'Alpha' },
      { slug: 'alpine', name: 'Alpine' },
    ];
    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'alp' } });

    const first = input.getAttribute('aria-activedescendant');
    expect(first).toBeTruthy();
    // It must name a node that exists — a dangling id announces nothing.
    expect(document.getElementById(first as string)).toBeTruthy();
    expect(
      document.getElementById(first as string)?.getAttribute('aria-selected'),
    ).toBe('true');

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowDown' });

    const second = input.getAttribute('aria-activedescendant');
    expect(second).not.toBe(first);
    expect(
      document.getElementById(second as string)?.getAttribute('aria-selected'),
    ).toBe('true');
  });

  test('combobox references follow the result list as it closes and reopens', async () => {
    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');
    // An actions-only search that matches nothing: any other typed text ends
    // with the "Ask Station about …" row, so the list is never empty.
    fireEvent.change(input, {
      target: { value: '>zzzznotacommandzzzz' },
    });

    expect(screen.queryByRole('listbox')).toBeNull();
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.getAttribute('aria-controls')).toBeNull();
    expect(input.getAttribute('aria-activedescendant')).toBeNull();

    fireEvent.change(input, { target: { value: '' } });

    const listbox = screen.getByRole('listbox');
    const activeOption = screen.getByRole('option', { selected: true });
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);
    expect(input.getAttribute('aria-activedescendant')).toBe(activeOption.id);
    expect(listbox.contains(activeOption)).toBe(true);
  });
});

// --- return focus (archive#1245) -------------------------------------------

/**
 * The palette's restore was `previouslyFocused.current.focus?.` with no
 * `isConnected` guard at all — worse than the shape archive#1126 was filed
 * against — and nothing in this file covered it. It now goes through
 * `@kontourai/station-shared/return-focus`.
 *
 * COVERAGE HONESTY. These are jsdom tests, and they cover the *wiring*: that
 * the palette captures a chain from the right element at the right moment and
 * hands it to the shared module. The module's own two halves are proven
 * elsewhere and neither suite covers both — the structural veto in
 * `packages/shared/src/__tests__/return-focus.test.ts` (jsdom), and the
 * "did the focus actually land?" verification in
 * `tests/dialog-return-focus.spec.ts` (Chromium), which jsdom structurally
 * cannot see because it reports `.focus` on a hidden node as successful.
 */
describe('CommandPalette return focus (station#1245)', () => {
  function stubFrame() {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = ++nextId;
      callbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
    return () => {
      const queued = [...callbacks.values()];
      callbacks.clear();
      for (const callback of queued) callback(0);
    };
  }

  function mountTrigger() {
    const list = document.createElement('div');
    const row = document.createElement('div');
    const trigger = document.createElement('button');
    row.append(trigger);
    list.append(row);
    document.body.append(list);
    trigger.focus();
    return { list, row, trigger };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  /**
   * Also the regression test for *when* the chain is captured. The palette's
   * input carries `autoFocus`, which React applies while committing the
   * palette's DOM — before any effect runs — so capturing inside the `open`
   * effect records the palette's own input and this assertion lands on
   * `<body>`.
   */
  test('restores focus to the element that opened it', async () => {
    const flushFrame = stubFrame();
    const { list, trigger } = mountTrigger();

    await renderCommandPalette();
    await open();
    expect(document.activeElement).not.toBe(trigger);

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    act(flushFrame);

    expect(document.activeElement).toBe(trigger);
    expect(trigger.hasAttribute('tabindex')).toBe(false);
    list.remove();
  });

  /**
   * The palette's characteristic case: every command navigates, so the control
   * that opened it is routinely unmounted by the command it just ran. Pre-fix
   * this left `activeElement` on `<body>` — archive#1126, with no guard at all.
   */
  test('falls back to a surviving ancestor when the command unmounted the trigger', async () => {
    const flushFrame = stubFrame();
    const { list, row, trigger } = mountTrigger();

    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'schedule' } });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });
    // The destination view replaced the row the trigger lived on.
    row.remove();
    act(flushFrame);

    expect(navigateMock).toHaveBeenCalledWith('/automations');
    expect(document.activeElement).toBe(list);
    expect(document.activeElement).not.toBe(document.body);
    expect(trigger.isConnected).toBe(false);
    list.remove();
  });

  /** Gap 1: the destination's own initial focus must not be overridden. */
  test('leaves focus alone when the destination already claimed it', async () => {
    const flushFrame = stubFrame();
    const { list, row } = mountTrigger();
    const destination = document.createElement('input');
    document.body.append(destination);

    await renderCommandPalette();
    await open();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    row.remove();
    destination.focus();
    act(flushFrame);

    expect(document.activeElement).toBe(destination);
    expect(list.hasAttribute('tabindex')).toBe(false);
    list.remove();
    destination.remove();
  });
});

describe('CommandPalette plugin commands (#1418/#1419)', () => {
  const NAVIGATE_COMMAND = {
    version: '1.0' as const,
    id: 'demo.open-agents',
    title: 'Open Agents (demo)',
    intent: { kind: 'navigate' as const, surfaceId: 'agents' },
  };

  test('projects a ready plugin command and dispatches it to the coordinator with its target and context', async () => {
    pluginsMock = [
      {
        name: 'demo',
        version: '1.0.0',
        installationGeneration: 'gen-1',
        commands: [NAVIGATE_COMMAND],
        permissions: { granted: [] },
      },
    ];
    await renderCommandPalette();
    await open();
    await typeQuery('Open Agents (demo)');
    const option = screen.getByRole('option', {
      name: /^Open Agents \(demo\)/,
    });
    fireEvent.click(option);

    // `run()` dispatches through a dynamic import of the coordinator module;
    // it resolves a couple of microtask ticks after the click.
    await vi.waitFor(() =>
      expect(pluginCommandRunMock).toHaveBeenCalledTimes(1),
    );
    const call = pluginCommandRunMock.mock.calls[0][0];
    expect(typeof call.apiBase).toBe('string');
    expect(call).toMatchObject({
      pluginId: 'demo',
      commandId: 'demo.open-agents',
      installationGeneration: 'gen-1',
      target: { kind: 'destination', destinationId: 'agents' },
      context: { projectSlug: 'alpha' },
    });
  });

  test("a member isn't offered an app's command: running one is the owner's", async () => {
    viewerIsMember = true;
    pluginsMock = [
      {
        name: 'demo',
        version: '1.0.0',
        installationGeneration: 'gen-1',
        commands: [NAVIGATE_COMMAND],
        permissions: { granted: [] },
      },
    ];
    await renderCommandPalette();
    await open();
    await typeQuery('Open Agents (demo)');
    expect(
      screen.queryByRole('option', { name: /^Open Agents \(demo\)/ }),
    ).toBeNull();
  });

  // The ids of the places Apps and Customize replaced are published; a
  // command naming one stays available and opens its successor.
  test.each([
    ['registry', '/apps'],
    ['connections', '/customize'],
  ] as const)(
    "a command naming the retired '%s' destination opens %s",
    async (surfaceId, route) => {
      pluginsMock = [
        {
          name: 'demo',
          version: '1.0.0',
          installationGeneration: 'gen-1',
          commands: [
            {
              version: '1.0' as const,
              id: 'demo.open-retired',
              title: 'Open retired (demo)',
              intent: { kind: 'navigate' as const, surfaceId },
            },
          ],
          permissions: { granted: [] },
        },
      ];
      await renderCommandPalette();
      await open();
      await typeQuery('Open retired (demo)');
      const option = screen.getByRole('option', {
        name: /^Open retired \(demo\)/,
      });
      expect(option.textContent).not.toContain('does not expose');
      fireEvent.click(option);
      await vi.waitFor(() =>
        expect(pluginCommandRunMock).toHaveBeenCalledTimes(1),
      );
      const call = pluginCommandRunMock.mock.calls[0][0];
      expect(call.target).toEqual({
        kind: 'destination',
        destinationId: surfaceId,
      });
      expect(call.apply({ kind: 'navigate', destinationId: surfaceId })).toBe(
        true,
      );
      expect(navigateMock).toHaveBeenCalledWith(route);
    },
  );

  test('stays visible with its exact reason when a command is unavailable, and never dispatches it', async () => {
    pluginsMock = [
      {
        name: 'demo',
        version: '1.0.0',
        // No installationGeneration: the installation could not be confirmed.
        commands: [NAVIGATE_COMMAND],
        permissions: { granted: [] },
      },
    ];
    await renderCommandPalette();
    await open();
    await typeQuery('Open Agents (demo)');
    const option = screen.getByRole('option', {
      name: /^Open Agents \(demo\)/,
    });
    expect(option.textContent).toContain(
      'The current plugin command installation could not be confirmed.',
    );
    fireEvent.click(option);
    // A synchronous check is not enough to prove nothing was dispatched: the
    // real dispatch path resolves a dynamic import a few microtask ticks
    // later, so give it the same room to (not) happen.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(pluginCommandRunMock).not.toHaveBeenCalled();
  });

  test('the navigate apply closure aborts under an active unsaved-changes guard, without navigating', async () => {
    pluginsMock = [
      {
        name: 'demo',
        version: '1.0.0',
        installationGeneration: 'gen-1',
        commands: [NAVIGATE_COMMAND],
        permissions: { granted: [] },
      },
    ];
    await renderCommandPalette();
    await open();
    await typeQuery('Open Agents (demo)');
    fireEvent.click(
      screen.getByRole('option', { name: /^Open Agents \(demo\)/ }),
    );
    await vi.waitFor(() =>
      expect(pluginCommandRunMock).toHaveBeenCalledTimes(1),
    );
    const { apply } = pluginCommandRunMock.mock.calls[0][0];

    const unregister = navigationStore.registerNavigationGuard(
      Symbol('test-guard'),
      () => {
        throw new Error(
          'the async confirm-and-continue flow must never run for a plugin command',
        );
      },
    );
    try {
      const applied = apply({ kind: 'navigate', destinationId: 'agents' });
      expect(applied).toBe(false);
      expect(navigateMock).not.toHaveBeenCalled();
      expect(showSurfaceMock).not.toHaveBeenCalled();
    } finally {
      unregister();
    }

    // With no guard registered, the same receipt content applies and
    // navigates for real.
    const applied = apply({ kind: 'navigate', destinationId: 'agents' });
    expect(applied).toBe(true);
    expect(navigateMock).toHaveBeenCalledWith('/agents');
  });

  test('the navigate apply closure still applies under a registered guard when the target is the pathname already showing (#1418/#1419 review, MEDIUM)', async () => {
    window.history.replaceState({}, '', '/agents');
    pluginsMock = [
      {
        name: 'demo',
        version: '1.0.0',
        installationGeneration: 'gen-1',
        commands: [NAVIGATE_COMMAND],
        permissions: { granted: [] },
      },
    ];
    try {
      await renderCommandPalette();
      await open();
      await typeQuery('Open Agents (demo)');
      fireEvent.click(
        screen.getByRole('option', { name: /^Open Agents \(demo\)/ }),
      );
      await vi.waitFor(() =>
        expect(pluginCommandRunMock).toHaveBeenCalledTimes(1),
      );
      const { apply } = pluginCommandRunMock.mock.calls[0][0];

      // Registered, but `navigate()` itself would never consult a guard for
      // a same-pathname target — the predicate answers for the ACTUAL
      // target, not "is any guard registered anywhere".
      const unregister = navigationStore.registerNavigationGuard(
        Symbol('same-pathname-guard'),
        () => {},
      );
      try {
        const applied = apply({ kind: 'navigate', destinationId: 'agents' });
        expect(applied).toBe(true);
        expect(navigateMock).toHaveBeenCalledWith('/agents');
      } finally {
        unregister();
      }
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  test('the navigate apply closure opens a regionSurface destination as a page without consulting a registered guard', async () => {
    pluginsMock = [
      {
        name: 'demo',
        version: '1.0.0',
        installationGeneration: 'gen-1',
        commands: [
          {
            version: '1.0' as const,
            id: 'demo.open-home',
            title: 'Open Home (demo)',
            intent: { kind: 'navigate' as const, surfaceId: 'agents' },
          },
        ],
        permissions: { granted: [] },
      },
    ];
    await renderCommandPalette();
    await open();
    await typeQuery('Open Home (demo)');
    fireEvent.click(
      screen.getByRole('option', { name: /^Open Home \(demo\)/ }),
    );
    await vi.waitFor(() =>
      expect(pluginCommandRunMock).toHaveBeenCalledTimes(1),
    );
    const { apply } = pluginCommandRunMock.mock.calls[0][0];

    const unregister = navigationStore.registerNavigationGuard(
      Symbol('region-surface-guard'),
      () => {
        throw new Error('showSurfacePage must not enter navigate() guard flow');
      },
    );
    try {
      const applied = apply({ kind: 'navigate', destinationId: 'home' });
      expect(applied).toBe(true);
      expect(showSurfacePageMock).toHaveBeenCalledWith('home');
      expect(showSurfaceMock).not.toHaveBeenCalled();
      expect(navigateMock).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  test.each([
    { edited: false, outcome: 'seeds the active draft' },
    { edited: true, outcome: 'preserves an edit made before dispatch' },
  ])('seed-composer $outcome', async ({ edited }) => {
    activeChatsStore.initChat('chat-1', {
      agentSlug: 'demo-agent',
      agentName: 'Demo',
      title: 'Chat 1',
    });
    pluginsMock = [
      {
        name: 'demo',
        version: '1.0.0',
        installationGeneration: 'gen-1',
        commands: [
          {
            version: '1.0' as const,
            id: 'demo.seed',
            title: 'Draft with demo',
            intent: { kind: 'seed-composer' as const, text: 'Hello from demo' },
          },
        ],
        permissions: { granted: [] },
      },
    ];
    try {
      act(() => {
        navigationStore.setActiveChat('chat-1');
        navigationStore.setDockState(true);
      });
      await renderCommandPalette();
      await open();
      await typeQuery('Draft with demo');
      fireEvent.click(screen.getByRole('option', { name: /^Draft with demo/ }));

      // Stay in the click's turn, before even a cached import can resolve.
      if (edited) {
        act(() => {
          activeChatsStore.updateChat('chat-1', { input: 'My newer draft' });
        });
      }
      await vi.waitFor(() =>
        expect(pluginCommandRunMock).toHaveBeenCalledTimes(1),
      );
      const call = pluginCommandRunMock.mock.calls[0][0];
      expect(call).toMatchObject({
        pluginId: 'demo',
        commandId: 'demo.seed',
        target: { kind: 'composer', sessionId: 'chat-1' },
        context: { projectSlug: 'alpha', activeChatSessionId: 'chat-1' },
      });
      const applied = call.apply({
        kind: 'seed-composer',
        sessionId: 'chat-1',
        text: 'Hello from demo',
      });
      expect(applied).toBe(!edited);
      expect(activeChatsStore.getSnapshot()['chat-1'].input).toBe(
        edited ? 'My newer draft' : 'Hello from demo',
      );
    } finally {
      activeChatsStore.removeChat('chat-1');
      act(() => {
        navigationStore.setActiveChat(null);
        navigationStore.setDockState(false);
      });
    }
  });

  test('seed-composer is unavailable with no open chat, unavailable while the dock is closed, and — with several chats open — available only for and seeding the navigationStore-active one (#1418/#1419 review, MEDIUM)', async () => {
    pluginsMock = [
      {
        name: 'demo',
        version: '1.0.0',
        installationGeneration: 'gen-1',
        commands: [
          {
            version: '1.0' as const,
            id: 'demo.seed',
            title: 'Draft with demo',
            intent: { kind: 'seed-composer' as const, text: 'Hello' },
          },
        ],
        permissions: { granted: [] },
      },
    ];
    await renderCommandPalette();
    await open();
    await typeQuery('Draft with demo');
    expect(
      screen.getByRole('option', { name: /^Draft with demo/ }).textContent,
    ).toContain('Open a chat before staging this command in the composer.');

    activeChatsStore.initChat('chat-1', {
      agentSlug: 'demo-agent',
      agentName: 'Demo',
      title: 'Chat 1',
    });
    activeChatsStore.initChat('chat-2', {
      agentSlug: 'demo-agent',
      agentName: 'Demo',
      title: 'Chat 2',
    });
    try {
      // Two chats open, neither named active by navigationStore: still
      // unavailable — this never guesses among several open chats.
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: 'Draft with demo' },
      });
      expect(
        screen.getByRole('option', { name: /^Draft with demo/ }).textContent,
      ).toContain('Open a chat before staging this command in the composer.');

      // navigationStore names chat-2 active, but no Chat surface is showing
      // it (dock closed): still unavailable.
      act(() => {
        navigationStore.setActiveChat('chat-2');
      });
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: 'Draft with demo' },
      });
      expect(
        screen.getByRole('option', { name: /^Draft with demo/ }).textContent,
      ).toContain('Open a chat before staging this command in the composer.');

      // The dock opens: now available, and it seeds chat-2 specifically —
      // never chat-1, the other chat that happens to be open.
      act(() => {
        navigationStore.setDockState(true);
      });
      fireEvent.click(screen.getByRole('option', { name: /^Draft with demo/ }));
      await vi.waitFor(() =>
        expect(pluginCommandRunMock).toHaveBeenCalledTimes(1),
      );
      const call = pluginCommandRunMock.mock.calls[0][0];
      expect(call).toMatchObject({
        target: { kind: 'composer', sessionId: 'chat-2' },
        context: { projectSlug: 'alpha', activeChatSessionId: 'chat-2' },
      });
    } finally {
      activeChatsStore.removeChat('chat-1');
      activeChatsStore.removeChat('chat-2');
      act(() => {
        navigationStore.setActiveChat(null);
        navigationStore.setDockState(false);
      });
    }
  });
});

const optionLabels = (container: ParentNode = document) =>
  Array.from(
    container.querySelectorAll(
      '[role="option"] .command-palette__option-label',
    ),
    (node) => node.firstChild?.textContent ?? '',
  );
const groupHeadings = () =>
  Array.from(
    document.querySelectorAll('.command-palette__group-label'),
    (node) => node.textContent,
  );
const rowsOf = (heading: string) => {
  const label = Array.from(
    document.querySelectorAll('.command-palette__group-label'),
  ).find((node) => node.textContent === heading);
  return optionLabels(label?.parentElement ?? document.body);
};

// navigation-22 (slice 2.18): the regrouped palette.
describe('CommandPalette regrouped (navigation-22)', () => {
  const appId = '0f0e0d0c-0b0a-4908-8706-050403020100';

  // Change 2: Go to, in the design's order.
  test('Go to lists Home, Automations, each project, each app, Customize and its six items, the Station page, Discover apps and Settings', async () => {
    projectsMock = [
      { slug: 'acme-web', name: 'Acme Web' },
      { slug: 'notes-api', name: 'Notes API' },
    ];
    appsMock = [{ id: appId, slug: 'daily-brief', name: 'Daily brief' }];
    stationNameMock = 'Studio Mac';
    await renderCommandPalette();
    await open();

    expect(groupHeadings().slice(0, 2)).toEqual(['Go to', 'Actions']);
    expect(rowsOf('Go to')).toEqual([
      'Home',
      'Automations',
      'Acme Web',
      'Notes API',
      'Daily brief',
      'Customize',
      'Agents',
      'Skills',
      'Engines',
      'Providers',
      'Tools',
      'Knowledge',
      'Studio Mac',
      'Discover apps',
      'Settings',
    ]);
  });

  test('Go to names what each row is: a project, an app, a Customize item, the Station, Apps', async () => {
    projectsMock = [{ slug: 'acme-web', name: 'Acme Web' }];
    appsMock = [{ id: appId, slug: 'daily-brief', name: 'Daily brief' }];
    stationNameMock = 'Studio Mac';
    await renderCommandPalette();
    await open();
    const kind = (label: RegExp) =>
      screen
        .getByRole('option', { name: label })
        .querySelector('.command-palette__option-group')?.textContent;

    expect(kind(/^Acme Web/)).toBe('Project');
    expect(kind(/^Daily brief/)).toBe('App');
    expect(kind(/^Engines/)).toBe('Customize');
    expect(kind(/^Studio Mac/)).toBe('Station');
    expect(kind(/^Discover apps/)).toBe('Apps');
  });

  test('Settings shows its chord and opens Settings', async () => {
    await renderCommandPalette();
    await open();
    const row = screen.getByRole('option', { name: /^Settings/ });
    expect(row.querySelector('kbd')?.textContent).toMatch(/^(⌘,|Ctrl\+,)$/);
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/settings');
  });

  test('Devices with access opens from the words people use to find a phone', async () => {
    await renderCommandPalette();
    await open();
    for (const value of [
      'devices',
      'devices with access',
      'phone',
      'who has access',
    ]) {
      fireEvent.change(screen.getByRole('combobox'), { target: { value } });
      expect(
        screen.getByRole('option', { name: /^Devices with access/ }),
      ).toBeTruthy();
    }
    fireEvent.click(
      screen.getByRole('option', { name: /^Devices with access/ }),
    );
    expect(navigateMock).toHaveBeenCalledWith('/station/devices');
  });

  // Change 3: the Station page by its name.
  test('the Station page is reached by the Station’s own name, and by the word station', async () => {
    stationNameMock = 'Studio Mac';
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'studio' },
    });
    fireEvent.click(screen.getByRole('option', { name: /^Studio Mac/ }));
    expect(navigateMock).toHaveBeenCalledWith('/station');

    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'station' },
    });
    expect(screen.getByRole('option', { name: /^Studio Mac/ })).toBeTruthy();
  });

  // Change 4: the common actions lead, the rest appear as you type.
  test('Actions lead with New chat, New project, Connect a device and Add a provider', async () => {
    await renderCommandPalette();
    await open();

    expect(rowsOf('Actions')).toEqual([
      'New chat',
      'New project',
      'Connect a device',
      'Add a provider',
    ]);
    expect(rowsOf('Actions')).not.toContain('Troubleshoot an issue');
    expect(rowsOf('Actions')).not.toContain('Report a problem');
  });

  // ">" leads with the same four Actions as the empty palette (navigation-22 6).
  test('a ">" with nothing after it leads with the empty palette’s four Actions in the same order, then the rest once each', async () => {
    await renderCommandPalette();
    await open();
    const lead = rowsOf('Actions');
    expect(lead).toEqual([
      'New chat',
      'New project',
      'Connect a device',
      'Add a provider',
    ]);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: '>' } });
    const listed = rowsOf('Actions');

    expect(listed.slice(0, lead.length)).toEqual(lead);
    expect(listed.length).toBeGreaterThan(lead.length);
    expect(listed).toContain('Report a problem');
    expect(new Set(listed).size).toBe(listed.length);
  });

  test('more Actions appear as you type', async () => {
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'report' },
    });
    expect(
      screen.getByRole('option', { name: /^Report a problem/ }),
    ).toBeTruthy();
  });

  test('Add a provider opens the provider form', async () => {
    await renderCommandPalette();
    await open();
    fireEvent.click(screen.getByRole('option', { name: /^Add a provider/ }));
    expect(navigateMock).toHaveBeenCalledWith('/customize/providers/new');
  });

  test('Connect a device asks the connections dialog to invite a device', async () => {
    const { OPEN_CONNECTIONS_MODAL_EVENT } = await import(
      '../lib/connectionModalEvents'
    );
    const listener = vi.fn();
    window.addEventListener(OPEN_CONNECTIONS_MODAL_EVENT, listener);
    try {
      await renderCommandPalette();
      await open();
      fireEvent.click(
        screen.getByRole('option', { name: /^Connect a device/ }),
      );
      expect(listener).toHaveBeenCalledTimes(1);
      expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({
        mode: 'pair-host',
      });
    } finally {
      window.removeEventListener(OPEN_CONNECTIONS_MODAL_EVENT, listener);
    }
  });

  // Change 6: ">" for actions only.
  test('a leading > lists only the Actions, ranked by the rest of the query', async () => {
    projectsMock = [{ slug: 'acme-web', name: 'Acme Web' }];
    await renderCommandPalette();
    await open();
    const input = screen.getByRole('combobox');

    fireEvent.change(input, { target: { value: '>' } });
    expect(groupHeadings()).toEqual(['Actions']);
    expect(rowsOf('Actions')).toEqual(
      expect.arrayContaining(['New chat', 'Report a problem']),
    );

    fireEvent.change(input, { target: { value: '>report' } });
    expect(rowsOf('Actions')).toEqual(['Report a problem']);
    // No Go to row and no Ask row answers an actions-only search.
    expect(screen.queryByRole('option', { name: /Acme Web/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /^Ask Station/ })).toBeNull();
  });

  test('Enter opens the exact app match ahead of weaker Settings matches', async () => {
    appsMock = [{ id: appId, slug: 'permis', name: 'Permis' }];
    await renderCommandPalette({ chatWorkspace: true });
    await open();
    await typeQuery('permis');
    const settings = await screen.findByRole('group', { name: 'Settings' });
    expect(
      within(settings).getByRole('option', { name: /^Permissions/ }),
    ).toBeTruthy();
    const best = screen.getByRole('option', { name: /^Permis\s*App/ });
    const input = screen.getByRole('combobox');
    expect(screen.getAllByRole('option')[0]).toBe(best);
    expect(input.getAttribute('aria-activedescendant')).toBe(best.id);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(navigateMock).toHaveBeenCalledExactlyOnceWith('/boards/permis');
  });

  test.each([
    [true, 'click'],
    [true, 'Enter'],
    [true, 'Meta+Enter'],
    [true, 'Ctrl+Enter'],
    [false, 'click'],
  ] as const)(
    'Ask Station honors Chat workspace (%s) and opens a new chat draft with %s',
    async (chatWorkspace, activation) => {
      const { OPEN_NEW_CHAT_EVENT } = await import('../lib/newChatIntent');
      const received: Array<{ initialPrompt?: string }> = [];
      const listener = (event: Event) => {
        received.push((event as CustomEvent).detail);
        event.preventDefault();
      };
      window.addEventListener(OPEN_NEW_CHAT_EVENT, listener);
      try {
        await renderCommandPalette({ chatWorkspace });
        await open();
        expect(
          screen.queryByRole('option', { name: /^Ask Station/ }),
        ).toBeNull();

        await typeQuery('p');
        await screen.findByRole('option', {
          name: /^Settings: Default approval mode/,
        });
        expect(
          Boolean(screen.queryByRole('option', { name: /^Ask Station/ })),
        ).toBe(!chatWorkspace);

        fireEvent.change(screen.getByRole('combobox'), {
          target: { value: 'why is my engine offline' },
        });
        const ask = await screen.findByRole('option', {
          name: chatWorkspace
            ? /^Ask Station: “why is my engine offline”/
            : 'Ask Station about “why is my engine offline”',
        });
        expect(screen.getAllByRole('option')).toEqual([ask]);
        if (chatWorkspace) {
          expect(
            within(ask).getByText('Open a new chat draft with your question'),
          ).toBeTruthy();
          expect(within(ask).getByText(/^(⌘|Ctrl\+)Enter$/)).toBeTruthy();
          const input = screen.getByRole('combobox');
          expect(input.getAttribute('aria-activedescendant')).toBe(ask.id);
          fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
          expect(received).toEqual([]);
        }
        if (activation === 'click') {
          fireEvent.click(ask);
        } else {
          fireEvent.keyDown(screen.getByRole('combobox'), {
            key: 'Enter',
            metaKey: activation === 'Meta+Enter',
            ctrlKey: activation === 'Ctrl+Enter',
          });
        }

        expect(received).toEqual([
          expect.objectContaining({
            initialPrompt: 'why is my engine offline',
          }),
        ]);
        expect(screen.queryByRole('dialog')).toBeNull();
        // Asking is not a command the palette remembers.
        expect(commandFrecencyStorage.read()).toEqual([]);
      } finally {
        window.removeEventListener(OPEN_NEW_CHAT_EVENT, listener);
      }
    },
  );

  // Change 6: ⌘Enter opens beside, where a row can.
  test.each([false, true])(
    '⌘Enter opens an app beside the page, and plain Enter opens it as the page (Global find: %s)',
    async (preview) => {
      enableGlobalFind = preview;
      appsMock = [{ id: appId, slug: 'daily-brief', name: 'Daily brief' }];
      await renderCommandPalette();
      await open();
      if (preview) {
        await act(async () => {
          await vi.dynamicImportSettled();
        });
      }
      const input = await screen.findByRole('combobox', {
        name: preview ? 'Search' : /Search commands/,
      });
      fireEvent.change(input, { target: { value: 'daily brief' } });

      fireEvent.keyDown(input, {
        key: 'Enter',
        metaKey: true,
      });
      expect(openInRegionMock).toHaveBeenCalledWith(`board:${appId}`, 'right');
      expect(navigateMock).not.toHaveBeenCalled();

      await open();
      const reopened = await screen.findByRole('combobox', {
        name: preview ? 'Search' : /Search commands/,
      });
      fireEvent.change(reopened, { target: { value: 'daily brief' } });
      fireEvent.keyDown(reopened, { key: 'Enter' });
      expect(navigateMock).toHaveBeenCalledWith('/boards/daily-brief');
      expect(openInRegionMock).toHaveBeenCalledTimes(1);
    },
  );

  test('⌘Enter on a row with no beside opens it as Enter does', async () => {
    await renderCommandPalette();
    await open();
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'automations' },
    });
    fireEvent.keyDown(screen.getByRole('dialog'), {
      key: 'Enter',
      ctrlKey: true,
    });
    expect(navigateMock).toHaveBeenCalledWith('/automations');
    expect(openInRegionMock).not.toHaveBeenCalled();
  });

  // A row's chord is a keyboard hint like the footer, so both hide together.
  describe.each([
    ['a phone', (query: string) => query === MOBILE_MEDIA_QUERY],
    ['a coarse pointer', (query: string) => query === '(pointer: coarse)'],
  ])('on %s', (_label, matches) => {
    afterEach(() => vi.unstubAllGlobals());

    test('rows draw no chord, there is no Esc key and no footer', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: matches(query),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      await renderCommandPalette();
      await open();

      expect(rowsOf('Actions')).toContain('New chat');
      expect(
        screen
          .getByRole('dialog', { name: 'Command palette' })
          .querySelectorAll('kbd'),
      ).toHaveLength(0);
      expect(screen.queryByRole('list', { name: 'Palette keys' })).toBeNull();
      // A row with no kind tag shows nothing on the right.
      const row = screen.getByRole('option', { name: /^New chat/ });
      expect(row.querySelector('kbd')).toBeNull();
      expect(row.textContent).toBe('New chat');
    });
  });

  test('on a desktop a row draws its chord, in the same keycap as the footer and Esc', async () => {
    await renderCommandPalette();
    await open();

    const row = screen.getByRole('option', { name: /^New chat/ });
    const chord = row.querySelector('kbd');
    expect(chord?.textContent).toMatch(/^(⌘T|Ctrl\+T)$/);
    expect(chord?.className).toBe('keycap');
    await screen.findByRole('list', { name: 'Palette keys' });
    const keycaps = Array.from(document.querySelectorAll('kbd'));
    expect(keycaps.length).toBeGreaterThan(4);
    for (const keycap of keycaps) expect(keycap.className).toBe('keycap');
  });

  // Change 6: the footer's hints.
  test('the footer names Move, Open, Open beside and ">" for actions only', async () => {
    await renderCommandPalette();
    await open();
    const footer = await screen.findByRole('list', { name: 'Palette keys' });
    expect(footer.textContent).toContain('↑↓ Move');
    expect(footer.textContent).toContain('Enter Open');
    expect(footer.textContent).toMatch(/(⌘|Ctrl\+)Enter Open beside/);
    expect(footer.textContent).toContain('Type > for actions only');
  });
});

test.each([false, true])(
  'groups permission results and reports waiting chats only for resolvable approvals (unknown approval: %s)',
  async (unknownApproval) => {
    const chatId = 'waiting-chat';
    const conversationId = 'waiting-conversation';
    const approval = (
      id: string,
      sessionId?: string,
    ): ApprovalAttentionItem => ({
      id,
      kind: 'approval',
      title: 'Allow command',
      createdAt: '2026-12-12T00:00:00Z',
      updatedAt: '2026-12-12T00:00:00Z',
      sessionId,
      source: { notificationId: id, notificationSource: 'approval-inbox' },
      actions: [{ id: 'approve', label: 'Approve' }],
    });
    activeChatsStore.initChat(chatId, {
      agentSlug: 'demo-agent',
      agentName: 'Demo',
      conversationId,
      title: 'Waiting chat',
    });
    attentionProjection = {
      items: [
        approval('approval-1', chatId),
        approval('approval-2', conversationId),
        ...(unknownApproval ? [approval('approval-3', 'unknown')] : []),
      ],
    };
    try {
      await renderCommandPalette({ chatWorkspace: true });
      await open();
      await typeQuery('permis');
      const groups = screen.getAllByRole('group');
      expect(groups[0]).toBe(screen.getByRole('group', { name: 'Settings' }));
      expect(groups[1]).toBe(screen.getByRole('group', { name: 'Actions' }));
      expect(
        within(groups[0]).getByRole('option', {
          name: /^Permissions.*default mode, allowed commands, network/,
        }),
      ).toBeTruthy();
      expect(
        within(groups[1]).getByRole('option', {
          name: unknownApproval
            ? /Review pending approvals.*3 approvals are waiting on you/
            : /Review pending approvals.*1 chat is waiting on you/,
        }),
      ).toBeTruthy();
      expect(screen.queryByRole('option', { name: /^Ask Station/ })).toBeNull();

      await typeQuery('>permis');
      const input = screen.getByRole('combobox');
      expect(screen.queryByRole('group', { name: 'Settings' })).toBeNull();
      expect(input.getAttribute('aria-activedescendant')).toBe(
        screen.getByRole('option', { name: /^Review pending approvals/ }).id,
      );
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(navigateMock).toHaveBeenCalledExactlyOnceWith('/notifications', {
        category: 'approval',
      });
    } finally {
      activeChatsStore.removeChat(chatId);
    }
  },
);

test('permission search finds the Settings page and opens the active chat’s existing mode picker', async () => {
  const chatId = 'palette-permission-chat';
  const conversationId = 'palette-permission-conversation';
  const onChange = vi.fn();
  const { ApprovalModeChip } = await import(
    '../components/badges/ApprovalModeChip'
  );
  const { registerFullscreenChatSurface } = await import(
    '../hooks/orchestration/chatForeground'
  );
  const unmountChatSurface = registerFullscreenChatSurface();
  activeChatsStore.initChat(chatId, {
    agentSlug: 'demo-agent',
    agentName: 'Demo',
    title: 'Permission search chat',
    conversationId,
  });
  const previousPath = navigationStore.getSnapshot().pathname;
  navigationStore.navigate(`/chats/${conversationId}`, { chat: null });
  try {
    await renderCommandPalette({
      chatWorkspace: true,
      composer: (
        <ApprovalModeChip
          paletteChatId={chatId}
          engineConnectionId="codex"
          sessionOverride="ask"
          onChange={onChange}
        />
      ),
    });
    await open();
    await typeQuery('permis');
    expect(screen.getByRole('option', { name: /^Permissions/ })).toBeTruthy();
    expect(
      screen.queryByRole('option', {
        name: /Haptic feedback|Desktop app updates|Keep terminal history/i,
      }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('option', {
        name: /Change this chat’s permission mode/,
      }),
    );
    const { control: auto } = await findDialogWithControl(
      'Approval mode',
      'radio',
      /^Auto/,
    );
    fireEvent.click(auto);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('auto');
  } finally {
    unmountChatSurface();
    navigationStore.navigate(previousPath, { chat: null });
    activeChatsStore.removeChat(chatId);
  }
});

test.each([false, true])(
  'Settings fuzzy matching respects Chat workspace (%s)',
  async (chatWorkspace) => {
    await renderCommandPalette({ chatWorkspace });
    await open();
    await typeQuery('terminal shell');
    const terminal = { name: /Settings: Terminal shell/i };
    expect(screen.getByRole('option', terminal)).toBeTruthy();

    await typeQuery('trmnl shll');
    if (chatWorkspace) {
      expect(screen.queryByRole('option', terminal)).toBeNull();
    } else {
      expect(screen.getByRole('option', terminal)).toBeTruthy();
    }
  },
);

test('Arrow keys and Enter open a Settings page found by synonym', async () => {
  await renderCommandPalette({ chatWorkspace: true });
  await open();
  await typeQuery('sandbox');
  const input = screen.getByRole('combobox');
  const permissions = screen.getByRole('option', {
    name: /^Permissions/,
  });
  const first = input.getAttribute('aria-activedescendant');
  expect(first).toBe(permissions.id);
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(input.getAttribute('aria-activedescendant')).not.toBe(first);
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(input.getAttribute('aria-activedescendant')).toBe(permissions.id);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(navigateMock).toHaveBeenCalledExactlyOnceWith('/settings', {
    view: 'permissions',
  });
});

test('Copy link writes the current page URL or the foreground conversation URL', async () => {
  const chatId = 'copy-link-chat';
  const initialHref = window.location.href;
  const initialClipboard = navigator.clipboard;
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  try {
    window.history.replaceState({}, '', '/settings?view=permissions#defaults');
    await renderCommandPalette({ chatWorkspace: true });
    await open();
    await typeQuery('copy link');
    fireEvent.click(screen.getByRole('option', { name: /^Copy link/ }));
    expect(writeText).toHaveBeenNthCalledWith(
      1,
      `${window.location.origin}/settings?view=permissions#defaults`,
    );
    await screen.findByText('Link copied.');

    act(() => {
      activeChatsStore.initChat(chatId, {
        agentSlug: 'demo-agent',
        agentName: 'Demo',
        title: 'Copy link chat',
        conversationId: 'conversation-42',
        projectSlug: 'alpha',
      });
      navigationStore.setActiveChat('conversation-42');
      navigationStore.setDockState(true);
    });
    fireEvent.keyDown(screen.getByRole('combobox'), {
      key: 'c',
      metaKey: true,
    });
    expect(writeText).toHaveBeenNthCalledWith(
      2,
      `${window.location.origin}/projects/alpha?chat=conversation-42&dock=open`,
    );
  } finally {
    act(() => {
      navigationStore.setDockState(false);
      navigationStore.setActiveChat(null);
      activeChatsStore.removeChat(chatId);
    });
    window.history.replaceState({}, '', initialHref);
    Object.assign(navigator, { clipboard: initialClipboard });
  }
});

test('Mod+K opens global find with > for Actions and Commands for registered shortcuts', async () => {
  enableGlobalFind = true;
  projectsMock = [{ slug: 'registered', name: 'Run registered Project' }];
  await renderCommandPalette();
  await open();
  const field = await screen.findByRole('combobox', { name: 'Search' });
  const lead = rowsOf('Actions');
  expect(groupHeadings().slice(0, 2)).toEqual(['Go to', 'Actions']);
  expect(lead).toEqual([
    'New chat',
    'New project',
    'Connect a device',
    'Add a provider',
  ]);
  fireEvent.change(field, { target: { value: '>' } });
  expect(groupHeadings()).toEqual(['Actions']);
  expect(optionLabels().slice(0, 4)).toEqual(lead);
  expect(
    screen.queryByRole('option', { name: /Run registered command/i }),
  ).toBeNull();
  fireEvent.change(field, { target: { value: 'registered' } });
  fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
  const command = await screen.findByRole('option', {
    name: /Run registered command/i,
  });
  expect(
    screen
      .getByRole('button', { name: 'Commands' })
      .getAttribute('aria-pressed'),
  ).toBe('true');
  expect(
    within(screen.getByRole('listbox', { name: 'Search results' })).queryByRole(
      'option',
      { name: /Run registered Project/ },
    ),
  ).toBeNull();
  expect(field.getAttribute('aria-activedescendant')).toBe(command.id);
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(registeredCommand).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('connected search keeps the query and a Project entry switches the open search scope', async () => {
  enableGlobalFind = true;
  await renderCommandPalette();
  await open();
  const field = await screen.findByRole('combobox', { name: 'Search' });
  fireEvent.change(field, { target: { value: 'cobalt' } });
  fireEvent.click(screen.getByRole('button', { name: 'Messages' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Search connected Stations' }),
  );
  const connected = await screen.findByRole('combobox', {
    name: 'Search connected Stations',
  });
  expect(document.activeElement).toBe(connected);
  expect((connected as HTMLInputElement).value).toBe('cobalt');
  for (const projectId of ['alpha', 'beta']) {
    act(() => {
      window.dispatchEvent(
        new CustomEvent('open-project-search', { detail: { projectId } }),
      );
    });
    const scope = await screen.findByRole('combobox', {
      name: 'Project scope',
    });
    expect((scope as HTMLSelectElement).value).toBe(projectId);
  }
});
