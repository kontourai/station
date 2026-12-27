import { expect } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import {
  type StandInStation,
  startStandInStation,
} from './helpers/stand-in-engine';

/**
 * A new Station with no engine: from a typed message to its first answer. The
 * person types once, installs, signs in and starts; nothing else is asked, and
 * the message goes out once. Later the same engine refuses its sign-in, and
 * that is one entry that needs the person, mended where it is said. Installer
 * and engine are stand-ins; no real account or vendor is reached.
 */
test.use({ locale: 'en-US', timezoneId: 'UTC' });
test.describe
  .serial('a first start with nothing installed', () => {
    test.setTimeout(240_000);
    let station: StandInStation;
    const MESSAGE = 'What needs doing first?';

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(480_000);
      station = await startStandInStation(testInfo, {
        name: 'first-start',
        installed: false,
        mode: 'signed-out',
      });
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      await station?.stop(testInfo);
    });

    test.beforeEach(({ page }) => station.open(page));

    test('type, install, sign in, start: four presses and the code', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(station.live.ui);
      const home = page.getByRole('main');
      const box = home.getByRole('textbox').first();
      await box.fill(MESSAGE);

      await home.getByRole('button', { name: 'Install Claude Code' }).click();
      const dialog = page.getByRole('dialog').last();
      await dialog
        .getByRole('button', { name: 'Install', exact: true })
        .click();

      // Installing was the choice: the sign-in opens by itself.
      const sheet = page.getByRole('dialog', {
        name: 'Sign in to Claude Code',
      });
      await expect(sheet).toBeVisible({ timeout: 60_000 });
      await expect(sheet.getByText('Your message is kept.')).toBeVisible();
      await sheet.getByLabel(/Code from/).fill('good-code');
      await sheet.getByRole('button', { name: 'Finish sign-in' }).click();
      await expect(sheet).toBeHidden({ timeout: 30_000 });

      await expect(box).toHaveValue(MESSAGE);
      const start = home.getByRole('button', { name: 'Start', exact: true });
      await expect(start).toBeEnabled({ timeout: 30_000 });
      await start.click();
      await expect(page.getByText('Hello from the stand-in.')).toBeVisible({
        timeout: 45_000,
      });
      expect(station.log()).toEqual([
        'signed in',
        `said ${JSON.stringify(MESSAGE)}`,
        'answered',
      ]);
    });

    test('a refused sign-in needs the person once, and is mended in the inbox', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      station.setMode('expired');
      for (const message of ['Tidy the notes.', 'Check the links.']) {
        await page.goto(station.live.ui);
        const home = page.getByRole('main');
        await home.getByRole('textbox').first().fill(message);
        const start = home.getByRole('button', { name: 'Start', exact: true });
        await expect(start).toBeEnabled({ timeout: 30_000 });
        await start.click();
        await expect
          .poll(() => station.log().at(-1), { timeout: 45_000 })
          .toBe('refused');
        station.clearLog();
      }

      await page.goto(`${station.live.ui}/inbox`);
      const bell = page.getByRole('button', { name: 'Inbox, 1 needs you' });
      await expect(bell).toBeVisible({ timeout: 30_000 });
      const inbox = page.getByRole('main');
      await expect(inbox.getByText('Claude Code needs a sign-in')).toHaveCount(
        1,
      );
      await inbox
        .getByRole('button', { name: 'Sign in to Claude Code' })
        .click();
      const sheet = page.getByRole('dialog').last();
      await sheet.getByLabel(/Code from/).fill('good-code');
      await sheet.getByRole('button', { name: 'Finish sign-in' }).click();
      await expect(inbox.getByText('Nothing needs you')).toBeVisible({
        timeout: 30_000,
      });
      await expect(bell).toHaveCount(0);
    });
  });
