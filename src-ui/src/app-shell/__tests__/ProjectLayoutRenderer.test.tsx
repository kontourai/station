/**
 * @vitest-environment jsdom
 */

import {
  createWorkspaceCodingDiffPaneInstance,
  createWorkspaceCodingFileBrowserPaneInstance,
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
} from '@kontourai/station-contracts/workspace-coding-panels';
import { paneAdaptationFromLayoutTab } from '@kontourai/station-contracts/workspace-pane-layout-adapter';
import { act, render, screen, within } from '@testing-library/react';
import { type ReactNode, useEffect } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { navigationStore } from '../../contexts/navigation-store';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { createBrowserPreviewPaneInstance } from '../../workspace-panes/browserPreviewPaneInstance';
import { createFilePreviewPaneInstance } from '../../workspace-panes/filePreviewPaneInstance';
import { workspacePaneHostScopeKey } from '../../workspace-panes/workspacePaneHostNavigation';
import { requestCenterChatPage } from '../chat-placement';

const layoutQueryMock = vi.fn();

const catalogMock = vi.fn();
const navigationMock = vi.hoisted(() => ({
  navigate: vi.fn(),
  setLayout: vi.fn(),
  setDockState: vi.fn(),
  updateParams: vi.fn(),
  openFilePreviewIntent: null,
}));
const { hostMock, hostEffectMock, mobileMock } = vi.hoisted(() => ({
  hostMock: vi.fn(),
  // archive#3794: the real controller runs its availability sweep, its
  // lifecycle-context capture and its authoritative-catalog replacement from
  // dep arrays naming exactly these five inputs
  // (`workspacePaneHostController.ts` — the sweep at its
  // `[operationalAvailability, operationalEventContext, persistenceStatus,
  // state.document]`, the capture at `[operationalEventContext,
  // state.document]`, the replacement at `[..., onInstanceRemoved,...]`).
  // Counting one effect over the same inputs here states the cost in the
  // units the defect is measured in: renders that change nothing must not
  // re-run host work.
  hostEffectMock: vi.fn(),
  mobileMock: vi.fn(() => false),
}));
const codingChatPaneMock = vi.hoisted(() => vi.fn());
const chatWorkspaceLayoutMock = vi.hoisted(() => vi.fn());
const telemetryTrackMock = vi.hoisted(() => vi.fn());
const trustedPluginLayoutMock = vi.hoisted(() => vi.fn());
const pluginBoundaryMock = vi.hoisted(() => vi.fn());
/** Every call to a layout-PLACEMENT seam, in call order. Asserted empty by the
 *  unplaced-Review case; hoisted because the SDK mock factory closes over it. */

vi.mock('../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(['browser-experience']),
}));

vi.mock('../../../../packages/sdk/src/hooks', async (original) => ({
  ...(await original<typeof import('../../../../packages/sdk/src/hooks')>()),
  useNavigation: () => ({ navigate: vi.fn() }),
}));

vi.mock('@kontourai/station-sdk', async (original) => ({
  FullScreenError: ({ description }: { description: string }) => (
    <div>{description}</div>
  ),
  LayoutHeader: (await original<typeof import('@kontourai/station-sdk')>())
    .LayoutHeader,
  // The REAL class, because `isLayoutRecordAbsent` discriminates on
  // `instanceof` AND on `status`, and the carve-out cases below build their
  // error with the real layout fetcher (#2708 A-2): a stand-in class would
  // make that error miss the `instanceof` and pass for the wrong reason.
  StationHttpError: (
    await vi.importActual<typeof import('@kontourai/station-sdk/client')>(
      '@kontourai/station-sdk/client',
    )
  ).StationHttpError,
  telemetry: { track: telemetryTrackMock },
  // The Browser launcher's default transport; never called by these tests.
  authenticatedFetch: vi.fn(),
  // The rail's Diff badge reads the git status passively; unknown here.
  useGitStatusQuery: () => ({ data: undefined }),
  useProjectLayoutQuery: (...args: unknown[]) => {
    const result = layoutQueryMock(...args);
    return result?.data
      ? {
          ...result,
          data: {
            ...result.data,
            id: result.data.id ?? `layout:${String(args[1])}`,
          },
        }
      : result;
  },
  useFlowDefinitionsQuery: () => ({ data: { initialized: false } }),
}));

vi.mock('../../workspace-panes/CodingChatPane', async (original) => ({
  // The Chat position's effects are the stack's own (`CodingWorkbench`), run
  // for real against this file's navigation mock.
  ...(await original<typeof import('../../workspace-panes/CodingChatPane')>()),
  CodingChatPane: (props: unknown) => {
    codingChatPaneMock(props);
    return <div>Coding chat pane</div>;
  },
}));
vi.mock('../../workspace-panes/ChatWorkspaceLayout', () => ({
  ChatWorkspaceLayout: (props: unknown) => {
    chatWorkspaceLayoutMock(props);
    return <div>Chat workspace rendered</div>;
  },
}));
vi.mock('../../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useIsMobile')>()),
  useIsMobile: () => mobileMock(),
  // A phone-sized viewport folds the dock to one region, so its Coding Chat
  // page is the dock, not the centre (`resolveLayoutChatPlacement`).
  useDockFoldsToOneRegion: () => mobileMock(),
  // The workbench reads the pointer for the folded inbox's edge (#3046).
  useDockSlotDevice: () => ({
    viewportWidth: mobileMock() ? 390 : 1280,
    coarsePointer: mobileMock(),
  }),
}));
// The Coding stack's Chat page mounts Station's one Chat controller; this
// file is about the pane host beside it, so Chat is a marker that records
// what it was handed.
const chatWorkspacePaneMock = vi.hoisted(() => vi.fn());
vi.mock('../../components/chat-dock/ChatDock', () => ({
  ChatWorkspacePane: (props: Record<string, unknown>) => {
    chatWorkspacePaneMock(props);
    return <div data-testid="coding-center-chat">Center chat</div>;
  },
}));
const stackShortcuts = vi.hoisted(
  () =>
    new Map<
      string,
      { key: string; modifiers: string[]; handler: () => void }
    >(),
);
vi.mock('../../hooks/useKeyboardShortcut', () => ({
  useKeyboardShortcut: (
    id: string,
    key: string,
    modifiers: string[],
    _description: string,
    handler: () => void,
  ) => {
    stackShortcuts.set(id, { key, modifiers, handler });
  },
}));
vi.mock('../../contexts/KeyboardShortcutsContext', async (original) => ({
  ...(await original<
    typeof import('../../contexts/KeyboardShortcutsContext')
  >()),
  useKeyboardShortcuts: () => ({ isMac: true }),
}));
const terminalMounts = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../components/coding-layout/CodingTerminalPane', async () => {
  const { useEffect } = await import('react');
  return {
    CodingTerminalPane: ({ workingDir }: { workingDir: string }) => {
      useEffect(() => {
        terminalMounts.count += 1;
      }, []);
      return <div>Terminal pane {workingDir}</div>;
    },
  };
});
vi.mock('../../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => navigationMock;
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});
vi.mock('../../hooks/useDerivedSessions', () => ({
  useDerivedSessions: () => [],
}));
vi.mock('../../components/coding-layout/CodingInspectorPanel', () => ({
  WorkflowPlanInspectorContent: () => <div>Plan pane</div>,
  ReadinessInspectorContent: () => <div>Readiness pane</div>,
  TrustInspectorContent: () => <div>Trust pane</div>,
}));
vi.mock('../../workspace-panes/resolvedWorkspacePaneCatalog', () => ({
  useResolvedWorkspacePaneCatalog: (...args: unknown[]) => {
    const catalog = catalogMock(...args);
    return { ...catalog, registeredEntries: catalog?.entries ?? [] };
  },
}));
vi.mock(
  '../../workspace-panes/workspacePaneRendererSelection',
  async (original) => ({
    ...(await original<
      typeof import('../../workspace-panes/workspacePaneRendererSelection')
    >()),
    resolveClientTrustedPluginLayout: trustedPluginLayoutMock,
  }),
);
vi.mock('../../workspace-panes/PluginWorkspacePaneSDKBoundary', () => ({
  PluginWorkspacePaneSDKBoundary: ({ children, ...identity }: any) => {
    pluginBoundaryMock(identity);
    return children;
  },
}));
vi.mock('../../workspace-panes/useWorkspacePaneBoundIdentity', () => ({
  useWorkspacePaneBoundIdentity: (instance: {
    boundContext?: { projectId?: string; layoutId?: string };
  }) => ({
    state: 'resolved' as const,
    project: {
      id: instance.boundContext?.projectId ?? 'project-uuid',
      slug: 'project-route',
    },
    ...(instance.boundContext?.layoutId
      ? {
          layout: {
            id: instance.boundContext.layoutId,
            slug: 'coding',
            projectSlug: 'project-route',
            type: 'coding',
            name: 'Coding',
          },
        }
      : {}),
  }),
}));
vi.mock('../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../../contexts/ApiBaseContext')>()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../platform/native', () => ({
  nativePlatformPromise: new Promise(() => {}),
}));
const showSurfaceMock = vi.fn();
vi.mock('../../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurfaceMock,
}));
vi.mock('../../workspace-panes/WorkspacePaneHost', () => ({
  WorkspacePaneHost: ({
    document,
    renderPane,
    compact,
    operationalAvailability,
    operationalEventContext,
    admitRestoredInstance,
    onInstanceRemoved,
    presentationLabel,
    ...props
  }: {
    document: { instances: readonly unknown[]; scope: { projectId: string } };
    renderPane: (instance: unknown) => ReactNode;
    compact?: boolean;
    operationalAvailability?: unknown;
    operationalEventContext?: unknown;
    admitRestoredInstance?: unknown;
    onInstanceRemoved?: unknown;
    presentationLabel?: unknown;
  }) => {
    hostMock({
      document,
      renderPane,
      compact,
      operationalAvailability,
      operationalEventContext,
      admitRestoredInstance,
      onInstanceRemoved,
      presentationLabel,
      ...props,
    });
    useEffect(() => {
      hostEffectMock({
        document,
        operationalAvailability,
        operationalEventContext,
        admitRestoredInstance,
        onInstanceRemoved,
        presentationLabel,
      });
    }, [
      document,
      operationalAvailability,
      operationalEventContext,
      admitRestoredInstance,
      onInstanceRemoved,
      presentationLabel,
    ]);
    return (
      <div>
        Hosted {document.scope.projectId}; instances {document.instances.length}
        ; compact {compact ? 'yes' : 'no'}
        {document.instances.map((instance, index) => (
          <div key={index}>{renderPane(instance)}</div>
        ))}
      </div>
    );
  },
}));
vi.mock('../../components/coding-layout/FileTreePanel', () => ({
  FileTreePanel: ({
    workingDir,
    onFileSelect,
  }: {
    workingDir: string;
    onFileSelect: (intent: { projectSlug: string; path: string }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onFileSelect({ projectSlug: 'project-route', path: 'src/app.ts' })
      }
    >
      Files pane {workingDir}
    </button>
  ),
}));
vi.mock('../../components/coding-layout/DiffPanel', () => ({
  DiffPanel: ({ workingDir }: { workingDir: string }) => (
    <div>Diff pane {workingDir}</div>
  ),
}));
vi.mock('../../components/coding-layout/BranchToolbar', () => ({
  BranchToolbar: () => <div>Branch toolbar</div>,
}));
vi.mock('../../components/coding-layout/PullRequestsPanel', () => ({
  PullRequestsPanel: ({ projectSlug }: { projectSlug: string }) => (
    <div>Pull requests pane {projectSlug}</div>
  ),
  CurrentBranchPullRequestLine: () => null,
}));
vi.mock('../../components/TasksLayout', () => ({
  TasksLayout: () => <div>Tasks rendered</div>,
}));
vi.mock('../../components/session/SessionBoardLayout', () => ({
  SessionBoardLayout: ({ projectSlug }: { projectSlug: string }) => (
    <div>Session board rendered for {projectSlug}</div>
  ),
}));
vi.mock('../../components/review/ReviewLayout', () => ({
  ReviewLayout: ({ projectSlug }: { projectSlug: string }) => (
    <div>Review rendered for {projectSlug}</div>
  ),
}));
vi.mock('../../views/LayoutView', () => ({
  LayoutView: () => <div>Current layout view</div>,
}));

// The mocked class above — the same constructor `isLayoutRecordAbsent`
// compares against at runtime, so `instanceof` really discriminates here.
import { StationHttpError } from '@kontourai/station-sdk';
import {
  ProjectLayoutRenderer,
  resolveBuiltinCodingPanePopOut,
} from '../ProjectLayoutRenderer';

describe('ProjectLayoutRenderer', () => {
  afterEach(() => {
    deviceSettingsStore.resetMany([
      'developerToolsEnabled',
      'experimentalFlowEnabled',
      'experimentalReadinessEnabled',
      'experimentalTrustEnabled',
    ]);
    navigationStore.navigate('/', { pane: null, paneScope: null });
  });

  test('the stored Coding address opens Chats filtered to the owning project', () => {
    navigationMock.navigate.mockClear();
    catalogMock.mockClear();
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="code" />);

    expect(navigationMock.navigate).toHaveBeenCalledWith(
      '/chats',
      { project: 'demo' },
      { replace: true },
    );
    expect(catalogMock).not.toHaveBeenCalled();
  });

  test('a saved Coding view link keeps its selected chat in the replacement entry', () => {
    navigationMock.navigate.mockClear();
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    window.history.replaceState(
      {},
      '',
      '/projects/demo/layouts/code?chat=conv-1',
    );

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="code" />);

    expect(navigationMock.navigate).toHaveBeenCalledWith(
      '/chats/conv-1',
      { project: 'demo', chat: null },
      { replace: true },
    );
  });

  test('dispatches the session-board layout type to the SessionBoardLayout adapter', () => {
    layoutQueryMock.mockReturnValue({
      data: { type: 'session-board', config: {} },
    });

    render(
      <ProjectLayoutRenderer projectSlug="demo" layoutSlug="session-board" />,
    );

    expect(screen.getByText('Session board rendered for demo')).toBeTruthy();
  });

  test('dispatches the review layout type to the ReviewLayout adapter (#2065)', () => {
    layoutQueryMock.mockReturnValue({ data: { type: 'review', config: {} } });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="review" />);

    expect(screen.getByText('Review rendered for demo')).toBeTruthy();
  });

  test('a missing layout retains the missing-layout surface', () => {
    // The scope line. `coding` and `tasks` read persisted configuration, so an
    // absent record is not an empty one for them; if this ever goes green the
    // fallback has generalized past what its docblock claims.
    layoutQueryMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new StationHttpError(404, 'Layout not found'),
    });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />);

    expect(screen.getByText('Current layout view')).toBeTruthy();
  });

  test('keeps a plugin-contributed review type on its declared component path', () => {
    // The `review` string alone is a label. A contributed layout carrying it
    // must still render its own declared tabs, exactly as `chat` does below —
    // otherwise adding the builtin kind silently hijacks a plugin's layout.
    layoutQueryMock.mockReturnValue({
      data: {
        type: 'review',
        config: {},
        catalogContribution: { provenance: { origin: 'plugin' } },
      },
    });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="review" />);

    expect(screen.getByText('Current layout view')).toBeTruthy();
    expect(screen.queryByText('Review rendered for demo')).toBeNull();
  });

  test('dispatches existing chat layouts to the shared Chat workspace placement', () => {
    layoutQueryMock.mockReturnValue({ data: { type: 'chat', config: {} } });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="chat" />);

    expect(screen.getByText('Chat workspace rendered')).toBeTruthy();
    expect(chatWorkspaceLayoutMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectSlug: 'demo', layoutSlug: 'chat' }),
    );
  });

  test('dispatches a Station-owned tabbed chat layout to the shared Chat workspace placement', () => {
    layoutQueryMock.mockReturnValue({
      data: {
        type: 'chat',
        config: {
          tabs: [{ id: 'chat', component: 'chat' }],
        },
      },
    });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="chat" />);

    expect(screen.getByText('Chat workspace rendered')).toBeTruthy();
    expect(screen.queryByText('Current layout view')).toBeNull();
    expect(chatWorkspaceLayoutMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectSlug: 'demo', layoutSlug: 'chat' }),
    );
  });

  test('keeps a plugin-contributed chat type on its declared component path', () => {
    layoutQueryMock.mockReturnValue({
      data: {
        type: 'chat',
        config: {
          tabs: [
            {
              id: 'workspace',
              component: {
                kind: 'plugin-component',
                name: 'minimal-workspace',
              },
            },
          ],
        },
        catalogContribution: {
          id: 'plugin:minimal-layout:minimal',
          version: '1.0.0',
          sourceIdentity: {
            id: 'minimal-layout',
            kind: 'local',
            source: 'plugins/minimal-layout',
          },
          provenance: { origin: 'plugin', pluginId: 'minimal-layout' },
        },
      },
    });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="minimal" />);

    expect(screen.getByText('Current layout view')).toBeTruthy();
    expect(screen.queryByText('Chat workspace rendered')).toBeNull();
  });

  test('keeps a persisted plugin chat layout without catalog provenance on its declared component path', () => {
    layoutQueryMock.mockReturnValue({
      data: {
        type: 'chat',
        config: {
          plugin: 'knowledge-docs-starter',
          tabs: [
            {
              id: 'library',
              component: {
                kind: 'plugin-component',
                name: 'library',
              },
            },
          ],
        },
      },
    });

    render(
      <ProjectLayoutRenderer projectSlug="demo" layoutSlug="knowledge-docs" />,
    );

    expect(screen.getByText('Current layout view')).toBeTruthy();
    expect(screen.queryByText('Chat workspace rendered')).toBeNull();
  });

  test('awaits bounded typed pop-out results without exposing native details', async () => {
    const coding = paneAdaptationFromLayoutTab(
      {
        id: 'coding',
        label: 'Coding',
        component: { kind: 'builtin-component', name: 'coding' },
      },
      {
        layoutSlug: 'workspace',
        instanceScope: 'project:project-uuid:source:builtin:coding',
        modeContextRequirement: { project: true, source: true },
        boundContext: {
          projectId: 'project-uuid',
          sourceId: 'builtin:coding',
        },
      },
    )!;
    const openWorkspacePanePopOut = vi.fn(async () => ({
      status: 'ok' as const,
      value: undefined,
    }));
    const native = {
      capability: () => ({
        id: 'workspace-pane-pop-out' as const,
        state: 'enabled' as const,
        reason: 'fixture',
      }),
      openWorkspacePanePopOut,
    };
    const input = {
      entries: [
        {
          descriptor: coding.descriptor,
          instance: coding.instance,
          availability: {
            state: 'available' as const,
            reason: { code: 'ready' as const, source: 'resolver' as const },
          },
        },
      ],
      native,
      projectId: 'project-uuid',
      projectSlug: 'project-route',
      layoutSlug: 'workspace',
    };

    const fixed = resolveBuiltinCodingPanePopOut({
      ...input,
      instance: coding.instance,
    });
    expect(fixed.state).toBe('supported');
    if (fixed.state !== 'supported') throw new Error('expected fixed support');
    await expect(fixed.request(coding.instance)).resolves.toEqual({
      status: 'opened',
    });
    expect(openWorkspacePanePopOut).toHaveBeenCalledWith({
      projectId: 'project-uuid',
      projectSlug: 'project-route',
      layoutId: 'workspace',
      descriptorId: coding.instance.descriptorId,
      instanceId: coding.instance.instanceId,
    });

    openWorkspacePanePopOut.mockResolvedValueOnce({
      status: 'unsupported',
      command: 'open-workspace-pane-pop-out',
      reason: 'native platform details must not reach the command surface',
    } as never);
    await expect(fixed.request(coding.instance)).resolves.toEqual({
      status: 'unavailable',
    });

    openWorkspacePanePopOut.mockRejectedValueOnce(
      new Error('native route /private/path rejected'),
    );
    await expect(fixed.request(coding.instance)).resolves.toEqual({
      status: 'failed',
    });

    const filePreview = createFilePreviewPaneInstance(
      {
        version: '1.0',
        projectSlug: 'project-route',
        path: 'src/local.ts',
        wrap: true,
      },
      'project-uuid',
      'c'.repeat(32),
    )!;
    const browserPreview = createBrowserPreviewPaneInstance(
      {
        version: '2.0',
        projectId: 'project-uuid',
        browserSessionId: 'bs_0f8f7c1e-9a41-4f2b-9d4a-2b8b1c0e5a77',
        updatedAt: '2026-08-09T00:00:00.000Z',
      },
      'project-uuid',
      'd'.repeat(32),
    )!;
    for (const instance of [filePreview, browserPreview]) {
      expect(resolveBuiltinCodingPanePopOut({ ...input, instance })).toEqual({
        state: 'unsupported',
        reason:
          'This pane lives in this workspace only, so it can’t be opened in its own window.',
      });
    }
  });

  test('uses the current layout view for an unregistered type', () => {
    catalogMock.mockReturnValue({ entries: [] });
    layoutQueryMock.mockReturnValue({
      data: { type: 'unknown-type', config: {} },
    });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="whatever" />);

    expect(screen.getByText('Current layout view')).toBeTruthy();
  });
});

/**
 * #2995: the stack host is chosen by the layout's declaration, not by
 * `type === 'coding'`. A contributed layout declaring `presentation: 'stack'`
 * gets the same host — Chat page, breadcrumb, rail — over exactly its own
 * declared drill-ins, and never built-in Coding's composition.
 */
describe('ProjectLayoutRenderer — a contributed stack layout (#2995)', () => {
  afterEach(() => {
    navigationStore.navigate('/', { pane: null, paneScope: null });
  });

  const PLUGIN = 'stack-fixture';
  const contribution = {
    id: `plugin:${PLUGIN}:stack`,
    version: '1.0.0',
    sourceIdentity: {
      id: PLUGIN,
      kind: 'local' as const,
      source: `plugins/${PLUGIN}`,
    },
    provenance: { origin: 'plugin' as const, pluginId: PLUGIN },
  };
  const tab = (id: string, label: string) =>
    paneAdaptationFromLayoutTab(
      { id, label, component: `stack-fixture-${id}` },
      {
        layoutSlug: 'stack',
        instanceScope: `project:project-uuid:source:plugin:${PLUGIN}:stack`,
        pluginId: PLUGIN,
        contribution,
        modeContextRequirement: { project: true, source: true },
        boundContext: {
          projectId: 'project-uuid',
          sourceId: `plugin:${PLUGIN}:stack`,
        },
      },
    )!;
  const one = tab('one', 'One');
  const two = tab('two', 'Two');

  /** The Project catalog: the fixture's two panes beside built-in Coding's. */
  function catalog() {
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
        boundContext: { projectId: 'project-uuid', sourceId: 'builtin:coding' },
      },
    )!;
    return {
      projectId: 'project-uuid',
      projectSlug: 'project-route',
      entries: [
        { ...coding, availability: { state: 'available' } },
        {
          instance:
            createWorkspaceCodingFileBrowserPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspaceCodingDiffPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
        },
        { ...one, availability: { state: 'available' } },
        { ...two, availability: { state: 'available' } },
      ],
    };
  }

  /** A plugin layout as the server's read answers it. */
  const stackLayout = (overrides: Record<string, unknown> = {}) => ({
    data: {
      id: 'layout-stack',
      slug: 'stack',
      name: 'Stack fixture',
      type: 'custom',
      catalogContribution: contribution,
      config: { plugin: PLUGIN, tabs: [] },
      primary: 'chat',
      presentation: 'stack',
      // Declared out of catalog order: the rail follows the declaration.
      drillIns: [two.descriptor.id, one.descriptor.id],
      ...overrides,
    },
  });

  const railNames = () =>
    within(screen.getByRole('navigation', { name: 'Views' }))
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'));

  test('mounts the stack host over exactly its declared drill-ins, with Chat in the centre', () => {
    catalogMock.mockReturnValue(catalog());
    mobileMock.mockReturnValue(false);
    chatWorkspacePaneMock.mockClear();
    hostMock.mockClear();
    layoutQueryMock.mockReturnValue(stackLayout());
    render(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="stack" />,
    );

    const hostProps = hostMock.mock.lastCall?.[0];
    if (!hostProps) throw new Error('The stack host did not mount');
    expect(
      hostProps.document.instances.map(
        (instance: { descriptorId: string }) => instance.descriptorId,
      ),
    ).toEqual([two.descriptor.id, one.descriptor.id]);
    expect(hostProps.document.id).toBe('layout-stack-stack');
    // Its own navigation, its centre Chat, and ⌘D lands on that Chat page.
    expect(
      screen.getByRole('navigation', { name: 'Stack fixture navigation' }),
    ).toBeTruthy();
    expect(screen.getAllByTestId('coding-center-chat')).toHaveLength(1);
    expect(requestCenterChatPage()).toBe(true);
    // The rail lists the declared drill-ins in declared order. (The mocked
    // host never publishes its open action, so no Add pane item here.)
    act(() =>
      hostProps.onDocumentChange({
        ...hostProps.document,
        activeInstanceId: two.instance.instanceId,
      }),
    );
    expect(railNames()).toEqual(['Two', 'One']);
    expect(screen.queryByRole('button', { name: 'Open Browser pane' })).toBe(
      null,
    );
  });

  test('a stack layout answered without its Chat claim points to the dock instead', () => {
    catalogMock.mockReturnValue(catalog());
    mobileMock.mockReturnValue(false);
    chatWorkspacePaneMock.mockClear();
    layoutQueryMock.mockReturnValue(stackLayout({ primary: undefined }));
    render(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="stack" />,
    );
    expect(screen.queryAllByTestId('coding-center-chat')).toHaveLength(0);
    expect(screen.getByText('Chat is in the dock')).toBeTruthy();
  });

  test('a contributed layout typed coding gets its declared drill-ins, never Coding’s composition', () => {
    catalogMock.mockReturnValue(catalog());
    mobileMock.mockReturnValue(false);
    hostMock.mockClear();
    layoutQueryMock.mockReturnValue(stackLayout({ type: 'coding' }));
    render(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="stack" />,
    );
    const hostProps = hostMock.mock.lastCall?.[0];
    if (!hostProps) throw new Error('The stack host did not mount');
    expect(
      hostProps.document.instances.map(
        (instance: { descriptorId: string }) => instance.descriptorId,
      ),
    ).toEqual([two.descriptor.id, one.descriptor.id]);
    expect(
      screen.getByRole('navigation', { name: 'Stack fixture navigation' }),
    ).toBeTruthy();
  });

  /** Past the wide fold (1280px), or not, for one test. */
  function setWide(wide: boolean) {
    const matchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: wide && query === '(min-width: 1280px)',
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    return () =>
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: matchMedia,
      });
  }
  /** The stack host mounted, with the URL naming `pane` in its scope. */
  async function mountStackNaming(pane: string) {
    catalogMock.mockReturnValue(catalog());
    mobileMock.mockReturnValue(false);
    hostMock.mockClear();
    layoutQueryMock.mockReturnValue(stackLayout());
    render(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="stack" />,
    );
    await act(async () => undefined);
    const hostProps = hostMock.mock.lastCall?.[0];
    if (!hostProps) throw new Error('The stack host did not mount');
    const paneScope = workspacePaneHostScopeKey(hostProps.document.scope);
    act(() => navigationStore.updateParams({ pane, paneScope }));
    await act(async () => undefined);
    return { paneScope };
  }
  const urlPane = () => new URL(window.location.href).searchParams.get('pane');
  const removed = (instance: unknown) =>
    act(() => hostMock.mock.lastCall?.[0].onInstanceRemoved(instance));

  test("past the wide fold, removing the tool beside Chat clears the URL's pane, so the panel offers the launcher (#3047)", async () => {
    const restore = setWide(true);
    try {
      await mountStackNaming(two.instance.instanceId);
      // Another pane's removal leaves the side tool where it is.
      removed(one.instance);
      expect(urlPane()).toBe(two.instance.instanceId);
      // The host has just named a successor; the layout takes it back.
      removed(two.instance);
      expect(urlPane()).toBeNull();
    } finally {
      restore();
    }
  });

  test('below the wide fold a removed drill-in keeps the successor the host names (#3047 leaves the stack as it was)', async () => {
    const restore = setWide(false);
    try {
      await mountStackNaming(two.instance.instanceId);
      removed(two.instance);
      expect(urlPane()).toBe(two.instance.instanceId);
    } finally {
      restore();
    }
  });

  test('past the wide fold a link naming a pane the host lost shows the pane on screen beside Chat, not the launcher', async () => {
    const restore = setWide(true);
    try {
      await mountStackNaming('closed-pane');
      const hostProps = hostMock.mock.lastCall?.[0];
      act(() =>
        hostProps.onDocumentChange({
          ...hostProps.document,
          activeInstanceId: two.instance.instanceId,
        }),
      );
      await act(async () => undefined);
      const side = document.querySelector<HTMLElement>(
        '.coding-workbench__page--drill-in',
      )!;
      expect(side.getAttribute('data-active')).toBe('true');
      expect(within(side).getByRole('heading', { name: 'Two' })).toBeTruthy();
      expect(side.querySelector('.coding-workbench__launcher')).toBeNull();
    } finally {
      restore();
    }
  });

  test('a declared drill-in the catalog does not issue is simply not on the rail', () => {
    const issued = catalog();
    catalogMock.mockReturnValue({
      ...issued,
      entries: issued.entries.filter(
        (entry) => entry.descriptor.id !== one.descriptor.id,
      ),
    });
    mobileMock.mockReturnValue(false);
    hostMock.mockClear();
    layoutQueryMock.mockReturnValue(stackLayout());
    render(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="stack" />,
    );
    const hostProps = hostMock.mock.lastCall?.[0];
    expect(
      hostProps.document.instances.map(
        (instance: { descriptorId: string }) => instance.descriptorId,
      ),
    ).toEqual([two.descriptor.id]);
  });
});
