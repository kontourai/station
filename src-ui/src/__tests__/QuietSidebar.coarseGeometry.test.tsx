/**
 * @vitest-environment jsdom
 *
 * The quiet sidebar's rows in the phone drawer, measured in a real engine
 * (`navigation-11`): every row the drawer adds or
 * relabels (Automations, an app, Discover, Customize, Settings) and the
 * Updates and account controls beside Settings are at least 44px tall and
 * wide, and none overlaps the next.
 *
 * jsdom evaluates no media query and computes no layout, so this renders the
 * real parts, puts their markup into Chromium inside the expanded drawer with
 * the cascade-resolved stylesheets, and measures at 390px. A Customize item
 * pinned to the sidebar (`navigation-09`) is one of the rows measured.
 */

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import type { ContextType } from 'react';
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
import { strayPresses } from '../../../tests/helpers/stray-presses';

vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({ data: [] }),
  usePersonalLayoutsQuery: () => ({
    data: [{ id: 'b1', slug: 'daily', name: 'Daily brief', icon: '▦' }],
  }),
  useCreatePersonalLayoutMutation: () => ({
    isPending: false,
    mutate: () => {},
  }),
  useUpdatePersonalLayoutMutation: () => ({ mutate: () => {} }),
  useDeletePersonalLayoutMutation: () => ({ mutate: () => {} }),
  usePersonalAppOrderCapability: () => ({ data: undefined }),
  useReorderPersonalLayoutsMutation: () => ({ mutate: () => {} }),
  usePluginsQuery: () => ({ data: [] }),
  useAddProjectLayoutFromPluginMutation: () => ({ mutate: () => {} }),
  usePromotePersonalLayoutMutation: () => ({ mutate: () => {} }),
  useCoreUpdateStatusQuery: () => ({ data: undefined }),
  useAgentsQuery: () => ({ data: [] }),
  useSkillsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => ({ data: [] }),
  // An engine whose last check failed, so the Customize row carries its dot
  // (an engine turned off on purpose raises none).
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
  useIntegrationsQuery: () => ({ data: [] }),
  useGlobalKnowledgeStatusQuery: () => ({ data: undefined }),
  useACPConnectionsQuery: () => ({ data: [] }),
  useACPConnectionRegistryQuery: () => ({ data: [] }),
}));
// The Customize signals the footer's dot reads ask for the host's request
// authority, which exists only inside a connection.
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: '' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [], isLoading: false }),
}));
vi.mock('../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => null,
}));
// The place rows read these to say which page is current and which rows show.
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurfacePage: () => () => {},
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { name: 'Ada Lovelace' } }),
}));
vi.mock('../contexts/ManagedPolicyContext', () => ({
  useManagedPolicySummary: () => undefined,
}));
vi.mock('../hooks/useConnectedServerUpdateContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../hooks/useConnectedServerUpdateContext')
  >()),
  useConnectedServerUpdateContext: () => ({
    apiBase: '',
    scopeKey: 'quiet-sidebar-geometry',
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

import { markHomeStartPainted } from '../app-shell/after-home-paint';
import PinnedRows from '../components/project-sidebar/PinnedRows';
import { ProjectSidebarNav } from '../components/project-sidebar/ProjectSidebarNav';
import QuietSidebarPart from '../components/project-sidebar/QuietSidebar';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = [
  '../index.css',
  '../components/NavRow.css',
  '../components/project-sidebar/ProjectSidebar.css',
  '../components/project-sidebar/ProjectSidebarBoards.css',
  '../components/project-sidebar/PinnedRows.css',
  '../components/project-sidebar/ProjectSidebarFooter.css',
  '../components/project-sidebar/QuietSidebar.css',
  '../components/updates/Updates.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

/** A person with Providers pinned. */
const PINS_ACCOUNT: ContextType<typeof AccountPreferencesContext> = {
  status: 'account',
  saving: false,
  retrying: false,
  waitingForConnection: false,
  error: false,
  conflict: false,
  data: { schemaVersion: 1, values: { customizePins: ['providers'] } },
  save: () => {},
  retry: () => {},
};

// The Customize dot loads after the person's first view (`AfterFirstView`);
// this measures the drawer after it.
markHomeStartPainted();

/** The drawer's body and footer as the quiet sidebar renders them. */
async function drawerMarkup(): Promise<string> {
  const props = {
    collapsed: false,
    isMobile: true,
    navigate: () => {},
    activePath: '/',
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { container, unmount } = render(
    <QueryClientProvider client={queryClient}>
      <div className="sidebar__body">
        <ProjectSidebarNav
          {...props}
          onOpenDockChats={() => {}}
          dockChats="list in the dock"
          chatsNeedYou={0}
        />
        <AccountPreferencesContext.Provider value={PINS_ACCOUNT}>
          <PinnedRows {...props} />
        </AccountPreferencesContext.Provider>
        <QuietSidebarPart part="apps" {...props} />
      </div>
      <QuietSidebarPart part="footer" {...props} />
    </QueryClientProvider>,
  );
  // Installed app rows load separately from Discover. Capture the complete drawer.
  await screen.findByRole('button', { name: 'Daily brief actions' });
  expect(screen.getByRole('button', { name: 'Discover' })).toBeTruthy();
  expect(
    await screen.findByRole('button', { name: 'Customize, needs attention' }),
  ).toBeTruthy();
  const html = container.innerHTML;
  unmount();
  return html;
}

const TARGETS = [
  ['Automations', '[aria-label="Automations"]'],
  ['Providers', '[data-pinned-id="providers"] .sidebar__project-btn'],
  [
    'Providers actions',
    '[data-pinned-id="providers"] .sidebar__board-menu-trigger',
  ],
  [
    'Daily brief',
    '.sidebar__board-row:not([data-pinned-id]) .sidebar__project-btn',
  ],
  [
    'Daily brief actions',
    '.sidebar__board-row:not([data-pinned-id]) .sidebar__board-menu-trigger',
  ],
  ['Discover', '[aria-label="Discover"]'],
  ['Customize', '[aria-label="Customize, needs attention"]'],
  ['Settings', '[aria-label="Settings"]'],
  ['Updates', '.sidebar__update .updates-control'],
  ['Account', '.sidebar__account'],
] as const;

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'the quiet sidebar in the phone drawer, in a real engine',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });
    afterEach(cleanup);

    test.each([
      { hasTouch: true, width: 390 },
      { hasTouch: false, width: 390 },
    ])(
      'every row and control is a 44px target and none overlaps (touch=$hasTouch)',
      async ({ hasTouch, width }) => {
        const context = await browser.newContext({
          viewport: { width, height: 844 },
          hasTouch,
        });
        try {
          const page = await context.newPage();
          await page.setContent(
            `<style>${css}</style><nav class="sidebar sidebar--expanded">${await drawerMarkup()}</nav>`,
          );
          const boxes = await page.evaluate(
            (targets) =>
              targets.map(([name, selector]) => {
                const node = document.querySelector(selector);
                if (!node) throw new Error(`${name} did not render`);
                const box = node.getBoundingClientRect();
                return {
                  name,
                  top: box.top,
                  bottom: box.bottom,
                  left: box.left,
                  right: box.right,
                  width: box.width,
                  height: box.height,
                };
              }),
            TARGETS.map(([name, selector]) => [name, selector]),
          );
          for (const box of boxes) {
            expect(box.height, box.name).toBeGreaterThanOrEqual(44);
            expect(box.width, box.name).toBeGreaterThanOrEqual(44);
          }
          for (const [index, box] of boxes.entries()) {
            for (const other of boxes.slice(index + 1)) {
              const overlaps =
                box.left < other.right &&
                other.left < box.right &&
                box.top < other.bottom &&
                other.top < box.bottom;
              expect(overlaps, `${box.name} overlaps ${other.name}`).toBe(
                false,
              );
            }
          }
        } finally {
          await context.close();
        }
      },
      120_000,
    );

    test('a mouse press on a pinned or an app row reaches the button it points at', async () => {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        await page.setContent(
          `<style>${css}</style><nav class="sidebar">${await drawerMarkup()}</nav>`,
        );
        for (const [name, selector] of TARGETS.filter(([name]) =>
          /^(Providers|Daily brief)/.test(name),
        ))
          expect(
            await strayPresses(page, page.locator(selector)),
            name,
          ).toEqual([]);
        // The icon keeps its ink from the name to the row's end.
        const icon = page.locator('[data-pinned-id="providers"] svg').first();
        const inks: string[] = [];
        for (const [, selector] of TARGETS.slice(1, 3)) {
          await page.locator(selector).hover();
          inks.push(
            await icon.evaluate((node) => getComputedStyle(node).color),
          );
        }
        expect(inks[1]).toBe(inks[0]);
      } finally {
        await page.close();
      }
    }, 120_000);
  },
);
