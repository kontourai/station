import { expect, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { apiJson } from './helpers/live-station-task';
import {
  type StandInStation,
  startStandInStation,
} from './helpers/stand-in-engine';

/**
 * An agent asks something, its chat is on the screen, and Station restarts. The
 * question is gone with the turn, but the work still waits: it stands once in
 * the Inbox, the bell, on Home and in the list of chats, however often somebody
 * looks at the chat, until they continue it or mark it done. The engine is a
 * stand-in program; the restart is a real one.
 */
const BEFORE_YOU_ANSWERED = 'Station restarted before you answered';

test.use({ locale: 'en-US', timezoneId: 'UTC' });
test.describe
  .serial('a restart while an agent waits for an answer', () => {
    test.setTimeout(300_000);
    let station: StandInStation;

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(480_000);
      station = await startStandInStation(testInfo, {
        name: 'restart-asked',
        installed: true,
        mode: 'signed-in',
      });
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(120_000);
      await station?.stop(testInfo);
    });

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await station.open(page);
    });

    const chat = (page: Page) => page.locator('.chat-dock__body').first();
    const carryOn = (page: Page) =>
      chat(page).getByRole('button', { name: 'Continue', exact: true }).first();
    const bell = (page: Page) => page.getByRole('button', { name: /^Inbox/ });
    /** What the Station lists: a question, or work that was cut off. */
    const listed = async (page: Page) =>
      (
        await apiJson<{
          data: {
            items: Array<{ interrupted?: unknown; acknowledgedAt?: string }>;
          };
        }>(page, '/api/attention')
      ).data.items
        .filter(({ acknowledgedAt }) => !acknowledgedAt)
        .map(({ interrupted }) => (interrupted ? 'cut off' : 'question'));

    /** Starts a chat that asks, and restarts Station while it is on screen. */
    async function restartWhileAsked(page: Page): Promise<string> {
      await page.goto(station.live.ui);
      const home = page.getByRole('main');
      await home.getByRole('textbox').first().fill('Ask which gate.');
      const start = home.getByRole('button', { name: 'Start', exact: true });
      await expect(start).toBeEnabled({ timeout: 60_000 });
      await start.click();
      await expect(
        chat(page).getByText('Which gate should I name?').first(),
      ).toBeVisible({ timeout: 45_000 });
      await expect
        .poll(() => listed(page), { timeout: 15_000 })
        .toEqual(['question']);

      await station.restart();
      await expect(carryOn(page)).toBeVisible({ timeout: 60_000 });
      await expect
        .poll(() => listed(page), { timeout: 30_000 })
        .toEqual(['cut off']);
      // Opened once more, by somebody who looks at it.
      await page.reload();
      await expect(carryOn(page)).toBeVisible({ timeout: 45_000 });
      await expect(chat(page).getByText(BEFORE_YOU_ANSWERED)).toBeVisible();
      return page.url();
    }

    async function standsOnceEverywhere(page: Page) {
      expect(await listed(page)).toEqual(['cut off']);
      await page.goto(`${station.live.ui}/inbox`);
      await expect(
        page.getByRole('region', { name: 'Needs you 1' }).first(),
      ).toContainText(BEFORE_YOU_ANSWERED, { timeout: 30_000 });
      await expect(bell(page).first()).toHaveAccessibleName(/1 needs you/);
      await page.goto(station.live.ui);
      await expect(
        page.getByRole('main').getByRole('region', { name: /^Needs you/ }),
      ).toContainText(BEFORE_YOU_ANSWERED, { timeout: 30_000 });
      await page.goto(`${station.live.ui}/?dock=open&maximize=true`);
      await expect(
        page
          .getByRole('complementary', { name: 'Chats', exact: true })
          .getByRole('region', { name: /^Needs you/ }),
      ).toContainText('Interrupted', { timeout: 30_000 });
    }

    test('it stands once everywhere, and goes when the person continues', async ({
      page,
    }) => {
      const address = await restartWhileAsked(page);
      await standsOnceEverywhere(page);

      await page.goto(address);
      await carryOn(page).click();
      await expect(
        chat(page).getByText('Hello from the stand-in.').first(),
      ).toBeVisible({ timeout: 45_000 });
      await expect.poll(() => listed(page), { timeout: 15_000 }).toEqual([]);
    });

    test('Mark done on its row takes it out of the bell as well', async ({
      page,
    }) => {
      await restartWhileAsked(page);
      await standsOnceEverywhere(page);

      const list = page.getByRole('complementary', {
        name: 'Chats',
        exact: true,
      });
      const row = list
        .getByRole('region', { name: /^Needs you/ })
        .getByRole('button', { name: /Interrupted$/ });
      await row.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Mark done' }).click();
      await expect(page.getByText('Marking done…')).toBeVisible();
      // Nothing is written while Undo is offered; closing the notice ends that.
      expect(await listed(page)).toEqual(['cut off']);
      await page.getByRole('button', { name: 'Dismiss notification' }).click();
      await expect(page.getByText('Marked done')).toBeVisible();
      await expect.poll(() => listed(page), { timeout: 15_000 }).toEqual([]);
      await expect(
        list.getByRole('region', { name: /^Needs you/ }),
      ).toHaveCount(0);
      await expect(bell(page).first()).not.toHaveAccessibleName(/needs you/);
    });
  });
