import { expect, type Locator, type Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { openProjectForFirstTime } from './helpers/open-project';
import {
  enableChatWorkspacePreview,
  fulfillStationShellRead,
  mockShellRecoveryStatus,
} from './helpers/station-shell-fixtures';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

function json(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

type Project = {
  id: string;
  slug: string;
  name: string;
  icon?: string;
  description?: string;
  workingDirectory?: string;
  defaultModel?: string;
  agents?: string[];
  defaultEnvironment?: { kind: 'current' } | { kind: 'saved'; id: string };
  repositoryDisplay?: string;
};

async function seedProjectRoutes(page: Page) {
  const state: {
    projects: Project[];
    layouts: Record<
      string,
      Array<{
        id: string;
        slug: string;
        name: string;
        type: string;
        icon?: string;
      }>
    >;
  } = {
    projects: [
      {
        id: 'p-demo',
        slug: 'demo',
        name: 'Demo Project',
        icon: '🚀',
        description: 'Existing project',
        workingDirectory: '/tmp/demo',
        defaultModel: 'codex-mini',
        agents: [],
      },
    ],
    layouts: {
      demo: [
        {
          id: 'layout-1',
          slug: 'coding',
          name: 'Coding',
          type: 'coding',
          icon: '🔧',
        },
      ],
    },
  };

  await page.route('**/config/app', async (route) => {
    await route.fulfill(
      json({
        success: true,
        data: {
          apiBase: '',
          defaultModel: 'codex-mini',
          region: 'us-east-1',
        },
      }),
    );
  });

  // The app can bootstrap same-origin browser pairing even when this project
  // fixture has no pairing assertion. Keep that request hermetic so the
  // shared product server's pairing rate limiter cannot leak a console 429
  // into project-lifecycle tests.
  await page.route(
    '**/.well-known/station/v1/pairing/access-request',
    (route) =>
      route.fulfill(
        json({
          bootstrap: 'same-origin-loopback',
          environmentId: 'project-lifecycle-fixture',
          credential: 'fixture-credential',
          device: {
            id: 'fixture-device',
            name: 'This browser',
            scope: 'station:interactive',
            createdAt: 0,
            lastUsedAt: 0,
            revokedAt: null,
          },
        }),
      ),
  );

  await page.route('**/notifications?**', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );
  await page.route('**/events', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: 'data: {"event":"connected"}\n\n',
    }),
  );

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === '/api/system/status') {
      await route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: true,
            configured: [],
            detected: { ollama: false, bedrock: false },
          },
          recommendation: {
            code: 'configured-chat-ready',
            type: 'providers',
            actionLabel: 'Manage Connections',
            title: 'Chat ready',
            detail: 'Mocked ready state',
          },
        }),
      );
      return;
    }

    // The rest of the health check: without it the Station counts as offline,
    // and on a phone the header then gives the page's name up for that word.
    if (path === '/api/system/identity') {
      await route.fulfill(json({ bootId: 'project-lifecycle-fixture' }));
      return;
    }

    if (path === '/api/system/capabilities') {
      await route.fulfill(
        json({
          runtime: 'voltagent',
          voice: { stt: [], tts: [] },
          context: { providers: [] },
          scheduler: true,
        }),
      );
      return;
    }

    if (path === '/api/auth/status') {
      await route.fulfill(json({ authenticated: true, user: null }));
      return;
    }

    if (path === '/api/branding') {
      await route.fulfill(json({ success: true, data: {} }));
      return;
    }

    if (path === '/config/app' || path === '/api/config/app') {
      await route.fulfill(
        json({
          success: true,
          data: { defaultModel: 'codex-mini', region: 'us-east-1' },
        }),
      );
      return;
    }

    if (path === '/api/agents') {
      await route.fulfill(
        json({
          success: true,
          data: [
            { slug: 'station', name: 'Default Agent' },
            { slug: 'coder', name: 'Coder Agent' },
          ],
        }),
      );
      return;
    }

    if (path === '/api/models') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    if (path === '/api/templates') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    if (path === '/api/fs/browse') {
      await route.fulfill(
        json({
          success: true,
          data: {
            path: '/tmp',
            entries: [
              { name: 'project', isDirectory: true },
              { name: 'prototype', isDirectory: true },
            ],
          },
        }),
      );
      return;
    }

    if (path === '/api/projects' && method === 'GET') {
      await route.fulfill(json({ success: true, data: state.projects }));
      return;
    }

    if (path === '/api/projects' && method === 'POST') {
      const body = route.request().postDataJSON() as {
        name: string;
        slug: string;
        icon?: string;
        description?: string;
        workingDirectory?: string;
      };
      const project: Project = {
        id: `p-${body.slug}`,
        slug: body.slug,
        name: body.name,
        icon: body.icon,
        description: body.description,
        workingDirectory: body.workingDirectory,
        defaultModel: '',
        agents: [],
      };
      state.projects.push(project);
      state.layouts[project.slug] = [];
      await route.fulfill(json({ success: true, data: project }, 201));
      return;
    }

    if (path === '/api/projects/run-locations' && method === 'GET') {
      await route.fulfill(json({ success: true, data: {} }));
      return;
    }

    if (path === '/api/projects/creation-requests' && method === 'GET') {
      await route.fulfill(json({ success: true, data: { available: false } }));
      return;
    }

    if (path === '/api/projects/layouts/available') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    if (path === '/api/projects/icon-candidates') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    if (path === '/api/projects/demo/deletion-preview' && method === 'GET') {
      await route.fulfill(
        json({
          success: true,
          data: {
            removes: {
              layouts: state.layouts.demo.length,
              knowledgeDocuments: 0,
              libraryFiles: 0,
              schedules: 0,
            },
            stops: { runningSessions: 0 },
            keeps: { tasks: 0, sessions: 0 },
          },
        }),
      );
      return;
    }

    if (path === '/api/projects/demo/worktrees' && method === 'GET') {
      await route.fulfill(
        json({
          success: true,
          data: {
            kept: [],
            unrecorded: [],
            repositories: [],
            inventoryLimited: false,
          },
        }),
      );
      return;
    }

    const projectMatch = path.match(/^\/api\/projects\/([^/]+)$/);
    if (projectMatch) {
      const slug = decodeURIComponent(projectMatch[1]);
      const project = state.projects.find((entry) => entry.slug === slug);

      if (method === 'GET') {
        if (!project) {
          await route.fulfill(
            json({ success: false, error: 'Project not found' }, 404),
          );
          return;
        }
        await route.fulfill(json({ success: true, data: project }));
        return;
      }

      if (method === 'PUT') {
        if (!project) {
          await route.fulfill(
            json({ success: false, error: 'Project not found' }, 404),
          );
          return;
        }
        const body = route.request().postDataJSON() as Project;
        if (body.name === 'Reject Save') {
          await route.fulfill(
            json(
              {
                success: false,
                code: 'validation_failed',
                error: 'Name rejected by policy',
                details: { fieldErrors: { name: ['Name rejected by policy'] } },
                persisted: false,
              },
              400,
            ),
          );
          return;
        }
        Object.assign(project, body);
        await route.fulfill(json({ success: true, data: project }));
        return;
      }

      if (method === 'DELETE') {
        state.projects = state.projects.filter((entry) => entry.slug !== slug);
        delete state.layouts[slug];
        await route.fulfill(json({ success: true, data: { deleted: true } }));
        return;
      }
    }

    const projectLayoutsMatch = path.match(
      /^\/api\/projects\/([^/]+)\/layouts$/,
    );
    if (projectLayoutsMatch) {
      const slug = decodeURIComponent(projectLayoutsMatch[1]);
      if (method === 'GET') {
        await route.fulfill(
          json({ success: true, data: state.layouts[slug] ?? [] }),
        );
        return;
      }

      if (method === 'POST') {
        const body = route.request().postDataJSON() as {
          name: string;
          slug: string;
          type: string;
          icon?: string;
        };
        const layout = {
          id: `${slug}-${body.slug}`,
          slug: body.slug,
          name: body.name,
          type: body.type,
          icon: body.icon,
        };
        state.layouts[slug] = [...(state.layouts[slug] ?? []), layout];
        await route.fulfill(json({ success: true, data: layout }, 201));
        return;
      }
    }

    if (path.includes('/knowledge/status')) {
      await route.fulfill(
        json({
          success: true,
          data: {
            provider: 'builtin',
            documentCount: 0,
            totalChunks: 0,
            lastIndexed: null,
          },
        }),
      );
      return;
    }

    if (path.includes('/knowledge') && method === 'GET') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    // Home reads a rollup with rows and coverage before opening New Project.
    if (path === '/api/analytics/usage-rollup')
      return rejectUnexpectedFixtureRequest(route);

    // Without the list of extensions Station warns for nine seconds, over the
    // buttons of the page's heading.
    if (
      ['/api/attention', '/api/plugins'].includes(path) &&
      (await fulfillStationShellRead(route))
    )
      return;
    await route.fulfill(json({ success: true, data: [] }));
  });
  await mockShellRecoveryStatus(page);
  return state;
}

test('project tabs remain reachable at 390px and open canonical Files and Settings', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedProjectRoutes(page);
  const tabs = page.getByRole('tablist', { name: 'Demo Project views' });
  await openProjectForFirstTime('/projects/demo', tabs);
  const files = tabs.getByRole('tab', { name: 'Files' });
  await expect(files).toBeVisible();
  expect((await files.boundingBox())?.height).toBeGreaterThanOrEqual(
    MIN_TOUCH_TARGET_PX,
  );
  await expect(page.getByRole('button', { name: 'Add a view' })).toHaveCount(0);

  const tabOffset = () =>
    tabs.evaluate((strip) => {
      const route = strip.closest('.customize-shell__main')?.firstElementChild;
      if (!route) throw new Error('Project route frame is missing');
      return (
        strip.getBoundingClientRect().top - route.getBoundingClientRect().top
      );
    });
  const overviewTabsOffset = await tabOffset();
  await files.click();
  await expect.poll(tabOffset).toBeCloseTo(overviewTabsOffset, 0);
  await expect(page).toHaveURL(/\/projects\/demo\/files$/);
  const addPane = page.getByRole('button', { name: 'Browse files' });
  await expect(addPane).toBeVisible();
  const panels = page
    .getByRole('region', { name: 'Files', exact: true })
    .locator(':scope > [data-page-section]');
  await expect(panels.first()).toBeVisible();
  const bounds = await panels.first().boundingBox();
  expect(bounds?.x).toBeGreaterThanOrEqual(16);
  await expect(
    page.getByRole('button', { name: 'Import documents', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.locator('.app-toolbar__breadcrumb--project').getByText('Demo Project'),
  ).toBeVisible();
  await tabs.getByRole('tab', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/projects\/demo\/settings$/);
  await page.getByRole('link', { name: 'General Demo Project' }).click();
  await expect(page).toHaveURL(/section=general$/);
  const back = page.getByRole('link', { name: /^‹?\s*Settings$/ });
  expect((await back.boundingBox())?.height).toBeGreaterThanOrEqual(
    MIN_TOUCH_TARGET_PX,
  );
  await back.click();
  await expect(
    page.getByRole('link', { name: 'General Demo Project' }),
  ).toBeVisible();
  await expect(
    page.locator('.app-toolbar__breadcrumb--project').getByText('Demo Project'),
  ).toBeVisible();

  await test.step('The retired Coding address opens the Project dock with the preview off', async () => {
    await page.goto('/projects/demo/layouts/coding/files');
    await expect(page).toHaveURL(/\/projects\/demo\?dock=open$/);
    const dock = page.locator('#chat-dock');
    await expect(dock).toBeVisible();
    await expect(dock).not.toHaveClass(/\bis-collapsed\b/);
    await page.goBack();
    await expect(page).toHaveURL(/\/projects\/demo\/settings$/);
  });

  await test.step('Back leaves the retired Coding address', async () => {
    await enableChatWorkspacePreview(page);
    await page.goto('/projects/demo/layouts/coding/files');
    await expect(page.locator('#chat-workspace-pane')).toBeVisible();
    await expect(page).toHaveURL(/\/chats\?project=demo$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/projects\/demo\/settings$/);
  });

  await test.step('Missing Overview and Settings say so and lead home', async () => {
    for (const path of [
      '/projects/unknown-fixture',
      '/projects/unknown-fixture/settings',
    ]) {
      await page.goto(path);
      await expect(
        page
          .getByRole('alert')
          .getByText(
            'It was deleted, or you don’t have access to it on this device.',
          ),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Go home', exact: true }),
      ).toBeVisible();
    }
  });
});

// The Workspace title appears while the section is still loading. Folder is
// the first heading inside the loaded editor, on both phone and desktop.
function openWorkspaceSettings(page: Page) {
  return openProjectForFirstTime(
    '/projects/demo/settings?section=workspace',
    page.getByRole('heading', { name: 'Folder', exact: true }),
  );
}

test('Project workspace path suggestions dismiss before leaving settings on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedProjectRoutes(page);
  await openWorkspaceSettings(page);

  const directory = page.getByRole('textbox', {
    name: 'Folder',
    exact: true,
  });
  await directory.fill('/tmp/pro');
  const options = page.locator('.path-autocomplete__option');
  await expect(options).toHaveCount(2);
  for (const option of await options.all()) {
    expect((await option.boundingBox())?.height).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );
  }

  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  const guard = page.getByRole('dialog', {
    name: 'Unsaved Changes',
    exact: true,
  });
  await expect(guard).toBeVisible();
  await expect(page).toHaveURL(
    /\/projects\/demo\/settings\?section=workspace$/,
  );
  await expect(options).toHaveCount(0);
  await guard.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/demo$/);
});

test.describe('Project lifecycle', () => {
  test.beforeEach(async ({ page }) => {
    await seedProjectRoutes(page);
  });

  test('the compact Project form returns to the same Home draft', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 480 });
    let creations = 0;
    let blockCatalog = true;
    await page.route('**/api/projects', async (route) => {
      const method = route.request().method();
      if (method === 'POST') creations += 1;
      if (method === 'GET' && creations && blockCatalog) {
        await route.fulfill(json({ success: true, data: [] }));
        return;
      }
      await route.fallback();
    });
    await page.goto('/');
    const draft = page.getByRole('form', { name: 'Start work' });
    const prompt = draft.getByRole('textbox', {
      name: 'What would you like done?',
    });
    await prompt.fill('Keep this first message');
    await draft.locator('input[type="file"]').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Draft notes'),
    });
    const chooseProject = async () => {
      await draft.getByRole('button', { name: 'Project: No project' }).click();
      await page
        .getByRole('dialog', { name: 'Choose project' })
        .getByRole('button', { name: 'Create project' })
        .click();
    };

    await chooseProject();
    const dialog = page.getByRole('dialog', { name: 'New Project' });
    await expect(
      dialog.getByRole('radio', { name: /^Start empty/ }),
    ).toBeChecked();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(prompt).toHaveValue('Keep this first message');

    await chooseProject();
    await dialog.locator('#new-project-name').fill('Draft Project');
    const create = dialog.getByRole('button', {
      name: 'Create project',
      exact: true,
    });
    await expect(create).toBeInViewport({ ratio: 1 });
    await create.click();
    const recovery = page.getByRole('dialog', { name: 'Finish setup' });
    const select = recovery.getByRole('button', {
      name: 'Select project',
      exact: true,
    });
    await expect(select).toBeEnabled();
    blockCatalog = false;
    await select.click();
    await expect(recovery).toHaveCount(0);
    expect(creations).toBe(1);
    await expect(page).toHaveURL(/\/$/);
    await expect(
      draft.getByRole('button', { name: 'Project: Draft Project' }),
    ).toBeVisible();
    await expect(prompt).toHaveValue('Keep this first message');
    await expect(draft.getByText('notes.txt', { exact: true })).toBeVisible();
  });

  test('a Git folder says what was found in it and lands the project with no layout request', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const applyBodies: unknown[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    await page.route('**/api/coding/repos**', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            workspace: '/tmp/git-project',
            workspaceIsRepo: true,
            repos: [
              {
                root: '/tmp/git-project',
                name: 'git-project',
                relativePath: '.',
                branch: 'main',
              },
            ],
            workspaceStatus: { branch: 'main', uncommittedChanges: 3 },
          },
        }),
      ),
    );
    await page.route('**/api/projects/git-project/layouts/apply', (route) => {
      applyBodies.push(route.request().postDataJSON());
      return route.fulfill(
        json({ success: true, data: { slug: 'coding', type: 'coding' } }, 201),
      );
    });

    await page.goto('/');
    await page.locator('[data-new-project-trigger]').click();
    await expect(page).toHaveURL(/\/projects\/new$/);
    const dialog = page.getByRole('dialog', { name: 'New Project' });
    await dialog
      .getByRole('textbox', { name: 'Name', exact: true })
      .fill('Git Project');
    await page.getByRole('radio', { name: /^A folder/ }).check();
    await page.getByPlaceholder('~/code/my-project').fill('/tmp/git-project/');

    await expect(
      page.getByText('Git repository · branch main · 3 uncommitted changes'),
    ).toBeVisible();
    await expect(
      page.getByText('Recommended for this Git directory'),
    ).toHaveCount(0);
    await page
      .getByRole('button', { name: 'Create project', exact: true })
      .click();

    await expect(page).toHaveURL(/\/projects\/git-project$/);
    // The Overview's ready card confirms the new Project; no toast covers
    // the project bar or the aside cards' actions.
    await expect(
      page.getByRole('heading', { name: 'Git Project is ready' }),
    ).toBeVisible();
    // The next thing to do is write, so the message box is ready to type in.
    const message = page.getByRole('textbox', {
      name: 'What would you like done?',
    });
    await expect(message).toBeFocused();
    await page.keyboard.type('Plan the release');
    await expect(message).toHaveValue('Plan the release');
    await expect(
      page.getByText('Project created', { exact: true }),
    ).toHaveCount(0);
    await page
      .locator('.project-frame__bar')
      .getByRole('button', { name: 'Settings', exact: true })
      .click({ trial: true });
    expect(applyBodies).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('project settings guards unsaved navigation and surfaces failed saves', async ({
    page,
  }) => {
    const navigation = page.getByRole('navigation', {
      name: 'Project settings sections',
    });
    await openProjectForFirstTime(
      '/projects/demo/edit?section=basic-info',
      navigation,
    );
    await expect(page).toHaveURL(
      /\/projects\/demo\/settings\?section=general$/,
    );

    await navigation
      .getByRole('link', { name: 'General', exact: true })
      .click();
    const nameInput = page.getByRole('textbox', {
      name: 'Name *',
      exact: true,
    });
    await expect(nameInput).toBeVisible();
    await nameInput.fill('Draft Project Name');
    await expect(page.getByText('Unsaved changes')).toBeVisible();

    await page.getByRole('tab', { name: 'Overview' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(nameInput).toHaveValue('Draft Project Name');

    await nameInput.fill('Reject Save');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Not saved', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: 'Not saved' }),
    ).toContainText('It said: Name rejected by policy');
    await expect(nameInput).toHaveValue('Reject Save');
    await expect(page).toHaveURL(
      /\/projects\/demo\/settings\?section=general$/,
    );
  });
});

test('phone Views keeps the switch tappable and opens reorder and remove actions from the row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedProjectRoutes(page);
  await page.route('**/api/projects/demo/layouts', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill(
      json({
        success: true,
        data: [
          { id: 'tasks', slug: 'tasks', name: 'Tasks', type: 'tasks' },
          {
            id: 'notes',
            slug: 'notes',
            name: 'Notes',
            type: 'custom',
            plugin: 'notes',
          },
        ],
      }),
    );
  });
  await openProjectForFirstTime(
    '/projects/demo/settings?section=views',
    page.getByRole('heading', { name: 'Views', exact: true }),
  );
  const notes = page.getByRole('switch', { name: 'Show Notes as a tab' });
  await expect(notes).toBeChecked();
  await expect(page.getByRole('button', { name: 'Move Notes' })).toHaveCount(0);
  const target = await notes.boundingBox();
  expect(target?.height).toBeLessThan(MIN_TOUCH_TARGET_PX);
  if (!target) throw new Error('Missing Notes switch');
  await page.mouse.click(
    target.x + target.width / 2,
    target.y + target.height / 2 - 20,
  );
  await expect(notes).not.toBeChecked();
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Notes' });
  await expect(sheet).toBeVisible();
  await expect
    .poll(async () => {
      const panel = await sheet.boundingBox();
      return panel ? Math.round(panel.y + panel.height) : 0;
    })
    .toBe(844);
  await expect(sheet.getByRole('button', { name: 'Move up' })).toBeEnabled();
  await expect(sheet.getByRole('button', { name: 'Move down' })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: 'Remove' })).toBeEnabled();
  await sheet.getByRole('button', { name: 'Move up' }).click();
  await expect(sheet.getByRole('button', { name: 'Move down' })).toBeEnabled();
  await sheet.getByRole('button', { name: 'Close view actions' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('tab', { name: 'Notes', exact: true }),
  ).toHaveCount(0);
});

test('Workspace shows the folder, Browse and the checked Git branch and remote', async ({
  page,
}) => {
  const state = await seedProjectRoutes(page);
  state.projects[0].repositoryDisplay = 'github.com/example/dispatch';
  await page.route('**/api/coding/git/status?**', (route) =>
    route.fulfill(
      json({ success: true, data: { isRepo: true, branch: 'main' } }),
    ),
  );
  await openWorkspaceSettings(page);
  await expect(page.getByRole('textbox', { name: 'Folder' })).toHaveValue(
    '/tmp/demo',
  );
  await expect(
    page.getByRole('button', { name: 'Browse', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Branch main · Remote github.com/example/dispatch'),
  ).toBeVisible();
});

test('Workspace Runs on saves the chosen computer with the project draft', async ({
  page,
}) => {
  const state = await seedProjectRoutes(page);
  state.projects[0].defaultEnvironment = {
    kind: 'saved',
    id: 'fixture-computer',
  };
  await openWorkspaceSettings(page);
  await expect(page.getByRole('heading', { name: 'Computer' })).toBeVisible();
  const computer = page.getByRole('combobox', { name: 'Runs on' });
  await expect(computer).toHaveValue('fixture-computer');
  await computer.selectOption('current');
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  expect(state.projects[0].defaultEnvironment).toEqual({
    kind: 'saved',
    id: 'fixture-computer',
  });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  expect(state.projects[0].defaultEnvironment).toEqual({ kind: 'current' });
});

/**
 * Presses a tile where its words are. Its radio covers them, so the press lands
 * on the radio, and `click()` on the words would refuse that.
 */
async function pressWords(words: Locator) {
  await words.scrollIntoViewIfNeeded();
  const box = await words.boundingBox();
  if (!box) throw new Error('The words are not on screen');
  await words.page().mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test('Workspace resolves the Station mode and disables worktrees for a non-Git folder', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedProjectRoutes(page);
  await page.route('**/api/coding/git/status?**', (route) =>
    route.fulfill(json({ success: true, data: { isRepo: false } })),
  );
  await openWorkspaceSettings(page);
  const modes = page.getByRole('radiogroup', {
    name: 'How chats use the folder',
  });
  await expect(modes).toBeVisible();
  await expect(modes.getByRole('radio')).toHaveCount(3);
  await expect(
    modes.getByRole('radio', { name: 'Station default (the folder)' }),
  ).toBeChecked();
  await expect(
    modes.getByRole('radio', { name: 'Work in the folder' }),
  ).toBeEnabled();
  await expect(
    modes.getByRole('radio', { name: 'A separate copy per chat' }),
  ).toBeDisabled();
  await expect(
    modes.getByText('Separate copies need a Git repository.'),
  ).toBeVisible();
  const shared = modes.getByText('Work in the folder', { exact: true });
  const target = await shared.locator('xpath=ancestor::label').boundingBox();
  expect(target?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  await pressWords(shared);
  await expect(
    modes.getByRole('radio', { name: 'Work in the folder' }),
  ).toBeChecked();
});

async function openWithExtensionWarning(page: Page, section: string) {
  const fixture = await seedProjectRoutes(page);
  fixture.layouts.demo = [
    { id: 'notes', slug: 'notes', name: 'Notes', type: 'custom' },
  ];
  await page.route('**/api/plugins', (route) =>
    route.fulfill(
      json({ success: false, error: 'Inventory unavailable' }, 404),
    ),
  );
  await page.goto(`/projects/demo/settings?section=${section}`);
  return page.getByTestId('toast-card').filter({
    hasText: "Couldn't load extensions.",
  });
}

test('an extension warning leaves Project workspace keyboard focus visible at 320px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const warning = await openWithExtensionWarning(page, 'workspace');
  const change = page.getByRole('radio', { name: 'Work in the folder' });
  await change.click();
  await expect(change).toBeChecked();
  const folder = page.getByLabel('Folder', { exact: true });
  const browse = page.getByRole('button', { name: 'Browse', exact: true });
  await warning.getByRole('button', { name: 'Open Apps' }).hover();

  for (const backwards of [true, false]) {
    const start = backwards
      ? page.getByRole('combobox', { name: 'Runs on' })
      : page.getByRole('link', { name: /^‹?\s*Settings$/ });
    await start.focus();
    // Scroll the row behind the paused warning before entering it by keyboard.
    const card = await warning.boundingBox();
    if (!card) throw new Error('Missing extension warning');
    await browse.evaluate(
      (button, center) => {
        const row = button.getBoundingClientRect();
        const pane = button.closest('.project-settings__scroll');
        if (!pane) throw new Error('Missing settings scroll area');
        pane.scrollTop += row.top + row.height / 2 - center;
      },
      card.y + card.height / 2,
    );
    expect(
      await browse.evaluate((button) => {
        const row = button.getBoundingClientRect();
        return (
          document
            .elementFromPoint(row.x + row.width / 2, row.y + row.height / 2)
            ?.closest('.toast-card') != null
        );
      }),
    ).toBe(true);

    for (const control of backwards ? [browse, folder] : [folder, browse]) {
      await page.keyboard.press(backwards ? 'Shift+Tab' : 'Tab');
      await expect(control).toBeFocused();
      await expect(control).toBeInViewport({ ratio: 1 });
      const box = await control.boundingBox();
      if (!box) throw new Error('Missing focused folder control');
      expect(box.y).toBeGreaterThanOrEqual(card.y + card.height + 4);
    }
  }
  await warning.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(warning).toHaveCount(0);
  await expect(folder).toHaveValue('/tmp/demo');
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(change).not.toBeChecked();
});

for (const width of [390, 1440]) {
  for (const section of ['views', 'workspace']) {
    test(`an extension warning leaves Project ${section} draft actions usable at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const warning = await openWithExtensionWarning(page, section);
      const views = section === 'views';
      const change = views
        ? page.getByRole('switch', { name: 'Show Notes as a tab' })
        : page.getByRole('radio', { name: 'Work in the folder' });
      await expect(change).toBeChecked({ checked: views });
      await change.click();
      await expect(change).toBeChecked({ checked: !views });

      const open = warning.getByRole('button', { name: 'Open Apps' });
      const discard = page.getByRole('button', {
        name: 'Discard',
        exact: true,
      });
      const save = page.getByRole('button', { name: 'Save', exact: true });
      // Hover keeps the toast up while we check for blocked buttons.
      await open.hover();
      await expect(warning).toBeInViewport({ ratio: 1 });
      const controls = [discard, save];
      // Workspace scrolls the link out of view to reach the folder option.
      if (views && width === 390)
        controls.push(page.getByRole('link', { name: /^‹?\s*Settings$/ }));
      for (const control of controls) {
        await expect(control).toBeInViewport({ ratio: 1 });
        const [card, action] = await Promise.all([
          warning.boundingBox(),
          control.boundingBox(),
        ]);
        if (!card || !action)
          throw new Error('Missing warning or settings control');
        expect(
          card.x >= action.x + action.width ||
            card.x + card.width <= action.x ||
            card.y >= action.y + action.height ||
            card.y + card.height <= action.y,
          `${await control.textContent()} must be clear of the extension warning`,
        ).toBe(true);
      }

      await discard.click();
      await expect(change).toBeChecked({ checked: views });
      await change.click();
      await save.click();
      await expect(page.getByText('Saved', { exact: true })).toBeVisible();
      await open.click();
      await expect(page).toHaveURL(/\/apps\/discover/);
    });
  }

  test(`project settings and Files controls fit at ${width}px`, async ({
    page,
  }) => {
    const phone = width === 390;
    await page.setViewportSize({ width, height: 844 });
    const fixture = await seedProjectRoutes(page);
    fixture.layouts.demo = [
      { id: 'notes', slug: 'notes', name: 'Notes', type: 'custom' },
    ];

    const navigation = page.getByRole('navigation', {
      name: 'Project settings sections',
    });
    await openProjectForFirstTime('/projects/demo/settings', navigation);
    if (phone) {
      const general = navigation.getByRole('link', {
        name: 'General Demo Project',
      });
      await expect(general).toBeVisible();
      const colors = await general.evaluate((link) => {
        const label = Array.from(link.querySelectorAll('span')).find(
          (span) => span.textContent === 'General',
        );
        const value = Array.from(link.querySelectorAll('span')).find(
          (span) => span.textContent === 'Demo Project',
        );
        if (!label || !value)
          throw new Error('Missing settings label or value');
        return {
          decoration: getComputedStyle(link).textDecorationLine,
          label: getComputedStyle(label).color,
          value: getComputedStyle(value).color,
        };
      });
      expect(colors.decoration).toBe('none');
      expect(colors.value).not.toBe(colors.label);
      await general.click();
      const back = page.getByRole('link', { name: /^‹?\s*Settings$/ });
      await expect(back).toBeVisible();
      expect((await back.boundingBox())?.height).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      await back.click();
      await expect(general).toBeVisible();
    } else {
      await expect(
        navigation.getByRole('link', { name: 'General', exact: true }),
      ).toBeVisible();
    }

    await page.goto('/projects/demo/settings?section=views');
    const toggle = page.getByRole('switch', { name: 'Show Notes as a tab' });
    await expect(toggle).toBeChecked();
    await toggle.scrollIntoViewIfNeeded();
    const track = await toggle.boundingBox();
    if (!track) throw new Error('Missing Notes switch');
    expect(track.width).toBe(36);
    expect(track.height).toBe(20);
    if (phone) {
      const action = await page
        .getByRole('button', { name: 'Notes', exact: true })
        .boundingBox();
      if (!action) throw new Error('Missing Notes action');
      expect(action.x + action.width).toBeLessThanOrEqual(track.x - 4);
      await page.mouse.click(
        track.x + track.width / 2,
        track.y + track.height / 2 + 20,
      );
    } else {
      await toggle.click();
    }
    await expect(toggle).not.toBeChecked();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();

    await page.goto('/projects/demo/settings?section=workspace');
    await expect(page.getByRole('combobox', { name: 'Runs on' })).toBeVisible();
    const workspace = page.getByRole('radiogroup', {
      name: 'How chats use the folder',
    });
    const folderOption = workspace.getByText('Work in the folder', {
      exact: true,
    });
    await expect(folderOption).toBeVisible();
    expect(
      (await folderOption.locator('xpath=ancestor::label').boundingBox())
        ?.height,
    ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    await pressWords(folderOption);
    await expect(
      workspace.getByRole('radio', { name: 'Work in the folder' }),
    ).toBeChecked();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();

    await page.goto('/projects/demo/files');
    const files = page.getByRole('region', { name: 'Files', exact: true });
    const repository = files.locator(':scope > [data-page-section]').filter({
      has: page.getByRole('heading', { name: 'Folder and repositories' }),
    });
    await expect(
      repository.getByRole('button', { name: 'Browse files' }),
    ).toBeVisible();
    const paneBounds = await repository.boundingBox();
    const filesBounds = await files.boundingBox();
    if (!paneBounds || !filesBounds)
      throw new Error('Missing Files layout bounds');
    expect(paneBounds.x - filesBounds.x).toBeGreaterThanOrEqual(16);
    expect(
      filesBounds.x + filesBounds.width - (paneBounds.x + paneBounds.width),
    ).toBeGreaterThanOrEqual(16);
    await expect(
      files.getByRole('button', { name: /Add documents · \.md/ }),
    ).toBeVisible();
    await expect(
      files.getByRole('button', { name: 'Import documents', exact: true }),
    ).toHaveCount(0);
    await expect(files.locator('input[type="file"]:visible')).toHaveCount(0);

    await page.goto('/projects/demo/settings?section=general');
    const goal = page.getByRole('textbox', { name: 'Goal', exact: true });
    await expect(goal).toBeVisible();
    const paste = 'x'.repeat(201);
    await goal.fill(paste);
    await expect(goal).toHaveValue(paste);
    await expect(goal).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText(/201 \/ 200/)).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Save', exact: true }),
    ).toBeDisabled();
  });
}
