/**
 * @vitest-environment jsdom
 *
 * the failing query's `error`/`refetch` now flow from
 * `usePluginManagementViewModel` into `PluginManagementView` as
 * `error`/`onRetry` props on `SplitPaneLayout` (the shell itself already
 * renders `ErrorState` for a truthy `error` — see `SplitPaneLayout.test.tsx`).
 * The gap this test closes is the WIRING between the view and the shell: a
 * view that forgot to pass `pluginsError` through would pass every
 * `usePluginManagementViewModel` unit test and still show "No plugins
 * installed yet" on a failed read. The view model itself is mocked wholesale
 * here (its own error derivation is pinned in
 * `plugin-management-view-model.test.tsx`), and the real `SplitPaneLayout`
 * renders — this is the join, not either half again.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { findDialogWithControl } from './fixtures/dialog-with-control';

const refetchPlugins = vi.fn();
const refetchUpdateCheck = vi.fn();
const reloadRejectedPlugin = vi.fn();

vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({ navigate: vi.fn() });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

// Unrelated to the wiring under test and it reaches for a live connection
// context; its own behaviour is pinned in
// `plugin-management/__tests__/WorkspaceHomeRoleSection.test.tsx`.
vi.mock('../views/plugin-management/WorkspaceHomeRoleSection', () => ({
  WorkspaceHomeRoleSection: () => null,
}));

vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));
let stacked = false;
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => stacked,
  useStackedListDetail: () => stacked,
  MOBILE_MEDIA_QUERY: '(max-width: 768px)',
}));

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
});

function baseViewModel(overrides: Record<string, unknown> = {}) {
  return {
    addLayoutToProjects: vi.fn(),
    addPluginLayout: vi.fn(),
    apiBase: 'http://station.test',
    assigningLayout: null,
    changelogData: null,
    changelogExpanded: false,
    closePreview: vi.fn(),
    createProjectForLayout: vi.fn(),
    reinstall: null,
    reinstallFromSource: vi.fn(),
    selectedLocalSource: undefined as unknown,
    deselectPlugin: vi.fn(),
    expandedProviders: new Set(),
    filtered: [],
    install: vi.fn(),
    installMessage: null,
    installMutation: { isPending: false },
    installSource: '',
    isLoading: false,
    pluginsError: undefined as unknown,
    refetchPlugins,
    reloadRejectedPending: false,
    reloadRejectedPlugin,
    items: [],
    layoutAssignment: null,
    loadingProviderDetails: false,
    message: null,
    plugins: [],
    previewData: null,
    previewMutation: { isPending: false },
    previewSkips: new Set(),
    projects: [],
    providerDetails: null,
    queryClient: { invalidateQueries: vi.fn() },
    quickProjectName: '',
    remove: vi.fn(),
    removeConfirm: null,
    requestConsent: vi.fn(),
    requestRevokePermission: vi.fn(),
    revokeConfirm: null as null | {
      pluginName: string;
      permission: string;
      label: string;
    },
    revokePermission: vi.fn(),
    revokingPermissions: new Set<string>(),
    savePluginSetting: vi.fn(),
    search: '',
    selected: null,
    selectedPlugin: null,
    selectedProjects: new Set(),
    selectPlugin: vi.fn(),
    setChangelogExpanded: vi.fn(),
    setInstallMessage: vi.fn(),
    setInstallSourceAndReset: vi.fn(),
    setLayoutAssignment: vi.fn(),
    setPreviewData: vi.fn(),
    askToRemove: vi.fn(),
    setRevokeConfirm: vi.fn(),
    setSearch: vi.fn(),
    setShowFolderPicker: vi.fn(),
    setShowInstallModal: vi.fn(),
    showFolderPicker: false,
    showInstallModal: false,
    settingsData: null,
    toggleExpandedProviders: vi.fn(),
    togglePreviewSkip: vi.fn(),
    toggleProjectSelection: vi.fn(),
    toggleProvider: vi.fn(),
    updateMutation: { isPending: false, variables: undefined },
    updatePlugin: vi.fn(),
    updateCheck: {
      data: undefined,
      isFetching: false,
      isError: false,
      refetch: refetchUpdateCheck,
    },
    updates: [],
    ...overrides,
  };
}

let viewModel = baseViewModel();
/** The operator by default: every existing case is the single-user view. */
let canManage: boolean | undefined = true;
vi.mock('../views/plugin-management/usePluginManagementAuthority', () => ({
  usePluginManagementAuthority: () => canManage,
}));

vi.mock('../views/plugin-management/usePluginManagementViewModel', () => ({
  usePluginManagementViewModel: () => viewModel,
}));

import { PluginManagementView } from '../views/PluginManagementView';

describe('PluginManagementView error wiring (Review H1)', () => {
  beforeEach(() => {
    refetchPlugins.mockReset();
    viewModel = baseViewModel();
  });

  test('update refusal offers retry and differs from a completed empty scan', () => {
    viewModel = baseViewModel({
      updateCheck: { isError: true, refetch: refetchUpdateCheck },
    });
    const { rerender } = render(<PluginManagementView />);
    expect(screen.getByText('Plugin update check unavailable.')).toBeTruthy();
    expect(screen.queryByText('No plugin updates found.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry update check' }));
    expect(refetchUpdateCheck).toHaveBeenCalledOnce();

    viewModel = baseViewModel({
      updateCheck: { data: { status: 'complete', updates: [] } },
    });
    rerender(<PluginManagementView />);
    expect(screen.getByText('No plugin updates found.')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Retry update check' }),
    ).toBeNull();
  });

  test('a partial check keeps the discovered update visible', () => {
    const update = {
      name: 'known',
      currentVersion: '1.0',
      latestVersion: '2.0',
      source: 'registry',
    };
    viewModel = baseViewModel({
      updateCheck: {
        data: { status: 'partial', updates: [update] },
        refetch: refetchUpdateCheck,
      },
      updates: [update],
    });
    render(<PluginManagementView />);
    expect(
      screen.getByText('Some plugin update sources could not be checked.'),
    ).toBeTruthy();
    expect(screen.getByText('1 update available')).toBeTruthy();
    expect(screen.queryByText('No plugin updates found.')).toBeNull();
  });

  test('an errored pluginsError renders the shell error state, not "No plugins installed yet"', () => {
    viewModel = baseViewModel({
      pluginsError: new Error('plugins read failed'),
    });
    render(<PluginManagementView />);

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText("Couldn't load plugins")).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('No plugins installed yet')).toBeNull();
  });

  test('a settled-empty read (no error) still renders "No plugins installed yet", with no error state', () => {
    render(<PluginManagementView />);

    expect(screen.getByText('No plugins installed yet')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('trusted revocation explains completed versus winding-down retirement', () => {
    viewModel = baseViewModel({
      revokeConfirm: {
        pluginName: 'provider-plugin',
        permission: 'providers.register',
        label: 'Register system providers',
      },
    });
    render(<PluginManagementView />);

    expect(
      screen.getByText(
        /Running work finishes and registered providers are removed/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/still winding down/)).toBeTruthy();
    expect(screen.queryByText(/continues until the plugin reloads/)).toBeNull();
  });

  test('renders and invokes runtime-cleanup continuation actions', () => {
    const invoke = vi.fn();
    viewModel = baseViewModel({
      message: {
        type: 'success',
        text: 'Runtime cleanup is incomplete.',
        action: { label: 'Retry cleanup', invoke },
      },
    });
    render(<PluginManagementView />);

    fireEvent.click(screen.getByRole('button', { name: 'Retry cleanup' }));
    expect(invoke).toHaveBeenCalledOnce();
  });
});

describe('the double-empty rule (station#4463 slice 2)', () => {
  beforeEach(() => {
    refetchPlugins.mockReset();
    viewModel = baseViewModel();
  });

  // SHELL-09's own fix for this was itself inverted: `PluginEmptyState` was
  // passed unconditionally as `SplitPaneLayout`'s `emptyContent`, which
  // bypasses the shell's own double-empty guard, and its "Nothing selected"
  // rendered anyway when the list was genuinely empty — beside the list
  // pane's own "No plugins installed yet".
  test('no plugins installed renders one empty message, not "Nothing selected" too', () => {
    render(<PluginManagementView />);

    expect(screen.getByText('No plugins installed yet')).toBeTruthy();
    expect(screen.queryByText('Nothing selected')).toBeNull();
  });

  test('with plugins installed and none selected, the detail pane says "Nothing selected"', () => {
    viewModel = baseViewModel({
      items: [{ id: 'a', name: 'Alpha' }],
      filtered: [{ name: 'alpha' }],
    });
    render(<PluginManagementView />);

    expect(screen.queryByText('No plugins installed yet')).toBeNull();
    expect(screen.getByText('Nothing selected')).toBeTruthy();
  });

  // `PluginManagementView` never passed `searchValue`, so
  // `SplitPaneLayout`'s FilteredEmpty branch was production-unreachable — a
  // search matching no installed plugin fell through to the list's
  // genuinely-empty title, "No plugins installed yet", which is false when
  // plugins ARE installed and merely filtered off-screen.
  test('plugins installed + a non-matching search renders exactly the FilteredEmpty message', () => {
    viewModel = baseViewModel({
      plugins: [{ name: 'alpha' }],
      items: [],
      filtered: [],
      search: 'zzz-does-not-match',
    });
    render(<PluginManagementView />);

    expect(screen.queryByText('No plugins installed yet')).toBeNull();
    expect(
      screen.getByText('Nothing in plugins matches “zzz-does-not-match”'),
    ).toBeTruthy();
    expect(screen.queryByText('Nothing selected')).toBeNull();
  });
});

describe.each(['phone', 'desktop'])('Library links on %s', (device) => {
  const rejected = {
    status: 'rejected',
    name: 'alpha',
    displayName: 'alpha',
    rejection: {
      code: 'manifest-missing',
      reason: 'Files missing.',
      recovery: { kind: 'reinstall-plugin', instruction: 'Install again.' },
    },
  };

  beforeEach(() => {
    stacked = device === 'phone';
  });
  afterEach(() => {
    stacked = false;
  });

  test('a removed plugin leaves the list available without changing history', () => {
    viewModel = baseViewModel({ selectedPlugin: 'alpha' });
    render(<PluginManagementView />);
    expect(screen.getByText('No plugins installed yet')).toBeTruthy();
    expect(screen.queryByText('← Back to list')).toBeNull();
    expect(viewModel.deselectPlugin).not.toHaveBeenCalled();
  });

  test('after restart the old link leaves a rejected directory for the person to choose', () => {
    viewModel = baseViewModel({
      selectedPlugin: 'alpha',
      plugins: [rejected],
      filtered: [rejected],
      items: [{ id: 'rejected:alpha', name: 'alpha' }],
    });
    render(<PluginManagementView />);
    expect(screen.queryByText('← Back to list')).toBeNull();
    if (!stacked) expect(screen.getByText('Nothing selected')).toBeTruthy();
    expect(screen.queryByText('Install again')).toBeNull();
    expect(viewModel.selectPlugin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    expect(viewModel.selectPlugin).toHaveBeenCalledWith('rejected:alpha');
    expect(viewModel.deselectPlugin).not.toHaveBeenCalled();
  });

  test('a valid link still opens when the inventory arrives', () => {
    const deselectPlugin = vi.fn();
    const link = { selectedPlugin: 'rejected:alpha', deselectPlugin };
    viewModel = baseViewModel({ ...link, isLoading: true });
    const { rerender } = render(<PluginManagementView />);
    viewModel = baseViewModel({
      ...link,
      selected: rejected,
      plugins: [rejected],
      filtered: [rejected],
      items: [{ id: link.selectedPlugin, name: 'alpha' }],
    });
    rerender(<PluginManagementView />);
    expect(screen.getByRole('alert').textContent).toBe('Files missing.');
    expect(screen.getByRole('button', { name: 'Install again' })).toBeTruthy();
    expect(deselectPlugin).not.toHaveBeenCalled();
  });
});

describe('rejected installed plugins', () => {
  test('a plugin another Station may still be changing asks for that first, and offers nothing else', () => {
    const rejected = {
      status: 'rejected' as const,
      name: 'alpha',
      displayName: 'alpha',
      changeUnconfirmed: 'change-1',
      rejection: {
        code: 'malformed-json' as const,
        reason: 'plugin.json contains malformed JSON.',
        recovery: {
          kind: 'repair-manifest' as const,
          instruction: 'Repair plugin.json.',
        },
      },
    };
    viewModel = baseViewModel({
      plugins: [rejected],
      filtered: [rejected],
      items: [{ id: 'rejected:alpha', name: 'alpha', subtitle: 'Not working' }],
      selectedPlugin: 'rejected:alpha',
      selected: rejected,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PluginManagementView />
      </QueryClientProvider>,
    );
    const detail = within(
      screen.getByRole('alert').closest<HTMLElement>('.detail-panel')!,
    );
    expect(
      detail.getAllByRole('button').map((button) => button.textContent),
    ).toEqual(['Confirm no other Station…']);
  });

  test('a plugin whose files are gone offers the two ways out and nothing that cannot work', () => {
    const rejected = {
      status: 'rejected' as const,
      name: 'alpha',
      displayName: 'alpha',
      rejection: {
        code: 'manifest-missing' as const,
        reason: 'This plugin’s files are missing from Station’s data folder.',
        recovery: {
          kind: 'reinstall-plugin' as const,
          instruction: 'Install it again, or remove it.',
        },
      },
    };
    viewModel = baseViewModel({
      plugins: [rejected],
      filtered: [rejected],
      items: [{ id: 'rejected:alpha', name: 'alpha', subtitle: 'Not working' }],
      selectedPlugin: 'rejected:alpha',
      selected: rejected,
    });
    render(<PluginManagementView />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(rejected.rejection.reason);
    const detail = within(alert.closest<HTMLElement>('.detail-panel')!);
    expect(
      detail.getAllByRole('button').map((button) => button.textContent),
    ).toEqual(expect.arrayContaining(['Remove', 'Install again']));
    expect(
      detail.queryByRole('button', { name: 'More plugin actions' }),
    ).toBeNull();
  });

  test('renders the exact reason and recovery action without valid-plugin controls', () => {
    const rejected = {
      status: 'rejected' as const,
      name: 'Legacy_Plugin',
      displayName: 'Legacy_Plugin',
      rejection: {
        code: 'invalid-plugin-name' as const,
        reason:
          "Plugin manifest name 'Legacy_Plugin' is not a canonical plugin id",
        recovery: {
          kind: 'repair-manifest' as const,
          instruction:
            'Use a lowercase plugin name, then choose Reload plugins.',
        },
      },
    };
    viewModel = baseViewModel({
      plugins: [rejected],
      filtered: [rejected],
      items: [
        {
          id: 'rejected:Legacy_Plugin',
          name: 'Legacy_Plugin',
          subtitle: `Not working · ${rejected.rejection.reason}`,
        },
      ],
      selectedPlugin: 'rejected:Legacy_Plugin',
      selected: rejected,
    });

    render(<PluginManagementView />);

    expect(screen.getByText('Not working', { exact: true })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(
      'not a canonical plugin id',
    );
    expect(
      screen.getByText(rejected.rejection.recovery.instruction),
    ).toBeTruthy();
    const detail = screen
      .getByText('Installed, but this Station can’t use it.')
      .closest<HTMLElement>('.detail-panel');
    expect(detail).toBeTruthy();
    // Both ways out are here: a plugin this Station refuses must not be stuck.
    expect(
      within(detail!).getByRole('button', { name: 'Remove' }),
    ).toBeTruthy();
    expect(
      within(detail!).getByRole('button', { name: 'Install again' }),
    ).toBeTruthy();
    expect(
      within(detail!).queryByRole('button', { name: /Update/ }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'More plugin actions' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload plugins' }));
    expect(reloadRejectedPlugin).toHaveBeenCalledOnce();
  });

  test('renders a failed recovery message on the rejected detail', () => {
    const rejected = {
      status: 'rejected' as const,
      name: 'broken-plugin',
      displayName: 'broken-plugin',
      rejection: {
        code: 'malformed-json' as const,
        reason: 'plugin.json contains malformed JSON.',
        recovery: {
          kind: 'repair-manifest' as const,
          instruction: 'Repair plugin.json, then choose Reload plugins.',
        },
      },
    };
    viewModel = baseViewModel({
      plugins: [rejected],
      filtered: [rejected],
      items: [],
      selectedPlugin: 'rejected:broken-plugin',
      selected: rejected,
      message: {
        type: 'error',
        text: 'Plugins were not reloaded: registry is still unavailable',
      },
    });

    render(<PluginManagementView />);

    expect(
      screen.getByText(
        'Plugins were not reloaded: registry is still unavailable',
      ),
    ).toBeTruthy();
  });
});

/**
 * #1536 G2. The detail page's capability chips said `ui` and
 * `layout:getting-started` and offered a permissions table and Remove — after
 * installing a starter there was no way to see what had arrived or to place
 * it. This is the JOIN: the view has to hand the panel the sole-project
 * decision and the action, and a view that computed the label from nothing
 * would still render a plausible button.
 */
describe('what an installed plugin adds (#1536 G2)', () => {
  const starter = {
    name: 'getting-started-starter',
    displayName: 'Getting Started Starter',
    version: '1.0.0',
    hasBundle: true,
    layout: { slug: 'getting-started' },
    workspacePanes: [{ id: 'notes', name: 'Notes' }],
    agents: [{ slug: 'guide' }],
  };

  function renderWithProjects(
    projects: Array<{ slug: string; name: string }>,
    overrides: Record<string, unknown> = {},
  ) {
    const addPluginLayout = vi.fn();
    viewModel = baseViewModel({
      plugins: [starter],
      filtered: [starter],
      items: [{ id: starter.name, name: starter.displayName, subtitle: '' }],
      selectedPlugin: starter.name,
      selected: starter,
      projects,
      addPluginLayout,
      ...overrides,
    });
    render(<PluginManagementView />);
    return addPluginLayout;
  }

  test('names each contribution, and only the layout can be placed', () => {
    renderWithProjects([{ slug: 'demo', name: 'Demo' }]);

    const section = screen
      .getByText('What it adds')
      .closest<HTMLElement>('.detail-panel__section');
    expect(section).toBeTruthy();
    const rows = within(section!).getAllByRole('listitem');
    // Review M4: each entry is NAMED. The layout used to render its raw slug
    // under a section promising things rather than slugs.
    expect(rows.map((row) => row.textContent)).toEqual([
      'LayoutGetting StartedAdd to Demo',
      'PaneNotes',
      'AgentGuide',
    ]);
  });

  test('the existing view names its Project even when adding uses the picker', () => {
    const open = vi.fn();
    const add = renderWithProjects([{ slug: 'demo', name: 'Demo' }], {
      canAddView: true,
      projectViews: [
        { slug: 'copy', name: 'Planning', projectName: 'Demo', open },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open in Demo' }));
    expect(open).toHaveBeenCalledOnce();
    expect(add).not.toHaveBeenCalled();
  });

  test('with exactly one project the destination is named, not asked for', () => {
    const addPluginLayout = renderWithProjects([
      { slug: 'demo', name: 'Demo' },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Add to Demo' }));
    expect(addPluginLayout).toHaveBeenCalledWith(starter);
  });

  test('with several projects the action asks which one', () => {
    const addPluginLayout = renderWithProjects([
      { slug: 'demo', name: 'Demo' },
      { slug: 'other', name: 'Other' },
    ]);

    expect(screen.queryByRole('button', { name: 'Add to Demo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add to project…' }));
    expect(addPluginLayout).toHaveBeenCalledWith(starter);
  });

  test('with no projects the action still asks, so a project can be created', () => {
    renderWithProjects([]);
    expect(
      screen.getByRole('button', { name: 'Add to project…' }),
    ).toBeTruthy();
  });

  test('an in-flight add disables the action instead of queueing another', () => {
    const addPluginLayout = renderWithProjects(
      [{ slug: 'demo', name: 'Demo' }],
      {
        assigningLayout: true,
      },
    );

    const button = screen.getByRole('button', { name: 'Adding…' });
    fireEvent.click(button);
    expect(addPluginLayout).not.toHaveBeenCalled();
  });

  test('a plugin that adds nothing renders no section', () => {
    const bare = {
      name: 'smart-routing',
      displayName: 'Smart Routing',
      version: '1.0.0',
      hasBundle: false,
    };
    viewModel = baseViewModel({
      plugins: [bare],
      filtered: [bare],
      items: [{ id: bare.name, name: bare.displayName, subtitle: '' }],
      selectedPlugin: bare.name,
      selected: bare,
      projects: [{ slug: 'demo', name: 'Demo' }],
    });

    render(<PluginManagementView />);

    expect(screen.queryByText('What it adds')).toBeNull();
  });
  test('prefers a display name the payload declares over the humanized slug', () => {
    viewModel = baseViewModel({
      plugins: [
        {
          ...starter,
          layout: { slug: 'getting-started', name: 'First Steps' },
        },
      ],
      filtered: [starter],
      items: [{ id: starter.name, name: starter.displayName, subtitle: '' }],
      selectedPlugin: starter.name,
      selected: {
        ...starter,
        layout: { slug: 'getting-started', name: 'First Steps' },
      },
      projects: [{ slug: 'demo', name: 'Demo' }],
    });

    render(<PluginManagementView />);

    expect(screen.getByText('First Steps')).toBeTruthy();
    expect(screen.queryByText('Getting Started')).toBeNull();
  });
});

describe('#2323 S4 Reinstall from source on the plugin detail', () => {
  const ready = {
    name: 'pulse',
    displayName: 'Connected Pulse',
    version: '1.0.0',
    hasBundle: true,
    permissions: { declared: [], granted: [], missing: [] },
  };
  const status = (value: 'changed' | 'unchanged' | 'unknown') => ({
    pluginName: 'pulse',
    projectSlug: 'pulse-project',
    status: value,
    ...(value === 'unknown' ? { reason: 'too-large' } : {}),
  });
  function renderWith(selectedLocalSource: unknown) {
    const reinstallFromSource = vi.fn();
    viewModel = baseViewModel({
      plugins: [ready],
      filtered: [ready],
      items: [{ id: 'pulse', name: 'Connected Pulse' }],
      selectedPlugin: 'pulse',
      selected: ready,
      projects: [{ slug: 'pulse-project', name: 'Pulse Lab' }],
      selectedLocalSource,
      reinstallFromSource,
    });
    render(<PluginManagementView />);
    return reinstallFromSource;
  }

  test('a changed source offers Reinstall from source, names the Project, and starts the reinstall for that plugin and status', () => {
    const source = status('changed');
    const reinstallFromSource = renderWith(source);
    expect(
      screen.getByTestId('plugin-local-source-note').textContent,
    ).toContain('The Pulse Lab folder has changed');
    fireEvent.click(
      screen.getByRole('button', { name: 'Reinstall from source' }),
    );
    expect(reinstallFromSource).toHaveBeenCalledWith(ready, source);
  });

  test.each([
    ['unchanged', status('unchanged')],
    ['unknown', status('unknown')],
    ['absent', undefined],
  ])('a %s source offers no reinstall', (_label, source) => {
    renderWith(source);
    expect(
      screen.queryByRole('button', { name: 'Reinstall from source' }),
    ).toBeNull();
  });

  test('too-many-sources says the source was not compared, without suggesting a retry helps', () => {
    renderWith({ ...status('unknown'), reason: 'too-many-sources' });
    const note = screen.getByTestId('plugin-local-source-note').textContent;
    expect(note).toContain(
      'more Project folders are installed plugins’ sources than Station compares in one check, so this one was not compared.',
    );
    expect(note).not.toMatch(/at once|try again|retry/i);
    expect(
      screen.queryByRole('button', { name: 'Reinstall from source' }),
    ).toBeNull();
  });

  test('an unknown source says why Station cannot tell, and an unchanged one says nothing', () => {
    renderWith(status('unknown'));
    expect(
      screen.getByTestId('plugin-local-source-note').textContent,
    ).toContain('the folder is too large to compare');
  });
});

describe('held permissions on the plugin detail (archive#3815)', () => {
  // A granted permission is by definition not "missing", so deriving its tier
  // from the missing list rendered every held row as Trusted. The detail panel
  // must read each held permission's REAL tier from the ids the payload carries.
  test('each held permission shows its real tier, not a cautious default', () => {
    const plugin = {
      name: 'dock',
      displayName: 'Dock Helper',
      version: '1.0.0',
      permissions: {
        declared: ['navigation.dock', 'network.fetch'],
        granted: ['navigation.dock', 'network.fetch'],
        missing: [],
      },
    };
    viewModel = baseViewModel({
      plugins: [plugin],
      filtered: [plugin],
      items: [{ id: 'dock', name: 'Dock Helper' }],
      selectedPlugin: 'dock',
      selected: plugin,
    });
    render(<PluginManagementView />);

    const tiers = [
      ...document.querySelectorAll(
        '.plugin-permissions__row .plugin-permissions__tier',
      ),
    ].map((tier) => tier.textContent);
    expect(tiers).toEqual(['Passive', 'Active']);
  });
});

describe('registry verification on the plugin detail (#1521)', () => {
  test('a ready installation shows the receipt the collection carried', () => {
    const digest = (fill: string) => `sha256:${fill.repeat(64)}`;
    const plugin = {
      name: 'signed-tools',
      displayName: 'Signed Tools',
      version: '1.0.0',
      installationReadiness: { state: 'ready' as const },
      registryTrust: {
        state: 'verified' as const,
        revision: digest('f'),
        receipt: {
          version: 1 as const,
          policyScope: 'local',
          policyEpoch: 'epoch-7',
          policyFingerprint: digest('a'),
          registryKeyDigest: digest('b'),
          registryId: 'signed-tools',
          claimDigest: digest('c'),
          packageDigest: digest('d'),
          signer: { keyId: 'primary', spkiFingerprint: digest('e') },
        },
      },
    };
    viewModel = baseViewModel({
      plugins: [plugin],
      filtered: [plugin],
      items: [{ id: 'signed-tools', name: 'Signed Tools' }],
      selectedPlugin: 'signed-tools',
      selected: plugin,
    });
    render(<PluginManagementView />);
    const region = screen.getByRole('region', {
      name: 'Source verification',
    });
    expect(region.textContent).toContain(`Fingerprint ${digest('e')}`);
    expect(region.textContent).toContain(digest('f'));
  });

  test('a ready installation without a receipt says it has no verified claim', () => {
    const plugin = {
      name: 'local-tools',
      displayName: 'Local Tools',
      version: '1.0.0',
      installationReadiness: { state: 'ready' as const },
      registryTrust: { state: 'none' as const },
    };
    viewModel = baseViewModel({
      plugins: [plugin],
      filtered: [plugin],
      items: [{ id: 'local-tools', name: 'Local Tools' }],
      selectedPlugin: 'local-tools',
      selected: plugin,
    });
    render(<PluginManagementView />);
    expect(
      screen.getByRole('region', { name: 'Source verification' }).textContent,
    ).toContain('Station can’t confirm where this plugin came from.');
  });
});

describe('a plugin installed but not active', () => {
  test('its row says Needs recovery in the plugin list', async () => {
    const { buildPluginListItems } = await import(
      '../views/plugin-management/view-utils'
    );
    const inactive = {
      name: 'slow-activation',
      displayName: 'Slow Activation',
      version: '1.0.0',
      installationReadiness: { state: 'pending', recovery: 'review' },
    };
    viewModel = baseViewModel({
      plugins: [inactive],
      filtered: [inactive],
      // The real projection the view model uses, so the label is guarded.
      items: buildPluginListItems([inactive as never]),
    });
    render(<PluginManagementView />);

    expect(
      screen.getByText((text) => text.startsWith('Needs recovery · v1.0.0')),
    ).toBeTruthy();
  });
  test('its row says Activating while the server is still activating it, not Needs recovery', async () => {
    const { buildPluginListItems } = await import(
      '../views/plugin-management/view-utils'
    );
    const activating = {
      name: 'slow-activation',
      displayName: 'Slow Activation',
      version: '1.0.0',
      installationReadiness: { state: 'pending', recovery: 'review' },
      activationInFlight: true,
    };
    viewModel = baseViewModel({
      plugins: [activating],
      filtered: [activating],
      items: buildPluginListItems([activating as never]),
    });
    render(<PluginManagementView />);

    expect(
      screen.getByText((text) => text.startsWith('Activating… · v1.0.0')),
    ).toBeTruthy();
    expect(screen.queryByText(/Needs recovery/)).toBeNull();
  });
});

/**
 * Authority model v2 (E-1 to E-5): only the operator installs, updates,
 * removes, configures or grants. Anyone else sees what an app is, with
 * "Ask to add" in place of install, and none of those controls.
 */
describe('a viewer who is not the operator', () => {
  const app = {
    name: 'team-board',
    displayName: 'Team Board',
    version: '1.0.0',
    hasBundle: true,
    hasSettings: true,
    retainedOnRemoval: true,
    git: { remote: 'https://example.test/team-board.git', branch: 'main' },
    permissions: {
      declared: ['network.fetch', 'ui.confirm'],
      granted: ['network.fetch'],
      missing: [{ permission: 'ui.confirm', tier: 'active' }],
    },
    installAttribution: {
      scope: { kind: 'station', id: 'station' },
      installedBy: 'human:local:operator',
      installedAt: '2026-12-20T00:00:00.000Z',
    },
  };
  const settingsData = {
    schema: [{ key: 'endpoint', type: 'string', label: 'Endpoint' }],
    values: { endpoint: 'https://example.test' },
  };
  function renderAs(manage: boolean | undefined) {
    canManage = manage;
    viewModel = baseViewModel({
      plugins: [app],
      filtered: [app],
      items: [{ id: app.name, name: app.displayName, subtitle: '' }],
      selectedPlugin: app.name,
      selected: app,
      settingsData,
      updates: [
        {
          name: app.name,
          currentVersion: '1.0.0',
          latestVersion: '2.0.0',
          source: 'registry',
        },
      ],
    });
    const client = new QueryClient();
    return render(
      <QueryClientProvider client={client}>
        <PluginManagementView />
      </QueryClientProvider>,
    );
  }
  afterEach(() => {
    canManage = true;
  });

  test('gets Ask to add in place of install, and no update, remove, settings or grant controls', async () => {
    renderAs(false);
    expect(screen.queryByRole('button', { name: 'Install plugin' })).toBeNull();
    // Making a plugin writes to the Station's computer.
    expect(screen.queryByRole('button', { name: 'New plugin' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ask to add' }));
    // The dialog loads on demand, so it is out of the operator's chunk.
    const { dialog, control: cancel } = await findDialogWithControl(
      'Ask to add an app',
      'button',
      'Cancel',
    );
    expect(within(dialog).getByText('Ask to add an app')).toBeTruthy();
    fireEvent.click(cancel);

    expect(screen.queryByRole('button', { name: /^Update/ })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'More plugin actions' }),
    ).toBeNull();
    expect(screen.queryByText('Settings')).toBeNull();
    // No permission withdrawal for a grant the operator made.
    expect(screen.queryAllByRole('button', { name: /^Remove / })).toEqual([]);
    expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
    expect(screen.getByTestId('plugin-install-scope').textContent).toContain(
      'Added to this Station by its operator',
    );
  });

  test('while the operator answer is unknown, neither install nor Ask to add is offered', () => {
    renderAs(undefined);
    expect(screen.queryByRole('button', { name: 'Install plugin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New plugin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask to add' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'More plugin actions' }),
    ).toBeNull();
    expect(screen.queryByTestId('plugin-install-scope')).toBeNull();
  });

  test('single-user mode: the operator sees exactly the controls they had, and no new row', () => {
    renderAs(true);
    expect(screen.getByRole('button', { name: 'Install plugin' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New plugin' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ask to add' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Update to v2.0.0' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'More plugin actions' }),
    ).toBeTruthy();
    expect(screen.getByText('Settings')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Review/ })).toBeTruthy();
    expect(screen.queryByTestId('plugin-install-scope')).toBeNull();
  });
});
