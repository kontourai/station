import type {
  ProjectCreationRequest,
  RepositoryAcquisition,
} from '@kontourai/station-contracts/project';
import { expect } from '@playwright/test';
import { contrastRatio } from './helpers/color-contrast';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';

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
  // The desktop list's filter: the bare name means nothing is hidden.
  const scope = page
    .getByRole('complementary', { name: 'Chats' })
    .getByRole('button', { name: 'Filter chats', exact: true });
  await scope.click();
  await page
    .getByRole('menuitemradio', { name: 'All work', exact: true })
    .click();
  await expect(scope).toBeVisible();
  for (const theme of ['dark', 'light']) {
    for (const width of [390, 412, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 915 });
      await page.goto('/?dock=open');
      await expect(stationHome).toBeVisible({ timeout: 15_000 });
      if (width === 1440) {
        await expect(scope.or(showInbox)).toBeVisible();
        if (await showInbox.isVisible()) await showInbox.click();
        await expect(scope).toBeVisible();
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

for (const width of [1440, 390]) {
  test(`a taken name is said at its field and moves nothing, for a clone at ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    const office = {
      id: 'harbor-office',
      slug: 'harbor-office',
      name: 'Harbor office',
      hasWorkingDirectory: true,
      hasKnowledge: false,
      layoutCount: 0,
    };
    await page.route('**/api/projects', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { success: true, data: [office] } })
        : rejectUnexpectedFixtureRequest(route),
    );
    await page.route('**/api/projects/creation-requests?*', (route) => {
      const name = new URL(route.request().url()).searchParams.get('name');
      return route.fulfill({
        json: {
          success: true,
          data: {
            available: true,
            folder: {
              parent: '~/Station',
              folder: `~/Station/${name?.toLowerCase().replaceAll(' ', '-')}`,
            },
          },
        },
      });
    });
    await page.goto('/projects/new');
    const form = page.getByRole('dialog', { name: 'New project' });
    await form.getByRole('radio', { name: /^Clone from Git/ }).click();
    await form
      .getByLabel('Address of the repository')
      .fill('https://git.example.com/harbor/map.git');
    const name = form.getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('Harbor offic');
    await expect(form.getByText('~/Station/harbor-offic')).toBeVisible();
    const places = () =>
      form.evaluate((node) =>
        [
          '#new-project-name',
          '.attached-notice',
          '.new-project-modal__options',
          '.new-project-modal__actions',
        ].map((part) => {
          const box = node.querySelector(part)!.getBoundingClientRect();
          return [part, Math.round(box.top), Math.round(box.height)];
        }),
      );
    const before = await places();

    await name.press('End');
    await name.pressSequentially('e');
    const taken = form.getByText('You already have a Project with this name.');
    await expect(taken).toBeVisible();
    const create = form.getByRole('button', { name: 'Create project' });
    await expect(create).toBeDisabled();
    expect(await places()).toEqual(before);
    // Under the field, and clear of its focus ring.
    const field = (await name.boundingBox())!;
    const strip = (await form
      .locator('.attached-notice__strip')
      .boundingBox())!;
    expect(strip.y - (field.y + field.height)).toBeGreaterThanOrEqual(6);
    expect(strip.y - (field.y + field.height)).toBeLessThan(24);
    await form.screenshot({
      path: testInfo.outputPath(`taken-name-clone-${width}-light.png`),
      animations: 'disabled',
    });

    await form.getByRole('button', { name: 'Use Harbor office 2' }).click();
    await expect(name).toHaveValue('Harbor office 2');
    await expect(taken).toBeHidden();
    await expect(create).toBeEnabled();
    expect(await places()).toEqual(before);
  });
}

for (const width of [1440, 390, 320]) {
  const phone = width < 1440;
  for (const theme of ['light', 'dark'] as const) {
    test(`clone progress and recovery at ${width} in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      let receipt: RepositoryAcquisition | undefined;
      let postCount = 0;
      let finishClone: (() => void) | undefined;
      let finishCancel: (() => void) | undefined;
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
              canonicalRemote: 'git.example.test/acme/notes-api',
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
            method === 'POST' &&
            receipt &&
            path.endsWith(`/${receipt.request.requestId}/cancel`)
          ) {
            await new Promise<void>((resolve) => {
              finishCancel = resolve;
            });
            receipt = { ...receipt, phase: 'cancelled' };
            finishClone?.();
            await route.fulfill({ json: { success: true, data: receipt } });
            return;
          }
          if (
            method === 'GET' &&
            /\/repository-acquisitions\/[0-9a-f-]{36}$/.test(path)
          ) {
            if (receipt && path.endsWith(`/${receipt.request.requestId}`)) {
              await route.fulfill({ json: { success: true, data: receipt } });
            } else {
              await route.fulfill({
                status: 404,
                json: {
                  success: false,
                  error: 'Repository acquisition was not found.',
                },
              });
            }
            return;
          }
          await rejectUnexpectedFixtureRequest(route);
        },
      );
      const startClone = async () => {
        const source = page.getByRole('radio', { name: /^Clone from Git/ });
        if (!(await page.getByLabel('Address of the repository').isVisible()))
          await source.click();
        await page
          .getByLabel('Address of the repository')
          .fill('https://git.example.test/acme/notes-api.git');
        await page.getByRole('button', { name: 'Create project' }).click();
      };
      try {
        await page.goto('/projects/new');
        await startClone();
        const creating = page.getByRole('dialog', {
          name: 'Creating Notes API',
        });
        await expect(creating.getByText(/^0:[23]\d$/)).toBeVisible();
        const steps = creating.getByRole('list', {
          name: 'Project setup steps',
        });
        await expect(steps.getByRole('listitem')).toHaveCount(3);
        const row = steps.locator('.new-project-steps__row').first();
        expect((await row.boundingBox())?.height).toBe(phone ? 44 : 40);
        const cancel = creating.getByRole('button', { name: 'Cancel clone' });
        const hint = creating.getByText(
          /^Keep this window open until setup finishes/,
        );
        expect((await hint.boundingBox())!.y).toBeLessThan(
          (await cancel.boundingBox())!.y,
        );
        // The whole button, not an edge of it: a click would scroll to it.
        await expect(cancel).toBeInViewport({ ratio: 1 });
        await expect(creating.getByRole('button')).toHaveCount(1);
        await cancel.press('Escape');
        await expect(creating).toBeVisible();
        await expect(page.locator('.responsive-sheet-handle')).toHaveCount(0);
        await creating.screenshot({
          path: testInfo.outputPath(`projects-04-${width}-${theme}.png`),
          animations: 'disabled',
        });

        expect(receipt?.phase).toBe('acquiring');
        await page.reload();
        const recovery = page.getByRole('dialog', {
          name: 'Finish setting up Notes API',
        });
        await expect(
          recovery.getByText('This window closed before the clone finished.'),
        ).toBeVisible();
        await expect(
          recovery.getByText(/^Keep this window open/),
        ).toBeVisible();
        await expect(
          recovery.getByRole('button', { name: 'Finish setup' }),
        ).toHaveCount(0);
        await expect(
          recovery.getByRole('button', { name: 'Cancel clone' }),
        ).toBeInViewport({ ratio: 1 });
        await recovery.screenshot({
          path: testInfo.outputPath(`recovery-running-${width}-${theme}.png`),
          animations: 'disabled',
        });
        await recovery.getByRole('button', { name: 'Cancel clone' }).click();
        const stopping = recovery.getByRole('button', { name: 'Stopping…' });
        await expect(stopping).toBeDisabled();
        await expect(stopping).toHaveCSS('opacity', '1');
        expect(await contrastRatio(stopping)).toBeGreaterThanOrEqual(4.5);
        await recovery.screenshot({
          path: testInfo.outputPath(`clone-stopping-${width}-${theme}.png`),
          animations: 'disabled',
        });
        await expect.poll(() => Boolean(finishCancel)).toBe(true);
        finishCancel?.();
        const form = page.getByRole('dialog', {
          name: 'New project',
          exact: true,
        });
        await expect(
          form.getByText('Clone stopped. Nothing was created.'),
        ).toBeVisible();
        await form.screenshot({
          path: testInfo.outputPath(`clone-cancelled-${width}-${theme}.png`),
          animations: 'disabled',
        });

        await startClone();
        await expect(creating.getByText(/^0:[23]\d$/)).toBeVisible();
        receipt = {
          ...receipt!,
          phase: 'failed',
          interrupted: true,
          error: 'The clone stopped when Station restarted.',
        };
        finishClone?.();
        await expect(
          creating.getByText('Stopped when Station restarted.'),
        ).toBeVisible();
        const tryAgain = creating.getByRole('button', { name: 'Try again' });
        const useFolder = creating.getByRole('button', {
          name: 'Use a folder instead',
        });
        if (phone) {
          await tryAgain.focus();
          await page.keyboard.press('Tab');
          await expect(useFolder).toBeFocused();
        }
        await creating.screenshot({
          path: testInfo.outputPath(
            `clone-interrupted-live-${width}-${theme}.png`,
          ),
          animations: 'disabled',
        });
        await page.reload();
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
        if (phone) {
          const primary = recovery.getByRole('button', {
            name: 'Finish setup',
          });
          const secondary = recovery.getByRole('button', {
            name: 'Use a folder instead',
          });
          expect((await aside.boundingBox())!.height).toBeGreaterThanOrEqual(
            44,
          );
          expect((await primary.boundingBox())!.y).toBeLessThan(
            (await secondary.boundingBox())!.y,
          );
          expect((await secondary.boundingBox())!.y).toBeLessThan(
            (await aside.boundingBox())!.y,
          );
          await primary.focus();
          await page.keyboard.press('Tab');
          await expect(secondary).toBeFocused();
          await page.keyboard.press('Tab');
          await expect(aside).toBeFocused();
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
        }
        await recovery.screenshot({
          path: testInfo.outputPath(`projects-05-${width}-${theme}.png`),
          animations: 'disabled',
        });
        await aside.click();
        await expect(
          page.getByRole('dialog', { name: 'New project' }),
        ).toBeVisible();
        await startClone();
        await expect(creating.getByText(/^0:[23]\d$/)).toBeVisible();
        receipt = {
          ...receipt!,
          phase: 'failed',
          error: 'The repository could not be reached.',
        };
        finishClone?.();
        await expect(
          form.getByText("Station couldn't clone this repository."),
        ).toBeVisible();
        await form.getByRole('button', { name: 'Details' }).click();
        await expect(
          form.getByText('The repository could not be reached.'),
        ).toBeVisible();
        await form.screenshot({
          path: testInfo.outputPath(`clone-failed-${width}-${theme}.png`),
          animations: 'disabled',
        });

        await form
          .locator('.new-project-modal__actions')
          .getByRole('button', { name: 'Try again' })
          .click();
        await expect(creating.getByText(/^0:[23]\d$/)).toBeVisible();
        receipt = {
          ...receipt!,
          phase: 'failed',
          error: 'The repository could not be reached.',
        };
        await page.reload();
        finishClone?.();
        await expect(
          recovery.getByText('The repository could not be reached.'),
        ).toBeVisible();
        await expect(
          recovery.getByRole('button', { name: 'Finish setup' }),
        ).toBeEnabled();
        await recovery.screenshot({
          path: testInfo.outputPath(
            `recovery-clone-failed-${width}-${theme}.png`,
          ),
          animations: 'disabled',
        });
        expect(postCount).toBe(4);
      } finally {
        finishCancel?.();
        finishClone?.();
      }
    });

    test(`project creation recovery distinguishes uncertain, created and unreadable at ${width} in ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      let requestId: string | undefined;
      let phase: ProjectCreationRequest['phase'] | 'unreadable' = 'uncertain';
      await page.route('**/api/projects/creation-requests**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        if (path.endsWith('/creation-requests'))
          return route.fulfill({
            json: { success: true, data: { available: true } },
          });
        if (!requestId || !path.endsWith(`/${requestId}`))
          return rejectUnexpectedFixtureRequest(route);
        if (phase === 'unreadable')
          return route.fulfill({
            status: 503,
            json: { success: false, error: 'Unavailable' },
          });
        return route.fulfill({
          json: {
            success: true,
            data: {
              phase,
              requestId,
              projectId: 'fixture-project',
              ...(phase === 'created'
                ? {
                    project: {
                      id: 'fixture-project',
                      slug: 'notes-api',
                      name: 'Notes API',
                    },
                  }
                : {}),
            },
          },
        });
      });
      await page.route('**/api/projects', async (route) => {
        if (route.request().method() === 'GET') return route.continue();
        if (route.request().method() !== 'POST')
          return rejectUnexpectedFixtureRequest(route);
        requestId = route.request().postDataJSON().creationRequestId;
        expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
        return route.abort('failed');
      });
      await page.goto('/projects/new');
      await page.getByRole('radio', { name: /^Start empty/ }).click();
      await page
        .getByRole('textbox', { name: 'Name', exact: true })
        .fill('Notes API');
      await page.getByRole('button', { name: 'Create project' }).click();
      const recovery = page.getByRole('dialog', {
        name: 'Finish setting up Notes API',
      });
      await expect(
        recovery.getByText("Station couldn't confirm the project was created."),
      ).toBeVisible();
      const steps = recovery.getByRole('list', { name: 'Project setup steps' });
      await expect(
        steps.getByRole('img', { name: 'Not confirmed' }),
      ).toBeVisible();
      await expect(
        steps.getByRole('img', { name: "Didn't finish" }),
      ).toHaveCount(0);
      const detail = steps.getByText(
        "Station couldn't confirm the project was created.",
      );
      const warning = steps.getByRole('alert');
      await expect(warning).toHaveText(
        'Could not reach Station. Check the connection, then try again.',
      );
      expect((await warning.boundingBox())?.x).toBe(
        (await detail.boundingBox())?.x,
      );
      await expect(
        recovery.getByRole('button', { name: 'Open project anyway' }),
      ).toHaveCount(0);
      await recovery.screenshot({
        path: testInfo.outputPath(`recovery-unconfirmed-${width}-${theme}.png`),
        animations: 'disabled',
      });
      phase = 'created';
      await page.reload();
      await expect(
        recovery.getByRole('button', { name: 'Open project anyway' }),
      ).toBeVisible();
      await recovery.screenshot({
        path: testInfo.outputPath(`recovery-open-anyway-${width}-${theme}.png`),
        animations: 'disabled',
      });
      phase = 'unreadable';
      await page.reload();
      await expect(
        recovery.getByText("Couldn't read the saved setup."),
      ).toBeVisible();
      await expect(
        recovery.getByRole('button', { name: 'Finish setup' }),
      ).toHaveCount(0);
      await recovery.screenshot({
        path: testInfo.outputPath(`recovery-read-failed-${width}-${theme}.png`),
        animations: 'disabled',
      });
    });
  }
}
