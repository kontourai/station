/** Plugin preview modal journey. Route and lifecycle contracts live below UI. */

import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { buildExamplePlugin } from './helpers/install-plugin';

const demoDir = fileURLToPath(
  new URL('../examples/demo-layout', import.meta.url),
);

test.describe('Plugin Preview Modal (UI)', () => {
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo.
  test.beforeAll(({}, testInfo) => {
    testInfo.setTimeout(90_000);
    buildExamplePlugin(demoDir, 60_000);
  });

  test('preview modal appears when installing from plugins page', async ({
    page,
  }, testInfo) => {
    await page.goto('/plugins');
    await page
      .getByRole('button', { name: 'Install plugin', exact: true })
      .click();
    const install = page.getByRole('dialog', {
      name: 'Install Plugin',
      exact: true,
    });
    const source = install.getByPlaceholder(
      'git@github.com:org/plugin.git or /local/path',
    );
    await expect(source).toBeVisible();
    await source.fill(demoDir);

    const [receipt] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/plugins/preview',
        { timeout: 30_000 },
      ),
      install.getByRole('button', { name: 'Install', exact: true }).click(),
    ]);
    expect(receipt.ok()).toBe(true);

    const preview = page.getByRole('dialog', {
      name: 'Install preview',
      exact: true,
    });
    await expect(preview).toBeVisible();
    await expect(
      preview.getByText('Demo Layout', { exact: true }),
    ).toBeVisible();
    const componentCheckboxes = preview.getByRole('checkbox');
    await expect(componentCheckboxes.first()).toBeVisible();
    await expect(
      preview.getByRole('button', { name: 'Install', exact: true }),
    ).toBeVisible();

    await page.screenshot({
      path: testInfo.outputPath('plugin-preview-modal.png'),
    });

    await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Apps', level: 1 }),
    ).toBeVisible();
  });
});
