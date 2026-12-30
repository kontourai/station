import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import { expect } from '@playwright/test';
import { ensureChatDockOpen } from './helpers/agents-journey';
import { createAuthenticatedE2ERequest } from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { expectProviderTouchArea } from './helpers/lane-q-capture';
import { openHeaderSettings } from './helpers/orchestration';
import { checkPhoneTextSize } from './helpers/phone-settings';
import { FIRST_RENDER_TIMEOUT_MS } from './helpers/region-placement';
import {
  stageStoredInstruction,
  waitForSavedProvenance,
} from './helpers/stored-station-instruction';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';
import { pairBrowser } from './live/helpers/station-instance.mjs';

async function goToSettings(page: import('@playwright/test').Page) {
  await page.goto('/');
  // archive#1009 targeted the gear's accessible name directly. #1552 D1 moved
  // that command into the account control's menu, and no Settings gear is
  // left in the header or the sidebar footer — so the route, not the control,
  // is what this asks for.
  await openHeaderSettings(page);
  await expect(page).toHaveURL(/\/settings(?:\?|$)/);
  await expect(
    page.getByRole('heading', { name: 'Settings', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('searchbox', { name: 'Filter settings' }),
  ).toBeVisible();
}

/**
 * Navigate to "Agent runs", where Default Model, Default Region, Default Agent
 * Instructions, and Template Variables live. They used to sit behind a closed
 * <details> disclosure that had to be opened first; they now render directly
 * under the section intro, so navigating is the whole step.
 */
async function openAgentDefaults(page: import('@playwright/test').Page) {
  // #2182: the section was "Agent defaults", then "Defaults" when it was
  // promoted to its own top-level scope, and is now "Agent runs" — a name for
  // the thing the values apply to rather than for the precedence rule. The
  // leaf DOM id follows the section id (`section-<id>`), so it moved too.
  await page.getByRole('link', { name: 'General', exact: true }).click();
  await page.locator('#section-agent-runs .agent-defaults__panel').waitFor();
}

/**
 * Triggers Save, awaits the exact PUT /config/app (bounded, exact method
 * and pathname), asserts it succeeded, then performs an explicit causal
 * readback: a fresh GET issued only AFTER the PUT resolved (not a
 * pre-registered waiter that could capture unrelated or stale traffic) and
 * asserts the server persisted `expectedSystemPrompt`. Finally waits for
 * query/UI reconciliation so persistence is proven, not an optimistic clear.
 */
async function saveSettingsAndVerifyPersistence(
  page: import('@playwright/test').Page,
  expectedSystemPrompt: string,
  expectedLogLevel?: string,
): Promise<void> {
  // The live Station can spend up to 30 seconds settling the split save.
  const settingsSaveDeadlineMs = 30_000;
  const putResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      new URL(response.url()).pathname === '/config/app',
    { timeout: settingsSaveDeadlineMs },
  );
  const logLevelPut = expectedLogLevel
    ? page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          new URL(response.url()).pathname === '/config/app/log-level',
        { timeout: settingsSaveDeadlineMs },
      )
    : undefined;
  await page.locator('.settings__save-pill-btn').first().click();
  const saved = await putResponse;
  expect(saved.ok()).toBe(true);
  if (logLevelPut) expect((await logLevelPut).ok()).toBe(true);
  // Causal readback: a fresh GET after the PUT resolved — it cannot match
  // unrelated/stale traffic the way a pre-registered GET waiter could.
  const readback = await page.request.get(
    new URL('/config/app', page.url()).toString(),
  );
  expect(readback.ok()).toBe(true);
  const persisted = (await readback.json()) as {
    data?: { systemPrompt?: string };
  };
  expect(persisted.data?.systemPrompt).toBe(expectedSystemPrompt);
  if (expectedLogLevel) {
    const logLevel = await page.request.get(
      new URL('/config/app/log-level', page.url()).toString(),
    );
    expect(logLevel.ok()).toBe(true);
    expect((await logLevel.json()).value).toBe(expectedLogLevel);
  }
  // Wait for the ['config'] invalidate refetch to clear the dirty pill —
  // query/UI reconciliation, not an optimistic clear.
  await expect(
    page.getByText('Unsaved changes', { exact: true }),
  ).not.toBeVisible({ timeout: 10_000 });
}

test.describe('Settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/system/status', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: true,
            configured: [
              {
                id: 'settings-test-runtime',
                type: 'codex',
                enabled: true,
                capabilities: ['llm'],
              },
            ],
            detected: { ollama: false, bedrock: false },
          },
          capabilities: {
            chat: {
              ready: true,
              source: 'settings-test-runtime',
            },
          },
        }),
      }),
    );
    await goToSettings(page);
  });

  test.describe('mobile Customize', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('the Customize landing lists its items at a thumb-sized target', async ({
      page,
    }) => {
      // Chromium can report 43.99998 for a 44px CSS border box.
      const cssSubpixelEpsilon = 0.001;
      const touchFloor = 44;
      await page.getByRole('button', { name: 'Toggle menu' }).click();
      await page
        .getByRole('button', { name: /^Customize(?:, needs attention)?$/ })
        .click();
      await expect(page).toHaveURL(/\/customize$/);
      // On a phone the left list is hidden; the landing's list is the way in.
      await expect(
        page.getByRole('navigation', { name: 'Customize' }),
      ).toBeHidden();
      const chooser = page.locator('.customize-landing');
      for (const label of [
        'Agents',
        'Skills',
        'Engines',
        'Providers',
        'Tools',
        'Knowledge',
      ]) {
        const entry = chooser.getByRole('link', {
          name: new RegExp(`^${label}\\b`),
        });
        await expect(entry).toBeVisible();
        await entry.evaluate((element) => {
          element.scrollIntoView({ block: 'center', inline: 'nearest' });
        });
        expect(
          await entry.evaluate((element) =>
            Number.parseFloat(getComputedStyle(element).minHeight),
          ),
          `${label} CSS touch floor`,
        ).toBeGreaterThanOrEqual(touchFloor);
        await expect
          .poll(
            async () => {
              const box = await entry.boundingBox();
              return box ? Math.min(box.width, box.height) : 0;
            },
            { message: `${label} rendered touch target` },
          )
          .toBeGreaterThanOrEqual(touchFloor - cssSubpixelEpsilon);
        await expect
          .poll(
            () =>
              entry.evaluate((element) => {
                const rect = element.getBoundingClientRect();
                const x = rect.left + rect.width / 2;
                return [rect.top + 1, rect.bottom - 1].every((y) =>
                  element.contains(document.elementFromPoint(x, y)),
                );
              }),
            { message: `${label} hit area` },
          )
          .toBe(true);
      }
      const elsewhere = chooser.getByRole('region', {
        name: 'Elsewhere Set up outside Customize',
        exact: true,
      });
      const apps = chooser.getByRole('link', { name: 'Apps', exact: true });
      await expect(apps).toHaveCount(1);
      await expect(
        elsewhere.getByRole('link', { name: 'Apps', exact: true }),
      ).toHaveAttribute('href', '/apps');
      for (const gone of ['Registry', 'Developer', 'Plugins', 'Connections']) {
        await expect(
          chooser.getByRole('link', { name: new RegExp(`^${gone}`) }),
        ).toHaveCount(0);
      }
    });
  });

  test('desktop Settings has one rail of topics that stay within Settings', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    await expect(nav).toBeVisible();
    expect(
      await nav.evaluate((element) => getComputedStyle(element).flexDirection),
    ).toBe('column');
    expect(
      await nav.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await expect(nav.getByRole('link')).toHaveCount(12);
    await expect(
      nav.getByRole('link', { name: 'Permissions and safety', exact: true }),
    ).toHaveAttribute('href', '/settings?view=permissions');
    for (const link of await nav.getByRole('link').all()) {
      await expect(link).toHaveAttribute('href', /\/settings\?view=/);
      const box = (await link.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
  });

  test('Customize opens an item and Settings remains easy to return to', async ({
    page,
  }) => {
    await page
      .getByRole('button', { name: /^Customize(?:, needs attention)?$/ })
      .click();
    await page
      .getByRole('navigation', { name: 'Customize' })
      .getByRole('link', { name: /^Tools\b/ })
      .click();
    await expect(page).toHaveURL(/\/customize\/tools$/);
    // The list holds Overview and exactly its six items: Apps is not one.
    const customizeList = page.getByRole('navigation', { name: 'Customize' });
    await expect(customizeList.getByRole('link')).toHaveCount(7);
    for (const label of [
      'Overview',
      'Agents',
      'Skills',
      'Engines',
      'Providers',
      'Tools',
      'Knowledge',
    ]) {
      await expect(
        customizeList.getByRole('link', { name: new RegExp(`^${label}\\b`) }),
      ).toHaveCount(1);
    }
    await expect(
      customizeList.getByRole('link', { name: /^Apps\b/ }),
    ).toHaveCount(0);
    // The way back is the sidebar footer's account menu, which stays on
    // screen beside the Customize page.
    await page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('button', { name: /^Profile and settings:/ })
      .click();
    await page.getByRole('menuitem', { name: 'Open settings' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.locator('#section-agent-runs')).toBeVisible();
  });

  test('Apps keeps Settings easy to return to, outside Customize', async ({
    page,
  }) => {
    await page.goto('/apps');
    await expect(page).toHaveURL(/\/apps$/);
    await expect(
      page.getByRole('heading', { name: 'Apps', exact: true }),
    ).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });
    // Apps is not a Customize item, so no Customize list stands beside it.
    await expect(
      page.getByRole('navigation', { name: 'Customize' }),
    ).toHaveCount(0);
    // The way back is the sidebar footer's account menu, which stays on
    // screen beside Apps.
    await page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('button', { name: /^Profile and settings:/ })
      .click();
    await page.getByRole('menuitem', { name: 'Open settings' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.locator('#section-agent-runs')).toBeVisible();
  });

  test('page load shows General instead of every setting', async ({ page }) => {
    await expect(
      page.getByRole('heading', { name: 'Agent runs', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Your account', exact: true }),
    ).toBeVisible();
    const permissions = page.getByRole('heading', {
      name: 'Permissions and safety',
      exact: true,
    });
    await expect(permissions).toHaveCount(0);
    await expect(page.locator('#section-system')).toHaveCount(0);
    await expect(page.locator('#section-appearance')).toHaveCount(0);
    await page
      .getByRole('link', { name: 'Permissions and safety', exact: true })
      .click();
    await expect(page).toHaveURL(/\/settings\?view=permissions$/);
    await expect(permissions).toBeVisible();
  });

  test('topic navigation keeps persistence scopes visible beside the controls', async ({
    page,
  }) => {
    const controlScope = page
      .getByRole('region', { name: 'Control settings', exact: true })
      .getByTitle('Saved on the connected Station.', { exact: true });
    await expect(controlScope).toBeVisible();
    await expect(controlScope).toHaveText('Station');

    await page.getByRole('link', { name: 'Appearance', exact: true }).click();
    const deviceScope = page
      .locator('[data-catalog-id="terminal-screen-reader"]')
      .getByTitle('Saved only on this device.', { exact: true });
    await expect(deviceScope).toBeVisible();
    await expect(deviceScope).toHaveText('This device');

    await page
      .getByRole('link', { name: 'Your knowledge', exact: true })
      .click();
    const knowledgeScope = page
      .getByRole('region', { name: 'Knowledge settings', exact: true })
      .getByTitle('Saved on the connected Station.', { exact: true });
    await expect(knowledgeScope).toBeVisible();
    await expect(knowledgeScope).toHaveText('Station');
    await expect(page.getByLabel('Where settings are saved')).toHaveCount(0);
  });

  test('section query survives reload and browser history', async ({
    page,
  }) => {
    await page.getByRole('link', { name: 'Advanced', exact: true }).click();
    await expect(page).toHaveURL(/[?&]view=advanced/);
    await expect(page.locator('#section-system')).toBeInViewport();
    await page.reload();
    await expect(
      page.getByRole('navigation', { name: 'Settings sections', exact: true }),
    ).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });
    await expect(page.locator('#section-system')).toBeInViewport();

    await page.getByRole('link', { name: 'General', exact: true }).click();
    await expect(page).toHaveURL(/[?&]view=general/);
    await page.goBack();
    await expect(page).toHaveURL(/[?&]view=advanced/);
    await expect(page.locator('#section-system')).toBeInViewport();
  });

  test('invalid view query falls back without losing other query state', async ({
    page,
  }) => {
    await page.goto('/settings?keep=1&view=unknown');
    await page
      .getByRole('navigation', { name: 'Settings sections', exact: true })
      .waitFor();
    await expect(page).toHaveURL('/settings?keep=1');
    await expect(
      page.getByRole('link', { name: 'General', exact: true }),
    ).toHaveAttribute('aria-current', 'location');
    await expect(
      page.getByRole('heading', { name: 'Agent runs', exact: true }),
    ).toBeVisible();
  });

  for (const width of [320, 390]) {
    test(`keeps the phone frame visible while Settings content scrolls (${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/settings?view=advanced');
      await expect(page.locator('#section-system')).toBeInViewport({
        timeout: 20_000,
      });
      const frame = page.locator('.app__main');
      const content = page.locator('.content-view');
      await expect
        .poll(() => frame.evaluate((element) => element.scrollTop))
        .toBe(0);
      await expect
        .poll(() =>
          frame.evaluate((element) => element.getBoundingClientRect().bottom),
        )
        .toBeLessThanOrEqual(844.1);
      await expect(page.locator('.app-toolbar')).toBeInViewport();
      await expect
        .poll(() =>
          content.evaluate(
            (element) => element.scrollHeight - element.clientHeight,
          ),
        )
        .toBeGreaterThan(0);
      const before = await content.evaluate((element) => element.scrollTop);
      await content.hover();
      await page.mouse.wheel(0, 350);
      await expect
        .poll(() => content.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(before);
      await expect
        .poll(() => frame.evaluate((element) => element.scrollTop))
        .toBe(0);
      await expect(page.locator('.app-toolbar')).toBeInViewport();
    });
  }

  test('legacy section deep links remain supported', async ({ page }) => {
    await page.goto('/settings?section=knowledge');
    await page
      .getByRole('navigation', { name: 'Settings sections', exact: true })
      .waitFor();
    await expect(page.locator('#section-knowledge')).toBeInViewport();
  });

  test('Permissions summary keeps the lower edge of each phone action usable', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/settings?view=permissions');
    const facts = page.getByLabel('At a glance', { exact: true });
    const safety = page.getByLabel('Safety status', { exact: true });
    await expect(safety).toBeVisible();
    await expect(page.locator('.station-startup-frame')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await safety.scrollIntoViewIfNeeded();

    for (const control of [
      facts.getByRole('link', { name: 'Devices with access' }),
      facts.getByRole('button', { name: 'Managed limit' }),
      safety.getByRole('button', { name: 'More about Autopilot' }),
    ]) {
      await expect(control).toBeInViewport();
      // Include the tip's expanded touch area outside its visible icon.
      const reachable = await control.evaluate((element, floor) => {
        const { left, width, top, height } = element.getBoundingClientRect();
        const bottom = top + (height + Math.max(height, floor)) / 2 - 2;
        return [6, width / 2, width - 6].every((offset) =>
          element.contains(document.elementFromPoint(left + offset, bottom)),
        );
      }, MIN_TOUCH_TARGET_PX);
      expect(reachable, String(control)).toBe(true);
    }
  });

  test('Permissions cards and their contents stay visibly apart', async ({
    page,
  }) => {
    const panel = page.locator('#section-permissions');
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto('/settings?view=permissions');
      for (const name of [
        'Exceptions',
        'Always-allowed rules',
        'Guard rails and safety',
      ])
        await expect(panel.getByRole('heading', { name })).toBeVisible();
      await expect(panel.getByText('Default modes apply.')).toBeVisible();

      const gaps = await panel.evaluate((element) =>
        Array.from(element.querySelectorAll('.page-section__body')).flatMap(
          (body) => {
            const boxes = Array.from(body.children)
              .map((child) => child.getBoundingClientRect())
              .filter(({ height }) => height > 0);
            return boxes
              .slice(1)
              .map((box, index) => Math.round(box.top - boxes[index].bottom));
          },
        ),
      );
      // The two outer cards, the three setting cards and what each contains.
      expect(gaps.length).toBeGreaterThanOrEqual(8);
      expect(Math.min(...gaps), `${viewport.width}px: ${gaps}`).toBeGreaterThan(
        7,
      );
    }
  });

  test('Approval guardian has a click-safe explanation', async ({ page }) => {
    await page
      .getByRole('link', { name: 'Permissions and safety', exact: true })
      .click();
    await page
      .getByRole('button', { name: 'More about Approval guardian' })
      .click();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText(
      'Review asks you when it objects; Enforce blocks the call and asks you after three blocks in a row.',
    );
    await page.keyboard.press('Escape');
    await expect(tooltip).toHaveCount(0);
  });

  // Regression: the settings form must load saved server values into its fields
  // on mount. A stale-closure in the re-sync effect previously left local
  // `config` as `{}` forever, so every field rendered blank even though the
  // server had persisted data (looked like "save doesn't persist" but was
  // really a read-back failure). This proves the round-trip against REAL
  // saved server state: write a sentinel through the supported save path
  // (with causal PUT+GET readback), reload, and assert the field loads it.
  // No route mock: beforeEach already loaded fresh defaults, and a mock
  // installed afterwards would only prove the mock is returned.
  test('loads the saved system prompt from the server into the field', async ({
    page,
  }) => {
    await openAgentDefaults(page);
    const original = await page.inputValue('#systemPrompt');
    const SENTINEL = `SENTINEL-READBACK-9c3f ${Date.now()}`;
    try {
      await page.fill('#systemPrompt', SENTINEL);
      await saveSettingsAndVerifyPersistence(page, SENTINEL);
      await page.reload();
      await page
        .getByRole('navigation', { name: 'Settings sections', exact: true })
        .waitFor({
          timeout: 10_000,
        });
      await openAgentDefaults(page);
      await expect(page.locator('#systemPrompt')).toHaveValue(SENTINEL);
    } finally {
      await openAgentDefaults(page);
      const current = await page.inputValue('#systemPrompt');
      if (current !== original) {
        await page.fill('#systemPrompt', original);
        await saveSettingsAndVerifyPersistence(page, original);
      }
    }
  });

  test('save persists changes', async ({ page }) => {
    test.setTimeout(90_000);
    await openAgentDefaults(page);
    const original = await page.inputValue('#systemPrompt');
    await page.getByRole('link', { name: 'Advanced', exact: true }).click();
    const originalLogLevel = await page.inputValue('#logLevel');
    const targetLogLevel = originalLogLevel === 'debug' ? 'trace' : 'debug';
    await page.selectOption('#logLevel', targetLogLevel);
    await openAgentDefaults(page);
    const edited = `${original} [test-edit]`;
    await page.fill('#systemPrompt', edited);
    await expect(
      page.getByText('Unsaved changes', { exact: true }),
    ).toBeVisible();
    await saveSettingsAndVerifyPersistence(page, edited, targetLogLevel);
    await page.reload();
    await page.getByRole('link', { name: 'Advanced', exact: true }).click();
    await expect(page.locator('#logLevel')).toHaveValue(targetLogLevel);
    await openAgentDefaults(page);
    // Restore the original through the same proven persistence path; the
    // causal readback inside the helper asserts the server again matches the
    // original, so restoration is verified rather than assumed.
    await page.fill('#systemPrompt', original);
    await page.getByRole('link', { name: 'Advanced', exact: true }).click();
    await page.selectOption('#logLevel', originalLogLevel);
    await openAgentDefaults(page);
    await saveSettingsAndVerifyPersistence(page, original, originalLogLevel);
  });

  test('keeps Log Level pending when only its revisioned save fails', async ({
    page,
  }) => {
    await openAgentDefaults(page);
    const original = await page.inputValue('#systemPrompt');
    const edited = `${original} [partial-save]`;
    await page.fill('#systemPrompt', edited);
    await page.getByRole('link', { name: 'Advanced', exact: true }).click();
    const originalLogLevel = await page.inputValue('#logLevel');
    const targetLogLevel = originalLogLevel === 'debug' ? 'trace' : 'debug';
    await page.selectOption('#logLevel', targetLogLevel);
    await page.route('**/config/app/log-level', (route) => {
      if (route.request().method() === 'PUT') {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: 'internal contract' }),
        });
      }
      return route.fallback();
    });
    const plainPut = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === '/config/app',
    );
    await page.locator('.settings__save-pill-btn').first().click();
    expect((await plainPut).ok()).toBe(true);
    await expect(
      page.getByText(
        /Log Level could not be saved\. Other settings were saved/,
      ),
    ).toBeVisible();
    await expect(page.locator('#logLevel')).toHaveValue(targetLogLevel);
    const readback = await page.request.get(
      new URL('/config/app', page.url()).toString(),
    );
    expect((await readback.json()).data?.systemPrompt).toBe(edited);
    await page.unroute('**/config/app/log-level');
    await page.selectOption('#logLevel', originalLogLevel);
    await openAgentDefaults(page);
    await page.fill('#systemPrompt', original);
    await saveSettingsAndVerifyPersistence(page, original);
  });

  test('discard reverts changes', async ({ page }) => {
    await openAgentDefaults(page);
    const original = await page.inputValue('#systemPrompt');
    await page.fill(
      '#systemPrompt',
      'Temporary change that should be discarded',
    );
    await expect(
      page.getByText('Unsaved changes', { exact: true }),
    ).toBeVisible();
    await page.locator('.settings__save-pill-discard').first().click();
    await expect(page.locator('#systemPrompt')).toHaveValue(original);
    await expect(
      page.getByText('Unsaved changes', { exact: true }),
    ).not.toBeVisible();
  });

  test('reset shows a confirm modal that states what it does and does not touch', async ({
    page,
  }) => {
    // The setting is stored elsewhere after this browser saved its last read,
    // so the dialog is only right if a reload reads it again.
    await waitForSavedProvenance(page);
    await stageStoredInstruction(page);
    try {
      await page.goto('/settings?view=advanced');
      await page
        .getByRole('button', { name: 'Reset Station settings' })
        .click();
      const dialog = page.getByRole('alertdialog', {
        name: 'Reset Station settings',
      });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(
        "Instructions for Station's own agents",
      );
      await expect(
        dialog.getByRole('button', { name: 'Reset', exact: true }),
      ).toBeEnabled();
      await expect(
        dialog.getByText('Settings on this device are not affected.', {
          exact: false,
        }),
      ).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).not.toBeVisible();
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
    }
  });

  test('Agent runs shows the generic region field', async ({ page }) => {
    await openAgentDefaults(page);
    await expect(
      page.getByText('Region for connections that use regional routing.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByLabel('Default Region', { exact: true }),
    ).toBeVisible();
  });

  test('template variable add and remove', async ({ page }) => {
    await openAgentDefaults(page);
    const initialCount = await page.locator('.settings__var-row').count();
    await page.getByRole('button', { name: '+ Add Variable' }).click();
    await expect(page.locator('.settings__var-row')).toHaveCount(
      initialCount + 1,
    );
    const type = page.getByRole('combobox', {
      name: `Template variable ${initialCount + 1} type`,
    });
    await type.selectOption('date');
    await expect(
      page
        .locator('.settings__var-row')
        .last()
        .getByPlaceholder('Format (optional)'),
    ).toBeVisible();
    // Remove the last one
    await page
      .getByRole('button', { name: /^Remove template variable/ })
      .last()
      .click();
    await expect(page.locator('.settings__var-row')).toHaveCount(initialCount);
    // Discard if needed
    const pill = page.getByText('Unsaved changes', { exact: true });
    if (await pill.isVisible()) {
      await page.locator('.settings__save-pill-discard').first().click();
    }
  });

  test('theme toggle switches mode', async ({ page }) => {
    const path = '/api/me/preferences';
    const request = createAuthenticatedE2ERequest(page.request);
    const url = `${resolveE2EApiBase()}${path}`;
    const before = await request.get(url);
    expect(before.status()).toBe(200);
    const { data: original } = (await before.json()) as {
      data: AccountPreferencesView;
    };
    try {
      await page.getByRole('link', { name: 'Appearance', exact: true }).click();
      const themeBtn = page.locator('.theme-toggle').first();
      await expect(themeBtn).toBeVisible();
      const root = page.locator('html');
      const nextTheme =
        (await root.getAttribute('data-theme')) === 'dark' ? 'light' : 'dark';
      const [saved] = await Promise.all([
        page.waitForResponse((response) => {
          const write = response.request();
          return (
            write.method() === 'PATCH' &&
            new URL(response.url()).pathname === path &&
            write.postDataJSON()?.theme === nextTheme
          );
        }),
        themeBtn.click(),
      ]);
      expect(saved.status()).toBe(200);
      await expect(root).toHaveAttribute('data-theme', nextTheme);
    } finally {
      const restored = await request.patch(url, {
        data: { theme: original.values.theme ?? null },
      });
      expect(restored.status()).toBe(200);
      const { data } = (await restored.json()) as {
        data: AccountPreferencesView;
      };
      expect(data.values.theme).toBe(original.values.theme);
    }
  });

  test('captures and resolves a shortcut conflict before persisting', async ({
    page,
  }) => {
    await page
      .getByRole('link', { name: 'Keyboard shortcuts', exact: true })
      .click();
    const settingsShortcut = page.getByRole('button', {
      name: 'Shortcut for Toggle settings',
    });
    await settingsShortcut.click();
    await page.keyboard.press('ControlOrMeta+K');

    const conflict = page.getByRole('dialog', {
      name: 'Shortcut already in use',
    });
    await expect(conflict).toContainText('Open command palette');
    await conflict.getByRole('button', { name: 'Cancel' }).click();

    await settingsShortcut.click();
    await page.keyboard.press('ControlOrMeta+K');
    await page
      .getByRole('dialog', { name: 'Shortcut already in use' })
      .getByRole('button', { name: 'Replace' })
      .click();

    // station#settings-revamp slice 3 (archive#1359 convergence): shortcut
    // overrides now live in the registry-driven device-settings envelope's
    // `shortcutOverrides` entry, not the retired `station.device-settings`
    // root.
    const bindings = await page.evaluate(() => {
      const envelope = JSON.parse(
        localStorage.getItem('station-device-settings-v1') ?? '{}',
      );
      return envelope.values.shortcutOverrides;
    });
    expect(bindings['app.settings']).toEqual({
      key: 'k',
      modifiers: ['cmd'],
    });
    expect(bindings['command-palette']).toBeNull();

    const row = page.getByText('Toggle settings').locator('..').locator('..');
    await row.getByRole('button', { name: 'Restore default' }).click();
  });

  test('mobile section picker stays within Settings', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const filter = page.getByRole('searchbox', { name: 'Filter settings' });
    await expect(filter).toHaveCSS('font-size', '16px');
    await filter.focus();
    await filter.fill('theme');
    await filter.blur();
    await expect(filter).toHaveCSS('font-size', '16px');
    await filter.fill('');
    await expect(
      page.getByRole('navigation', { name: 'Settings sections', exact: true }),
    ).toBeHidden();
    const picker = page.getByRole('combobox', { name: 'Settings section' });
    await expect(picker).toBeVisible();
    expect((await picker.boundingBox())!.height).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );
    await picker.selectOption({ label: 'Notifications' });
    await expect(page).toHaveURL(/view=alerts/);
    for (const control of [
      page.getByRole('combobox', { name: 'Agent notifications' }),
      page.getByRole('switch', { name: 'Needs you sound' }),
    ]) {
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
    }
    await picker.selectOption({ label: 'Keyboard shortcuts' });
    await expect(page).toHaveURL(/view=keyboard-shortcuts/);
    await expect(
      page.getByText(/Edit them from Station on a computer/i),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Shortcut for Toggle settings' }),
    ).toBeDisabled();
    await expect(picker.locator('option', { hasText: 'Agents' })).toHaveCount(
      0,
    );
    expect(
      await page.evaluate(() =>
        Math.max(
          document.documentElement.scrollWidth,
          document.body.scrollWidth,
        ),
      ),
    ).toBeLessThanOrEqual(page.viewportSize()!.width);
  });

  test('search filters sections', async ({ page }) => {
    await page.fill('.settings__search', 'theme');
    await expect(page.locator('#section-appearance')).toBeVisible();
    await expect(page.locator('#section-agent-runs')).not.toBeVisible();
    await expect(page.locator('#section-system')).not.toBeVisible();
    // Clear restores General
    await page.fill('.settings__search', '');
    await expect(page.locator('#section-agent-runs')).toBeVisible();
    await expect(page.locator('#section-system')).toHaveCount(0);
  });

  test('phone text size choices stay separate and persist after reload', async ({
    page,
  }) => {
    await checkPhoneTextSize(page);
  });

  test('accent color picker applies color', async ({ page }) => {
    await page.getByRole('link', { name: 'Appearance', exact: true }).click();
    await page
      .getByRole('button', {
        name: 'Choose accent',
        exact: true,
      })
      .click();
    await expect(page).toHaveURL(/\/appearance\?section=accent$/);
    const focusedAccent = page.locator('#appearance-accent :focus');
    await expect(focusedAccent).toBeVisible();
    await page.reload();
    await expect(focusedAccent).toBeVisible();
    const swatch = page.getByRole('button', {
      name: 'Accent color #6366f1',
      exact: true,
    });
    await swatch.click();
    const accent = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--accent-primary'),
    );
    expect(accent).toBeTruthy();
    // Reset
    await page
      .getByRole('button', { name: 'Use default', exact: true })
      .click();
    const cleared = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--accent-primary'),
    );
    expect(cleared).toBe('');
  });

  test('Cmd/Ctrl+X guard prompts before closing with unsaved changes', async ({
    page,
  }) => {
    await openAgentDefaults(page);
    await page.fill('#systemPrompt', 'Dirty edit for close-guard test');
    await expect(
      page.getByText('Unsaved changes', { exact: true }),
    ).toBeVisible();

    async function pressCloseShortcut() {
      await page
        .getByRole('heading', { name: 'Settings', exact: true })
        .click();
      await page.keyboard.press('ControlOrMeta+x');
    }

    await pressCloseShortcut();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('heading', { name: 'Unsaved Changes' }),
    ).toBeVisible();

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(
      page.getByRole('navigation', { name: 'Settings sections', exact: true }),
    ).toBeVisible();
    await expect(page.locator('#systemPrompt')).toHaveValue(
      'Dirty edit for close-guard test',
    );

    await pressCloseShortcut();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Discard' })
      .click();
    await expect(
      page.getByRole('navigation', { name: 'Settings sections', exact: true }),
    ).not.toBeVisible();
  });

  test('notification switches announce their own descriptions', async ({
    page,
    isMobile,
  }) => {
    if (isMobile) {
      await page
        .getByRole('combobox', { name: 'Settings section' })
        .selectOption({ label: 'Notifications' });
    } else {
      await page
        .getByRole('link', { name: 'Notifications', exact: true })
        .click();
    }
    const section = page.locator('#section-notifications');
    await expect(
      section.getByRole('switch', { name: 'Push notifications', exact: true }),
    ).toHaveAccessibleDescription(
      'Receive alerts from this Station in this browser.',
    );
    await expect(
      section.getByRole('switch', { name: 'Needs you sound', exact: true }),
    ).toHaveAccessibleDescription(
      'Play a sound on this device when something needs your input or fails.',
    );
  });
});

test('Save remains clickable above an open resized dock', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/settings');
  await openAgentDefaults(page);
  await ensureChatDockOpen(page);
  const prompt = page.locator('#systemPrompt');
  await prompt.fill(`${await prompt.inputValue()}\nDock occlusion check`);
  const save = page.locator('.settings__save-pill-btn');
  const dock = page.locator('.chat-dock');
  const resize = page.getByRole('separator', { name: 'Resize chat dock' });
  await expect(save).toBeVisible();
  await expect(dock).toBeVisible();
  await expect(resize).toBeVisible();
  for (const delta of [80, -40]) {
    const before = (await dock.boundingBox())!;
    const handle = (await resize.boundingBox())!;
    await page.mouse.move(
      handle.x + handle.width / 2,
      handle.y + handle.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      handle.x + handle.width / 2,
      handle.y + handle.height / 2 - delta,
      { steps: 4 },
    );
    await page.mouse.up();
    await expect
      .poll(async () => (await dock.boundingBox())?.height)
      .not.toBe(before.height);
    const saveBox = (await save.boundingBox())!;
    const dockBox = (await dock.boundingBox())!;
    expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(dockBox.y);
    expect(
      await save.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          ),
        );
      }),
    ).toBe(true);
  }
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      new URL(response.url()).pathname === '/config/app',
  );
  await save.click();
  expect((await saved).ok()).toBe(true);
  await expect(page.locator('.settings__save-pill')).toBeHidden();
});

test.describe('Settings scope and provenance', () => {
  for (const [width, theme] of [
    [390, 'light'],
    [390, 'dark'],
    [1440, 'light'],
    [1440, 'dark'],
  ] as const) {
    test(`shows personal store scope and only meaningful provenance at ${width}px in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await page.route(/\/config\/app(?:\?|$)/, async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        const envelope = await response.json();
        await route.fulfill({
          response,
          json: {
            ...envelope,
            provenance: {
              ...envelope.provenance,
              region: { source: 'env', envVar: 'AWS_REGION' },
              defaultWorkspaceIsolation: { source: 'default' },
            },
          },
        });
      });

      const [provenanceResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname === '/config/app',
        ),
        page.goto('/settings?view=agent-runs'),
      ]);
      expect(provenanceResponse.ok()).toBe(true);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const region = page.locator('#default-region');
      await expect(
        region.getByText('Set by operator: AWS_REGION', { exact: true }),
      ).toBeVisible();
      await region.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath('operator-environment.png'),
        animations: 'disabled',
      });

      const workspace = page.locator('#default-workspace-isolation');
      await expect(workspace).toBeVisible();
      await workspace.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath('built-in-default.png'),
        animations: 'disabled',
      });
      await expect.soft(workspace.locator('.provenance-badge')).toHaveCount(0);
      await workspace
        .getByRole('button', { name: /Where .* comes from/ })
        .click();
      await expect(
        page.getByText('Built-in default', { exact: true }),
      ).toBeVisible();
      await page.keyboard.press('Escape');

      await page
        .getByRole('button', { name: /Search or run a command/ })
        .click();
      const palette = page.getByRole('dialog', { name: 'Command palette' });
      await palette.getByRole('combobox').fill('your knowledge');
      const target = palette.getByRole('option', {
        name: /Settings: Your knowledge/,
      });
      await expect(target).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath('personal-store-scope.png'),
        animations: 'disabled',
      });
      await expect
        .soft(target)
        .toContainText('Managed by the Station operator.');
      const scopeDetail = target.getByText('Managed by the Station operator.', {
        exact: true,
      });
      await expect(scopeDetail).toBeVisible();
      expect(
        await scopeDetail.evaluate(
          (detail) => detail.scrollWidth - detail.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
      await target.click();
      await expect(page.locator('#personal-knowledge-store')).toBeInViewport();
    });
  }
});

test.describe('Settings discovery and preferences', () => {
  const destinations = [
    {
      query: 'local accounts',
      title: 'Accounts and sign-in',
      id: 'local-accounts',
    },
    {
      query: 'usage disclosure',
      title: 'Everything a report can hold',
      id: 'usage-disclosure',
    },
    {
      query: 'skill shortcuts',
      title: 'Skill shortcuts',
      id: 'skill-shortcuts',
    },
    {
      query: 'model picker preferences',
      title: 'Model picker preferences',
      id: 'model-picker-preferences',
    },
  ];

  test('the search box stands on the same edges as the list under it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    await goToSettings(page);
    const edges = async (box: import('@playwright/test').Locator) => {
      const { x, width } = (await box.boundingBox())!;
      return [Math.round(x), Math.round(x + width)];
    };
    expect(
      await edges(page.getByRole('searchbox', { name: 'Filter settings' })),
    ).toEqual(
      await edges(page.getByRole('link', { name: 'General', exact: true })),
    );
  });

  test('discovers the four rows through Settings search and the palette', async ({
    page,
  }, testInfo) => {
    await goToSettings(page);
    for (const destination of destinations) {
      const target = page.locator(`[data-catalog-id="${destination.id}"]`);
      const search = page.getByRole('searchbox', { name: 'Filter settings' });
      await search.fill(destination.query);
      await expect(target).toBeVisible();
      await search.clear();

      await page
        .getByRole('button', { name: /Search or run a command/ })
        .click();
      const palette = page.getByRole('dialog', { name: 'Command palette' });
      await palette.getByRole('combobox').fill(destination.title);
      await palette
        .getByRole('option', {
          name: new RegExp(`Settings: ${destination.title}`),
        })
        .click();
      await expect(
        page.getByText(`${destination.title} revealed in Settings.`, {
          exact: true,
        }),
      ).toBeVisible();
      await expect(target).toBeInViewport();

      if (destination.id === 'usage-disclosure') {
        const original = page.viewportSize();
        if (!original)
          throw new Error('Settings discovery requires a viewport.');
        const contents = target.getByRole('region', {
          name: 'What’s in a report',
        });
        for (const width of [320, 390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          const look = target.getByRole('button', { name: 'Show the list' });
          await look.scrollIntoViewIfNeeded();
          if (width <= 390) {
            await expect
              .poll(async () => (await look.boundingBox())?.height ?? 0)
              .toBeGreaterThanOrEqual(44);
          }
          await look.click();
          await expect(contents).toBeVisible();
          await expect(target.getByRole('radio')).toHaveCount(0);
          await target.getByRole('button', { name: 'Close' }).click();
          await expect(contents).toBeHidden();
        }
        await page.setViewportSize(original);
      }
    }

    const picker = page.locator('[data-catalog-id="model-picker-preferences"]');
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await picker.scrollIntoViewIfNeeded();
      for (const theme of ['light', 'dark']) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        await page.screenshot({
          path: testInfo.outputPath(`settings-catalog-${width}-${theme}.png`),
          animations: 'disabled',
        });
      }
    }
  });

  test('edits a prior skill binding and only clears model recents', async ({
    page,
  }) => {
    const modelKey = (model: string) => `settings-models\u001f${model}`;
    const priorModels = {
      favorites: [modelKey('alpha')],
      hidden: [modelKey('beta')],
      order: [modelKey('beta'), modelKey('alpha')],
      recents: [modelKey('alpha')],
    };
    let accountModels: typeof priorModels | undefined;
    let revision = 'before-import';
    await page.route('**/api/me/preferences*', async (route) => {
      const request = route.request();
      if (request.method() === 'PATCH') {
        const onlyMissing = new URL(request.url()).searchParams.get(
          'onlyMissing',
        );
        if (onlyMissing === 'true') {
          expect(accountModels).toBeUndefined();
          expect(request.postDataJSON()).toEqual({
            modelPickerPreferences: priorModels,
          });
          accountModels = priorModels;
          revision = 'imported';
        } else {
          expect(request.headers()['if-match']).toBe('imported');
          expect(request.postDataJSON()).toEqual({
            modelPickerPreferences: { ...priorModels, recents: [] },
          });
          accountModels = { ...priorModels, recents: [] };
          revision = 'cleared';
        }
      } else if (request.method() !== 'GET') {
        return rejectUnexpectedFixtureRequest(route);
      }
      return route.fulfill({
        json: {
          success: true,
          data: {
            schemaVersion: 1,
            revision,
            values: accountModels
              ? { modelPickerPreferences: accountModels }
              : {},
          },
        },
      });
    });
    await page.addInitScript((preferences) => {
      if (localStorage.getItem('settings-discovery-seeded')) return;
      localStorage.setItem('settings-discovery-seeded', '1');
      localStorage.setItem(
        'station-device-settings-v1',
        JSON.stringify({
          version: 2,
          values: {
            skillShortcuts: {
              'settings-probe': { key: 'F7', modifiers: ['alt'] },
              'unavailable-skill': { key: 'F6', modifiers: ['alt'] },
            },
            modelPickerPreferences: preferences,
          },
        }),
      );
    }, priorModels);
    await page.route('**/api/system/skills', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            {
              name: 'settings-probe',
              description: 'Command skill for Settings verification',
              command: { enabled: true, name: 'settings-probe' },
            },
          ],
        },
      }),
    );
    await page.route('**/api/connections/models', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            {
              kind: 'model',
              id: 'settings-models',
              type: 'openai-compat',
              name: 'Settings test models',
              enabled: true,
              status: 'ready',
              capabilities: ['llm'],
              config: {
                baseUrl: 'https://settings-models.example.test/v1',
                modelOptions: [
                  { id: 'alpha', name: 'Alpha' },
                  { id: 'beta', name: 'Beta' },
                ],
              },
              prerequisites: [],
              lastCheckedAt: null,
            },
          ],
        },
      }),
    );
    await goToSettings(page);
    await page
      .getByRole('link', { name: 'Keyboard shortcuts', exact: true })
      .click();
    const skills = page.locator('[data-catalog-id="skill-shortcuts"]');
    const shortcut = skills.getByRole('button', {
      name: 'Shortcut for Run /settings-probe',
    });
    await expect(shortcut).toContainText('F7');
    await expect(
      skills.getByRole('list', {
        name: 'Saved shortcuts for unavailable skills',
      }),
    ).toContainText('unavailable-skill');
    await shortcut.click();
    await page.keyboard.press('Alt+F8');
    await expect(shortcut).toContainText('F8');

    const readValues = () =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('station-device-settings-v1') ?? '{}')
            .values,
      );
    await expect.poll(readValues).toMatchObject({
      skillShortcuts: {
        'settings-probe': { key: 'F8', modifiers: ['alt'] },
        'unavailable-skill': { key: 'F6', modifiers: ['alt'] },
      },
      modelPickerPreferences: priorModels,
    });
    await page.reload();
    await expect(shortcut).toContainText('F8', { timeout: 20_000 });

    const search = page.getByRole('searchbox', { name: 'Filter settings' });
    await search.fill('model picker preferences');
    const models = page.locator('[data-catalog-id="model-picker-preferences"]');
    await expect(models).toContainText(
      'Previous model picker choices are saved on this device.',
    );
    await expect(models).not.toContainText('Favorites: 0');
    await expect(
      models.getByRole('button', { name: 'Clear recent models' }),
    ).toHaveCount(0);
    await models
      .getByRole('button', { name: 'Review preference import' })
      .click();
    const importButton = page.getByRole('button', {
      name: 'Import previous preferences',
    });
    await expect(importButton).toBeInViewport();
    await importButton.click();
    await expect.poll(() => accountModels).toEqual(priorModels);
    await search.fill('model picker preferences');
    await expect(models).toContainText('Favorites: 1');
    await expect(models).toContainText('Hidden: 1');
    await expect(models).toContainText('Ordered: 2');
    await expect(models).toContainText('Recent: 1');
    await models.getByRole('button', { name: 'Clear recent models' }).click();
    await expect
      .poll(() => accountModels)
      .toEqual({ ...priorModels, recents: [] });
    await expect
      .poll(readValues)
      .toMatchObject({ modelPickerPreferences: priorModels });
    await page.reload();
    await search.fill('model picker preferences');
    await expect(
      models.getByRole('button', { name: 'Clear recent models' }),
    ).toBeDisabled();
    await models.getByRole('button', { name: 'Open providers' }).click();
    await expect(page).toHaveURL(/\/customize\/providers$/);
    // The Providers overview lists each provider as a link row (2.11).
    await page
      .getByRole('link', { name: 'Settings test models', exact: true })
      .click();
    await page.getByRole('button', { name: 'Advanced', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Remove Alpha from favorites' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show Beta' })).toBeVisible();
  });
});
async function withNavigationHistory(
  page: import('@playwright/test').Page,
  request: import('@playwright/test').APIRequestContext,
  journey: () => Promise<void>,
) {
  await page.goto('/settings?view=feature-previews');
  const preview = page.getByRole('switch', { name: 'Enable Back and Forward' });
  await expect(preview).not.toBeChecked();
  await expect(
    page.getByRole('group', { name: 'Station navigation history' }),
  ).toHaveCount(0);
  try {
    await preview.click();
    await expect(preview).toBeChecked();
    await journey();
  } finally {
    const operator = createAuthenticatedE2ERequest(request);
    const saved = await operator.put(
      `${resolveE2EApiBase()}/api/feature-previews/navigation-history`,
      { data: { enabled: false } },
    );
    expect(saved.ok()).toBe(true);
  }
}

test.describe('Desktop Settings shortcuts', () => {
  const desktop = {
    viewport: { width: 1440, height: 900 },
    hasTouch: false,
    isMobile: false,
    colorScheme: 'light',
  } as const;
  test.use({ ...desktop, storageState: { cookies: [], origins: [] } });
  test('desktop sign-in opens Settings destinations and changes text size by keyboard', async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const home = process.env.STATION_E2E_HOME;
    if (!home || !baseURL || process.env.STATION_E2E_RUNNER !== '1')
      throw new Error('Requires an isolated Station');
    await pairBrowser(page, {
      home,
      serverPort: new URL(resolveE2EApiBase()).port,
      uiOrigin: baseURL,
    });
    expect(
      await page.evaluate(
        () =>
          matchMedia('(pointer: fine)').matches &&
          navigator.maxTouchPoints === 0,
      ),
    ).toBe(true);
    await expect(
      page.getByRole('region', { name: 'Home', exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const query = palette.getByRole('combobox', { name: 'Search commands' });
    for (const [label, id] of [
      ['Feature Previews', 'section-feature-previews'],
      ['Settings: Station', 'diagnostics-bundle'],
      ['Settings: Agent runs', 'default-model'],
      ['Settings: This device', 'theme'],
    ]) {
      await page.keyboard.press('ControlOrMeta+k');
      await expect(query).toBeFocused();
      await query.fill(label);
      await palette
        .getByRole('option')
        .filter({ has: page.getByText(label, { exact: true }) })
        .click();
      await expect(page.locator('#' + id)).toBeInViewport();
    }
    await page.keyboard.press('ControlOrMeta+k');
    await query.fill('text size');
    await expect(
      palette.getByRole('option', {
        name: /^Settings: Text size/,
        selected: true,
      }),
    ).toBeVisible();
    await query.press('Enter');
    const group = page.getByRole('radiogroup', { name: 'Text size' });
    const selected = group.getByRole('radio', { name: '100%' });
    await expect(selected).toBeFocused();
    const track = await group.boundingBox();
    expect(track).not.toBeNull();
    await selected.press('ArrowRight');
    const larger = group.getByRole('radio', { name: '110%' });
    await expect(larger).toBeChecked();
    await expect(larger).toBeFocused();
    await expect(
      page.getByRole('button', { name: 'Reset text size' }),
    ).toBeVisible();
    expect(await group.boundingBox()).toMatchObject({
      x: track!.x,
      width: track!.width,
    });
    const focused = group.getByText('110%', { exact: true });
    await expect(focused).toHaveCSS('outline-style', 'solid');
    await expect(focused).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
    await expect(focused).toHaveCSS('outline-offset', '1px');
    const filter = page.getByRole('searchbox', { name: 'Filter settings' });
    await filter.fill('show estimated costs');
    const ring = await filter.evaluate((field) => {
      const style = getComputedStyle(field);
      const inset =
        parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const rail = field
        .closest('.section-navigation')!
        .getBoundingClientRect();
      const { left, top, right } = field.getBoundingClientRect();
      return {
        inset,
        space: Math.min(left - rail.left, top - rail.top, rail.right - right),
      };
    });
    expect(ring.inset).toBeGreaterThan(0);
    expect(ring.space).toBeGreaterThanOrEqual(ring.inset);
    await expect(
      page.getByText('Under each answer', { exact: true }),
    ).toBeInViewport();
    await expect(page.getByText('Text size revealed in Settings.')).toHaveCount(
      0,
    );
    await filter.clear();
    await expect(larger).toBeChecked();

    await page.waitForFunction(
      () => navigator.serviceWorker.controller?.state === 'activated',
    );
    expect(await page.evaluate(() => Notification.permission)).not.toBe(
      'granted',
    );
    await page.reload();
    await expect(larger).toBeChecked({ timeout: FIRST_RENDER_TIMEOUT_MS });
    expect(
      await page.evaluate(() => navigator.serviceWorker.controller?.state),
    ).toBe('activated');
    const storageState = await page.context().storageState();
    await page.close();
    const restored = await browser.newContext({ ...desktop, storageState });
    try {
      const link = await restored.newPage();
      await link.goto('/settings?view=appearance&highlight=text-size');
      const reopened = link.getByRole('radiogroup', { name: 'Text size' });
      const saved = reopened.getByRole('radio', { name: '110%' });
      await expect(saved).toBeChecked({ timeout: FIRST_RENDER_TIMEOUT_MS });
      await expect(saved).toBeFocused();
      await link.getByRole('button', { name: 'Reset text size' }).click();
      await expect(reopened.getByRole('radio', { name: '100%' })).toBeChecked();
    } finally {
      await restored.close();
    }
  });
});

test.describe('Back and Forward on desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });

  test('the preview connects the keyboard and toolbar to the same history', async ({
    page,
    request,
  }, testInfo) => {
    await withNavigationHistory(page, request, async () => {
      const history = page.getByRole('group', {
        name: 'Station navigation history',
      });
      const back = history.getByRole('button', { name: 'Go back in Station' });
      const forward = history.getByRole('button', {
        name: 'Go forward in Station',
      });
      await expect(back).toBeDisabled();
      const sidebar = page.getByRole('navigation', {
        name: 'Primary navigation',
      });
      await sidebar.getByRole('button', { name: 'Home', exact: true }).click();
      await sidebar
        .getByRole('button', { name: /^Customize(?:, needs attention)?$/ })
        .click();
      await expect(
        page.getByRole('heading', { name: 'Customize', level: 1 }),
      ).toBeVisible();
      await expect(forward).toBeDisabled();
      const mac = await page.evaluate(() =>
        navigator.platform.toUpperCase().includes('MAC'),
      );
      await page.keyboard.press(mac ? 'Meta+[' : 'Alt+ArrowLeft');
      await expect(page).toHaveURL((url) => url.pathname === '/');
      await expect(forward).toBeEnabled();
      await forward.focus();
      await expect(forward).toBeFocused();
      await testInfo.attach('Desktop Back and Forward', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await forward.press('Enter');
      await expect(page).toHaveURL((url) => url.pathname === '/customize');

      await openHeaderSettings(page);
      await expect(page).toHaveURL((url) => url.pathname === '/settings');
      const prompt = page.locator('#systemPrompt');
      await prompt.fill('Keep this unsaved edit');
      const guard = page.getByRole('dialog', { name: 'Unsaved Changes' });
      await back.click();
      await expect(guard).toBeVisible();
      await guard.getByRole('button', { name: 'Cancel' }).click();
      await expect(page).toHaveURL((url) => url.pathname === '/settings');
      await expect(prompt).toHaveValue('Keep this unsaved edit');
      await back.click();
      await guard.getByRole('button', { name: 'Discard' }).click();
      await expect(page).toHaveURL((url) => url.pathname === '/customize');
    });
  });
});

test.describe('Back and Forward on a phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    colorScheme: 'light',
  });

  test('browser history works on a phone without adding Station controls', async ({
    page,
    request,
  }) => {
    await withNavigationHistory(page, request, async () => {
      const history = page.getByRole('group', {
        name: 'Station navigation history',
      });
      const menu = page.getByRole('button', {
        name: 'Toggle menu',
        exact: true,
      });
      const drawer = page.getByRole('navigation', {
        name: 'Mobile navigation',
      });
      await menu.tap();
      await expect(drawer).toBeVisible();
      await expect(history).toHaveCount(0);
      await drawer.getByRole('button', { name: 'Home', exact: true }).tap();
      await expect(page).toHaveURL((url) => url.pathname === '/');
      await page.goBack();
      await expect(page).toHaveURL((url) => url.pathname === '/settings');
      await page.goForward();
      await expect(page).toHaveURL((url) => url.pathname === '/');
      await expect(history).toHaveCount(0);
    });
  });
});

test.describe('Speech services', () => {
  test.use({ hasTouch: true });
  test('voice settings persist without downloading speech tools', async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(120_000);
    expect(process.env.STATION_E2E_HOME).toBeTruthy();
    const operator = createAuthenticatedE2ERequest(request);
    const downloads: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/media-tools/download')
        downloads.push(request.method());
    });
    await page.goto('/settings?view=feature-previews');
    const changed: string[] = [];
    try {
      for (const [id, label] of [
        ['station-voice', 'Station Voice'],
        ['local-speech', 'Local speech'],
      ] as const) {
        const toggle = page.getByRole('switch', {
          name: `Enable ${label}`,
          exact: true,
        });
        await expect(toggle).not.toBeChecked();
        changed.push(id);
        await toggle.click();
        await expect(toggle).toBeChecked();
      }
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        for (const theme of ['dark', 'light'] as const) {
          await page.emulateMedia({ colorScheme: theme });
          await page.goto('/settings?view=voice');
          const rate = page.getByRole('combobox', { name: 'Playback speed' });
          await rate.selectOption('1.25');
          await page.reload();
          await expect(rate).toHaveValue('1.25');
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          const manage = page.getByRole('link', {
            name: 'Manage speech services',
          });
          await manage.scrollIntoViewIfNeeded();
          await page.screenshot({
            path: testInfo.outputPath(`voice-${width}-${theme}.png`),
          });
          if (width === 390) {
            await expectProviderTouchArea(manage);
            await manage.tap();
          } else {
            await manage.press('Enter');
          }
          await expect(page).toHaveURL(
            (url) => url.pathname === '/customize/providers',
          );
          const group = page.getByRole('region', { name: 'Speech services' });
          await expect(group.getByText('Parakeet · English')).toBeVisible();
          await group
            .getByRole('button', { name: 'Set up', exact: true })
            .click();
          await expect(group.getByLabel('Server address')).toHaveValue(
            'http://localhost:8000',
          );
          await group.getByLabel('Server address').scrollIntoViewIfNeeded();
          await page.screenshot({
            path: testInfo.outputPath(`speech-${width}-${theme}.png`),
          });
          expect(
            await group.evaluate(
              (element) => element.scrollWidth - element.clientWidth,
            ),
          ).toBeLessThanOrEqual(1);
          await page.goBack();
          await expect(manage).toBeVisible();
          await expect(rate).toHaveValue('1.25');
        }
      }
      expect(downloads).toEqual([]);
    } finally {
      for (const id of changed.reverse()) {
        const restored = await operator.put(
          `${resolveE2EApiBase()}/api/feature-previews/${id}`,
          { data: { enabled: false } },
        );
        expect.soft(restored.ok(), id).toBe(true);
      }
    }
  });
});
