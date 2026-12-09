import { join } from 'node:path';
import type { RepositoryAcquisition } from '@kontourai/station-contracts/project';
import { expect } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';

test('new project icon choices and Home scope render at desktop and phone widths', async ({
  page,
}, testInfo) => {
  await page.goto('/?dock=open');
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
      const mobileInbox = page.getByRole('button', {
        name: 'Chats',
        exact: true,
      });
      await expect
        .poll(
          async () =>
            (await scope.isVisible()) ||
            (await showInbox.isVisible()) ||
            (await mobileInbox.isVisible()),
        )
        .toBe(true);
      if (!(await scope.isVisible())) {
        if (await showInbox.isVisible()) await showInbox.click();
        else await mobileInbox.click();
      }
      await expect(scope).toBeVisible();
      await expect(scope).toHaveValue('all');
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

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`clone progress and recovery at ${width} in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      let receipt: RepositoryAcquisition | undefined;
      let postCount = 0;
      let finishClone: (() => void) | undefined;
      await page.route(
        '**/api/projects/repository-acquisitions**',
        async (route) => {
          const path = new URL(route.request().url()).pathname;
          const method = route.request().method();
          if (method === 'POST' && path.endsWith('/repository-acquisitions')) {
            postCount++;
            const request = route
              .request()
              .postDataJSON() as RepositoryAcquisition['request'];
            receipt = {
              schemaVersion: 1,
              request,
              phase: 'acquiring',
              attempt: 1,
              checkoutPath: '/fixture/repository/checkout-1',
              updatedAt: new Date(Date.now() - 24000).toISOString(),
            };
            await new Promise<void>((resolve) => {
              finishClone = resolve;
            });
            await route
              .fulfill({ json: { success: true, data: receipt } })
              .catch(() => {});
            return;
          }
          if (
            method === 'GET' &&
            /\/repository-acquisitions\/[0-9a-f-]{36}$/.test(path)
          ) {
            if (receipt && path.endsWith(`/${receipt.request.requestId}`)) {
              await route.fulfill({ json: { success: true, data: receipt } });
            } else if (!receipt) {
              await route.fulfill({
                status: 404,
                json: {
                  success: false,
                  error: 'Repository acquisition was not found.',
                },
              });
            } else {
              await rejectUnexpectedFixtureRequest(route);
            }
            return;
          }
          await rejectUnexpectedFixtureRequest(route);
        },
      );
      try {
        await page.goto('/projects/new');
        await page.getByRole('radio', { name: /^Clone from Git/ }).click();
        await page
          .getByLabel('Repository URL')
          .fill('https://git.example.test/acme/notes-api.git');
        await page.getByRole('button', { name: 'Create project' }).click();
        const creating = page.getByRole('dialog', {
          name: 'Creating Notes API',
        });
        await expect(creating.getByText(/^0:[23]\d$/)).toBeVisible();
        const steps = creating.getByRole('list', {
          name: 'Project setup steps',
        });
        await expect(steps.getByRole('listitem')).toHaveCount(3);
        const row = steps.locator('.new-project-steps__row').first();
        expect((await row.boundingBox())?.height).toBe(width === 390 ? 44 : 40);
        const cancel = creating.getByRole('button', { name: 'Cancel clone' });
        const hint = creating.getByText(
          /^Keep this window open until setup finishes/,
        );
        expect((await hint.boundingBox())!.y).toBeLessThan(
          (await cancel.boundingBox())!.y,
        );
        await expect(creating.getByRole('button')).toHaveCount(1);
        await cancel.press('Escape');
        await expect(creating).toBeVisible();
        await expect(page.locator('.responsive-sheet-handle')).toHaveCount(0);
        const saveShot = (screen: string) =>
          process.env.STATION_LANE_K_SHOTS
            ? join(
                process.env.STATION_LANE_K_SHOTS,
                `${screen}-${width}-${theme}.png`,
              )
            : testInfo.outputPath(`${screen}-${width}-${theme}.png`);
        await creating.screenshot({
          path: saveShot('projects-04'),
          animations: 'disabled',
        });

        expect(receipt?.phase).toBe('acquiring');
        receipt = {
          ...receipt!,
          phase: 'failed',
          interrupted: true,
          error: 'The clone stopped when Station restarted.',
        };
        finishClone?.();
        await page.reload();
        const recovery = page.getByRole('dialog', {
          name: 'Finish setting up Notes API',
        });
        await expect(
          recovery.getByText('Stopped when Station restarted.'),
        ).toBeVisible();
        await expect(
          recovery.getByRole('button', { name: 'Finish setup' }),
        ).toBeEnabled();
        await expect(
          recovery.getByRole('button', { name: 'Open project anyway' }),
        ).toHaveCount(0);
        const aside = recovery.getByRole('button', { name: 'Set this aside' });
        if (width === 390) {
          const primary = await recovery
            .getByRole('button', { name: 'Finish setup' })
            .boundingBox();
          expect(primary!.y).toBeLessThan((await aside.boundingBox())!.y);
        }
        await recovery.screenshot({
          path: saveShot('projects-05'),
          animations: 'disabled',
        });
        await aside.click();
        await expect(
          page.getByRole('dialog', { name: 'New project' }),
        ).toBeVisible();
        expect(postCount).toBe(1);
      } finally {
        finishClone?.();
      }
    });
  }
}
