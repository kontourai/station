import { DEFAULT_REGION_ARRANGEMENT_RECORD } from '@kontourai/station-contracts/device-settings';
/**
 * E2E: Project Architecture
 *
 * Verifies the project-centric UI: sidebar, project CRUD, layout navigation,
 * provider settings, and coding layout rendering.
 *
 * Uses page.route to mock API responses for isolation from backend state.
 */
import { expect, type Page, test } from '@playwright/test';
import { CODING_STARTER_CATALOG } from './fixtures/project-layout-catalog';
import {
  chatDockShell,
  documentFitsViewportWidth,
  expectBoxWithinViewport,
  expectRegionTabs,
  FIRST_RENDER_TIMEOUT_MS,
  moveRegionThroughGrab,
  moveTabToRegion,
  showRegionThroughOverflowMenu,
  showSurfaceInEmptyRegion,
  surfaceDockShell,
} from './helpers/region-placement';
import { fulfillStationShellRead } from './helpers/station-shell-fixtures';

const STATUS_READY = JSON.stringify({
  ready: true,
  acp: { connected: false, connections: [] },
  clis: {},
  prerequisites: [],
  providers: {
    configuredChatReady: true,
    configured: [],
    detected: { ollama: false, bedrock: false },
  },
});

const SEED_STORAGE = `
  window.localStorage.setItem('station-connect-connections', JSON.stringify([
    { id: 'c1', name: 'Dev Server', url: window.location.origin, lastConnected: Date.now() }
  ]));
  window.localStorage.setItem('station-connect-connections-active', 'c1');
`;

/**
 * The ids the SERVER mints: `randomUUID()` in `project-service.ts` and in the
 * project layout routes. `p1`/`l1` was shorthand until #2158 gave the ids a
 * job — a chip's dock pane is `layout:<projectId>/<layoutId>` and the grammar
 * refuses anything that is not a lowercase UUID, so a fixture carrying the
 * shorthand would silently make every chip in this spec undockable and hide a
 * regression behind a shape no real record has.
 */
const ALPHA_PROJECT_ID = '4d0f9c21-8b3e-4a57-9f62-0c18ab7d5e34';
const CHAT_LAYOUT_ID = '7a63be05-1c94-4d28-8e10-3f5b6d9c2a71';

const TEST_PROJECTS = [
  {
    id: ALPHA_PROJECT_ID,
    slug: 'alpha',
    name: 'Alpha',
    icon: '🚀',
    description: 'First project',
    hasWorkingDirectory: false,
    layoutCount: 1,
    hasKnowledge: false,
  },
];

const ALPHA_LAYOUTS = [
  {
    id: CHAT_LAYOUT_ID,
    slug: 'chat',
    projectSlug: 'alpha',
    type: 'chat',
    name: 'Chat',
    icon: '💬',
  },
];

const ALPHA_CONFIG = {
  id: ALPHA_PROJECT_ID,
  slug: 'alpha',
  name: 'Alpha',
  icon: '🚀',
  description: 'First project',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const CHAT_LAYOUT = {
  id: CHAT_LAYOUT_ID,
  slug: 'chat',
  projectSlug: 'alpha',
  type: 'chat',
  name: 'Chat',
  icon: '💬',
  config: {
    tabs: [{ id: 'main', label: 'Chat', component: 'chat' }],
    globalSkills: [],
  },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const PROVIDERS = [
  {
    id: 'prov1',
    type: 'ollama',
    name: 'Local Ollama',
    config: { baseUrl: 'http://localhost:11434' },
    enabled: true,
    capabilities: ['llm'],
  },
];

async function seedRoutes(page: import('@playwright/test').Page) {
  await page.route('**/api/**', async (route) => {
    if (await fulfillStationShellRead(route)) return;
    await route.fallback();
  });
  return Promise.all([
    page.addInitScript(SEED_STORAGE),
    page.route('**/api/system/status', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: STATUS_READY,
      }),
    ),
    page.route('**/api/projects', (r) => {
      if (r.request().method() === 'GET')
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: TEST_PROJECTS }),
        });
      // POST — create project
      return r.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { ...ALPHA_CONFIG, slug: 'new-project', name: 'New Project' },
        }),
      });
    }),
    page.route('**/api/projects/icon-candidates**', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
    page.route('**/api/projects/alpha', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: ALPHA_CONFIG }),
      }),
    ),
    page.route('**/api/projects/alpha/layouts', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: ALPHA_LAYOUTS }),
      }),
    ),
    page.route('**/api/projects/alpha/layouts/chat', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: CHAT_LAYOUT }),
      }),
    ),
    page.route('**/api/providers', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: PROVIDERS }),
      }),
    ),
    page.route('**/api/agents', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
    page.route('**/layouts', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
    // The real inventory route answers `{ plugins }`, not the envelope
    // (src-server/routes/plugins/plugin-install-routes.ts). The envelope made
    // the registry degrade and raise an "Extensions unavailable" notice over
    // the phone's maximized dock header.
    page.route('**/api/plugins', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ plugins: [] }),
      }),
    ),
    page.route('**/api/branding', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: {} }),
      }),
    ),
    page.route('**/api/auth/status', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ authenticated: true }),
      }),
    ),
    page.route('**/api/config/app', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { defaultModel: 'claude-sonnet', region: 'us-east-1' },
        }),
      }),
    ),
    page.route('**/api/models/**', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
    page.route('**/api/fs/browse**', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { path: '/tmp/new-project', entries: [] },
        }),
      }),
    ),
    page.route('**/api/coding/repos**', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            workspace: '/tmp/new-project',
            workspaceIsRepo: false,
            repos: [],
          },
        }),
      }),
    ),
  ]);
}

/**
 * The project row sits beside other controls that carry its name — the reorder
 * handle ("Reorder Alpha"), and, once the project is selected, a layout chip
 * row labelled "Alpha layouts" (#2063, which retired the expand/collapse
 * chevron archive#1629 added). Target the row's project-navigation button by
 * its exact accessible name so a non-exact match cannot resolve one of those
 * instead. The project's icon is decorative (`ProjectIcon` is aria-hidden
 * beside the name), so the name is the project's name alone.
 */
function alphaProjectButton(page: Page) {
  return page.getByRole('button', { name: 'Alpha', exact: true });
}

function primaryNavigation(page: Page) {
  return page.getByRole('navigation', { name: 'Primary navigation' });
}

async function openProjectWorkspace(page: Page) {
  await page.getByText('Open workspace', { exact: true }).click();
  return page.getByRole('region', { name: 'Workspace views' });
}

/** Opens the Customize page from the sidebar and returns its item list. */
async function openCustomize(page: Page) {
  await primaryNavigation(page)
    .getByRole('button', { name: 'Customize', exact: true })
    .click();
  await expect(page).toHaveURL(/\/customize$/);
  const list = page.getByRole('navigation', { name: 'Customize' });
  await expect(list).toBeVisible();
  return list;
}

test.describe('Project Sidebar', () => {
  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
    await page.goto('/');
    // The sidebar now ships expanded, so project names are visible immediately.
    await expect(alphaProjectButton(page)).toBeVisible({
      timeout: 10_000,
    });
  });

  test('sidebar renders with projects and nav items', async ({ page }) => {
    await expect(alphaProjectButton(page)).toBeVisible({
      timeout: 10000,
    });
    const navigation = primaryNavigation(page);
    await expect(
      navigation.getByRole('button', { name: 'New Project', exact: true }),
    ).toBeVisible();
    await expect(
      navigation.getByRole('button', { name: 'Home', exact: true }),
    ).toBeVisible();
    for (const gone of ['Activity', 'Agents', 'Connections', 'System']) {
      await expect(
        navigation.getByRole('button', { name: gone, exact: true }),
      ).toHaveCount(0);
    }
    // …and the configuration destinations are items on the Customize page.
    // Connections is not one of them: its parts are.
    const sections = await openCustomize(page);
    for (const item of ['Agents', 'Skills', 'Engines', 'Providers', 'Tools']) {
      await expect(
        sections.getByRole('link', { name: new RegExp(`^${item}\\b`) }),
      ).toBeVisible();
    }
    await expect(
      sections.getByRole('link', { name: /^Connections/ }),
    ).toHaveCount(0);
  });

  test('the fullscreen chat layout publishes no dock-slot clearance', async ({
    page,
  }) => {
    // archive#3972. `--dock-slot-size` is the shell's ONE clearance
    // derivation: every route reserves space for whatever it says. A
    // fullscreen chat pane is INSIDE the layout, not over it, so it has
    // nothing to clear — and when it published anyway, this route reserved
    // 320px for a dock that is not on screen.
    //
    // Asserted at the route rather than at the hook: the hook's own tests pass
    // the flag explicitly, so they cannot catch the call site passing the
    // wrong one, which is the mistake that produced the defect.
    await page.route('**/api/projects/alpha/layouts', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: ALPHA_LAYOUTS }),
      }),
    );
    await page.goto('/projects/alpha/layouts/chat');
    await expect(
      page.getByRole('button', { name: 'Switch layout' }),
    ).toBeVisible({ timeout: 10_000 });

    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue('--dock-slot-size')
          .trim(),
      ),
      'the fullscreen chat pane must not reserve route space for an absent dock',
    ).toBe('');
  });

  test('header shows a layout switcher on a layout view', async ({ page }) => {
    // Override the seedRoutes catch-all `**/layouts` (→ []) so the switcher's
    // project-layouts query resolves to the real list (last route wins).
    await page.route('**/api/projects/alpha/layouts', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: ALPHA_LAYOUTS }),
      }),
    );
    await page.goto('/projects/alpha/layouts/chat');
    // The breadcrumb's layout segment is now a switcher dropdown. Target it
    // directly — a layout view renders two `banner` headers (app toolbar +
    // workspace tab header), so a bare getByRole('banner') is ambiguous.
    const switcher = page.getByRole('button', { name: 'Switch layout' });
    await expect(switcher).toBeVisible({ timeout: 10_000 });
    await switcher.click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Chat/ })).toBeVisible();
  });

  test('project page shows layout affordances', async ({ page }) => {
    await alphaProjectButton(page).click();
    await expect(page).toHaveURL(/\/projects\/alpha$/);
    await expect(page.getByRole('heading', { name: 'Alpha' })).toBeVisible();
    const workspace = await openProjectWorkspace(page);
    await expect(
      workspace.getByRole('button', { name: '+ Add layout', exact: true }),
    ).toBeVisible();
    await expect(
      workspace.getByRole('button', { name: '+ Add pane', exact: true }),
    ).toBeVisible();
  });

  test('browser Back dismisses the layout picker without leaving the project', async ({
    page,
  }) => {
    await alphaProjectButton(page).click();
    const workspace = await openProjectWorkspace(page);
    await workspace
      .getByRole('button', { name: '+ Add layout', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Add layout' });
    await expect(dialog).toBeVisible();
    const projectUrl = page.url();

    await page.goBack();

    await expect(dialog).not.toBeVisible();
    await expect(page).toHaveURL(projectUrl);
    await expect(page.getByRole('heading', { name: 'Alpha' })).toBeVisible();
  });

  test('layout picker does not invent a starter while the catalog loads', async ({
    page,
  }) => {
    await page.route('**/api/projects/layouts/available', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      });
    });

    await alphaProjectButton(page).click();
    const workspace = await openProjectWorkspace(page);
    await workspace
      .getByRole('button', { name: '+ Add layout', exact: true })
      .click();

    const dialog = page.getByRole('dialog', { name: 'Add layout' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Coding/ })).toHaveCount(0);
    await expect(
      dialog.getByRole('status', { name: 'Loading more layouts' }),
    ).toBeVisible();
  });

  test('failed layout catalog remains stable, bounded, and recoverable', async ({
    page,
  }) => {
    let catalogRequests = 0;
    let catalogAvailable = false;
    await page.route('**/api/projects/layouts/available', (route) => {
      catalogRequests += 1;
      return catalogAvailable
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: CODING_STARTER_CATALOG,
            }),
          })
        : route.fulfill({ status: 503, body: 'catalog unavailable' });
    });
    await alphaProjectButton(page).click();
    const workspace = await openProjectWorkspace(page);

    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 700 });
      if (width === 320) {
        await workspace
          .getByRole('button', { name: '+ Add layout', exact: true })
          .click();
      }
      const dialog = page.getByRole('dialog', { name: 'Add layout' });
      await expect(dialog.getByRole('button', { name: /Coding/ })).toHaveCount(
        0,
      );
      await expect(dialog.getByRole('alert')).toContainText(
        "Couldn't load layouts",
        { timeout: 10_000 },
      );
      await expect(
        dialog.getByRole('button', { name: 'Retry now' }),
      ).toBeVisible();
      const box = await dialog.boundingBox();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? width)).toBeLessThanOrEqual(width);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    }

    const dialog = page.getByRole('dialog', { name: 'Add layout' });
    expect(catalogRequests).toBe(4);
    catalogAvailable = true;
    await dialog.getByRole('button', { name: 'Retry now' }).click();
    await expect(dialog.getByRole('button', { name: /Coding/ })).toBeVisible({
      timeout: 5_000,
    });
    await dialog
      .getByRole('button', { name: 'Close layout picker', exact: true })
      .click();

    const requestsAfterClose = catalogRequests;
    // Proving the absence of the former timer-driven request requires
    // observing beyond one full legacy refresh interval. This is not used to
    // drive UI state: the recovery assertion above remains event-driven.
    await new Promise((resolve) => setTimeout(resolve, 3_200));
    expect(catalogRequests).toBe(requestsAfterClose);
  });

  test('standard catalog applies the shared Coding starter in one tap', async ({
    page,
  }) => {
    let appliedLayoutBody: Record<string, unknown> | null = null;
    await page.route('**/api/projects/layouts/available', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: CODING_STARTER_CATALOG,
        }),
      }),
    );
    await page.route('**/api/projects/alpha/layouts/apply', async (route) => {
      if (route.request().method() === 'POST') {
        appliedLayoutBody = route.request().postDataJSON();
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { slug: 'coding', type: 'coding' },
          }),
        });
      }
      return route.fallback();
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/projects/alpha');
    await expect(page.getByRole('heading', { name: 'Alpha' })).toBeVisible();
    const workspace = await openProjectWorkspace(page);
    await workspace
      .getByRole('button', { name: '+ Add layout', exact: true })
      .click();
    await page
      .getByRole('dialog', { name: 'Add layout' })
      .getByRole('button', { name: /Coding/ })
      .click();

    await expect
      .poll(() => appliedLayoutBody)
      .toMatchObject({ layoutId: 'builtin:coding' });
    await expect(page.getByRole('dialog', { name: 'Add layout' })).toHaveCount(
      0,
    );
  });
});

test.describe('Project Navigation', () => {
  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
    await page.goto('/');
    // The sidebar now ships expanded, so project names are visible immediately.
    await expect(alphaProjectButton(page)).toBeVisible({
      timeout: 10_000,
    });
  });

  test('clicking a layout chip navigates to that layout', async ({ page }) => {
    // `seedRoutes` registers its catch-all `**/layouts` after the Alpha
    // layouts route, and the last-registered route wins, so the chip row
    // would be empty. Re-declare Alpha's route, then reload so Home's
    // first-project read is not already cached empty.
    await page.route('**/api/projects/alpha/layouts', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: ALPHA_LAYOUTS }),
      }),
    );
    await page.reload();
    await alphaProjectButton(page).click();
    await expect(page).toHaveURL(/\/projects\/alpha$/);
    await page
      .getByRole('toolbar', { name: 'Alpha layouts' })
      .getByRole('button', { name: 'Chat', exact: true })
      .click();
    await expect(page).toHaveURL(/\/projects\/alpha\/layouts\/chat$/);
    await expect(
      page.getByRole('button', { name: 'Switch layout' }),
    ).toBeVisible();
  });

  test('new project form renders', async ({ page }) => {
    await primaryNavigation(page)
      .getByRole('button', { name: 'New Project', exact: true })
      .click();
    await expect(page).toHaveURL(/\/projects\/new/);
    await expect(page.locator('#new-project-name')).toBeVisible({
      timeout: 5000,
    });
    await expect(
      page.getByRole('button', { name: 'Create project', exact: true }),
    ).toBeVisible();
  });

  test('switching the source keeps the typed name and folder', async ({
    page,
  }) => {
    await page.goto('/projects/new');
    const name = page.getByRole('textbox', { name: 'Name', exact: true });
    await name.click();
    await name.fill('Delivery notes');
    // Drive the tiles the way a person does: click what is drawn.
    const tile = (title: string) =>
      page.locator('.new-project-modal__intent', { hasText: title });
    await tile('A folder').click();
    await page
      .getByPlaceholder('~/code/my-project')
      .fill('/tmp/delivery-notes');
    await tile('Start empty').click();
    await expect(name).toHaveValue('Delivery notes');
    await tile('A folder').click();
    await expect(page.getByPlaceholder('~/code/my-project')).toHaveValue(
      '/tmp/delivery-notes',
    );
    // No layout is chosen at creation, so there is nothing to browse.
    await expect(page.getByRole('button', { name: 'Browse all' })).toHaveCount(
      0,
    );
    await expect(page.getByText(/Starter layout/i)).toHaveCount(0);
  });

  test('a folder that is a Git repository says so, stays contained on phone and creates no layout', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let layoutPosts = 0;
    await page.route('**/api/coding/repos**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            workspace: '/tmp/git-workspace',
            workspaceIsRepo: true,
            repos: [
              {
                root: '/tmp/git-workspace',
                name: 'git-workspace',
                relativePath: '.',
                branch: 'main',
              },
            ],
            workspaceStatus: { branch: 'main', uncommittedChanges: 2 },
          },
        }),
      }),
    );
    await page.route('**/api/projects/new-project/layouts/apply', (route) => {
      layoutPosts += 1;
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { slug: 'coding' } }),
      });
    });

    await page.goto('/projects/new');
    await page.getByRole('radio', { name: /^A folder/ }).check();
    await page
      .getByPlaceholder('~/code/my-project')
      .fill('/tmp/git-workspace/');
    // What the server found in the folder, before anything is created.
    await expect(
      page.getByText('Git repository · branch main · 2 uncommitted changes'),
    ).toBeVisible();
    const identityIcon = page.getByRole('button', {
      name: 'Choose project icon',
    });
    const identityName = page.getByLabel('Name');
    await expect(identityIcon).toBeVisible();
    await expect(identityName).toBeVisible();
    await expect
      .poll(async () => (await identityIcon.boundingBox())?.width ?? 0)
      .toBe(44);
    await expect
      .poll(async () => (await identityName.boundingBox())?.width ?? 0)
      .toBeGreaterThan(240);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await expect(identityName).toHaveValue('Git Workspace');
    await page
      .getByRole('button', { name: 'Create project', exact: true })
      .click();
    await expect(page).toHaveURL(/\/projects\/new-project$/);
    expect(layoutPosts).toBe(0);
  });

  test('a malformed Git URL is caught on the form and makes no request', async ({
    page,
  }) => {
    const acquisitionRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/repository-acquisitions'))
        acquisitionRequests.push(request.url());
    });
    await page.goto('/projects/new');
    await page.getByRole('radio', { name: /^Clone from Git/ }).check();
    await page.getByLabel('Repository URL').fill('github.com owner repo');
    await page
      .getByRole('button', { name: 'Create project', exact: true })
      .click();

    await expect(page.getByRole('alert')).toHaveText(
      "That doesn't look like a Git URL",
    );
    expect(acquisitionRequests).toEqual([]);
    await expect(page).toHaveURL(/\/projects\/new/);
  });
});

test.describe('Provider Settings', () => {
  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
    await page.goto('/');
    // The sidebar now ships expanded, so project names are visible immediately.
    await expect(alphaProjectButton(page)).toBeVisible({
      timeout: 10_000,
    });
  });

  test('the Engines item renders from the Customize list', async ({ page }) => {
    const sections = await openCustomize(page);
    await sections.getByRole('link', { name: /^Engines\b/ }).click();
    // 'Engines' is the h1 there, under a Customize eyebrow; the item stays
    // marked current in the list beside it.
    await expect(page).toHaveURL(/\/customize\/engines$/);
    await expect(
      sections.getByRole('link', { name: /^Engines\b/ }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(
      page.getByRole('heading', { name: 'Engines', exact: true }),
    ).toBeVisible({ timeout: 5000 });
  });
});

test.describe('ChatDock', () => {
  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
    await page.goto('/');
    // archive#1064 removed the "Chat Dock" label; the dock is identified by its own
    // container now, which is what these tests actually care about.
    await expect(page.locator('.chat-dock')).toBeVisible({
      timeout: FIRST_RENDER_TIMEOUT_MS,
    });
  });

  test('the ambient dock host adds no element between the shell and the dock', async ({
    page,
  }) => {
    // archive#3973. The dock renders THROUGH a chromeless WorkspacePaneHost
    // now, and the whole point of chromeless is that you cannot tell from the
    // DOM: the shell positions the dock with child combinators
    // (`.app__main > [data-region="left"]`, `:has(> [data-region])`), so one
    // wrapper node is enough to un-place it — which is exactly what happened,
    // and the desktop dock measured x=0.
    await expect(
      page.locator('.workspace-pane-host', { has: page.locator('.chat-dock') }),
      'the chromeless host must contribute no element around the dock',
    ).toHaveCount(0);
    // #2046 2b: a region's tab strip is the region bar's, and it renders
    // only for a region holding two or more panes. The default dock holds
    // Chat alone, so there is still no strip here — the pane's own toolbar
    // is worth more than the pane's name (#1064).
    await expect(
      page.locator('.chat-dock').getByRole('tablist'),
      'a one-pane region renders no tab strip',
    ).toHaveCount(0);
    // And the dock is still where the shell put it: a DIRECT child of the
    // main region, which is what those combinators require.
    expect(
      await page.evaluate(() => {
        const dock = document.querySelector('.chat-dock');
        return dock?.parentElement?.className ?? null;
      }),
      'the dock must remain a direct child of the shell main region',
    ).toMatch(/app__main/);
  });

  /**
   * #1541. This replaces "docks Home through the ambient document and returns
   * the same dock slot to Chat", whose premise is gone: Home is not a dock
   * occupant any more. #928 C2a made Home the `main` region's surface, which
   * declares `main` and nothing else (`REGION_SURFACE_REGISTRY`), and C2b
   * deleted the whole surface-owned docking path — `WorkspacePaneDockAction`,
   * its "Dock this pane" button and the `Docked pane:` occupant picker are
   * scanned out of the UI tree by `region-surface-boundary.test.ts`, so no
   * page can grow one back.
   *
   * What the retired journey actually guarded survives, and is what this
   * drives: a non-Chat surface reaches the dock region Chat holds, the choice
   * is device state that outlives a reload, and asking for Chat again brings
   * it back to the front without dropping what it now shares the region with.
   * The route is the model's own `placeSurface` through the header's Layout
   * picker, and every assertion reads the rendered dock rather than the model
   * that decided it.
   *
   * The MECHANISM under it changed with #2046 2a, and these assertions follow
   * it. Before 2a a dock placement DISPLACED: Activity took `bottom` and Chat
   * was relocated to `right`, two shells with two landmarks. Since 2a "a dock
   * region does not displace at all … a surface placed into an occupied dock
   * region JOINS its panes, last in tab order and selected, and the pane it
   * joins stays behind it" (docs/design/placement.md, decision 3). So there is
   * still ONE shell, it is still Chat's — `#chat-dock`, the "Dock" landmark
   * and `dock.maximize` belong to the region whose panes INCLUDE Chat,
   * selected or not (`DockShell.tsx:48-66`, D3) — and the pane set is read
   * through the region bar's tab strip. `main` keeps displacement; the dock
   * does not.
   */
  test('joins Agents to the dock region Chat holds and brings Chat back to the front', async ({
    page,
  }) => {
    // One dock shell, Chat's, in the bottom region. `is-collapsed` is
    // expected here (a fresh device shows the dock's header only) and is
    // beside the point: the region is Chat's either way.
    await expect(page.locator('.chat-dock')).toHaveCount(1);
    await expect(chatDockShell(page)).toHaveClass(/chat-dock--bottom/);
    // A collapsed dock with no chat invites one; it no longer prints a
    // session count (design round 2026-10, B1/V13), and the invitation is
    // the one icon-only New chat action, not a second "Start a chat" wording
    // (owner, 2026-10).
    const collapsedNew = page
      .locator('.chat-dock')
      .getByRole('button', { name: 'New chat', exact: true });
    await expect(collapsedNew).toBeVisible();
    await expect(collapsedNew).toHaveClass(/new-chat-action--icon/);
    await expect(
      page.locator('.chat-dock').getByText('Start a chat', { exact: true }),
    ).toHaveCount(0);

    // #2143: an occupied region's toolbar control is a toggle, so a JOIN is
    // made the way a user makes one — show Agents in the empty Right region
    // through that region's control, then move the whole region onto Bottom
    // with its ⋮⋮ grab, which joins Chat's panes (`moveRegionPanes`).
    await showSurfaceInEmptyRegion(page, 'Agents', 'Right');
    await moveRegionThroughGrab(
      page,
      surfaceDockShell(page, 'Agents'),
      'Bottom',
    );

    // Agents joined the region rather than taking it. All three halves are
    // asserted, because "Agents is showing at the bottom" would also be
    // true of a model that dropped Chat on the floor, and of one that pushed
    // it into a second region the user never asked for.
    await expect(
      page.locator('.chat-dock'),
      'a joined pane shares the region it entered; it does not open a second dock',
    ).toHaveCount(1);
    await expect(chatDockShell(page)).toHaveClass(/chat-dock--bottom/);
    await expect(
      surfaceDockShell(page, 'Agents'),
      'the region still holds Chat, so its landmark stays the Dock, not Agents',
    ).toHaveCount(0);
    await expectRegionTabs(page, ['Chat', 'Agents'], 'Agents');

    // The arrangement is device state (#928 D), so a reload must render the
    // same region with the same panes in the same order and the same one
    // selected. Read through the DOM rather than through the
    // `regionArrangement` device setting: the record is the mechanism, and a
    // reload is the only thing that proves the mechanism ran.
    await page.reload();
    await expect(chatDockShell(page)).toHaveClass(/chat-dock--bottom/);
    await expectRegionTabs(page, ['Chat', 'Agents'], 'Agents');

    // Chat is behind Agents's tab. Asking for it again is ⌘D — Chat's
    // chord, `toggleSurface`, which selects its tab within the region it
    // already holds (#2046 2a) rather than placing it anywhere.
    await page.keyboard.press('ControlOrMeta+d');

    await expect(
      chatDockShell(page),
      'asking for Chat at the bottom must leave it in the region it already held',
    ).toHaveClass(/chat-dock--bottom/);
    await expectRegionTabs(page, ['Chat', 'Agents'], 'Chat');
    expect(
      await page.evaluate(
        () => document.querySelector('#chat-dock')?.parentElement?.className,
      ),
      'returning to Chat must keep it a direct shell child',
    ).toMatch(/app__main/);

    // #2143's tab route, driven end to end: with two panes in the region,
    // Agents's TAB carries the move menu. "Move to Right" takes Agents
    // out of the joined region into an empty Right, leaving Chat alone at
    // the bottom — the strip is gone, the landmark is still Chat's.
    await moveTabToRegion(page, 'Agents', 'Right');
    await expect(
      surfaceDockShell(page, 'Agents'),
      'the moved pane must render its own region on the right',
    ).toHaveClass(/chat-dock--right/);
    await expect(chatDockShell(page)).toHaveClass(/chat-dock--bottom/);
    await expect(
      chatDockShell(page).getByRole('tablist', { name: 'Region panes' }),
      'a one-pane region renders no strip',
    ).toHaveCount(0);
  });
});

test.describe('Ambient chat dock host at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
    await page.goto('/');
    await expect(page.locator('.chat-dock')).toBeVisible({
      timeout: FIRST_RENDER_TIMEOUT_MS,
    });
  });

  test('keeps the hosted dock reachable without horizontal scroll', async ({
    page,
  }) => {
    await expect(
      page.locator('.workspace-pane-host', { has: page.locator('.chat-dock') }),
      'the chromeless host must contribute no element around the dock',
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      'the ambient dock host must not push the phone document sideways',
    ).toBe(true);
    const header = page.locator('[data-testid="chat-dock-mobile-header"]');
    await expect(header).toBeVisible();
    const bounds = await header.boundingBox();
    expect(
      bounds?.height,
      'the dock header remains the touched primary control',
    ).toBeGreaterThanOrEqual(44);
  });

  /**
   * #1541, the phone half. Same replacement as the desktop journey above: the
   * retired test docked Home through the Chat overflow sheet's "Switch to
   * Home" row, and neither Home-as-a-dock-occupant nor that row exists since
   * #928 C2a/C2b.
   *
   * The phone's own version of the guarded behaviour is sharper than the
   * desktop's, because a coarse pointer folds every dock edge to the bottom
   * and `RegionShells` mounts only the folded region: there is exactly ONE
   * dock slot, so a placed surface does not sit beside Chat, it takes the
   * slot. Hiding it returns that slot to Chat — `foldedDockRegion` falls back
   * to Chat's region when no dock region is visible — and the pane must stay
   * inside the phone viewport the whole way.
   */
  test('gives the one phone dock slot to a placed pane and returns it to Chat when hidden', async ({
    page,
  }) => {
    await expect(page.locator('.chat-dock')).toHaveCount(1);
    await expect(chatDockShell(page)).toHaveClass(/chat-dock--bottom/);

    // Catalog panes get a phone menu row once placed in a region.
    await page.addInitScript(
      (regionArrangement) => {
        const key = 'station-device-settings-v1';
        const current = JSON.parse(
          localStorage.getItem(key) ?? '{"version":2,"values":{}}',
        );
        localStorage.setItem(
          key,
          JSON.stringify({
            ...current,
            values: { ...current.values, regionArrangement },
          }),
        );
      },
      {
        ...DEFAULT_REGION_ARRANGEMENT_RECORD,
        regions: {
          ...DEFAULT_REGION_ARRANGEMENT_RECORD.regions,
          right: {
            ...DEFAULT_REGION_ARRANGEMENT_RECORD.regions.right,
            visible: false,
            occupant: { kind: 'surface', id: 'workspace-agents' },
          },
        },
      },
    );
    await page.reload();
    await showRegionThroughOverflowMenu(page, 'Show Agents in the dock');

    // One slot still, and Agents holds it. Since #2549 (owner decision
    // 2026-09-24, placement.md) a pane opens OVER Chat inside Chat's one
    // folded slot — the same `#chat-dock` shell, now carrying Agents and
    // its "Back to Chat" control — rather than replacing Chat's shell with a
    // separate Agents one.
    const slot = chatDockShell(page);
    await expect(page.locator('.chat-dock')).toHaveCount(1);
    await expect(slot).toHaveClass(/chat-dock--bottom/);
    await expect(
      slot
        .getByRole('tabpanel')
        .getByText('No agent work yet', { exact: true }),
    ).toBeVisible();
    await expect(
      slot.getByRole('button', { name: 'Back to Chat', exact: true }),
    ).toBeVisible();
    await expect(
      surfaceDockShell(page, 'Agents'),
      'the phone fold layers Agents over Chat; it does not mount a second shell',
    ).toHaveCount(0);
    await expect(page.getByTestId('chat-dock-mobile-header')).toHaveCount(0);
    expect(
      await documentFitsViewportWidth(page),
      'a docked non-chat pane must not push the phone document sideways',
    ).toBe(true);
    await expectBoxWithinViewport(page, slot, 'the docked pane');

    // Hidden through the docked pane's OWN header control, which is what a
    // phone user reaches for and which writes the region's visibility
    // (`useDockShellChrome`'s `applyDockSnap('collapsed')` →
    // `setRegion({ visible: false })`). Still scoped to the pane, though the
    // ⋯ menu's row no longer shares this name: since #1386 it says "Hide
    // Agents from the dock".
    await slot
      .getByRole('button', { name: 'Hide Agents', exact: true })
      .click();

    await expect(page.locator('.chat-dock')).toHaveCount(1);
    await expect(
      slot,
      'hiding the placed pane must return the one phone dock slot to Chat',
    ).toHaveClass(/chat-dock--bottom/);
    await expect(
      slot
        .getByRole('tabpanel')
        .getByText('No agent work yet', { exact: true }),
    ).toHaveCount(0);
    await expect(
      slot.getByRole('button', { name: 'Back to Chat', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByTestId('chat-dock-mobile-header')).toBeVisible();
    expect(
      await documentFitsViewportWidth(page),
      'returning the slot to Chat must not push the phone document sideways',
    ).toBe(true);
  });
});
