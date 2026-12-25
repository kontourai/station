/** S3 browser evidence: real pairing routes, private registry, consent listener and per-action step-up,
 * HTTP admission and Chromium WebAuthn. The surrounding shell mounts the actual
 * PairedDevicesPanel, keeping this journey independent of provider availability. */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import type { BrowserContext, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { execFileSyncBounded } from '../scripts/lib/bounded-capture.mjs';
import { contrastRatio, paintLuminance } from './helpers/color-contrast';
import { test } from './helpers/fixture-audit';

const run = promisify(execFile);

test('paired browser signs in and changes access only after consent-origin passkey step-up', async ({
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  const home = mkdtempSync(join(tmpdir(), 'station-operator-s3-browser-'));
  // The CLI refuses a home that has files and no schema mark.
  ensureStationHomeSchemaSync(home);
  let fixture: ChildProcess | undefined;
  const contexts: BrowserContext[] = [];

  const retainCapture = (name: string) => {
    const directory = process.env.STATION_UI_REVIEW_SCREENSHOT_DIR;
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    copyFileSync(testInfo.outputPath(name), join(directory, name));
  };

  async function captureConsentState(page: Page, state: string) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator('main')).toBeVisible();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        const name = `consent-match-number-${state}-${width}-${colorScheme}.png`;
        await page.screenshot({ path: testInfo.outputPath(name) });
        retainCapture(name);
      }
    }
  }

  try {
    execFileSyncBounded(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        join(home, 'key.pem'),
        '-out',
        join(home, 'cert.pem'),
        '-subj',
        '/CN=localhost',
        '-days',
        '1',
      ],
      { windowsHide: true, stdio: 'pipe' },
    );
    fixture = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        resolve(
          'src-server/__test-utils__/operator-session-browser-fixture.ts',
        ),
        home,
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          STATION_HOME: home,
          STATION_INSTANCE: 'operator-s3-browser',
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      },
    );
    let output = '';
    const retain = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-64 * 1024);
    };
    fixture.stdout!.on('data', retain);
    fixture.stderr!.on('data', retain);
    const ready = await new Promise<{
      appOrigin: string;
      consentOrigin: string;
      cliOrigin: string;
    }>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(new Error(`Operator session fixture timed out: ${output}`)),
        60_000,
      );
      fixture!.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      fixture!.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Operator session fixture exited ${code}: ${output}`));
      });
      fixture!.once('message', (message) => {
        clearTimeout(timer);
        resolve(
          message as {
            appOrigin: string;
            consentOrigin: string;
            cliOrigin: string;
          },
        );
      });
    });
    const { appOrigin, consentOrigin, cliOrigin } = ready;
    const operator = JSON.parse(
      readFileSync(join(home, 'security/environment.json'), 'utf8'),
    ) as { credential: string };
    async function host(method: string, path: string, body?: unknown) {
      const response = await fetch(`${cliOrigin}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${operator.credential}`,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(response.ok, `${method} ${path}`).toBe(true);
      return response.json();
    }
    async function pair(name: string) {
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 390, height: 844 },
      });
      contexts.push(context);
      const offer = await host('POST', '/api/pairing/offers', {
        endpoint: appOrigin,
        scope: 'orchestration:read',
      });
      const requested = await context.request.post(
        `${appOrigin}/.well-known/station/v1/pairing/request`,
        {
          headers: { Origin: appOrigin },
          data: {
            offerId: offer.offerId,
            proof: offer.challenge,
            deviceName: name,
            showsMatchNumber: true,
          },
        },
      );
      expect(requested.status()).toBe(202);
      const pending = await requested.json();
      expect(pending.matchNumber).toMatch(/^[0-9]{6}$/);
      await host('POST', `/api/pairing/requests/${pending.requestId}/confirm`, {
        matchNumber: pending.matchNumber,
      });
      const exchanged = await context.request.post(
        `${appOrigin}/.well-known/station/v1/pairing/exchange`,
        {
          headers: { Origin: appOrigin },
          data: {
            offerId: offer.offerId,
            proof: offer.challenge,
            requestId: pending.requestId,
            delivery: 'browser-cookie',
          },
        },
      );
      expect(exchanged.status()).toBe(200);
      const result = await exchanged.json();
      expect(result.credential).toBeUndefined();
      expect(
        (await context.cookies()).some((cookie) =>
          cookie.name.startsWith('__Host-station-device'),
        ),
      ).toBe(true);
      return { context, device: result.device };
    }
    const first = await pair('Operator browser');
    const second = await pair('Second browser');
    const page = await first.context.newPage();
    await page.goto(appOrigin);
    await expect(
      page.getByRole('link', { name: 'Sign in as operator' }),
    ).toBeVisible();
    await expect(page.getByText('Second browser', { exact: true })).toHaveCount(
      0,
    );
    await page.screenshot({
      path: testInfo.outputPath('paired-before-sign-in.png'),
      fullPage: true,
    });
    retainCapture('paired-before-sign-in.png');

    const ceremony = await first.context.newPage();
    const cdp = await first.context.newCDPSession(ceremony);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send(
      'WebAuthn.addVirtualAuthenticator',
      {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      },
    );
    await ceremony.goto(`${consentOrigin}/operator/passkeys/enroll`);
    const opened = ceremony.waitForResponse(
      (response) =>
        response.url().endsWith('/enroll/requests') &&
        response.request().method() === 'POST',
    );
    await ceremony.getByRole('button', { name: 'Start', exact: true }).click();
    const request = await (await opened).json();
    const approved = await run(
      process.execPath,
      [
        '--import',
        'tsx',
        resolve('scripts/station-cli.ts'),
        'environment',
        'operator',
        'passkeys',
        'approve',
        request.code,
        '--device',
        first.device.id,
        `--api-base=${cliOrigin}`,
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          STATION_HOME: home,
          STATION_INSTANCE: 'operator-s3-browser',
        },
        windowsHide: true,
        timeout: 60_000,
        maxBuffer: 1024 * 1024,
      },
    );
    expect(approved.stderr).not.toContain('Error:');
    await ceremony
      .getByRole('textbox', { name: 'Name this passkey' })
      .fill('Browser test key');
    await ceremony
      .getByRole('button', { name: 'Create passkey', exact: true })
      .click();
    await expect(
      ceremony.getByText('Passkey saved.', { exact: true }),
    ).toBeVisible();
    await ceremony.goto(`${consentOrigin}/operator/sign-in`);
    await ceremony.screenshot({
      path: testInfo.outputPath('consent-sign-in.png'),
      fullPage: true,
    });
    retainCapture('consent-sign-in.png');
    await ceremony
      .getByRole('button', { name: 'Sign in with passkey' })
      .click();
    await expect(ceremony.getByRole('status')).toContainText('Signed in.');
    await expect(page.getByText('Second browser', { exact: true })).toBeVisible(
      { timeout: 30_000 },
    );
    await expect(
      page.getByRole('button', { name: 'Remove Second browser', exact: true }),
    ).toBeEnabled();
    await page
      .getByRole('heading', { name: 'Paired devices', exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath('paired-after-sign-in.png'),
      fullPage: true,
    });
    retainCapture('paired-after-sign-in.png');
    const pairingOffer = await host('POST', '/api/pairing/offers', {
      endpoint: appOrigin,
      scope: 'orchestration:read coding:exec approval:full-access',
    });
    const pairingRequest = await first.context.request.post(
      `${appOrigin}/.well-known/station/v1/pairing/request`,
      {
        headers: { Origin: appOrigin },
        data: {
          offerId: pairingOffer.offerId,
          proof: pairingOffer.challenge,
          deviceName: 'New browser',
          showsMatchNumber: true,
        },
      },
    );
    expect(pairingRequest.status()).toBe(202);
    const pendingPairing = await pairingRequest.json();
    const pairingPage = await first.context.newPage();
    await pairingPage.goto(`${appOrigin}/pairing-fixture`);
    await expect(pairingPage.getByText(/New browser asks for/)).toBeVisible();
    await pairingPage
      .getByRole('button', { name: 'Continue', exact: true })
      .click();
    const pairingReview = pairingPage.getByRole('link', {
      name: 'Review and confirm with passkey',
    });
    await expect(pairingReview).toBeVisible();
    const deviceName = pairingPage.getByText('Second browser', { exact: true });
    await expect(deviceName).toBeVisible();
    for (const width of [390, 1440]) {
      for (const theme of ['light', 'dark']) {
        await pairingPage.setViewportSize({
          width,
          height: width === 390 ? 844 : 900,
        });
        await pairingPage.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        expect(
          await pairingPage.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        const name = `pairing-review-${width}-${theme}.png`;
        await pairingPage.screenshot({
          path: testInfo.outputPath(name),
          fullPage: true,
          // Device row backgrounds transition after the text changes theme.
          animations: 'disabled',
        });
        expect((await paintLuminance(deviceName)) > 0.5, name).toBe(
          theme === 'light',
        );
        for (const text of [
          pairingReview,
          deviceName,
          pairingPage.getByText('Never used', { exact: true }),
        ]) {
          await expect(text).toBeVisible();
          expect(await contrastRatio(text), name).toBeGreaterThanOrEqual(4.5);
        }
        retainCapture(name);
      }
    }
    const reviewUrl = await pairingReview.getAttribute('href');
    expect(reviewUrl).toBeTruthy();
    const pairingConsent = await first.context.newPage();
    const pairingCdp = await first.context.newCDPSession(pairingConsent);
    await pairingCdp.send('WebAuthn.enable');
    const { authenticatorId: pairingAuthenticator } = await pairingCdp.send(
      'WebAuthn.addVirtualAuthenticator',
      {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      },
    );
    const pairingKeys = await cdp.send('WebAuthn.getCredentials', {
      authenticatorId,
    });
    for (const credential of pairingKeys.credentials)
      await pairingCdp.send('WebAuthn.addCredential', {
        authenticatorId: pairingAuthenticator,
        credential,
      });
    await pairingConsent.goto(reviewUrl!);
    await expect(
      pairingConsent.getByText(/Approve access for “New browser”/),
    ).toBeVisible();
    const beforePairing = await host('GET', '/api/pairing/requests');
    expect(
      beforePairing.requests.find(
        (entry: { requestId: string }) =>
          entry.requestId === pendingPairing.requestId,
      ).status,
    ).toBe('pending');
    const numberField = pairingConsent.getByRole('textbox', {
      name: 'Number shown on the device',
    });
    await expect(numberField).toHaveValue('');
    await expect(pairingConsent.locator('main')).not.toContainText(
      pendingPairing.matchNumber,
    );
    const confirmPairing = pairingConsent.getByRole('button', {
      name: 'Approve',
      exact: true,
    });
    await expect(numberField).toHaveAccessibleDescription(
      'Type the six digits “New browser” shows. A different number turns the request down.',
    );
    await captureConsentState(pairingConsent, 'empty');
    await numberField.fill('4829');
    await numberField.press('Enter');
    await expect(pairingConsent.getByRole('alert')).toContainText(
      'Type all six digits',
    );
    await expect(numberField).toBeFocused();
    await captureConsentState(pairingConsent, 'incomplete');
    await numberField.fill('482 913');
    await expect(numberField).toHaveValue('482913');
    const cells = pairingConsent.locator('.match-cell');
    await expect(cells).toHaveText(['4', '8', '2', '9', '1', '3']);
    const boxes = await cells.evaluateAll((elements) =>
      elements.map((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
    for (const box of boxes) {
      expect(box.y).toBe(boxes[0]!.y);
      expect(box.width).toBe(40);
      expect(box.height).toBe(48);
    }
    expect(boxes[1]!.x - boxes[0]!.x).toBe(44);
    expect(boxes[3]!.x - boxes[2]!.x).toBe(52);
    await captureConsentState(pairingConsent, 'typed');
    await numberField.fill('4829137');
    await expect(numberField).toHaveValue('');
    await confirmPairing.click();
    await expect(pairingConsent.getByRole('alert')).toHaveText(
      'That’s more than six digits.',
    );
    await numberField.fill(pendingPairing.matchNumber);
    await numberField.press('Enter');
    await expect(confirmPairing).toBeFocused();
    await pairingConsent.keyboard.press('Enter');
    await expect(pairingConsent.getByRole('status')).toContainText('Applied.');
    await captureConsentState(pairingConsent, 'approved');
    const afterPairing = await host('GET', '/api/pairing/requests');
    expect(
      afterPairing.requests.find(
        (entry: { requestId: string }) =>
          entry.requestId === pendingPairing.requestId,
      ).status,
    ).toBe('confirmed');
    await expect(
      pairingPage.getByText('Approval is pending passkey confirmation.'),
    ).toHaveCount(0);
    for (const state of [
      'mismatch',
      'cancelled',
      'decided',
      'session-ended',
    ] as const) {
      const offer = await host('POST', '/api/pairing/offers', {
        endpoint: appOrigin,
        scope: 'orchestration:read',
      });
      const requester = await first.context.request.post(
        `${appOrigin}/.well-known/station/v1/pairing/request`,
        {
          headers: { Origin: appOrigin },
          data: {
            offerId: offer.offerId,
            proof: offer.challenge,
            deviceName: 'Sample browser',
            showsMatchNumber: true,
          },
        },
      );
      expect(requester.status()).toBe(202);
      const pending = await requester.json();
      const requestPath = `/api/pairing/requests/${pending.requestId}`;
      const staged = await first.context.request.post(
        `${appOrigin}${requestPath}/confirm`,
        { headers: { Origin: appOrigin }, data: {} },
      );
      expect(staged.status()).toBe(202);
      const { transaction } = await staged.json();
      await pairingConsent.goto(transaction.reviewUrl);
      await expect(numberField).toHaveValue('');
      if (state === 'cancelled') {
        await pairingConsent.getByRole('button', { name: 'Cancel' }).click();
        await expect(pairingConsent.getByRole('status')).toContainText(
          'Cancelled. Nothing changed. The request is still waiting in Station.',
        );
        const inventory = await host('GET', '/api/pairing/requests');
        expect(inventory.requests).toContainEqual(
          expect.objectContaining({
            requestId: pending.requestId,
            status: 'pending',
          }),
        );
        await host('DELETE', requestPath);
      } else {
        if (state === 'decided') await host('DELETE', requestPath);
        if (state === 'session-ended') {
          // The route harness covers the actual session change during the
          // provider await. Supply that response here to capture its result.
          await pairingConsent.route(
            `${transaction.reviewUrl}/decide`,
            (route) =>
              route.fulfill({ status: 409, json: { error: 'session_ended' } }),
            { times: 1 },
          );
        }
        const typed =
          state === 'mismatch'
            ? pending.matchNumber === '482913'
              ? '482914'
              : '482913'
            : pending.matchNumber;
        await numberField.fill(typed);
        await confirmPairing.click();
        if (state === 'mismatch') {
          const consequence = pairingConsent.getByRole('alert');
          await expect(consequence.getByRole('heading')).toHaveText(
            'Number didn’t match',
          );
          await expect(consequence).toContainText(
            'The request from Sample browser was turned down. If it’s your device, ask for access again on it. It will show a new number.',
          );
        } else {
          await expect(pairingConsent.getByRole('status')).toHaveText(
            state === 'decided'
              ? 'That request has already been decided or has expired. Nothing was changed.'
              : 'Your operator session ended; sign in again. Nothing was applied.',
          );
        }
        if (state === 'session-ended') await host('DELETE', requestPath);
      }
      await captureConsentState(pairingConsent, state);
    }
    const advancedKeys = await pairingCdp.send('WebAuthn.getCredentials', {
      authenticatorId: pairingAuthenticator,
    });
    for (const credential of advancedKeys.credentials) {
      await cdp.send('WebAuthn.removeCredential', {
        authenticatorId,
        credentialId: credential.credentialId,
      });
      await cdp.send('WebAuthn.addCredential', { authenticatorId, credential });
    }
    await pairingPage.close();
    await pairingConsent.close();
    async function hostInventory() {
      const result = await run(
        process.execPath,
        [
          '--import',
          'tsx',
          resolve('scripts/station-cli.ts'),
          'environment',
          'access',
          'devices',
          '--json',
          `--api-base=${cliOrigin}`,
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            STATION_HOME: home,
            STATION_INSTANCE: 'operator-s3-browser',
          },
          windowsHide: true,
          timeout: 60_000,
          maxBuffer: 1024 * 1024,
        },
      );
      const inventory = JSON.parse(result.stdout) as {
        devices: { id: string; scopes: string[] }[];
      };
      expect(Array.isArray(inventory.devices)).toBe(true);
      return {
        devices: inventory.devices.map((device) => ({
          id: device.id,
          scope: device.scopes.join(' '),
        })),
      };
    }
    await page
      .getByRole('button', {
        name: 'Change access for Second browser',
        exact: true,
      })
      .click();
    await page.getByRole('checkbox', { name: /Skip approval prompts/ }).check();
    const popup = first.context.waitForEvent('page');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    const review = await popup;
    await review.waitForURL(`${consentOrigin}/consent/**`);
    const stepCdp = await first.context.newCDPSession(review);
    await stepCdp.send('WebAuthn.enable');
    const { authenticatorId: stepId } = await stepCdp.send(
      'WebAuthn.addVirtualAuthenticator',
      {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      },
    );
    const keys = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    for (const credential of keys.credentials)
      await stepCdp.send('WebAuthn.addCredential', {
        authenticatorId: stepId,
        credential,
      });
    await expect(
      review.getByRole('heading', { name: 'Review access change' }),
    ).toBeVisible();
    await expect(
      review.getByText(/Change access for “Second browser”/),
    ).toBeVisible();
    await expect(review.getByText(/Full access allows/)).toBeVisible();
    await review.screenshot({
      path: testInfo.outputPath('consent-step-up-review.png'),
      fullPage: true,
    });
    retainCapture('consent-step-up-review.png');
    const before = await hostInventory();
    expect(
      before.devices.find(
        (device: { id: string }) => device.id === second.device.id,
      )!.scope,
    ).not.toContain('approval:full-access');
    await review.getByRole('button', { name: 'Confirm with passkey' }).click();
    await expect(review.getByRole('status')).toContainText('Applied.');
    await expect(review.getByRole('button')).toHaveCount(0);
    const changed = await hostInventory();
    expect(
      changed.devices.find(
        (device: { id: string }) => device.id === second.device.id,
      )!.scope,
    ).toContain('approval:full-access');
    await expect(
      page.getByRole('link', { name: 'Review access change' }),
    ).toHaveCount(0, { timeout: 30_000 });
    await page.screenshot({
      path: testInfo.outputPath('paired-after-step-up.png'),
      fullPage: true,
    });
    retainCapture('paired-after-step-up.png');

    // Cancel closes the server transaction and the initiating panel without WebAuthn.
    await page
      .getByRole('button', { name: 'Remove Second browser', exact: true })
      .click();
    const cancelPopup = first.context.waitForEvent('page');
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    const cancelReview = await cancelPopup;
    await cancelReview.waitForURL(`${consentOrigin}/consent/**`);
    await cancelReview
      .getByRole('button', { name: 'Cancel', exact: true })
      .click();
    await expect(cancelReview.getByRole('status')).toContainText(
      'Cancelled. Nothing changed.',
    );
    await expect(page.getByRole('alert')).toContainText(
      'Cancelled. Nothing was applied.',
      { timeout: 30_000 },
    );
    await expect(
      page.getByRole('link', { name: 'Review access change' }),
    ).toHaveCount(0);
    expect(await hostInventory()).toEqual(changed);
    await expect(cancelReview.getByRole('button')).toHaveCount(0);
    await cancelReview.screenshot({
      path: testInfo.outputPath('consent-step-up-cancelled.png'),
      fullPage: true,
    });
    retainCapture('consent-step-up-cancelled.png');

    // The same paired browser cannot make a second change without new UV.
    await page
      .getByRole('button', {
        name: 'Change access for Second browser',
        exact: true,
      })
      .click();
    await page
      .getByRole('checkbox', { name: /Skip approval prompts/ })
      .uncheck();
    const secondPopup = first.context.waitForEvent('page');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    const refusedReview = await secondPopup;
    await refusedReview.waitForURL(`${consentOrigin}/consent/**`);
    const refusedCdp = await first.context.newCDPSession(refusedReview);
    await refusedCdp.send('WebAuthn.enable');
    const { authenticatorId: refusedId } = await refusedCdp.send(
      'WebAuthn.addVirtualAuthenticator',
      {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: false,
          automaticPresenceSimulation: true,
        },
      },
    );
    const updatedKeys = await stepCdp.send('WebAuthn.getCredentials', {
      authenticatorId: stepId,
    });
    for (const credential of updatedKeys.credentials)
      await refusedCdp.send('WebAuthn.addCredential', {
        authenticatorId: refusedId,
        credential,
      });
    await refusedCdp.send('WebAuthn.setUserVerified', {
      authenticatorId: refusedId,
      isUserVerified: false,
    });
    await refusedReview
      .getByRole('button', { name: 'Confirm with passkey' })
      .click();
    await expect(refusedReview.getByRole('status')).toContainText(
      /refused|cancelled|not allowed|timed out/i,
      { timeout: 140_000 },
    );
    await expect(refusedReview.getByRole('button')).toHaveCount(0);
    const unchanged = await hostInventory();
    expect(
      unchanged.devices.find(
        (device: { id: string }) => device.id === second.device.id,
      )!.scope,
    ).toBe(
      changed.devices.find(
        (device: { id: string }) => device.id === second.device.id,
      )!.scope,
    );

    const operatorCookie = (await first.context.cookies()).find(
      (cookie) => cookie.name === '__Host-station-operator',
    );
    expect(operatorCookie).toBeDefined();
    const mutationUrl = `${appOrigin}/api/pairing/devices/${first.device.id}/scope`;
    const mutationInput = {
      headers: { Origin: appOrigin },
      data: {
        scope: ['orchestration:read'],
        expectedScope: first.device.scope,
      },
    };
    const withoutOperatorCookie = await second.context.request.post(
      mutationUrl,
      mutationInput,
    );
    expect(withoutOperatorCookie.status()).toBe(403);
    const noCookieBody = await withoutOperatorCookie.json();
    expect(noCookieBody).toMatchObject({
      error: { code: 'insufficient_scope' },
    });
    await second.context.addCookies([operatorCookie!]);
    const refused = await second.context.request.get(
      `${appOrigin}/api/pairing/devices`,
      { headers: { Origin: appOrigin } },
    );
    expect(refused.status()).toBe(403);
    expect(await refused.json()).toMatchObject({
      error: { code: 'operator_session_required' },
    });
    const refusedMutation = await second.context.request.post(
      mutationUrl,
      mutationInput,
    );
    expect(refusedMutation.status()).toBe(403);
    const copiedCookieBody = await refusedMutation.json();
    expect(copiedCookieBody).toMatchObject({
      error: { code: 'operator_session_required' },
    });
    expect(copiedCookieBody.error.code).not.toBe(noCookieBody.error.code);
    expect(await hostInventory()).toEqual(unchanged);
    const unprivileged = await second.context.newPage();
    await unprivileged.goto(appOrigin);
    await expect(
      unprivileged.getByRole('link', { name: 'Sign in as operator' }),
    ).toBeVisible();
    await expect(
      unprivileged.getByText('Operator browser', { exact: true }),
    ).toHaveCount(0);
    await unprivileged
      .getByRole('heading', { name: 'Paired devices', exact: true })
      .scrollIntoViewIfNeeded();
    await unprivileged.screenshot({
      path: testInfo.outputPath('other-browser-refused.png'),
      fullPage: true,
    });
    retainCapture('other-browser-refused.png');
    await host('DELETE', `/api/pairing/devices/${first.device.id}`);
    await expect(
      page.getByText(
        "This device's access to this Station needs review. Reconnect it, then try again.",
        { exact: true },
      ),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Second browser', { exact: true })).toHaveCount(
      0,
    );
  } finally {
    for (const context of contexts) await context.close();
    if (fixture && fixture.exitCode === null) {
      const exited = new Promise<void>((resolve) =>
        fixture!.once('exit', () => resolve()),
      );
      fixture.kill('SIGTERM');
      await exited;
    }
    rmSync(home, { recursive: true, force: true });
  }
});
