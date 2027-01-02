import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { expect, type Page } from '@playwright/test';
import { APP_DESTINATION_REGISTRY } from '../src-ui/src/app-shell/destination-registry';
import { genericIconPng } from './fixtures/generic-icon-png';
import { deleteAgent, seedAgent } from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  test,
} from './helpers/authenticated-request';
import { auditPageLayout } from './helpers/gallery-ui-audit';
import { withOfferedPreviews } from './helpers/offered-previews';
import { checkPhoneTextSize } from './helpers/phone-settings';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

/**
 * E8 — one parametrised sweep over the surface registry at 390x844.
 *
 * Two claims, for EVERY registered route rather than for the handful a lane
 * happened to touch:
 *
 *  1. no horizontal overflow, clipped content at the viewport edge or undersized editable fields;
 *  2. Skills opens its detail as the shared sheet with
 *     "← Back to list", and Back returns to the list — the one mobile
 *     detail contract (`SplitPaneLayout`), never a second mobile layout.
 *
 * The explicit visit list is checked against the runtime registry, including
 * computed routes, so adding a surface requires a phone coverage decision.
 */

const DESTINATIONS = {
  '/': ['region', 'Home'],
  '/agents': ['heading', 'Agents'],
  '/appearance': ['heading', 'Appearance'],
  '/chats': ['button', 'Search chats'],
  '/connections/computers': ['heading', 'Computers'],
  '/customize': ['heading', 'Customize'],
  '/customize/engines': ['heading', 'Engines'],
  '/customize/knowledge': ['heading', 'Knowledge'],
  '/customize/providers': ['heading', 'Providers'],
  '/customize/tools': ['heading', 'Tool servers'],
  '/developer': ['heading', 'Logs'],
  '/developer/telemetry': ['heading', 'Monitoring'],
  '/skills': ['heading', 'Skills'],
  '/inbox': ['heading', 'Inbox'],
  '/apps': ['heading', 'Apps'],
  '/profile': ['heading', 'My account'],
  '/automations': ['heading', 'Automations'],
  '/settings': ['heading', 'Settings'],
  '/standing-agents': ['heading', 'Orbit'],
  '/station': ['group', 'Server controls'],
  '/station/fleet': ['region', 'Execution hosts'],
  '/tasks': ['heading', 'All Tasks'],
} as const;

const SWEEP_AGENT_SLUG = 'e2e-sweep-agent';
const SWEEP_SKILL = 'e2e-sweep-skill';

// Seed real layouts so the phone drawer has both built-in and custom views.
// Only a rendered drawer can prove their bounds, touch size and focus order.
const SWEEP_PROJECT_SLUG = 'e2e-sweep-chips';
const SWEEP_PROJECT_NAME = 'E2E Sweep Chips';
const SWEEP_LAYOUTS = [
  { slug: 'coding', name: 'Coding', type: 'custom' },
  { slug: 'tasks', name: 'Tasks', type: 'custom' },
  { slug: 'chat', name: 'Chat', type: 'chat' },
  { slug: 'knowledge', name: 'Knowledge', type: 'custom' },
  { slug: 'release-review', name: 'Release review', type: 'custom' },
];

async function seedSweepItems(request: AuthenticatedE2ERequest): Promise<void> {
  await deleteAgent(request, SWEEP_AGENT_SLUG);
  await seedAgent(request, {
    slug: SWEEP_AGENT_SLUG,
    name: 'E2E Sweep Agent',
    description: 'Guarantees the Agents rail has a row to open.',
  });
  await request.delete(`/api/skills/${SWEEP_SKILL}`);
  const skill = await request.post('/api/skills/local', {
    data: {
      name: SWEEP_SKILL,
      description: 'Guarantees the Skills rail has a row to open.',
      body: 'Sweep body',
    },
  });
  expect(skill.ok()).toBe(true);

  await request.delete(`/api/projects/${SWEEP_PROJECT_SLUG}`);
  const project = await request.post('/api/projects', {
    data: { name: SWEEP_PROJECT_NAME, slug: SWEEP_PROJECT_SLUG },
  });
  expect(project.status(), 'seeding the drawer project').toBe(201);
  for (const layout of SWEEP_LAYOUTS) {
    const created = await request.post(
      `/api/projects/${SWEEP_PROJECT_SLUG}/layouts`,
      { data: layout },
    );
    expect(created.status(), `seeding layout ${layout.slug}`).toBe(201);
  }
}

async function tearDownSweepItems(
  request: AuthenticatedE2ERequest,
): Promise<void> {
  await deleteAgent(request, SWEEP_AGENT_SLUG);
  await request.delete(`/api/skills/${SWEEP_SKILL}`);
  await request.delete(`/api/projects/${SWEEP_PROJECT_SLUG}`);
  await expect
    .poll(
      async () => {
        const response = await request.get('/api/attention');
        expect(response.status(), 'reading attention after cleanup').toBe(200);
        const { data } = (await response.json()) as {
          data: { items: AttentionItem[] };
        };
        return data.items.some(
          (item) =>
            item.kind === 'setup-incomplete' &&
            item.source.agentSlug === SWEEP_AGENT_SLUG,
        );
      },
      {
        message: 'the deleted sweep Agent still has a setup notice',
        timeout: 10_000,
      },
    )
    .toBe(false);
}

async function assertPhoneLayout(page: Page, route: string) {
  await expect
    .poll(() => auditPageLayout(page), { message: route })
    .toMatchObject({
      documentOverflow: 0,
      elements: [],
      smallFieldText: [],
    });
}

test.describe('Mobile surface sweep', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test.beforeEach(async ({ authenticatedRequest }) => {
    await seedSweepItems(authenticatedRequest);
  });

  test.afterEach(async ({ authenticatedRequest }) => {
    await tearDownSweepItems(authenticatedRequest);
  });

  test('the swept route list is exactly what the surface registry declares', () => {
    expect(
      [
        ...new Set(
          APP_DESTINATION_REGISTRY.getRegistered().map(
            (destination) => destination.route,
          ),
        ),
      ].sort(),
    ).toEqual(Object.keys(DESTINATIONS).sort());
  });

  test('phone search accepts text without zooming on focus', async ({
    page,
  }) => {
    await checkSearch(page);
  });

  test('the Station page pushes to a section and Back returns to its overview', async ({
    page,
  }) => {
    await page.goto('/station');
    await expect(
      page.getByRole('link', { name: /^Devices with access\b/ }),
    ).toBeVisible({ timeout: 30_000 });
    await assertPhoneLayout(page, '/station');
    await page
      .getByRole('link', { name: /^Devices with access\b/ })
      .first()
      .tap();
    await expect(page).toHaveURL((url) => url.pathname === '/station/devices');
    await expect(
      page.getByRole('heading', {
        name: 'Devices with access',
        level: 1,
        exact: true,
      }),
    ).toBeVisible();
    await assertPhoneLayout(page, '/station/devices');
    // Tap the card padding outside the arrow and the separate edit controls.
    const permissions = page.getByRole('button', { name: /^Permissions for / });
    const card = page
      .getByRole('listitem')
      .filter({ has: permissions })
      .first();
    const toggle = card.getByRole('button', { name: /^Permissions for / });
    const details = card.getByRole('region', { name: /^Permissions for / });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await card.tap({ position: { x: 12, y: 12 } });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(details).toBeVisible();
    await assertPhoneLayout(page, '/station/devices');
    await toggle.tap();
    await expect(details).toHaveCount(0);

    // Removing a device asks first, in the shared bottom sheet rather than a
    // dialog floating mid-screen. Nothing is confirmed: the sheet is cancelled.
    await page
      .getByRole('button', { name: /^Change access for / })
      .first()
      .tap();
    await page
      .locator('.station-access-editor__actions')
      .getByRole('button', { name: /^Remove / })
      .tap();
    const removal = page.getByRole('alertdialog');
    await expect(removal).toBeVisible();
    await expect(
      page.locator('.responsive-sheet').filter({ has: removal }),
    ).toHaveCount(1);
    const sheet = await removal.boundingBox();
    const viewportHeight = page.viewportSize()?.height ?? 0;
    expect(sheet).not.toBeNull();
    expect(viewportHeight - (sheet!.y + sheet!.height)).toBeLessThanOrEqual(2);
    await removal.getByRole('button', { name: 'Cancel' }).tap();
    await expect(removal).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL((url) => url.pathname === '/station');
  });

  test('the Project views stack in the drawer and keep the 44px floor', async ({
    page,
  }) => {
    await page.goto(`/projects/${SWEEP_PROJECT_SLUG}`);
    await page.getByRole('button', { name: 'Toggle menu' }).click();

    const drawer = page.locator('#mobile-navigation');
    const toolbar = drawer.getByRole('toolbar', {
      name: `${SWEEP_PROJECT_NAME} views in sidebar`,
      exact: true,
    });
    const views = toolbar.getByRole('button');
    const names = [
      'Overview',
      'Tasks',
      'Chat',
      'Coding',
      'Knowledge',
      'Release review',
    ];
    await expect(views).toHaveCount(names.length, { timeout: 30_000 });
    for (const [index, name] of names.entries()) {
      await expect(views.nth(index)).toBeVisible();
      await expect(views.nth(index)).toHaveAccessibleName(name);
    }
    const boxes = await views.evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          top: Math.round(rect.top),
          width: rect.width,
          height: rect.height,
          text: element.textContent ?? '',
        };
      }),
    );
    expect(boxes.length).toBe(names.length);

    await expect(toolbar).toHaveAttribute('aria-orientation', 'vertical');
    const tops = boxes.map((box) => box.top);
    expect(tops).toEqual([...tops].sort((left, right) => left - right));
    expect(new Set(tops).size).toBe(names.length);
    const undersized = boxes
      .filter((box) => box.width < 44 || box.height < 44)
      .map(
        (box) => `${box.text} ${box.width.toFixed(0)}x${box.height.toFixed(0)}`,
      );
    expect(undersized, 'Project views below the 44px touch floor').toEqual([]);
    const toolbarBox = await toolbar.boundingBox();
    const drawerBox = await drawer.boundingBox();
    expect(drawerBox).not.toBeNull();
    const drawerRight = drawerBox!.x + drawerBox!.width;
    expect(drawerRight).toBeLessThan(390);
    expect(toolbarBox).not.toBeNull();
    expect(toolbarBox!.x + toolbarBox!.width).toBeLessThanOrEqual(
      drawerRight + 0.5,
    );

    expect(
      await toolbar.evaluate((element) => element.scrollWidth),
    ).toBeLessThanOrEqual(
      await toolbar.evaluate((element) => element.clientWidth),
    );
    const tabStop = views.and(toolbar.locator('[tabindex="0"]'));
    await expect(tabStop).toHaveCount(1);
    await tabStop.press('Home');
    await expect(views.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(views.nth(1)).toBeFocused();
    await page.keyboard.press('End');
    const last = views.last();
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    await last.click({ trial: true });
    const lastBox = await last.boundingBox();
    expect(lastBox).not.toBeNull();
    expect(lastBox!.x + lastBox!.width).toBeLessThanOrEqual(
      toolbarBox!.x + toolbarBox!.width + 0.5,
    );

    await assertPhoneLayout(page, `/projects/${SWEEP_PROJECT_SLUG}`);
  });

  test('Agents and tool servers open a detail page and return to the same list', async ({
    page,
  }) => {
    for (const { path, read, action, title, back } of [
      {
        path: '/agents',
        read: '/api/agents',
        action: page.getByRole('link', {
          name: 'E2E Sweep Agent',
          exact: true,
        }),
        title: /^E2E Sweep Agent/,
        back: '‹ Agents',
      },
      {
        path: '/customize/tools',
        read: '/integrations',
        action: page.getByRole('button', {
          name: 'Station Control',
          exact: true,
        }),
        title: /^Station Control/,
        back: 'Tool servers',
      },
    ]) {
      await openList(page, path, read);
      const row = page.locator('.page-row').filter({ has: action });
      await expect(row).toBeVisible();
      expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      await action.tap();
      await expect(
        page.getByRole('heading', { name: title, level: 1 }),
      ).toBeVisible();
      await assertPhoneLayout(page, `${path} detail`);
      await page.getByRole('link', { name: back, exact: true }).tap();
      await expect(page).toHaveURL((url) => url.pathname === path);
      await expect(action).toBeVisible();
    }
  });

  test('Skills opens the shared detail sheet from the row edge and comes back', async ({
    page,
  }) => {
    await checkSkill(page);
  });

  test('combined previews keep routes, Skills, search and text size usable', async ({
    page,
    authenticatedRequest,
  }) => {
    test.setTimeout(240_000);
    // One enable/restore cycle keeps the real write budget available to later tests.
    await withOfferedPreviews(authenticatedRequest, page, async () => {
      await test.step('every registered route fits the phone', async () => {
        const visits: [string, keyof typeof DESTINATIONS][] = [
          ...(Object.keys(DESTINATIONS) as (keyof typeof DESTINATIONS)[]).map(
            (route): [string, typeof route] => [route, route],
          ),
          ['/registry/agents', '/agents'],
          ['/notifications', '/inbox'],
        ];
        for (const [route, destination] of visits) {
          await page.goto(route);
          const [role, name] = DESTINATIONS[destination];
          const target = page
            .getByRole('main')
            .getByRole(role, { name, exact: true });
          await expect(target, route).toBeVisible({ timeout: 30_000 });
          await expect(page, route).toHaveURL(
            (url) => url.pathname === destination,
          );
          await assertPhoneLayout(page, route);
          if (route === '/profile') await checkLocalProfile(page);
        }
      });
      await test.step('open account settings beside a long pane title', async () => {
        await page.goto(`/projects/${SWEEP_PROJECT_SLUG}/files`);
        await page
          .getByRole('button', { name: 'Add a pane', exact: true })
          .tap();
        await page
          .getByRole('dialog', { name: 'Add a pane' })
          .getByRole('button', { name: 'Work Board Add', exact: true })
          .tap();
        await expect(
          page.getByRole('region', { name: 'Personal Work Board' }),
        ).toBeVisible();
        const toolbar = page.getByRole('banner');
        const project = toolbar.getByRole('link', { name: SWEEP_PROJECT_NAME });
        const title = toolbar.getByText('Work Board', { exact: true });
        await expect(project).toBeVisible();
        await expect(title).toBeVisible();
        const account = accountButton(page);
        await expect(account.locator('img')).toBeVisible();
        for (const width of [320, 390]) {
          await page.setViewportSize({ width, height: 844 });
          await expect(account).toBeInViewport({ ratio: 1 });
          const link = await project.boundingBox();
          const pane = await title.boundingBox();
          expect(pane!.y).toBeGreaterThanOrEqual(link!.y + link!.height);
          expect(pane!.x + pane!.width).toBeLessThanOrEqual(
            (await toolbar
              .getByRole('button', { name: 'Search or run a command' })
              .boundingBox())!.x,
          );
          await account.tap();
          const menu = page.getByRole('group', {
            name: 'Account and settings',
            exact: true,
          });
          await expect(menu).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(menu).toBeHidden();
        }
      });
      await test.step('open a skill by touch and keyboard', () =>
        checkSkill(page));
      await test.step('search without zooming', () => checkSearch(page));
      await test.step('persist and reset text size', () =>
        checkPhoneTextSize(page));
    });
  });
});

function accountButton(page: Page) {
  return page.getByRole('button', {
    name: 'Account and settings',
    exact: true,
  });
}

async function checkLocalProfile(page: Page) {
  await page.getByRole('button', { name: 'Account preferences →' }).tap();
  const you = page.getByRole('region', { name: 'You', exact: true });
  const edit = you.getByRole('button', { name: 'Change…', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Change name and picture' });
  const displayName = dialog.getByRole('textbox', { name: 'Display name' });
  const name = 'Avery Morgan — Product Design and Accessibility';

  async function openEditor() {
    await expect(edit).toBeVisible();
    const box = (await edit.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );
    await edit.tap();
    await displayName.tap();
    await expect(displayName).toBeFocused();
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBeCloseTo(
      1,
    );
    await assertPhoneLayout(page, 'Edit name and picture');
  }

  await openEditor();
  await displayName.fill(name);
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Change picture' }).tap();
  await (await chooser).setFiles({
    name: 'diamond.png',
    mimeType: 'image/png',
    buffer: genericIconPng(),
  });
  const preview = dialog.locator('img');
  await expect(preview).toBeVisible();
  const picture = (await preview.getAttribute('src'))!;
  await dialog.getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(dialog).toBeHidden();
  await expect(you.getByText(name, { exact: true })).toBeVisible();
  const avatar = accountButton(page).locator('img');
  await expect(avatar).toHaveAttribute('src', picture);

  await page.reload();
  await expect(you.getByText(name, { exact: true })).toBeVisible();
  for (const image of [you.locator('img'), avatar]) {
    await expect(image).toHaveAttribute('src', picture);
    await expect(image).toBeVisible();
    await image.evaluate((img: HTMLImageElement) => img.decode());
  }
  await assertPhoneLayout(page, 'Saved profile at 390');
  await page.setViewportSize({ width: 320, height: 844 });
  await assertPhoneLayout(page, 'Saved profile at 320');
  await openEditor();
  await expect(displayName).toHaveValue(name);
  await expect(preview).toHaveAttribute('src', picture);
  await dialog.getByRole('button', { name: 'Cancel' }).tap();
  await expect(dialog).toBeHidden();

  await page.goto('/profile');
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await assertPhoneLayout(page, 'My account at 320');
  await page.setViewportSize({ width: 390, height: 844 });
  await assertPhoneLayout(page, 'My account at 390');
  await page.getByRole('button', { name: 'Appearance →' }).tap();
  await expect(page).toHaveURL((url) => url.pathname === '/appearance');
  await expect(
    page.getByRole('radiogroup', { name: 'Mode', exact: true }),
  ).toBeVisible();
}

async function checkSearch(page: Page) {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/settings');
  const search = page.getByRole('searchbox', { name: 'Filter settings' });
  await search.tap();
  await expect(search).toBeFocused();
  await page.keyboard.type('text size');
  await expect(
    page.getByRole('radiogroup', { name: 'Text size' }),
  ).toBeVisible();
  expect(
    await search.evaluate((input) =>
      parseFloat(getComputedStyle(input).fontSize),
    ),
  ).toBeGreaterThanOrEqual(16);
  expect(await page.evaluate(() => window.visualViewport?.scale)).toBeCloseTo(
    1,
  );
  await assertPhoneLayout(page, 'Focused Settings search');
}

// Seeding an Agent can restart Station. Let the list answer before testing
// the rendered row, and report an unsuccessful read at its source.
async function openList(page: Page, path: string, read: string) {
  const [listed] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === read,
    ),
    page.goto(path),
  ]);
  expect(listed.ok(), `${read} returned ${listed.status()}`).toBe(true);
}

async function checkSkill(page: Page) {
  await openList(page, '/skills', '/api/system/skills');
  const action = page.getByRole('button', { name: SWEEP_SKILL, exact: true });
  const row = page.locator('.split-pane__item').filter({ has: action });
  await expect(action).toBeVisible();
  await expect(action).toHaveAccessibleDescription(
    /Guarantees the Skills rail has a row to open/,
  );
  await row.scrollIntoViewIfNeeded();
  const box = await row.boundingBox();
  if (!box) throw new Error('Missing skill row');
  expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  const coversRow = await action.evaluate(
    (button, bounds) =>
      [8, bounds.width / 2, bounds.width - 8].every((x) =>
        [8, bounds.height / 2, bounds.height - 8].every((y) =>
          button.contains(
            document.elementFromPoint(bounds.x + x, bounds.y + y),
          ),
        ),
      ),
    box,
  );
  expect(coversRow).toBe(true);
  await page.touchscreen.tap(box.x + box.width - 3, box.y + box.height / 2);
  await expect(page.locator('.split-pane__left')).toBeHidden();
  const detail = page
    .locator('.split-pane__right--sheet')
    .getByRole('heading', { name: SWEEP_SKILL, exact: true });
  await expect(detail).toBeVisible();
  await assertPhoneLayout(page, 'Skill detail');
  await page.getByRole('button', { name: '← Back to list' }).tap();
  await expect(page.locator('.split-pane__right--sheet')).toHaveCount(0);
  await expect(action).toBeVisible();
  await action.press('Enter');
  await expect(detail).toBeVisible();
}
