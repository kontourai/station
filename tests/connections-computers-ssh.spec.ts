import type {
  CreateSshEnvironmentInput,
  SshEnvironmentView,
  SshReachabilityEvidence,
} from '@kontourai/station-sdk';
import { expect, type Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';

const PROBE_FAILURE = {
  evidenceVersion: 1,
  level: 'discovered',
  freshness: 'fresh',
  observedAt: '2026-08-20T00:00:00.000Z',
  reachable: false,
  summary: 'Station could not reach box-b: connection refused on port 22.',
  action:
    'Confirm box-b is powered on and reachable on your network, then try again.',
} satisfies SshReachabilityEvidence;

const PROBE_SUCCESS = {
  evidenceVersion: 1,
  level: 'smoke-passed',
  freshness: 'fresh',
  observedAt: '2026-08-20T00:00:05.000Z',
  reachable: true,
  summary:
    'Signed in to casey@box-b.tailnet on port 22 and ran a command there.',
  resolved: {
    hostname: 'box-b.tailnet',
    user: 'casey',
    port: 22,
    identityAgent: 'default',
  },
} satisfies SshReachabilityEvidence;

// Use the signed-in Station shell. Keep each browser's SSH inventory private.
async function seedRoutes(page: Page) {
  const environments: SshEnvironmentView[] = [];
  let probes = 0;
  await page.route(/\/api\/environments\/ssh(?:[/?]|$)/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const respond = (data: unknown, status = 200) =>
      route.fulfill({ status, json: { success: true, data } });
    if (request.method() === 'GET') {
      if (path === '/api/environments/ssh') return respond(environments);
      if (path === '/api/environments/ssh/hosts')
        return respond({ hosts: [], unavailableAliases: [] });
      if (path === '/api/environments/ssh/sessions')
        return respond({
          environments: [],
          unavailable: [],
          authenticationRequired: [],
        });
    }
    if (request.method() === 'POST') {
      if (path === '/api/environments/ssh/probe') {
        expect(request.postDataJSON()).toEqual({ hostAlias: 'box-b' });
        return respond(++probes === 1 ? PROBE_FAILURE : PROBE_SUCCESS);
      }
      if (path === '/api/environments/ssh') {
        const body: CreateSshEnvironmentInput = request.postDataJSON();
        expect(body).toEqual({
          hostAlias: 'box-b',
          remoteProjectPath: '~',
          remotePort: 45001,
        });
        expect(probes).toBe(2);
        expect(environments).toHaveLength(0);
        const created: SshEnvironmentView = {
          profile: {
            schemaVersion: 1,
            id: 'ssh-box-b',
            name: body.hostAlias,
            hostAlias: body.hostAlias,
            remoteProjectPath: body.remoteProjectPath,
            remotePort: body.remotePort ?? 3141,
            launchMode: 'attach',
            environmentId: null,
            hostIdentity: null,
            remoteHome: null,
            verifiedProjectPath: null,
            workerProtocolVersion: null,
            createdAt: '2026-08-20T00:00:10.000Z',
            updatedAt: '2026-08-20T00:00:10.000Z',
            lastConnectedAt: null,
          },
          state: { phase: 'idle' },
        };
        environments.push(created);
        return respond(created, 201);
      }
    }
    return rejectUnexpectedFixtureRequest(route);
  });
}

test.describe('Add a computer — SSH branch', () => {
  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
  });

  test('the chooser offers all three goals and saves once after a successful retry', async ({
    page,
  }) => {
    await page.goto('/connections/computers');
    await expect(
      page.getByRole('heading', { name: 'Computers', level: 1, exact: true }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Add computer' }).click();
    const chooser = page.getByRole('dialog', {
      name: 'What do you want to do?',
    });
    await expect(chooser).toBeVisible();
    await expect(
      chooser.getByRole('button', {
        name: /Connect a device/,
      }),
    ).toBeVisible();
    await expect(
      chooser.getByRole('button', { name: /^Connect a Station/ }),
    ).toBeVisible();
    const delegateOption = chooser.getByRole('button', {
      name: /Run work on another computer over SSH/,
    });
    await expect(delegateOption).toBeVisible();
    await delegateOption.click();

    const dialog = page.getByRole('dialog', {
      name: 'Add SSH computer',
    });
    await expect(dialog).toBeVisible();

    const saveButton = dialog.getByRole('button', { name: 'Save computer' });
    const testButton = dialog.getByRole('button', { name: 'Test connection' });

    // Before any probe: Save is disabled and the dialog says why.
    await expect(saveButton).toBeDisabled();
    await expect(
      dialog.getByText('Test the connection before saving.'),
    ).toBeVisible();

    await dialog.getByPlaceholder('box-b, or 192.168.1.20').fill('box-b');
    await testButton.click();

    // A failing probe renders BOTH the server's summary and its action, in
    // an alert, and Save stays disabled.
    const failureAlert = dialog.getByRole('alert');
    await expect(failureAlert).toContainText(PROBE_FAILURE.summary);
    await expect(failureAlert).toContainText(PROBE_FAILURE.action);
    await expect(saveButton).toBeDisabled();

    await testButton.click();
    const successStatus = dialog
      .getByRole('status')
      .filter({ hasText: 'Reached' });
    await expect(successStatus).toContainText(PROBE_SUCCESS.summary);
    await expect(saveButton).toBeEnabled();

    const options = dialog.getByRole('button', {
      name: 'Name and Station port',
    });
    await expect(options).toHaveAttribute('aria-expanded', 'false');
    await options.click();
    const port = dialog.getByLabel(/Station port on that computer/);
    await port.fill('-1234');
    await expect(port).toHaveValue('-1234');
    await expect(port).toHaveAccessibleDescription(
      'Enter a port from 1 to 65535 or leave it blank.',
    );
    await expect(saveButton).toBeDisabled();
    await options.click();
    await expect(port).toBeHidden();
    await expect(
      dialog.getByText('Enter a port from 1 to 65535 or leave it blank.'),
    ).toBeVisible();
    await expect(saveButton).toBeDisabled();
    await options.click();
    await expect(port).toHaveValue('-1234');
    await port.fill('45001');
    await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(dialog).toBeHidden();

    const row = page
      .locator('.connections-computers__row')
      .filter({ hasText: 'box-b' });
    await expect(row).toBeVisible();
    await expect(row).toContainText('Not connected');
    await page.reload();
    await expect(row).toHaveCount(1);
    await expect(
      row.getByRole('button', { name: 'Connect', exact: true }),
    ).toBeEnabled();
  });
});

test.describe('Add a computer — SSH branch at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test.beforeEach(async ({ page }) => {
    await seedRoutes(page);
  });

  test('the SSH creator fits on a phone and keeps Save disabled after a failed probe', async ({
    page,
  }) => {
    await page.goto('/connections/computers');
    await page.getByRole('button', { name: 'Add computer' }).click();
    await page
      .getByRole('dialog', { name: 'What do you want to do?' })
      .getByRole('button', { name: /Run work on another computer over SSH/ })
      .click();

    const dialog = page.getByRole('dialog', {
      name: 'Add SSH computer',
    });
    await expect(dialog).toBeVisible();
    const saveButton = dialog.getByRole('button', { name: 'Save computer' });
    await expect(saveButton).toBeDisabled();

    await dialog.getByPlaceholder('box-b, or 192.168.1.20').fill('box-b');
    await dialog.getByRole('button', { name: 'Test connection' }).click();

    const failureAlert = dialog.getByRole('alert');
    await expect(failureAlert).toContainText(PROBE_FAILURE.summary);
    await expect(failureAlert).toContainText(PROBE_FAILURE.action);
    await expect(saveButton).toBeDisabled();

    const noHorizontalScroll = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(noHorizontalScroll).toBe(true);

    // At this width the footer wraps and the port field needs to scroll.
    await page.setViewportSize({ width: 360, height: 800 });
    const options = dialog.getByRole('button', {
      name: 'Name and Station port',
    });
    await options.press('Enter');
    await page.keyboard.press('Tab');
    await expect(dialog.getByPlaceholder('Build box')).toBeFocused();
    await page.keyboard.press('Tab');
    const port = dialog.getByLabel(/Station port on that computer/);
    await expect(port).toBeFocused();
    await page.keyboard.type('-2');
    await expect(port).toBeInViewport({ ratio: 0.99 });
    await expect(
      dialog.getByText('Enter a port from 1 to 65535 or leave it blank.'),
    ).toBeInViewport({ ratio: 0.99 });
  });
});
