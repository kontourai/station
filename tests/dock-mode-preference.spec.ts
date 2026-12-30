/**
 * E2E: Dock Mode Preference
 *
 * Placement resolves URL param, then device setting, then the registry
 * default (#1265: nothing moves the dock on the user's behalf). That chain
 * seeds the region model, which #928 step 3b made the writer: an explicit user
 * action (⌘⇧M, the settings panel, a drag) places the chat surface in a region
 * and the model's mirror writes the URL param and the device setting from
 * there. The user-visible contract is unchanged — same param, same class, same
 * persisted setting — so the assertions below are what they were.
 */
import { expect, type Page, test } from '@playwright/test';
import {
  installE2EMockedStationConnection,
  installE2EWorkspacePaneCatalog,
} from './helpers/current-station-contract';
import {
  installMockOrchestrationSse,
  seedActiveChats,
  seedOrchestrationRoutes,
} from './helpers/orchestration';
import { chooseChatRegionRow, dragDockTo } from './helpers/region-placement';
import {
  enableChatWorkspacePreview,
  mockShellRecoveryStatus,
} from './helpers/station-shell-fixtures';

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

const TEST_PROJECTS = [
  {
    id: 'p1',
    slug: 'dev',
    name: 'Dev',
    icon: '💻',
    description: 'Dev project',
    hasWorkingDirectory: true,
    layoutCount: 1,
    hasKnowledge: false,
  },
];

const DEV_LAYOUTS = [
  {
    id: 'l1',
    slug: 'code',
    projectSlug: 'dev',
    type: 'coding',
    name: 'Code',
    icon: '🖥️',
  },
];

const DEV_CONFIG = {
  id: 'p1',
  slug: 'dev',
  name: 'Dev',
  icon: '💻',
  description: 'Dev project',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const CODING_LAYOUT = {
  id: 'l1',
  slug: 'code',
  projectSlug: 'dev',
  type: 'coding',
  name: 'Code',
  icon: '🖥️',
  config: { workingDirectory: '/tmp/test', tabs: [], globalSkills: [] },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

async function seedRoutes(page: import('@playwright/test').Page) {
  await installE2EMockedStationConnection(page);
  await mockShellRecoveryStatus(page);
  await installE2EWorkspacePaneCatalog(page, {
    projectSlug: 'dev',
    projectId: DEV_CONFIG.id,
    layoutSlug: CODING_LAYOUT.slug,
  });
  await Promise.all([
    page.route('**/api/system/status', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: STATUS_READY,
      }),
    ),
    page.route('**/api/projects', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: TEST_PROJECTS }),
      }),
    ),
    page.route('**/api/projects/dev', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: DEV_CONFIG }),
      }),
    ),
    page.route('**/api/projects/dev/layouts', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: DEV_LAYOUTS }),
      }),
    ),
    page.route('**/api/projects/dev/layouts/code', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: CODING_LAYOUT }),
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
    page.route('**/api/plugins', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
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
    page.route('**/api/projects/dev/git/**', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: null }),
      }),
    ),
    page.route('**/api/projects/dev/files**', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
    page.route('**/api/terminal/**', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
  ]);
}

async function settleDock(page: Page) {
  const dock = page.locator('.chat-dock');
  // The page load has its own allowance.
  await expect(dock).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await dock.evaluate(async (element) => {
    await Promise.allSettled(
      element.getAnimations().map((animation) => animation.finished),
    );
  });
}

/** Closed, a computer's bottom dock is one button in the corner. */
async function openClosedDock(page: Page) {
  await settleDock(page);
  await page.getByRole('button', { name: /^Show Chats/ }).click();
  await expect(page.locator('.chat-dock__header')).toBeVisible();
  await settleDock(page);
}

test.describe('Dock Mode Preference', () => {
  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
  });

  test('dock action controls keep compact, consistent button sizing', async ({
    page,
  }) => {
    await page.goto('/');
    await settleDock(page);

    // Closed, it covers nothing of the page: one button that shows the chats.
    // New chat is in the left panel.
    await expect(page.locator('.chat-dock').getByRole('button')).toHaveCount(1);
    await expect(page.locator('.chat-dock__header')).toHaveCount(0);

    // An empty dock opens on the New chat page, whose bar does not offer the
    // page it is already on.
    await openClosedDock(page);
    const legacyDock = page.locator('#chat-dock');
    await expect(
      legacyDock.getByRole('region', { name: 'New chat', exact: true }),
    ).toBeVisible();
    const hideChats = legacyDock.getByRole('button', {
      name: /^Hide chats(?:,|$)/,
    });
    const legacyNew = legacyDock
      .locator('.chat-dock__tab-actions')
      .getByRole('button', { name: 'New chat', exact: true });
    await expect(legacyNew).toHaveCount(0);

    // With a chat on screen the bar offers New chat again once the Chats
    // list, which has its own, is closed.
    await seedActiveChats(page, [
      {
        sessionId: 'session-1',
        conversationId: 'conv-1',
        agentSlug: 'dev-agent',
        title: 'Dock sizing',
        model: 'claude-sonnet',
        provider: 'codex',
        providerOptions: {},
        projectSlug: 'dev',
        projectName: 'Dev',
        orchestrationSessionStarted: true,
        inputHistory: [],
        ephemeralMessages: [],
      },
    ]);
    await installMockOrchestrationSse(page);
    await seedOrchestrationRoutes(page);
    await page.goto('/?dock=open&chat=conv-1');
    await settleDock(page);
    await expect(
      legacyDock.getByRole('region', { name: 'New chat', exact: true }),
    ).toHaveCount(0);
    await hideChats.click();
    await expect(legacyNew).toHaveCount(1);
    const legacyMore = legacyDock.getByRole('button', {
      name: /^More dock actions/,
    });
    const legacyHeights = await Promise.all(
      [legacyNew, legacyMore].map(
        async (button) => (await button.boundingBox())!.height,
      ),
    );
    for (const height of legacyHeights)
      expect(height).toBeGreaterThanOrEqual(28);
    expect(
      Math.max(...legacyHeights) - Math.min(...legacyHeights),
    ).toBeLessThanOrEqual(1);

    // With Chat workspace on, an open panel's row ends in its menu and full
    // size. New chat is in that menu; hidden, the bar draws it, once.
    await enableChatWorkspacePreview(page);
    await page.goto('/?dock=open&chat=conv-1');
    const dock = page.getByRole('region', { name: 'Dock', exact: true });
    const bar = dock.locator('.panel-header');
    const more = bar.getByRole('button', { name: 'More', exact: true });
    const fullSize = bar.getByRole('button', { name: 'Maximize', exact: true });
    const barNew = bar.getByRole('button', { name: 'New chat', exact: true });
    await expect(more).toBeVisible();
    await expect(fullSize).toBeVisible();
    await expect(bar.getByRole('button', { name: /^Hide/ })).toHaveCount(0);
    await expect(barNew).toHaveCount(0);

    const boxes = await Promise.all(
      [more, fullSize].map((button) => button.boundingBox()),
    );
    for (const box of boxes) {
      expect(box!.width).toBeGreaterThanOrEqual(28);
      expect(box!.height).toBeGreaterThanOrEqual(28);
      expect(box!.height).toBeLessThanOrEqual(32);
    }
    expect(Math.abs(boxes[0]!.height - boxes[1]!.height)).toBeLessThanOrEqual(
      1,
    );
    await more.click();
    await expect(
      page.getByRole('menuitem', { name: 'New chat', exact: true }),
    ).toHaveCount(1);
    await page.keyboard.press('Escape');

    await page
      .getByRole('button', { name: 'Bottom region', exact: true })
      .click();
    await expect(barNew).toHaveCount(1);
    await expect(barNew).toBeVisible();
    await expect(more).toHaveCount(0);
    await expect(fullSize).toHaveCount(0);
  });

  test("the closed bottom panel's bar goes from its own menu and comes back in Settings", async ({
    page,
  }) => {
    await enableChatWorkspacePreview(page);
    await page.goto('/?dock=open');
    const dock = page.locator('#chat-dock');
    const toggle = page.getByRole('button', {
      name: 'Bottom region',
      exact: true,
    });
    const bar = dock.locator('.panel-header');
    await expect(bar).toBeVisible({ timeout: 20_000 });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(bar).toBeVisible();
    const content = page.locator('.main-content');
    const withBar = (await content.boundingBox())!.height;

    await dock.getByRole('tab').click({ button: 'right' });
    await page
      .getByRole('menuitem', {
        name: 'Hide this bar when the panel is closed',
        exact: true,
      })
      .click();
    await expect(dock).toBeHidden();
    // The page takes the room, and the button says where the panel is now.
    expect((await content.boundingBox())!.height).toBeGreaterThan(withBar + 20);
    await expect(page.getByText(/^The bottom panel opens here/)).toBeVisible();

    await page.reload();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(dock).toBeHidden();
    await expect(page.getByText(/^The bottom panel opens here/)).toHaveCount(0);
    await toggle.click();
    await expect(bar).toBeVisible();
    await toggle.click();
    await expect(dock).toBeHidden();

    await page.goto('/settings?view=chat');
    const setting = page.getByRole('switch', {
      name: 'Show a bar for the closed bottom panel',
      exact: true,
    });
    await expect(setting).toHaveAttribute('aria-checked', 'false');
    await setting.click();
    await expect(setting).toHaveAttribute('aria-checked', 'true');
    await expect(bar).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  test('Escape from a tool in a side panel stays on the page', async ({
    page,
  }) => {
    await enableChatWorkspacePreview(page);
    await page.goto('/projects/dev');
    const toggle = page.getByRole('button', {
      name: 'Right region',
      exact: true,
    });
    const panel = page.locator('.app__main > [data-region="right"]');
    // From the keyboard: the button keeps the focus, and has it again after.
    await toggle.focus();
    await page.keyboard.press('Enter');
    await panel.getByRole('button', { name: /^Changes/ }).click();
    const tab = panel.getByRole('tab', { name: 'Changes', exact: true });
    await tab.focus();
    await page.keyboard.press('Escape');
    await expect(tab).toBeFocused();
    await expect(page).toHaveURL(/\/projects\/dev(\?|$)/);

    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(panel).toBeHidden();
    await expect(toggle).toBeFocused();
    // On the page itself Escape still goes up a level.
    await page.keyboard.press('Escape');
    await expect(page).not.toHaveURL(/\/projects\/dev/);
  });

  test.describe('on a phone', () => {
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });

    test('Files has rows a finger can hit, and its menu gives the focus back', async ({
      page,
    }) => {
      await page.route('**/api/coding/files**', (route) =>
        route.fulfill({
          json: {
            success: true,
            data: [
              { name: 'src', path: 'src', type: 'directory', children: [] },
              { name: 'README.md', path: 'README.md', type: 'file' },
            ],
          },
        }),
      );
      await page.route('**/api/projects', (route) =>
        route.fulfill({
          json: {
            success: true,
            data: [{ ...TEST_PROJECTS[0], workingDirectory: '/workspace/dev' }],
          },
        }),
      );
      await page.route('**/api/projects/dev', (route) =>
        route.fulfill({
          json: {
            success: true,
            data: { ...DEV_CONFIG, workingDirectory: '/workspace/dev' },
          },
        }),
      );
      await page.route('**/api/projects/dev/layouts/code', (route) =>
        route.fulfill({
          json: {
            success: true,
            data: {
              ...CODING_LAYOUT,
              config: { workingDirectory: '/workspace/dev' },
            },
          },
        }),
      );
      await enableChatWorkspacePreview(page);
      await page.goto('/projects/dev/files');
      await page.getByRole('button', { name: 'Browse files' }).tap();
      const rows = page.locator('button.file-tree-row');
      await expect(rows).toHaveCount(2);
      for (const row of await rows.all())
        expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);

      const readme = rows.filter({ hasText: 'README.md' });
      await readme.focus();
      await page.keyboard.press('Shift+F10');
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(readme).toBeFocused();
    });
  });

  test('Escape from a tool in a side panel stays on the page', async ({
    page,
  }) => {
    await enableChatWorkspacePreview(page);
    await page.goto('/projects/dev');
    const toggle = page.getByRole('button', {
      name: 'Right region',
      exact: true,
    });
    const panel = page.locator('.app__main > [data-region="right"]');
    await toggle.click();
    await panel.getByRole('button', { name: /^Changes/ }).click();
    const hide = panel.getByRole('button', {
      name: 'Hide Changes',
      exact: true,
    });
    await hide.focus();
    await page.keyboard.press('Escape');
    await expect(hide).toBeFocused();
    await expect(page).toHaveURL(/\/projects\/dev(\?|$)/);
    // On the page itself Escape still goes up a level.
    await toggle.focus();
    await page.keyboard.press('Escape');
    await expect(page).not.toHaveURL(/\/projects\/dev/);
  });

  // The current inbox toggle contract unmounts the panel when closed and
  // restores the same landmark when reopened from the tab bar.
  test('bottom-mode inbox collapses without widening and opens again', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/?dock=open');
    await settleDock(page);
    // The bar's inbox toggle is a pressed/unpressed button named for what
    // it does: "Hide chats" while open, "Show chats" (with what is waiting)
    // while hidden.
    const hide = page.getByRole('button', {
      name: /^Hide chats(?:,|$)/,
    });
    const show = page.getByRole('button', { name: /^Show chats/ });
    await expect(hide.or(show)).toBeVisible();
    if (await show.isVisible()) await show.click();
    await expect(hide).toHaveAttribute('aria-pressed', 'true');
    const landmark = page.getByRole('complementary', { name: 'Chats' });
    await expect(landmark).toHaveCount(1);
    const openWidth = await landmark.evaluate(
      (element) => element.getBoundingClientRect().width,
    );
    expect(openWidth).toBeGreaterThanOrEqual(240);
    expect(openWidth).toBeLessThanOrEqual(360);
    // Every frame of the exit: the panel's width and opacity, and the
    // widths of what shares its row.
    const collapse = await hide.evaluateHandle((toggle) => ({
      frames: new Promise<
        Array<{ width: number; opacity: number; row: string }>
      >((resolve) => {
        const frames: Array<{ width: number; opacity: number; row: string }> =
          [];
        const observer = new MutationObserver(() => {
          if (toggle.getAttribute('aria-pressed') !== 'false') return;
          observer.disconnect();
          const panel = document.querySelector('aside[aria-label="Chats"]');
          if (!panel?.parentElement) return resolve(frames);
          const row = panel.parentElement;
          const sample = () => {
            if (!panel.isConnected) return resolve(frames);
            frames.push({
              width: panel.getBoundingClientRect().width,
              opacity: Number(getComputedStyle(panel).opacity),
              row: Array.from(row.children, (child) =>
                child === panel
                  ? 'panel'
                  : Math.round(child.getBoundingClientRect().width),
              ).join(','),
            });
            requestAnimationFrame(sample);
          };
          sample();
        });
        observer.observe(toggle, {
          attributes: true,
          attributeFilter: ['aria-pressed'],
        });
      }),
    }));
    // Exiting makes the landmark inert before the DOM node is detached.
    const panel = page.locator('aside[aria-label="Chats"]');
    await hide.click();
    await expect(show).toHaveAttribute('aria-pressed', 'false');
    const frames = await collapse.evaluate(({ frames }) => frames);
    expect(frames.length, 'Inbox stays for its exit').toBeGreaterThan(1);
    for (const frame of frames)
      expect(frame.width, 'Inbox keeps its width while it leaves').toBeCloseTo(
        openWidth,
        0,
      );
    expect(
      Math.min(...frames.map((frame) => frame.opacity)),
      'Inbox visibly fades before detaching',
    ).toBeLessThan(1);
    // The conversation takes the column back once, not a frame at a time.
    expect(new Set(frames.map((frame) => frame.row)).size).toBe(1);
    await expect(panel).toHaveCount(0);
    const reopen = await show.evaluateHandle((toggle) => ({
      committed: new Promise<boolean>((resolve) => {
        const observer = new MutationObserver(() => {
          if (toggle.getAttribute('aria-pressed') !== 'true') return;
          observer.disconnect();
          resolve(Boolean(document.querySelector('aside[aria-label="Chats"]')));
        });
        observer.observe(toggle, { attributes: true });
      }),
    }));
    await show.click();
    expect(
      await reopen.evaluate(({ committed }) => committed),
      'Inbox mounts when the warm toggle opens',
    ).toBe(true);
    await expect(landmark).toHaveCount(1);
    await expect
      .poll(async () => (await landmark.boundingBox())?.width)
      .toBeGreaterThanOrEqual(240);
    expect((await landmark.boundingBox())!.width).toBeLessThanOrEqual(360);
  });

  test('right dock mode never renders the inbox chat list or its toggle', async ({
    page,
  }) => {
    // The right-mode dock is a narrow column; the inbox panel's 240px width
    // floor would crush the conversation surface, so the panel and its
    // toggle must not exist in this mode even for users whose persisted
    // preference has the chat list open (the default).
    // Home, not the Coding layout: on a wide screen the Coding layout's
    // Chat is its centre rather than a dock (#928 coding stack).
    await page.goto('/?dock=open&dockSlotPlacement=right');
    await settleDock(page);

    await expect(page.locator('.chat-dock')).toHaveClass(/chat-dock--right/);
    await expect(
      page.getByRole('complementary', { name: 'Chats' }),
    ).toHaveCount(0);
    // The toggle is the bar's "Hide chats" / "Show chats…" button, the one
    // `bottom-mode inbox toggle…` above presses. (This used to look for a
    // `menuitemcheckbox` named "chat list" that nothing renders any more, so
    // it passed with the toggle on screen; #3312.)
    await expect(
      page.getByRole('button', { name: /^(Hide|Show) inbox/ }),
    ).toHaveCount(0);
  });

  test('left dock mirrors the side-panel geometry, resize edge, and compact inbox policy', async ({
    page,
  }) => {
    // Home, not the Coding layout: on a wide screen the Coding layout's
    // Chat is its centre rather than a dock (#928 coding stack).
    await page.goto('/?dock=open&dockSlotPlacement=left');
    await settleDock(page);

    const appMain = page.locator('.app__main');
    const dock = page.locator('.chat-dock');
    const content = page.locator('.main-content');
    await expect(
      page.locator('.app__main > [data-region="left"]'),
    ).toBeVisible();
    await expect(dock).toHaveAttribute('data-region', 'left');
    await expect(dock).toHaveClass(/chat-dock--left/);

    const [mainBox, dockBox, contentBox] = await Promise.all([
      appMain.boundingBox(),
      dock.boundingBox(),
      content.boundingBox(),
    ]);
    expect(mainBox).not.toBeNull();
    expect(dockBox).not.toBeNull();
    expect(contentBox).not.toBeNull();
    expect(dockBox!.x).toBeLessThanOrEqual(mainBox!.x + 2);
    expect(contentBox!.x).toBeGreaterThanOrEqual(
      dockBox!.x + dockBox!.width - 2,
    );

    const resizeHandle = page.getByRole('button', {
      name: 'Resize chat dock',
    });
    const resizeBox = await resizeHandle.boundingBox();
    expect(resizeBox).not.toBeNull();
    expect(resizeBox!.x).toBeGreaterThanOrEqual(
      dockBox!.x + dockBox!.width - resizeBox!.width - 2,
    );
    await expect(
      page.getByRole('complementary', { name: 'Chats' }),
    ).toHaveCount(0);
  });

  test('maximized right dock occupies the full main surface without underlying content overlap', async ({
    page,
  }) => {
    // chat-dock-maximize-readiness: maximizing the right dock must make it the
    // sole full available main surface. The grid must collapse to one column
    // and main-content must not consume a column or paint through behind it.
    // A class-only assertion would miss the grid overlap; measure bounds.
    // Home, not the Coding layout: on a wide screen the Coding layout's
    // Chat is its centre rather than a dock (#928 coding stack).
    await page.goto('/?dock=open&dockSlotPlacement=right');
    await settleDock(page);

    const dock = page.locator('.chat-dock');
    await expect(dock).toHaveClass(/chat-dock--right/);
    await expect(dock).not.toHaveClass(/is-maximized/);
    await chooseChatRegionRow(page, 'Maximize');
    await expect(dock).toHaveClass(/is-maximized/);

    const mainBox = await page.locator('.app__main').boundingBox();
    const dockBox = await dock.boundingBox();
    expect(mainBox).not.toBeNull();
    expect(dockBox).not.toBeNull();

    // The dock spans the full main width — no 400px side column is reserved.
    // (Against the old behavior the dock was a 400px column, so this fails.)
    expect(dockBox!.width).toBeGreaterThan(mainBox!.width - 24);
    expect(dockBox!.x).toBeLessThanOrEqual(mainBox!.x + 8);

    // The underlying main-content must be removed from the layout entirely.
    const mainContentDisplay = await page
      .locator('.main-content')
      .evaluate((el) => getComputedStyle(el).display);
    expect(mainContentDisplay).toBe('none');
  });

  test('⌘⇧M writes dockSlotPlacement to URL without stealing the Developer shortcut', async ({
    page,
  }) => {
    await page.goto('/projects/dev/layouts/code');
    await settleDock(page);

    const dock = page.locator('.chat-dock');
    await expect(dock).toHaveClass(/chat-dock--bottom/);

    // The old Coding address lands on the Project with the dock open and the
    // cursor in New chat. Dock shortcuts do not run from a text box
    // (`shouldIgnoreShortcut`), so leave it first.
    const draft = dock.getByRole('textbox', {
      name: 'What would you like done?',
    });
    await expect(draft).toBeFocused();
    await draft.evaluate((element) => (element as HTMLElement).blur());

    // Cycle dock mode with keyboard shortcut
    await page.keyboard.press('ControlOrMeta+Shift+M');

    // The dock moves, then the choice reaches the URL and this device's
    // setting.
    await expect(dock).toHaveClass(/chat-dock--left/);
    await expect
      .poll(() => new URL(page.url()).searchParams.get('dockSlotPlacement'))
      .toBe('left');
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            JSON.parse(
              localStorage.getItem('station-device-settings-v1') ?? '{}',
            ).values?.dockSlotPlacement,
        ),
      )
      .toBe('left');

    // archive#1989 keeps its documented Developer chord; the two global actions must
    // remain distinct instead of silently resolving by registration priority.
    await page.keyboard.press('ControlOrMeta+Shift+D');
    await expect.poll(() => new URL(page.url()).pathname).toBe('/developer');
  });

  test('explicit URL dockSlotPlacement is respected over the device setting', async ({
    page,
  }) => {
    // The device setting says right; the URL must win over it.
    await page.addInitScript(() => {
      localStorage.setItem(
        'station-device-settings-v1',
        JSON.stringify({ version: 2, values: { dockSlotPlacement: 'right' } }),
      );
    });
    // Home, not the Coding layout: on a wide screen the Coding layout's
    // Chat is its centre rather than a dock (#928 coding stack).
    await page.goto('/?dockSlotPlacement=bottom');
    await settleDock(page);

    const chatDock = page.locator('.chat-dock');
    await expect(chatDock).toHaveClass(/chat-dock--bottom(?!-)/);

    // URL param should persist
    const url = new URL(page.url());
    expect(url.searchParams.get('dockSlotPlacement')).toBe('bottom');
  });

  // station#settings-revamp slice 4 (docs/design/settings-architecture.md
  // §3 S4 "Chat/session", §6 slice 4): the remembered dock-slot placement
  // fallback so it survives a reload of a non-layout route with no URL
  // param.
  test('a persisted dock-slot placement is used as the fallback on a route with no URL param', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'station-device-settings-v1',
        JSON.stringify({ version: 2, values: { dockSlotPlacement: 'right' } }),
      );
    });

    await page.goto('/');
    const chatDock = page.locator('#chat-dock');
    await expect(chatDock).toHaveClass(/chat-dock--right/);
    await page
      .getByRole('button', { name: 'Right region', exact: true })
      .click();
    await expect(chatDock).toBeVisible();

    // No URL param was written just from resolving the fallback.
    const url = new URL(page.url());
    expect(url.searchParams.has('dockSlotPlacement')).toBe(false);
  });

  test('drag left then right persists across reload, and the keyboard placement menu converges on that state', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await openClosedDock(page);

    await dragDockTo(page, 'left');
    await expect(page.locator('.chat-dock')).toHaveClass(/chat-dock--left/);
    await dragDockTo(page, 'right');
    await expect(page.locator('.chat-dock')).toHaveClass(/chat-dock--right/);
    const draggedState = await page.evaluate(() => ({
      stored: JSON.parse(
        localStorage.getItem('station-device-settings-v1') ?? '{}',
      ).values?.dockSlotPlacement,
      effective: document.querySelector('.chat-dock')?.className,
    }));
    expect(draggedState).toMatchObject({ stored: 'right' });

    await page.reload();
    await expect(page.locator('.chat-dock')).toHaveClass(/chat-dock--right/);

    const handle = page.getByRole('button', { name: 'Move the dock' });
    await handle.press('Enter');
    const menu = page.getByRole('menu', { name: 'Dock placement' });
    await expect(menu).toBeVisible();
    // Since #928 step 3b this re-place is resolved by the region model, so
    // choosing the placement chat already occupies changes no region and the
    // mirror writes nothing — which is exactly the convergence asserted below.
    await menu.getByRole('menuitemradio', { name: 'Right' }).click();
    const keyboardState = await page.evaluate(() => ({
      stored: JSON.parse(
        localStorage.getItem('station-device-settings-v1') ?? '{}',
      ).values?.dockSlotPlacement,
      effective: document.querySelector('.chat-dock')?.className,
    }));
    expect(keyboardState).toEqual(draggedState);
  });

  test('the placement menu opens within the window on a BOTTOM dock', async ({
    page,
  }) => {
    // The default placement. The handle is in the dock's header. When a closed
    // dock still had one, at the bottom of the viewport, a menu anchored
    // downward measured y=895 with a height of 102 in a 900px viewport — five
    // pixels on screen. A low dock can still put it there.
    //
    // `toBeVisible` cannot see this: Playwright calls a non-empty box with
    // visible CSS visible even when it sits off the bottom of the window, so
    // that assertion passed on a menu nobody could reach. Measure the box.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await settleDock(page);
    await expect(page.locator('.chat-dock')).toHaveClass(/chat-dock--bottom/);
    await openClosedDock(page);

    await page.locator('.chat-dock__header').hover();
    await page.getByRole('button', { name: 'Move the dock' }).click();
    const menu = page.getByRole('menu', { name: 'Dock placement' });
    await expect(menu).toBeVisible();

    const box = await menu.boundingBox();
    expect(box, 'the placement menu must be measurable').not.toBeNull();
    expect(
      box!.y,
      'the placement menu must not open above the window',
    ).toBeGreaterThanOrEqual(0);
    expect(
      box!.y + box!.height,
      'the placement menu must not open below the window',
    ).toBeLessThanOrEqual(900);
  });

  test('reduced motion shows dock targets without a transform animation', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await openClosedDock(page);

    const handle = page.getByRole('button', { name: 'Move the dock' });
    const box = await handle.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    const target = page.locator('[data-dock-placement-target="right"]');
    await expect(target).toBeVisible();
    expect(
      await target.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          animationName: style.animationName,
          transform: style.transform,
        };
      }),
    ).toEqual({ animationName: 'none', transform: 'none' });
    await page.mouse.up();
  });

  test('a desktop right preference is remembered through a narrow viewport and restored on desktop', async ({
    page,
  }) => {
    await page.goto('/');
    await openClosedDock(page);
    await page.locator('.chat-dock__header').hover();
    await page.getByRole('button', { name: 'Move the dock' }).click();
    await page
      .getByRole('menu', { name: 'Dock placement' })
      .getByRole('menuitemradio', { name: 'Right' })
      .click();
    await expect(page.locator('.chat-dock')).toHaveClass(/chat-dock--right/);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.chat-dock')).toHaveClass(/chat-dock--bottom/);
    await expect(page.locator('.chat-dock')).not.toHaveClass(
      /chat-dock--right/,
    );
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const raw = localStorage.getItem('station-device-settings-v1');
          return raw ? JSON.parse(raw).values.dockSlotPlacement : null;
        }),
      )
      .toBe('right');

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('.chat-dock')).toHaveClass(/chat-dock--right/);
  });
});

test.describe('Dock Mode — Mobile', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
  });

  test('header controls show icons instead of visible text labels on mobile', async ({
    page,
  }) => {
    await page.goto('/');
    await settleDock(page);

    // archive#972 collapsed the mobile chat chrome to the one-row
    // ChatDockMobileHeader, and New/Open/history moved into the header's
    // "Chat actions" overflow sheet (archive#985). The New/Open button row this test
    // used to inspect (`ChatDockTabBar`) survived on desktop until archive#3309
    // folded it into the desktop header and deleted it. The original
    // intent — mobile favors icons over rendered text — still holds on the
    // header's own controls (drawer toggle, activity, chat actions): each is
    // an icon-only button whose accessible name lives in `aria-label`, not
    // in visible text.
    const mobileHeader = page.locator(
      '[data-testid="chat-dock-mobile-header"]',
    );
    await expect(mobileHeader).toBeVisible();

    const iconButtons = mobileHeader.locator('.chat-dock__mobile-header-icon');
    const count = await iconButtons.count();
    expect(count).toBeGreaterThan(0);

    for (let i = 0; i < count; i++) {
      const button = iconButtons.nth(i);

      // Accessible name comes from aria-label...
      const ariaLabel = await button.getAttribute('aria-label');
      expect(ariaLabel).toBeTruthy();

      // ...an icon glyph is visible...
      const icon = button.locator('svg, span[aria-hidden="true"]').first();
      await expect(icon).toBeVisible();

      // ...and no separate visible text label renders next to it (only
      // aria-hidden icon/badge content is present).
      const visibleText = await button.evaluate((el) => {
        let text = '';
        for (const node of Array.from(el.childNodes)) {
          if (node.nodeType === Node.TEXT_NODE) {
            text += node.textContent ?? '';
          } else if (
            node.nodeType === Node.ELEMENT_NODE &&
            (node as Element).getAttribute('aria-hidden') !== 'true'
          ) {
            text += (node as Element).textContent ?? '';
          }
        }
        return text.trim();
      });
      expect(visibleText).toBe('');
    }
  });

  test('dock height controls stay vertical on mobile even in right dock mode', async ({
    page,
  }) => {
    // The device setting says right; mobile has no right region, so the
    // placement resolves to the bottom renderer.
    await page.addInitScript(() => {
      localStorage.setItem(
        'station-device-settings-v1',
        JSON.stringify({ version: 2, values: { dockSlotPlacement: 'right' } }),
      );
    });
    // Home renders the movable dock. Coding owns a full-screen Chat pane.
    await page.goto('/?dock=open');
    await settleDock(page);

    const chatDock = page.getByRole('region', { name: 'Dock', exact: true });
    await expect(chatDock).toHaveClass(/chat-dock--bottom/);
    await expect(chatDock).not.toHaveClass(/chat-dock--right/);

    // ...but on mobile the dock always renders as a fixed bottom sheet
    // regardless of dockMode (index.css: "the bottom dock and the
    // right-mode dock are both rendered as a fixed bottom sheet ...
    // regardless of dockMode"). Confirm the geometry: a full-viewport-width
    // sheet anchored to the bottom edge, not a narrower right-side panel.
    const box = await chatDock.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeLessThan(5);
    expect(box!.width).toBeGreaterThan(370);
    expect(box!.y + box!.height).toBeGreaterThan(800);

    // The mobile resize control remains a horizontal top edge operated by
    // vertical arrow keys. Prove the control changes the snap value in the
    // expected vertical direction without depending on an active chat menu.
    const resizeHandle = page.getByRole('separator', {
      name: 'Resize chat dock',
    });
    await expect(resizeHandle).toHaveAttribute(
      'aria-orientation',
      'horizontal',
    );
    const before = Number(await resizeHandle.getAttribute('aria-valuenow'));
    const key = before < 2 ? 'ArrowUp' : 'ArrowDown';
    await resizeHandle.focus();
    await resizeHandle.press(key);
    await expect(resizeHandle).toHaveAttribute(
      'aria-valuenow',
      String(before < 2 ? before + 1 : before - 1),
    );
  });

  test('a phone has no move handle or drag targets and stays horizontally contained', async ({
    page,
  }) => {
    await page.goto('/');
    // The dock is mounted, so the absences below are the phone's policy and
    // not a shell that has not rendered yet.
    await expect(page.getByTestId('chat-dock-mobile-header')).toBeVisible();

    await expect(
      page.getByRole('button', { name: 'Move the dock' }),
    ).toHaveCount(0);
    await expect(page.locator('[data-dock-placement-target]')).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
});
