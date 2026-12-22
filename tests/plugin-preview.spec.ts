/** Plugin preview modal journey. Route and lifecycle contracts live below UI. */

import { fileURLToPath } from 'node:url';
import { expect, test } from './helpers/authenticated-request';
import { contrastRatio } from './helpers/color-contrast';
import { buildExamplePlugin } from './helpers/install-plugin';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const demoDir = fileURLToPath(
  new URL('../examples/demo-layout', import.meta.url),
);
const portableKitDir = fileURLToPath(
  new URL('../examples/portable-author-kit', import.meta.url),
);

test('Escape dismisses path suggestions then closes the installer and returns focus', async ({
  page,
}) => {
  await page.goto('/apps/library');
  const trigger = page.getByRole('button', {
    name: 'Install plugin',
    exact: true,
  });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', {
    name: 'Install plugin',
    exact: true,
  });
  const source = dialog.getByRole('textbox', { name: 'Plugin source' });
  await source.fill(demoDir);
  const suggestion = dialog.getByRole('button', { name: /demo-layout/ });
  await expect(suggestion).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(suggestion).toBeHidden();
  await expect(source).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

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
      name: 'Install plugin',
      exact: true,
    });
    const source = install.getByRole('textbox', { name: 'Plugin source' });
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

test('Escape declines the permission review and returns focus to Install plugin', async ({
  page,
}) => {
  const installRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/plugins/install')
      installRequests.push(request.method());
  });
  await page.goto('/apps/library');
  const trigger = page.getByRole('button', {
    name: 'Install plugin',
    exact: true,
  });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const installer = page.getByRole('dialog', {
    name: 'Install plugin',
    exact: true,
  });
  await installer
    .getByRole('textbox', { name: 'Plugin source' })
    .fill(portableKitDir);
  await installer.getByRole('button', { name: 'Install', exact: true }).focus();
  await page.keyboard.press('Enter');
  const install = page
    .getByRole('dialog', { name: 'Install preview' })
    .getByRole('button', { name: 'Install', exact: true });
  await expect(install).toBeVisible();
  await install.focus();
  await page.keyboard.press('Enter');
  const permission = page.getByRole('dialog', { name: 'Install this plugin?' });
  await expect(permission.getByRole('listitem')).toContainText([
    /Invoke AI agents\s*agents\.invoke/,
  ]);
  await page.keyboard.press('Escape');
  await expect(permission).toBeHidden();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(installRequests).toEqual([]);
});

test('phone shows a failed source, retries and reports a refusal before installation', async ({
  page,
  authenticatedRequest,
}) => {
  const missing = `${portableKitDir}/${'noSuchPlugin'.repeat(9)}`;
  const installRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/plugins/install')
      installRequests.push(request.method());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/apps/library');
  await page
    .getByRole('button', { name: 'Install plugin', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Install plugin',
    exact: true,
  });
  const source = dialog.getByRole('textbox', { name: 'Plugin source' });
  const browse = dialog.getByRole('button', {
    name: 'Browse local plugin folders',
  });
  const submit = dialog.getByRole('button', { name: 'Install', exact: true });
  await expect(submit).toBeDisabled();
  for (const control of [source, browse, submit]) {
    const bounds = await control.boundingBox();
    expect(bounds?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(bounds?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
  }
  await source.fill(missing);
  await submit.click();
  const error = dialog.getByRole('alert');
  await expect(error).toContainText('Source not found');
  await expect(source).toHaveAccessibleDescription(/noSuchPlugin/);
  expect(
    await error.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await source.fill(portableKitDir);
  await expect(error).toBeHidden();
  // The global button hover fill used to hide the enabled retry label.
  await submit.hover();
  await submit.evaluate(async (node) => {
    getComputedStyle(node).backgroundColor;
    await Promise.all(
      node.getAnimations().map((animation) => animation.finished),
    );
  });
  expect(await contrastRatio(submit)).toBeGreaterThanOrEqual(4.5);
  await submit.click();
  const preview = page.getByRole('dialog', { name: 'Install preview' });
  await expect(preview).toContainText('Portable Author Kit');
  await preview.getByRole('button', { name: 'Install', exact: true }).click();
  const permission = page.getByRole('dialog', { name: 'Install this plugin?' });
  await expect(permission).toContainText('agents.invoke');
  await permission.getByRole('button', { name: 'Deny' }).click();
  await expect(
    page.getByText(
      'Portable Author Kit was not installed. Nothing was added or changed.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Install plugin', exact: true }),
  ).toBeVisible();
  const inventory = await authenticatedRequest.get('/api/plugins');
  expect(inventory.ok()).toBe(true);
  expect((await inventory.json()).plugins).not.toContainEqual(
    expect.objectContaining({ name: 'portable-author-kit' }),
  );
  expect(installRequests).toEqual([]);
});
