import type { SshEnvironmentView } from '@kontourai/station-sdk';
import { expect, type Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';
import {
  installVisualViewportFixture,
  setVisualViewport,
} from './helpers/visual-viewport';

const connected = {
  phase: 'connected',
  localUrl: 'http://127.0.0.1:43141',
  instanceId: 'remote-instance',
  sha: 'a'.repeat(40),
  bootId: 'boot-1',
  connectedAt: '2026-07-18T00:00:00.000Z',
} as const;

function environment(): SshEnvironmentView {
  return {
    profile: {
      schemaVersion: 1,
      id: 'remote-1',
      name: 'Home media',
      hostAlias: 'home-media',
      remoteProjectPath: '~/code/project',
      remotePort: 45001,
      launchMode: 'attach',
      environmentId: 'environment-1',
      hostIdentity: 'ssh:host-1',
      remoteHome: '/home/casey',
      verifiedProjectPath: '/home/casey/code/project',
      workerProtocolVersion: 1,
      createdAt: connected.connectedAt,
      updatedAt: connected.connectedAt,
      lastConnectedAt: connected.connectedAt,
    },
    state: connected,
  };
}

// Keep the suite's signed-in Station shell and replace only the SSH transport.
async function seedRoutes(page: Page, target?: SshEnvironmentView) {
  const actions: string[] = [];
  await page.route(/\/api\/environments\/ssh(?:[/?]|$)/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const respond = (data: unknown) =>
      route.fulfill({ json: { success: true, data } });
    if (request.method() === 'GET') {
      if (path === '/api/environments/ssh')
        return respond(target ? [target] : []);
      if (path === '/api/environments/ssh/hosts')
        return respond({ hosts: [], unavailableAliases: [] });
      if (path === '/api/environments/ssh/sessions')
        return respond({
          environments: [],
          unavailable: [],
          authenticationRequired: [],
        });
    }
    if (target && request.method() === 'POST') {
      const prefix = `/api/environments/ssh/${target.profile.id}/`;
      if (path === `${prefix}connect` || path === `${prefix}disconnect`) {
        const action = path.slice(prefix.length);
        actions.push(action);
        target.state =
          action === 'connect'
            ? { ...connected, bootId: 'boot-2' }
            : { phase: 'disconnected', reason: 'stopped' };
        return respond(target);
      }
    }
    return rejectUnexpectedFixtureRequest(route);
  });
  return actions;
}

test.describe('SSH execution environments', () => {
  test('the SSH creator explains key selection, returns focus and fits above a phone keyboard', async ({
    page,
  }) => {
    await seedRoutes(page);
    await installVisualViewportFixture(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/connections/computers');

    const addComputer = page.getByRole('button', {
      name: 'Add computer',
      exact: true,
    });
    const sshGoal = page.getByRole('button', {
      name: /Run work on another computer over SSH/,
    });
    const dialog = page.getByRole('dialog', {
      name: 'Add SSH computer',
    });
    await addComputer.focus();
    await page.keyboard.press('Enter');
    await sshGoal.focus();
    await page.keyboard.press('Enter');
    await expect(
      dialog.getByText(/The user, port and key come from that SSH config/),
    ).toBeVisible();
    await expect(dialog.getByLabel(/private key/i)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(addComputer).toBeFocused();

    await addComputer.click();
    await sshGoal.click();
    await dialog.getByPlaceholder('box-b, or 192.168.1.20').fill('home-media');
    const projectFolder = dialog.getByPlaceholder('~/code/my-project');
    await projectFolder.fill('~/dev/github/kontourai/station');
    await page.setViewportSize({ width: 390, height: 844 });
    await setVisualViewport(page, 430);
    const submit = dialog.getByRole('button', { name: 'Save computer' });
    await expect(submit).toBeDisabled();
    await expect(submit).toBeInViewport();
    await expect
      .poll(() => dialog.evaluate((node) => node.getBoundingClientRect().top))
      .toBeGreaterThanOrEqual(0);
    await expect
      .poll(() =>
        dialog.evaluate((node) => node.getBoundingClientRect().bottom),
      )
      .toBeLessThanOrEqual(431);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });

  test('a denied removal names the refused change and keeps the computer', async ({
    page,
  }) => {
    const target = environment();
    await seedRoutes(page, target);
    let attempts = 0;
    await page.route(
      `**/api/environments/ssh/${target.profile.id}`,
      async (route) => {
        if (route.request().method() !== 'DELETE')
          return rejectUnexpectedFixtureRequest(route);
        attempts++;
        await route.fulfill({
          status: 403,
          json: { success: false, error: 'Internal refusal detail' },
        });
      },
    );
    await page.goto('/connections/computers');
    const row = page
      .locator('.connections-computers__row')
      .filter({ hasText: target.profile.name });
    await row.getByText('Manage computer', { exact: true }).click();
    const remove = row.getByRole('button', { name: 'Remove this computer' });
    await remove.click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove computer?' });
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveText(
      'Station refused to remove the selected computer.',
    );
    await page.keyboard.press('Escape');
    await expect(remove).toBeFocused();
    await expect(row.getByRole('button', { name: 'Stop' })).toBeEnabled();
    expect(attempts).toBe(1);
  });

  for (const width of [390, 1440]) {
    test.describe(`touch at ${width}px`, () => {
      test.use({
        hasTouch: true,
        viewport: { width, height: width === 390 ? 844 : 900 },
      });

      test('Stop and Resume each act once on the saved computer across reload', async ({
        page,
      }) => {
        const actions = await seedRoutes(page, environment());
        await page.goto('/connections/computers');
        await expect(
          page.getByRole('heading', {
            name: 'Computers',
            level: 1,
            exact: true,
          }),
        ).toBeVisible();
        const row = page
          .locator('.connections-computers__row')
          .filter({ hasText: 'Home media' });
        const state = row.locator('.connections-computers__state');
        await expect(row).toHaveCount(1);
        await expect(row).toContainText('home-media');
        await expect(state).toHaveText('Ready');
        await expect(
          page.getByRole('button', { name: 'Add computer', exact: true }),
        ).toBeVisible();
        await expect(page.getByText(connected.localUrl)).toHaveCount(0);
        await expect(
          row.locator('.page-row__control').getByRole('button'),
        ).toHaveCount(1);
        const manage = row.getByText('Manage computer', { exact: true });
        await manage.tap();
        const remove = row.getByRole('button', {
          name: 'Remove this computer',
        });
        await remove.tap();
        const confirmation = page.getByRole('alertdialog', {
          name: 'Remove computer?',
        });
        const cancel = confirmation.getByRole('button', { name: 'Cancel' });
        await expect(cancel).toBeFocused();
        await cancel.tap();
        await expect(confirmation).toHaveCount(0);
        await manage.tap();
        const stop = row.getByRole('button', { name: 'Stop', exact: true });
        expect((await stop.boundingBox())?.height).toBeGreaterThanOrEqual(
          MIN_TOUCH_TARGET_PX,
        );
        await stop.tap();
        await expect(state).toHaveText('Stopped');
        await page.reload();
        await expect(state).toHaveText('Stopped');
        await expect(row).toContainText(
          'Starting a Task here reconnects automatically.',
        );
        const resume = row.getByRole('button', { name: 'Resume', exact: true });
        expect((await resume.boundingBox())?.height).toBeGreaterThanOrEqual(
          MIN_TOUCH_TARGET_PX,
        );
        await resume.tap();
        await expect(state).toHaveText('Ready');
        await expect(stop).toBeEnabled();
        expect(actions).toEqual(['disconnect', 'connect']);
        await page
          .getByRole('button', { name: 'Add computer', exact: true })
          .tap();
        await page
          .getByRole('button', {
            name: /Run work on another computer over SSH/,
          })
          .tap();
        const dialog = page.getByRole('dialog', {
          name: 'Add SSH computer',
        });
        for (const name of ['Cancel', 'Test connection', 'Save computer']) {
          const button = dialog.getByRole('button', { name, exact: true });
          await expect(button).toBeInViewport();
          expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(
            MIN_TOUCH_TARGET_PX,
          );
        }
      });
    });
  }
});
