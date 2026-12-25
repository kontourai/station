/**
 * @vitest-environment jsdom
 */

/**
 * Customize items pinned to the sidebar (`navigation-09`). Drives the real
 * `ProjectSidebar` with the person's pins held in the real account-preference
 * projection (`applyAccountPreferencePatch`), so a move or an unpin changes
 * what the next render reads, the way a saved preference does. Every
 * reordering case uses the keyboard alone.
 */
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
import { type ReactNode, useCallback, useState } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { name: 'Ada Lovelace' } }),
}));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => vi.fn(),
  useShowSurfacePage: () => vi.fn(),
}));
vi.mock('../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => null,
}));

const state = vi.hoisted(() => ({
  previews: [] as Array<{ id: string; enabled: boolean }>,
  pathname: '/',
  orbit: false,
  engines: [] as unknown[],
  tools: [] as unknown[],
}));
const navigate = vi.hoisted(() => vi.fn());

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [{ id: 'p1', slug: 'notes-api', name: 'Notes API' }],
    isLoading: false,
  }),
  useProjectsRead: () => ({
    data: undefined,
    error: null,
    errorUpdatedAt: 0,
    dataUpdatedAt: 0,
    fetchStatus: 'idle',
    refetch: async () => undefined,
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({
    selectedProject: null,
    selectedProjectLayout: null,
    navigate,
    setProject: vi.fn(),
    setLayout: vi.fn(),
    setDockState: vi.fn(),
    pathname: state.pathname,
  });
  return {
    useNavigation: (
      selector?: (value: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});
vi.mock('../contexts/AuthorityPersistenceContext', async (importActual) => ({
  ...(await importActual<
    typeof import('../contexts/AuthorityPersistenceContext')
  >()),
  useAuthorityPersistence: () => ({ namespace: 'station-a' }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://test.local' }),
  useHostRequestAuthorityScope: () =>
    state.orbit
      ? {
          apiBase: 'http://test.local',
          authorityKey: 'ada',
          isCurrent: () => true,
        }
      : undefined,
}));
const agentId = '8d66b116-33ec-4e0b-9247-d06b2ef76609';
const radarId = '68d07136-f52d-474c-9707-b4c3713fa486';
vi.mock('../views/standing-agents/useStandingAgents', () => ({
  useStandingAgents: () => ({
    data: {
      agents: [
        { id: agentId, name: 'Daybreak', patch: 'sunrise' },
        { id: radarId, name: 'Radar', patch: 'signal' },
      ],
    },
  }),
}));
vi.mock('../hooks/useBranding', () => ({
  useBranding: () => ({ appName: 'Station' }),
}));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isTauri: false }),
}));
vi.mock('../contexts/ManagedPolicyContext', () => ({
  useManagedPolicySummary: () => undefined,
}));
vi.mock('../hooks/useIsMobile', async (importActual) => ({
  ...(await importActual<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => false,
}));
vi.mock('../hooks/useConnectedServerUpdateContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../hooks/useConnectedServerUpdateContext')
  >()),
  useConnectedServerUpdateContext: () => ({
    apiBase: '',
    scopeKey: 'pinned-sidebar-test',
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
vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({ data: state.previews }),
  useOrchestrationSessionsQuery: () => ({ data: [] }),
  useCoreUpdateStatusQuery: () => ({ data: undefined }),
  useProjectLayoutsQuery: () => ({ data: [] }),
  useReorderProjectsMutation: () => ({ mutate: vi.fn() }),
  useBoardAvailabilityQuery: () => ({ data: undefined }),
  useAttentionQuery: () => ({ data: { pendingCount: 0 } }),
  useTasksQuery: () => ({ data: [] }),
  useReadMarkerSummaryQuery: () => ({ data: undefined }),
  usePersonalLayoutsQuery: () => ({ data: [] }),
  useCreatePersonalLayoutMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
  useUpdatePersonalLayoutMutation: () => ({ mutate: vi.fn() }),
  useDeletePersonalLayoutMutation: () => ({ mutate: vi.fn() }),
  usePersonalAppOrderCapability: () => ({ data: undefined }),
  useReorderPersonalLayoutsMutation: () => ({ mutate: () => {} }),
  usePluginsQuery: () => ({ data: [] }),
  useAddProjectLayoutFromPluginMutation: () => ({ mutate: () => {} }),
  usePromotePersonalLayoutMutation: () => ({ mutate: vi.fn() }),
  useAgentsQuery: () => ({ data: [] }),
  useSkillsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => ({ data: [] }),
  useEngineConnectionsQuery: () => ({ data: state.engines }),
  useIntegrationsQuery: () => ({ data: state.tools }),
  useGlobalKnowledgeStatusQuery: () => ({ data: undefined }),
  useACPConnectionsQuery: () => ({ data: [] }),
  useACPConnectionRegistryQuery: () => ({ data: [] }),
}));

import type {
  AccountPreferences,
  AccountPreferencesPatch,
} from '@kontourai/station-contracts/account-preferences';
import PinnedRows from '../components/project-sidebar/PinnedRows';
import { ProjectSidebar } from '../components/project-sidebar/ProjectSidebar';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { applyAccountPreferencePatch } from '../lib/account-preference-values';
import { deviceSettingsStore } from '../lib/device-settings-store';

/** How the next writes end: confirmed, failed, or held for the test to confirm. */
const writes: { mode: 'ok' | 'fail' | 'hold'; held: Array<() => void> } = {
  mode: 'ok',
  held: [],
};

/** Every patch the sidebar asked to save, in order. */
const saved: AccountPreferencesPatch[] = [];

/** The person's preferences, applying each save the way the provider's projection does. */
function Account({
  pins,
  status = 'account',
  refused = false,
  children,
}: {
  /** `undefined`: a Station too old to store pins leaves the field out. */
  pins: string[] | undefined;
  status?: 'account' | 'device' | 'error';
  /** The Station refused a pin operation as one it does not know. */
  refused?: boolean;
  children: ReactNode;
}) {
  const [values, setValues] = useState<AccountPreferences>(
    pins === undefined ? {} : { customizePins: pins },
  );
  const save = useCallback(
    (
      patch: AccountPreferencesPatch,
      _onlyMissing?: boolean,
      onResult?: (saved: boolean) => void,
    ) => {
      saved.push(patch);
      // A confirmed write changes what is shown and then says so; a failed one
      // changes nothing; a held one waits for the test to release it.
      if (writes.mode === 'fail') {
        onResult?.(false);
        return;
      }
      const release = () => {
        setValues((current) => applyAccountPreferencePatch(current, patch));
        onResult?.(true);
      };
      if (writes.mode === 'hold') writes.held.push(release);
      else release();
    },
    [],
  );
  return (
    <AccountPreferencesContext.Provider
      value={{
        status,
        saving: false,
        retrying: false,
        waitingForConnection: false,
        error: false,
        conflict: false,
        pinsRefused: refused,
        data: status === 'account' ? { schemaVersion: 1, values } : undefined,
        // Not asserted on here: `saved` records what the sidebar asked for.
        save,
        retry: () => {},
      }}
    >
      {children}
    </AccountPreferencesContext.Provider>
  );
}

function renderSidebar(
  pins: string[] | undefined,
  status?: 'account' | 'device' | 'error',
  refused?: boolean,
) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <KeyboardShortcutsProvider>
        <Account pins={pins} status={status} refused={refused}>
          <ProjectSidebar />
        </Account>
      </KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );
}

/** The sidebar's pin announcements: one region that stays mounted. */
const announcement = () =>
  document
    .querySelector('[data-pin-announcer]')
    ?.textContent?.replace(/\u00a0/g, '');
/** Every sidebar control that claims to be the current page. */
const currentRows = () =>
  Array.from(nav().querySelectorAll('[aria-current="page"]')).map(
    (node) => node.getAttribute('aria-label') ?? node.textContent,
  );
const nav = () =>
  screen.getByRole('navigation', { name: 'Primary navigation' });
/** The names of the pinned rows, top to bottom. */
const pinnedNames = () =>
  Array.from(
    document.querySelectorAll('.sidebar__pinned .sidebar__project-name'),
  ).map((node) => node.textContent);
const engineInError = {
  id: 'codex',
  kind: 'agent',
  type: 'codex',
  name: 'Codex',
  enabled: true,
  status: 'error',
  capabilities: ['agent-runtime'],
  config: {},
  prerequisites: [],
  setup: { state: 'configured', detected: true, configured: true },
};

beforeEach(() => {
  state.pathname = '/';
  state.orbit = false;
  state.previews = [];
  state.engines = [];
  state.tools = [];
  saved.length = 0;
  writes.mode = 'ok';
  writes.held.length = 0;
  navigate.mockClear();
  window.localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
});

test('the Orbit group follows Customize pins and disappears when disabled or empty', async () => {
  state.orbit = true;
  state.pathname = `/standing-agents/${agentId}`;
  const pins = ['tools', `orbit-${agentId}`, 'engines'];
  const view = renderSidebar(pins);
  await screen.findByRole('button', { name: 'Tools' });
  expect(pinnedNames()).toEqual(['Tools', 'Engines']);
  expect(screen.queryByText('Orbit agents')).toBeNull();
  view.unmount();
  state.previews = [{ id: 'standing-agents', enabled: true }];
  renderSidebar(pins);
  const pin = await screen.findByRole('button', { name: 'Daybreak' });
  const group = screen.getByRole('region', { name: 'Orbit agents' });
  expect(
    within(group).getByRole('heading', { name: 'Orbit agents' }),
  ).toBeTruthy();
  expect(group.contains(pin)).toBe(true);
  expect(within(group).queryByRole('button', { name: 'Engines' })).toBeNull();
  expect(pinnedNames()).toEqual(['Tools', 'Engines', 'Daybreak']);
  expect(currentRows()).toEqual(['Daybreak']);
  fireEvent.click(pin);
  expect(navigate).toHaveBeenCalledWith(state.pathname);
  fireEvent.click(screen.getByRole('button', { name: 'Daybreak actions' }));
  fireEvent.click(await screen.findByText('Unpin from sidebar'));
  await waitFor(() => expect(pinnedNames()).toEqual(['Tools', 'Engines']));
  expect(currentRows()).toEqual(['Orbit']);
  expect(screen.queryByText('Orbit agents')).toBeNull();
});

test('sections move in reading order, remember folds on reload and restore the current Orbit link', async () => {
  state.orbit = true;
  state.previews = [{ id: 'standing-agents', enabled: true }];
  state.pathname = `/standing-agents/${agentId}`;
  const user = userEvent.setup();
  const pins = ['tools', `orbit-${agentId}`];
  const view = renderSidebar(pins);
  const headings = () =>
    within(nav())
      .getAllByRole('heading')
      .map((node) => node.textContent);
  await screen.findByRole('button', { name: 'Daybreak' });
  expect(headings()).toEqual(['Shortcuts', 'Orbit agents', 'Projects', 'Apps']);
  const menu = screen.getByRole('button', {
    name: 'Orbit agents section actions',
  });
  await user.click(menu);
  await user.click(screen.getByRole('menuitem', { name: 'Move section up' }));
  expect(headings()).toEqual(['Orbit agents', 'Shortcuts', 'Projects', 'Apps']);
  await waitFor(() => expect(document.activeElement).toBe(menu));
  await user.click(menu);
  expect(
    screen.getByRole('menuitem', { name: 'Move section up' }),
  ).toHaveProperty('disabled', true);
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Orbit agents' }));
  expect(currentRows()).toEqual(['Orbit']);
  await user.click(screen.getByRole('button', { name: 'Projects' }));
  expect(screen.queryByRole('button', { name: 'Notes API' })).toBeNull();
  expect(screen.getByRole('button', { name: 'New Project' })).toBeTruthy();
  expect(saved).toEqual([]);
  view.unmount();
  deviceSettingsStore.reloadFromStorage();
  renderSidebar(pins);
  const toggle = await screen.findByRole('button', {
    name: 'Orbit agents',
    expanded: false,
  });
  expect(headings()).toEqual(['Orbit agents', 'Shortcuts', 'Projects', 'Apps']);
  expect(screen.queryByRole('button', { name: 'Daybreak' })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Projects', expanded: false }),
  ).toBeTruthy();
  await user.click(toggle);
  await screen.findByRole('button', { name: 'Daybreak' });
  expect(currentRows()).toEqual(['Daybreak']);
});

test('folding shortcuts returns the current location to Customize and disabling Orbit restores the original sidebar', async () => {
  state.previews = [{ id: 'standing-agents', enabled: true }];
  state.pathname = '/customize/engines';
  const view = renderSidebar(['engines']);
  await screen.findByRole('button', { name: 'Engines' });
  expect(currentRows()).toEqual(['Engines']);
  fireEvent.click(screen.getByRole('button', { name: 'Shortcuts' }));
  await waitFor(() => expect(currentRows()).toEqual(['Customize']));
  view.unmount();
  state.previews = [];
  renderSidebar(['engines']);
  await screen.findByRole('button', { name: 'Engines' });
  expect(currentRows()).toEqual(['Engines']);
  expect(screen.queryByRole('button', { name: 'Shortcuts' })).toBeNull();
});

test('moving Apps skips missing pin groups and the rail keeps folded items reachable', async () => {
  state.previews = [{ id: 'standing-agents', enabled: true }];
  const user = userEvent.setup();
  renderSidebar([]);
  await user.click(
    await screen.findByRole('button', { name: 'Apps section actions' }),
  );
  await user.click(screen.getByRole('menuitem', { name: 'Move section up' }));
  expect(
    within(nav())
      .getAllByRole('heading')
      .map((node) => node.textContent),
  ).toEqual(['Apps', 'Projects']);
  await user.click(screen.getByRole('button', { name: 'Apps' }));
  expect(screen.queryByRole('button', { name: 'Discover' })).toBeNull();
  act(() => deviceSettingsStore.set('projectSidebarCollapsed', true));
  await screen.findByRole('button', { name: 'Discover' });
  act(() => deviceSettingsStore.set('projectSidebarCollapsed', false));
  expect(
    await screen.findByRole('button', { name: 'Apps', expanded: false }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Discover' })).toBeNull();
});

test('moving an Orbit pin skips interleaved Customize items and stops at the group boundary', async () => {
  state.orbit = true;
  state.previews = [{ id: 'standing-agents', enabled: true }];
  const user = userEvent.setup();
  renderSidebar([`orbit-${agentId}`, 'tools', `orbit-${radarId}`, 'engines']);
  await user.click(
    await screen.findByRole('button', { name: 'Radar actions' }),
  );
  expect(screen.getByRole('menuitem', { name: 'Move down' })).toHaveProperty(
    'disabled',
    true,
  );
  await user.click(screen.getByRole('menuitem', { name: 'Move up' }));
  expect(pinnedNames()).toEqual(['Tools', 'Engines', 'Radar', 'Daybreak']);
  expect(announcement()).toBe('Radar moved to position 1 of 2');
  expect(saved).toEqual([
    {
      customizePinOp: {
        op: 'move',
        id: `orbit-${radarId}`,
        place: 'before',
        over: `orbit-${agentId}`,
      },
    },
  ]);
  await user.click(screen.getByRole('button', { name: 'Engines actions' }));
  expect(screen.getByRole('menuitem', { name: 'Move down' })).toHaveProperty(
    'disabled',
    true,
  );
});

describe('pinned Customize items in the sidebar', () => {
  test('sit under Automations and above Projects, in the order pinned, each opening its item', async () => {
    renderSidebar(['tools', 'engines']);
    await screen.findByRole('button', { name: 'Tools' });
    await screen.findByRole('button', { name: 'Automations' });
    const order = within(nav())
      .getAllByRole('button')
      .map(
        (button) =>
          button.getAttribute('aria-label') ??
          button.querySelector('.sidebar__project-name')?.textContent ??
          '',
      )
      .filter((name) =>
        [
          'Home',
          'Automations',
          'Tools',
          'Engines',
          'New Project',
          'Notes API',
        ].includes(name),
      );
    expect(order).toEqual([
      'Home',
      'Automations',
      'Tools',
      'Engines',
      'New Project',
      'Notes API',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Engines' }));
    expect(navigate).toHaveBeenCalledWith('/customize/engines');
  });

  test('add nothing when nothing is pinned, or when no person holds the preference', async () => {
    const { unmount } = renderSidebar([]);
    await screen.findByRole('button', { name: 'Settings' });
    expect(document.querySelector('.sidebar__pinned')).toBeNull();
    unmount();
    renderSidebar(['tools'], 'device');
    await screen.findByRole('button', { name: 'Settings' });
    expect(document.querySelector('.sidebar__pinned')).toBeNull();
  });

  test('mark the open item as the current page', async () => {
    state.pathname = '/customize/engines';
    renderSidebar(['tools', 'engines']);
    const engines = await screen.findByRole('button', { name: 'Engines' });
    expect(engines.getAttribute('aria-current')).toBe('page');
    expect(
      screen
        .getByRole('button', { name: 'Tools' })
        .getAttribute('aria-current'),
    ).toBeNull();
  });

  test('carry the item’s own attention dot, and only when it needs attention', async () => {
    state.engines = [engineInError];
    renderSidebar(['engines', 'tools']);
    const engines = await screen.findByRole('button', {
      name: 'Engines, needs attention',
    });
    expect(engines.querySelector('.sidebar__pinned-dot')).not.toBeNull();
    // The row still reads Engines.
    expect(engines.querySelector('.sidebar__project-name')?.textContent).toBe(
      'Engines',
    );
    const tools = screen.getByRole('button', { name: 'Tools' });
    expect(tools.querySelector('.sidebar__pinned-dot')).toBeNull();
  });

  test('skip an item this Station does not offer, and keep it when the others move', async () => {
    const user = userEvent.setup();
    renderSidebar(['tools', 'a-newer-item', 'engines']);
    await screen.findByRole('button', { name: 'Tools' });
    expect(pinnedNames()).toEqual(['Tools', 'Engines']);
    await user.click(screen.getByRole('button', { name: 'Tools actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move down' }));
    // The id this client cannot show is still in the saved list, in place.
    // The operation names the two items shown; the Station keeps the id this
    // client cannot show where it is.
    expect(saved).toEqual([
      {
        customizePinOp: {
          op: 'move',
          id: 'tools',
          place: 'after',
          over: 'engines',
        },
      },
    ]);
    expect(pinnedNames()).toEqual(['Engines', 'Tools']);
  });
});

describe('a pinned row’s menu, from the keyboard alone', () => {
  test('Move up reorders the pins, keeps focus on the row’s ⋯ and announces the move', async () => {
    const user = userEvent.setup();
    renderSidebar(['tools', 'engines']);
    // The pinned rows load after the place rows.
    const tools = await screen.findByRole('button', { name: 'Tools' });
    screen.getByRole('button', { name: 'Automations' }).focus();
    // Tab order: Tools, Tools ⋯, Engines, Engines ⋯.
    await user.tab();
    expect(document.activeElement).toBe(tools);
    await user.tab();
    await user.tab();
    await user.tab();
    const trigger = screen.getByRole('button', { name: 'Engines actions' });
    expect(document.activeElement).toBe(trigger);
    await user.keyboard('{Enter}');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    // Focus enters the menu on its first item, and the arrows rove it.
    expect(document.activeElement).toBe(
      screen.getByRole('menuitem', { name: 'Unpin from sidebar' }),
    );
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(
      screen.getByRole('menuitem', { name: 'Move up' }),
    );
    await user.keyboard('{Enter}');
    expect(saved).toEqual([
      {
        customizePinOp: {
          op: 'move',
          id: 'engines',
          place: 'before',
          over: 'tools',
        },
      },
    ]);
    expect(pinnedNames()).toEqual(['Engines', 'Tools']);
    expect(screen.queryByRole('menu')).toBeNull();
    // Still on the Engines row's ⋯, so the next press can move it again.
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Engines actions' }),
    );
    expect(announcement()).toBe('Engines moved to position 1 of 2');
  });

  test('Move down reorders the pins the other way', async () => {
    const user = userEvent.setup();
    renderSidebar(['tools', 'engines', 'providers']);
    await screen.findByRole('button', { name: 'Tools' });
    screen.getByRole('button', { name: 'Tools actions' }).focus();
    // Move up is disabled on the first row, so the arrows skip it.
    await user.keyboard('{Enter}{ArrowDown}{Enter}');
    expect(saved).toEqual([
      {
        customizePinOp: {
          op: 'move',
          id: 'tools',
          place: 'after',
          over: 'engines',
        },
      },
    ]);
    expect(pinnedNames()).toEqual(['Engines', 'Tools', 'Providers']);
    expect(announcement()).toBe('Tools moved to position 2 of 3');
  });

  test('the first row cannot move up and the last cannot move down', async () => {
    const user = userEvent.setup();
    renderSidebar(['tools', 'engines']);
    await screen.findByRole('button', { name: 'Tools' });
    await user.click(screen.getByRole('button', { name: 'Tools actions' }));
    expect(
      (screen.getByRole('menuitem', { name: 'Move up' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('menuitem', { name: 'Move down' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Engines actions' }));
    expect(
      (screen.getByRole('menuitem', { name: 'Move down' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test('the context-menu gesture opens the same menu, and Escape closes it back onto the row’s ⋯', async () => {
    const user = userEvent.setup();
    renderSidebar(['tools', 'engines']);
    const row = await screen.findByRole('button', { name: 'Engines' });
    fireEvent.contextMenu(row);
    const menu = screen.getByRole('menu', { name: 'Engines actions' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Unpin from sidebar', 'Move up', 'Move down']);
    expect(navigate).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Engines actions' }),
    );
    expect(saved).toEqual([]);
  });

  test('Unpin removes the row, saves the shorter list and moves focus to the row beside it', async () => {
    const user = userEvent.setup();
    renderSidebar(['tools', 'engines']);
    await screen.findByRole('button', { name: 'Tools' });
    screen.getByRole('button', { name: 'Tools actions' }).focus();
    await user.keyboard('{Enter}{Enter}');
    expect(saved).toEqual([{ customizePinOp: { op: 'unpin', id: 'tools' } }]);
    expect(pinnedNames()).toEqual(['Engines']);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Engines' }),
      ),
    );
    expect(announcement()).toBe('Tools unpinned');
  });

  test('unpinning the last row still announces it, and focus stays above the list', async () => {
    const user = userEvent.setup();
    renderSidebar(['tools']);
    await screen.findByRole('button', { name: 'Tools' });
    screen.getByRole('button', { name: 'Tools actions' }).focus();
    await user.keyboard('{Enter}{Enter}');
    expect(saved).toEqual([{ customizePinOp: { op: 'unpin', id: 'tools' } }]);
    await waitFor(() =>
      expect(document.querySelector('.sidebar__pinned')).toBeNull(),
    );
    // The list that made the announcement is gone; its words are not.
    expect(announcement()).toBe('Tools unpinned');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Automations' }),
      ),
    );
  });
});

describe('a pinned row’s menu is the floating shared menu', () => {
  test('carries a pushpin for Unpin and a chevron for each move, and opens from the ⋯ too', async () => {
    const user = userEvent.setup();
    const { container } = renderSidebar(['tools', 'engines']);
    await screen.findByRole('button', { name: 'Tools' });
    const trigger = screen.getByRole('button', { name: 'Tools actions' });
    await user.click(trigger);
    const menu = screen.getByRole('menu', { name: 'Tools actions' });
    expect(container.contains(menu)).toBe(false);
    expect(menu.closest('.anchored-menu__overlay')?.parentElement).toBe(
      document.body,
    );
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Unpin from sidebar',
      'Move up',
      'Move down',
    ]);
    for (const item of items)
      expect(item.querySelector('.row-menu__glyph svg')).not.toBeNull();
    expect(trigger.getAttribute('aria-controls')).toBe(menu.id);
  });
});

describe('exactly one sidebar row is current', () => {
  test('on a pinned item’s page, the pinned row is current and Customize is not', async () => {
    state.pathname = '/customize/providers';
    renderSidebar(['providers', 'tools']);
    await screen.findByRole('button', { name: 'Providers' });
    await screen.findByRole('button', { name: 'Customize' });
    expect(currentRows()).toEqual(['Providers']);
  });

  test.each([
    ['the landing', '/customize', ['providers']],
    ['an item that is not pinned', '/customize/engines', ['providers']],
  ])('Customize is current on %s', async (_name, pathname, pins) => {
    state.pathname = pathname;
    renderSidebar(pins);
    await screen.findByRole('button', { name: 'Providers' });
    await screen.findByRole('button', { name: 'Customize' });
    expect(currentRows()).toEqual(['Customize']);
  });
});

describe('when pins cannot be changed, every control in a pinned row says so and does nothing', () => {
  const REASON = "This Station can't save pins yet.";

  test('Unpin, Move up and Move down stay focusable, are aria-disabled with the reason, and do nothing', async () => {
    const user = userEvent.setup();
    renderSidebar(['providers', 'tools', 'engines'], 'account', true);
    await screen.findByRole('button', { name: 'Tools' });
    const quiet = announcement();
    await user.click(screen.getByRole('button', { name: 'Tools actions' }));
    const menu = screen.getByRole('menu', { name: 'Tools actions' });
    // One reason, above the items, and each item points at it.
    const note = within(menu).getByText(REASON);
    for (const name of ['Unpin from sidebar', 'Move up', 'Move down']) {
      const item = within(menu).getByRole('menuitem', { name });
      expect(item.getAttribute('aria-disabled'), name).toBe('true');
      expect((item as HTMLButtonElement).disabled, name).toBe(false);
      expect(item.getAttribute('aria-describedby'), name).toContain(note.id);
      item.focus();
      expect(document.activeElement, name).toBe(item);
      // Pressing does nothing: no write, no announcement, the menu stays,
      // focus stays on the item, the rows stay as they were.
      await user.click(item);
      await user.keyboard('{Enter}');
      expect(saved, name).toEqual([]);
      expect(announcement(), name).toBe(quiet);
      expect(
        screen.getByRole('menu', { name: 'Tools actions' }),
        name,
      ).toBeTruthy();
      expect(document.activeElement, name).toBe(item);
      expect(pinnedNames(), name).toEqual(['Providers', 'Tools', 'Engines']);
    }
  });

  test('a menu on a station that can save pins has no note and no unavailable item', async () => {
    const user = userEvent.setup();
    renderSidebar(['providers', 'tools']);
    await screen.findByRole('button', { name: 'Tools' });
    await user.click(screen.getByRole('button', { name: 'Tools actions' }));
    expect(screen.queryByText(REASON)).toBeNull();
    for (const item of screen.getAllByRole('menuitem'))
      expect(item.getAttribute('aria-disabled')).toBeNull();
  });
});

describe('a pin change is announced only once the Station confirms it', () => {
  test('Unpin says nothing while the write is pending, and says "unpinned" when it is confirmed', async () => {
    const user = userEvent.setup();
    writes.mode = 'hold';
    renderSidebar(['tools', 'engines']);
    await screen.findByRole('button', { name: 'Tools' });
    const quiet = announcement();
    screen.getByRole('button', { name: 'Tools actions' }).focus();
    await user.keyboard('{Enter}{Enter}');
    expect(saved).toHaveLength(1);
    expect(announcement()).toBe(quiet);
    act(() => writes.held.forEach((release) => release()));
    await waitFor(() => expect(announcement()).toBe('Tools unpinned'));
  });

  test('a write that fails leaves no “unpinned” or “moved” behind, and the rows are as they were', async () => {
    const user = userEvent.setup();
    writes.mode = 'fail';
    renderSidebar(['tools', 'engines']);
    await screen.findByRole('button', { name: 'Tools' });
    const quiet = announcement();
    await user.click(screen.getByRole('button', { name: 'Tools actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move down' }));
    await user.click(screen.getByRole('button', { name: 'Engines actions' }));
    await user.click(
      screen.getByRole('menuitem', { name: 'Unpin from sidebar' }),
    );
    expect(saved).toHaveLength(2);
    expect(announcement()).toBe(quiet);
    expect(pinnedNames()).toEqual(['Tools', 'Engines']);
  });
});

describe('the collapsed rail', () => {
  test('keeps each pinned row as an icon and draws no menu', () => {
    state.engines = [engineInError];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Account pins={['engines']}>
          <PinnedRows
            collapsed
            isMobile={false}
            navigate={navigate}
            activePath="/"
          />
        </Account>
      </QueryClientProvider>,
    );
    const row = screen.getByRole('button', {
      name: 'Engines, needs attention',
    });
    expect(row.getAttribute('title')).toBe('Engines, needs attention');
    expect(
      screen.queryByRole('button', { name: 'Engines actions' }),
    ).toBeNull();
    fireEvent.contextMenu(row);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
