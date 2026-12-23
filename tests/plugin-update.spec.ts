/**
 * Plugin update flow — verifies update detection banner and update execution.
 * Uses page.route to mock API responses for isolation from backend state.
 */

import { expect, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';
import {
  installVisualViewportFixture,
  setVisualViewport,
} from './helpers/visual-viewport';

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

const INSTALLED_PLUGINS = [
  {
    name: 'test-plugin',
    displayName: 'Test Plugin',
    version: '1.0.0',
    hasBundle: true,
    agents: [],
    layout: null,
  },
];

const PLUGIN_UPDATES = [
  {
    name: 'test-plugin',
    currentVersion: '1.0.0',
    latestVersion: '2.0.0',
    source: 'registry',
  },
];

function seedRoutes(page: import('@playwright/test').Page) {
  return Promise.all([
    page.addInitScript(() => {
      localStorage.setItem(
        'station-connect-connections',
        JSON.stringify([
          {
            id: 'c1',
            name: 'Dev Server',
            url: window.location.origin,
            lastConnected: Date.now(),
          },
        ]),
      );
      localStorage.setItem('station-connect-connections-active', 'c1');
    }),
    page.route('**/api/system/status', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: STATUS_READY,
      }),
    ),
    page.route('**/api/plugins', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ plugins: INSTALLED_PLUGINS }),
      }),
    ),
    page.route('**/api/plugins/check-updates', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ updates: PLUGIN_UPDATES }),
      }),
    ),
    page.route('**/api/agents', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
    page.route('**/api/connections/agents', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
    page.route('**/api/connections/models', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
    page.route('**/api/projects', (r) =>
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
        body: JSON.stringify({}),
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
  ]);
}

async function seedPluginLifecycleRoutes(page: Page) {
  const settingsWrites: unknown[] = [];
  let removed = false;
  let version = '1.0.0';
  let settings = { mode: 'safe', privateOnly: false };
  let disabledProviders: string[] = [];

  const plugin = () => ({
    name: 'lifecycle-plugin',
    displayName: 'Lifecycle Plugin',
    version,
    description: 'Exercises plugin detail management',
    hasBundle: true,
    hasSettings: true,
    layout: { slug: 'ops' },
    agents: [{ slug: 'lifecycle-agent' }],
    providers: [{ type: 'voice' }],
    git: { branch: 'main', hash: 'abcdef1234567890' },
  });

  await page.addInitScript(() => {
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        {
          id: 'c1',
          name: 'Dev Server',
          url: window.location.origin,
          lastConnected: Date.now(),
        },
      ]),
    );
    localStorage.setItem('station-connect-connections-active', 'c1');
  });

  await page.route('**/api/plugins/check-updates', (route) =>
    route.fulfill({
      json: {
        updates:
          removed || version === '2.0.0'
            ? []
            : [
                {
                  name: 'lifecycle-plugin',
                  currentVersion: '1.0.0',
                  latestVersion: '2.0.0',
                  source: 'registry',
                },
              ],
      },
    }),
  );
  await page.route('**/api/plugins/lifecycle-plugin', (route) => {
    removed = true;
    route.fulfill({ json: { success: true } });
  });
  await page.route('**/api/plugins/lifecycle-plugin/update', (route) => {
    version = '2.0.0';
    route.fulfill({
      json: { success: true, plugin: { name: 'lifecycle-plugin', version } },
    });
  });
  await page.route(
    '**/api/plugins/lifecycle-plugin/settings',
    async (route) => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON();
        settingsWrites.push(body);
        settings = { ...settings, ...body.settings };
        await route.fulfill({ json: { success: true } });
        return;
      }
      await route.fulfill({
        json: {
          schema: [
            {
              key: 'mode',
              label: 'Mode',
              type: 'select',
              options: [
                { label: 'Safe', value: 'safe' },
                { label: 'Fast', value: 'fast' },
              ],
            },
            { key: 'privateOnly', label: 'Private only', type: 'boolean' },
          ],
          values: settings,
        },
      });
    },
  );
  await page.route('**/api/plugins/lifecycle-plugin/providers', (route) =>
    route.fulfill({
      json: {
        providers: [
          {
            type: 'voice',
            module: 'voice-provider',
            layout: 'ops',
            enabled: !disabledProviders.includes('voice'),
          },
        ],
      },
    }),
  );
  await page.route('**/api/plugins/lifecycle-plugin/overrides', (route) => {
    const body = route.request().postDataJSON();
    disabledProviders = body.disabled;
    route.fulfill({ json: { success: true } });
  });
  await page.route('**/api/plugins/lifecycle-plugin/changelog', (route) =>
    route.fulfill({
      json: {
        entries: [
          {
            hash: 'abcdef1234567890',
            short: 'abcdef1',
            subject: 'Improve lifecycle hooks',
            author: 'Station',
            date: '2026-04-26T10:00:00.000Z',
          },
        ],
      },
    }),
  );
  await page.route('**/api/plugins', (route) =>
    route.fulfill({ json: { plugins: removed ? [] : [plugin()] } }),
  );
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );
  await page.route('**/api/agents', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );
  await page.route('**/api/connections/agents', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );
  await page.route('**/api/connections/models', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );
  return {
    settingsWrites,
    enablePrivateOnlyElsewhere() {
      settings.privateOnly = true;
    },
  };
}

test.describe('Plugin Update Flow', () => {
  test('keeps partial results visible and only confirms an empty completed check', async ({
    page,
  }, testInfo) => {
    await seedRoutes(page);
    let outcome: 'refused' | 'partial' | 'complete' = 'refused';
    await page.route('**/api/plugins/check-updates', (route) =>
      outcome === 'refused'
        ? route.fulfill({ status: 503, body: 'Update service unavailable' })
        : route.fulfill({
            json: {
              status: outcome,
              updates: outcome === 'partial' ? PLUGIN_UPDATES : [],
            },
          }),
    );
    await page.goto('/plugins');
    const retry = page.getByRole('button', { name: 'Retry update check' });
    await expect(
      page.getByText('Plugin update check unavailable.'),
    ).toBeVisible();
    await expect(page.getByText('No plugin updates found.')).toBeHidden();

    outcome = 'partial';
    await retry.click();
    const incomplete = page.getByText(
      'Some plugin update sources could not be checked.',
    );
    await expect(incomplete).toBeVisible();
    await expect(page.getByText('1 update available')).toBeVisible();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await expect(
        page.getByText('v1.0.0 · Update available', { exact: true }),
      ).toBeVisible();
      for (const theme of ['light', 'dark']) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        await expect(incomplete).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(`plugin-check-${width}-${theme}.png`),
          animations: 'disabled',
        });
      }
    }

    outcome = 'complete';
    await retry.click();
    await expect(page.getByText('No plugin updates found.')).toBeVisible();
    await expect(incomplete).toBeHidden();
    await expect(page.getByText('1 update available')).toBeHidden();
  });

  test('a failed plugin update stays actionable and a successful retry refreshes the list', async ({
    page,
  }) => {
    await seedRoutes(page);
    let attempts = 0;
    await page.route('**/api/plugins/test-plugin/update', (route) => {
      attempts++;
      return route.fulfill({
        json:
          attempts === 1
            ? { success: false, error: 'Build failed: syntax error' }
            : {
                success: true,
                plugin: { name: 'Test Plugin', version: '2.0.0' },
              },
      });
    });
    await page.goto('/plugins');
    const available = page.getByText('1 update available');
    const update = page.getByRole('button', { name: /Update All/ });
    await expect(available).toBeVisible();
    await update.click();
    await expect(page.getByText(/Build failed/)).toBeVisible();
    await expect(available).toBeVisible();
    expect(attempts).toBe(1);

    await page.route('**/api/plugins', (route) =>
      attempts < 2
        ? route.fallback()
        : route.fulfill({
            json: { plugins: [{ ...INSTALLED_PLUGINS[0], version: '2.0.0' }] },
          }),
    );
    await page.route('**/api/plugins/check-updates', (route) =>
      attempts < 2
        ? route.fallback()
        : route.fulfill({ json: { updates: [] } }),
    );
    await update.click();
    await expect(page.getByText(/Updated Test Plugin/)).toBeVisible();
    await expect(available).toBeHidden();
    await expect(page.getByText('v2.0.0', { exact: true })).toBeVisible();
    expect(attempts).toBe(2);
  });

  test('install denial for active permissions does not report plugin ready', async ({
    page,
  }) => {
    await seedRoutes(page);
    await page.route('**/api/plugins/preview', (route) =>
      route.fulfill({
        json: {
          valid: true,
          manifest: {
            name: 'network-kit',
            displayName: 'Network Kit',
            version: '1.0.0',
            hasBundle: true,
          },
          components: [],
          conflicts: [],
          dependencies: [
            {
              id: 'registry-dependency',
              status: 'installed',
              registryTrust: {
                state: 'verified',
                revision: `sha256:${'a'.repeat(64)}`,
                receipt: {
                  version: 1,
                  registryId: 'registry-dependency',
                  registryKeyDigest: `sha256:${'b'.repeat(64)}`,
                  packageDigest: `sha256:${'c'.repeat(64)}`,
                  claimDigest: `sha256:${'d'.repeat(64)}`,
                  signer: {
                    keyId: 'dependency-signing-key',
                    spkiFingerprint: `sha256:${'e'.repeat(64)}`,
                  },
                  policyScope: 'local',
                  policyEpoch: 'fixture-epoch',
                  policyFingerprint: `sha256:${'f'.repeat(64)}`,
                },
              },
            },
          ],
          // `usePluginManagementViewModel.confirmInstall` fail-closes ("no
          // preview, no basis, no install", archive#4288) unless the preview
          // itself carries `contentDigest` and `permissions` — without them
          // it never calls `installMutation.mutate` at all, so `/api/plugins/
          // install` (mocked below with the real `pendingConsent` this test
          // means to exercise) was never reached and "Permission Request"
          // never appeared. `pendingConsent: []` here means the PREVIEW finds
          // nothing to ask about; the install response's own pendingConsent
          // (checked post-install, permissions only knowable once installed)
          // is what this test is actually about.
          contentDigest: 'sha256-test-network-kit-digest',
          permissions: { required: [], autoGranted: [], pendingConsent: [] },
        },
      }),
    );
    await page.route('**/api/plugins/install', (route) =>
      route.fulfill({
        json: {
          success: true,
          plugin: {
            name: 'network-kit',
            displayName: 'Network Kit',
            version: '1.0.0',
            agents: [],
          },
          permissions: {
            autoGranted: [],
            pendingConsent: [{ permission: 'network.fetch', tier: 'active' }],
          },
        },
      }),
    );
    await page.route('**/api/plugins/reload', (route) =>
      route.fulfill({ json: { success: true, loaded: 0 } }),
    );

    await page.goto('/plugins');
    await page
      .getByRole('button', { name: 'Install plugin', exact: true })
      .click();
    const install = page.getByRole('dialog', {
      name: 'Install plugin',
      exact: true,
    });
    await install
      .getByRole('textbox', { name: 'Plugin source' })
      .fill('/tmp/network-kit');
    await install.getByRole('button', { name: 'Install', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Install preview' });
    await expect(
      preview.getByRole('region', {
        name: 'Source verification for registry-dependency',
      }),
    ).toContainText('dependency-signing-key');
    await preview.getByRole('button', { name: 'Install', exact: true }).click();

    await expect(
      page.getByRole('heading', { name: 'Permission Request' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Deny' }).click();

    await expect(
      page.getByText(
        'Network Kit was installed, but required permissions were not approved.',
      ),
    ).toBeVisible();
    await expect(page.getByText('Network Kit is ready.')).not.toBeVisible();
  });

  test('plugin detail covers update, settings, providers, changelog, and remove', async ({
    page,
  }) => {
    const { settingsWrites, enablePrivateOnlyElsewhere } =
      await seedPluginLifecycleRoutes(page);
    await page.goto('/plugins');

    await page.getByRole('button', { name: /Lifecycle Plugin/ }).click();
    await expect(
      page.getByRole('heading', { name: 'Lifecycle Plugin' }),
    ).toBeVisible();
    const adds = page.locator('.plugins__contributions');
    await expect(
      adds.locator('.plugins__contribution', { hasText: 'Layout' }),
    ).toContainText('Ops');
    await expect(
      adds.locator('.plugins__contribution', { hasText: 'Agent' }),
    ).toContainText('Lifecycle Agent');
    await expect(
      adds.locator('.plugins__contribution', { hasText: 'Connection type' }),
    ).toContainText('voice');
    await expect(page.getByText('main@abcdef1')).toBeVisible();

    await page.getByRole('button', { name: 'Update to v2.0.0' }).click();
    await expect(
      page.getByText('Updated lifecycle-plugin to v2.0.0'),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Connection types (1)' }).click();
    await expect(
      page.locator('.plugins__provider-row').filter({ hasText: 'voice' }),
    ).toBeVisible();
    await page
      .locator('.plugins__provider-row')
      .filter({ hasText: 'voice' })
      .getByRole('switch')
      .click();
    await expect(
      page
        .locator('.plugins__provider-row')
        .filter({ hasText: 'voice' })
        .getByRole('switch'),
    ).toHaveAttribute('aria-checked', 'false');

    const mode = page.getByRole('combobox', { name: 'Mode' });
    const privateOnly = page.getByRole('switch', { name: 'Private only' });
    await expect(privateOnly).toHaveAttribute('aria-checked', 'false');
    enablePrivateOnlyElsewhere();
    await mode.selectOption('fast');
    await expect
      .poll(() => settingsWrites)
      .toEqual([{ settings: { mode: 'fast' } }]);
    // The select is controlled by the saved values, so it only holds `fast`
    // once the write has been read back.
    await expect(mode).toHaveValue('fast');
    await expect(privateOnly).toHaveAttribute('aria-checked', 'true');

    await page.getByRole('button', { name: 'Changelog (1)' }).click();
    await expect(page.getByText('Improve lifecycle hooks')).toBeVisible();

    // Remove sits in the header's overflow menu, in the danger ink.
    await page.getByRole('button', { name: 'More plugin actions' }).click();
    await page.getByRole('menuitem', { name: 'Remove' }).click();
    await expect(page.getByText('Remove plugin')).toBeVisible();
    await page.locator('.plugins__confirm-delete').click();
    await expect(page.getByText('Removed lifecycle-plugin.')).toBeVisible();
  });

  test('plugin dialogs remain reachable in a phone visual viewport', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await seedPluginLifecycleRoutes(page);
    await page.route('**/api/plugins/preview', (route) =>
      route.fulfill({
        json: {
          valid: true,
          manifest: {
            name: 'responsive-plugin',
            displayName: 'Responsive Plugin',
            version: '1.0.0',
            hasBundle: true,
          },
          components: Array.from({ length: 18 }, (_, index) => ({
            type: index % 2 === 0 ? 'agent' : 'provider',
            id: `long-responsive-component-${index + 1}`,
          })),
          conflicts: [],
          dependencies: [],
        },
      }),
    );

    await page.goto('/plugins');
    await page
      .getByRole('button', { name: 'Install plugin', exact: true })
      .click();
    const install = page.getByRole('dialog', {
      name: 'Install plugin',
      exact: true,
    });
    await install
      .getByRole('textbox', { name: 'Plugin source' })
      .fill('/tmp/responsive-plugin');
    await install.getByRole('button', { name: 'Install', exact: true }).click();

    const preview = page.getByRole('dialog', { name: 'Install preview' });
    await expect(preview).toBeVisible();
    await setVisualViewport(page, 480, 12);

    const previewOverlay = preview.locator('..');
    await expect
      .poll(() =>
        previewOverlay.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return { top: bounds.top, height: bounds.height };
        }),
      )
      .toEqual({ top: 12, height: 480 });
    expect(
      await preview
        .locator('.plugins__modal-body')
        .evaluate((element) => element.scrollHeight > element.clientHeight),
    ).toBe(true);
    for (const button of await preview.getByRole('button').all()) {
      const bounds = await button.boundingBox();
      expect(bounds?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);

    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await expect(install).toBeVisible();
    await install.press('Escape');
    await expect(install).toBeHidden();
    await setVisualViewport(page, 844, 0);

    await page.getByRole('button', { name: /Lifecycle Plugin/ }).click();
    const removeTrigger = page.getByRole('button', {
      name: 'More plugin actions',
    });
    await removeTrigger.click();
    await page.getByRole('menuitem', { name: 'Remove' }).click();
    const confirm = page.getByRole('dialog', { name: 'Remove plugin' });
    await expect(confirm).toBeVisible();
    await setVisualViewport(page, 480, 12);
    await expect(confirm).toBeFocused();
    for (const name of ['Cancel', 'Remove']) {
      const bounds = await confirm.getByRole('button', { name }).boundingBox();
      expect(bounds?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    }
    // A visible, focused panel is not sufficient: `inert` on an ancestor
    // silently drops an element from hit testing as well as focus, so a
    // click that never reaches the button would be indistinguishable from
    // this assertion's absence. Click Cancel for real, through Playwright's
    // actionability check (which fails loudly if something intercepts the
    // pointer event), instead of dismissing with a keyboard Escape that
    // never proves the button itself is reachable. #1131.
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    await expect(removeTrigger).toBeFocused();
  });
});
