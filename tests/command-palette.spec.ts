import { expect, type Page, test } from '@playwright/test';
import { test as auditedTest } from './helpers/fixture-audit';
import {
  LOCAL_UI_ACCESS_READINESS_TIMEOUT_MS,
  waitForLocalUiAccessReadiness,
} from './helpers/local-ui-access-readiness';

import {
  enableChatWorkspacePreview,
  fulfillStationShellRead,
  mockShellRecoveryStatus,
} from './helpers/station-shell-fixtures';

auditedTest.describe('Command palette real shell qualification', () => {
  auditedTest.setTimeout(LOCAL_UI_ACCESS_READINESS_TIMEOUT_MS + 30_000);

  for (const [choice, destination] of [
    ['Settings link', '/settings?view=appearance'],
    ['Settings link then reload', '/settings?view=appearance'],
    ['Settings link when Back is refused', '/settings?view=appearance'],
    ['left panel', '/customize'],
    ['command palette', '/automations'],
  ] as const) {
    auditedTest(
      `navigation after dialog close via ${choice}`,
      async ({ page }) => {
        const start = '/settings?view=keyboard-shortcuts';
        await page.goto(start);
        await waitForLocalUiAccessReadiness(page);
        await expect(
          page.getByText('Open command palette', { exact: true }),
        ).toBeVisible();
        await page.keyboard.press('ControlOrMeta+/');
        const close = page.getByRole('button', {
          name: 'Close keyboard shortcuts',
        });
        await expect(close).toBeVisible();

        // Hold only the cleanup Back. Chromium still owns every traversal and popstate.
        const back = await page.evaluateHandle(() => {
          const original = history.back.bind(history);
          let pending = false;
          history.back = () => {
            history.back = original;
            pending = true;
          };
          return {
            pending: () => pending,
            release: () =>
              new Promise<void>((resolve) => {
                const settled = (event: PopStateEvent) => {
                  if (
                    !event.isTrusted ||
                    history.state?.__stationDialog ||
                    history.state?.__stationDialogClosed
                  )
                    return;
                  window.removeEventListener('popstate', settled);
                  resolve();
                };
                window.addEventListener('popstate', settled);
                original();
              }),
          };
        });
        await close.click();
        await expect(close).toBeHidden();
        expect(await back.evaluate((step) => step.pending())).toBe(true);

        if (choice.startsWith('Settings link')) {
          await page
            .getByRole('link', { name: 'Appearance', exact: true })
            .click();
        } else if (choice === 'left panel') {
          await page
            .getByRole('navigation', { name: 'Primary navigation' })
            .getByRole('button', { name: /^Customize(?:, needs attention)?$/ })
            .click();
        } else {
          await page.keyboard.press('ControlOrMeta+k');
          const palette = page.getByRole('dialog', { name: 'Command palette' });
          await palette
            .getByRole('combobox', { name: /Search commands/ })
            .fill('Automations');
          await palette.getByRole('option', { name: /^Automations/ }).click();
        }
        if (choice === 'Settings link then reload') {
          await expect(page).toHaveURL(destination);
          await page.reload();
          await waitForLocalUiAccessReadiness(page);
        } else if (choice !== 'Settings link when Back is refused') {
          await back.evaluate((step) => step.release());
        }
        await expect(page).toHaveURL(destination);
        await page.goBack();
        await expect(page).toHaveURL(start);
        await expect(close).toBeHidden();
        await page.goForward();
        await expect(page).toHaveURL(destination);
      },
    );
  }

  auditedTest(
    'ordinary registered shortcut opens and Escape restores focus',
    async ({ page }) => {
      await page.goto('/settings?view=keyboard-shortcuts');
      await waitForLocalUiAccessReadiness(page);
      await expect(
        page.getByText('Open command palette', { exact: true }),
      ).toBeVisible();

      const trigger = page.getByRole('searchbox', {
        name: 'Search keyboard shortcuts',
      });
      await trigger.focus();
      await expect(trigger).toBeFocused();
      await page.keyboard.press('ControlOrMeta+k');

      const dialog = page.getByRole('dialog', { name: 'Command palette' });
      await expect(dialog).toBeVisible();
      const input = dialog.getByRole('combobox', { name: 'Search commands' });
      await expect(input).toBeFocused();
      await expect(dialog.getByRole('option', { name: /^Home/ })).toBeVisible();
      await expect(
        dialog.getByRole('option', { name: /^Agents/ }),
      ).toBeVisible();
      await input.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(/\/settings\?view=keyboard-shortcuts$/);
    },
  );
});

function json(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

// Minimal boot mocking so the app shell renders (ChatDock + CommandPalette are
// global). Mirrors the seed approach used by tests/project-lifecycle.spec.ts.
// Open the palette via its real registered ⌘K shortcut. A genuine
// `keyboard.press('Meta+k')` is swallowed by Chromium's native Cmd+K binding on
// macOS before our handler can act on it, so we dispatch the same keydown the
// global KeyboardShortcutsContext listens for on `window`.
async function openPalette(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  // Retry the dispatch until the palette mounts — the global shortcut is only
  // registered once the app shell has rendered.
  await expect(async () => {
    await page.evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
}

/**
 * archive#3313: the Developer surfaces (Developer, Monitoring) advertise in
 * the sidebar and palette only while this DEVICE has developer tools enabled
 * — `developerToolsEnabled`, a device setting stored in the one
 * device-settings envelope. Seeded here so Monitoring stays the palette's
 * subject AND the gate itself gets end-to-end coverage in both directions
 * (see the "hides Monitoring" test below).
 */
async function seedDeveloperTools(page: Page) {
  await page.addInitScript(() => {
    const key = 'station-device-settings-v1';
    const raw = localStorage.getItem(key);
    const envelope = raw
      ? (JSON.parse(raw) as {
          version: number;
          values: Record<string, unknown>;
        })
      : { version: 2, values: {} };
    envelope.values = { ...envelope.values, developerToolsEnabled: true };
    localStorage.setItem(key, JSON.stringify(envelope));
  });
}

async function seedRoutes(page: Page) {
  await page.route('**/config/app', async (route) => {
    await route.fulfill(
      json({
        success: true,
        data: { apiBase: '', defaultModel: 'codex-mini' },
      }),
    );
  });

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (path === '/api/attention' && (await fulfillStationShellRead(route)))
      return;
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
        }),
      );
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
    if (path === '/api/projects') {
      await route.fulfill(
        json({
          success: true,
          data: [
            {
              id: 'p-demo',
              slug: 'demo',
              name: 'Demo Project',
              type: 'coding',
            },
          ],
        }),
      );
      return;
    }
    if (path === '/api/projects/demo/layouts') {
      await route.fulfill(
        json({
          success: true,
          data: [{ id: 'l1', slug: 'coding', name: 'Coding', type: 'coding' }],
        }),
      );
      return;
    }
    if (path === '/api/agents') {
      await route.fulfill(
        json({
          success: true,
          data: [
            { slug: 'helper-bot', name: 'Helper Bot' },
            { slug: 'coder', name: 'Coder Agent' },
          ],
        }),
      );
      return;
    }
    if (path === '/api/system/skills') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    await route.fulfill(json({ success: true, data: [] }));
  });
  await mockShellRecoveryStatus(page);
}

test.describe('Command palette', () => {
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
  });

  test('⌘K opens the palette, typing filters, Enter navigates', async ({
    page,
  }) => {
    await seedDeveloperTools(page);
    await enableChatWorkspacePreview(page);
    await page.goto('/');

    // Palette is not mounted until opened.
    await expect(
      page.getByRole('dialog', { name: 'Command palette' }),
    ).toHaveCount(0);

    // Open via the global ⌘K shortcut.
    await openPalette(page);

    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await expect(dialog).toBeVisible();

    const input = page.getByRole('combobox', { name: 'Search commands' });
    await expect(input).toBeVisible();

    // The empty palette is Go to and the common Actions; the rest of the
    // index, Monitoring among it, appears as you type.
    await expect(page.getByRole('option', { name: /^Home/ })).toBeVisible();
    await expect(page.getByRole('option', { name: /Monitoring/ })).toHaveCount(
      0,
    );

    // Typing filters to the Monitoring nav command.
    await input.fill('monitoring');
    await expect(
      page.getByRole('option', { name: /Monitoring/ }),
    ).toBeVisible();
    await expect(page.getByRole('option', { name: /^Agents/ })).toHaveCount(0);
    await expect(
      dialog.getByRole('option', { name: /^Ask Station/ }),
    ).toHaveCount(0);

    // Enter runs the highlighted command → navigates.
    await input.press('Enter');
    await expect(page).toHaveURL(/\/developer\/telemetry$/);
    await expect(
      page.getByRole('dialog', { name: 'Command palette' }),
    ).toHaveCount(0);
  });

  test('hides Monitoring until this device enables developer tools', async ({
    page,
  }) => {
    // The other direction of the same gate. Without it, seeding the setting
    // above would make the gating itself invisible: a registry that ignored
    // `previewFlag` entirely would pass every other assertion here.
    await page.goto('/');
    await openPalette(page);

    const input = page.getByRole('combobox', { name: 'Search commands' });

    // Establish the palette is answering queries at all BEFORE asserting an
    // absence — otherwise a palette that resolved nothing would read as a
    // working gate.
    await input.fill('settings');
    await expect(
      page.getByRole('option', { name: /^Settings/ }).first(),
    ).toBeVisible();

    await input.fill('monitoring');
    await expect(page.getByRole('option', { name: /Monitoring/ })).toHaveCount(
      0,
    );
  });

  test('Esc closes the palette after finding an agent', async ({ page }) => {
    await page.goto('/');

    await openPalette(page);
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const input = palette.getByRole('combobox', {
      name: 'Search commands, projects and chats',
      exact: true,
    });
    await expect(input).toBeFocused();

    await input.fill('helper');
    await expect(input).toHaveValue('helper');
    await expect(
      page.getByRole('option', { name: /Helper Bot/ }),
    ).toBeVisible();

    await input.press('Escape');
    await expect(
      page.getByRole('dialog', { name: 'Command palette' }),
    ).toHaveCount(0);
  });

  test('persists a literal-match preference across reload and resets it locally', async ({
    page,
  }) => {
    await page.goto('/');
    const openSearch = page
      .getByRole('banner')
      .getByRole('button', { name: 'Search or run a command' });
    await openSearch.click();
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const input = palette.getByRole('combobox', {
      name: 'Search commands, projects and chats',
      exact: true,
    });
    await expect(input).toBeFocused();

    // Record the longer of two literal prefix matches. A small history boost
    // may reorder this tier, but it cannot escape it into a fuzzy result.
    await input.fill('automations');
    await page.getByRole('option', { name: /^Automations/ }).click();
    await expect(page).toHaveURL(/\/automations$/);

    const deferredOverlays = (url: URL) =>
      /\/DeferredAppOverlays(?:-[\w-]+\.js|\.tsx)$/.test(url.pathname);
    let allowOverlays!: () => void;
    const releaseOverlays = new Promise<void>((resolve) => {
      allowOverlays = resolve;
    });
    const overlayRequest = page.waitForRequest((request) =>
      deferredOverlays(new URL(request.url())),
    );
    await page.route(deferredOverlays, async (route) => {
      await releaseOverlays;
      await route.continue();
    });
    try {
      await Promise.all([
        page.reload({ waitUntil: 'domcontentloaded' }),
        overlayRequest,
      ]);
      await expect(
        page.getByRole('heading', { name: 'Automations', exact: true }),
      ).toBeVisible();
      await openSearch.click();
      await expect(input).toBeFocused();
    } finally {
      allowOverlays();
    }
    await input.pressSequentially('a');
    await expect(input).toHaveValue('a');
    const preferredOrder = await palette
      .getByRole('option')
      .evaluateAll((options) =>
        options
          .map((option) => option.textContent ?? '')
          .filter(
            (text) =>
              text.startsWith('Agents') || text.startsWith('Automations'),
          ),
      );
    const at = (texts: string[], prefix: string) =>
      texts.findIndex((text) => text.startsWith(prefix));
    // Both rows are there, so the ordering below compares two real positions
    // and not a missing row's -1.
    expect(at(preferredOrder, 'Automations')).toBeGreaterThanOrEqual(0);
    expect(at(preferredOrder, 'Agents')).toBeGreaterThanOrEqual(0);
    expect(at(preferredOrder, 'Automations')).toBeLessThan(
      at(preferredOrder, 'Agents'),
    );

    await input.press('ControlOrMeta+a');
    await input.pressSequentially('reset command history');
    await page.getByRole('option', { name: /Reset command history/ }).click();
    await expect(
      page.getByRole('dialog', { name: 'Command palette' }).getByRole('status'),
    ).toContainText('Command history reset on this device.');

    await input.press('ControlOrMeta+a');
    await input.pressSequentially('a');
    await expect(input).toHaveValue('a');
    const resetOrder = await palette
      .getByRole('option')
      .evaluateAll((options) =>
        options
          .map((option) => option.textContent ?? '')
          .filter(
            (text) =>
              text.startsWith('Agents') || text.startsWith('Automations'),
          ),
      );
    expect(at(resetOrder, 'Agents')).toBeGreaterThanOrEqual(0);
    expect(at(resetOrder, 'Automations')).toBeGreaterThanOrEqual(0);
    expect(at(resetOrder, 'Agents')).toBeLessThan(
      at(resetOrder, 'Automations'),
    );
  });
});

/**
 * #4694: the toolbar's visible entry. Before it the palette opened only from
 * its keyboard shortcut, so a touch device could not reach it at all.
 */
async function expectGuidedEmptyState(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  await expect(dialog).toBeVisible();
  const sections = dialog.locator('.command-palette__group-label');
  await expect(sections.nth(0)).toHaveText('Go to');
  await expect(dialog.getByText('Actions', { exact: true })).toBeVisible();
}

test.describe('Command palette entry — touch', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
  });

  test('tapping the toolbar entry opens the palette and Esc returns to it', async ({
    page,
  }) => {
    await page.goto('/');
    const entry = page
      .getByRole('banner')
      .getByRole('button', { name: 'Search or run a command' });
    await entry.tap();
    await expectGuidedEmptyState(page);

    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('dialog', { name: 'Command palette' }),
    ).toHaveCount(0);
    await expect(entry).toBeFocused();
  });
});

test.describe('Command palette entry — desktop', () => {
  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
  });

  test('the pill opens a guided list that the arrow keys walk in drawn order', async ({
    page,
  }) => {
    await page.goto('/');
    const entry = page
      .getByRole('banner')
      .getByRole('button', { name: 'Search or run a command' });
    await expect(entry).toContainText(/⌘K|Ctrl\+K/);
    await entry.click();
    await expectGuidedEmptyState(page);

    const input = page.getByRole('combobox', { name: 'Search commands' });
    const active = () =>
      input.evaluate(
        (node) =>
          document.getElementById(
            node.getAttribute('aria-activedescendant') ?? '',
          )?.textContent ?? '',
      );
    const options = page.getByRole('option');
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    const first = await active();
    await input.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    expect(await active()).not.toBe(first);

    await expect(
      page.getByRole('list', { name: 'Palette keys' }),
    ).toContainText('Open beside');

    await input.press('Escape');
    await expect(
      page.getByRole('dialog', { name: 'Command palette' }),
    ).toHaveCount(0);
    await expect(entry).toBeFocused();
  });

  test('a row with a chord is as tall as a row without one', async ({
    page,
  }) => {
    await page.goto('/');
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Search or run a command' })
      .click();
    await expectGuidedEmptyState(page);

    const heightOf = async (name: RegExp) => {
      const row = page.getByRole('option', { name }).first();
      await expect(row).toBeVisible();
      const box = await row.boundingBox();
      return box?.height ?? 0;
    };
    const plain = await heightOf(/^Home/);
    expect(plain).toBeGreaterThan(0);
    // Settings, New chat and New project each carry a chord.
    for (const name of [/^Settings/, /^New chat/, /^New project/]) {
      await expect(
        page.getByRole('option', { name }).first().locator('kbd'),
      ).toHaveCount(1);
      expect(await heightOf(name)).toBe(plain);
    }
  });
});
