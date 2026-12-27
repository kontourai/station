import { expect, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { apiJson } from './helpers/live-station-task';
import {
  type StandInStation,
  startStandInStation,
} from './helpers/stand-in-engine';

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
    let station: StandInStation;

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(480_000);
      station = await startStandInStation(testInfo, {
        name: 'sign-in',
        installed: true,
        mode: 'expired',
      });
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      await station?.stop(testInfo);
    });

    test.beforeEach(({ page }) => station.open(page));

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
      await page.goto(station.live.ui);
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
        station.setMode('expired');
        station.clearLog();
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
        expect(station.log()).toEqual([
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
      station.clearLog();
      await startChat(page, 'Work until it stops.');
      const box = chat(page).locator('textarea').last();
      await expect
        .poll(() => station.log(), { timeout: 45_000 })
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
      station.setMode('expired');
      await expect(
        chat(page).getByText(/The agent stopped halfway/),
      ).toBeVisible({ timeout: 45_000 });
      await expect(ownMessage(page, 'Work until it stops.')).toHaveCount(1);
      await expect
        .poll(async () => (await attention(page)).length, { timeout: 15_000 })
        .toBe(1);
      expect(station.log()).toEqual(['said "Work until it stops."', 'refused']);

      await signInFromChat(page);
      await expect(
        chat(page).getByRole('button', { name: 'Send again', exact: true }),
      ).toHaveCount(0);
      await chat(page)
        .getByRole('button', { name: 'Continue', exact: true })
        .first()
        .click();
      await expect
        .poll(() => station.log().filter((line) => line.startsWith('said')), {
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
