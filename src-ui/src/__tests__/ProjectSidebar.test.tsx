/**
 * @vitest-environment jsdom
 */

/**
 * archive#1300: (3) the WORK list under Home used to render the first three
 * open chats with no heading; (4) "New Project" used to be a full-width
 * "+ New Project" row instead of a `+` on the PROJECTS section header. Both
 * covered here against the real `ProjectSidebar` composition (mirrors
 * `ProjectSidebarReturnFocus.test.tsx`'s mock shape).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  AttentionItem,
  AttentionProjection,
} from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { useAttentionQuery } from '@kontourai/station-sdk';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { createContext, type ReactElement, useContext, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { openChatsStore } from '../contexts/open-chats-store';

// `RegionModelProvider` wraps the whole application, so `useShowSurface`
// requires it. This harness mounts a fragment of that tree, and nothing
// here asserts a surface reveal, so the command hook is supplied directly.
let projectedDecisions: AttentionItem[] = [];
let sidebarPrincipal: string | undefined;
const FixturePrincipal = createContext<string | undefined>(undefined);

function projectedQuestion(slug: string) {
  projectedDecisions.push({
    id: `question:${slug}`,
    kind: 'needs_input',
    title: 'Question',
    projectSlug: slug,
    createdAt: '2026-08-02T19:00:00.000Z',
    updatedAt: '2026-08-02T19:00:00.000Z',
    openHref: '/?chat=q',
    source: { threadId: 'q' },
  });
  sidebarPrincipal = 'member';
}
const featurePreviews = vi.hoisted(
  () => [] as Array<{ id: string; enabled: boolean }>,
);

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { name: 'Ada Lovelace' } }),
}));
const showSurfaceStub = vi.hoisted(() => vi.fn());
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurfaceStub,
  useShowSurfacePage: () => showSurfaceStub,
}));
// #928 C2a: the Home row's active state reads `main`'s occupant. `null`
// is the no-provider mount every other test here uses.
const sidebarRegion = vi.hoisted(() => ({
  mainOccupant: undefined as string | null | undefined,
}));
vi.mock('../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () =>
    sidebarRegion.mainOccupant === undefined
      ? null
      : {
          // The full arrangement: `ProjectSidebarNav` reads the dock regions
          // for its `regionSurface` rows.
          regions: {
            main: {
              visible: true,
              size: 0,
              panes: sidebarRegion.mainOccupant
                ? [sidebarRegion.mainOccupant]
                : [],
              occupant: sidebarRegion.mainOccupant,
            },
            left: { visible: false, size: 400, panes: [], occupant: null },
            right: { visible: false, size: 400, panes: [], occupant: null },
            bottom: {
              visible: false,
              size: 320,
              panes: ['chat'],
              occupant: 'chat',
            },
          },
        },
}));

vi.mock('../build-info', async (importActual) => ({
  ...(await importActual<typeof import('../build-info')>()),
  buildInfo: { version: '0.1.2', commit: 'test' },
}));

const {
  chats,
  agents,
  navigate,
  setProject,
  setLayout,
  projects,
  sessions,
  boards,
  platformProfile,
  branding,
  projectsRead,
} = vi.hoisted(() => ({
  /** The Projects list read: a test makes it fail, to see what the sidebar says. */
  projectsRead: {
    error: null as Error | null,
    errorUpdatedAt: 0,
    dataUpdatedAt: 0,
    held: false,
    /** A confirmed answer that listed no projects. */
    confirmedEmpty: false,
    refetch: vi.fn(async () => undefined),
  },
  chats: {} as Record<string, unknown>,
  agents: [] as Array<{ slug: string; name: string }>,
  navigate: vi.fn(),
  setProject: vi.fn(),
  setLayout: vi.fn(),
  projects: [] as Array<{ id: string; slug: string; name: string }>,
  sessions: [] as Array<Record<string, unknown>>,
  boards: [] as Array<{ slug: string; name: string }>,
  /** Shared, so a test can observe the section acting while it renders nothing. */
  platformProfile: {
    isTauri: false,
    productName: undefined as string | undefined,
    channel: undefined as 'stable' | 'beta' | 'nightly' | 'dev' | undefined,
  },
  branding: { appName: 'Station' },
}));

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects, isLoading: false }),
  useProjectsRead: () => ({
    data: projectsRead.confirmedEmpty
      ? []
      : projectsRead.held
        ? projects
        : undefined,
    error: projectsRead.error,
    errorUpdatedAt: projectsRead.errorUpdatedAt,
    dataUpdatedAt: projectsRead.dataUpdatedAt,
    fetchStatus: 'idle',
    refetch: projectsRead.refetch,
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => agents,
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  useAllActiveChats: () => chats,
}));
vi.mock('../contexts/open-chats-store', () => {
  const fakeOpenChats = () =>
    Object.entries(chats).map(([id, chat]: [string, any]) => ({
      id,
      chatSessionId: id,
      kind: 'chat',
      title: chat.title ?? 'Task',
      projectLabel: chat.projectLabel ?? 'Station',
      agentLabel:
        agents.find((agent) => agent.slug === chat.agentSlug)?.name ??
        chat.agentSlug,
      modelLabel: chat.model ?? 'Model not reported',
      lifecycleLabel: 'Recent',
      updatedAt: 0,
      projectSlug: chat.projectSlug,
      environmentId: chat.environmentId,
    }));
  return {
    useOpenChats: fakeOpenChats,
    useOpenChatInbox: () => ({
      items: fakeOpenChats(),
      currentSessionIdByConversation: new Map(),
    }),
    openChatsStore: {
      focus: vi.fn(),
    },
  };
});
vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({
    selectedProject: null,
    selectedProjectLayout: null,
    navigate,
    setProject,
    setLayout,
    pathname: presentation.pathname,
  });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});
vi.mock('../hooks/useBranding', () => ({
  useBranding: () => branding,
}));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => platformProfile,
}));
// #1858 gave the lazy Open chats rows file intake (`FileDropRow`), so the
// section now reads the host request authority scope from ApiBaseContext,
// which throws outside a ConnectionsProvider. The scope itself is not under
// test here — no assertion drops files — so the read is stubbed the same way
// ChatDockBoundaryDialogsOnDemand stubs it, keeping this harness a sidebar
// harness rather than a connections one.
vi.mock('@kontourai/station-connect', async (original) => ({
  ...(await original<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    apiBase: 'http://test.local',
    activeConnection: null,
    connections: [],
  }),
  useConnectionStatus: () => ({ status: 'connected', failureStreak: 0 }),
  usePendingPairingApproval: () => null,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://test.local' }),
  useHostRequestAuthorityScope: () => {
    const captured = useContext(FixturePrincipal) ?? sidebarPrincipal;
    return captured
      ? {
          apiBase: 'http://test.local',
          authorityKey: captured,
          isCurrent: () => sidebarPrincipal === captured,
        }
      : undefined;
  },
}));
/**
 * `useIsMobile` only. A bare factory here replaced the WHOLE module, including
 * the dock-placement half (`useDockSlotDevice`, `availablePlacements`) that
 * `ProjectSidebarBoards` reads since #2158 — the section then threw on mount
 * and this file's lazy-boundary case saw the error alert it exists to refuse.
 */
const presentation = vi.hoisted(() => ({ isMobile: false, pathname: '/' }));
vi.mock('../hooks/useIsMobile', async (importActual) => ({
  ...(await importActual<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => presentation.isMobile,
}));
// No Station is ready here, so the footer's Updates control stays icon-only.
vi.mock('../hooks/useConnectedServerUpdateContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../hooks/useConnectedServerUpdateContext')
  >()),
  useConnectedServerUpdateContext: () => ({
    apiBase: '',
    scopeKey: 'sidebar-test',
    connectionName: 'Test Station',
    kind: 'remote-server',
    reachability: 'unknown',
    identity: null,
    identityReady: false,
    identitySettled: false,
    nativeObservationPending: false,
    claimedOwnerUnresolved: false,
    isCurrent: () => false,
  }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useDevicePresentation: () => undefined,
  // Applies a reader's `select` as the real hook does.
  useOrchestrationSessionsQuery: (config?: {
    select?: (rows: typeof sessions) => unknown;
  }) => ({ data: config?.select ? config.select(sessions) : sessions }),
  useCoreUpdateStatusQuery: () => ({ data: undefined }),
  useProjectLayoutsQuery: () => ({ data: [] }),
  useReorderProjectsMutation: () => ({ mutate: vi.fn() }),
  // archive#3313 routed the sidebar's visibility flags through
  // useSurfaceVisibilityFlags, which reads enabled previews from here. A
  // hand-rolled module mock owes every export its subject reaches, so this
  // file went red on main the moment that hook was added.
  useFeaturePreviewsQuery: () => ({ data: featurePreviews }),
  // archive#3780 gave ProjectSidebarRow the Board-availability read, and this
  // file went red again for exactly the reason recorded above — the same
  // hazard, one hook later. `undefined` is the honest shape while no row is
  // expanded: the row's read is gated `enabled: expanded && !collapsed`, so
  // the server is never asked, and nothing here asserts a Board entry.
  useBoardAvailabilityQuery: () => ({ data: undefined }),
  // #2059: the lazy panel footer reads the attention projection for its bell
  // badge. Same hazard as the two recorded above, one hook later.
  useAttentionQuery: vi.fn(() => ({
    data: {
      pendingCount: projectedDecisions.length,
      items: projectedDecisions,
    },
  })),
  // #2062: the Boards section reaches five personal-layout hooks. FOURTH
  // instance of the hazard recorded three times above, and the first whose
  // symptom was not a red test — the section is mounted through a
  // LazyBoundary, so a missing export threw inside the lazy chunk and the
  // boundary rendered its "Couldn't load this part of Station." alert INSIDE
  // the panel while every assertion here still passed. `rendersTheBoardsSection`
  // below is what makes this block load-bearing rather than decorative.
  // The quiet chunk's footer reads the Customize items' signals for its dot.
  useAgentsQuery: () => ({ data: [] }),
  useSkillsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => ({ data: [] }),
  useEngineConnectionsQuery: () => ({ data: [] }),
  useIntegrationsQuery: () => ({ data: [] }),
  useGlobalKnowledgeStatusQuery: () => ({ data: undefined }),
  useACPConnectionsQuery: () => ({ data: [] }),
  useACPConnectionRegistryQuery: () => ({ data: [] }),
  usePersonalLayoutsQuery: () => ({ data: boards }),
  useCreatePersonalLayoutMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
  useUpdatePersonalLayoutMutation: () => ({ mutate: vi.fn() }),
  useDeletePersonalLayoutMutation: () => ({ mutate: vi.fn() }),
  usePromotePersonalLayoutMutation: () => ({ mutate: vi.fn() }),
  usePersonalAppOrderCapability: () => ({ data: undefined }),
  useReorderPersonalLayoutsMutation: () => ({ mutate: () => {} }),
  usePluginsQuery: () => ({ data: [] }),
  useAddProjectLayoutFromPluginMutation: () => ({ mutate: () => {} }),
}));

import { APPEARANCE_HOOKS } from '@kontourai/station-contracts/custom-appearance';
import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import { HeaderActions } from '../components/header/HeaderActions';
import { HomeRecentWorkSection } from '../components/home/HomeRecentWorkSection';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { ProjectSidebar } from '../components/project-sidebar/ProjectSidebar';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import {
  forgetOpener,
  MOBILE_NAVIGATION_RETURN_KEY,
  peekOpener,
} from '../hooks/sectionFocusIntent';
import { useGitLocationByThreadId } from '../hooks/useGitLocationByThreadId';
import { useProjectAccents } from '../hooks/useProjectAccents';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { useHomeWorkLanes } from '../views/home/useHomeWorkLanes';
import { HiddenWarnings } from '../views/settings/HiddenWarnings';

/** A custom-appearance hook selector, from the contract (APPEARANCE_HOOKS). */
const appearanceHook = (id: string) =>
  APPEARANCE_HOOKS.find((hook) => hook.id === id)!.selector;

// #1765 routed the sidebar status row's command-palette keycap through
// `useShortcutDisplay`, which throws outside KeyboardShortcutsProvider; an
// unmount/remount loop around that crash took the Open chats section with
// it. Mounting the real provider keeps the status row in the tree instead
// of stubbing the hook out from under every other consumer.
// The real sidebar reads queries, so it needs a QueryClient the way it already
// needs KeyboardShortcutsProvider. Without one a query hook throws, a
// LazyBoundary catches it, and the panel renders its error alert where the
// section belongs (#2084/#2095). Retries are off so a failing fetch settles in
// one tick instead of holding the test open.
function renderSidebar(ui: ReactElement, preview = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = (content: ReactElement) => (
    <QueryClientProvider client={queryClient}>
      <KeyboardShortcutsProvider>
        {preview ? (
          <ChatWorkspacePreviewContext.Provider
            value={resolveChatWorkspaceGeometry(
              window.innerWidth,
              DEFAULT_DEVICE_REGION_ARRANGEMENT,
              { projectSidebarWidth: null, projectSidebarCollapsed: false },
            )}
          >
            {content}
          </ChatWorkspacePreviewContext.Provider>
        ) : (
          content
        )}
      </KeyboardShortcutsProvider>
    </QueryClientProvider>
  );
  const view = render(tree(ui));
  return {
    ...view,
    rerender: (content: ReactElement) => view.rerender(tree(content)),
  };
}

function InboxChrome() {
  const [isOpen, setOpen] = useState(false);
  const noop = () => {};
  return (
    <>
      <HeaderActions
        showHelp={false}
        showNotifications={isOpen}
        showOverflow={false}
        userInitials="ST"
        onCloseHelp={noop}
        onCloseNotifications={() => setOpen(false)}
        onCloseOverflow={noop}
        onOpenConnections={noop}
        onOpenStation={noop}
        onOpenProfile={noop}
        onOpenHelp={noop}
        onOpenNotifications={() => setOpen(true)}
        onToggleOverflow={noop}
        onViewAllNotifications={noop}
      />
      <ProjectSidebar />
    </>
  );
}

function resetState() {
  sidebarPrincipal = undefined;
  projectedDecisions = [];
  presentation.pathname = '/';
  presentation.isMobile = false;
  sidebarRegion.mainOccupant = undefined;
  for (const key of Object.keys(chats)) delete chats[key];
  agents.length = 0;
  projects.length = 0;
  sessions.length = 0;
  boards.length = 0;
  featurePreviews.length = 0;
  projectsRead.error = null;
  projectsRead.errorUpdatedAt = 0;
  projectsRead.dataUpdatedAt = 0;
  projectsRead.held = false;
  projectsRead.confirmedEmpty = false;
  projectsRead.refetch.mockClear();
  navigate.mockClear();
  setProject.mockClear();
  setLayout.mockClear();
  platformProfile.isTauri = false;
  platformProfile.productName = undefined;
  platformProfile.channel = undefined;
  branding.appName = 'Station';
  vi.mocked(openChatsStore.focus).mockClear();
  chatDraftsStore.clear('session-draft');
  window.localStorage.clear();
  // The device-settings singleton keeps in-memory state across tests;
  // clearing localStorage alone would leak a prior test's toggles.
  deviceSettingsStore.reloadFromStorage();
}

/**
 * #928 C2a: Home is a region surface whose only placement is `main`. Both
 * sidebar Home affordances (the header's app-name button and the Work list's
 * Home row) reveal it through `showSurface('home')`; navigating to `/` is the
 * region model's job once the placement lands, and a sidebar that navigated
 * itself would show whatever surface occupies `main`.
 */
describe('ProjectSidebar Home affordances reveal the Home surface (#928 C2a)', () => {
  test('the Work list Home row and the header home button call showSurface(home) and do not navigate', () => {
    resetState();
    showSurfaceStub.mockClear();
    renderSidebar(<ProjectSidebar />);

    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(showSurfaceStub).toHaveBeenCalledWith('home');
    expect(navigate).not.toHaveBeenCalled();

    showSurfaceStub.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Station home' }));
    expect(showSurfaceStub).toHaveBeenCalledWith('home');
    expect(navigate).not.toHaveBeenCalled();
  });

  test('renders the sidebar custom-appearance hook on its navigation', () => {
    resetState();
    renderSidebar(<ProjectSidebar />);
    const sidebar = document.querySelectorAll(appearanceHook('sidebar'));
    expect(sidebar).toHaveLength(1);
    expect(sidebar[0]!.tagName).toBe('NAV');
  });

  test('the Home row is active at / only while main shows Home', () => {
    const homeRow = () => screen.getByRole('button', { name: 'Home' });
    const active = 'sidebar__project-btn--active';
    resetState();

    sidebarRegion.mainOccupant = 'activity';
    const withActivity = renderSidebar(<ProjectSidebar />);
    expect(homeRow().classList.contains(active)).toBe(false);
    withActivity.unmount();

    sidebarRegion.mainOccupant = 'home';
    const withHome = renderSidebar(<ProjectSidebar />);
    expect(homeRow().classList.contains(active)).toBe(true);
    withHome.unmount();

    // A null occupant is Home on screen (`MainRegionSurface`).
    sidebarRegion.mainOccupant = null;
    const withNull = renderSidebar(<ProjectSidebar />);
    expect(homeRow().classList.contains(active)).toBe(true);
    withNull.unmount();
    sidebarRegion.mainOccupant = undefined;
  });
});

describe('ProjectSidebar WORK list labeling (station#1300)', () => {
  test.each([
    ['Stable', 'unexpected package title', 'stable', undefined],
    ['Beta', 'unexpected package title', 'beta', 'beta'],
    ['Nightly', 'unexpected package title', 'nightly', 'nightly'],
    ['Dev', 'unexpected package title', 'dev', 'dev'],
  ])(
    'uses trusted %s release identity while presenting its channel as a readable badge',
    (_name, packageName, channel, badge) => {
      resetState();
      platformProfile.isTauri = true;
      platformProfile.productName = packageName;
      platformProfile.channel = channel as typeof platformProfile.channel;
      branding.appName = 'Remote Station';
      renderSidebar(<ProjectSidebar />);
      const home = screen.getByRole('button', {
        name: `Station${badge ? ` ${badge}` : ''} v0.1.2 Build timestamp unavailable. home`,
      });
      expect(
        home.querySelector('.sidebar__brand-name > span')?.textContent,
      ).toBe('Station');
      if (badge) {
        expect(home.querySelector('.sidebar__channel-badge')?.textContent).toBe(
          badge,
        );
      } else {
        expect(home.querySelector('.sidebar__channel-badge')).toBeNull();
      }
    },
  );

  test('retains web branding instead of a local package identity', () => {
    resetState();
    platformProfile.isTauri = false;
    platformProfile.productName = 'Station Nightly';
    platformProfile.channel = 'nightly';
    branding.appName = 'Acme Station';
    renderSidebar(<ProjectSidebar />);
    expect(
      screen.getByRole('button', { name: 'Acme Station home' }).textContent,
    ).toContain('Acme Station');
  });

  test.each([false, true])(
    'keeps conversations and composer drafts out of the workspace map (phone %s)',
    async (phone) => {
      resetState();
      presentation.isMobile = phone;
      chats['session-draft'] = { title: 'Conversation in the dock' };
      act(() => chatDraftsStore.set('session-draft', 'Remember migration'));
      const view = renderSidebar(<ProjectSidebar />);
      if (phone)
        act(() => window.dispatchEvent(new CustomEvent('toggle-sidebar')));
      await screen.findByText('Apps');
      expect(screen.getByRole('button', { name: 'Home' })).toBeTruthy();
      expect(screen.queryByText('Recent chats')).toBeNull();
      expect(screen.queryByText('Open chats')).toBeNull();
      expect(screen.queryByText('Drafts')).toBeNull();
      expect(screen.queryByText('Conversation in the dock')).toBeNull();
      expect(chatDraftsStore.getSnapshot()['session-draft']?.text).toBe(
        'Remember migration',
      );
      act(() => chatDraftsStore.clear('session-draft'));
      view.unmount();
      presentation.isMobile = false;
    },
  );
});

describe('ProjectSidebar Projects read failure (SH-09)', () => {
  // The held-note label depends on the day it is read: the fixture's answer
  // arrived on Dec 5, 2026, so the clock stands on that day.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 5, 18, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const outage = new TypeError('Failed to fetch');

  test('a failed list is one compact row with Retry, never an empty-looking section', () => {
    resetState();
    projectsRead.error = outage;
    projectsRead.errorUpdatedAt = 1;
    renderSidebar(<ProjectSidebar />);

    const row = screen
      .getByText("Couldn't load projects")
      .closest('[role="alert"]');
    expect(row).not.toBeNull();
    fireEvent.click(
      within(row as HTMLElement).getByRole('button', { name: 'Retry' }),
    );
    expect(projectsRead.refetch).toHaveBeenCalledOnce();
  });

  test('rows already held stay, marked with when they arrived and a Refresh', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'acme', name: 'Acme web' });
    projectsRead.held = true;
    projectsRead.error = outage;
    projectsRead.errorUpdatedAt = 2;
    projectsRead.dataUpdatedAt = new Date(2026, 11, 5, 16, 52).getTime();
    renderSidebar(<ProjectSidebar />);

    expect(screen.getByText('Acme web')).toBeTruthy();
    expect(screen.queryByText("Couldn't load projects")).toBeNull();
    const note = screen
      .getByText(/^From 4:52/)
      .closest('[role="status"]') as HTMLElement;
    expect(note.textContent).toContain('From 4:52');
    fireEvent.click(within(note).getByRole('button', { name: 'Refresh' }));
    expect(projectsRead.refetch).toHaveBeenCalledOnce();
  });

  test('clears a hidden Projects warning when the retained list recovers', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'acme', name: 'Acme web' });
    projectsRead.held = true;
    projectsRead.error = outage;
    projectsRead.errorUpdatedAt = 2;
    projectsRead.dataUpdatedAt = new Date(2026, 11, 5, 16, 52).getTime();
    const ui = () => (
      <HiddenWarningsPreviewContext.Provider value>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'sidebar-warning-test',
            observation: null,
          }}
        >
          <ProjectSidebar />
          <HiddenWarnings />
        </AuthorityPersistenceContext.Provider>
      </HiddenWarningsPreviewContext.Provider>
    );
    const { rerender } = renderSidebar(ui());
    const hide = { name: 'Hide until it changes' };
    const listed = { name: 'Show again: Projects could not be refreshed' };
    fireEvent.click(screen.getByRole('button', hide));
    expect(screen.queryByRole('button', hide)).toBeNull();
    expect(screen.getByRole('button', listed)).toBeTruthy();
    expect(screen.getByText('Acme web')).toBeTruthy();

    projectsRead.error = null;
    projectsRead.dataUpdatedAt += 1;
    rerender(ui());
    expect(screen.queryByRole('button', listed)).toBeNull();
  });

  test('held rows from an earlier day name the day: "From Dec 5, 4:52 PM"', () => {
    resetState();
    vi.setSystemTime(new Date(2026, 11, 6, 9, 0));
    projects.push({ id: 'p1', slug: 'acme', name: 'Acme web' });
    projectsRead.held = true;
    projectsRead.error = outage;
    projectsRead.errorUpdatedAt = 2;
    projectsRead.dataUpdatedAt = new Date(2026, 11, 5, 16, 52).getTime();
    renderSidebar(<ProjectSidebar />);
    expect(screen.getByText('From Dec 5, 4:52 PM')).toBeTruthy();
  });

  // Retry is offered only when describeStationFailure says it can help: a
  // refusal that needs a sign-in is shown, with no button, in every form.
  const refusal = Object.assign(new Error('Forbidden'), {
    status: 403,
    stationEnvelope: true,
  });

  test('a refusal shows no Retry in the expanded sidebar', () => {
    resetState();
    projectsRead.error = refusal;
    projectsRead.errorUpdatedAt = 1;
    renderSidebar(<ProjectSidebar />);
    expect(screen.getByText("Couldn't load projects")).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
  });

  test('a refusal shows no Retry in the collapsed rail either, only the mark', () => {
    resetState();
    deviceSettingsStore.set('projectSidebarCollapsed', true);
    projectsRead.error = refusal;
    projectsRead.errorUpdatedAt = 1;
    renderSidebar(<ProjectSidebar />);
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(
      screen.getByRole('img', { name: "Couldn't load projects" }),
    ).toBeTruthy();
  });

  test('the rail keeps its Retry for a failure Retry can fix', () => {
    resetState();
    deviceSettingsStore.set('projectSidebarCollapsed', true);
    projectsRead.error = outage;
    projectsRead.errorUpdatedAt = 1;
    renderSidebar(<ProjectSidebar />);
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(projectsRead.refetch).toHaveBeenCalledOnce();
  });

  test('held rows under a refusal keep their age and offer no Refresh', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'acme', name: 'Acme web' });
    projectsRead.held = true;
    projectsRead.error = refusal;
    projectsRead.errorUpdatedAt = 2;
    projectsRead.dataUpdatedAt = new Date(2026, 11, 5, 16, 52).getTime();
    renderSidebar(<ProjectSidebar />);
    expect(screen.getByText(/^From 4:52/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });

  test('Orbit keeps New Project without an empty project message', () => {
    resetState();
    presentation.pathname = '/standing-agents/daybreak';
    projectsRead.confirmedEmpty = true;
    renderSidebar(<ProjectSidebar />);
    expect(screen.queryByText('No projects yet')).toBeNull();
    expect(screen.getByRole('button', { name: 'New Project' })).toBeTruthy();
  });

  test('a confirmed zero-Projects answer is one shared empty row', () => {
    resetState();
    projectsRead.confirmedEmpty = true;
    renderSidebar(<ProjectSidebar />);
    expect(
      document.querySelector('.sidebar__body .empty')?.textContent,
    ).toContain('No projects yet');
  });

  test('the sidebar rows ask the family for the glyph mark, not a local override', () => {
    resetState();
    projectsRead.confirmedEmpty = true;
    renderSidebar(<ProjectSidebar />);
    const empty = document.querySelector('.sidebar__body .empty');
    expect(empty?.classList.contains('empty--glyph')).toBe(true);
    // An empty row in a glyph list has no mark of its own.
    expect(empty?.querySelector('.empty__icon')).toBeNull();
    cleanup();

    resetState();
    projectsRead.error = outage;
    projectsRead.errorUpdatedAt = 1;
    renderSidebar(<ProjectSidebar />);
    expect(
      document
        .querySelector('.sidebar__body .error-state .empty')
        ?.classList.contains('empty--glyph'),
    ).toBe(true);
    // The leading-slot rule lives in the family: the sidebar's own stylesheet
    // names no `.error-state` or `.empty` selector.
    const css = readFileSync(
      resolve(
        import.meta.dirname,
        '../components/project-sidebar/ProjectSidebar.css',
      ),
      'utf8',
    );
    expect(css).not.toMatch(/\.error-state|\.empty(?![\w-])/);
  });

  test('a read that has not answered is not an empty row', () => {
    resetState();
    renderSidebar(<ProjectSidebar />);
    expect(document.querySelector('.sidebar__body .empty')).toBeNull();
  });

  describe('offline with nothing held', () => {
    afterEach(() => vi.restoreAllMocks());

    test('Projects shows one Offline note: no blank section, no skeleton, no action', () => {
      resetState();
      vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
      renderSidebar(<ProjectSidebar />);
      const note = screen.getByText('Offline').closest('[role="status"]');
      expect(note).not.toBeNull();
      expect(within(note as HTMLElement).queryByRole('button')).toBeNull();
      expect(document.querySelector('.skeleton-list')).toBeNull();
    });

    test('and asks again when the connection returns', async () => {
      resetState();
      const online = vi.spyOn(window.navigator, 'onLine', 'get');
      online.mockReturnValue(false);
      renderSidebar(<ProjectSidebar />);
      expect(projectsRead.refetch).not.toHaveBeenCalled();
      online.mockReturnValue(true);
      act(() => onlineManager.setOnline(false));
      act(() => onlineManager.setOnline(true));
      expect(projectsRead.refetch).toHaveBeenCalled();
    });
  });

  test('a list that loaded says nothing about a failure', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'acme', name: 'Acme web' });
    renderSidebar(<ProjectSidebar />);

    expect(screen.queryByText("Couldn't load projects")).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });
});

describe('ProjectSidebar Boards section mounts (#2062)', () => {
  test("renders the section rather than the lazy boundary's error alert", async () => {
    resetState();
    boards.push({ slug: 'daily', name: 'Daily brief' });
    renderSidebar(<ProjectSidebar />);

    expect(await screen.findByText('Apps')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Daily brief' })).toBeTruthy();
    // Named separately from the positive assertion: a future change that
    // renders the section AND an alert somewhere else in the panel is still a
    // broken panel, and the positive check alone would not say so.
    expect(document.querySelector('.lazy-boundary__error')).toBeNull();
  });
});

// An archived Project stays archived on the server whatever the
// `project-pause-archive` preview says (its chats refuse turns, its schedules
// wait); the preview gates only starting a hold. So the sidebar keeps the
// "Archived (n)" toggle that reaches it with the preview off as well as on.
describe.each([
  ['off', []],
  ['on', [{ id: 'project-pause-archive', enabled: true }]],
])(
  'ProjectSidebar archived projects with the pause-and-archive preview %s',
  (_label, previews) => {
    test('an archived Project waits behind the Archived toggle, which reveals it', () => {
      resetState();
      featurePreviews.push(...previews);
      projects.push({ id: 'p1', slug: 'station', name: 'Station' }, {
        id: 'p2',
        slug: 'ferry',
        name: 'Ferry',
        lifecycle: { state: 'archived', changedAt: '2026-11-16T09:00:00Z' },
      } as (typeof projects)[number]);
      renderSidebar(<ProjectSidebar />);
      expect(screen.getByRole('button', { name: 'Station' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Ferry' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Archived (1)' }));
      expect(screen.getByRole('button', { name: 'Ferry' })).toBeTruthy();
    });
  },
);

describe('ProjectSidebar panel order (#2059)', () => {
  const panelRowLabels = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '.sidebar__project-btn, .sidebar__nav-btn',
      ),
      // The label element, not the whole button: the Home row leads with an
      // aria-hidden `⌂` and the nav rows with an aria-hidden icon.
    ).map((button) =>
      (
        button.querySelector('.sidebar__project-name, .nav-row__label') ??
        button
      ).textContent?.trim(),
    );

  test('lists Home and Activity before the projects', () => {
    resetState();
    projects.push(
      { id: 'p1', slug: 'station', name: 'Station' },
      { id: 'p2', slug: 'ferry', name: 'Ferry' },
    );
    renderSidebar(<ProjectSidebar />);

    // The header is above the body and is its own control, so it anchors the
    // order rather than joining the row list.
    expect(screen.getByRole('button', { name: 'Station home' })).toBeTruthy();
    expect(panelRowLabels()).toEqual(['Home', 'Station', 'Ferry']);
  });

  test('keeps individual customization destinations out of the panel', () => {
    resetState();
    renderSidebar(<ProjectSidebar />);

    // Named one by one so a failure says WHICH one came back. The ordered
    // inventory above is what catches an unnamed addition.
    for (const label of [
      'Agents',
      'Connections',
      'Skills',
      'Registry',
      'Review',
      'Plugins',
      'Developer',
      'Notifications',
      'Settings',
      'System',
    ]) {
      expect(
        screen.queryByRole('button', { name: label }),
        `${label} is still a panel row`,
      ).toBeNull();
    }
    // #2150: the panel lists places, and "Work" was a category label over
    // its two unlabelled places (Home, Activity) -- the one header the design
    // record (D3) does not draw. Asserted as text, not a button: it never was
    // a control, which is exactly why the row inventory above missed it.
    expect(screen.queryByText('Work')).toBeNull();
  });
});

/** Project marks stay decorative while every row keeps its canonical name. */
describe('project row identity (#2150)', () => {
  test('an icon-less project has a decorative identity tile and its canonical accessible name', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'campfit', name: 'Campfit' });
    renderSidebar(<ProjectSidebar />);
    const row = screen.getByRole('button', { name: 'Campfit' });
    expect(row.querySelector('.sidebar__project-name')?.textContent).toBe(
      'Campfit',
    );
    expect(row.querySelector('.project-icon--initials')).toBeTruthy();
    expect(
      row
        .querySelector('.sidebar__project-icon-slot')
        ?.getAttribute('aria-hidden'),
    ).toBe('true');
  });

  test('a project with an icon keeps it', () => {
    resetState();
    projects.push({
      id: 'p1',
      slug: 'campfit',
      name: 'Campfit',
      icon: '🏕️',
    } as (typeof projects)[number]);
    renderSidebar(<ProjectSidebar />);
    const row = screen.getByRole('button', { name: /Campfit/ });
    expect(row.textContent).toContain('🏕️');
  });

  test('a chosen image occupies the identity tile and stays out of the accessible name', () => {
    resetState();
    const image = 'data:image/png;base64,iVBORw0KGgo=';
    projects.push({
      id: 'p1',
      slug: 'campfit',
      name: 'Campfit',
      icon: image,
    } as (typeof projects)[number]);
    renderSidebar(<ProjectSidebar />);
    const row = screen.getByRole('button', { name: 'Campfit' });
    const icon = row.querySelector('.sidebar__project-icon');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.querySelector('img')?.getAttribute('src')).toBe(image);
  });

  test('a stored value the icon rule refuses is never hotlinked from the row', () => {
    resetState();
    projects.push({
      id: 'p1',
      slug: 'campfit',
      name: 'Campfit',
      icon: 'https://example.com/logo.png',
    } as (typeof projects)[number]);
    renderSidebar(<ProjectSidebar />);
    const row = screen.getByRole('button', { name: 'Campfit' });
    expect(row.querySelector('img')).toBeNull();
    expect(row.querySelector('.project-icon--initials')).toBeTruthy();
    expect(
      row.querySelector('.sidebar__project-icon-slot')?.childElementCount,
    ).toBe(1);
  });

  test('every expanded row reserves the icon slot, so an icon-less name lines up with an iconed one', () => {
    resetState();
    projects.push(
      {
        id: 'p1',
        slug: 'campfit',
        name: 'Campfit',
        icon: '🏕️',
      } as (typeof projects)[number],
      { id: 'p2', slug: 'ferry', name: 'Ferry' },
    );
    renderSidebar(<ProjectSidebar />);
    for (const name of ['Campfit', 'Ferry']) {
      const row = screen.getByRole('button', { name });
      const slot = row.querySelector('.sidebar__project-icon-slot');
      expect(slot, String(name)).toBeTruthy();
      // The slot sits directly before the name, and is never named.
      expect(slot?.nextElementSibling?.className).toBe('sidebar__project-name');
      expect(slot?.getAttribute('aria-hidden')).toBe('true');
    }
    const ferry = screen.getByRole('button', { name: 'Ferry' });
    expect(
      ferry.querySelector('.sidebar__project-icon-slot')?.childElementCount,
    ).toBe(1);
    expect(ferry.querySelector('[data-project-icon]')).toBeNull();
    expect(
      ferry.querySelector<HTMLElement>('.sidebar__project-icon-slot')?.style
        .color,
    ).toBeTruthy();
  });
});

/**
 * archive#3202. The per-project badge used to fold the conversation INVENTORY
 * inline in `ProjectSidebar` and count, among other things, unseen finished
 * runs (archive#1781). It now counts one thing — this project's LIVE work,
 * the Sessions list's own live lanes (Needs you, Running, Idle) scoped to the
 * project (`project-live-work-model.ts`) — because that is exactly what the
 * project page's Live work section lists, and a badge whose destination shows
 * a different set is the defect archive#3202 was filed about.
 *
 * DISCLOSED CONSEQUENCE, pinned below rather than left to be discovered: a
 * finished-and-unopened run no longer contributes to THIS badge. That signal
 * still lives on Home / the chat dock inbox, whose lane model keeps a terminal
 * conversation in "Recently finished" until its rendered version is durably
 * acknowledged.
 */
function session(overrides: Record<string, unknown>) {
  return {
    threadId: 'thread-1',
    provider: 'claude',
    controlMode: 'managed',
    status: 'open',
    projectSlug: 'station',
    assignedAgentSlug: 'station',
    createdAt: '2026-08-02T19:00:00.000Z',
    updatedAt: '2026-08-02T20:00:00.000Z',
    answerability: { answerable: true },
    ...overrides,
  };
}

describe('ProjectSidebar live-work badge', () => {
  test('counts the viewer’s projected requests under Needs you', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'station', name: 'Station' });
    projectedQuestion('station');
    sessions.push(
      session({
        threadId: 'waiting',
        lifecycleState: 'needs_input',
        pendingReview: true,
      }),
    );

    renderSidebar(<ProjectSidebar />);
    expect(
      screen.getByRole('button', { name: /station.*needs you: 1/i }),
    ).toBeTruthy();
  });

  test('counts a mid-flight turn under Running, and says which is which', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'station', name: 'Station' });
    projectedQuestion('station');
    sessions.push(
      session({
        threadId: 'waiting',
        lifecycleState: 'needs_input',
        pendingReview: true,
      }),
      session({
        threadId: 'running',
        lifecycleState: 'running',
        hasActiveTurn: true,
      }),
    );

    const { container } = renderSidebar(<ProjectSidebar />);
    // The number and the sentence come from the same lanes, so the badge can
    // never total something its own explanation does not account for.
    expect(
      container.querySelector('.sidebar__project-live-count')?.textContent,
    ).toBe('1');
    expect(
      screen.getByRole('button', {
        name: /station.*working: 1.*needs you: 1/i,
      }),
    ).toBeTruthy();
  });

  /**
   * archive#1781's narrowing survives the move: `answerability` still demotes
   * an open request nothing can answer. It lands in Idle as
   * 'Unanswerable' rather than claiming to be yours to act on, which is the
   * Sessions lane model's own rule.
   */
  test('an open request nothing can answer is not claimed as Needs you', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'station', name: 'Station' });
    sessions.push(
      session({
        threadId: 'dead',
        lifecycleState: 'needs_input',
        pendingReview: true,
        answerability: {
          answerable: false,
          qualification: 'provider_absent',
          observedBy: 'station-7f3a',
          observedAt: '2026-08-03T12:04:03.000Z',
        },
      }),
    );

    renderSidebar(<ProjectSidebar />);
    expect(screen.queryByText(/needs you: /i)).toBeNull();
    expect(
      screen.getByRole('button', { name: /station.*idle: 1/i }),
    ).toBeTruthy();
  });

  test('a finished run is not live work and no longer reaches this badge', () => {
    // The archive#1781 leg this change deliberately drops. Asserted, not
    // silently removed: if a later change re-adds finished runs to the badge
    // without re-adding them to the project page section, this reds.
    resetState();
    projects.push({ id: 'p1', slug: 'station', name: 'Station' });
    sessions.push(
      session({ threadId: 'finished', lifecycleState: 'completed' }),
      session({ threadId: 'broken', lifecycleState: 'failed' }),
    );

    const { container } = renderSidebar(<ProjectSidebar />);
    expect(container.querySelector('.sidebar__project-live-count')).toBeNull();
  });

  test('a session in another project never reaches this project’s badge', () => {
    resetState();
    projects.push(
      { id: 'p1', slug: 'station', name: 'Station' },
      { id: 'p2', slug: 'beacon', name: 'Beacon' },
    );
    projectedQuestion('beacon');
    sessions.push(
      session({
        threadId: 'elsewhere',
        projectSlug: 'beacon',
        lifecycleState: 'needs_input',
        pendingReview: true,
      }),
    );

    const { container } = renderSidebar(<ProjectSidebar />);
    const badges = container.querySelectorAll('.sidebar__project-live-count');
    expect(badges).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: /beacon.*needs you: 1/i }),
    ).toBeTruthy();
  });

  test('the bell and sidebar clear the previous viewer at the same Station URL before the new response', async () => {
    resetState();
    const sdk = await vi.importActual<typeof import('@kontourai/station-sdk')>(
      '@kontourai/station-sdk',
    );
    const query = vi.mocked(useAttentionQuery);
    const originalQuery = query.getMockImplementation()!;
    query.mockImplementation(sdk.useAttentionQuery);
    const wasOnline = onlineManager.isOnline();
    onlineManager.setOnline(false);
    const client = new QueryClient();
    const base = 'http://test.local';
    const attentionKey = (viewer: string) => ['attention', base, viewer];
    const stamp = '2026-08-02T19:00:00.000Z';
    function question(
      id: string,
      title: string,
      projectSlug?: string,
    ): AttentionItem {
      return {
        id,
        kind: 'needs_input',
        title,
        projectSlug,
        createdAt: stamp,
        updatedAt: stamp,
        openHref: `/?chat=${id}`,
        source: { threadId: id },
      };
    }
    const ui = () => (
      <QueryClientProvider client={client}>
        <FixturePrincipal.Provider value={sidebarPrincipal}>
          <KeyboardShortcutsProvider>
            <InboxChrome />
          </KeyboardShortcutsProvider>
        </FixturePrincipal.Provider>
      </QueryClientProvider>
    );
    try {
      projects.push({ id: 'p1', slug: 'studio', name: 'Studio' });
      sidebarPrincipal = 'operator';
      client.setQueryData<AttentionProjection>(attentionKey('operator'), {
        items: [
          question('restricted', 'First viewer’s question', 'studio'),
          question('general', 'Projectless question'),
        ],
        pendingCount: 2,
        needsYouCount: 2,
        needsYouCountByProject: { studio: 2 },
      });
      client.setQueryData<Notification[]>(
        ['notifications', base, 'operator', { inbox: true }],
        [
          {
            id: 'operator-update',
            title: 'First viewer’s update',
            source: 'scheduler',
            category: 'scheduler-unhealthy',
            status: 'delivered',
            priority: 'normal',
            createdAt: stamp,
            updatedAt: stamp,
          },
        ],
      );
      const view = render(ui());
      fireEvent.click(
        screen.getByRole('button', { name: 'Inbox, 2 need you' }),
      );
      expect(
        screen.getByRole('button', { name: /Studio.*Needs you: 2/i }),
      ).toBeTruthy();
      await screen.findByRole('heading', { name: 'Needs you · 2' });
      expect(screen.getByText('First viewer’s question')).toBeTruthy();
      expect(screen.getByText('First viewer’s update')).toBeTruthy();

      sidebarPrincipal = 'member';
      view.rerender(ui());
      expect(screen.getByRole('button', { name: 'Inbox' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Studio' })).toBeTruthy();
      expect(screen.queryByText('First viewer’s question')).toBeNull();
      expect(screen.queryByText('First viewer’s update')).toBeNull();

      client.setQueryData<AttentionProjection>(attentionKey('member'), {
        items: [question('member', 'Second viewer’s question', 'studio')],
        pendingCount: 1,
        needsYouCount: 1,
      });
      client.setQueryData<Notification[]>(
        ['notifications', base, 'member', { inbox: true }],
        [],
      );
      await screen.findByRole('heading', { name: 'Needs you · 1' });
      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: 'Inbox, 1 needs you' }),
        ).toBeTruthy();
        expect(
          screen.getByRole('button', { name: /Studio.*Needs you: 1/i }),
        ).toBeTruthy();
        expect(screen.getByText('Second viewer’s question')).toBeTruthy();
      });
    } finally {
      cleanup();
      client.clear();
      onlineManager.setOnline(wasOnline);
      query.mockImplementation(originalQuery);
    }
  });

  test('the badge is visible to a sighted reader, not only announced', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'station', name: 'Station' });
    projectedQuestion('station');
    sessions.push(
      session({
        threadId: 'waiting',
        lifecycleState: 'needs_input',
        pendingReview: true,
      }),
    );

    const { container } = renderSidebar(<ProjectSidebar />);
    const count = container.querySelector('.sidebar__project-live-count');
    const label = container.querySelector('.sidebar__project-live-label');
    expect(count?.getAttribute('title')).toBe('Needs you: 1');
    expect(count?.getAttribute('title')).toBe(label?.textContent);
  });

  test('selecting the project is unchanged — the badge is not a separate target', () => {
    resetState();
    projects.push({ id: 'p1', slug: 'station', name: 'Station' });
    projectedQuestion('station');
    sessions.push(
      session({
        threadId: 'waiting',
        lifecycleState: 'needs_input',
        pendingReview: true,
      }),
    );

    const { container } = renderSidebar(<ProjectSidebar />);
    // Clicking the number is clicking the row: the badge stays decoration
    // inside the project button, and the project page it selects is where the
    // live sessions are now listed.
    fireEvent.click(
      container.querySelector('.sidebar__project-live-count') as Element,
    );
    expect(setProject).toHaveBeenCalledWith('station');
  });
});

describe('ProjectSidebar New Project affordance (station#1300)', () => {
  test('renders a "+" icon button on the Projects header instead of a full-width row', () => {
    resetState();
    renderSidebar(<ProjectSidebar />);

    const trigger = screen.getByRole('button', { name: 'New Project' });
    expect(trigger).toBeTruthy();
    expect(trigger.textContent?.trim()).toBe('');
    expect(screen.queryByText('+ New Project')).toBeNull();
  });

  test('clicking it navigates to /projects/new, same as before', () => {
    resetState();
    forgetOpener();
    renderSidebar(<ProjectSidebar />);

    fireEvent.click(screen.getByRole('button', { name: 'New Project' }));
    expect(navigate).toHaveBeenCalledWith('/projects/new');
    // A desktop sidebar keeps its own "+", which the dialog returns focus to.
    expect(peekOpener()).toBeNull();
  });

  test('on a phone it names the menu button as where focus comes back to, since the drawer closes', () => {
    resetState();
    presentation.isMobile = true;
    try {
      renderSidebar(<ProjectSidebar />);
      // The drawer is closed (hidden) until the menu button opens it.
      fireEvent.click(
        screen.getByRole('button', { name: 'New Project', hidden: true }),
      );
      expect(navigate).toHaveBeenCalledWith('/projects/new');
      expect(peekOpener()).toBe(MOBILE_NAVIGATION_RETURN_KEY);
    } finally {
      presentation.isMobile = false;
      forgetOpener();
    }
  });
});

describe('a project wears the same colour everywhere', () => {
  function Home({ items }: { items: HomeWorkItem[] }) {
    const lanes = useHomeWorkLanes(items);
    return (
      <HomeRecentWorkSection
        lanes={lanes}
        workItems={items}
        workLoading={false}
        workDegraded={false}
        workError={false}
        agents={[]}
        remoteUnavailable={[]}
        remoteAuthenticationRequired={[]}
        onOpen={vi.fn()}
        onRetry={vi.fn()}
      />
    );
  }

  /** The dock's inbox, fed the way `ChatDock` feeds it. */
  function DockInbox({ items }: { items: HomeWorkItem[] }) {
    return (
      <ChatDockInboxPanel
        items={items}
        activeChatSessionId={null}
        openChatSessionIds={[]}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        onOpenHistory={vi.fn()}
        gitLocationByThreadId={useGitLocationByThreadId()}
        projectAccentBySlug={useProjectAccents()}
      />
    );
  }

  test('the sidebar, the dock inbox and Home agree on beta', async () => {
    resetState();
    projects.push(
      { id: 'p-gamma', slug: 'gamma', name: 'Gamma' },
      { id: 'p-alpha', slug: 'alpha', name: 'Alpha' },
      { id: 'p-beta', slug: 'beta', name: 'Beta' },
    );
    const betaWork: HomeWorkItem = {
      id: 'beta-work',
      kind: 'chat',
      kindLabel: 'Direct chat',
      title: 'Tidy the beta release notes',
      projectLabel: 'Beta',
      projectSlug: 'beta',
      agentLabel: 'Codex',
      modelLabel: 'GPT-5',
      updatedAt: Date.now() - 60_000,
      lifecycleLabel: 'Ready',
      chatSessionId: 'beta-work',
    };

    const sidebar = renderSidebar(<ProjectSidebar />);
    const sidebarColour = sidebar.container.querySelector<HTMLElement>(
      '[title="Open Beta workspace"] .sidebar__project-icon-slot',
    )?.style.color;
    sidebar.unmount();
    // Sorted alpha, beta, gamma: beta takes the palette's SECOND colour,
    // which no allocation over beta alone would give it.
    expect(sidebarColour).toBe('var(--event-agent-complete)');

    const dock = renderSidebar(<DockInbox items={[betaWork]} />);
    const dockMark = dock.container.querySelector(
      '.inbox-row__project-accent.project-icon--initials',
    );
    const dockColour = dockMark
      ?.closest<HTMLElement>('.inbox-row__project-line')
      ?.style.getPropertyValue('--inbox-project-accent');
    dock.unmount();

    const home = renderSidebar(<Home items={[betaWork]} />);
    expect(
      home.getByRole('button', {
        name: /^Tidy the beta release notes.*Beta.*Codex/,
      }),
    ).toBeTruthy();
    const homeColour = home.container.querySelector<HTMLElement>(
      '.inbox-row__project-accent',
    )?.style.backgroundColor;

    expect({
      dock: dockColour,
      home: homeColour,
    }).toEqual({
      dock: sidebarColour,
      home: sidebarColour,
    });
  });
});

test('the header toggle event switches the desktop map and remembers the rail', () => {
  resetState();
  const view = renderSidebar(<ProjectSidebar />);
  const sidebar = screen.getByRole('navigation', {
    name: 'Primary navigation',
  });
  expect(sidebar.classList.contains('sidebar--collapsed')).toBe(false);
  act(() => window.dispatchEvent(new CustomEvent('toggle-sidebar')));
  expect(sidebar.classList.contains('sidebar--collapsed')).toBe(true);
  expect(deviceSettingsStore.get('projectSidebarCollapsed')).toBe(true);
  view.unmount();
  renderSidebar(<ProjectSidebar />);
  expect(
    screen
      .getByRole('navigation', { name: 'Primary navigation' })
      .classList.contains('sidebar--collapsed'),
  ).toBe(true);
});

test('an open project popup is retired when the rail becomes a closed mobile drawer', () => {
  resetState();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  try {
    projects.push({ id: 'p1', slug: 'station', name: 'Station' });
    deviceSettingsStore.set('projectSidebarCollapsed', true);
    renderSidebar(<ProjectSidebar />);
    fireEvent.click(screen.getByRole('button', { name: /^Station views/ }));
    expect(screen.getByRole('dialog', { name: 'Station views' })).toBeTruthy();
    act(() => {
      presentation.isMobile = true;
      deviceSettingsStore.set('theme', 'light');
    });
    expect(screen.queryByRole('dialog', { name: 'Station views' })).toBeNull();
    act(() => {
      presentation.isMobile = false;
      deviceSettingsStore.set('theme', 'dark');
    });
    expect(
      screen
        .getByRole('button', { name: /^Station views/ })
        .getAttribute('aria-expanded'),
    ).toBe('false');
  } finally {
    presentation.isMobile = false;
    vi.unstubAllGlobals();
  }
});

describe('ProjectSidebar resize edge', () => {
  const sidebar = () =>
    screen.getByRole('navigation', { name: 'Primary navigation' });

  test('an expanded desktop sidebar has a named separator, and a key press saves the width on this device', () => {
    resetState();
    renderSidebar(<ProjectSidebar />, true);
    const edge = screen.getByRole('separator', { name: 'Resize sidebar' });
    expect(edge.getAttribute('aria-valuenow')).toBe('216');
    expect(edge.getAttribute('aria-valuemin')).toBe('180');

    fireEvent.keyDown(edge, { key: 'ArrowRight' });

    expect(deviceSettingsStore.get('projectSidebarWidth')).toBe(232);
    expect(sidebar().style.getPropertyValue('--sidebar-width')).toBe('232px');
  });

  test('a saved width is the sidebar’s width on the next visit, and double-click clears it to the default', () => {
    resetState();
    deviceSettingsStore.set('projectSidebarWidth', 300);
    renderSidebar(<ProjectSidebar />, true);
    expect(sidebar().style.getPropertyValue('--sidebar-width')).toBe('300px');

    fireEvent.doubleClick(
      screen.getByRole('separator', { name: 'Resize sidebar' }),
    );

    expect(deviceSettingsStore.get('projectSidebarWidth')).toBeNull();
    expect(sidebar().style.getPropertyValue('--sidebar-width')).toBe('');
  });

  test('the collapsed rail keeps its fixed width and has no edge, whatever width was saved', () => {
    resetState();
    deviceSettingsStore.set('projectSidebarWidth', 300);
    deviceSettingsStore.set('projectSidebarCollapsed', true);
    renderSidebar(<ProjectSidebar />, true);

    expect(
      screen.queryByRole('separator', { name: 'Resize sidebar' }),
    ).toBeNull();
    expect(sidebar().style.getPropertyValue('--sidebar-width')).toBe('');
    expect(sidebar().className).toContain('sidebar--collapsed');
  });

  test('the phone’s drawer has no edge', () => {
    resetState();
    presentation.isMobile = true;
    try {
      renderSidebar(<ProjectSidebar />, true);
      expect(
        screen.queryByRole('separator', { name: 'Resize sidebar' }),
      ).toBeNull();
    } finally {
      presentation.isMobile = false;
    }
  });
});

import { resolveChatWorkspaceGeometry } from '../app-shell/ChatWorkspaceGeometrySource';
import { ChatWorkspacePreviewContext } from '../app-shell/chat-workspace-preview';
import { DEFAULT_DEVICE_REGION_ARRANGEMENT } from '../regions/region-model';
