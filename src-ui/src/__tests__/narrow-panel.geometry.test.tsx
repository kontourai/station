/**
 * @vitest-environment jsdom
 *
 * The left panel's icons, measured in a real engine, narrow and wide: every one
 * from New chat to Updates has one box, one drawn size, one line width and one
 * ink. In the narrow panel they also stand on one centre line in rows of one
 * height, and a dot sits on the same corner everywhere. An icon that is new or
 * sized by itself fails here.
 *
 * jsdom computes no layout, so this renders the real sidebar with everything a
 * panel can hold and measures its markup in Chromium.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const NOW = '2026-12-25T08:00:00.000Z';
const projects = [
  { id: 'p1', slug: 'web', name: 'Acme Web' },
  { id: 'p2', slug: 'docs', name: 'Docs site' },
];
vi.mock('../hooks/useScopedAttention', () => ({
  useScopedAttention: () => ({
    attention: {
      items: [
        {
          id: 'needs_input:c1',
          kind: 'needs_input',
          title: 'Which region?',
          sessionId: 'c1',
          source: { threadId: 'c1' },
          openHref: '/chats/c1',
          projectSlug: 'web',
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
    },
    query: {},
  }),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { name: 'Ada Lovelace' } }),
}));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => () => {},
  useShowSurfacePage: () => () => {},
}));
// `main` shows Home, so Home is the open page.
vi.mock('../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => null,
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects, isLoading: false }),
  useProjectsRead: () => ({
    data: projects,
    error: null,
    errorUpdatedAt: 0,
    dataUpdatedAt: 0,
    fetchStatus: 'idle',
    refetch: async () => undefined,
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../contexts/NavigationContext', () => {
  const navigation = {
    selectedProject: null,
    selectedProjectLayout: null,
    navigate: () => {},
    setProject: () => {},
    setLayout: () => {},
    setDockState: () => {},
    setActiveChat: () => {},
    pathname: '/',
  };
  return {
    useNavigation: (selector?: (value: typeof navigation) => unknown) =>
      selector ? selector(navigation) : navigation,
    useNavigationActions: () => navigation,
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
  useHostRequestAuthorityScope: () => undefined,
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
    scopeKey: 'narrow-panel',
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
// An open Project's channels, without their reads.
vi.mock(
  '../components/project-conversations/useProjectConversationIndex',
  () => ({
    useProjectConversationIndex: () => ({
      channels: {
        entries: [],
        isPending: false,
        isError: true,
        projectMissing: false,
        setupUnfinished: true,
        retry: () => {},
        retryUnread: () => {},
      },
    }),
  }),
);
vi.mock('@kontourai/station-sdk', () => {
  const none = () => ({ data: [] });
  const unknown = () => ({ data: undefined });
  const mutation = () => ({ mutate: () => {}, isPending: false });
  return {
    useFeaturePreviewsQuery: none,
    useOrchestrationSessionsQuery: none,
    useCoreUpdateStatusQuery: unknown,
    useProjectLayoutsQuery: () => ({
      data: [{ id: 'l1', slug: 'tasks', name: 'Tasks', type: 'tasks' }],
    }),
    useBoardAvailabilityQuery: unknown,
    useTasksQuery: none,
    useReadMarkerSummaryQuery: unknown,
    usePersonalLayoutsQuery: () => ({
      data: [{ id: 'b1', slug: 'daily', name: 'Daily brief', icon: '▦' }],
    }),
    usePersonalAppOrderCapability: unknown,
    usePluginsQuery: none,
    useAgentsQuery: none,
    useSkillsQuery: none,
    useModelConnectionsQuery: none,
    // Its last check failed, so Customize and the pinned row carry a dot.
    useEngineConnectionsQuery: () => ({
      data: [
        {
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
        },
      ],
    }),
    useIntegrationsQuery: none,
    useGlobalKnowledgeStatusQuery: unknown,
    useACPConnectionsQuery: none,
    useACPConnectionRegistryQuery: none,
    useReorderProjectsMutation: mutation,
    useCreatePersonalLayoutMutation: mutation,
    useUpdatePersonalLayoutMutation: mutation,
    useDeletePersonalLayoutMutation: mutation,
    useReorderPersonalLayoutsMutation: mutation,
    useAddProjectLayoutFromPluginMutation: mutation,
    usePromotePersonalLayoutMutation: mutation,
  };
});

import { markHomeStartPainted } from '../app-shell/after-home-paint';
import { ProjectSidebar } from '../components/project-sidebar/ProjectSidebar';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { deviceSettingsStore } from '../lib/device-settings-store';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = [
  '../index.css',
  '../components/NavRow.css',
  '../components/project-sidebar/ProjectSidebar.css',
  '../components/project-sidebar/ProjectSidebarBoards.css',
  '../components/project-sidebar/PinnedRows.css',
  '../components/project-conversations/ProjectConversationList.css',
  '../components/project-sidebar/SidebarSections.css',
  '../components/project-sidebar/ProjectSidebarFooter.css',
  '../components/project-sidebar/QuietSidebar.css',
  '../components/updates/Updates.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);
// The Customize dot loads after the person's first view.
markHomeStartPainted();

async function panelMarkup(collapsed: boolean): Promise<string> {
  deviceSettingsStore.set('projectSidebarCollapsed', collapsed);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <AccountPreferencesContext.Provider
        value={{
          status: 'account',
          saving: false,
          retrying: false,
          waitingForConnection: false,
          error: false,
          conflict: false,
          data: { schemaVersion: 1, values: { customizePins: ['engines'] } },
          save: () => {},
          retry: () => {},
        }}
      >
        <KeyboardShortcutsProvider>
          <ProjectSidebar />
        </KeyboardShortcutsProvider>
      </AccountPreferencesContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: 'Customize, needs attention' });
  await screen.findByRole('button', { name: /Daily brief$/ });
  await screen.findByRole('button', { name: 'Discover' });
  await screen.findByRole('button', { name: 'Engines, needs attention' });
  if (!collapsed) {
    fireEvent.click(
      screen.getByRole('button', { name: 'Show Acme Web views' }),
    );
    await screen.findByRole('button', { name: 'Overview' });
    await screen.findByRole('button', { name: 'New channel in Acme Web' });
  }
  const html = screen.getByRole('navigation', {
    name: 'Primary navigation',
  }).outerHTML;
  unmount();
  return html;
}

interface Row {
  name: string;
  height: number;
  /** The row's and its icon's distance from the panel's centre line. */
  off: number;
  current: boolean;
  tile: boolean;
  icon?: {
    box: [number, number];
    off: [number, number];
    drawn: number;
    line: number;
    ink: string;
  };
  dot?: [number, number];
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)('the left panel, in a real engine', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(cleanup);

  test.each([
    { width: 44, theme: 'light', box: 20, drawn: [13.9, 16.6] },
    { width: 52, theme: 'dark', box: 20, drawn: [13.9, 16.6] },
    { width: 216, theme: 'light', box: 18, drawn: [12.7, 14.9] },
    { width: 216, theme: 'dark', box: 18, drawn: [12.7, 14.9] },
  ])(
    'every icon looks equally large and heavy ($width px, $theme)',
    async ({ width, theme, box, drawn }) => {
      const narrow = width < 100;
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        const markup = await panelMarkup(narrow);
        await page.setContent(
          `<html data-theme="${theme}"><style>${css}
          .sidebar { width: ${width}px !important; min-width: 0 !important; max-width: none !important; }</style>
          <div style="display:flex;height:900px">${markup}</div></html>`,
        );
        const rows = await page.evaluate((): Row[] => {
          const panel = document.querySelector('.sidebar')!;
          const { left, width: wide } = panel.getBoundingClientRect();
          // The border is on the right edge alone.
          const line = left + (wide - 1) / 2;
          const middle = (rect: DOMRect) => [
            (rect.left + rect.right) / 2,
            (rect.top + rect.bottom) / 2,
          ];
          return [
            // The wide panel's rows also have buttons at their end, with
            // their own marks: a disclosure, a menu, a handle.
            ...panel.querySelectorAll(
              '.sidebar__project-btn, .sidebar__nav-btn, .sidebar__project-view, .conversation-list__add, .sidebar__section-add, .updates-control',
            ),
          ]
            .filter((node) => node.getBoundingClientRect().width > 0)
            .map((node) => {
              const rect = node.getBoundingClientRect();
              const [x, y] = middle(rect);
              const tile = node.querySelector('.project-icon');
              const svg = tile ? null : node.querySelector('svg');
              // A Project's dot stands in the badges beside its button, not
              // inside it, where the wide panel's count would be.
              const dotScope = tile ? (node.nextElementSibling ?? node) : node;
              const dot = [...dotScope.querySelectorAll('span')].find((span) =>
                /dot/.test(span.className),
              );
              const row: Row = {
                name:
                  node.getAttribute('aria-label') ??
                  node.getAttribute('title') ??
                  node.textContent ??
                  '',
                height: rect.height,
                off: x - line,
                current: node.getAttribute('aria-current') === 'page',
                tile: Boolean(tile),
              };
              const mark = (tile ?? svg)?.getBoundingClientRect();
              if (dot && mark) {
                const at = middle(dot.getBoundingClientRect());
                row.dot = [at[0] - mark.right, at[1] - mark.top];
              }
              if (svg) {
                const edges = [...svg.querySelectorAll<SVGGraphicsElement>('*')]
                  .filter(
                    (shape) => 'getBBox' in shape && !shape.children.length,
                  )
                  .map((shape) => {
                    const box = shape.getBBox();
                    const matrix = shape.getScreenCTM()!;
                    return {
                      left: box.x * matrix.a + matrix.e,
                      top: box.y * matrix.d + matrix.f,
                      right: (box.x + box.width) * matrix.a + matrix.e,
                      bottom: (box.y + box.height) * matrix.d + matrix.f,
                      line: getComputedStyle(shape),
                      scale: matrix.a,
                    };
                  });
                const { strokeWidth, vectorEffect } = edges[0].line;
                const thick =
                  Number.parseFloat(strokeWidth) *
                  (vectorEffect === 'non-scaling-stroke' ? 1 : edges[0].scale);
                const span = (from: 'left' | 'top', to: 'right' | 'bottom') =>
                  Math.max(...edges.map((edge) => edge[to])) -
                  Math.min(...edges.map((edge) => edge[from])) +
                  thick;
                const box = svg.getBoundingClientRect();
                const at = middle(box);
                row.icon = {
                  box: [box.width, box.height],
                  off: [at[0] - line, at[1] - y],
                  drawn: Math.max(span('left', 'right'), span('top', 'bottom')),
                  line: thick,
                  ink: getComputedStyle(svg).color,
                };
              }
              return row;
            });
        });

        const icons = rows.filter((row) => row.icon);
        const names = icons.map((row) => row.name);
        for (const name of [
          'New chat',
          'Home',
          'Chats',
          'Automations',
          'Engines',
          'New Project',
          'Discover',
          'Customize',
          'Settings',
          'Updates',
          ...(narrow ? [] : ['Overview', 'Tasks', 'New channel']),
        ])
          expect(
            names.filter((label) => label.startsWith(name)),
            name,
          ).toHaveLength(1);
        const resting = icons.find((row) => !row.current)!.icon!.ink;
        for (const { name, icon, current } of icons) {
          expect(icon!.box, name).toEqual([box, box]);
          expect(icon!.drawn, name).toBeGreaterThanOrEqual(drawn[0]);
          expect(icon!.drawn, name).toBeLessThanOrEqual(drawn[1]);
          expect(icon!.line, name).toBeCloseTo(1.5, 1);
          expect(icon!.off[1], name).toBeCloseTo(0, 0);
          if (current) expect(icon!.ink, name).not.toBe(resting);
          else expect(icon!.ink, name).toBe(resting);
        }
        const tiles = rows.filter((row) => row.tile);
        expect(tiles).toHaveLength(projects.length);
        if (!narrow) {
          // These stand elsewhere: beside a heading, beside the account, or
          // one step in, under their Project.
          const column = icons.filter(
            ({ name }) =>
              !/^(New Project|New channel|Updates|Overview|Tasks)/.test(name),
          );
          for (const { name, icon } of column)
            expect(icon!.off[0], name).toBeCloseTo(column[0].icon!.off[0], 0);
          // One plus stands under the other.
          const [add, addChannel] = ['New Project', 'New channel'].map(
            (start) => icons.find(({ name }) => name.startsWith(start))!,
          );
          expect(addChannel.icon!.off[0]).toBeCloseTo(add.icon!.off[0], 0);
          return;
        }
        for (const { name, icon, height, off } of icons) {
          expect(icon!.off[0], name).toBeCloseTo(0, 0);
          expect(height, name).toBe(32);
          expect(off, name).toBeCloseTo(0, 0);
        }
        for (const { name, height, off } of tiles) {
          expect(height, name).toBe(40);
          expect(off, name).toBeCloseTo(0, 0);
        }
        // Chats, a pinned item, a Project, Customize.
        const dots = rows.filter((row) => row.dot);
        expect(dots.map((row) => row.name)).toHaveLength(4);
        for (const { name, dot } of dots) {
          expect(dot![0], name).toBeCloseTo(1, 0);
          expect(dot![1], name).toBeCloseTo(-1, 0);
        }
      } finally {
        await page.close();
      }
    },
    120_000,
  );
});

test.skipIf(chromiumAvailable)(
  'narrow panel geometry: Chromium is not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the narrow ' +
        'panel could not be measured. This is a missing precondition, not a ' +
        'passing check. Install it with `npm run install:playwright`.',
    );
  },
);
