import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import { expect, type Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { seedOrchestrationRoutes } from './helpers/orchestration';

// Browser geometry and keyboard proof for the Quiet tree workspace map.
const CENTER_TOLERANCE_PX = 2;
const VIEW_NAMES = ['Overview', 'Tasks', 'Chat', 'Knowledge', 'Release review'];

/**
 * Several real-length names exercise the vertical view list. Registered after `seedOrchestrationRoutes` so it wins: a later
 * `page.route` handles before an earlier one.
 */
async function seedManyLayouts(page: Page) {
  const layouts = [
    { slug: 'code', name: 'Coding', type: 'coding' },
    { slug: 'tasks', name: 'Tasks', type: 'tasks' },
    { slug: 'chat', name: 'Chat', type: 'chat' },
    { slug: 'knowledge', name: 'Knowledge', type: 'custom' },
    { slug: 'release-review', name: 'Release review', type: 'custom' },
  ].map((layout, index) => ({
    id: `l${index}`,
    projectSlug: 'dev',
    icon: '🧩',
    ...layout,
  }));
  const reads = {
    layouts,
    'operating-state/availability': { hasBuilderRun: false },
    'chat-defaults': {
      version: 'station.project-chat-defaults/v1',
      projectSlug: 'dev',
      model: { selection: 'fixed', lastUsed: [] },
      approvalMode: { selection: 'fixed', resolved: { source: 'none' } },
    } satisfies ProjectChatDefaultsView,
  };
  for (const [path, data] of Object.entries(reads)) {
    await page.route(`**/api/projects/dev/${path}`, (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      return route.fulfill({ json: { success: true, data } });
    });
  }
}

async function openDevProject(page: Page) {
  await seedManyLayouts(page);
  await page.goto('/projects/dev');
  const views = page.getByRole('toolbar', {
    name: 'Dev views in sidebar',
    exact: true,
  });
  // Station's first opening; it takes over five seconds on a slow machine.
  await expect(views).toBeVisible({ timeout: 15_000 });
  await expect(views).toHaveAttribute('aria-orientation', 'vertical');
  // Overview precedes configured views. A retained Coding layout stays out of navigation.
  const buttons = views.getByRole('button');
  await expect(buttons).toHaveCount(VIEW_NAMES.length);
  for (const [index, name] of VIEW_NAMES.entries()) {
    await expect(buttons.nth(index)).toHaveAccessibleName(name);
  }
  await expect(
    page.getByRole('dialog', { name: 'Starting Station', exact: true }),
  ).toBeHidden();
  return views;
}

test.describe('Workspace map views and header geometry', () => {
  test.beforeEach(async ({ page }) => {
    await seedOrchestrationRoutes(page);
  });

  test('project views stack vertically without widening the rail', async ({
    page,
  }) => {
    const views = await openDevProject(page);
    const buttons = views.getByRole('button');
    const metrics = await buttons.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().toJSON()),
    );
    const sidebar = await page.locator('.sidebar').boundingBox();
    if (!sidebar) throw new Error('workspace map has no bounds');
    expect(metrics).toHaveLength(VIEW_NAMES.length);
    for (const [index, row] of metrics.entries()) {
      expect(row.x).toBeGreaterThan(sidebar.x);
      expect(row.right).toBeLessThanOrEqual(sidebar.x + sidebar.width + 1);
      if (index > 0)
        expect(row.top).toBeGreaterThanOrEqual(metrics[index - 1].bottom);
    }
    await buttons.first().focus();
    await page.keyboard.press('End');
    await expect(buttons.last()).toBeFocused();
    await expect(buttons.last()).toBeInViewport({ ratio: 1 });
  });

  test('the vertical list has one tab stop and remembers where focus left', async ({
    page,
  }) => {
    const views = await openDevProject(page);
    const view = (name: string) =>
      views.getByRole('button', { name, exact: true });
    const stop = views.locator('button[tabindex="0"]');
    await expect(stop).toHaveCount(1);
    await expect(stop).toHaveAccessibleName('Overview');
    await expect(view('Overview')).toHaveAttribute('aria-current', 'page');
    await stop.focus();
    for (const [key, name] of [
      ['ArrowDown', 'Tasks'],
      ['ArrowDown', 'Chat'],
      ['ArrowUp', 'Tasks'],
      ['End', 'Release review'],
      ['Home', 'Overview'],
      ['ArrowUp', 'Release review'],
    ]) {
      await page.keyboard.press(key);
      await expect(view(name)).toBeFocused();
      await expect(stop).toHaveCount(1);
      await expect(stop).toHaveAccessibleName(name);
    }
    await page.keyboard.press('Tab');
    await expect(views.locator(':focus')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(view('Release review')).toBeFocused();
  });

  test('collapsed project tiles stay centered in the rail', async ({
    page,
  }) => {
    await page.goto('/agents');
    await page.getByRole('button', { name: 'Collapse workspace map' }).click();
    const sidebar = page.locator('.sidebar');
    await expect(sidebar).toHaveClass(/sidebar--collapsed/);
    await expect(sidebar).toHaveCSS('width', '52px');
    const rail = await sidebar.boundingBox();
    const mark = await page
      .locator('.sidebar__project-row .project-icon')
      .boundingBox();
    if (!rail || !mark)
      throw new Error('collapsed project identity has no bounds');
    expect(
      Math.abs(mark.x + mark.width / 2 - (rail.x + rail.width / 2)),
    ).toBeLessThanOrEqual(CENTER_TOLERANCE_PX);
    await page.getByRole('button', { name: /^Dev views/ }).click();
    await expect(page.getByRole('dialog', { name: 'Dev views' })).toBeVisible();
  });

  test('the app header owns collapse and aligns with the sidebar header', async ({
    page,
  }) => {
    await page.goto('/agents');
    const toggle = page
      .getByRole('banner')
      .getByRole('button', { name: 'Collapse workspace map' });
    await expect(toggle).toBeVisible();
    const glyph = await toggle.locator('svg').boundingBox();
    if (!glyph) throw new Error('workspace map glyph has no bounds');
    expect(glyph.width).toBeGreaterThanOrEqual(16);
    expect(glyph.height).toBeGreaterThanOrEqual(16);

    await expect(
      page.getByRole('navigation').getByRole('button', {
        name: /Collapse workspace map|Collapse sidebar/,
      }),
    ).toHaveCount(0);
    const sidebarHeader = await page.locator('.sidebar__header').boundingBox();
    const header = await page.getByRole('banner').boundingBox();
    if (!sidebarHeader || !header)
      throw new Error('shell headers have no bounds');
    expect(
      Math.abs(
        sidebarHeader.y + sidebarHeader.height - (header.y + header.height),
      ),
    ).toBeLessThanOrEqual(CENTER_TOLERANCE_PX);
    await toggle.click();
    await expect(
      page.getByRole('button', { name: 'Expand workspace map' }),
    ).toBeVisible();
  });
});
