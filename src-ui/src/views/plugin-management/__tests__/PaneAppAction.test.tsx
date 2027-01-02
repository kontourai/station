/**
 * @vitest-environment jsdom
 */

/**
 * #6000 — "Add to my apps" on an installed plugin's detail, and the Apps row
 * it puts in the sidebar.
 *
 * Mounts the real `PluginDetailPanel` (so the eligibility a pane row shows is
 * the one `pluginContributions` derives from the contract) beside the real
 * `ProjectSidebarBoards` section. The SDK is the stubbed seam: its personal
 * Board list is a store the add mutation writes, so the new sidebar row is an
 * observation of the list the sidebar reads, not of a spy.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  previews: [{ id: 'pane-apps', enabled: true }] as Array<{
    id: string;
    enabled: boolean;
  }>,
  capability: { isPending: false, data: true as boolean | null },
  boards: [] as Array<{
    id: string;
    slug: string;
    name: string;
    plugin?: string;
  }>,
  addCalls: [] as unknown[],
  addFails: false,
  version: 0,
  listeners: new Set<() => void>(),
  navigate: vi.fn(),
  react: { current: undefined as typeof import('react') | undefined },
}));

function notify() {
  state.version += 1;
  for (const listener of state.listeners) listener();
}

vi.mock('@kontourai/station-sdk', async (importActual) => {
  const actual = await importActual<typeof import('@kontourai/station-sdk')>();
  const subscribe = (listener: () => void) => {
    state.listeners.add(listener);
    return () => {
      state.listeners.delete(listener);
    };
  };
  const useVersion = () =>
    state.react.current?.useSyncExternalStore(
      subscribe,
      () => state.version,
      () => state.version,
    );
  return {
    ...actual,
    useFeaturePreviewsQuery: () => ({ data: state.previews }),
    usePluginPaneAppsCapability: () => state.capability,
    useAddPluginPaneAppMutation: () => {
      useVersion();
      const [pending, setPending] = state.react.current!.useState(false);
      const [error, setError] = state.react.current!.useState<Error | null>(
        null,
      );
      return {
        isPending: pending,
        error,
        mutate: (
          input: { plugin: string; paneId: string },
          options?: { onSuccess?: (board: { slug: string }) => void },
        ) => {
          state.addCalls.push(input);
          setPending(true);
          queueMicrotask(() => {
            setPending(false);
            if (state.addFails) {
              setError(new Error('Plugin pane not found'));
              return;
            }
            setError(null);
            const existing = state.boards.find(
              (board) => board.plugin === input.plugin,
            );
            const board = existing ?? {
              id: '00000000-0000-4000-8000-000000000001',
              slug: 'drops',
              name: 'Drops',
              plugin: input.plugin,
            };
            if (!existing) state.boards.push(board);
            notify();
            options?.onSuccess?.(board);
          });
        },
      };
    },
    usePersonalLayoutsQuery: () => {
      useVersion();
      return {
        data: [...state.boards],
        isPending: false,
        isError: false,
        refetch: vi.fn(),
      };
    },
    useDeletePersonalLayoutMutation: () => ({ mutate: vi.fn() }),
    usePersonalAppOrderCapability: () => ({ data: undefined }),
    useReorderPersonalLayoutsMutation: () => ({ mutate: () => {} }),
    usePluginsQuery: () => ({ data: [] }),
    useAddProjectLayoutFromPluginMutation: () => ({ mutate: () => {} }),
    useUpdatePersonalLayoutMutation: () => ({ mutate: vi.fn() }),
    usePromotePersonalLayoutMutation: () => ({ mutate: vi.fn() }),
  };
});
// The sidebar's rows ask which Station they came from.
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://test.local' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../../contexts/NavigationContext', () => {
  const navigation = () => ({ navigate: state.navigate });
  return {
    useNavigation: (selector?: (value: unknown) => unknown) =>
      selector ? selector(navigation()) : navigation(),
    useNavigationActions: navigation,
  };
});
vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [], isLoading: false }),
}));
vi.mock('../../../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => null,
}));
vi.mock('../WorkspaceHomeRoleSection', () => ({
  WorkspaceHomeRoleSection: () => null,
}));

import * as React from 'react';
import { ProjectSidebarApps } from '../../../components/project-sidebar/ProjectSidebarApps';
import { PluginDetailPanel } from '../PluginDetailPanel';
import type { ReadyPlugin } from '../types';

state.react.current = React;

function pane(id: string, name: string, modes: unknown[]) {
  return {
    version: '1.0',
    id,
    name,
    rendererId: `renderer:${id}`,
    renderer: { kind: 'plugin-component', name: `${id}-component` },
    placement: { supportedRegions: ['primary'] },
    modes,
    provenance: { origin: 'plugin', pluginId: 'drops' },
    lifecycle: { stage: 'stable' },
  };
}

const drops: ReadyPlugin = {
  name: 'drops',
  displayName: 'Drops',
  version: '0.1.0',
  hasBundle: true,
  installationReadiness: { state: 'ready' } as never,
  workspacePanes: [
    pane('drops-workspace', 'Drops', [{ id: 'default' }]),
    pane('drops-project', 'Release watch', [
      { id: 'default', contextRequirement: { project: true } },
    ]),
  ],
};

function detailProps(): ComponentProps<typeof PluginDetailPanel> {
  return {
    selected: drops,
    updates: [],
    message: null,
    settingsData: undefined,
    changelogData: undefined,
    expandedProviders: new Set(),
    providerDetails: undefined,
    loadingProviderDetails: false,
    changelogExpanded: false,
    updatePending: false,
    updateTarget: undefined,
    onUpdate: vi.fn(),
    onCheckUpdates: vi.fn(),
    onRemove: vi.fn(),
    onToggleProviders: vi.fn(),
    onToggleProvider: vi.fn(),
    onSaveSetting: vi.fn(),
    onToggleChangelog: vi.fn(),
    onReviewPermissions: vi.fn(async () => {}),
    onRevokePermission: vi.fn(),
    revokingPermissions: new Set(),
    onReloadRejected: vi.fn(),
    reloadRejectedPending: false,
    layoutTargetProjectName: null,
    onAddLayout: vi.fn(),
    addLayoutPending: false,
  };
}

async function renderBoth() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <PluginDetailPanel {...detailProps()} />
      <nav aria-label="Sidebar">
        <ProjectSidebarApps
          collapsed={false}
          isMobile={false}
          navigate={state.navigate}
          activePath="/apps/library"
        />
      </nav>
    </QueryClientProvider>,
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

function paneRow(name: string) {
  return screen
    .getAllByText(name, { selector: '.plugins__contribution-name' })[0]!
    .closest('li') as HTMLElement;
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  state.previews = [{ id: 'pane-apps', enabled: true }];
  state.capability = { isPending: false, data: true };
  state.boards.length = 0;
  state.addCalls.length = 0;
  state.addFails = false;
  state.navigate.mockClear();
  notify();
});

describe('Add to my apps', () => {
  test('adds a pane that needs no project, lists it under Apps and opens it', async () => {
    await renderBoth();
    const sidebar = screen.getByRole('navigation', { name: 'Sidebar' });
    expect(within(sidebar).queryByText('Drops')).toBeNull();

    // Only the pane that needs no project is offered.
    expect(
      within(paneRow('Release watch')).queryByRole('button', {
        name: /to my apps/,
      }),
    ).toBeNull();
    fireEvent.click(
      within(paneRow('Drops')).getByRole('button', {
        name: 'Add Drops to my apps',
      }),
    );
    await settle();

    expect(state.addCalls).toEqual([
      { plugin: 'drops', paneId: 'drops-workspace' },
    ]);
    expect(state.navigate).toHaveBeenCalledWith('/boards/drops');
    expect(
      await within(sidebar).findByRole('button', { name: 'Drops actions' }),
    ).toBeTruthy();
    expect(within(sidebar).getByText('Drops')).toBeTruthy();

    // Adding again opens the same app rather than adding a second row.
    fireEvent.click(
      within(paneRow('Drops')).getByRole('button', {
        name: 'Add Drops to my apps',
      }),
    );
    await settle();
    expect(state.boards).toHaveLength(1);
    expect(state.navigate).toHaveBeenLastCalledWith('/boards/drops');
  });

  test('a failed add says so and offers to try again', async () => {
    state.addFails = true;
    await renderBoth();
    fireEvent.click(
      within(paneRow('Drops')).getByRole('button', {
        name: 'Add Drops to my apps',
      }),
    );
    await settle();
    const row = paneRow('Drops');
    expect(within(row).getByText('Could not add Drops')).toBeTruthy();
    expect(state.navigate).not.toHaveBeenCalled();
    state.addFails = false;
    fireEvent.click(within(row).getByRole('button', { name: 'Try again' }));
    await settle();
    expect(state.navigate).toHaveBeenCalledWith('/boards/drops');
  });

  test('is absent while the Plugin apps preview is off', async () => {
    state.previews = [];
    await renderBoth();
    expect(screen.queryByRole('button', { name: /to my apps/ })).toBeNull();
  });

  test('links to the offered preview without granting access or placing an app', async () => {
    state.previews = [{ id: 'pane-apps', enabled: false }];
    await renderBoth();
    fireEvent.click(
      within(paneRow('Drops')).getByRole('button', {
        name: 'Feature previews',
      }),
    );
    expect(state.navigate).toHaveBeenCalledWith(
      '/settings?view=feature-previews&highlight=feature-previews',
    );
    expect(state.addCalls).toEqual([]);
  });
  test('an older Station that cannot add apps says to update instead', async () => {
    state.capability = { isPending: false, data: false };
    await renderBoth();
    expect(screen.queryByRole('button', { name: /to my apps/ })).toBeNull();
    expect(
      within(paneRow('Drops')).getByText(
        'Update Station to add this to your apps.',
      ),
    ).toBeTruthy();
  });

  test('offers nothing until the Station says whether it can', async () => {
    state.capability = { isPending: true, data: null };
    await renderBoth();
    expect(screen.queryByRole('button', { name: /to my apps/ })).toBeNull();
    expect(screen.queryByText(/Update Station/)).toBeNull();
  });
});
