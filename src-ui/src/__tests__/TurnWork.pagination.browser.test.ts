import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { workFixture } from './turn-work-fixture';

test.each([
  [390, 'dark'],
  [1440, 'light'],
  [390, 'light'],
  [1440, 'dark'],
] as const)(
  'retries the failed history page inside Replies at %i px in %s',
  async (width, theme) => {
    const { browser, page, errors } = await workFixture(width, theme);
    try {
      page.setDefaultTimeout(5000);
      const dialog = page.getByRole('dialog');
      const button = (name: string) =>
        dialog.getByRole('button', { name, exact: true });
      const cursors = () => page.evaluate('window.pageCursors');
      await page.waitForFunction('!!window.stage');
      await page.evaluate("window.stage('paged')");
      await page.locator('.chat-message-anchor').first().waitFor();
      await page.evaluate('window.browse()');
      await button('Replies').click();
      const earlier = button('Check project settings 80');
      const latest = button('Improve the empty state');
      await latest.waitFor();
      expect(await earlier.count()).toBe(0);
      await button('Load earlier').click();
      await page.locator('[data-read="failed"]').waitFor({ state: 'attached' });
      await latest.waitFor();
      expect(await cursors()).toEqual(['earlier']);
      const evidence = process.env.STATION_UI_EVIDENCE_DIR;
      if (evidence) {
        await page.screenshot({
          path: resolve(evidence, `history-${width}-${theme}.png`),
          animations: 'disabled',
        });
      }
      const alert = dialog.getByRole('alert');
      await alert.waitFor();
      expect(
        await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      expect(await alert.allTextContents()).toEqual([
        expect.stringContaining("Couldn't load earlier messages"),
      ]);
      expect(await button('Load earlier').count()).toBe(0);
      expect(await earlier.count()).toBe(0);
      const retry = alert.getByRole('button', { name: 'Retry' });
      const target = await retry.evaluate((node) => ({
        height: Math.round(node.getBoundingClientRect().height),
        compact: Number.parseFloat(
          getComputedStyle(node).getPropertyValue('--st-control-h-sm'),
        ),
      }));
      if (width === 390) expect(target.height).toBeGreaterThanOrEqual(44);
      else expect(target.height).toBe(target.compact);
      await retry.click();
      await earlier.waitFor();
      expect(await cursors()).toEqual(['earlier', 'earlier']);
      expect(await alert.count()).toBe(0);
      expect(await button('Load earlier').count()).toBe(0);
      expect(await latest.count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60000,
);
