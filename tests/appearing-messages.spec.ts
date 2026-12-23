/**
 * A message that appears moves nothing (docs/patterns/frontend.md). The screens
 * and the Station are real; only the write that fails is answered here.
 *
 * `stillMoves` marks a screen that still pushes its page, and accepts only that
 * reason. Fixing the screen turns its case red: call `expectNothingMoves` then.
 */
import { expect, type Page, test } from '@playwright/test';
import { expectNothingMoves } from './helpers/no-movement';

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Every write from here on is refused; reads keep their real answers. */
async function refuseWrites(page: Page) {
  await page.route('**/*', (route) =>
    WRITES.has(route.request().method())
      ? route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            error: 'Refused by the test',
          }),
        })
      : route.fallback(),
  );
}

/** Late reads move a page too; they are not what these cases are about. */
async function settled(page: Page) {
  await page.waitForLoadState('load');
  let last = -1;
  await expect
    .poll(
      async () => {
        const height = await page.evaluate(() =>
          [...document.querySelectorAll('body *')].reduce(
            (sum, element) => sum + element.getBoundingClientRect().top,
            0,
          ),
        );
        const same = Math.abs(height - last) < 1;
        last = height;
        return same;
      },
      { intervals: [700], timeout: 20_000 },
    )
    .toBe(true);
}

async function stillMoves(...args: Parameters<typeof expectNothingMoves>) {
  await expect(expectNothingMoves(...args)).rejects.toThrow(
    /things outside the control moved/,
  );
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test('a setting that could not be saved', async ({ page }) => {
      // Your account adds an error block below its rows.
      await page.goto('/settings');
      const mode = page.getByRole('combobox', { name: 'Default send mode' });
      await expect(mode).toBeVisible();
      await settled(page);
      await refuseWrites(page);
      await stillMoves(page, {
        control: mode.locator(
          'xpath=ancestor::*[contains(@class, "page-row")][1]',
        ),
        action: () => mode.selectOption({ index: 1 }),
        message: page
          .locator('#station-main')
          .getByText('Couldn’t confirm the save.'),
      });
    });

    test('a form that could not be sent', async ({ page }) => {
      // New agent adds its error between two fields.
      await page.goto('/agents');
      await page.getByRole('button', { name: 'New agent' }).first().click();
      const form = page.getByRole('dialog', { name: 'New agent' });
      await form.getByLabel('Name').fill('Release notes writer');
      await form.getByLabel('What should it do?').fill('Write release notes.');
      await settled(page);
      await refuseWrites(page);
      const create = form.getByRole('button', { name: 'Create', exact: true });
      await stillMoves(page, {
        control: create.locator('xpath=..'),
        action: () => create.click(),
        message: form.getByRole('alert'),
      });
    });

    test('a chat message that is too long to send', async ({ page }) => {
      await page.goto('/');
      await page.getByRole('textbox').first().fill('What needs my review?');
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      const composer = page.locator('.chat-input').first();
      const box = composer.locator('textarea');
      await expect(box).toBeVisible();
      await expect(
        page.getByText('Two pull requests need your review').first(),
      ).toBeVisible({ timeout: 20_000 });
      // The chat's own row changes when its turn ends.
      await expect(
        page.getByText('Working', { exact: true }).filter({ visible: true }),
      ).toHaveCount(0, { timeout: 20_000 });
      await settled(page);
      await expectNothingMoves(page, {
        control: composer,
        action: () => box.fill('word '.repeat(60_000)),
        message: page.getByText(/characters over the limit/),
      });
    });
  });
