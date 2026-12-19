/**
 * @vitest-environment jsdom
 */

import { createDirectAnswerBasisMcpPaneOccurrence } from '@kontourai/station-basis-pane/workspace-basis-mcp-pane';
import { createDirectAnswerBasisPaneInstance } from '@kontourai/station-basis-pane/workspace-basis-pane';
import { ConnectionsProvider } from '@kontourai/station-connect';
import { workspaceBrowserPaneCatalogInstance } from '@kontourai/station-contracts/workspace-browser-pane';
import { WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR } from '@kontourai/station-contracts/workspace-browser-preview';
import {
  createWorkspaceCodingDiffPaneInstance,
  createWorkspaceCodingFileBrowserPaneInstance,
  createWorkspaceCodingTerminalPaneInstance,
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
} from '@kontourai/station-contracts/workspace-coding-panels';
import {
  WORKSPACE_DEVICE_PANE_DESCRIPTOR,
  WORKSPACE_DEVICE_PANE_INSTANCE,
} from '@kontourai/station-contracts/workspace-device-pane';
import {
  createWorkspacePlanPaneInstance,
  createWorkspaceReadinessPaneInstance,
  createWorkspaceTrustPaneInstance,
  WORKSPACE_PLAN_PANE_DESCRIPTOR,
  WORKSPACE_READINESS_PANE_DESCRIPTOR,
  WORKSPACE_TRUST_PANE_DESCRIPTOR,
} from '@kontourai/station-contracts/workspace-evidence-panels';
import { WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR } from '@kontourai/station-contracts/workspace-file-preview';
import {
  parseWorkspacePaneDescriptor,
  parseWorkspacePaneInstance,
} from '@kontourai/station-contracts/workspace-pane';
import type { WorkspacePaneHostDocumentV1 } from '@kontourai/station-contracts/workspace-pane-host';
import { paneAdaptationFromLayoutTab } from '@kontourai/station-contracts/workspace-pane-layout-adapter';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { type ReactNode, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { captureTroubleshootSeeds } from '../../components/troubleshoot/__tests__/captureTroubleshootSeeds';
import { navigationStore } from '../../contexts/navigation-store';
import { pluginRegistry } from '../../core/PluginRegistry';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { createBrowserPreviewPaneInstance } from '../../workspace-panes/browserPreviewPaneInstance';
import { writeBrowserPreviewPaneState } from '../../workspace-panes/browserPreviewPaneStateStorage';
import { createFilePreviewPaneInstance } from '../../workspace-panes/filePreviewPaneInstance';
import { writeFilePreviewPaneState } from '../../workspace-panes/filePreviewPaneStateStorage';
import { workspacePaneHostScopeKey } from '../../workspace-panes/workspacePaneHostNavigation';
import { WORKSPACE_PANE_OPENED } from '../../workspace-panes/workspacePaneHostOpenOutcome';
import { WorkspacePaneHostRuntime } from '../../workspace-panes/workspacePaneHostRuntime';
import { requestCenterChatPage } from '../chat-placement';

const layoutQueryMock = vi.fn();

/** The Views panel's Browser launcher runs a React Query mutation. */
function withQueryClient(ui: ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>
  );
}

/**
 * The error the REAL layout fetcher (`getProjectLayout`, through
 * `unwrapProjectResponse`) throws for a given answer — the query hook's
 * `error`, built the way production builds it rather than by hand.
 */
async function realLayoutError(
  status: number,
  body: unknown,
): Promise<unknown> {
  const { getProjectLayout } = await vi.importActual<
    typeof import('@kontourai/station-sdk/client')
  >('@kontourai/station-sdk/client');
  const previous = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
  try {
    return await getProjectLayout(
      'http://station.test',
      'demo',
      'review',
    ).catch((caught: unknown) => caught);
  } finally {
    globalThis.fetch = previous;
  }
}
const catalogMock = vi.fn();
const navigationMock = vi.hoisted(() => ({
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
const placementCalls = vi.hoisted(() => [] as string[]);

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
  // The two seams a "materialize the builtin" implementation would actually
  // reach for — `POST /:slug/layouts/apply` is only callable through these.
  // Recorded rather than stubbed silently, so "places nothing" is a claim
  // about the placement API and not about a `fetch` the mocked SDK can never
  // reach (#2065 delta review MED-C).
  applyProjectLayout: (...args: unknown[]) => {
    placementCalls.push(`applyProjectLayout(${args.slice(1).join(', ')})`);
    return Promise.resolve({});
  },
  useApplyProjectLayoutMutation: (projectSlug: string) => ({
    mutate: (layoutId: string) => {
      placementCalls.push(
        `useApplyProjectLayoutMutation(${projectSlug}).mutate(${layoutId})`,
      );
    },
    isPending: false,
  }),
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

/**
 * Drill the Coding stack into one of the host's panes, as its Views list
 * does: the host's panes render only once the reader has drilled in.
 */
function drillIntoHostPane(instanceId?: string) {
  const document = hostMock.mock.lastCall?.[0].document as {
    instances: { instanceId: string }[];
    scope: Parameters<typeof workspacePaneHostScopeKey>[0];
  };
  act(() =>
    navigationStore.setActiveWorkspacePane(
      instanceId ?? document.instances[0]!.instanceId,
      workspacePaneHostScopeKey(document.scope),
    ),
  );
}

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

  /**
   * App suspends the dock's Chat as soon as it knows the route is the
   * built-in Coding layout, so every state before the pane host mounts must
   * still show the centre's Chat — exactly one — with the state beside it,
   * and answer "show Chat" (⌘D) so nothing falls back to the dock.
   */
  test.each([
    [
      'the catalog loading',
      { isLoading: true, entries: [] },
      'Loading coding workspace panes',
    ],
    [
      'the catalog failing',
      { isError: true, entries: [], refetch: vi.fn() },
      "Couldn't load coding workspace",
    ],
    ['no Coding occurrence', { entries: [] }, 'Coding workspace unavailable'],
  ])('%s still shows the one centre Chat', (_state, catalog, text) => {
    catalogMock.mockReturnValue(catalog);
    mobileMock.mockReturnValue(false);
    chatWorkspacePaneMock.mockClear();
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />);

    expect(screen.getAllByTestId('coding-center-chat')).toHaveLength(1);
    expect(screen.getByText(text)).toBeTruthy();
    expect(requestCenterChatPage()).toBe(true);
  });
  test('keeps a catalog-missing Coding workspace unavailable instead of mounting another shell', () => {
    catalogMock.mockReturnValue({ entries: [] });
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />);
    expect(screen.getByRole('alert').textContent).toContain(
      'Coding workspace unavailable',
    );
    expect(screen.queryByText('Coding chat pane')).toBeNull();
  });

  test('explains an existing but unavailable Coding occurrence', () => {
    const coding = paneAdaptationFromLayoutTab(
      {
        id: 'coding',
        label: 'Coding',
        component: { kind: 'builtin-component', name: 'coding' },
      },
      {
        layoutSlug: 'coding',
        instanceScope: 'project:demo:source:builtin:coding',
        modeContextRequirement: { project: true, source: true },
        boundContext: { projectId: 'demo', sourceId: 'builtin:coding' },
      },
    )!;
    const refetch = vi.fn();
    catalogMock.mockReturnValue({
      projectId: 'demo',
      entries: [
        {
          descriptor: coding.descriptor,
          instance: coding.instance,
          availability: {
            state: 'temporarily-unavailable',
            reason: { code: 'renderer-missing', source: 'renderer' },
          },
        },
      ],
      refetch,
    });
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />);

    expect(screen.getByRole('alert').textContent).toContain(
      'The pane renderer is currently unavailable.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  test('keeps a builtin descriptor under registry failure on renderer-missing Retry', () => {
    const coding = paneAdaptationFromLayoutTab(
      {
        id: 'coding',
        label: 'Coding',
        component: { kind: 'builtin-component', name: 'coding' },
      },
      {
        layoutSlug: 'coding',
        instanceScope: 'project:demo:source:builtin:coding',
        modeContextRequirement: { project: true, source: true },
        boundContext: { projectId: 'demo', sourceId: 'builtin:coding' },
      },
    )!;
    const refetch = vi.fn();
    catalogMock.mockReturnValue({
      projectId: 'demo',
      entries: [
        {
          descriptor: coding.descriptor,
          instance: coding.instance,
          availability: {
            state: 'temporarily-unavailable',
            reason: { code: 'renderer-missing', source: 'renderer' },
          },
        },
      ],
      refetch,
    });
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />);

    expect(screen.getByRole('alert').textContent).toContain(
      'The pane renderer is currently unavailable.',
    );
    expect(screen.queryByText('Remote extensions are off')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledOnce();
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

  /**
   * #2065 HIGH-2. Nothing materializes the builtin layouts: a project gains
   * `layouts/review.json` only after someone runs Add layout, and a real
   * project carries `coding.json` and nothing else. So every href the inbox,
   * Starter work and the retired `/review-queue` redirect mint into Review
   * pointed at a 404 — a route the global queue answered for every project.
   *
   * The half this case does NOT carry: that the mounted layout opens on the
   * receipt the link names. That is ReviewLayout's own reading of
   * `window.location.search`, pinned by "opens a ?receipt= deep link on that
   * receipt's findings" in `components/review/__tests__/ReviewLayout.test.tsx`
   * — asserting it against this file's stub adapter would assert the stub.
   */
  test('a Project that never placed Review still opens the deep link, and places nothing (#2065)', () => {
    placementCalls.length = 0;
    try {
      window.history.replaceState(
        {},
        '',
        '/projects/demo/layouts/review?receipt=receipt-7',
      );
      // Exactly what the API answers for a Project with no `review.json`.
      layoutQueryMock.mockReturnValue({
        data: undefined,
        isLoading: false,
        error: new StationHttpError(404, 'Layout not found'),
      });

      render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="review" />);

      expect(screen.getByText('Review rendered for demo')).toBeTruthy();
      expect(screen.queryByText('Current layout view')).toBeNull();
      // No silent placement: the Project's layout chips must still list only
      // what somebody actually added, so resolving the definition may not
      // write one. Asserted against the placement API itself — the mocked
      // SDK is the only route to `POST /:slug/layouts/apply`, so a `fetch`
      // spy here would observe nothing whatever the implementation did.
      expect(placementCalls).toEqual([]);
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  test('an unplaced Review is the API\u2019s 404, never a request still in flight (#2065)', () => {
    // The discriminating case for the `isLayoutRecordAbsent` gate. Without it
    // the first render of ANY review link — before the query answers — mounts
    // the builtin, which would flash it over a placed plugin layout and make
    // the hijack case above pass only after a round trip.
    layoutQueryMock.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
    });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="review" />);

    expect(screen.getByText('Current layout view')).toBeTruthy();
    expect(screen.queryByText('Review rendered for demo')).toBeNull();
  });

  test('re-checking an unplaced Review keeps the workbench mounted instead of flickering', () => {
    layoutQueryMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new StationHttpError(404, 'Layout not found'),
      errorUpdatedAt: 1,
      fetchStatus: 'idle',
    });
    const view = render(
      <ProjectLayoutRenderer projectSlug="demo" layoutSlug="review" />,
    );
    expect(screen.getByText('Review rendered for demo')).toBeTruthy();

    // What TanStack reports once a refetch of the 404 starts.
    layoutQueryMock.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      errorUpdatedAt: 1,
      fetchStatus: 'fetching',
    });
    view.rerender(
      <ProjectLayoutRenderer projectSlug="demo" layoutSlug="review" />,
    );

    expect(screen.getByText('Review rendered for demo')).toBeTruthy();
    expect(screen.queryByText('Current layout view')).toBeNull();
  });

  test('a Review request that failed for any other reason is not an unplaced layout (#2065)', () => {
    // A 500 or a dead server means Station could not ASK whether the layout is
    // placed. Substituting the builtin there would answer a question nobody
    // answered, and hide the outage behind a working-looking page.
    layoutQueryMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new StationHttpError(500, 'boom'),
    });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="review" />);

    expect(screen.getByText('Current layout view')).toBeTruthy();
    expect(screen.queryByText('Review rendered for demo')).toBeNull();
  });

  test('a 200 envelope saying the layout is missing counts as unplaced (#2065)', async () => {
    // On a 200 carrying `{"success":false,...}`, the REAL layout fetcher
    // throws a StationHttpError whose status is the observed 200 (#2708 A-2).
    // A 2xx status says nothing about absence, so the message tail classifies
    // it — the carve-out in `isLayoutRecordAbsent`.
    layoutQueryMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: await realLayoutError(200, {
        success: false,
        error: 'Layout not found',
      }),
    });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="review" />);

    expect(screen.getByText('Review rendered for demo')).toBeTruthy();
  });

  test('a missing PROJECT is not a Project with an unplaced Review (#2065)', async () => {
    // `projectReadFailure` answers 404 for both resources and names which one
    // in the envelope. A link into a deleted or renamed Project must say so,
    // not render an empty Review workbench for a Project that is not there.
    layoutQueryMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: await realLayoutError(404, {
        success: false,
        error: 'Project not found',
      }),
    });

    render(<ProjectLayoutRenderer projectSlug="gone" layoutSlug="review" />);

    expect(screen.getByText('Current layout view')).toBeTruthy();
    expect(screen.queryByText('Review rendered for gone')).toBeNull();
  });

  test('a 200 envelope saying the PROJECT is missing is not unplaced (#2065)', async () => {
    // The fourth corner: the other two cases cover a failure-status missing
    // Project and a 2xx missing Layout. This is the one the predicate reads
    // entirely off the message, with no failure status to fall back on, so it
    // is where a wording change would land first.
    layoutQueryMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: await realLayoutError(200, {
        success: false,
        error: 'Project not found',
      }),
    });

    render(<ProjectLayoutRenderer projectSlug="gone" layoutSlug="review" />);

    expect(screen.getByText('Current layout view')).toBeTruthy();
    expect(screen.queryByText('Review rendered for gone')).toBeNull();
  });

  test('only Review resolves unplaced \u2014 a missing coding layout is still missing (#2065)', () => {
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

  test('reports catalog loading and failure truthfully', () => {
    catalogMock.mockReturnValue({ isLoading: true, entries: [] });
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />);

    expect(
      screen.getByRole('status', { name: 'Loading coding workspace panes' }),
    ).toBeTruthy();
  });

  test('reports a catalog failure and preserves an explicit retry action', () => {
    const refetch = vi.fn();
    catalogMock.mockReturnValue({ isError: true, entries: [], refetch });
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });

    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />);

    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't load coding workspace",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  test('keeps painting the cached catalog when a background revalidation fails (#2319)', () => {
    // The state a real failed refetch of an invalidated catalog leaves behind
    // (pinned in paneCatalogOutsideInstall.test.tsx): `isError` with the
    // previous answer still in `data`.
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
    catalogMock.mockReturnValue({
      isError: true,
      data: { projectId: 'project-uuid', descriptors: [], instances: [] },
      refetch: vi.fn(),
      projectId: 'project-uuid',
      projectSlug: 'project-route',
      entries: [
        {
          instance: coding.instance,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: coding.descriptor,
        },
      ],
    });
    mobileMock.mockReturnValue(false);
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });

    render(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="coding" />,
    );

    expect(screen.queryByText("Couldn't load coding workspace")).toBeNull();
    // The Coding occurrence is the layout's Chat position: the stack's Chat
    // page, never a pane of the host.
    expect(screen.getByTestId('coding-center-chat')).toBeTruthy();
    expect(screen.queryByText('Coding chat pane')).toBeNull();
  });

  test('keeps the live non-Git Project useful and explains the unavailable Diff pane', async () => {
    const { resolveWorkspacePaneCatalogPresentation } = await vi.importActual<
      typeof import('../../workspace-panes/resolvedWorkspacePaneCatalog')
    >('../../workspace-panes/resolvedWorkspacePaneCatalog');
    const projectId = '3008a697-af40-4294-b797-9e8466f66c4b';
    // Sanitized from live-panes.json: these are the exact server-issued IDs
    // and availability inputs for a Project whose workspace is not a Git repo.
    const coding = paneAdaptationFromLayoutTab(
      {
        id: 'coding',
        label: 'Coding',
        component: { kind: 'builtin-component', name: 'coding' },
      },
      {
        layoutSlug: 'coding',
        instanceScope: `project:${projectId}:source:builtin:coding`,
        modeContextRequirement: { project: true, source: true },
        boundContext: { projectId, sourceId: 'builtin:coding' },
      },
    )!;
    const files = createWorkspaceCodingFileBrowserPaneInstance(projectId)!;
    const diff = createWorkspaceCodingDiffPaneInstance(projectId)!;
    const terminal = createWorkspaceCodingTerminalPaneInstance(projectId)!;
    const plan = createWorkspacePlanPaneInstance(projectId)!;
    const readiness = createWorkspaceReadinessPaneInstance(projectId)!;
    const trust = createWorkspaceTrustPaneInstance(projectId)!;
    const input = (requirements?: { gitRepository?: true }) => ({
      rollout: 'available' as const,
      distribution: 'enabled' as const,
      renderer: 'unknown' as const,
      context: {
        project: 'present' as const,
        workspace: 'present' as const,
        gitRepository: 'missing' as const,
      },
      ...(requirements ? { requirements } : {}),
    });
    const availability = (
      descriptorId: typeof coding.descriptor.id,
      instanceId?: typeof coding.instance.instanceId,
      requirements?: { gitRepository?: true },
    ) => ({
      descriptorId,
      ...(instanceId ? { instanceId } : {}),
      input: input(requirements),
      // The server emits its pre-client-renderer result too; the real client
      // resolver above intentionally recomputes this from `input`.
      availability: {
        state: 'unsupported' as const,
        reason: {
          code: 'renderer-unknown' as const,
          source: 'renderer' as const,
        },
        action: {
          type: 'learn-more' as const,
          code: 'view-renderer-requirements' as const,
        },
      },
    });
    const catalog = resolveWorkspacePaneCatalogPresentation(
      {
        projectId,
        descriptors: [
          coding.descriptor,
          WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
          WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
          WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
          WORKSPACE_PLAN_PANE_DESCRIPTOR,
          WORKSPACE_READINESS_PANE_DESCRIPTOR,
          WORKSPACE_TRUST_PANE_DESCRIPTOR,
          WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
        ],
        instances: [
          coding.instance,
          files,
          diff,
          terminal,
          plan,
          readiness,
          trust,
        ],
        availability: [
          availability(coding.descriptor.id, coding.instance.instanceId),
          availability(files.descriptorId, files.instanceId),
          availability(diff.descriptorId, diff.instanceId, {
            gitRepository: true,
          }),
          availability(terminal.descriptorId, terminal.instanceId),
          availability(plan.descriptorId, plan.instanceId),
          availability(readiness.descriptorId, readiness.instanceId),
          availability(trust.descriptorId, trust.instanceId),
          availability(WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR.id),
        ],
      },
      { target: 'web', isMobile: false, isDesktop: false } as any,
    );
    catalogMock.mockReturnValue({
      ...catalog,
      isLoading: false,
      isError: false,
    });
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });

    render(
      <ProjectLayoutRenderer projectSlug="kontour-ai" layoutSlug="coding" />,
    );

    drillIntoHostPane();
    expect(screen.getByText(/Hosted 3008a697/)).toBeTruthy();
    // Files, diff and terminal remain available with previews off.
    expect(screen.getByText(/instances 3/)).toBeTruthy();
    // No repository is a fact about the project: one line and one action, not
    // "Diff unavailable… Next: Select Git repository".
    expect(screen.getByText('This project has no Git repository')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add repository' })).toBeTruthy();
    expect(screen.queryByText('Diff unavailable')).toBeNull();
    expect(screen.queryByText(/Next: Select Git repository/)).toBeNull();
  });

  function codingCatalog() {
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
        {
          instance: coding.instance,
          availability: { state: 'available' },
          descriptor: coding.descriptor,
        },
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
      ],
    };
  }
  test('a blocked plugin pane rendered by Coding reviews access in place and Cancel keeps the host', () => {
    const catalog = codingCatalog();
    const descriptor = parseWorkspacePaneDescriptor({
      version: '1.0',
      id: 'pane:plugin%3Areview:main',
      name: 'Review',
      rendererId: 'renderer:plugin%3Areview:main',
      renderer: { kind: 'plugin-component', name: 'review.main' },
      placement: { supportedRegions: ['primary'] },
      modes: [{ id: 'default', contextRequirement: { project: true } }],
      provenance: { origin: 'plugin', pluginId: 'review' },
      lifecycle: { stage: 'stable' },
    });
    const instance = parseWorkspacePaneInstance({
      version: '1.0',
      descriptorId: 'pane:plugin%3Areview:main',
      instanceId: 'instance:plugin:project-uuid:review',
      stateKey: 'state:plugin:project-uuid:review',
      boundContext: { projectId: 'project-uuid' },
    });
    if (!descriptor || !instance)
      throw new Error('Plugin pane fixture was refused');
    const plugin = { descriptor, instance };
    catalogMock.mockReturnValue({
      ...catalog,
      entries: [
        ...catalog.entries.slice(0, 2),
        {
          ...plugin,
          rendererGate: 'remote-isolation',
          availability: {
            state: 'temporarily-unavailable',
            reason: { code: 'renderer-missing', source: 'renderer' },
          },
        },
      ],
    });
    mobileMock.mockReturnValue(false);
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    const loadStatus = vi
      .spyOn(pluginRegistry, 'getLoadStatus')
      .mockReturnValue({
        state: 'degraded',
        failedPluginNames: [],
        failure: 'remote-isolation',
      });
    const view = render(
      withQueryClient(
        <ConnectionsProvider>
          <ProjectLayoutRenderer
            projectSlug="project-route"
            layoutSlug="coding"
          />
        </ConnectionsProvider>,
      ),
    );
    drillIntoHostPane();
    const hostProps = hostMock.mock.lastCall?.[0];
    if (!hostProps) throw new Error('Coding host did not mount');
    render(
      <ConnectionsProvider>
        {hostProps.renderPane(plugin.instance)}
      </ConnectionsProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Review and enable' }));
    expect(
      screen.getByRole('dialog', { name: /Allow extensions from/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(view.container.textContent).toContain('Hosted project-uuid');
    expect(screen.getByText('Review unavailable')).toBeTruthy();
    loadStatus.mockRestore();
  });

  // #4470.
  test('a placed pane in an outage offers Troubleshoot seeded with its reason', () => {
    const catalog = codingCatalog();
    const descriptor = parseWorkspacePaneDescriptor({
      version: '1.0',
      id: 'pane:plugin%3Areview:main',
      name: 'Review',
      rendererId: 'renderer:plugin%3Areview:main',
      renderer: { kind: 'plugin-component', name: 'review.main' },
      placement: { supportedRegions: ['primary'] },
      modes: [{ id: 'default', contextRequirement: { project: true } }],
      provenance: { origin: 'plugin', pluginId: 'review' },
      lifecycle: { stage: 'stable' },
    });
    const instance = parseWorkspacePaneInstance({
      version: '1.0',
      descriptorId: 'pane:plugin%3Areview:main',
      instanceId: 'instance:plugin:project-uuid:review',
      stateKey: 'state:plugin:project-uuid:review',
      boundContext: { projectId: 'project-uuid' },
    });
    if (!descriptor || !instance)
      throw new Error('Plugin pane fixture was refused');
    catalogMock.mockReturnValue({
      ...catalog,
      entries: [
        ...catalog.entries.slice(0, 2),
        {
          descriptor,
          instance,
          availability: {
            state: 'temporarily-unavailable',
            reason: { code: 'health-unavailable', source: 'health' },
          },
        },
      ],
    });
    mobileMock.mockReturnValue(false);
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    render(
      withQueryClient(
        <ConnectionsProvider>
          <ProjectLayoutRenderer
            projectSlug="project-route"
            layoutSlug="coding"
          />
        </ConnectionsProvider>,
      ),
    );
    drillIntoHostPane();
    const hostProps = hostMock.mock.lastCall?.[0];
    if (!hostProps) throw new Error('Coding host did not mount');
    window.history.pushState({}, '', '/projects/project-route/coding');
    const capture = captureTroubleshootSeeds();
    try {
      render(
        <ConnectionsProvider>
          {hostProps.renderPane(instance)}
        </ConnectionsProvider>,
      );
      expect(screen.getByText('Review unavailable')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Troubleshoot' }));
      expect(capture.seeds).toEqual([
        {
          route: '/projects/project-route/coding',
          errorSummary:
            'pane-health-unavailable: Review: The pane is temporarily unavailable. Try again shortly.',
        },
      ]);
    } finally {
      capture.stop();
      window.history.pushState({}, '', '/');
    }
  });

  const stackCrumbs = () =>
    within(screen.getByRole('list', { name: 'Breadcrumb' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);

  test('a ?pane= the host does not hold shows, and names, the pane the host is showing', () => {
    catalogMock.mockReturnValue(codingCatalog());
    mobileMock.mockReturnValue(false);
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    render(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="coding" />,
    );
    const hostProps = hostMock.mock.lastCall?.[0];
    const diffId =
      createWorkspaceCodingDiffPaneInstance('project-uuid')!.instanceId;
    // The host reports its live document: Diff is the pane it shows.
    act(() =>
      hostProps.onDocumentChange({
        ...hostProps.document,
        activeInstanceId: diffId,
      }),
    );
    // A closed preview, or a stale link, names a pane the host lacks.
    act(() =>
      navigationStore.navigate('/', {
        pane: 'file-preview:closed',
        paneScope: workspacePaneHostScopeKey(hostProps.document.scope),
      }),
    );
    expect(stackCrumbs()).toEqual(['Chats', 'Chat', 'Diff']);
    expect(
      within(screen.getByRole('navigation', { name: 'Views' }))
        .getByRole('button', { name: 'Diff' })
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  test('a cold deep link to a drill-in arrives there directly: no slide from Chat, no announcement', () => {
    mobileMock.mockReturnValue(false);
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    const diffId =
      createWorkspaceCodingDiffPaneInstance('project-uuid')!.instanceId;
    navigationStore.navigate('/', {
      pane: diffId,
      paneScope: workspacePaneHostScopeKey({
        kind: 'project',
        projectId: 'project-uuid',
        layoutId: 'layout:coding',
      }),
    });
    catalogMock.mockReturnValue({ isLoading: true, entries: [] });
    const view = render(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="coding" />,
    );
    const drillIn = () =>
      document.querySelector('.coding-workbench__page--drill-in')!;
    expect(drillIn().getAttribute('data-active')).toBe('true');

    catalogMock.mockReturnValue(codingCatalog());
    view.rerender(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="coding" />,
    );
    expect(drillIn().getAttribute('data-active')).toBe('true');
    expect(drillIn().hasAttribute('data-enter')).toBe(false);
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
      '',
    );
  });

  test('renders no pane behind the Chat page until the reader drills in, then keeps it', () => {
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
    catalogMock.mockReturnValue({
      projectId: 'project-uuid',
      projectSlug: 'project-route',
      entries: [
        {
          instance: coding.instance,
          availability: { state: 'available' },
          descriptor: coding.descriptor,
        },
        {
          instance: createWorkspaceCodingDiffPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
        },
      ],
    });
    mobileMock.mockReturnValue(false);
    layoutQueryMock.mockReturnValue({
      data: { type: 'coding', config: { workingDirectory: '/repo/workspace' } },
    });
    render(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="coding" />,
    );
    expect(screen.getByText(/instances 1/)).toBeTruthy();
    expect(screen.queryByText('Diff pane /repo/workspace')).toBeNull();

    drillIntoHostPane();
    expect(screen.getByText('Diff pane /repo/workspace')).toBeTruthy();

    // Back on the Chat page, the pane stays mounted (hidden) with its state.
    act(() => navigationStore.navigate('/', { pane: null, paneScope: null }));
    expect(screen.getByText('Diff pane /repo/workspace')).toBeTruthy();
  });

  test.each(
    (['legacy', 'compare', 'composition'] as const).flatMap((control) => [
      {
        control,
        key: 'experimentalFlowEnabled' as const,
        descriptor: WORKSPACE_PLAN_PANE_DESCRIPTOR,
        instance: createWorkspacePlanPaneInstance('project-uuid'),
        paneName: 'Plan pane',
      },
      {
        control,
        key: 'experimentalReadinessEnabled' as const,
        descriptor: WORKSPACE_READINESS_PANE_DESCRIPTOR,
        instance: createWorkspaceReadinessPaneInstance('project-uuid'),
        paneName: 'Readiness pane',
      },
      {
        control,
        key: 'experimentalTrustEnabled' as const,
        descriptor: WORKSPACE_TRUST_PANE_DESCRIPTOR,
        instance: createWorkspaceTrustPaneInstance('project-uuid'),
        paneName: 'Trust pane',
      },
    ]),
  )(
    'Coding retains files, diff and terminal with only $paneName opted in ($control)',
    ({ control, key, descriptor, instance, paneName }) => {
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
      const availability = {
        state: 'available',
        reason: { code: 'ready', source: 'resolver' },
      } as const;
      const ordinary = [
        { ...coding, availability },
        {
          descriptor: WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
          instance:
            createWorkspaceCodingFileBrowserPaneInstance('project-uuid'),
          availability,
        },
        {
          descriptor: WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
          instance: createWorkspaceCodingDiffPaneInstance('project-uuid'),
          availability,
        },
        {
          descriptor: WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
          instance: createWorkspaceCodingTerminalPaneInstance('project-uuid'),
          availability,
        },
      ];
      mobileMock.mockReturnValue(false);
      layoutQueryMock.mockReturnValue({
        data: {
          type: 'coding',
          config: {
            workingDirectory: '/repo/workspace',
            workspaceCompositionEvidencePanes: control,
          },
        },
      });
      catalogMock.mockReturnValue({
        projectId: 'project-uuid',
        platform: { isMobile: false, isDesktop: false },
        entries: [
          ...ordinary,
          {
            descriptor,
            instance,
            availability,
          },
        ],
      });
      deviceSettingsStore.set('developerToolsEnabled', true);
      deviceSettingsStore.set(key, true);
      const singlePreviewView = render(
        withQueryClient(
          <ProjectLayoutRenderer
            projectSlug="project-route"
            layoutSlug="coding"
          />,
        ),
      );
      drillIntoHostPane();
      expect(
        screen.getByRole('button', { name: /Files pane/, hidden: true }),
      ).toBeTruthy();
      expect(screen.getByText('Diff pane /repo/workspace')).toBeTruthy();
      expect(screen.getByText('Terminal pane /repo/workspace')).toBeTruthy();
      expect(screen.getByText(paneName)).toBeTruthy();
      for (const sibling of [
        'Plan pane',
        'Readiness pane',
        'Trust pane',
      ].filter((name) => name !== paneName))
        expect(screen.queryByText(sibling)).toBeNull();
      if (control !== 'legacy') {
        catalogMock.mockReturnValue({
          projectId: 'project-uuid',
          platform: { isMobile: false, isDesktop: false },
          entries: ordinary,
        });
        singlePreviewView.rerender(
          withQueryClient(
            <ProjectLayoutRenderer
              projectSlug="project-route"
              layoutSlug="coding"
            />,
          ),
        );
        expect(
          screen.getByRole('button', { name: /Files pane/, hidden: true }),
        ).toBeTruthy();
        expect(screen.getByText('Diff pane /repo/workspace')).toBeTruthy();
        expect(screen.getByText('Terminal pane /repo/workspace')).toBeTruthy();
        expect(screen.getByRole('alert').textContent).toContain(
          'Experimental panes unavailable',
        );
      }
    },
  );

  test('hosts exact builtin panels with the selected layout identity', () => {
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
    const files = createWorkspaceCodingFileBrowserPaneInstance('project-uuid')!;
    const diff = createWorkspaceCodingDiffPaneInstance('project-uuid')!;
    const terminal = createWorkspaceCodingTerminalPaneInstance('project-uuid')!;
    const plan = createWorkspacePlanPaneInstance('project-uuid')!;
    const readiness = createWorkspaceReadinessPaneInstance('project-uuid')!;
    const trust = createWorkspaceTrustPaneInstance('project-uuid')!;
    const pluginDescriptor = {
      version: '1.0',
      id: 'pane:plugin%3Aplaced-plugin:main',
      name: 'Placed plugin',
      actions: [
        {
          type: 'inline-prompt',
          label: 'Review work',
          data: 'Review this work.',
        },
        {
          type: 'external',
          label: 'Review guide',
          data: 'https://example.com/review',
        },
      ],
      rendererId: 'renderer:plugin%3Aplaced-plugin:main',
      renderer: { kind: 'plugin-component', name: 'placed-main' },
      placement: { supportedRegions: ['primary'] },
      modes: [{ id: 'default', contextRequirement: { project: true } }],
      provenance: { origin: 'plugin', pluginId: 'placed-plugin' },
      lifecycle: { stage: 'stable' },
    } as any;
    const pluginInstance = {
      version: '1.0',
      descriptorId: pluginDescriptor.id,
      instanceId: 'instance:plugin:project-uuid:placed-plugin',
      stateKey: 'state:plugin:project-uuid:placed-plugin',
      boundContext: {
        projectId: 'project-uuid',
        contribution: {
          id: 'plugin:placed-plugin:pane',
          version: '1.0.0',
          sourceIdentity: {
            id: 'placed-plugin',
            kind: 'local',
            source: 'plugins/placed-plugin',
          },
          provenance: { origin: 'plugin', pluginId: 'placed-plugin' },
        },
      },
    } as any;
    const PlacedPlugin = () => <div>Placed plugin renderer</div>;
    trustedPluginLayoutMock.mockReturnValue(PlacedPlugin);
    pluginBoundaryMock.mockClear();
    catalogMock.mockReturnValue({
      projectId: 'project-uuid',
      projectSlug: 'project-route',
      entries: [
        {
          instance: coding.instance,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: coding.descriptor,
        },
        {
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
        },
        {
          availability: {
            state: 'unsupported',
            reason: { code: 'unsupported-host', source: 'native-host' },
          },
          descriptor: {
            ...WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
            id: 'workspace:host-unsupported',
            name: 'Host-only pane',
          },
        },
        {
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR,
        },
        {
          instance: files,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
        },
        {
          instance: diff,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
        },
        {
          instance: terminal,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
        },
        {
          instance: plan,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_PLAN_PANE_DESCRIPTOR,
        },
        {
          instance: readiness,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_READINESS_PANE_DESCRIPTOR,
        },
        {
          instance: trust,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_TRUST_PANE_DESCRIPTOR,
        },
        {
          instance: pluginInstance,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: pluginDescriptor,
          selectedRenderer: {
            source: 'primary',
            rendererId: pluginDescriptor.rendererId,
            renderer: pluginDescriptor.renderer,
            contributorProvenance: pluginDescriptor.provenance,
            requiredCapabilities: ['trusted-plugin-react'],
          },
        },
      ],
    });
    navigationMock.setLayout.mockReset();
    codingChatPaneMock.mockReset();
    hostMock.mockReset();
    mobileMock.mockReturnValue(false);
    layoutQueryMock.mockReturnValue({
      data: {
        type: 'coding',
        config: {
          workingDirectory: '/repo/workspace',
          workspaceCompositionFilePane: 'compare',
          workspaceCompositionDiffPane: 'compare',
          workspaceCompositionEvidencePanes: 'compare',
        },
      },
    });
    const view = render(
      withQueryClient(
        <ProjectLayoutRenderer
          projectSlug="project-route"
          layoutSlug="coding"
        />,
      ),
    );
    drillIntoHostPane();
    expect(screen.getByText(/Hosted project-uuid/)).toBeTruthy();
    // Files, diff and terminal remain available with previews off.
    expect(screen.getByText(/instances 3/)).toBeTruthy();
    expect(screen.queryByText('Coding chat pane')).toBeNull();
    expect(screen.getByTestId('coding-center-chat')).toBeTruthy();
    // A drill-in is its page: the host is drawn chromeless (no tab strip, no
    // save notice, no pane-actions chrome), and its selection names a pane
    // only when the reader picks one.
    expect(hostMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        presentation: 'chromeless',
        navigationSelection: 'explicit',
      }),
    );
    // Below the fold a removed drill-in keeps the successor the host names
    // (#3047 leaves the stack as it was).
    const shownPane = new URL(window.location.href).searchParams.get('pane');
    expect(shownPane).not.toBeNull();
    act(() =>
      hostMock.mock.lastCall?.[0].onInstanceRemoved(
        hostMock.mock.lastCall?.[0].document.instances.find(
          (instance: { instanceId: string }) =>
            instance.instanceId === shownPane,
        ),
      ),
    );
    expect(new URL(window.location.href).searchParams.get('pane')).toBe(
      shownPane,
    );
    // The dock's Chat, in the centre: the dock's conversation scope, and no
    // maximize chord for a page that has nothing to maximize.
    expect(chatWorkspacePaneMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        placement: 'fullscreen',
        conversationScope: 'ambient',
        ownsDockShortcuts: false,
      }),
    );
    const label = hostMock.mock.lastCall?.[0].presentationLabel;
    expect(label(coding.instance)).toBe('Coding');
    expect(
      label({ ...coding.instance, descriptorId: 'not-the-catalog-descriptor' }),
    ).toBeNull();
    expect(
      label({
        ...coding.instance,
        boundContext: {
          ...coding.instance.boundContext,
          projectId: 'other-project',
        },
      }),
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: /Files pane/, hidden: true }),
    ).toBeTruthy();
    expect(screen.getByText('Diff pane /repo/workspace')).toBeTruthy();
    expect(screen.getByText('Terminal pane /repo/workspace')).toBeTruthy();
    expect(screen.queryByText('Plan pane')).toBeNull();
    expect(screen.queryByText('Readiness pane')).toBeNull();
    expect(screen.queryByText('Trust pane')).toBeNull();
    act(() => {
      deviceSettingsStore.set('developerToolsEnabled', true);
      deviceSettingsStore.set('experimentalFlowEnabled', true);
      deviceSettingsStore.set('experimentalReadinessEnabled', true);
      deviceSettingsStore.set('experimentalTrustEnabled', true);
    });
    expect(screen.getByText('Plan pane')).toBeTruthy();
    expect(screen.getByText('Readiness pane')).toBeTruthy();
    expect(screen.getByText('Trust pane')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Browser pane' }));
    expect(
      within(screen.getByRole('region', { name: 'Browser' })).getByRole(
        'button',
        { name: /^Open Browser$/ },
      ),
    ).toBeTruthy();
    expect(layoutQueryMock.mock.calls).toEqual(
      expect.arrayContaining([['project-route', 'coding']]),
    );
    expect(hostMock.mock.lastCall?.[0].document.instances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          descriptorId: 'pane:builtin:coding:file-browser',
          boundContext: {
            projectId: 'project-uuid',
            layoutId: 'layout:coding',
            workspaceId: 'project-uuid',
            sourceId: 'builtin:workspace-coding-file-browser',
          },
        }),
      ]),
    );
    expect(hostMock.mock.lastCall?.[0].document.instances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          descriptorId: 'pane:builtin:coding:diff',
          boundContext: {
            projectId: 'project-uuid',
            layoutId: 'layout:coding',
            workspaceId: 'project-uuid',
            sourceId: 'builtin:workspace-coding-diff',
          },
        }),
      ]),
    );
    expect(telemetryTrackMock).toHaveBeenCalledWith(
      'ui.workspace_composition.coding_file_path',
      expect.objectContaining({
        control: 'compare',
        outcome: 'composition-selected',
        fallback_used: 0,
      }),
    );
    expect(telemetryTrackMock).toHaveBeenCalledWith(
      'ui.workspace_composition.coding_diff_path',
      expect.objectContaining({
        category: 'git-diff',
        control: 'compare',
        outcome: 'composition-selected',
        fallback_used: 0,
      }),
    );
    expect(telemetryTrackMock).toHaveBeenCalledWith(
      'ui.workspace_composition.coding_evidence_path',
      expect.objectContaining({
        category: 'evidence',
        control: 'compare',
        outcome: 'composition-selected',
        fallback_used: 0,
      }),
    );
    const receiptCount = telemetryTrackMock.mock.calls.filter(
      ([event]) => event === 'ui.workspace_composition.coding_file_path',
    ).length;
    view.rerender(
      withQueryClient(
        <ProjectLayoutRenderer
          projectSlug="project-route"
          layoutSlug="coding"
        />,
      ),
    );
    expect(
      telemetryTrackMock.mock.calls.filter(
        ([event]) => event === 'ui.workspace_composition.coding_file_path',
      ),
    ).toHaveLength(receiptCount);

    // The drill-in page is hidden (and inert) while the Chat page shows; the
    // pane's own wiring is what this asserts, so reach it where it is.
    fireEvent.click(
      screen.getByRole('button', { name: /Files pane/, hidden: true }),
    );
    expect(navigationMock.setLayout).toHaveBeenCalledWith(
      'project-route',
      'coding',
      {
        openFilePreviewIntent: {
          projectSlug: 'project-route',
          path: 'src/app.ts',
        },
        // The pane's own row write, named so the Chat position leaves the
        // preview to the pane (#3040 round 4).
        from: 'pane',
      },
    );

    const hostProps = hostMock.mock.lastCall?.[0];
    expect(hostProps.runtime).toBeInstanceOf(WorkspacePaneHostRuntime);
    const basis = createDirectAnswerBasisPaneInstance(
      'project-uuid',
      'session-basis',
      'turn-basis',
    )!;
    expect(hostProps.renderPane(basis)).not.toBeNull();
    expect(hostProps.admitRestoredInstance(basis)).toEqual(basis);
    const basisMcp = createDirectAnswerBasisMcpPaneOccurrence(
      'project-uuid',
      'session-basis',
      'turn-basis',
    )!;
    expect(hostProps.admitRestoredInstance(basisMcp.instance)).toEqual(
      basisMcp.instance,
    );
    expect(
      hostProps.admitRestoredInstance({
        ...basisMcp.instance,
        stateKey: 'forged',
      }),
    ).toBeNull();
    expect(
      hostProps.renderPane(basisMcp.instance, {
        displayMode: 'inline',
        availableDisplayModes: ['inline'],
        requestDisplayMode: () => true,
      }),
    ).not.toBeNull();
    expect(
      hostProps.admitRestoredInstance(
        createDirectAnswerBasisPaneInstance(
          'project-route',
          'session-basis',
          'turn-basis',
        ),
      ),
    ).toBeNull();
    expect(
      hostProps.renderPane({
        ...basis,
        boundContext: { ...basis.boundContext, projectId: 'other-project' },
      }),
    ).not.toBeNull();
    const open = vi.fn(() => WORKSPACE_PANE_OPENED);
    act(() => {
      hostProps.onOpenActionChange({ open });
      hostProps.onOpenCatalog({
        type: 'split',
        targetGroupId: 'catalog-target',
        orientation: 'vertical',
        placement: 'after',
      });
    });
    expect(
      screen.getByRole('dialog', { name: 'Add workspace pane' }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Host-only pane Not supported here',
      }),
    );
    expect(
      screen.getByText('This host does not support this pane.'),
    ).toBeTruthy();
    // The Coding occurrence is the stack's Chat page: the picker never offers
    // it as a pane.
    expect(
      within(
        screen.getByRole('dialog', { name: 'Add workspace pane' }),
      ).queryByText('Coding'),
    ).toBeNull();
    const codingTrigger = screen.getByRole('button', {
      name: 'Files Open in this workspace',
    });
    codingTrigger.focus();
    fireEvent.click(codingTrigger);
    expect(codingTrigger.closest('li')?.textContent).toContain(
      'This pane is already open in this workspace.',
    );
    expect(open).not.toHaveBeenCalled();
    expect(
      screen.getByRole('dialog', { name: 'Add workspace pane' }),
    ).toBeTruthy();
    const preview = createFilePreviewPaneInstance(
      {
        version: '1.0',
        projectSlug: 'project-route',
        path: 'src/restored.ts',
        wrap: true,
      },
      'project-uuid',
      'a'.repeat(32),
    )!;
    expect(
      writeFilePreviewPaneState(window.localStorage, preview.stateKey, {
        version: '1.0',
        projectSlug: 'project-route',
        path: 'src/restored.ts',
        wrap: true,
      }),
    ).toBe(true);
    expect(hostProps.admitRestoredInstance(preview)).toEqual(preview);

    const browserPreview = createBrowserPreviewPaneInstance(
      {
        version: '2.0',
        projectId: 'project-uuid',
        browserSessionId: 'bs_0f8f7c1e-9a41-4f2b-9d4a-2b8b1c0e5a77',
        updatedAt: '2026-08-09T00:00:00.000Z',
      },
      'project-uuid',
      'b'.repeat(32),
    )!;
    expect(
      writeBrowserPreviewPaneState(
        window.localStorage,
        browserPreview.stateKey,
        {
          version: '2.0',
          projectId: 'project-uuid',
          browserSessionId: 'bs_0f8f7c1e-9a41-4f2b-9d4a-2b8b1c0e5a77',
          updatedAt: '2026-08-09T00:00:00.000Z',
        },
      ),
    ).toBe(true);
    expect(hostProps.admitRestoredInstance(browserPreview)).toEqual(
      browserPreview,
    );
    expect(hostProps.admitRestoredInstance(pluginInstance)).toEqual(
      pluginInstance,
    );
    render(hostProps.renderPane(pluginInstance));
    expect(screen.getByText('Placed plugin renderer')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Review guide' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review work' })).toBeNull();
    expect(pluginBoundaryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginName: 'placed-plugin',
        projectSlug: 'project-route',
      }),
    );
    expect(pluginBoundaryMock).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Open Placed plugin',
      }),
    );
    expect(open).toHaveBeenCalledWith(
      pluginInstance,
      undefined,
      expect.objectContaining({ type: 'split' }),
    );
    const currentHost = hostMock.mock.lastCall?.[0];
    const customized: WorkspacePaneHostDocumentV1 = {
      ...currentHost.document,
      instances: [...currentHost.document.instances, pluginInstance],
      activeInstanceId: pluginInstance.instanceId,
      root: {
        type: 'split',
        id: 'custom-split',
        orientation: 'horizontal',
        ratio: 0.6,
        first: currentHost.document.root,
        second: {
          type: 'tabs',
          id: 'plugin-group',
          instanceIds: [pluginInstance.instanceId],
          selectedInstanceId: pluginInstance.instanceId,
        },
      },
    };
    act(() => currentHost.onDocumentChange(customized));
    act(() => deviceSettingsStore.set('experimentalTrustEnabled', false));
    const withdrawn = hostMock.mock.lastCall?.[0].document;
    expect(
      withdrawn.instances.map(
        (instance: { instanceId: string }) => instance.instanceId,
      ),
    ).toContain(pluginInstance.instanceId);
    expect(withdrawn.root).toMatchObject({
      type: 'split',
      id: 'custom-split',
      ratio: 0.6,
      second:
        customized.root.type === 'split' ? customized.root.second : undefined,
    });
    expect(withdrawn.activeInstanceId).toBe(pluginInstance.instanceId);
    const beforeRevocation = catalogMock.mock.results.at(-1)?.value;
    catalogMock.mockReturnValue({
      ...beforeRevocation,
      entries: beforeRevocation.entries.filter(
        (candidate: { descriptor: { id: string } }) =>
          candidate.descriptor.id !== pluginDescriptor.id,
      ),
    });
    act(() => deviceSettingsStore.set('experimentalTrustEnabled', true));
    expect(
      hostMock.mock.lastCall?.[0].document.instances.map(
        (instance: { instanceId: string }) => instance.instanceId,
      ),
    ).not.toContain(pluginInstance.instanceId);
    const liveCatalog = catalogMock.mock.results.at(-1)?.value;
    catalogMock.mockReturnValue({
      ...liveCatalog,
      entries: liveCatalog.entries.filter(
        (candidate: { descriptor: { id: string } }) =>
          candidate.descriptor.id !==
          WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR.id,
      ),
    });
    view.rerender(
      <ProjectLayoutRenderer projectSlug="project-route" layoutSlug="coding" />,
    );
    expect(screen.getByRole('alert').textContent).toContain(
      'Coding file workspace unavailable',
    );
    expect(screen.getByRole('alert').textContent).toContain(
      "The file pane couldn't load.",
    );
  });

  test('passes an unavailable Browser Preview catalog resolution to its sole creator', () => {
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
        boundContext: { projectId: 'project-uuid', sourceId: 'builtin:coding' },
      },
    )!;
    catalogMock.mockReturnValue({
      projectId: 'project-uuid',
      entries: [
        {
          instance: coding.instance,
          availability: { state: 'available' },
          descriptor: coding.descriptor,
        },
        {
          availability: { state: 'available' },
          descriptor: WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
        },
        {
          availability: {
            state: 'temporarily-unavailable',
            reason: { code: 'health-unavailable', source: 'health' },
          },
          descriptor: WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR,
        },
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
        {
          instance: createWorkspaceCodingTerminalPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspacePlanPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_PLAN_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspaceReadinessPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_READINESS_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspaceTrustPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_TRUST_PANE_DESCRIPTOR,
        },
      ],
    });
    codingChatPaneMock.mockReset();
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });

    render(
      withQueryClient(
        <ProjectLayoutRenderer projectSlug="demo" layoutSlug="workspace" />,
      ),
    );

    // The launcher moved from the Coding tab's body into the stack's Views
    // panel; it still receives the catalog's own resolution.
    expect(codingChatPaneMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Browser pane' }));
    expect(
      (
        within(screen.getByRole('region', { name: 'Browser' })).getByRole(
          'button',
          {
            name: /^Open Browser$/,
          },
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      within(screen.getByRole('region', { name: 'Browser' })).getByRole(
        'status',
      ).textContent,
    ).toMatch(/\S/);
  });

  test('finds the Browser pane entry when the server issued its per-Project occurrence (the real catalog shape, #90)', () => {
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
        boundContext: { projectId: 'project-uuid', sourceId: 'builtin:coding' },
      },
    )!;
    catalogMock.mockReturnValue({
      projectId: 'project-uuid',
      entries: [
        {
          instance: coding.instance,
          availability: { state: 'available' },
          descriptor: coding.descriptor,
        },
        {
          availability: { state: 'available' },
          descriptor: WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
        },
        {
          // What GET /api/projects/:slug/panes returns since wave 2: the
          // Browser descriptor WITH its catalogue occurrence.
          instance: workspaceBrowserPaneCatalogInstance('project-uuid')!,
          availability: {
            state: 'temporarily-unavailable',
            reason: { code: 'health-unavailable', source: 'health' },
          },
          descriptor: WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR,
        },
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
        {
          instance: createWorkspaceCodingTerminalPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspacePlanPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_PLAN_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspaceReadinessPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_READINESS_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspaceTrustPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_TRUST_PANE_DESCRIPTOR,
        },
      ],
    });
    codingChatPaneMock.mockReset();
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });

    render(
      withQueryClient(
        <ProjectLayoutRenderer projectSlug="demo" layoutSlug="workspace" />,
      ),
    );

    // The launcher moved from the Coding tab's body into the stack's Views
    // panel; it still receives the catalog's own resolution.
    expect(codingChatPaneMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Browser pane' }));
    expect(
      (
        within(screen.getByRole('region', { name: 'Browser' })).getByRole(
          'button',
          {
            name: /^Open Browser$/,
          },
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      within(screen.getByRole('region', { name: 'Browser' })).getByRole(
        'status',
      ).textContent,
    ).toMatch(/\S/);
  });

  /**
   * #1596. The picker's Open button had three click paths that completed with
   * nothing on screen. These drive the real `openCatalogEntry` and the real
   * modal, with a host whose `open` returns each refusal the controller can
   * produce, and assert the sentence the reader gets.
   */
  function renderPickerHost(
    extraEntries: ReadonlyArray<Record<string, unknown>> = [],
  ) {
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
    // A file preview occurrence is in the catalog but never in the host's
    // baseline document, so its card renders an enabled "Open".
    const preview = createFilePreviewPaneInstance(
      {
        version: '1.0',
        projectSlug: 'project-route',
        path: 'src/pickable.ts',
        wrap: true,
      },
      'project-uuid',
      'c'.repeat(32),
    )!;
    // An occurrence the catalog calls available that this build cannot render.
    // The mechanism is the MISSING BUILTIN RENDERER:
    // `getBuiltinWorkspacePaneRenderer` has nothing for this synthetic plugin
    // descriptor. The trusted-plugin half of that condition never runs — the
    // entry carries no `selectedRenderer`, so `trustedPluginLayout` is already
    // `null` from the `selectedRenderer?.renderer.kind === 'plugin-component'`
    // guard before `resolveClientTrustedPluginLayout` would be consulted (the
    // test below asserts the mock is not called).
    //
    // The fixture is necessarily synthetic: the real resolver cannot emit this
    // pair. `resolveWorkspacePaneAvailability` returns
    // `temporarily-unavailable`/`unsupported` for any `input.renderer !==
    // 'present'` (`packages/contracts/src/workspace-pane-availability.ts`), so
    // a live catalog never offers Open for an occurrence with no client
    // renderer. The branch is a defence against a catalog that disagrees with
    // this build, and this is the only way to reach it.
    const unrenderableDescriptor = {
      version: '1.0',
      id: 'pane:plugin%3Aunrenderable:main',
      name: 'Unrenderable pane',
      rendererId: 'renderer:plugin%3Aunrenderable:main',
      renderer: { kind: 'plugin-component', name: 'unrenderable-main' },
      placement: { supportedRegions: ['primary'] },
      modes: [{ id: 'default', contextRequirement: { project: true } }],
      provenance: { origin: 'plugin', pluginId: 'unrenderable' },
      lifecycle: { stage: 'stable' },
    } as any;
    const unrenderableInstance = {
      version: '1.0',
      descriptorId: unrenderableDescriptor.id,
      instanceId: 'instance:plugin:project-uuid:unrenderable',
      stateKey: 'state:plugin:project-uuid:unrenderable',
      boundContext: { projectId: 'project-uuid' },
    } as any;
    // Reset only, so the fixture does not inherit the placed-plugin component
    // another test in this file installs. It is NOT what makes the entry
    // unrenderable — see above.
    trustedPluginLayoutMock.mockReturnValue(undefined);
    catalogMock.mockReturnValue({
      projectId: 'project-uuid',
      projectSlug: 'project-route',
      entries: [
        {
          instance: coding.instance,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: coding.descriptor,
        },
        // A pane for the host to hold: the Coding occurrence gates the host
        // but is the stack's Chat page, not one of its panes.
        {
          instance:
            createWorkspaceCodingFileBrowserPaneInstance('project-uuid')!,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
        },
        {
          instance: preview,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
        },
        {
          instance: unrenderableInstance,
          availability: {
            state: 'available',
            reason: { code: 'ready', source: 'resolver' },
          },
          descriptor: unrenderableDescriptor,
        },
        ...extraEntries,
      ],
    });
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    hostMock.mockClear();
    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />);
    return hostMock.mock.lastCall?.[0];
  }

  /**
   * #2465: the Device pane is host-global and dock-only (its descriptor
   * declares `supportedRegions: ['docked']` and no Project context). The
   * catalog carries it because a dock region resolves it there, but a
   * layout's picker places panes in the layout's own regions, where the
   * host then refuses the Project-less occurrence as "belongs to a different
   * Project". So the picker does not offer it.
   */
  test('does not offer the dock-only Device pane in a layout (#2465)', () => {
    const hostProps = renderPickerHost([
      {
        instance: WORKSPACE_DEVICE_PANE_INSTANCE,
        availability: {
          state: 'available',
          reason: { code: 'ready', source: 'resolver' },
        },
        descriptor: WORKSPACE_DEVICE_PANE_DESCRIPTOR,
      },
    ]);
    act(() => {
      hostProps.onOpenActionChange({ open: vi.fn(() => ({ ok: true })) });
      hostProps.onOpenCatalog({ type: 'add', targetGroupId: 'root' });
    });
    const dialog = screen.getByRole('dialog', { name: 'Add workspace pane' });
    expect(
      within(dialog).getByRole('button', { name: 'Open File Preview' }),
    ).toBeTruthy();
    expect(within(dialog).queryByText('Device')).toBeNull();
    expect(
      within(dialog).queryByRole('button', { name: 'Open Device' }),
    ).toBeNull();
  });

  /**
   * #2465 follow-on: a layout that already holds the Device pane (from before
   * the picker stopped offering it) says where it lives — not "belongs to a
   * different Project" — keyed on the picker's own predicate, and offers to
   * open it in the dock or remove it from the layout.
   */
  test('a Device pane already in a layout says it lives in the dock, and can be opened there or removed', () => {
    const deviceEntry = {
      instance: WORKSPACE_DEVICE_PANE_INSTANCE,
      availability: {
        state: 'available',
        reason: { code: 'ready', source: 'resolver' },
      },
      descriptor: WORKSPACE_DEVICE_PANE_DESCRIPTOR,
    };
    const first = renderPickerHost([deviceEntry]);
    const close = vi.fn(async () => {});
    act(() => {
      first.onOpenActionChange({ open: vi.fn(), close });
      first.onDocumentChange({
        instances: [
          createWorkspaceCodingFileBrowserPaneInstance('project-uuid')!,
          WORKSPACE_DEVICE_PANE_INSTANCE,
        ],
      });
    });
    drillIntoHostPane(WORKSPACE_DEVICE_PANE_INSTANCE.instanceId);
    const hostProps = hostMock.mock.lastCall?.[0];
    const slot = within(
      render(<>{hostProps.renderPane(WORKSPACE_DEVICE_PANE_INSTANCE)}</>)
        .container,
    );
    expect(slot.getByText('The Device pane lives in the dock')).toBeTruthy();
    expect(
      slot.queryByText('This pane belongs to a different Project.'),
    ).toBeNull();
    fireEvent.click(slot.getByRole('button', { name: 'Open in dock' }));
    expect(showSurfaceMock).toHaveBeenCalledWith('device');
    fireEvent.click(slot.getByRole('button', { name: 'Remove from layout' }));
    expect(close).toHaveBeenCalledWith(
      WORKSPACE_DEVICE_PANE_INSTANCE.instanceId,
    );
  });

  test.each([
    [
      'no-lease',
      'This tab cannot save workspace changes right now, so the pane was not opened.',
    ],
    ['refused', 'This workspace cannot hold that pane, so it was not opened.'],
    ['already-open', 'That pane is already open in this workspace.'],
    [
      'not-persisted',
      'Station could not save the workspace layout, so the pane was not opened.',
    ],
  ])(
    'reports a %s refusal in the pane picker and keeps its control usable',
    (reason, sentence) => {
      const hostProps = renderPickerHost();
      const open = vi.fn(() => ({ ok: false, reason }));
      act(() => {
        hostProps.onOpenActionChange({ open });
        hostProps.onOpenCatalog({ type: 'add', targetGroupId: 'root' });
      });
      const dialog = screen.getByRole('dialog', { name: 'Add workspace pane' });
      const openButton = within(dialog).getByRole('button', {
        name: 'Open File Preview',
      });
      fireEvent.click(openButton);

      expect(open).toHaveBeenCalledOnce();
      expect(within(dialog).getByText(sentence)).toBeTruthy();
      // Assertive, because the reader did not go looking for this — see the
      // modal's own comment.
      expect(
        within(dialog).getByRole('alert', {
          name: 'Workspace pane could not open',
        }).textContent,
      ).toContain(sentence);
      // The picker stays on screen with its control live: a refusal is
      // information, and `no-lease` can clear while it is still open.
      expect(
        screen.getByRole('dialog', { name: 'Add workspace pane' }),
      ).toBeTruthy();
      expect(
        within(dialog)
          .getByRole('button', { name: 'Open File Preview' })
          .hasAttribute('disabled'),
      ).toBe(false);

      // A second attempt that succeeds closes the picker and takes the
      // sentence with it.
      const opened = vi.fn(() => ({ ok: true }));
      act(() => {
        hostProps.onOpenActionChange({ open: opened });
      });
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Open File Preview' }),
      );
      expect(opened).toHaveBeenCalledOnce();
      expect(
        screen.queryByRole('dialog', { name: 'Add workspace pane' }),
      ).toBeNull();
      expect(screen.queryByText(sentence)).toBeNull();
    },
  );

  test('reports a selection this build has no renderer for', () => {
    const hostProps = renderPickerHost();
    const open = vi.fn(() => WORKSPACE_PANE_OPENED);
    act(() => {
      hostProps.onOpenActionChange({ open });
      hostProps.onOpenCatalog({ type: 'add', targetGroupId: 'root' });
    });
    // The catalog offered an available occurrence with no builtin renderer in
    // this build. The card said "available" and the click was real, so it gets
    // a sentence rather than the silent return it used to take.
    const dialog = screen.getByRole('dialog', { name: 'Add workspace pane' });
    trustedPluginLayoutMock.mockClear();
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Open Unrenderable pane' }),
    );
    expect(open).not.toHaveBeenCalled();
    // Pins the mechanism the comment names: the trusted-plugin resolver is
    // never reached for an entry with no `selectedRenderer`, so this test
    // cannot silently start passing for the other half of the condition.
    expect(trustedPluginLayoutMock).not.toHaveBeenCalled();
    expect(
      within(dialog).getByRole('alert', {
        name: 'Workspace pane could not open',
      }).textContent,
    ).toContain('This workspace cannot hold that pane, so it was not opened.');
    expect(
      screen.getByRole('dialog', { name: 'Add workspace pane' }),
    ).toBeTruthy();
  });

  test('withdraws the pane picker when the host that owns it goes away', () => {
    const hostProps = renderPickerHost();
    act(() => {
      hostProps.onOpenActionChange({ open: vi.fn(() => ({ ok: true })) });
      hostProps.onOpenCatalog({ type: 'add', targetGroupId: 'root' });
    });
    expect(
      screen.getByRole('dialog', { name: 'Add workspace pane' }),
    ).toBeTruthy();

    // The host publishes null from the same effect cleanup that runs when it
    // unmounts. The picker is its control, so it goes too — rather than
    // staying up to report a refusal for a click with nowhere to land.
    //
    // `flushSync` is what makes this a test of the RENDER rather than of the
    // clearing effect: it commits the state update and paints without letting
    // React run passive effects first, so a picker that only disappeared once
    // an effect had cleared `catalogRequest` would still be on screen here —
    // and that one frame is enough to click.
    flushSync(() => {
      hostProps.onOpenActionChange(null);
    });
    expect(
      screen.queryByRole('dialog', { name: 'Add workspace pane' }),
    ).toBeNull();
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

  test('passes compact presentation to the sole host without changing its pane set', () => {
    mobileMock.mockReturnValue(true);
    // The complete catalog fixture is covered above; reusing it would hide the
    // responsive assertion under unrelated renderer expectations.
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
        boundContext: { projectId: 'project-uuid', sourceId: 'builtin:coding' },
      },
    )!;
    catalogMock.mockReturnValue({
      projectId: 'project-uuid',
      entries: [
        {
          instance: coding.instance,
          availability: { state: 'available' },
          descriptor: coding.descriptor,
        },
        {
          availability: { state: 'available' },
          descriptor: WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
        },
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
        {
          instance: createWorkspaceCodingTerminalPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspacePlanPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_PLAN_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspaceReadinessPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_READINESS_PANE_DESCRIPTOR,
        },
        {
          instance: createWorkspaceTrustPaneInstance('project-uuid')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_TRUST_PANE_DESCRIPTOR,
        },
      ],
    });
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });

    render(
      withQueryClient(
        <ProjectLayoutRenderer projectSlug="demo" layoutSlug="workspace" />,
      ),
    );

    expect(
      screen.getByText(/Hosted project-uuid; instances 3; compact yes/),
    ).toBeTruthy();
    expect(hostMock.mock.lastCall?.[0].runtime).toBeInstanceOf(
      WorkspacePaneHostRuntime,
    );
  });

  test.each(['files', 'diff'])(
    'does not host a cross-Project %s pane occurrence',
    (panel) => {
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
      const files = createWorkspaceCodingFileBrowserPaneInstance(
        panel === 'files' ? 'other-project' : 'project-uuid',
      )!;
      const diff = createWorkspaceCodingDiffPaneInstance(
        panel === 'diff' ? 'other-project' : 'project-uuid',
      )!;
      catalogMock.mockReturnValue({
        projectId: 'project-uuid',
        entries: [
          {
            instance: coding.instance,
            availability: { state: 'available' },
            descriptor: coding.descriptor,
          },
          {
            availability: { state: 'available' },
            descriptor: WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
          },
          {
            instance: files,
            availability: { state: 'available' },
            descriptor: WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
          },
          {
            instance: diff,
            availability: { state: 'available' },
            descriptor: WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
          },
        ],
      });
      layoutQueryMock.mockReturnValue({
        data: {
          type: 'coding',
          config: { workingDirectory: '/repo/workspace' },
        },
      });

      render(
        <ProjectLayoutRenderer
          projectSlug="project-route"
          layoutSlug="workspace"
        />,
      );

      expect(screen.getByText(/Hosted project-uuid/)).toBeTruthy();
      expect(
        panel === 'files'
          ? screen.queryByRole('button', { name: /Files pane/ })
          : screen.queryByText(/Diff pane/),
      ).toBeNull();
    },
  );

  test('renders restored dynamic file previews when the Coding host is available even if its catalog entry is coming soon', () => {
    const coding = paneAdaptationFromLayoutTab(
      {
        id: 'coding',
        label: 'Coding',
        component: { kind: 'builtin-component', name: 'coding' },
      },
      {
        layoutSlug: 'coding',
        instanceScope: 'project:demo:source:builtin:coding',
        modeContextRequirement: { project: true, source: true },
        boundContext: { projectId: 'demo', sourceId: 'builtin:coding' },
      },
    )!;
    catalogMock.mockReturnValue({
      projectId: 'demo',
      entries: [
        {
          instance: coding.instance,
          availability: { state: 'available' },
          descriptor: coding.descriptor,
        },
        {
          instance: createWorkspaceCodingFileBrowserPaneInstance('demo')!,
          availability: { state: 'available' },
          descriptor: WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
        },
        {
          availability: { state: 'coming-soon' },
          descriptor: WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
        },
      ],
    });
    layoutQueryMock.mockReturnValue({ data: { type: 'coding', config: {} } });
    render(<ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />);
    expect(screen.getByText(/Hosted demo/)).toBeTruthy();

    const preview = createFilePreviewPaneInstance(
      {
        version: '1.0',
        projectSlug: 'demo',
        path: 'src/restored.ts',
        wrap: true,
      },
      'demo',
      'c'.repeat(32),
    )!;
    expect(
      writeFilePreviewPaneState(window.localStorage, preview.stateKey, {
        version: '1.0',
        projectSlug: 'demo',
        path: 'src/restored.ts',
        wrap: true,
      }),
    ).toBe(true);
    drillIntoHostPane(preview.instanceId);
    const host = hostMock.mock.lastCall?.[0];
    expect(host.admitRestoredInstance(preview)).toEqual(preview);
    expect(host.renderPane(preview)).not.toBeNull();
  });

  test('re-renders that change nothing keep every pane-host input identical, so the host does no work (station#3794)', () => {
    const coding = paneAdaptationFromLayoutTab(
      {
        id: 'coding',
        label: 'Coding',
        component: { kind: 'builtin-component', name: 'coding' },
      },
      {
        layoutSlug: 'coding',
        instanceScope: 'project:demo:source:builtin:coding',
        modeContextRequirement: { project: true, source: true },
        boundContext: { projectId: 'demo', sourceId: 'builtin:coding' },
      },
    )!;
    // Production shape after the availability-facts fix: the catalog hook
    // returns a new result object per render while its ENTRIES keep identity
    // until the catalogue itself changes. The callbacks below must depend on
    // the entries (an availability change has to re-run the host's sweep),
    // so entries are stable here and the churn under test is the call site's
    // own — inline arrows churn against a stable catalogue too.
    const entries = [
      {
        descriptor: coding.descriptor,
        instance: coding.instance,
        availability: {
          state: 'available',
          reason: { code: 'ready', source: 'resolver' },
        },
      },
      {
        descriptor: WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
        instance: createWorkspaceCodingFileBrowserPaneInstance('demo')!,
        availability: {
          state: 'available',
          reason: { code: 'ready', source: 'resolver' },
        },
      },
    ];
    catalogMock.mockImplementation(() => ({ projectId: 'demo', entries }));
    layoutQueryMock.mockReturnValue({
      data: { type: 'coding', config: { workingDirectory: '/repo/workspace' } },
    });
    hostMock.mockReset();
    hostEffectMock.mockReset();

    const view = render(
      <ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />,
    );
    expect(screen.getByText(/Hosted demo/)).toBeTruthy();
    const first = hostMock.mock.calls[0][0];

    view.rerender(
      <ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />,
    );
    view.rerender(
      <ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />,
    );
    view.rerender(
      <ProjectLayoutRenderer projectSlug="demo" layoutSlug="coding" />,
    );

    // The host really did render again — this is not "nothing happened".
    expect(hostMock.mock.calls.length).toBeGreaterThanOrEqual(4);
    const last = hostMock.mock.lastCall?.[0];
    for (const input of [
      'document',
      'operationalAvailability',
      'operationalEventContext',
      'admitRestoredInstance',
      'onInstanceRemoved',
      'presentationLabel',
    ] as const) {
      expect(last[input], input).toBe(first[input]);
    }
    // Four renders of the parent, one run of the host work they key.
    expect(hostEffectMock).toHaveBeenCalledTimes(1);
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

describe('ProjectLayoutRenderer past the wide fold (#3040 review M5)', () => {
  test('a URL naming the Terminal on a wide screen mounts the Terminal once — the lower panel’s — and never a second in the host', async () => {
    const matchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === '(min-width: 1280px)',
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    terminalMounts.count = 0;
    try {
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
      const terminal =
        createWorkspaceCodingTerminalPaneInstance('project-uuid')!;
      catalogMock.mockReturnValue({
        projectId: 'project-uuid',
        projectSlug: 'project-route',
        entries: [
          {
            instance: coding.instance,
            availability: { state: 'available' },
            descriptor: coding.descriptor,
          },
          {
            instance: terminal,
            availability: { state: 'available' },
            descriptor: WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
          },
        ],
      });
      mobileMock.mockReturnValue(false);
      layoutQueryMock.mockReturnValue({
        data: {
          type: 'coding',
          config: { workingDirectory: '/repo/workspace' },
        },
      });
      render(
        <ProjectLayoutRenderer
          projectSlug="project-route"
          layoutSlug="coding"
        />,
      );
      await act(async () => undefined);
      drillIntoHostPane(terminal.instanceId);
      await act(async () => undefined);
      // Past the fold the tool removed from beside Chat leaves the side
      // panel to its launcher (#3047): the URL names no pane, rather than
      // the successor the host names. Another pane's removal changes nothing.
      const scopeKey = new URL(window.location.href).searchParams.get(
        'paneScope',
      );
      act(() =>
        navigationStore.updateParams({
          pane: coding.instance.instanceId,
          paneScope: scopeKey,
        }),
      );
      act(() => hostMock.mock.lastCall?.[0].onInstanceRemoved(terminal));
      expect(new URL(window.location.href).searchParams.get('pane')).toBe(
        coding.instance.instanceId,
      );
      act(() => hostMock.mock.lastCall?.[0].onInstanceRemoved(coding.instance));
      expect(new URL(window.location.href).searchParams.get('pane')).toBeNull();
      // Past the fold the Terminal is the lower panel's: one on the page,
      // and one mount in all — the host was never handed it, not even for
      // the render before the URL's `?pane=` became the panel.
      expect(screen.getAllByText('Terminal pane /repo/workspace')).toHaveLength(
        1,
      );
      expect(terminalMounts.count).toBe(1);
      expect(
        document
          .querySelector('.coding-workbench__lower')
          ?.getAttribute('data-active'),
      ).toBe('true');
      // The lower panel asks its pane frame to fill it; a block frame left
      // the terminal a 16px strip at 1440 (WorkspacePaneFrame.fill.geometry).
      expect(
        screen
          .getByText('Terminal pane /repo/workspace')
          .closest('section[data-workspace-pane-lifecycle]')
          ?.classList.contains('workspace-pane-frame--fill'),
      ).toBe(true);
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: matchMedia,
      });
    }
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
