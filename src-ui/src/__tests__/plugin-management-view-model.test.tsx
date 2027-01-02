/* @vitest-environment jsdom */

import * as sdk from '@kontourai/station-sdk';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { InstallPreviewModal } from '../views/plugin-management/InstallPreviewModal';
import {
  consentFailureMessage,
  usePluginManagementViewModel,
} from '../views/plugin-management/usePluginManagementViewModel';

const mocks = vi.hoisted(() => ({
  addLayoutApp: vi.fn(async () => ({ slug: 'enterprise' })),
  addPaneApp: vi.fn(async () => ({ slug: 'drops' })),
  layoutAppsCapability: { data: true } as {
    data?: boolean;
    isError?: boolean;
  },
  featurePreviews: undefined as unknown,
  installMutate: vi.fn(),
  previewMutate: vi.fn(),
  requestInstallConsent: vi.fn(),
  installOnSuccess: null as
    | ((data: {
        plugin?: { name: string; displayName?: string; agents?: unknown[] };
        permissions?: {
          pendingConsent?: Array<{ permission: string; tier: string }>;
          dependencies?: Array<{
            id: string;
            pendingConsent: Array<{ permission: string; tier: string }>;
          }>;
        };
      }) => Promise<void>)
    | null,
  queryClient: {
    invalidateQueries: vi.fn(),
  },
  reloadClientRegistry: vi.fn(),
  reloadPlugins: vi.fn(),
  revokePermission: vi.fn(async () => ({
    granted: [],
    reconciliation: {
      status: 'completed',
      effects: [],
    } as {
      status: string;
      effects?: string[];
      operationId?: string;
      generation?: number;
      failures?: string[];
    },
  })),
  requestConsent: vi.fn(),
  // `data: plugins = []` alone makes a failed `usePluginsQuery`
  // read indistinguishable from a host with no plugins installed, so
  // `PluginManagementView` claimed "No plugins installed yet" over a read
  // that never answered.
  pluginsError: undefined as unknown,
  pluginsData: [] as unknown[],
  projectViews: [] as unknown[],
  refetchPlugins: vi.fn(),
  selectedId: null as string | null,
  selectPlugin: vi.fn(),
  deselectPlugin: vi.fn(),
  previewOnSuccess: null as ((data: unknown) => void) | null,
  projects: [] as Array<{ slug: string; name: string }>,
  addLayoutFromPlugin: vi.fn(),
  setLayout: vi.fn(),
  // #2323 S5: the proposal deep link.
  updateParams: vi.fn(),
  proposal: null as unknown,
  proposalError: null as unknown,
  proposalQueryIds: [] as Array<string | null | undefined>,
  updateMutate: vi.fn(),
  removeMutate: vi.fn(),
  removeAppsMutate: vi.fn(),
  // #2323 S4: what `GET /api/plugin-sources` reported.
  localSources: [] as unknown[],
  // Absent unless a test mounts the toast surface.
  toast: null as null | { showToast: ReturnType<typeof vi.fn> },
}));

vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => mocks.queryClient,
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://api.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://api.test',
    authorityKey: 'owner',
    isCurrent: () => true,
  }),
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    setLayout: mocks.setLayout,
    updateParams: mocks.updateParams,
  }),
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => mocks.toast,
}));

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: mocks.projects }),
}));

vi.mock('../core/PermissionManager', () => ({
  usePermissions: () => ({
    requestConsent: mocks.requestConsent,
    requestInstallConsent: mocks.requestInstallConsent,
  }),
}));

vi.mock('../core/PluginRegistry', () => ({
  pluginRegistry: { reload: mocks.reloadClientRegistry },
}));

vi.mock('../components/app-views/useAppProjectLayouts', async (original) => ({
  ...(await original<
    typeof import('../components/app-views/useAppProjectLayouts')
  >()),
  useAppProjects: (enabled: boolean) => ({
    list: { isSuccess: true },
    projects: enabled ? mocks.projects : [],
  }),
}));

vi.mock('../hooks/useUrlSelection', () => ({
  useUrlSelection: () => ({
    selectedId: mocks.selectedId,
    select: mocks.selectPlugin,
    deselect: mocks.deselectPlugin,
  }),
}));

vi.mock('@kontourai/station-sdk', () => ({
  // #5462: the install review's "Where it goes" placement.
  useAddPluginLayoutAppMutation: () => ({ mutateAsync: mocks.addLayoutApp }),
  useAddPluginPaneAppMutation: () => ({ mutateAsync: mocks.addPaneApp }),
  usePluginLayoutAppsCapability: () => mocks.layoutAppsCapability,
  usePluginPaneAppsCapability: () => ({ data: true }),
  useFeaturePreviewsQuery: () => ({ data: mocks.featurePreviews }),
  useConversationsQuery: () => ({ data: undefined }),
  useAddProjectLayoutFromPluginMutation: () => ({
    mutateAsync: mocks.addLayoutFromPlugin,
  }),
  useCreateProjectMutation: () => ({ mutateAsync: vi.fn() }),
  usePluginChangelogQuery: () => ({ data: null }),
  usePluginInstallMutation: () => ({
    isPending: false,
    mutateAsync: async (...args: unknown[]) =>
      mocks.installMutate(...args) ?? {},
  }),
  usePluginPreviewMutation: () => ({
    isPending: false,
    mutate: mocks.previewMutate,
    reset: vi.fn(),
  }),
  usePluginProvidersQuery: () => ({ data: undefined, isLoading: false }),
  usePluginProviderToggleMutation: () => ({ mutate: vi.fn() }),
  usePluginRemoveMutation: () => ({
    mutateAsync: async (...args: unknown[]) =>
      mocks.removeMutate(...args) ?? {},
  }),
  useRemovePluginPaneAppsMutation: () => ({ mutate: mocks.removeAppsMutate }),
  usePluginLifecycleProposalQuery: (id: string | null | undefined) => {
    mocks.proposalQueryIds.push(id);
    return id
      ? { data: mocks.proposal ?? undefined, error: mocks.proposalError }
      : { data: undefined, error: null };
  },
  usePluginSettingsMutation: () => ({ mutate: vi.fn() }),
  usePersonalLayoutsQuery: () => ({ data: [], isSuccess: true }),
  usePluginSettingsQuery: () => ({ data: undefined }),
  usePluginsQuery: () => ({
    data: mocks.pluginsData,
    error: mocks.pluginsError,
    isLoading: false,
    refetch: mocks.refetchPlugins,
  }),
  usePluginUpdateMutation: () => ({
    mutateAsync: async (...args: unknown[]) =>
      mocks.updateMutate(...args) ?? {},
  }),
  usePluginUpdateCheckQuery: () => ({
    data: { status: 'complete', updates: [] },
  }),
  reloadPlugins: mocks.reloadPlugins,
  useReloadPluginsMutation: () => ({
    isPending: false,
    mutateAsync: mocks.reloadPlugins,
  }),
  // archive#3815: withdrawing a permission.
  useRevokePluginPermissionMutation: () => ({
    mutateAsync: mocks.revokePermission,
  }),
  waitForAgentHealth: vi.fn(),
}));

vi.mock('@kontourai/station-sdk/plugin-local-sources-query', () => ({
  usePluginLocalSourcesQuery: () => ({ data: mocks.localSources }),
}));

vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  listProjectLayouts: async (_base: string, slug: string) =>
    slug === 'demo' ? mocks.projectViews : [],
  readProjectSettingsCapabilities: vi.fn(async () => ({
    instructions: false,
    views: false,
  })),
}));

// The view model reads Project settings capabilities with `useQuery`, which
// needs a provider even though `useQueryClient` is mocked above.
function renderViewModel(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
) {
  return renderHook(() => usePluginManagementViewModel(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

describe('usePluginManagementViewModel', () => {
  beforeEach(() => {
    mocks.addLayoutApp.mockClear();
    mocks.addPaneApp.mockClear();
    mocks.featurePreviews = undefined;
    mocks.queryClient.invalidateQueries.mockReset();
    mocks.requestConsent.mockReset();
    mocks.requestInstallConsent.mockReset();
    mocks.installMutate
      .mockReset()
      .mockImplementation((_variables, options) => {
        mocks.installOnSuccess = options.onSuccess;
      });
    mocks.previewMutate.mockReset().mockImplementation((_source, options) => {
      mocks.previewOnSuccess = options.onSuccess;
    });
    mocks.reloadPlugins
      .mockReset()
      .mockResolvedValue({ success: true, loaded: 1 });
    mocks.reloadClientRegistry.mockReset().mockResolvedValue('ready');
    mocks.revokePermission.mockReset().mockResolvedValue({
      granted: [],
      reconciliation: { status: 'completed', effects: [] },
    });
    mocks.installOnSuccess = null;
    mocks.pluginsError = undefined;
    mocks.pluginsData = [];
    mocks.projectViews = [];
    mocks.selectedId = null;
    mocks.selectPlugin.mockReset();
    mocks.deselectPlugin.mockReset();
    mocks.refetchPlugins.mockReset().mockResolvedValue({
      isError: false,
      error: null,
    });
    mocks.projects = [];
    mocks.addLayoutFromPlugin
      .mockReset()
      .mockResolvedValue({ slug: 'getting-started' });
    mocks.setLayout.mockReset();
    mocks.updateParams.mockReset();
    mocks.proposal = null;
    mocks.proposalError = null;
    mocks.proposalQueryIds = [];
    mocks.updateMutate.mockReset();
    mocks.toast = null;
    mocks.removeMutate.mockReset();
    mocks.removeAppsMutate.mockReset();
    mocks.localSources = [];
    window.history.replaceState(null, '', '/plugins');
  });

  /**
   * #1536 G2. Installing a starter opened the Add Layout picker once, in the
   * seconds after the install, and the detail page offered nothing afterwards
   * — so a layout the operator skipped, or installed from Registry, had no
   * route into a project at all. `addPluginLayout` is that route.
   */
  describe('addPluginLayout', () => {
    const starter = {
      name: 'getting-started-starter',
      displayName: 'Getting Started Starter',
      layout: { slug: 'getting-started' },
    };

    test('opens the actual existing view in the only project without creating another copy', async () => {
      mocks.projects = [{ slug: 'demo', name: 'Demo' }];
      mocks.pluginsData = [starter];
      mocks.selectedId = starter.name;
      mocks.projectViews = [
        { plugin: 'different-plugin', name: 'Other', slug: 'other' },
        { plugin: starter.name, name: 'Planning', slug: 'renamed-2' },
      ];
      const { result } = renderViewModel();
      await waitFor(() => expect(result.current.projectViews).toHaveLength(1));
      result.current.projectViews[0].open();
      expect(mocks.setLayout).toHaveBeenCalledWith('demo', 'renamed-2');
      expect(mocks.addLayoutFromPlugin).not.toHaveBeenCalled();
    });

    test('adds straight to the only project and opens it, without asking', async () => {
      mocks.projects = [{ slug: 'demo', name: 'Demo' }];
      const { result } = renderViewModel();

      await act(async () => {
        await result.current.addPluginLayout(starter);
      });

      expect(mocks.addLayoutFromPlugin).toHaveBeenCalledWith({
        projectSlug: 'demo',
        plugin: 'getting-started-starter',
      });
      expect(mocks.setLayout).toHaveBeenCalledWith('demo', 'getting-started');
      expect(result.current.layoutAssignment).toBeNull();
    });

    test('opens the newly created copy when adding the same layout again', async () => {
      mocks.projects = [{ slug: 'demo', name: 'Demo' }];
      mocks.addLayoutFromPlugin
        .mockResolvedValueOnce({ slug: 'getting-started' })
        .mockResolvedValueOnce({ slug: 'getting-started-2' });
      const { result } = renderViewModel();
      await act(async () => {
        await result.current.addPluginLayout(starter);
      });
      await act(async () => {
        await result.current.addPluginLayout(starter);
      });
      expect(mocks.setLayout).toHaveBeenNthCalledWith(
        1,
        'demo',
        'getting-started',
      );
      expect(mocks.setLayout).toHaveBeenNthCalledWith(
        2,
        'demo',
        'getting-started-2',
      );
    });

    test('opens the first project actual created copy after a multi-project add', async () => {
      mocks.projects = [
        { slug: 'demo', name: 'Demo' },
        { slug: 'other', name: 'Other' },
      ];
      mocks.addLayoutFromPlugin
        .mockResolvedValueOnce({ slug: 'getting-started-2' })
        .mockResolvedValueOnce({ slug: 'getting-started-5' });
      const { result } = renderViewModel();
      await act(async () => {
        await result.current.addPluginLayout(starter);
      });
      act(() => {
        result.current.toggleProjectSelection('demo', true);
        result.current.toggleProjectSelection('other', true);
      });
      await act(async () => {
        await result.current.addLayoutToProjects();
      });
      expect(mocks.addLayoutFromPlugin).toHaveBeenNthCalledWith(1, {
        projectSlug: 'demo',
        plugin: starter.name,
      });
      expect(mocks.addLayoutFromPlugin).toHaveBeenNthCalledWith(2, {
        projectSlug: 'other',
        plugin: starter.name,
      });
      expect(mocks.setLayout).toHaveBeenCalledExactlyOnceWith(
        'demo',
        'getting-started-2',
      );
    });

    test('asks which project when there is more than one, and adds nothing yet', async () => {
      mocks.projects = [
        { slug: 'demo', name: 'Demo' },
        { slug: 'other', name: 'Other' },
      ];
      const { result } = renderViewModel();

      await act(async () => {
        await result.current.addPluginLayout(starter);
      });

      expect(mocks.addLayoutFromPlugin).not.toHaveBeenCalled();
      expect(result.current.layoutAssignment).toEqual({
        pluginName: 'getting-started-starter',
        displayName: 'Getting Started Starter',
        layoutSlug: 'getting-started',
      });
    });

    test('opens the picker with no projects, so the create-a-project path is reachable', async () => {
      const { result } = renderViewModel();

      await act(async () => {
        await result.current.addPluginLayout(starter);
      });

      expect(mocks.addLayoutFromPlugin).not.toHaveBeenCalled();
      expect(result.current.layoutAssignment).not.toBeNull();
      expect(result.current.quickProjectName).toBe('Getting Started Starter');
    });

    test('reports the failure against the named project rather than silently doing nothing', async () => {
      mocks.projects = [{ slug: 'demo', name: 'Demo' }];
      mocks.addLayoutFromPlugin.mockRejectedValue(new Error('nope'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { result } = renderViewModel();

      await act(async () => {
        await result.current.addPluginLayout(starter);
      });

      expect(result.current.message).toEqual({
        type: 'error',
        text: 'Failed to add the Getting Started Starter layout to Demo.',
      });
      expect(mocks.setLayout).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    test('does nothing for a plugin that contributes no layout', async () => {
      mocks.projects = [{ slug: 'demo', name: 'Demo' }];
      const { result } = renderViewModel();

      await act(async () => {
        await result.current.addPluginLayout({ name: 'smart-routing' });
      });

      expect(mocks.addLayoutFromPlugin).not.toHaveBeenCalled();
      expect(result.current.layoutAssignment).toBeNull();
    });
  });

  test('surfaces the query error as pluginsError (Review H1)', () => {
    mocks.pluginsError = new Error('plugins read failed');
    const { result } = renderViewModel();

    expect(result.current.pluginsError).toBe(mocks.pluginsError);
  });

  test('refetchPlugins is the query refetch, not a no-op (Review H1)', () => {
    const { result } = renderViewModel();

    result.current.refetchPlugins();
    expect(mocks.refetchPlugins).toHaveBeenCalledTimes(1);
  });

  test('reloads server, client registry, and collection after manifest repair', async () => {
    mocks.selectedId = 'rejected:repairable';
    mocks.pluginsData = [
      {
        status: 'rejected',
        name: 'repairable',
        displayName: 'repairable',
        rejection: {
          code: 'malformed-json',
          reason: 'plugin.json contains malformed JSON.',
          recovery: {
            kind: 'repair-manifest',
            instruction: 'Repair plugin.json, then choose Reload plugins.',
          },
        },
      },
    ];
    mocks.refetchPlugins.mockResolvedValueOnce({
      data: [{ name: 'repairable', version: '2.0.0' }],
      isError: false,
      error: null,
    });
    const { result } = renderViewModel();

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });

    expect(mocks.reloadPlugins).toHaveBeenCalledOnce();
    expect(mocks.reloadClientRegistry).toHaveBeenCalledOnce();
    expect(mocks.refetchPlugins).toHaveBeenCalledOnce();
    expect(mocks.reloadPlugins.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.reloadClientRegistry.mock.invocationCallOrder[0],
    );
    expect(mocks.reloadClientRegistry.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.refetchPlugins.mock.invocationCallOrder[0],
    );
    expect(mocks.queryClient.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: ['plugin-updates'] }],
      [{ queryKey: ['layouts'] }],
      [{ queryKey: ['agents'] }],
      [{ queryKey: ['projects'] }],
    ]);
    expect(mocks.selectPlugin).toHaveBeenCalledWith('repairable');
    expect(mocks.deselectPlugin).not.toHaveBeenCalled();
  });

  test('opens the repaired app and says when a part of it could not start', async () => {
    mocks.selectedId = 'rejected:repairable';
    mocks.pluginsData = [
      {
        status: 'rejected',
        name: 'repairable',
        displayName: 'repairable',
        rejection: {
          code: 'malformed-json',
          reason: 'plugin.json contains malformed JSON.',
          recovery: {
            kind: 'repair-manifest',
            instruction: 'Repair plugin.json, then choose Reload plugins.',
          },
        },
      },
    ];
    mocks.reloadPlugins.mockResolvedValueOnce({
      success: true,
      loaded: 0,
      notLoaded: ['repairable'],
    });
    mocks.refetchPlugins.mockResolvedValueOnce({
      data: [
        { name: 'repairable', displayName: 'Reading list', version: '2.0.0' },
      ],
      isError: false,
      error: null,
    });
    const { result } = renderViewModel();

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });

    expect(mocks.selectPlugin).toHaveBeenCalledWith('repairable');
    expect(result.current.message).toEqual({
      type: 'error',
      text: "Part of Reading list could not start. Station's log says why.",
    });
  });

  test('does not overwrite user navigation while repaired selection reconciliation is in flight', async () => {
    mocks.selectedId = 'rejected:repairable';
    mocks.pluginsData = [
      {
        status: 'rejected',
        name: 'repairable',
        displayName: 'repairable',
        rejection: {
          code: 'malformed-json',
          reason: 'plugin.json contains malformed JSON.',
          recovery: {
            kind: 'repair-manifest',
            instruction: 'Repair plugin.json, then choose Reload plugins.',
          },
        },
      },
    ];
    let finishRefetch!: () => void;
    mocks.refetchPlugins.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefetch = () =>
            resolve({
              data: [{ name: 'repairable', version: '2.0.0' }],
              isError: false,
              error: null,
            });
        }),
    );
    const { result, rerender } = renderViewModel();

    let reload!: Promise<void>;
    act(() => {
      reload = result.current.reloadRejectedPlugin();
    });
    await waitFor(() => expect(mocks.refetchPlugins).toHaveBeenCalledOnce());

    act(() => {
      mocks.selectedId = 'another-plugin';
      rerender();
    });
    await act(async () => {
      finishRefetch();
      await reload;
    });

    expect(mocks.selectPlugin).not.toHaveBeenCalled();
    expect(mocks.deselectPlugin).not.toHaveBeenCalled();
  });

  test('keeps a still-rejected plugin selected and reports that reload did not repair it', async () => {
    const rejected = {
      status: 'rejected',
      name: 'repairable',
      displayName: 'Repairable plugin',
      rejection: {
        code: 'malformed-json',
        reason: 'plugin.json contains malformed JSON.',
        recovery: {
          kind: 'repair-manifest',
          instruction: 'Repair plugin.json, then choose Reload plugins.',
        },
      },
    };
    mocks.selectedId = 'rejected:repairable';
    mocks.pluginsData = [rejected];
    mocks.refetchPlugins.mockResolvedValueOnce({
      data: [rejected],
      isError: false,
      error: null,
    });
    const { result } = renderViewModel();

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });

    expect(mocks.selectPlugin).not.toHaveBeenCalled();
    expect(mocks.deselectPlugin).not.toHaveBeenCalled();
    expect(result.current.message).toEqual({
      type: 'error',
      text: 'Repairable plugin is still rejected. plugin.json contains malformed JSON.',
    });
  });

  test('preserves the rejected directory when an unrelated valid manifest has the same name', async () => {
    const rejected = {
      status: 'rejected',
      name: 'repairable',
      displayName: 'Repairable folder',
      rejection: {
        code: 'malformed-json',
        reason: 'plugin.json contains malformed JSON.',
        recovery: {
          kind: 'repair-manifest',
          instruction: 'Repair plugin.json, then choose Reload plugins.',
        },
      },
    };
    const unrelated = { name: 'repairable', version: '1.0.0' };
    mocks.selectedId = 'rejected:repairable';
    mocks.pluginsData = [rejected, unrelated];
    mocks.refetchPlugins.mockResolvedValueOnce({
      data: [unrelated, rejected],
      isError: false,
      error: null,
    });
    const { result } = renderViewModel();

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });

    expect(mocks.selectPlugin).not.toHaveBeenCalled();
    expect(mocks.deselectPlugin).not.toHaveBeenCalled();
    expect(result.current.message).toEqual({
      type: 'error',
      text: 'Repairable folder is still rejected. plugin.json contains malformed JSON.',
    });
  });

  test('keeps a client-registry reload failure visible and does not refresh the collection', async () => {
    mocks.reloadClientRegistry.mockRejectedValueOnce(
      new Error('registry is still unavailable'),
    );
    const { result } = renderViewModel();

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });

    expect(mocks.reloadPlugins).toHaveBeenCalledOnce();
    expect(mocks.refetchPlugins).not.toHaveBeenCalled();
    expect(result.current.message).toEqual({
      type: 'error',
      text: 'Plugins were not reloaded: registry is still unavailable',
    });
  });

  test('treats a degraded client-registry reload as recovery failure', async () => {
    mocks.reloadClientRegistry.mockResolvedValueOnce('degraded');
    const { result } = renderViewModel();

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });

    expect(mocks.reloadPlugins).toHaveBeenCalledOnce();
    expect(mocks.reloadClientRegistry).toHaveBeenCalledOnce();
    expect(mocks.refetchPlugins).not.toHaveBeenCalled();
    expect(result.current.message).toEqual({
      type: 'error',
      text: 'Plugins were not reloaded: browser plugin registry is still degraded',
    });
  });

  test('keeps a collection refetch failure visible after both reload steps', async () => {
    mocks.refetchPlugins.mockResolvedValueOnce({
      isError: true,
      error: new Error('collection is still unavailable'),
    });
    const { result } = renderViewModel();

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });

    expect(mocks.reloadPlugins).toHaveBeenCalledOnce();
    expect(mocks.reloadClientRegistry).toHaveBeenCalledOnce();
    expect(result.current.message).toEqual({
      type: 'error',
      text: 'Plugins were not reloaded: collection is still unavailable',
    });
  });

  test('owns one pending latch across server, registry, and collection reloads', async () => {
    let releaseServerReload!: () => void;
    let releaseClientReload!: () => void;
    let releaseCollectionReload!: () => void;
    mocks.reloadPlugins.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseServerReload = () => resolve({ success: true, loaded: 1 });
        }),
    );
    mocks.reloadClientRegistry.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseClientReload = resolve;
        }),
    );
    mocks.refetchPlugins.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseCollectionReload = () =>
            resolve({ isError: false, error: null });
        }),
    );
    const { result } = renderViewModel();

    let first!: Promise<void>;
    act(() => {
      first = result.current.reloadRejectedPlugin();
    });
    await waitFor(() =>
      expect(result.current.reloadRejectedPending).toBe(true),
    );

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });
    expect(mocks.reloadPlugins).toHaveBeenCalledOnce();
    expect(mocks.reloadClientRegistry).not.toHaveBeenCalled();
    expect(mocks.refetchPlugins).not.toHaveBeenCalled();

    await act(async () => {
      releaseServerReload();
    });
    await waitFor(() =>
      expect(mocks.reloadClientRegistry).toHaveBeenCalledOnce(),
    );
    expect(result.current.reloadRejectedPending).toBe(true);
    expect(mocks.refetchPlugins).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });
    expect(mocks.reloadPlugins).toHaveBeenCalledOnce();

    await act(async () => {
      releaseClientReload();
    });
    await waitFor(() => expect(mocks.refetchPlugins).toHaveBeenCalledOnce());
    expect(result.current.reloadRejectedPending).toBe(true);

    await act(async () => {
      await result.current.reloadRejectedPlugin();
    });
    expect(mocks.reloadPlugins).toHaveBeenCalledOnce();

    await act(async () => {
      releaseCollectionReload();
      await first;
    });
    expect(result.current.reloadRejectedPending).toBe(false);
  });

  test('uses host approval copy only for trusted pending permissions', () => {
    expect(
      consentFailureMessage('Provider Kit', [
        { tier: 'trusted' },
        { tier: 'active' },
      ]),
    ).toBe(
      'Provider Kit is active, but its server features stay off until you approve its trusted permissions. Review its request in Apps › Library.',
    );
    expect(consentFailureMessage('Network Kit', [{ tier: 'active' }])).toBe(
      'Network Kit was installed, but required permissions were not approved.',
    );
  });

  test.each([
    {
      status: 'completed',
      expected:
        'Make network requests through the server was removed and its runtime capability is retired.',
      actionLabel: undefined,
    },
    {
      status: 'winding-down',
      expected:
        'Make network requests through the server was removed. Existing work is still winding down. Cleanup operation operation-1.',
      actionLabel: 'Check cleanup',
    },
    {
      status: 'incomplete',
      expected:
        'Make network requests through the server was removed, but runtime cleanup is incomplete.',
      actionLabel: 'Retry cleanup',
    },
  ] as const)(
    'reports $status runtime revocation truth',
    async ({ status, expected, actionLabel }) => {
      mocks.revokePermission.mockResolvedValueOnce({
        granted: [],
        reconciliation:
          status === 'completed'
            ? { status, effects: [] }
            : status === 'winding-down'
              ? { status, operationId: 'operation-1', generation: 1 }
              : { status, failures: ['provider-retirement'] },
      });
      const { result } = renderViewModel();

      await act(() =>
        result.current.revokePermission('plugin-a', 'network.fetch'),
      );

      expect(result.current.message).toMatchObject({
        type: 'success',
        text: expected,
      });
      expect(result.current.message?.action?.label).toBe(actionLabel);
    },
  );

  test('offers an actionable retry after incomplete runtime cleanup', async () => {
    mocks.revokePermission
      .mockResolvedValueOnce({
        granted: [],
        reconciliation: {
          status: 'incomplete',
          operationId: 'operation-incomplete',
          generation: 1,
          failures: ['provider-retirement'],
        },
      })
      .mockResolvedValueOnce({
        granted: [],
        reconciliation: { status: 'completed', effects: [] },
      });
    const { result } = renderViewModel();
    await act(() =>
      result.current.revokePermission('plugin-a', 'providers.register'),
    );

    expect(result.current.message?.action?.label).toBe('Retry cleanup');
    act(() => result.current.message?.action?.invoke());
    await waitFor(() =>
      expect(mocks.revokePermission).toHaveBeenCalledTimes(2),
    );
    expect(mocks.revokePermission).toHaveBeenLastCalledWith({
      name: 'plugin-a',
      permissions: ['providers.register'],
    });
  });

  // A trusted grant asks before it goes; the others revoke at once. This
  // drives the caller, not the `revokeNeedsConfirmation` helper.
  test('asks before revoking a trusted grant and revokes nothing until confirmed', () => {
    const { result } = renderViewModel();

    act(() =>
      result.current.requestRevokePermission(
        'plugin-a',
        { permission: 'shell.exec', tier: 'trusted' },
        'Run shell commands',
      ),
    );

    expect(result.current.revokeConfirm).toEqual({
      pluginName: 'plugin-a',
      permission: 'shell.exec',
      label: 'Run shell commands',
    });
    expect(mocks.revokePermission).not.toHaveBeenCalled();
  });

  test.each(['passive', 'active'] as const)(
    'revokes a %s grant without asking',
    async (tier) => {
      const { result } = renderViewModel();

      act(() =>
        result.current.requestRevokePermission(
          'plugin-a',
          { permission: 'network.fetch', tier },
          'Make network requests',
        ),
      );

      await waitFor(() =>
        expect(mocks.revokePermission).toHaveBeenCalledWith({
          name: 'plugin-a',
          permissions: ['network.fetch'],
        }),
      );
      expect(result.current.revokeConfirm).toBeNull();
    },
  );

  /**
   * archive#4288. Everything below drives the real sequence: preview, then
   * decide, then — only then — install. The preview payload is what the
   * server now returns; the decision is assembled from it, never invented by
   * the client.
   */
  const PREVIEW = {
    valid: true,
    manifest: {
      name: 'network-kit',
      displayName: 'Network Kit',
      version: '1.0.0',
      hasBundle: true,
    },
    components: [],
    conflicts: [],
    dependencies: [{ id: 'shared-lib', status: 'will-install' }],
    contentDigest: 'sha256:reviewed',
    permissions: {
      required: ['navigation.dock', 'network.fetch'],
      autoGranted: ['navigation.dock'],
      pendingConsent: [{ permission: 'network.fetch', tier: 'active' }],
    },
  };

  async function primePreview(
    result: { current: ReturnType<typeof usePluginManagementViewModel> },
    preview: Record<string, unknown> = PREVIEW,
  ) {
    act(() => {
      result.current.setInstallSourceAndReset('/tmp/network-kit');
    });
    await act(async () => {
      await result.current.install();
    });
    act(() => {
      mocks.previewOnSuccess?.(preview);
    });
  }

  test.each(['close', 'edit'])(
    'ignores a late install preview after %s and accepts a fresh review',
    async (action) => {
      const client = new QueryClient();
      let finish!: (preview: typeof PREVIEW) => void;
      const pending = new Promise<typeof PREVIEW>((resolve) => {
        finish = resolve;
      });
      const next = { ...PREVIEW, contentDigest: 'sha256:fresh' };
      const preview = vi
        .spyOn(sdk, 'usePluginPreviewMutation')
        .mockImplementation(() =>
          useMutation(
            {
              mutationFn: (source: string) =>
                source === '/first' ? pending : Promise.resolve(next),
            },
            client,
          ),
        );
      try {
        const { result } = renderViewModel(client);
        act(() => {
          result.current.setShowInstallModal(true);
          result.current.setInstallSourceAndReset('/first');
        });
        await act(() => result.current.install());
        await waitFor(() =>
          expect(result.current.previewMutation.isPending).toBe(true),
        );
        act(() => {
          if (action === 'close') result.current.closeInstallModal();
          else result.current.setInstallSourceAndReset('/second');
        });
        await act(async () => finish(PREVIEW));
        await waitFor(() =>
          expect(client.getMutationCache().getAll()[0]?.state.status).toBe(
            'success',
          ),
        );
        expect(result.current.previewData).toBeNull();
        expect(result.current.showInstallModal).toBe(action === 'edit');
        if (action === 'close') {
          act(() => {
            result.current.setShowInstallModal(true);
            result.current.setInstallSourceAndReset('/second');
          });
        }
        await act(() => result.current.install());
        await waitFor(() => expect(result.current.previewData).toEqual(next));
        expect(mocks.requestInstallConsent).not.toHaveBeenCalled();
        expect(mocks.installMutate).not.toHaveBeenCalled();
      } finally {
        preview.mockRestore();
        client.clear();
      }
    },
  );

  /**
   * #2323 S5: the Needs attention row links to `/plugins?proposal=<id>`.
   * The view opens the ORDINARY flow prefilled — the same preview, the same
   * consent — and only tells the server which proposal the change completes.
   */
  describe('opening an agent proposal', () => {
    const installProposal = {
      id: 'proposal-1',
      kind: 'install',
      source: '/tmp/network-kit',
      rationale: 'Adds the network pane.',
      author: { principal: 'agent', agentSlug: 'station' },
      createdAt: '2026-09-22T00:00:00.000Z',
      updatedAt: '2026-09-22T00:00:00.000Z',
      status: 'open',
    };

    test('an install proposal opens the install modal prefilled, and the install it leads to names the proposal', async () => {
      window.history.replaceState(null, '', '/plugins?proposal=proposal-1');
      mocks.proposal = installProposal;
      mocks.requestInstallConsent.mockResolvedValue(true);
      const { result } = renderViewModel();

      await waitFor(() => expect(result.current.showInstallModal).toBe(true));
      expect(mocks.proposalQueryIds).toContain('proposal-1');
      expect(result.current.installSource).toBe('/tmp/network-kit');
      expect(result.current.activeProposal).toMatchObject({ id: 'proposal-1' });
      // The link is consumed: a reload does not reopen the dialog.
      expect(mocks.updateParams).toHaveBeenCalledWith({ proposal: null });
      // Nothing was installed or previewed on arrival.
      expect(mocks.installMutate).not.toHaveBeenCalled();
      expect(mocks.previewMutate).not.toHaveBeenCalled();

      // The ordinary preview → consent → install.
      await act(async () => {
        await result.current.install();
      });
      act(() => {
        mocks.previewOnSuccess?.(PREVIEW);
      });
      await act(async () => {
        await result.current.install([]);
      });
      expect(mocks.requestInstallConsent).toHaveBeenCalledTimes(1);
      expect(mocks.installMutate).toHaveBeenCalledTimes(1);
      expect(mocks.installMutate.mock.calls[0][0]).toMatchObject({
        source: '/tmp/network-kit',
        proposalId: 'proposal-1',
        consent: { contentDigest: 'sha256:reviewed' },
      });
    });

    test('editing the source means the install no longer completes the proposal', async () => {
      window.history.replaceState(null, '', '/plugins?proposal=proposal-1');
      mocks.proposal = installProposal;
      mocks.requestInstallConsent.mockResolvedValue(true);
      const { result } = renderViewModel();
      await waitFor(() => expect(result.current.showInstallModal).toBe(true));

      act(() => {
        result.current.setInstallSourceAndReset('/tmp/something-else');
      });
      expect(result.current.activeProposal).toBeNull();
      await act(async () => {
        await result.current.install();
      });
      act(() => {
        mocks.previewOnSuccess?.(PREVIEW);
      });
      await act(async () => {
        await result.current.install([]);
      });
      expect(mocks.installMutate.mock.calls[0][0]).not.toHaveProperty(
        'proposalId',
      );
    });

    test('an update proposal asks for confirmation, and the update names the proposal', async () => {
      window.history.replaceState(null, '', '/plugins?proposal=proposal-2');
      mocks.proposal = {
        ...installProposal,
        id: 'proposal-2',
        kind: 'update',
        source: undefined,
        pluginName: 'network-kit',
      };
      const { result } = renderViewModel();
      await waitFor(() =>
        expect(result.current.updateConfirm).toMatchObject({
          id: 'proposal-2',
        }),
      );
      expect(mocks.updateMutate).not.toHaveBeenCalled();

      act(() => result.current.confirmProposedUpdate());
      expect(mocks.updateMutate).toHaveBeenCalledWith(
        { name: 'network-kit', proposalId: 'proposal-2' },
        expect.any(Object),
      );
    });

    test('a remove proposal opens the ordinary removal confirmation, and the removal names the proposal', async () => {
      window.history.replaceState(null, '', '/plugins?proposal=proposal-3');
      mocks.proposal = {
        ...installProposal,
        id: 'proposal-3',
        kind: 'remove',
        source: undefined,
        pluginName: 'network-kit',
      };
      const { result } = renderViewModel();
      await waitFor(() =>
        expect(result.current.removeConfirm).toBe('network-kit'),
      );
      expect(mocks.removeMutate).not.toHaveBeenCalled();

      act(() => result.current.remove('network-kit'));
      expect(mocks.removeMutate).toHaveBeenCalledWith(
        { name: 'network-kit', proposalId: 'proposal-3' },
        expect.any(Object),
      );
    });

    test('confirming the removal of a DIFFERENT plugin than the remove proposal names does not complete it', async () => {
      window.history.replaceState(null, '', '/plugins?proposal=proposal-3');
      mocks.proposal = {
        ...installProposal,
        id: 'proposal-3',
        kind: 'remove',
        source: undefined,
        pluginName: 'network-kit',
      };
      const { result } = renderViewModel();
      await waitFor(() =>
        expect(result.current.removeConfirm).toBe('network-kit'),
      );

      act(() => result.current.remove('other-kit'));
      // A bare name: the server is told of no proposal.
      expect(mocks.removeMutate).toHaveBeenCalledWith(
        'other-kit',
        expect.any(Object),
      );
    });

    test('a proposal that is no longer open opens nothing and says so', async () => {
      window.history.replaceState(null, '', '/plugins?proposal=proposal-1');
      mocks.proposal = { ...installProposal, status: 'dismissed' };
      const { result } = renderViewModel();
      await waitFor(() =>
        expect(result.current.message?.text).toBe(
          'That plugin proposal was already dismissed.',
        ),
      );
      expect(result.current.showInstallModal).toBe(false);
      expect(result.current.activeProposal).toBeNull();
    });
  });

  test('missing installed plugin details remain unknown and cannot prompt from preview identity', async () => {
    mocks.requestInstallConsent.mockResolvedValue(true);
    const { result } = renderViewModel();
    await primePreview(result);
    await act(async () => {
      await result.current.install([]);
    });
    await act(async () => {
      await mocks.installOnSuccess?.({
        permissions: {
          pendingConsent: [{ permission: 'network.fetch', tier: 'active' }],
        },
      });
    });
    expect(mocks.requestConsent).not.toHaveBeenCalled();
    expect(result.current.message?.text).toContain(
      'did not return installed plugin details',
    );
    expect(mocks.reloadPlugins).toHaveBeenCalledOnce();
    expect(mocks.reloadClientRegistry).toHaveBeenCalledOnce();
  });

  /**
   * ACCEPTANCE 1 and 2 at the client. Declining does not reach the server at
   * all — there is no install request to leave anything behind, which is what
   * "a declined install leaves nothing" means from here.
   */
  test('asks before installing, and a decline never sends an install request', async () => {
    mocks.requestInstallConsent.mockResolvedValue(false);
    const { result } = renderViewModel();
    await primePreview(result);

    await act(async () => {
      await result.current.install([]);
    });

    expect(mocks.requestInstallConsent).toHaveBeenCalledWith(
      'network-kit',
      'Network Kit',
      [{ permission: 'network.fetch', tier: 'active' }],
    );
    expect(mocks.installMutate).not.toHaveBeenCalled();
    expect(result.current.message).toEqual({
      type: 'success',
      text: 'Network Kit was not installed. Nothing was added or changed.',
    });
  });

  test('carries the reviewed permission set, digest and dependencies into the install', async () => {
    mocks.requestInstallConsent.mockResolvedValue(true);
    const { result } = renderViewModel();
    await primePreview(result);

    await act(async () => {
      await result.current.install([]);
    });

    expect(mocks.installMutate).toHaveBeenCalledTimes(1);
    expect(mocks.installMutate.mock.calls[0][0]).toEqual({
      source: '/tmp/network-kit',
      skip: [],
      dataPolicy: 'preserve',
      expectedInstallation: undefined,
      consent: {
        permissions: ['navigation.dock', 'network.fetch'],
        contentDigest: 'sha256:reviewed',
        dependencies: ['shared-lib'],
      },
    });
    // The order matters more than the payload: the prompt resolved before the
    // mutation was dispatched, which is the whole defect this closes.
    expect(
      mocks.requestInstallConsent.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.installMutate.mock.invocationCallOrder[0]);
  });

  test('carries a preview that excluded git metadata back as part of the approval (#2719)', async () => {
    mocks.requestInstallConsent.mockResolvedValue(true);
    const { result } = renderViewModel();
    await primePreview(result, { ...PREVIEW, gitMetadata: 'excluded' });

    await act(async () => {
      await result.current.install([]);
    });

    expect(mocks.installMutate).toHaveBeenCalledTimes(1);
    expect(mocks.installMutate.mock.calls[0][0].consent).toMatchObject({
      contentDigest: 'sha256:reviewed',
      gitMetadata: 'excluded',
    });
  });

  test('names dependency permissions in the decision and carries their byte-bound approval', async () => {
    mocks.requestInstallConsent.mockResolvedValue(true);
    const { result } = renderViewModel();
    await primePreview(result, {
      ...PREVIEW,
      dependencies: [
        {
          id: 'shared-providers',
          status: 'will-install',
          consent: {
            permissions: ['providers.register'],
            contentDigest: 'sha256:dependency',
            dependencies: [],
            pendingConsent: [
              { permission: 'providers.register', tier: 'trusted' },
            ],
          },
        },
      ],
    });

    await act(async () => {
      await result.current.install([]);
    });

    expect(mocks.requestInstallConsent).toHaveBeenCalledWith(
      'network-kit',
      'Network Kit',
      [
        { permission: 'network.fetch', tier: 'active' },
        {
          permission: 'providers.register',
          tier: 'trusted',
          dependency: 'shared-providers',
        },
      ],
    );
    expect(mocks.installMutate.mock.calls[0][0].consent).toMatchObject({
      dependencies: ['shared-providers'],
      dependencyApprovals: [
        {
          id: 'shared-providers',
          permissions: ['providers.register'],
          contentDigest: 'sha256:dependency',
          dependencies: [],
        },
      ],
    });
    mocks.requestConsent.mockResolvedValue(true);
    await act(async () => {
      await mocks.installOnSuccess?.({
        plugin: { name: 'network-kit', displayName: 'Network Kit' },
        permissions: {
          pendingConsent: [],
          dependencies: [
            {
              id: 'shared-providers',
              pendingConsent: [
                { permission: 'providers.register', tier: 'trusted' },
              ],
            },
          ],
        },
      });
    });
    expect(mocks.requestConsent).toHaveBeenCalledWith(
      'shared-providers',
      'shared-providers',
      [{ permission: 'providers.register', tier: 'trusted' }],
    );
  });

  test.each([true, false])(
    'uses installed dependency permission truth (reported=%s), never pending preview state',
    async (reported) => {
      mocks.requestInstallConsent.mockResolvedValue(true);
      const { result } = renderViewModel();
      await primePreview(result, {
        ...PREVIEW,
        dependencies: [
          {
            id: 'shared-providers',
            status: 'installed',
            consent: {
              permissions: ['providers.register'],
              contentDigest: 'sha256:dependency',
              dependencies: [],
              pendingConsent: [
                { permission: 'providers.register', tier: 'trusted' },
              ],
            },
          },
        ],
      });
      await act(async () => {
        await result.current.install([]);
      });
      await act(async () => {
        await mocks.installOnSuccess?.({
          plugin: { name: 'network-kit' },
          permissions: {
            pendingConsent: [],
            ...(reported
              ? {
                  dependencies: [
                    { id: 'shared-providers', pendingConsent: [] },
                  ],
                }
              : {}),
          },
        });
      });
      expect(mocks.requestConsent).not.toHaveBeenCalled();
      expect(result.current.message?.text).toContain(
        reported
          ? 'is ready'
          : 'did not report current dependency approval status',
      );
    },
  );

  test('will not install a source it has no preview to approve against', async () => {
    const { result } = renderViewModel();

    act(() => {
      result.current.setInstallSourceAndReset('/tmp/network-kit');
    });
    await act(async () => {
      await result.current.install([]);
    });

    expect(mocks.installMutate).not.toHaveBeenCalled();
    expect(mocks.requestInstallConsent).not.toHaveBeenCalled();
    expect(result.current.installMessage?.text).toMatch(
      /Preview this plugin before installing it/,
    );
  });

  test('installs without a prompt when the preview derived nothing to answer for', async () => {
    const { result } = renderViewModel();
    await primePreview(result, {
      ...PREVIEW,
      dependencies: [],
      permissions: {
        required: ['navigation.dock'],
        autoGranted: ['navigation.dock'],
        pendingConsent: [],
      },
    });

    await act(async () => {
      await result.current.install([]);
    });

    expect(mocks.requestInstallConsent).not.toHaveBeenCalled();
    expect(mocks.installMutate.mock.calls[0][0].consent).toEqual({
      permissions: ['navigation.dock'],
      contentDigest: 'sha256:reviewed',
      dependencies: [],
    });
  });

  /**
   * #5462 (`apps-05` change 1): the review's "Where it goes" is carried out
   * once the install succeeds, in place of asking for a project afterwards.
   */
  test('puts the installed app in the sidebar and a chosen project, as the review said', async () => {
    mocks.projects = [{ slug: 'demo', name: 'Demo' }];
    const { result } = renderViewModel();
    await primePreview(result, {
      ...PREVIEW,
      dependencies: [],
      permissions: { required: [], autoGranted: [], pendingConsent: [] },
    });
    await act(async () => {
      await result.current.install([], 'preserve', {
        placement: {
          sidebar: { kind: 'layout', layoutSlug: 'enterprise' },
          project: { slug: 'demo', name: 'Demo' },
        },
      });
    });
    await act(async () => {
      await mocks.installOnSuccess?.({
        plugin: { name: 'enterprise-layout', displayName: 'Enterprise' },
        layout: { slug: 'enterprise' },
      } as never);
    });
    expect(mocks.addLayoutApp).toHaveBeenCalledExactlyOnceWith({
      plugin: 'enterprise-layout',
      layoutSlug: 'enterprise',
    });
    expect(mocks.addLayoutFromPlugin).toHaveBeenCalledExactlyOnceWith({
      projectSlug: 'demo',
      plugin: 'enterprise-layout',
    });
    // Already placed: the project picker is not opened afterwards.
    expect(result.current.layoutAssignment).toBeNull();
  });

  test('declining trusted access still puts the installed app where the review said', async () => {
    mocks.requestInstallConsent.mockResolvedValue(true);
    mocks.requestConsent.mockResolvedValue(false);
    const { result } = renderViewModel();
    await primePreview(result, {
      ...PREVIEW,
      permissions: {
        required: ['plugin.server'],
        autoGranted: [],
        pendingConsent: [{ permission: 'plugin.server', tier: 'trusted' }],
      },
    });
    await act(async () => {
      await result.current.install([], 'preserve', {
        placement: {
          sidebar: { kind: 'layout', layoutSlug: 'enterprise' },
          project: null,
        },
      });
    });
    await act(async () => {
      await mocks.installOnSuccess?.({
        plugin: { name: 'enterprise-layout', displayName: 'Enterprise' },
        layout: { slug: 'enterprise' },
        permissions: {
          pendingConsent: [{ permission: 'plugin.server', tier: 'trusted' }],
        },
      } as never);
    });
    expect(mocks.addLayoutApp).toHaveBeenCalledExactlyOnceWith({
      plugin: 'enterprise-layout',
      layoutSlug: 'enterprise',
    });
    // The decline is still what the person reads.
    expect(result.current.message?.text).toContain('Enterprise is active');
  });

  test('says which placement failed, and keeps the install', async () => {
    mocks.addLayoutApp.mockRejectedValueOnce(
      new Error('Plugin layout not found'),
    );
    const { result } = renderViewModel();
    await primePreview(result, {
      ...PREVIEW,
      dependencies: [],
      permissions: { required: [], autoGranted: [], pendingConsent: [] },
    });
    await act(async () => {
      await result.current.install([], 'preserve', {
        placement: {
          sidebar: { kind: 'layout', layoutSlug: 'enterprise' },
          project: null,
        },
      });
    });
    await act(async () => {
      await mocks.installOnSuccess?.({
        plugin: { name: 'enterprise-layout', displayName: 'Enterprise' },
        layout: { slug: 'enterprise' },
      } as never);
    });
    expect(result.current.message?.type).toBe('error');
    expect(result.current.message?.text).toContain(
      'Enterprise is installed but not in your sidebar',
    );
    expect(mocks.addLayoutFromPlugin).not.toHaveBeenCalled();
  });

  /**
   * What survives after the install: the trusted tier. A same-origin click
   * cannot authorize it, so the server leaves it pending and the existing
   * host-approval path runs against the installed tree. Declining THAT leaves
   * an installed plugin, and the message says exactly that.
   */
  test('still routes trusted permissions to host approval after the install', async () => {
    mocks.requestInstallConsent.mockResolvedValue(true);
    mocks.requestConsent.mockResolvedValue(false);
    const { result } = renderViewModel();
    await primePreview(result, {
      ...PREVIEW,
      permissions: {
        required: ['navigation.dock', 'plugin.server'],
        autoGranted: ['navigation.dock'],
        pendingConsent: [{ permission: 'plugin.server', tier: 'trusted' }],
      },
    });

    await act(async () => {
      await result.current.install([]);
    });
    expect(mocks.installOnSuccess).toBeTruthy();

    await act(async () => {
      await mocks.installOnSuccess?.({
        plugin: { name: 'network-kit', displayName: 'Network Kit' },
        permissions: {
          pendingConsent: [{ permission: 'plugin.server', tier: 'trusted' }],
        },
      });
    });

    await waitFor(() => {
      expect(result.current.message).toEqual({
        type: 'error',
        text: 'Network Kit is active, but its server features stay off until you approve its trusted permissions. Review its request in Apps › Library.',
      });
    });
    expect(mocks.requestConsent).toHaveBeenCalledWith(
      'network-kit',
      'Network Kit',
      [{ permission: 'plugin.server', tier: 'trusted' }],
    );
  });

  /**
   * The designed `202` from a slow host: saved, activation not finished in
   * time. The SDK resolves it (plugin-install-pending.test.tsx); this is what
   * the person is shown, and what they can do next.
   */
  const PENDING_INSTALL = {
    success: false,
    plugin: { name: 'network-kit', displayName: 'Network Kit', agents: [] },
    permissions: {
      pendingConsent: [{ permission: 'plugin.server', tier: 'trusted' }],
    },
    configurationActivation: {
      status: 'pending',
      recovery: 'required',
      reason: 'The plugin was saved, but its activation did not finish.',
    },
  };

  async function installPending(
    result: { current: ReturnType<typeof usePluginManagementViewModel> },
    data: Record<string, unknown> = PENDING_INSTALL,
  ) {
    mocks.requestInstallConsent.mockResolvedValue(true);
    await primePreview(result, {
      ...PREVIEW,
      permissions: {
        required: ['plugin.server'],
        autoGranted: [],
        pendingConsent: [{ permission: 'plugin.server', tier: 'trusted' }],
      },
    });
    await act(async () => {
      await result.current.install([]);
    });
    await act(async () => {
      await mocks.installOnSuccess?.(data as never);
    });
  }

  test('an install saved without completing its activation is reported as installed but not active, on its Needs recovery row, not as failed and not as ready', async () => {
    const { result } = renderViewModel();
    await installPending(result);

    expect(result.current.message).toEqual({
      type: 'warning',
      text: 'Network Kit was installed, but its activation did not finish, so it is not active. Choose Recover plugin to activate it; trusted permissions are asked for after that.',
    });
    expect(result.current.showInstallModal).toBe(false);
    expect(result.current.installMessage).toBeNull();
    // The row that finishes it: Needs recovery, with the recovery review.
    expect(mocks.selectPlugin).toHaveBeenCalledWith('network-kit');
    // Not the ready path: no "Setting up tools", no reload that would claim it.
    expect(mocks.reloadPlugins).not.toHaveBeenCalled();
  });

  test('the trusted approval owed by an inactive install is not asked while its host review cannot record it', async () => {
    const { result } = renderViewModel();
    await installPending(result);

    // Asked once, before the install, as the decision...
    expect(mocks.requestInstallConsent).toHaveBeenCalledTimes(1);
    // ...and not again now: the host review refuses a plugin that is not
    // active (plugin-install-activation-pending.test.ts), so a yes here
    // would be lost and reported as a refusal.
    expect(mocks.requestConsent).not.toHaveBeenCalled();
  });

  test('pressing Install again after a saved-but-inactive install does not send a second install', async () => {
    const { result } = renderViewModel();
    await installPending(result);

    await act(async () => {
      await result.current.install([]);
      await result.current.install();
    });
    expect(mocks.installMutate).toHaveBeenCalledTimes(1);
    expect(mocks.previewMutate).toHaveBeenCalledTimes(1);
  });

  test('installing a plugin that is already installed but not active offers Recover, and installs again only when asked', async () => {
    mocks.pluginsData = [
      {
        name: 'network-kit',
        displayName: 'Network Kit',
        version: '1.0.0',
        installationReadiness: { state: 'pending', recovery: 'review' },
      },
    ];
    mocks.requestInstallConsent.mockResolvedValue(true);
    const { result } = renderViewModel();
    await primePreview(result);
    await act(async () => {
      await result.current.install([]);
    });

    expect(mocks.installMutate).not.toHaveBeenCalled();
    expect(mocks.requestInstallConsent).not.toHaveBeenCalled();
    expect(mocks.selectPlugin).toHaveBeenCalledWith('network-kit');
    expect(result.current.message).toMatchObject({
      type: 'warning',
      text: 'Network Kit is already installed but not active. Recover it to activate it; installing it again adds another copy of its code.',
      action: { label: 'Install again anyway' },
    });
    await act(async () => {
      result.current.message?.action?.invoke();
    });
    await waitFor(() => expect(mocks.installMutate).toHaveBeenCalledOnce());
    expect(mocks.requestInstallConsent).toHaveBeenCalledOnce();
  });

  test('a recorded selection whose listing is unfinished reloads plugins rather than reporting a failure', async () => {
    const { result } = renderViewModel();
    await installPending(result, {
      success: false,
      error:
        'Plugin selection is recorded but its catalog projection is pending. Reload plugins to reconcile it; stored code and data are retained.',
      lifecycle: { status: 'pending', code: 'plugin-projection-pending' },
    });

    expect(result.current.message?.type).toBe('warning');
    expect(result.current.message?.text).toContain(
      'plugins are being reloaded to pick it up',
    );
    expect(mocks.reloadPlugins).toHaveBeenCalledOnce();
    expect(mocks.requestConsent).not.toHaveBeenCalled();
  });
});

describe('update and remove saved without being applied', () => {
  const SAVED = {
    success: false,
    plugin: { name: 'network-kit', version: '1.1.0' },
    configurationActivation: {
      status: 'pending',
      recovery: 'required',
      deadlineMs: 10_000,
      reason: 'saved',
    },
  };

  test('an update whose activation did not finish says the plugin is not active and opens its row', () => {
    mocks.updateMutate.mockImplementation((_target, options) =>
      options.onSuccess(SAVED),
    );
    const { result } = renderViewModel();
    act(() => result.current.updatePlugin('network-kit'));

    expect(result.current.message).toEqual({
      type: 'warning',
      text: 'network-kit was updated, but its activation did not finish within 10 seconds, so it is not active. Choose Recover plugin to activate it; trusted permissions are asked for after that.',
    });
    expect(mocks.selectPlugin).toHaveBeenCalledWith('network-kit');
  });

  test('an update the server says finishes on its own reads as a success, and an older server defers to the row', () => {
    const { result } = renderViewModel();
    mocks.updateMutate.mockImplementationOnce((_target, options) =>
      options.onSuccess({
        ...SAVED,
        configurationActivation: { status: 'pending', recovery: 'none' },
      }),
    );
    act(() => result.current.updatePlugin('network-kit'));
    expect(result.current.message).toEqual({
      type: 'success',
      text: 'network-kit was updated. Station finishes applying it in the background.',
    });
    mocks.updateMutate.mockImplementationOnce((_target, options) =>
      options.onSuccess({
        ...SAVED,
        configurationActivation: { status: 'pending' },
      }),
    );
    act(() => result.current.updatePlugin('network-kit'));
    expect(result.current.message).toEqual({
      type: 'warning',
      text: 'network-kit was updated, but Station did not say whether it is active. If its row reads Needs recovery, choose Recover plugin there.',
    });
  });

  test('a removal names the installation the person saw when they asked, not a newer one', async () => {
    const row = (removalRevision: string) => [
      {
        name: 'network-kit',
        displayName: 'Network Kit',
        version: '1.0.0',
        hasBundle: false,
        removalRevision,
      },
    ];
    const before = mocks.pluginsData;
    mocks.pluginsData = row('seen') as any;
    try {
      const { result, rerender } = renderViewModel();
      act(() => result.current.askToRemove('network-kit'));
      // Another window installs it again while the question is open.
      mocks.pluginsData = row('newer') as any;
      rerender();
      act(() => result.current.remove('network-kit'));
      expect(mocks.removeMutate).toHaveBeenCalledWith(
        { name: 'network-kit', revision: 'seen' },
        expect.any(Object),
      );
    } finally {
      mocks.pluginsData = before;
    }
  });

  // #6086: the apps the remove question named go once the plugin has.
  test('removes the named apps only after the plugin is removed, and says so when they could not be', async () => {
    mocks.removeAppsMutate.mockReset();
    let finish: (() => void) | undefined;
    mocks.removeMutate.mockImplementation((_target, options) => {
      finish = () => options.onSuccess({ success: true });
    });
    const { result } = renderViewModel();
    act(() => result.current.remove('network-kit', ['network', 'network-2']));
    expect(mocks.removeAppsMutate).not.toHaveBeenCalled();
    mocks.removeAppsMutate.mockImplementation((_input, options) =>
      options.onError(new Error('Board not found')),
    );
    await act(async () => finish?.());
    expect(mocks.removeAppsMutate).toHaveBeenCalledWith(
      { plugin: 'network-kit', slugs: ['network', 'network-2'] },
      expect.anything(),
    );
    expect(result.current.message).toEqual({
      type: 'error',
      text: 'Removed network-kit. Its apps are still in your sidebar.',
    });
  });

  test('a failed removal leaves the apps alone, and no named apps means no app removal', async () => {
    mocks.removeAppsMutate.mockReset();
    mocks.removeMutate.mockImplementationOnce((_target, options) =>
      options.onError(new Error('Removal failed')),
    );
    const { result } = renderViewModel();
    await act(async () => {
      result.current.remove('network-kit', ['network']);
    });
    mocks.removeMutate.mockImplementationOnce((_target, options) =>
      options.onSuccess({ success: true }),
    );
    await act(async () => {
      result.current.remove('network-kit');
    });
    expect(mocks.removeAppsMutate).not.toHaveBeenCalled();
  });

  test('a removal is reported as a toast, which reads at phone width where the empty list hides the detail message', async () => {
    mocks.toast = { showToast: vi.fn() };
    mocks.removeMutate.mockImplementation((_target, options) =>
      options.onSuccess({ success: true }),
    );
    const { result } = renderViewModel();
    await act(async () => {
      result.current.remove('network-kit');
    });
    expect(mocks.toast.showToast).toHaveBeenCalledWith(
      'Removed network-kit.',
      undefined,
      undefined,
      undefined,
      'success',
    );
    expect(result.current.message).toBeNull();
    mocks.toast = null;
  });

  test.each([
    ['applied', { success: true }, 'Removed marker-d.'],
    [
      'retained data',
      { success: true, lifecycle: { reclamation: 'not-proven' } },
      'Removed marker-d. Its data and code are retained.',
    ],
    [
      'finishing in the background',
      { ...SAVED, success: false },
      'Removed marker-d. It finishes unloading in the background.',
    ],
    [
      'both',
      { ...SAVED, success: false, lifecycle: { reclamation: 'not-proven' } },
      'Removed marker-d, still unloading. Data and code kept.',
    ],
  ])(
    'at phone width a removal (%s) is announced by a short toast and not by the inline message',
    async (_case, response, text) => {
      const width = window.innerWidth;
      window.innerWidth = 390;
      mocks.toast = { showToast: vi.fn() };
      mocks.removeMutate.mockImplementation((_target, options) =>
        options.onSuccess(response),
      );
      try {
        const { result } = renderViewModel();
        await act(async () => {
          result.current.remove('marker-d');
        });
        expect(mocks.toast.showToast).toHaveBeenCalledWith(
          text,
          undefined,
          undefined,
          undefined,
          'success',
        );
        // The list hides the detail pane at phone width, so nothing may rely
        // on the inline message; and a toast of two lines at 320px (about 70
        // characters) is the most the space under the toolbar holds.
        expect(result.current.message).toBeNull();
        expect(text.length).toBeLessThanOrEqual(60);
      } finally {
        window.innerWidth = width;
        mocks.toast = null;
      }
    },
  );

  test('a saved removal is reported as removed, finishing in the background, not as a failure', async () => {
    mocks.removeMutate.mockImplementation((_target, options) =>
      options.onSuccess(SAVED),
    );
    const { result } = renderViewModel();
    await act(async () => {
      result.current.remove('network-kit');
    });

    expect(result.current.message).toEqual({
      type: 'success',
      text: 'Removed network-kit. It finishes unloading in the background.',
    });
    expect(mocks.deselectPlugin).toHaveBeenCalled();
  });
});

describe('#2323 S4 reinstall from source', () => {
  const installed = {
    name: 'pulse',
    displayName: 'Connected Pulse',
    version: '1.0.0',
    hasBundle: true,
    permissions: {
      declared: ['navigation.dock', 'network.fetch'],
      granted: ['navigation.dock', 'network.fetch'],
      missing: [],
    },
  };
  const status = {
    pluginName: 'pulse',
    projectSlug: 'pulse-project',
    status: 'changed' as const,
    installedSourceDigest: 'sha256:installed',
    currentSourceDigest: 'sha256:edited',
  };
  const revision = {
    scope: 'journal',
    installation: 'pulse',
    generation: 'g1',
    artifact: { digest: 'sha256:artifact' },
    materialization: 'm1',
    dataScope: 'd1',
    origin: 'a'.repeat(64),
  };
  const preview = {
    valid: true,
    manifest: {
      name: 'pulse',
      displayName: 'Connected Pulse',
      version: '1.1.0',
    },
    components: [],
    conflicts: [],
    dependencies: [],
    contentDigest: 'sha256:edited',
    installationRevision: revision,
    existingDataScope: true,
    grantRevision: 'grants-7',
    permissions: {
      required: ['navigation.dock', 'agents.invoke'],
      autoGranted: ['navigation.dock'],
      pendingConsent: [{ permission: 'agents.invoke', tier: 'active' }],
    },
  };

  beforeEach(() => {
    // Its own describe, so it resets the shared mocks itself.
    mocks.queryClient.invalidateQueries.mockReset();
    mocks.requestConsent.mockReset();
    mocks.requestInstallConsent.mockReset();
    mocks.installMutate
      .mockReset()
      .mockImplementation((_variables, options) => {
        mocks.installOnSuccess = options.onSuccess;
      });
    mocks.previewMutate.mockReset().mockImplementation((_source, options) => {
      mocks.previewOnSuccess = options.onSuccess;
    });
    mocks.installOnSuccess = null;
    mocks.previewOnSuccess = null;
    mocks.reloadPlugins
      .mockReset()
      .mockResolvedValue({ success: true, loaded: 1 });
    mocks.reloadClientRegistry.mockReset().mockResolvedValue('ready');
    mocks.proposal = null;
    mocks.proposalError = null;
    window.history.replaceState(null, '', '/plugins');
    mocks.projects = [
      {
        slug: 'pulse-project',
        name: 'Pulse Lab',
        workingDirectory: '/work/pulse',
      } as { slug: string; name: string },
    ];
    mocks.pluginsData = [installed];
    mocks.selectedId = 'pulse';
    mocks.localSources = [status];
  });

  test('the selected plugin carries its local source status', () => {
    const { result } = renderViewModel();
    expect(result.current.selectedLocalSource).toEqual(status);
  });

  test('previews the Project folder, then installs through the same consent with the data kept and the previewed revision', async () => {
    mocks.requestInstallConsent.mockResolvedValue(true);
    const { result } = renderViewModel();

    act(() => {
      result.current.reinstallFromSource(installed, status);
    });
    expect(mocks.previewMutate).toHaveBeenCalledWith(
      '/work/pulse',
      expect.anything(),
    );
    act(() => {
      mocks.previewOnSuccess?.(preview);
    });
    expect(result.current.previewData).toEqual(preview);
    expect(result.current.reinstall).toEqual({
      pluginName: 'pulse',
      projectName: 'Pulse Lab',
      installedVersion: '1.0.0',
      grantedPermissions: ['navigation.dock', 'network.fetch'],
      installedGrants: { pulse: ['navigation.dock', 'network.fetch'] },
      installedSourceDigest: 'sha256:installed',
    });

    await act(async () => {
      await result.current.install([], 'preserve');
    });

    // The consent owner asks exactly what it asks for any install.
    expect(mocks.requestInstallConsent).toHaveBeenCalledWith(
      'pulse',
      'Connected Pulse',
      [{ permission: 'agents.invoke', tier: 'active' }],
    );
    expect(mocks.installMutate.mock.calls[0][0]).toEqual({
      source: '/work/pulse',
      skip: [],
      dataPolicy: 'preserve',
      expectedInstallation: revision,
      consent: {
        grantRevision: 'grants-7',
        permissions: ['navigation.dock', 'agents.invoke'],
        contentDigest: 'sha256:edited',
        dependencies: [],
      },
    });

    await act(async () => {
      await mocks.installOnSuccess?.({
        plugin: { name: 'pulse', displayName: 'Connected Pulse' },
        lifecycle: { data: 'preserved' },
        layout: { slug: 'pulse-layout' },
      } as never);
    });
    expect(result.current.message).toEqual({
      type: 'success',
      text: 'Reinstalled Connected Pulse from Pulse Lab. Its data was kept.',
    });
    // The plugin is already placed; a reinstall does not ask again.
    expect(result.current.layoutAssignment).toBeNull();
    expect(result.current.reinstall).toBeNull();
    expect(mocks.reloadPlugins).toHaveBeenCalled();
    expect(mocks.reloadClientRegistry).toHaveBeenCalled();
  });

  test('declining the consent installs nothing and ends the reinstall', async () => {
    mocks.requestInstallConsent.mockResolvedValue(false);
    const { result } = renderViewModel();
    act(() => {
      result.current.reinstallFromSource(installed, status);
    });
    act(() => {
      mocks.previewOnSuccess?.(preview);
    });
    await act(async () => {
      await result.current.install([], 'preserve');
    });
    expect(mocks.installMutate).not.toHaveBeenCalled();
    expect(result.current.reinstall).toBeNull();
  });

  test('a folder that now holds a different plugin is refused before any preview is shown', () => {
    const { result } = renderViewModel();
    act(() => {
      result.current.reinstallFromSource(installed, status);
    });
    act(() => {
      mocks.previewOnSuccess?.({
        ...preview,
        manifest: { name: 'other-plugin', version: '1.0.0' },
      });
    });
    expect(result.current.previewData).toBeNull();
    expect(result.current.reinstall).toBeNull();
    expect(result.current.message?.type).toBe('error');
    expect(result.current.message?.text).toContain("'other-plugin'");
  });

  test('closing the preview ends the reinstall', () => {
    const { result } = renderViewModel();
    act(() => {
      result.current.reinstallFromSource(installed, status);
    });
    act(() => {
      mocks.previewOnSuccess?.(preview);
    });
    act(() => {
      result.current.closePreview();
    });
    expect(result.current.previewData).toBeNull();
    expect(result.current.reinstall).toBeNull();
  });
});

describe('InstallPreviewModal', () => {
  test('keeps non-skippable Pane declarations checked and disables their toggle', () => {
    const onToggleSkip = vi.fn();
    render(
      <InstallPreviewModal
        previewData={{
          valid: true,
          manifest: {
            name: 'review-plugin',
            displayName: 'Review Plugin',
            version: '1.0.0',
          },
          components: [
            {
              type: 'pane',
              id: 'shared-review',
              skippable: false,
              conflict: {
                type: 'pane',
                id: 'shared-review',
                existingSource: 'builtin',
              },
            },
          ],
          conflicts: [
            {
              type: 'pane',
              id: 'shared-review',
              existingSource: 'builtin',
            },
          ],
        }}
        previewSkips={new Set(['pane:shared-review'])}
        installPending={false}
        onClose={vi.fn()}
        onToggleSkip={onToggleSkip}
        onConfirm={vi.fn()}
      />,
    );
    const checkbox = screen.getByRole('checkbox', {
      name: /paneshared-review/i,
    });
    expect((checkbox as HTMLInputElement).checked).toBe(true);
    expect((checkbox as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(checkbox);
    expect(onToggleSkip).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole('button', {
          name: 'Install',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.getByText(/Required package declaration/)).toBeTruthy();
    expect(screen.getByText(/conflict \(builtin\)/)).toBeTruthy();
    // A conflicted row carries the blocking copy, not the neutral tag.
    expect(screen.queryByText('Required')).toBeNull();
  });

  test('marks a required Pane without a conflict as required, not conflicted, and shows its declared name', () => {
    render(
      <InstallPreviewModal
        previewData={{
          valid: true,
          manifest: {
            name: 'pulse-plugin',
            displayName: 'Pulse Plugin',
            version: '1.0.0',
          },
          components: [
            {
              type: 'pane',
              id: 'pane:plugin%3Apulse-plugin:pulse:workspace',
              name: 'Connected Pulse',
              skippable: false,
            },
          ],
          conflicts: [],
        }}
        previewSkips={new Set()}
        installPending={false}
        onClose={vi.fn()}
        onToggleSkip={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).not.toMatch(/conflict/i);
    expect(screen.getByText('Required')).toBeTruthy();
    // The row reads as the pane's name, like an agent row; the descriptor id
    // is not run into it (#5998).
    const checkbox = screen.getByRole('checkbox', {
      name: 'paneConnected Pulse',
    }) as HTMLInputElement;
    expect(dialog.textContent).not.toContain(
      'pane:plugin%3Apulse-plugin:pulse:workspace',
    );
    expect(checkbox.checked).toBe(true);
    expect(checkbox.disabled).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: 'Install',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  /**
   * #5462 (`apps-05` change 1): with Plugin apps on, the review asks where the
   * app goes and hands that choice to the install; with it off it asks nothing.
   */
  test('asks where the app goes and hands the choice to the install', async () => {
    mocks.featurePreviews = [{ id: 'pane-apps', enabled: true }];
    mocks.projects = [{ slug: 'demo', name: 'Demo' }];
    const onConfirm = vi.fn();
    render(
      <InstallPreviewModal
        previewData={{
          valid: true,
          manifest: {
            name: 'enterprise-layout',
            displayName: 'Enterprise',
            version: '1.0.0',
            layout: { slug: 'enterprise' },
          } as never,
          components: [{ type: 'layout', id: 'enterprise' }],
          conflicts: [],
        }}
        previewSkips={new Set()}
        installPending={false}
        onClose={vi.fn()}
        onToggleSkip={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Where it goes' })).toBeTruthy();
    const sidebar = screen.getByRole('checkbox', {
      name: 'Your sidebar, under Apps · only you',
    }) as HTMLInputElement;
    expect(sidebar.checked).toBe(true);
    fireEvent.change(screen.getByLabelText('A project, as a view'), {
      target: { value: 'demo' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() =>
      expect(onConfirm).toHaveBeenLastCalledWith('preserve', undefined, {
        sidebar: { kind: 'layout', layoutSlug: 'enterprise' },
        project: { slug: 'demo', name: 'Demo' },
      }),
    );
  });

  test.each([
    { state: 'not known yet', answer: {}, no: false },
    { state: 'asked and failed', answer: { isError: true }, no: false },
    { state: 'really no', answer: { data: false }, no: true },
  ])(
    'the sidebar, $state: asks for an update only on a real no',
    async ({ answer, no }) => {
      mocks.featurePreviews = [{ id: 'pane-apps', enabled: true }];
      mocks.layoutAppsCapability = answer;
      const onConfirm = vi.fn();
      render(
        <InstallPreviewModal
          previewData={{
            valid: true,
            manifest: {
              name: 'enterprise-layout',
              version: '1.0.0',
              layout: { slug: 'enterprise' },
            } as never,
            components: [{ type: 'layout', id: 'enterprise' }],
            conflicts: [],
          }}
          previewSkips={new Set()}
          installPending={false}
          onClose={vi.fn()}
          onToggleSkip={vi.fn()}
          onConfirm={onConfirm}
        />,
      );
      expect(
        !!screen.queryByText('Update Station to add it to your sidebar.'),
      ).toBe(no);
      expect(
        !!screen.queryByRole('checkbox', {
          name: 'Your sidebar, under Apps · only you',
        }),
      ).toBe(!no);
      fireEvent.click(screen.getByRole('button', { name: 'Install' }));
      await waitFor(() =>
        expect(onConfirm).toHaveBeenLastCalledWith('preserve', undefined, {
          sidebar: no ? null : { kind: 'layout', layoutSlug: 'enterprise' },
          project: null,
        }),
      );
      mocks.layoutAppsCapability = { data: true };
    },
  );

  test('asks nothing about placement while Plugin apps is off', () => {
    mocks.featurePreviews = [];
    const onConfirm = vi.fn();
    render(
      <InstallPreviewModal
        previewData={{
          valid: true,
          manifest: {
            name: 'enterprise-layout',
            displayName: 'Enterprise',
            version: '1.0.0',
            layout: { slug: 'enterprise' },
          } as never,
          components: [{ type: 'layout', id: 'enterprise' }],
          conflicts: [],
        }}
        previewSkips={new Set()}
        installPending={false}
        onClose={vi.fn()}
        onToggleSkip={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    expect(screen.queryByRole('heading', { name: 'Where it goes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    expect(onConfirm).toHaveBeenLastCalledWith('preserve');
  });

  test('falls back to the component id when the manifest declares no name', () => {
    render(
      <InstallPreviewModal
        previewData={{
          valid: true,
          manifest: {
            name: 'agent-plugin',
            displayName: 'Agent Plugin',
            version: '1.0.0',
          },
          components: [{ type: 'agent', id: 'assistant' }],
          conflicts: [],
        }}
        previewSkips={new Set()}
        installPending={false}
        onClose={vi.fn()}
        onToggleSkip={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('checkbox', { name: 'agentassistant' }),
    ).toBeTruthy();
    expect(screen.queryByText('Required')).toBeNull();
  });
});
