import { expect, type Locator, type Page, test } from '@playwright/test';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

/**
 * kontourai/archive#689 — the New Chat workspace/project picker must be
 * fully usable on mobile: no clipping inside the header's scroll box, no
 * nested scroll-fighting between the header and the picker, and a single
 * contained scroll region (the bottom sheet's own list).
 *
 * Mirrors the seeding conventions of tests/new-chat-provider-managed.spec.ts
 * (same route surface, same `.new-chat-modal__*` locators) but supplies a
 * long project list so the sheet must actually scroll, and exercises the
 * open -> scroll -> filter -> pick journey at 390x844.
 */

const PROJECT_COUNT = 14;

const PROJECTS = Array.from({ length: PROJECT_COUNT }, (_, index) => ({
  id: `p${index}`,
  slug: `project-${index}`,
  name: `Project ${index}`,
  icon: '🚀',
  description: `Workspace ${index}`,
  hasWorkingDirectory: true,
  workingDirectory: `/Users/me/dev/project-${index}`,
  layoutCount: 0,
  hasKnowledge: false,
}));

const AGENTS = [
  {
    slug: 'station',
    name: 'Station',
    description: 'Default agent with full access to manage Station',
    source: 'local',
    model: 'us.anthropic.claude-sonnet-4-6',
    toolsConfig: { mcpServers: [], autoApprove: [] },
  },
];

function json(body: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

async function seedRoutes(page: Page) {
  await Promise.all([
    page.route('**/api/projects', (route) =>
      route.fulfill(json({ success: true, data: PROJECTS })),
    ),
    page.route(/\/api\/projects\/project-\d+$/, (route) => {
      const slug = new URL(route.request().url()).pathname.split('/').pop();
      const project = PROJECTS.find((candidate) => candidate.slug === slug);
      return route.fulfill(
        json({
          success: true,
          data: {
            ...project,
            agents: ['station'],
            createdAt: '2026-04-12T00:00:00Z',
            updatedAt: '2026-04-12T00:00:00Z',
          },
        }),
      );
    }),
    page.route('**/api/agents', (route) =>
      route.fulfill(json({ success: true, data: AGENTS })),
    ),
    page.route('**/api/connections/agents', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    ),
    page.route('**/acp/connections', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    ),
    page.route('**/api/connections/models', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              id: 'ollama-local',
              kind: 'model',
              type: 'ollama',
              name: 'Local Ollama',
              enabled: true,
              capabilities: ['llm'],
              config: {
                baseUrl: 'http://localhost:11434',
                defaultModel: 'llama3.2',
                modelOptions: [
                  { id: 'llama3.2', name: 'Llama 3.2', originalId: 'llama3.2' },
                ],
              },
              status: 'ready',
              prerequisites: [],
            },
          ],
        }),
      ),
    ),
    page.route('**/api/system/status', (route) =>
      route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          providers: {
            configuredChatReady: true,
            configured: [
              {
                id: 'ollama-local',
                type: 'ollama',
                enabled: true,
                capabilities: ['llm'],
              },
            ],
            detected: { ollama: true, bedrock: false },
          },
          capabilities: {
            chat: { ready: true, source: 'ollama' },
            runtime: { ready: false, source: null },
            knowledge: { ready: false, source: null },
            acp: { ready: false, source: null },
          },
          recommendation: null,
          prerequisites: [],
          clis: { codex: false, claude: false, 'kiro-cli': false },
        }),
      ),
    ),
    page.route('**/api/system/capabilities', (route) =>
      route.fulfill(
        json({ voice: { stt: [], tts: [] }, context: { providers: [] } }),
      ),
    ),
    page.route('**/config/app', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            defaultModel: 'llama3.2',
            defaultLLMProvider: 'ollama-local',
          },
        }),
      ),
    ),
    page.route('**/api/bedrock/models', (route) =>
      route.fulfill(json({ models: [] })),
    ),
    page.route('**/api/conversations**', (route) =>
      route.fulfill(json({ conversations: [] })),
    ),
    page.route('**/events', (route) => route.abort()),
  ]);
}

async function seedUnavailableAgents(page: Page, count = 1) {
  const [station] = AGENTS;
  await page.route('**/api/agents', (route) =>
    route.fulfill(
      json({
        success: true,
        data: Array.from({ length: count }, (_, index) => ({
          ...station,
          ...(index > 0
            ? { slug: `agent-${index}`, name: `Agent ${index}` }
            : {}),
          available: false,
          unavailableReason: 'The selected engine is not connected.',
        })),
      }),
    ),
  );
}

async function openNewChat(page: Page, wide = false) {
  await page.goto('/?dock=open');
  const chats = page.getByRole('region', { name: 'Chats', exact: true });
  if (wide) {
    // A wide dock has no Chats screen to start from: use the shortcut.
    await expect(
      page.getByRole('button', { name: /^New chat/ }).first(),
    ).toBeVisible();
    await page.keyboard.press('ControlOrMeta+t');
  } else
    await chats.getByRole('button', { name: 'New chat', exact: true }).click();
  const modal = page.getByRole('region', { name: 'New chat', exact: true });
  await expect(modal).toBeVisible();
  return modal;
}

/**
 * Wait for the sheet's entrance to finish. `.responsive-surface-panel` enters
 * with `responsive-surface-panel-enter` (translateY 4px to 0), so a rectangle
 * read while it runs sits up to 4px low and can cross the viewport's bottom
 * edge (#3465). The panel may be the dialog or an ancestor of it, so this
 * settles the dialog's subtree and every ancestor's own animations, then
 * proves nothing finite is still running there.
 */
async function settleSheetEntrance(sheet: Locator) {
  const stillRunning = await sheet.evaluate(async (dialog) => {
    const running = () => {
      const animations = dialog.getAnimations({ subtree: true });
      for (let el = dialog.parentElement; el; el = el.parentElement)
        animations.push(...el.getAnimations());
      return animations.filter(
        (animation) =>
          animation.playState === 'running' &&
          animation.effect?.getTiming().iterations !== Infinity,
      );
    };
    await Promise.all(
      running().map((animation) => animation.finished.catch(() => {})),
    );
    return running().map(
      (animation) => (animation as CSSAnimation).animationName ?? 'unnamed',
    );
  });
  expect(stillRunning).toEqual([]);
}

/** The dock composer's project chip, which opens the project list. */
function projectChip(modal: Locator) {
  return modal.getByRole('button', { name: /^Project: / });
}

test.describe('New Chat mobile project picker (390x844)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      localStorage.removeItem('lastProject');
      localStorage.removeItem('recentAgents');
    });
    await seedRoutes(page);
  });

  test('opens as a bottom sheet instead of a clipped anchored dropdown', async ({
    page,
  }) => {
    const modal = await openNewChat(page);
    await projectChip(modal).click();

    // Mobile never renders an anchored dropdown inside the modal (it would be
    // clipped by the modal's scroll box); the project list is its own sheet.
    await expect(modal.locator('.new-chat-modal__dropdown')).toHaveCount(0);
    const sheet = page.getByRole('dialog', { name: 'Choose project' });
    await expect(sheet).toBeVisible();
    await settleSheetEntrance(sheet);

    // The sheet sits fixed above the whole modal, inside the viewport.
    const sheetBox = await sheet.boundingBox();
    expect(sheetBox).not.toBeNull();
    expect(sheetBox!.y).toBeGreaterThanOrEqual(0);
    expect(sheetBox!.y + sheetBox!.height).toBeLessThanOrEqual(844);

    // Design decision: no autofocus on the filter on mobile, to avoid a
    // keyboard-driven viewport jump the instant the sheet opens.
    const filter = sheet.getByPlaceholder('Filter…');
    await expect(filter).not.toBeFocused();
  });

  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ] as const)
    test(`keeps Create project off the menu's edges and returns focus to the Project chip at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const modal = await openNewChat(page, width > 1000);
      await projectChip(modal).click();
      const sheet = page.getByRole('dialog', { name: 'Choose project' });
      await expect(sheet).toBeVisible();
      await settleSheetEntrance(sheet);

      const create = sheet.getByRole('button', { name: 'Create project' });
      const panel = (await sheet.boundingBox())!;
      const action = (await create.boundingBox())!;
      const mark = (await sheet
        .locator('.new-chat-modal__dropdown-item')
        .first()
        .locator('svg, img, .start-menu__mark')
        .first()
        .boundingBox())!;
      expect(action.x - panel.x).toBeGreaterThanOrEqual(8);
      expect(panel.x + panel.width - (action.x + action.width)).toBeCloseTo(
        action.x - panel.x,
        0,
      );
      expect(
        panel.y + panel.height - (action.y + action.height),
      ).toBeGreaterThanOrEqual(8);
      expect(action.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(mark.x).toBeGreaterThanOrEqual(action.x - 1);

      // The filter's text starts on the action's edge.
      const filter = sheet.getByPlaceholder('Filter…');
      const filterStart = await filter.evaluate(
        (element) =>
          element.getBoundingClientRect().left +
          Number.parseFloat(getComputedStyle(element).paddingLeft),
      );
      expect(Math.abs(filterStart - action.x)).toBeLessThanOrEqual(1);

      // By keyboard: into the new project form, then back out to the chip.
      await filter.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(create).toBeFocused();
      await expect(create).toHaveCSS('outline-style', 'solid');
      await page.keyboard.press('Enter');
      await expect(sheet).toBeHidden();
      const form = page.getByRole('dialog', { name: /project/i });
      await expect(form).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(form).toBeHidden();
      await expect(projectChip(modal)).toBeFocused();
    });

  test('scrolls its own contained list, filters, and picks a project', async ({
    page,
  }) => {
    await seedUnavailableAgents(page, 12);
    const modal = await openNewChat(page);
    const body = modal.locator('.chat-start__body');
    await expect(body).toBeVisible();
    await body.hover({ position: { x: 12, y: 12 } });
    const beforeSetupWheel = await modal.evaluate(
      (element) => element.scrollTop,
    );
    await page.mouse.wheel(0, beforeSetupWheel > 0 ? -100 : 100);
    await expect
      .poll(() => modal.evaluate((element) => element.scrollTop))
      .not.toBe(beforeSetupWheel);
    await projectChip(modal).click();

    const sheet = page.getByRole('dialog', { name: 'Choose project' });
    await expect(sheet).toBeVisible();
    await settleSheetEntrance(sheet);
    const list = sheet.locator('.start-menu__list');
    const composer = modal.locator('form');
    await expect(composer).toBeVisible();
    // The setup card keeps its full height. The surrounding draft is the
    // scroll container when the setup and composer together exceed the dock.
    const draftScrollBefore = await modal.evaluate((element) => {
      const max = element.scrollHeight - element.clientHeight;
      element.scrollTop = max / 2;
      return { top: element.scrollTop, max };
    });
    const composerBefore = await composer.boundingBox();
    expect(composerBefore).not.toBeNull();
    expect(draftScrollBefore.top).toBeGreaterThan(0);
    expect(draftScrollBefore.top).toBeLessThan(draftScrollBefore.max);
    const before = await list.evaluate((el) => ({
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    }));
    expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);

    await list.hover();
    await page.mouse.wheel(0, before.scrollHeight);
    await expect
      .poll(() => list.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    expect(await composer.boundingBox()).toEqual(composerBefore);
    expect(await modal.evaluate((element) => element.scrollTop)).toBe(
      draftScrollBefore.top,
    );

    // The last project is reachable now that it has scrolled into view.
    // (Text-content match, not accessible-name match: the item's accessible
    // name also folds in the working-directory breadcrumb's own aria-label.)
    const lastProject = sheet.locator('.new-chat-modal__dropdown-item', {
      hasText: `Project ${PROJECT_COUNT - 1}`,
    });
    await expect(lastProject).toBeInViewport();
    const lastBox = await lastProject.boundingBox();
    expect(lastBox!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);

    // Filter narrows the list to a single match.
    const filter = sheet.getByPlaceholder('Filter…');
    await filter.fill('Project 3');
    const matches = sheet.locator('.new-chat-modal__dropdown-item');
    await expect(matches).toHaveCount(1);
    await expect(matches).toContainText('Project 3');

    // Picking closes the sheet and updates the chip.
    await matches.click();
    await expect(sheet).toBeHidden();
    await expect(projectChip(modal)).toHaveAccessibleName('Project: Project 3');
  });

  test('dismisses on outside tap and on Escape without picking anything', async ({
    page,
  }) => {
    const modal = await openNewChat(page);
    const chip = projectChip(modal);
    const selectionBefore = await chip.getAttribute('aria-label');

    await chip.click();
    let sheet = page.getByRole('dialog', { name: 'Choose project' });
    await expect(sheet).toBeVisible();
    // Tap the backdrop area above the sheet (not the sheet panel itself).
    await page
      .locator('.composer-popover-overlay')
      .last()
      .click({ position: { x: 8, y: 8 } });
    await expect(sheet).toBeHidden();
    await expect(chip).toHaveAttribute('aria-label', selectionBefore ?? '');

    await chip.click();
    sheet = page.getByRole('dialog', { name: 'Choose project' });
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    // Escape closed only the sheet, not the whole New chat modal.
    await expect(modal).toBeVisible();
    await expect(chip).toHaveAttribute('aria-label', selectionBefore ?? '');
  });
});

/**
 * At keyboard height, the New chat composer keeps Start reachable.
 * The empty body stays hidden until it has content to show.
 */
test.describe('New chat draft at keyboard height (390x560)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 560 });
    await page.addInitScript(() => {
      localStorage.removeItem('lastProject');
      localStorage.removeItem('recentAgents');
    });
    await seedRoutes(page);
  });

  test('keeps the visible engine setup body scrollable above the composer', async ({
    page,
  }) => {
    await seedUnavailableAgents(page);
    const draft = await openNewChat(page);
    const body = draft.locator('.chat-start__body');
    await expect(
      body.getByRole('heading', {
        name: 'Connect an engine or model to start chatting',
      }),
    ).toBeVisible();
    await expect(body).toHaveCSS('overflow-y', 'auto');
    const composer = draft.getByRole('form', { name: 'Start work' });
    await expect(composer).toBeVisible();
    await expect
      .poll(async () => {
        const [setup, form] = await Promise.all([
          body.boundingBox(),
          composer.boundingBox(),
        ]);
        return setup && form ? setup.y + setup.height - form.y : Infinity;
      })
      .toBeLessThanOrEqual(0);
  });

  test('keeps Start on screen without an empty body taking space', async ({
    page,
  }, testInfo) => {
    const draft = await openNewChat(page);
    const body = draft.locator('.chat-start__body');
    await expect(body).toBeHidden();
    const composer = draft.getByRole('form', { name: 'Start work' });
    await composer
      .getByRole('textbox', { name: 'What would you like done?' })
      .fill('Plan the next step');
    const start = composer.getByRole('button', { name: 'Start', exact: true });
    await expect(start).toBeEnabled();
    await expect(start).toBeInViewport({ ratio: 1 });
    await page.screenshot({
      path: testInfo.outputPath('new-chat-draft-390x560.png'),
    });
    const startBox = await start.boundingBox();
    expect(startBox).not.toBeNull();
    expect(startBox!.y).toBeGreaterThanOrEqual(0);
    expect(startBox!.y + startBox!.height).toBeLessThanOrEqual(560);
    await start.click({ trial: true });
  });
});
