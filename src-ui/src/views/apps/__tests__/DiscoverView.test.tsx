/**
 * @vitest-environment jsdom
 */

import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import kontour from '../../../../../examples/registry/kontour.json';
import type { RegistryItem } from '../../../components/registry/registryCatalogModel';
import exampleCatalog from './fixtures/example-catalog.json';

/**
 * Rows as `GET /api/registry/plugins` lists them for the repository's
 * example catalog: the fixture is the server's own listing (pinned by
 * `discover-catalog-fixture.test.ts`), with the catalog selection the source
 * manager adds.
 */
const catalogRows = (): RegistryItem[] =>
  (exampleCatalog as RegistryItem[]).map((row) => ({
    ...row,
    catalog: {
      sourceId: 'bundled',
      itemId: row.id,
      revision: 'a'.repeat(64),
      kind: 'plugins' as const,
    },
    catalogSourceName: 'Bundled examples',
    catalogFreshness: 'live' as const,
  }));

const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  installed: [] as unknown[],
  error: null as Error | null,
  loading: false,
  refetch: vi.fn(),
  libraryError: false,
  retryLibrary: vi.fn(),
  previewCalls: [] as string[],
  previewName: undefined as string | undefined,
  library: [] as Array<{
    name: string;
    version?: string;
    status?: 'rejected';
    retainedOnRemoval?: boolean;
    installationReadiness?: { state: 'pending' };
  }>,
  pluginCalls: [] as Array<Record<string, unknown>>,
  sourceActions: [] as unknown[],
  sources: [] as unknown[],
  /** An install answers with this refusal instead of success. */
  installError: null as Error | null,
  /** How one app's install answers, by id. */
  installs: {} as Record<string, () => Promise<unknown>>,
  /** The plugin list a fresh read answers with, and whether it can be read. */
  pluginRows: [] as Array<{ name: string }>,
  pluginsReadable: true,
  navigate: vi.fn(),
  showToast: vi.fn(),
  registryListeners: new Set<() => void>(),
  phone: false,
  /** Extra preview components, e.g. an Agent offered an engine (#6085). */
  previewAgents: [] as unknown[],
  registryAgentEngines: true as boolean | null,
  registryStatus: {
    state: 'ready',
    failedPluginNames: [] as string[],
    failure: undefined as string | undefined,
  },
  /** Enabled feature previews, as `/api/feature-previews` lists them. */
  previews: [] as Array<{ id: string; enabled: boolean }>,
  /** The host's `pluginPaneAppRemoval` flag. */
  appRemoval: true as boolean | null,
  /** `GET /api/me/layouts/from-plugin-pane/boards`, by plugin. */
  apps: {} as Record<
    string,
    {
      remove: Array<{ slug: string; name: string }>;
      keep: Array<{ slug: string; name: string }>;
    }
  >,
  appsQueried: [] as string[],
  /** Every call in order: the uninstall, then the apps' removal. */
  calls: [] as string[],
  removeAppsCalls: [] as unknown[],
  removeAppsFails: false,
}));

vi.mock('@kontourai/station-sdk', async () => ({
  StationHttpError: (
    await vi.importActual<typeof import('@kontourai/station-sdk/client')>(
      '@kontourai/station-sdk/client',
    )
  ).StationHttpError,
  // #5462: placing a just-installed app; the Plugin apps preview is off here.
  useAddPluginLayoutAppMutation: () => ({ mutateAsync: vi.fn() }),
  useAddPluginPaneAppMutation: () => ({ mutateAsync: vi.fn() }),
  useAddProjectLayoutFromPluginMutation: () => ({ mutateAsync: vi.fn() }),
  usePluginLayoutAppsCapability: () => ({ data: true }),
  usePluginPaneAppsCapability: () => ({ data: true }),
  useRegistryItemsQuery: () => ({
    data: state.loading ? undefined : state.error ? undefined : state.rows,
    error: state.error,
    isLoading: state.loading,
    dataUpdatedAt: 1,
    refetch: state.refetch,
  }),
  useInstalledRegistryItemsQuery: () => ({
    data: state.installed,
    isLoading: false,
    error: null,
    refetch: () => Promise.resolve(undefined),
  }),
  useInvalidateQuery: () => vi.fn(),
  usePluginRegistryPreviewMutation: () => ({
    isPending: false,
    variables: undefined,
    reset: vi.fn(),
    mutate: (id: string, callbacks: { onSuccess: (data: unknown) => void }) => {
      state.previewCalls.push(id);
      callbacks.onSuccess({
        valid: true,
        manifest: {
          name: state.previewName ?? id,
          displayName: 'Knowledge Docs',
          version: '1.0.0',
        },
        components: [
          { type: 'layout', id: 'knowledge-docs' },
          ...state.previewAgents,
        ],
        conflicts: [],
        contentDigest: 'sha256:digest',
        registryTrustRevision: 'trust-1',
        permissions: {
          required: ['navigation.dock'],
          autoGranted: ['navigation.dock'],
          pendingConsent: [],
        },
        dependencies: [],
      });
    },
  }),
  usePluginRegistryInstallMutation: () => ({
    isPending: false,
    variables: undefined,
    mutate(
      variables: Record<string, unknown>,
      callbacks: {
        onSuccess: (result: unknown) => void;
        onError: (error: Error) => void;
      },
    ) {
      void this.mutateAsync(variables).then(
        callbacks.onSuccess,
        callbacks.onError,
      );
    },
    mutateAsync: async (variables: Record<string, unknown>) => {
      state.pluginCalls.push(variables);
      state.calls.push(`plugin:${String(variables.action)}`);
      if (state.installError) throw state.installError;
      const own = state.installs[String(variables.id)];
      if (own) return own();
      // The server after a removal: the app is no longer installed.
      if (variables.action === 'uninstall') {
        state.library = state.library.filter(
          (row) => row.name !== variables.id,
        );
        state.installed = state.installed.filter(
          (row) => (row as { id: string }).id !== variables.id,
        );
        state.rows = state.rows.map((row) =>
          (row as RegistryItem).id === variables.id
            ? { ...(row as RegistryItem), installed: false }
            : row,
        );
      }
      return { success: true };
    },
  }),
  useFeaturePreviewsQuery: () => ({ data: state.previews, isLoading: false }),
  usePluginPaneAppRemovalCapability: (enabled: boolean) => ({
    isPending: false,
    data: enabled ? state.appRemoval : undefined,
  }),
  usePluginPaneAppBoardsQuery: (
    plugin: string,
    config: { enabled?: boolean },
  ) => {
    if (!config.enabled) return { isPending: true, isError: false };
    state.appsQueried.push(plugin);
    return {
      isPending: false,
      isError: false,
      data: { plugin, ...(state.apps[plugin] ?? { remove: [], keep: [] }) },
      refetch: vi.fn(),
    };
  },
  useRemovePluginPaneAppsMutation: () => ({
    mutate: (
      input: unknown,
      callbacks?: { onError?: (error: Error) => void },
    ) => {
      state.removeAppsCalls.push(input);
      state.calls.push('apps:remove');
      if (state.removeAppsFails)
        callbacks?.onError?.(new Error('Could not remove'));
    },
  }),
  useRegistryAgentActionMutation: () => ({ isPending: false, mutate: vi.fn() }),
  // #6085: the direct-install flag is on; Discover must ask for its own.
  usePluginAgentEnginesCapability: () => ({ data: true }),
  usePluginRegistryAgentEnginesCapability: () => ({
    data: state.registryAgentEngines,
  }),
  useEngineConnectionsQuery: () => ({
    data: [
      {
        id: 'claude',
        name: 'Claude Code',
        kind: 'agent',
        type: 'claude',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { engineId: 'claude' },
      },
      {
        id: 'codex',
        name: 'Codex',
        kind: 'agent',
        type: 'codex',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { engineId: 'codex' },
      },
    ],
  }),
  useReloadPluginsMutation: () => ({ mutateAsync: async () => undefined }),
  usePluginsQuery: () => ({
    data: state.libraryError ? undefined : state.library,
    isError: state.libraryError,
    refetch: state.libraryError
      ? state.retryLibrary
      : () =>
          Promise.resolve(
            state.pluginsReadable
              ? { isError: false, data: state.pluginRows }
              : { isError: true, data: undefined },
          ),
  }),
  useRegistrySourcesQuery: () => ({
    data: state.sources,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useRegistrySourceActionMutation: () => ({
    mutate: (variables: unknown) => state.sourceActions.push(variables),
    reset: vi.fn(),
    isPending: false,
    error: null,
  }),
}));

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'local-station' },
    captureSelectionIntent: () => 0,
  }),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ isCurrent: () => true }),
  useApiBase: () => ({ apiBase: 'http://127.0.0.1:3141' }),
}));
vi.mock('../../../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: state.showToast }),
  // For a change that ends after its page was left.
  toastStore: { show: vi.fn() },
}));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isTauri: false }),
}));
vi.mock('../../../core/PluginRegistry', () => ({
  pluginRegistry: {
    subscribe: (listener: () => void) => {
      state.registryListeners.add(listener);
      return () => state.registryListeners.delete(listener);
    },
    getLoadStatus: () => state.registryStatus,
    reload: vi.fn(async () => undefined),
  },
}));
vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => state.phone,
}));
vi.mock('../../../core/PermissionManager', () => ({
  usePermissions: () => ({
    requestConsent: vi.fn(async () => true),
    requestInstallConsent: vi.fn(async () => true),
  }),
}));

import { DiscoverView } from '../DiscoverView';

afterEach(() => {
  state.rows = catalogRows();
  state.installed = [];
  state.library = [];
  state.libraryError = false;
  state.retryLibrary.mockReset();
  state.previewName = undefined;
  state.installError = null;
  state.installs = {};
  state.error = null;
  state.loading = false;
  state.refetch.mockReset();
  state.previewCalls.length = 0;
  state.pluginCalls.length = 0;
  state.sourceActions.length = 0;
  state.sources = [];
  state.navigate.mockReset();
  state.phone = false;
  state.previewAgents = [];
  state.registryAgentEngines = true;
  state.showToast.mockReset();
  state.registryStatus = {
    state: 'ready',
    failedPluginNames: [],
    failure: undefined,
  };
  state.previews = [];
  state.appRemoval = true;
  state.apps = {};
  state.appsQueried.length = 0;
  state.calls.length = 0;
  state.removeAppsCalls.length = 0;
  state.removeAppsFails = false;
});
state.rows = catalogRows();

const cardNames = () =>
  screen
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);

const facetGroup = (name: string) => screen.getByRole('group', { name });

/** The group offers exactly these facets, named as a screen reader says them. */
function expectFacets(group: string, names: string[]) {
  const buttons = within(facetGroup(group)).getAllByRole('button');
  expect(buttons).toHaveLength(names.length);
  names.forEach((name, index) =>
    expect(within(facetGroup(group)).getByRole('button', { name })).toBe(
      buttons[index],
    ),
  );
}

describe('Apps › Discover', () => {
  test('mixed sources offer examples on demand and a source of examples stays browsable', () => {
    const examples = catalogRows().map((entry) => ({
      ...entry,
      tags: ['example'],
    }));
    state.rows = [
      ...examples,
      { id: 'digest', displayName: 'Team digest', tags: ['reports'] },
    ];
    state.sources = [
      {
        id: 'bundled',
        displayName: 'Tutorials',
        kind: 'plugins',
        origin: 'user',
        adapter: 'directory',
        enabled: true,
        status: 'ready',
      },
    ];
    render(<DiscoverView />);
    const toggle = screen.getByRole('checkbox', { name: 'Show examples' });
    const search = screen.getByRole('searchbox');
    expect(screen.getByText('Team digest')).toBeTruthy();
    expect(screen.queryByText('Works with')).toBeNull();
    fireEvent.change(search, { target: { value: 'Knowledge Docs Starter' } });
    expect(screen.queryByText('Knowledge Docs Starter')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('Knowledge Docs Starter')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Knowledge [0-9]/ }));
    fireEvent.click(toggle);
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByText('Team digest')).toBeTruthy();
    const tutorials = screen.getByRole('button', {
      name: 'Tutorials',
      pressed: false,
    });
    const all = screen.getByRole('button', {
      name: 'All sources',
      pressed: true,
    });
    fireEvent.click(tutorials);
    expect(tutorials.getAttribute('aria-pressed')).toBe('true');
    expect(all.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText('Show examples')).toBeNull();
    expect(screen.getByText('Knowledge Docs Starter')).toBeTruthy();
    expect(screen.queryByText('Team digest')).toBeNull();
    fireEvent.click(all);
    expect(all.getAttribute('aria-pressed')).toBe('true');
    expect(cardNames()).toEqual(['Team digest']);
  });

  test('the folded phone menu names the active source and restores its selection', () => {
    state.phone = true;
    state.sources = [
      {
        id: 'bundled',
        displayName: 'Bundled examples',
        kind: 'plugins',
        origin: 'station',
        adapter: 'manifest',
        enabled: true,
        status: 'ready',
      },
      {
        id: 'other',
        displayName: 'Other',
        kind: 'plugins',
        origin: 'user',
        adapter: 'directory',
        enabled: false,
        status: 'ready',
      },
    ];
    render(<DiscoverView />);
    const more = screen.getByRole('button', { name: 'More filters' });
    fireEvent.click(more);
    expect(
      screen.getByRole('button', { name: 'Other (disabled)' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bundled examples' }));
    const sheet = screen.getByRole('dialog', { name: 'More filters' });
    fireEvent.click(
      within(sheet).getByRole('button', {
        name: `Show ${catalogRows().length} apps`,
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByRole('button', {
        name: 'More filters · Bundled examples',
        expanded: false,
      }),
    ).toBe(more);
    fireEvent.click(more);
    expect(
      screen.getByRole('button', { name: 'Bundled examples', pressed: true }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'All sources' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close filters' }));
    expect(screen.getByRole('button', { name: 'More filters' })).toBe(more);
  });

  test('a publisher walkthrough explains setup before any package review or install', () => {
    state.rows = [
      ...catalogRows(),
      {
        id: 'catalog.selection',
        displayName: 'Team digest',
        catalogSourceName: 'Team catalog',
        showcase: {
          cover: 'broken',
          alt: 'A report grouped by owner',
          steps: [
            { title: 'Gather', detail: 'Choose a Project.' },
            { title: 'Share', detail: 'Review each handoff.' },
          ],
          setup: 'Connect a calendar.',
        },
      },
    ];
    render(<DiscoverView />);
    expect(cardNames()[0]).toBe('Team digest');
    fireEvent.error(screen.getByAltText('A report grouped by owner'));
    const open = screen.getByRole('button', {
      name: 'How it works for Team digest',
    });
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog', { name: 'Team digest' });
    expect(within(dialog).getByText('Review each handoff.')).toBeTruthy();
    expect(within(dialog).getByText('Connect a calendar.')).toBeTruthy();
    expect(within(dialog).queryByRole('img')).toBeNull();
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Close walkthrough' }),
    );
    expect(state.previewCalls).toEqual([]);
    fireEvent.click(open);
    fireEvent.click(
      screen.getByRole('button', { name: 'Review installation' }),
    );
    expect(state.previewCalls).toEqual(['catalog.selection']);
    expect(state.pluginCalls).toEqual([]);
    expect(
      screen.getByRole('dialog', { name: 'Install preview' }),
    ).toBeTruthy();
  });

  test('offers only the facets the example manifests declare, with their counts', () => {
    render(<DiscoverView />);

    // Each facet's name keeps its label and its count apart.
    expectFacets('Works with', [
      'Everything',
      'Chats and agents 7 apps',
      'Knowledge 2 apps',
    ]);
    expectFacets('Opens as', [
      'Anywhere',
      'Its own screen 7 apps',
      'A view in a project 10 apps',
      'A pane 1 app',
    ]);
  });

  test('a facet shows only the apps whose facts declare it; the rest appear under Everything', () => {
    render(<DiscoverView />);
    expect(cardNames()).toContain('Smart Routing');

    fireEvent.click(
      within(facetGroup('Works with')).getByRole('button', {
        name: /Knowledge/,
      }),
    );
    expect(cardNames()).toEqual([
      'Knowledge Docs Starter',
      'Enterprise Layout',
    ]);

    fireEvent.click(
      within(facetGroup('Works with')).getByRole('button', {
        name: 'Everything',
      }),
    );
    fireEvent.click(
      within(facetGroup('Opens as')).getByRole('button', { name: /A pane/ }),
    );
    expect(cardNames()).toEqual(['Session Activity Pane']);
  });

  test('a card says what the app is for, its screens, what it brings and needs, and where its code runs', () => {
    render(<DiscoverView />);
    const knowledge = screen
      .getByRole('heading', { name: 'Knowledge Docs Starter' })
      .closest('li')!;
    expect(within(knowledge).getByText('Library · Ask · Sources')).toBeTruthy();
    expect(
      within(knowledge).getByText(
        '1 agent · 1 prompt · 1 knowledge collection',
      ),
    ).toBeTruthy();
    expect(
      within(knowledge).getByText("Runs in Station's window"),
    ).toBeTruthy();
    expect(within(knowledge).queryByText(/Sandboxed/)).toBeNull();

    const pane = screen
      .getByRole('heading', { name: 'Session Activity Pane' })
      .closest('li')!;
    expect(within(pane).getByText('a view in a project, a pane')).toBeTruthy();
    expect(
      within(pane).getByText('station-sessions-mcp tool server'),
    ).toBeTruthy();
    expect(within(pane).getByText('Sandboxed')).toBeTruthy();
    expect(within(pane).queryByText("Runs in Station's window")).toBeNull();
  });

  test('says honestly what is not an app and what Station could not read', () => {
    state.rows = [
      ...catalogRows(),
      {
        id: 'remote-app',
        displayName: 'Remote app',
        installed: false,
        catalogSourceName: 'Team catalog',
      },
    ];
    render(<DiscoverView />);
    const routing = screen
      .getByRole('heading', { name: 'Smart Routing' })
      .closest('li')!;
    expect(
      within(routing).getByText(
        'No screen of its own: it adds skills, agents or providers.',
      ),
    ).toBeTruthy();
    const remote = screen
      .getByRole('heading', { name: 'Remote app' })
      .closest('li')!;
    expect(
      within(remote).getByText('What it includes is shown when you review it.'),
    ).toBeTruthy();

    fireEvent.click(
      within(facetGroup('Opens as')).getByRole('button', {
        name: /Its own screen/,
      }),
    );
    expect(cardNames()).not.toContain('Remote app');
    expect(cardNames()).not.toContain('Smart Routing');
  });

  describe('an app installed outside this listing', () => {
    beforeEach(() => {
      const drops = kontour.plugins.find((entry) => entry.id === 'drops')!;
      state.rows = [
        {
          ...drops,
          id: 'catalog.selection',
          installed: false,
          catalog: {
            sourceId: 'kontour',
            itemId: drops.id,
            kind: 'plugins',
            revision: 'b'.repeat(64),
          },
        },
      ];
      state.library = [
        { name: 'drops', version: '0.2.0', retainedOnRemoval: true },
      ];
      state.previewName = 'drops';
    });

    test('a failed Library check explains why review is unavailable and retries the read', () => {
      state.libraryError = true;
      const view = render(<DiscoverView />);
      expect(screen.getByText(/Couldn’t check the apps/)).toBeTruthy();
      const review = screen.getByRole('button', { name: 'Review Drops' });
      expect(review.textContent).toBe('Unavailable');
      fireEvent.click(review);
      expect(state.previewCalls).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(state.retryLibrary).toHaveBeenCalledOnce();
      state.libraryError = false;
      view.rerender(<DiscoverView />);
      expect(screen.getByText('In library')).toBeTruthy();
      expect(review.textContent).toBe('Review');
    });

    test('the real Drops listing links to the local copy without claiming ownership or removing it by catalog ID', () => {
      render(<DiscoverView />);
      expect(screen.getByText('In library')).toBeTruthy();
      expect(screen.getByText(/drops v0.2.0/)).toBeTruthy();
      expect(screen.queryByText('Added')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Remove Drops' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Manage drops' }));
      expect(state.navigate).toHaveBeenCalledWith('/apps/library/drops');
      fireEvent.click(
        screen.getByRole('button', { name: 'How it works for Drops' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Manage app' }));
      expect(state.navigate).toHaveBeenCalledTimes(2);
      expect(state.previewCalls).toEqual([]);
      expect(state.pluginCalls).toEqual([]);
    });

    test('checks the resolved manifest, confirms removal separately, and requires a fresh install decision', async () => {
      state.library = [
        { name: 'actual-app', version: '0.1.0', retainedOnRemoval: true },
      ];
      state.previewName = 'actual-app';
      render(<DiscoverView />);
      const review = () =>
        fireEvent.click(screen.getByRole('button', { name: 'Review Drops' }));
      const removal = () =>
        fireEvent.click(screen.getByRole('button', { name: 'Review removal' }));
      review();
      expect(screen.getByText(/actual-app v0.1.0/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
      removal();
      expect(screen.getByText(/Remove “actual-app”.*stored data/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(state.pluginCalls).toEqual([]);
      review();
      removal();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
      });
      expect(state.pluginCalls).toEqual([
        { id: 'actual-app', action: 'uninstall' },
      ]);
      expect(screen.getByText(/Review Drops again/)).toBeTruthy();
      review();
      expect(state.previewCalls).toEqual(Array(3).fill('catalog.selection'));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Install' }));
      });
      expect(state.pluginCalls[1]).toMatchObject({
        id: 'catalog.selection',
        action: 'install',
        consent: { contentDigest: 'sha256:digest' },
      });
    });

    test('a lost removal reply checks the installed app without repeating the removal', async () => {
      state.installError = new StationHttpError(504, 'Lost reply');
      state.pluginRows = [];
      render(<DiscoverView />);
      fireEvent.click(screen.getByRole('button', { name: 'Review Drops' }));
      fireEvent.click(screen.getByRole('button', { name: 'Review removal' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
      await screen.findByText(/Review Drops again/);
      expect(state.pluginCalls).toEqual([{ id: 'drops', action: 'uninstall' }]);
      expect(state.removeAppsCalls).toEqual([]);
    });

    test('a failed removal keeps the existing copy manageable and never starts a replacement', async () => {
      state.installError = new StationHttpError(409, 'Removal refused', {
        persisted: false,
      });
      render(<DiscoverView />);
      fireEvent.click(screen.getByRole('button', { name: 'Review Drops' }));
      fireEvent.click(screen.getByRole('button', { name: 'Review removal' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
      expect(
        await screen.findByText('Not removed: Removal refused.'),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Manage drops' })).toBeTruthy();
      expect(state.pluginCalls).toEqual([{ id: 'drops', action: 'uninstall' }]);
    });

    test('the installed listing takes precedence over an unrelated Library name match', () => {
      state.installed = [
        {
          id: 'catalog.selection',
          installed: true,
          installedPluginName: 'actual-plugin',
        },
      ];
      render(<DiscoverView />);
      expect(screen.getByText('Added')).toBeTruthy();
      expect(screen.queryByText('In library')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Manage Drops' }));
      expect(state.navigate).toHaveBeenCalledWith(
        '/apps/library/actual-plugin',
      );
      expect(state.pluginCalls).toEqual([]);
    });

    test('a catalog ID matching another plugin cannot block a different manifest or target that plugin for removal', () => {
      state.previewName = 'other-app';
      render(<DiscoverView />);
      fireEvent.click(screen.getByRole('button', { name: 'Review Drops' }));
      expect(
        screen.getByRole('dialog', { name: 'Install preview' }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Review removal' }),
      ).toBeNull();
      expect(state.pluginCalls).toEqual([]);
    });

    test.each([
      { status: 'rejected' as const },
      { installationReadiness: { state: 'pending' as const } },
    ])(
      'routes an unhealthy installation to Library for recovery (%o)',
      (row) => {
        state.library = [{ name: 'drops', ...row }];
        render(<DiscoverView />);
        fireEvent.click(screen.getByRole('button', { name: 'Review Drops' }));
        expect(
          screen.queryByRole('button', { name: 'Review removal' }),
        ).toBeNull();
        fireEvent.click(
          screen.getByRole('button', { name: 'Open in library' }),
        );
        expect(state.navigate).toHaveBeenCalledWith('/apps/library/drops');
        expect(state.pluginCalls).toEqual([]);
      },
    );
  });

  test('Added means installed: an installed app is managed in Library and can be removed', () => {
    state.installed = [{ id: 'knowledge-docs-starter', installed: true }];
    state.rows = catalogRows().map((row) =>
      row.id === 'knowledge-docs-starter'
        ? {
            ...row,
            installed: true,
            installedPluginName: 'knowledge-docs-starter',
          }
        : row,
    );
    render(<DiscoverView />);
    const added = screen
      .getAllByText('Added')
      .map((badge) => badge.closest('li')?.querySelector('h3')?.textContent);
    expect(added).toEqual(['Knowledge Docs Starter']);
    // Being added does not hide where its screen code runs.
    const card = screen
      .getByRole('heading', { name: 'Knowledge Docs Starter' })
      .closest('li')!;
    expect(within(card).getByText("Runs in Station's window")).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: 'Manage Knowledge Docs Starter' }),
    );
    expect(state.navigate).toHaveBeenCalledWith(
      '/apps/library/knowledge-docs-starter',
    );
  });

  test("Remove asks Library's question first: Cancel removes nothing, Remove removes once and the card offers Review", async () => {
    state.installed = [{ id: 'knowledge-docs-starter', installed: true }];
    state.rows = catalogRows().map((row) =>
      row.id === 'knowledge-docs-starter'
        ? {
            ...row,
            installed: true,
            installedPluginName: 'knowledge-docs-starter',
          }
        : row,
    );
    render(<DiscoverView />);
    const remove = screen.getByRole('button', {
      name: 'Remove Knowledge Docs Starter',
    });

    remove.focus();
    fireEvent.click(remove);
    let dialog = screen.getByRole('dialog', { name: 'Remove plugin' });
    expect(dialog.textContent).toContain(
      'Remove “Knowledge Docs Starter” from Station? This cannot be undone.',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Remove plugin' })).toBeNull();
    expect(state.pluginCalls).toEqual([]);

    fireEvent.click(remove);
    dialog = screen.getByRole('dialog', { name: 'Remove plugin' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    });
    expect(state.pluginCalls).toEqual([
      { id: 'knowledge-docs-starter', action: 'uninstall' },
    ]);
    const review = screen.getByRole('button', {
      name: 'Review Knowledge Docs Starter',
    });
    expect(document.activeElement).toBe(review);
    expect(
      screen.queryByRole('button', { name: 'Remove Knowledge Docs Starter' }),
    ).toBeNull();
  });

  describe('the apps Add to my apps made from it (#6086)', () => {
    const installKnowledgeDocs = () => {
      state.installed = [{ id: 'knowledge-docs-starter', installed: true }];
      state.rows = catalogRows().map((row) =>
        row.id === 'knowledge-docs-starter'
          ? {
              ...row,
              installed: true,
              installedPluginName: 'knowledge-docs-starter',
            }
          : row,
      );
      state.apps['knowledge-docs-starter'] = {
        remove: [
          { slug: 'docs', name: 'Docs' },
          { slug: 'docs-2', name: 'Glossary' },
        ],
        keep: [{ slug: 'docs-3', name: 'My notes' }],
      };
    };
    const openRemove = () => {
      render(<DiscoverView />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Remove Knowledge Docs Starter' }),
      );
      return screen.getByRole('dialog', { name: 'Remove plugin' });
    };

    test('the question names the apps it removes and the changed ones it keeps; Remove takes them after the plugin', async () => {
      state.previews = [{ id: 'pane-apps', enabled: true }];
      installKnowledgeDocs();
      const dialog = openRemove();
      expect(state.appsQueried).toContain('knowledge-docs-starter');
      expect(within(dialog).getByTestId('remove-plugin-apps').textContent).toBe(
        'Also removes Docs and Glossary from your apps.',
      );
      expect(within(dialog).getByTestId('remove-plugin-kept').textContent).toBe(
        'You changed My notes, so it stays in your apps and shows as unavailable.',
      );
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
      });
      expect(state.calls).toEqual(['plugin:uninstall', 'apps:remove']);
      expect(state.removeAppsCalls).toEqual([
        { plugin: 'knowledge-docs-starter', slugs: ['docs', 'docs-2'] },
      ]);
    });

    test('Cancel removes neither the plugin nor its apps', () => {
      state.previews = [{ id: 'pane-apps', enabled: true }];
      installKnowledgeDocs();
      const dialog = openRemove();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(state.calls).toEqual([]);
    });

    test('says so when the plugin went and its apps could not', async () => {
      state.previews = [{ id: 'pane-apps', enabled: true }];
      state.removeAppsFails = true;
      installKnowledgeDocs();
      const dialog = openRemove();
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
      });
      expect(
        screen.getByText(
          'Removed Knowledge Docs Starter. Its apps are still in your sidebar.',
        ),
      ).toBeTruthy();
    });

    test.each([
      ['the Plugin apps preview is off', [], true],
      [
        'the host cannot remove apps',
        [{ id: 'pane-apps', enabled: true }],
        false,
      ],
    ])(
      'with %s, the question names no apps and Remove takes only the plugin',
      async (_label, previews, appRemoval) => {
        state.previews = previews;
        state.appRemoval = appRemoval;
        installKnowledgeDocs();
        const dialog = openRemove();
        expect(within(dialog).queryByTestId('remove-plugin-apps')).toBeNull();
        expect(within(dialog).queryByTestId('remove-plugin-kept')).toBeNull();
        expect(state.appsQueried).toEqual([]);
        await act(async () => {
          fireEvent.click(
            within(dialog).getByRole('button', { name: 'Remove' }),
          );
        });
        expect(state.calls).toEqual(['plugin:uninstall']);
      },
    );
  });

  test('Review installs through the preview with the decision attached, then points at Library', async () => {
    render(<DiscoverView />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Review Knowledge Docs Starter' }),
    );
    expect(state.previewCalls).toEqual(['knowledge-docs-starter']);
    expect(state.pluginCalls).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(state.pluginCalls).toHaveLength(1));
    expect(state.pluginCalls).toEqual([
      expect.objectContaining({
        id: 'knowledge-docs-starter',
        action: 'install',
        consent: expect.objectContaining({
          contentDigest: 'sha256:digest',
          permissions: ['navigation.dock'],
        }),
      }),
    ]);
  });

  test('Review shows the Engine row for a contributed Agent and installs on the engine picked', async () => {
    state.previewAgents = [
      { type: 'agent', id: 'drops', engine: { defaultConnectionId: 'claude' } },
    ];
    render(<DiscoverView />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Review Knowledge Docs Starter' }),
    );
    const engine = screen.getByRole('combobox', {
      name: 'Engine',
    }) as HTMLSelectElement;
    expect(engine.value).toBe('claude');
    fireEvent.change(engine, { target: { value: 'codex' } });
    fireEvent.click(screen.getByRole('button', { name: /^Install$/ }));
    await waitFor(() => expect(state.pluginCalls).toHaveLength(1));
    expect(state.pluginCalls).toEqual([
      expect.objectContaining({
        id: 'knowledge-docs-starter',
        action: 'install',
        agentEngines: { drops: 'codex' },
      }),
    ]);
  });

  test('a host whose registry install ignores the engine shows no Engine row and is sent none', async () => {
    state.previewAgents = [
      { type: 'agent', id: 'drops', engine: { defaultConnectionId: 'claude' } },
    ];
    state.registryAgentEngines = false;
    render(<DiscoverView />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Review Knowledge Docs Starter' }),
    );
    expect(screen.queryByRole('combobox', { name: 'Engine' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Install$/ }));
    await waitFor(() => expect(state.pluginCalls).toHaveLength(1));
    expect(state.pluginCalls).toHaveLength(1);
    expect(state.pluginCalls[0]).not.toHaveProperty('agentEngines');
  });

  describe('an install whose answer never came', () => {
    beforeEach(() => {
      state.installError = new StationHttpError(504, 'Gateway Timeout');
    });
    afterEach(() => {
      state.installError = null;
      state.pluginRows = [];
      state.pluginsReadable = true;
    });
    const install = () => {
      render(<DiscoverView />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Review Knowledge Docs Starter' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    };

    test('is read against the installed list, and an app found there is installed, not failed', async () => {
      state.pluginRows = [{ name: 'knowledge-docs-starter' }];
      install();
      await waitFor(() =>
        expect(state.showToast).toHaveBeenCalledWith(
          'Installed Knowledge Docs',
          undefined,
          undefined,
          expect.anything(),
          'success',
        ),
      );
      expect(state.pluginCalls).toHaveLength(1);
      expect(screen.queryByText("Couldn't confirm")).toBeNull();
      expect(screen.queryByText(/failed/i)).toBeNull();
    });

    test('that cannot be read goes on by itself, offers no second install, and ends once the list answers', async () => {
      state.pluginsReadable = false;
      install();
      expect(
        await screen.findByText(/^No answer yet/, undefined, {
          timeout: 6000,
        }),
      ).toBeTruthy();
      expect(screen.queryByText(/^Not installed/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Check' })).toBeNull();
      expect(state.pluginCalls).toHaveLength(1);

      state.pluginsReadable = true;
      state.pluginRows = [{ name: 'knowledge-docs-starter' }];
      await waitFor(
        () =>
          expect(state.showToast).toHaveBeenCalledWith(
            'Installed Knowledge Docs',
            undefined,
            undefined,
            expect.anything(),
            'success',
          ),
        { timeout: 6000 },
      );
      expect(state.pluginCalls).toHaveLength(1);
    }, 15000);
  });

  describe('two apps are installed side by side', () => {
    const FIRST = 'Knowledge Docs Starter';
    const SECOND = 'Coding Starter';
    const card = (name: string) =>
      screen.getByRole('heading', { name }).closest('li')!;
    const review = (name: string) =>
      screen.getByRole('button', { name: `Review ${name}` });
    const idOf = (name: string) =>
      (state.rows as RegistryItem[]).find((row) => row.displayName === name)!
        .id;
    const install = (name: string) => {
      fireEvent.click(review(name));
      fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    };
    const refusal = () =>
      Promise.reject(
        new StationHttpError(409, 'Another device changed it', {
          persisted: false,
        }),
      );
    const usable = (name: string) =>
      expect((review(name) as HTMLButtonElement).disabled, name).toBe(false);
    afterEach(() => {
      state.pluginRows = [];
      state.pluginsReadable = true;
    });

    test('refused: it says why at once, and both can be reviewed again', async () => {
      state.installs[idOf(FIRST)] = refusal;
      render(<DiscoverView />);
      install(FIRST);
      await waitFor(() =>
        expect(card(FIRST).textContent).toContain(
          'Not installed: Another device changed it.',
        ),
      );
      usable(FIRST);
      usable(SECOND);
      expect(state.pluginCalls).toHaveLength(1);
    });

    test('lost: only that one says so, and the other installs meanwhile', async () => {
      state.pluginsReadable = false;
      state.installs[idOf(FIRST)] = () =>
        Promise.reject(new TypeError('Failed to fetch'));
      render(<DiscoverView />);
      install(FIRST);
      await waitFor(
        () => expect(card(FIRST).textContent).toContain('No answer yet'),
        { timeout: 6000 },
      );
      expect((review(FIRST) as HTMLButtonElement).disabled).toBe(true);
      usable(SECOND);
      install(SECOND);
      await waitFor(() => expect(state.showToast).toHaveBeenCalled());
      expect(state.pluginCalls.map((call) => call.id)).toEqual([
        idOf(FIRST),
        idOf(SECOND),
      ]);
      expect(card(FIRST).textContent).toContain('No answer yet');
      expect(card(SECOND).textContent).not.toContain('No answer yet');
    }, 15000);

    test('slow: it is still installing while the other is refused, and then done', async () => {
      let answer = (_result: unknown) => {};
      state.installs[idOf(FIRST)] = () =>
        new Promise((resolve) => {
          answer = resolve;
        });
      state.installs[idOf(SECOND)] = refusal;
      render(<DiscoverView />);
      install(FIRST);
      usable(SECOND);
      await waitFor(
        () => expect(card(FIRST).textContent).toContain('Still installing…'),
        { timeout: 6000 },
      );
      install(SECOND);
      await waitFor(() =>
        expect(card(SECOND).textContent).toContain('Not installed:'),
      );
      expect(card(FIRST).textContent).toContain('Still installing…');
      expect(card(FIRST).textContent).not.toContain('No answer');
      expect(state.showToast).not.toHaveBeenCalled();
      await act(async () => answer({ success: true }));
      await waitFor(() => expect(state.showToast).toHaveBeenCalledOnce());
      expect(card(FIRST).textContent).not.toContain('installing');
      // What the other one said stays.
      expect(card(SECOND).textContent).toContain('Not installed:');
    }, 15000);
  });

  describe('the install chip sits on its own card', () => {
    afterEach(() => {
      state.installError = null;
      state.pluginRows = [];
      state.pluginsReadable = true;
    });
    const review = () => {
      render(<DiscoverView />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Review Knowledge Docs Starter' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    };

    test('a timed-out install says so inside that app’s card and nowhere else', async () => {
      state.installError = new StationHttpError(504, 'Gateway Timeout');
      state.pluginsReadable = false;
      review();
      const chip = await screen.findByText(/^No answer yet/, undefined, {
        timeout: 6000,
      });
      const card = chip.closest('li.discover__card')!;
      expect(card.querySelector('h3')?.textContent).toBe(
        'Knowledge Docs Starter',
      );
      expect(card.querySelector('.discover__card-footer')?.contains(chip)).toBe(
        true,
      );
      expect(screen.getAllByText(/^No answer yet/)).toHaveLength(1);
      expect(document.querySelector('.discover__notice')).toBeNull();
      state.pluginsReadable = true;
      state.pluginRows = [{ name: 'knowledge-docs-starter' }];
      await waitFor(() => expect(state.showToast).toHaveBeenCalled(), {
        timeout: 6000,
      });
    }, 15000);

    test('a refusal Station marked reads Not installed once, with the reason and no second copy', async () => {
      state.installError = new StationHttpError(409, 'Blocked by policy', {
        persisted: false,
      });
      review();
      const says = await screen.findByText('Not installed: Blocked by policy.');
      expect(document.querySelector('.discover__notice')).toBeNull();
      expect(says.closest('li')?.querySelector('h3')?.textContent).toBe(
        'Knowledge Docs Starter',
      );
    });
  });

  test('facet counts follow the search and the other facet, and a chosen value stays to be cleared', () => {
    render(<DiscoverView />);
    fireEvent.change(screen.getByLabelText('Search apps'), {
      target: { value: 'knowledge docs' },
    });
    expectFacets('Opens as', [
      'Anywhere',
      'Its own screen 1 app',
      'A view in a project 1 app',
    ]);

    fireEvent.change(screen.getByLabelText('Search apps'), {
      target: { value: '' },
    });
    fireEvent.click(
      within(facetGroup('Opens as')).getByRole('button', { name: /A pane/ }),
    );
    fireEvent.change(screen.getByLabelText('Search apps'), {
      target: { value: 'knowledge docs' },
    });
    expect(
      within(facetGroup('Opens as')).getByRole('button', {
        name: 'A pane 0 apps',
      }),
    ).toBeTruthy();
    fireEvent.click(
      within(facetGroup('Opens as')).getByRole('button', { name: 'Anywhere' }),
    );
    expect(cardNames()).toEqual(['Knowledge Docs Starter']);
  });

  test('pressing a chosen facet value again clears it, even when the search leaves it at zero', () => {
    render(<DiscoverView />);
    const pane = () =>
      within(facetGroup('Opens as')).getByRole('button', { name: /A pane/ });
    fireEvent.click(pane());
    expect(pane().getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByLabelText('Search apps'), {
      target: { value: 'knowledge docs' },
    });
    expect(pane().textContent).toContain('0');
    fireEvent.click(pane());
    expect(
      within(facetGroup('Opens as'))
        .getByRole('button', { name: 'Anywhere' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(cardNames()).toEqual(['Knowledge Docs Starter']);
  });

  test('search matches the source and version the card shows', () => {
    state.rows = catalogRows().map((row) =>
      row.id === 'fieldwork-review'
        ? { ...row, catalogSourceName: 'Field team catalog' }
        : row,
    );
    render(<DiscoverView />);
    const search = screen.getByLabelText('Search apps');
    fireEvent.change(search, { target: { value: 'field team' } });
    expect(cardNames()).toEqual(['Fieldwork Review']);
    fireEvent.change(search, { target: { value: 'v0.1.0' } });
    expect(cardNames()).toEqual(['Fieldwork Review']);
  });

  test('claims no trust line when the server does not say where screen code runs', () => {
    state.rows = catalogRows().map((row) => {
      if (!row.app || row.app.kind !== 'app') return row;
      const { inProcessScreen: _omitted, ...older } = row.app;
      return { ...row, app: older as typeof row.app };
    });
    render(<DiscoverView />);
    expect(screen.queryByText("Runs in Station's window")).toBeNull();
    expect(screen.queryByText('Sandboxed')).toBeNull();
    // The rest of what it knows is still shown.
    expect(screen.getByText('Library · Ask · Sources')).toBeTruthy();
  });

  test('the other filters come before the apps in reading order', () => {
    render(<DiscoverView />);
    const moreFilters = screen.getByRole('complementary', {
      name: 'More filters',
    });
    const apps = screen.getByRole('region', { name: 'Apps' });
    expect(
      moreFilters.compareDocumentPosition(apps) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(moreFilters).getByRole('group', { name: 'Opens as' })).toBe(
      facetGroup('Opens as'),
    );
  });

  test('on a phone the other filters fold, open on request, and name what is filtering', () => {
    state.phone = true;
    render(<DiscoverView />);
    const toggle = screen.getByRole('button', { name: 'More filters' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('group', { name: 'Opens as' })).toBeNull();
    // What it works with stays out, above the apps.
    expect(facetGroup('Works with')).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(
      within(facetGroup('Opens as')).getByRole('button', { name: /A pane/ }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 app' }));
    expect(screen.queryByRole('group', { name: 'Opens as' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'More filters · A pane' }),
    ).toBeTruthy();
    expect(cardNames()).toEqual(['Session Activity Pane']);
  });

  test('a phone exposes Skills and Tools navigation when More filters opens', () => {
    state.phone = true;
    render(<DiscoverView />);
    expect(
      screen.queryByRole('navigation', { name: 'Explore more' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More filters' }));
    const links = within(
      screen.getByRole('navigation', { name: 'Explore more' }),
    );
    const skills = links.getByRole('button', { name: 'Skills' });
    const tools = links.getByRole('button', { name: 'Tools' });
    fireEvent.click(skills);
    expect(state.navigate).toHaveBeenLastCalledWith('/skills');
    fireEvent.click(tools);
    expect(state.navigate).toHaveBeenLastCalledWith(
      '/customize/tools/new?from=list',
    );
  });

  test('a search that matches nothing keeps both filter groups in place', () => {
    render(<DiscoverView />);
    fireEvent.change(screen.getByLabelText('Search apps'), {
      target: { value: 'nothing matches this' },
    });
    expectFacets('Works with', ['Everything']);
    expectFacets('Opens as', ['Anywhere']);
  });

  test('says when a source served its last saved list', () => {
    state.rows = catalogRows().map((row) => ({
      ...row,
      catalogFreshness: 'stale' as const,
    }));
    render(<DiscoverView />);
    expect(
      screen.getByText(/last list Station could read from their source/),
    ).toBeTruthy();
  });

  test('shows loading, a failed read with retry, and an empty catalogue', () => {
    state.loading = true;
    const { rerender } = render(<DiscoverView />);
    expect(screen.getByRole('status', { name: 'Loading apps' })).toBeTruthy();

    state.loading = false;
    state.error = new Error('catalogue unavailable');
    rerender(<DiscoverView />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.refetch).toHaveBeenCalled();

    state.error = null;
    state.rows = [];
    rerender(<DiscoverView />);
    expect(screen.getByText('Your sources list no apps yet')).toBeTruthy();
  });

  test('keeps the source controls and their refresh action', () => {
    state.sources = [
      {
        id: 'team',
        kind: 'plugins',
        displayName: 'Team catalog',
        origin: 'user',
        adapter: 'directory',
        enabled: true,
        status: 'stale',
      },
    ];
    render(<DiscoverView />);
    fireEvent.click(screen.getByRole('button', { name: /Manage sources/ }));
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    expect(state.sourceActions).toEqual([
      expect.objectContaining({ id: 'team', action: 'refresh' }),
    ]);
  });

  test('names a local catalogue without its path and keeps the location as the tooltip', () => {
    state.sources = [
      {
        id: 'bundled',
        kind: 'plugins',
        displayName: 'Station',
        origin: 'station',
        location: '/Users/someone/station/examples/registry/default.json',
        adapter: 'manifest',
        enabled: true,
        status: 'ready',
      },
      {
        id: 'repo',
        kind: 'plugins',
        displayName: 'Team apps',
        origin: 'user',
        location: 'github:example-org/example-apps/main/apps',
        adapter: 'github',
        enabled: true,
        status: 'ready',
      },
    ];
    render(<DiscoverView />);
    const local = screen.getByRole('button', { name: 'Station' });
    expect(local.title).toBe('~/station/examples/registry/default.json');
    expect(
      screen.getByRole('button', {
        name: 'Team apps github.com/example-org/example-apps/apps @ main',
      }),
    ).toBeTruthy();
  });

  test('Manage sources lists every source, so one Discover does not browse can still be removed', () => {
    state.sources = [
      {
        id: 'apps',
        kind: 'plugins',
        displayName: 'App catalog',
        origin: 'user',
        adapter: 'directory',
        enabled: true,
        status: 'ready',
      },
      {
        id: 'agents-only',
        kind: 'agents',
        displayName: 'Agent catalog',
        origin: 'user',
        adapter: 'directory',
        enabled: true,
        status: 'ready',
        detection: {
          state: 'detected',
          checkedAt: '2026-11-12T00:00:00.000Z',
          kinds: [
            {
              kind: 'agents',
              count: 2,
              via: 'station-manifest',
              installable: true,
            },
          ],
        },
      },
    ];
    render(<DiscoverView />);
    const picker = within(
      screen.getByRole('region', { name: 'Discover sources' }),
    );
    expect(picker.getByRole('button', { name: 'App catalog' })).toBeTruthy();
    expect(picker.queryByRole('button', { name: 'Agent catalog' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Manage sources (2)' }));
    const dialog = screen.getByRole('dialog', { name: 'Manage sources' });
    expect(within(dialog).getByText('Agent catalog')).toBeTruthy();
    // Its card says what it provides.
    expect(within(dialog).getByText('2 agents')).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'More actions for Agent catalog',
      }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove source' }));
    expect(state.sourceActions).toContainEqual(
      expect.objectContaining({ id: 'agents-only', action: 'remove' }),
    );
  });

  test('keeps the remote extension consent on the page', () => {
    render(<DiscoverView />);
    act(() => {
      state.registryStatus = {
        state: 'degraded',
        failedPluginNames: [],
        failure: 'remote-isolation',
      };
      for (const listener of state.registryListeners) listener();
    });
    expect(
      screen.getByText(
        /Extensions from http:\/\/127.0.0.1:3141 are off on this device/,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review and enable' }));
    expect(
      screen.getByText(/other Stations' data, credentials in this window/i),
    ).toBeTruthy();
  });
});
