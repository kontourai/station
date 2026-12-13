import { expect } from '@playwright/test';
import { test } from './helpers/fixture-audit';

test('new project icon choices and Home scope render at desktop and phone widths', async ({
  page,
}, testInfo) => {
  // Initial load and six viewport/theme navigations all boot the real shell.
  test.setTimeout(60_000);
  const stationHome = page
    .getByRole('button', { name: 'Station home', exact: true })
    .or(page.getByRole('link', { name: 'Station home', exact: true }));
  await page.goto('/?dock=open');
  await expect(stationHome).toBeVisible({ timeout: 15_000 });
  const showInbox = page.getByRole('button', { name: /^Show chats/ });
  await expect(
    showInbox.or(page.getByRole('button', { name: /^Hide chats/ })),
  ).toBeVisible();
  if (await showInbox.isVisible()) await showInbox.click();
  const scope = page.getByRole('combobox', { name: 'Scope for Chats' });
  await expect(scope).toHaveValue('current-project');
  await scope.selectOption('all');
  await expect(scope).toHaveValue('all');
  for (const theme of ['dark', 'light']) {
    for (const width of [390, 412, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 915 });
      await page.goto('/?dock=open');
      await expect(stationHome).toBeVisible({ timeout: 15_000 });
      if (width === 1440) {
        await expect(scope.or(showInbox)).toBeVisible();
        if (await showInbox.isVisible()) await showInbox.click();
        await expect(scope).toBeVisible();
        await expect(scope).toHaveValue('all');
      } else {
        const mobileChats = page.getByRole('button', {
          name: 'Chats',
          exact: true,
        });
        const filter = page.getByRole('button', {
          name: 'Filter chats',
          exact: true,
        });
        await expect(filter.or(mobileChats)).toBeVisible();
        if (!(await filter.isVisible())) await mobileChats.click();
        await filter.click();
        const filters = page.getByRole('dialog', { name: 'Filter chats' });
        for (const choice of ['All Stations', 'All projects']) {
          await expect(
            filters.getByRole('button', { name: choice, exact: true }),
          ).toHaveAttribute('aria-pressed', 'true');
        }
        await filters.getByRole('button', { name: 'Close filters' }).click();
      }
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      await page.screenshot({
        path: testInfo.outputPath(`home-scope-${theme}-${width}.png`),
        fullPage: true,
        animations: 'disabled',
      });
    }
  }
  await page.locator('[data-new-project-trigger]').click();
  const icon = page.getByRole('button', { name: /^Choose project icon/ });
  await expect(icon).toHaveAccessibleName('Choose project icon NP');
  await page
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('Research Lab');
  await expect(icon).toHaveAccessibleName('Choose project icon RL');
  await icon.click();
  const none = page.getByRole('button', { name: 'No icon', exact: true });
  await expect(none).toHaveAttribute('aria-pressed', 'false');
  await none.click();
  await expect(none).toHaveAttribute('aria-pressed', 'true');
  for (const theme of ['dark', 'light']) {
    for (const width of [390, 412, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 915 });
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      await expect(none).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`new-project-icon-${theme}-${width}.png`),
        fullPage: true,
        animations: 'disabled',
      });
    }
  }
});
