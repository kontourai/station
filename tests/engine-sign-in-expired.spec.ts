import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import {
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from '../scripts/run-e2e-suite.mjs';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import {
  allocateLiveStation,
  apiJson,
  type LiveStation,
  prepareLiveStationBuild,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import { pairBrowser } from './live/helpers/station-instance.mjs';

/**
 * An engine's login ends while a chat uses it. The chat says so, the person
 * signs in right there with the provider's code, and the work goes on: nothing
 * is typed again, sent twice or sent out of order. The engine is a stand-in
 * program; no real account or login is near this Station.
 */
test.use({ locale: 'en-US', timezoneId: 'UTC' });
test.describe
  .serial('an engine login that has expired', () => {
    test.setTimeout(240_000);
    let live: LiveStation;
    let root = '';
    const file = (name: string) => join(root, 'bin', 'stand-in', name);
    const setMode = (mode: 'expired' | 'signed-in') =>
      writeFileSync(file('mode'), mode);
    const log = () =>
      readFileSync(file('log'), 'utf8').split('\n').filter(Boolean);

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(480_000);
      // The launcher puts this folder first on the PATH: a real `claude`
      // there would be started instead of the stand-in.
      if (existsSync(join(dirname(process.execPath), 'claude')))
        throw new Error(
          'A real claude is installed beside this Node. Run this spec with a Node that has none.',
        );
      root = mkdtempSync(join(tmpdir(), 'station-sign-in-'));
      const bin = join(root, 'bin');
      for (const folder of ['bin/stand-in', 'user', 'claude', 'codex', 'tmp'])
        mkdirSync(join(root, folder), { recursive: true, mode: 0o700 });
      copyFileSync(
        join(process.cwd(), 'tests/fixtures/stand-in-claude.mjs'),
        join(bin, 'claude'),
      );
      chmodSync(join(bin, 'claude'), 0o755);
      symlinkSync(process.execPath, join(bin, 'node'));
      // What the engine's own login leaves behind; on a Mac Station reads it
      // instead of asking the program.
      writeFileSync(
        join(root, 'claude', '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'stand-in' } }),
        { mode: 0o600 },
      );
      setMode('expired');
      writeFileSync(file('log'), '');

      live = await allocateLiveStation('station-sign-in-home-', 'sign-in');
      await prepareLiveStationBuild(live);
      await startStation(live, false, {
        logFile: testInfo.outputPath(`${live.instance}.log`),
        // Nothing of the person running this: no login, keychain or engine.
        environment: {
          HOME: join(root, 'user'),
          USER: 'station-test',
          LOGNAME: 'station-test',
          CLAUDE_CONFIG_DIR: join(root, 'claude'),
          CODEX_HOME: join(root, 'codex'),
          TMPDIR: join(root, 'tmp'),
          SHELL: '/bin/sh',
          LANG: 'en_US.UTF-8',
          PATH: `${bin}:/usr/bin:/bin`,
          STATION_DISABLE_LOGIN_PATH_RESOLVE: '1',
          STATION_TELEMETRY_TIER: 'off',
        },
      });
      const credential = readE2EOperatorCredential(live.home);
      await seedE2EFirstRunDecision(live.api, credential);
      await seedE2EUsageTelemetryDisclosure(live.api, credential);
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      if (live) await stopStation(live);
      if (testInfo.status !== testInfo.expectedStatus) return;
      if (live)
        rmSync(stationRootForLiveHome(live.home), {
          recursive: true,
          force: true,
        });
      if (root) rmSync(root, { recursive: true, force: true });
    });

    test.beforeEach(async ({ page }) => {
      await pairBrowser(page, {
        root: process.cwd(),
        instance: live.instance,
        serverPort: live.serverPort,
        uiOrigin: live.ui,
      });
      expect(
        await apiJson(page, '/api/feature-previews/chat-workspace', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        }),
      ).toMatchObject({ success: true });
      // The provider's page is not part of this: only its code is.
      await page.context().route(/claude\.ai/, (route) => route.abort());
    });

    const chat = (page: Page) => page.locator('.chat-dock__body').first();
    const ownMessage = (page: Page, text: string) =>
      chat(page).locator('.message.user').filter({ hasText: text });
    const attention = async (page: Page) =>
      (
        await apiJson<{ data: { items: Array<{ failureCode?: string }> } }>(
          page,
          '/api/attention',
        )
      ).data.items;

    async function startChat(page: Page, message: string) {
      await page.goto(live.ui);
      const home = page.getByRole('main');
      const box = home.getByRole('textbox').first();
      await box.fill(message);
      const start = home.getByRole('button', { name: 'Start', exact: true });
      await expect(start).toBeEnabled({ timeout: 30_000 });
      await start.click();
    }

    async function signInFromChat(page: Page) {
      const signIn = chat(page)
        .getByRole('button', { name: 'Sign in', exact: true })
        .first();
      await expect(signIn).toBeVisible({ timeout: 45_000 });
      await expect(
        chat(page)
          .getByText(/Claude Code’s sign-in has expired/)
          .first(),
      ).toBeVisible();
      await signIn.click();
      const sheet = page.getByRole('dialog').last();
      const code = sheet.getByLabel(/Code from/);
      await expect(code).toBeVisible({ timeout: 45_000 });
      await code.fill('good-code');
      await sheet.getByRole('button', { name: 'Finish sign-in' }).click();
      await expect(
        chat(page).getByText('Signed in to Claude Code').first(),
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/sign-in has expired/)).toHaveCount(0);
    }

    for (const [name, viewport] of [
      ['a desktop', { width: 1440, height: 900 }],
      ['a phone', { width: 390, height: 844 }],
    ] as const)
      test(`the refused message goes out again, once, after signing in from the chat on ${name}`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        setMode('expired');
        writeFileSync(file('log'), '');
        // Its login reads signed in, so Station adds the engine by itself.
        await expect
          .poll(
            async () =>
              (
                await apiJson<{ data: Array<{ slug: string }> }>(
                  page,
                  '/api/agents',
                )
              ).data.map(({ slug }) => slug),
            { timeout: 60_000 },
          )
          .toContain('claude');

        await startChat(page, 'What needs doing first?');
        await signInFromChat(page);
        await chat(page)
          .getByRole('button', { name: 'Send again', exact: true })
          .first()
          .click();
        await expect(
          chat(page).getByText('Hello from the stand-in.'),
        ).toBeVisible({ timeout: 45_000 });
        expect(log()).toEqual([
          'said "What needs doing first?"',
          'refused',
          'signed in',
          'said "What needs doing first?"',
          'answered',
        ]);
        await expect.poll(() => attention(page)).toEqual([]);
      });

    test('work cut off halfway goes on, and waiting messages follow in their order', async ({
      page,
    }) => {
      writeFileSync(file('log'), '');
      await startChat(page, 'Work until it stops.');
      const box = chat(page).locator('textarea').last();
      await expect
        .poll(() => log(), { timeout: 45_000 })
        .toEqual(['said "Work until it stops."']);
      for (const [index, message] of [
        'Then the second.',
        'Then the third.',
      ].entries()) {
        await box.fill(message);
        // For a moment after a start the box says "You can send once this chat
        // opens" and Enter keeps the text: wait for Send, as a person would.
        await expect(
          chat(page)
            .locator('.chat-input__submit-controls')
            .getByRole('button')
            .last(),
        ).toBeEnabled({ timeout: 15_000 });
        await box.press('Enter');
        await expect(
          chat(page).getByRole('button', {
            name: `Queue · ${index + 1} pending`,
          }),
        ).toBeVisible();
      }
      setMode('expired');
      await expect(
        chat(page).getByText(/The agent stopped halfway/),
      ).toBeVisible({ timeout: 45_000 });
      await expect(ownMessage(page, 'Work until it stops.')).toHaveCount(1);
      await expect
        .poll(async () => (await attention(page)).length, { timeout: 15_000 })
        .toBe(1);
      expect(log()).toEqual(['said "Work until it stops."', 'refused']);

      await signInFromChat(page);
      await expect(
        chat(page).getByRole('button', { name: 'Send again', exact: true }),
      ).toHaveCount(0);
      await chat(page)
        .getByRole('button', { name: 'Continue', exact: true })
        .first()
        .click();
      await expect
        .poll(() => log().filter((line) => line.startsWith('said')), {
          timeout: 60_000,
        })
        .toEqual([
          'said "Work until it stops."',
          expect.stringContaining('continue from where you stopped.'),
          'said "Then the second."',
          'said "Then the third."',
        ]);
      await expect(
        chat(page).getByText('Continued after signing in'),
      ).toBeVisible();
      await expect(ownMessage(page, 'Work until it stops.')).toHaveCount(1);
      await expect(ownMessage(page, 'Then the third.')).toHaveCount(1);
      await expect.poll(() => attention(page)).toEqual([]);
    });
  });
