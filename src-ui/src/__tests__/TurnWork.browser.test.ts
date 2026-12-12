import { expect, test } from 'vitest';
import { workFixture } from './turn-work-fixture';

test.each([
  [390, 'dark'],
  [1440, 'light'],
  [390, 'light'],
  [1440, 'dark'],
] as const)(
  'returns to an appended reply and opens the renamed file at %i px in %s',
  async (width, theme) => {
    const { browser, page, errors } = await workFixture(width, theme);
    try {
      page.setDefaultTimeout(5000);
      const button = (name: string | RegExp) =>
        page.getByRole('dialog').getByRole('button', { name });
      await page.waitForFunction('!!window.stage');
      await page.evaluate("window.stage('before',166)");
      await page.locator('.chat-message-anchor').first().waitFor();
      await page.evaluate('window.browse()');
      await button(/Improve the empty state/).waitFor();
      expect(await button('Files').count()).toBe(0);
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page.evaluate("window.stage('reading',161)");
      await page
        .locator(
          '[data-mode="reading"] [data-transcript-row="work:message:80-0"]',
        )
        .waitFor();
      await page.evaluate("window.stage('left',166)");
      await page
        .locator('.chat-message-anchor')
        .first()
        .waitFor({ state: 'detached' });
      await page.evaluate("window.stage('returned',166)");
      await page.locator('.chat-message-anchor').first().waitFor();
      await page.evaluate('window.browse()');
      const first = button('First new message');
      await first.focus();
      await page.keyboard.press('Enter');
      const reply = page.locator('[data-transcript-row="work:message:80-1"]');
      await reply.waitFor();
      // The virtualizer corrects its estimated position after measuring
      // the mounted rows. Match the reader's three stable frames.
      const settledTop = () =>
        reply.evaluate(async (node) => {
          let last = node.getBoundingClientRect().top;
          let stable = 0;
          for (let i = 0; i < 40; i++) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            const top = node.getBoundingClientRect().top;
            stable = top === last ? stable + 1 : 0;
            if (stable >= 3 && top >= 0 && top < innerHeight) return top;
            last = top;
          }
          throw new Error('Reply never settled in view');
        });
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      const before = await settledTop();
      await page.evaluate('window.grow()');
      await page.waitForFunction(
        "document.body.textContent.includes('More output.')",
      );
      expect(Math.abs((await settledTop()) - before)).toBeLessThan(4);
      await page.evaluate('window.browse()');
      await button('Files').focus();
      await page.keyboard.press('Enter');
      const file = button(/Search.tsx.*Filter.tsx/);
      await file.focus();
      await page.keyboard.press('Space');
      await button('Map the Settings flow').waitFor();
      expect(await button('View patch').count()).toBe(2);
      expect(
        await page.evaluate(
          "window.reads.filter(r=>r.includes('/checkpoints?revision')).length",
        ),
      ).toBe(2);
      expect(
        await page
          .getByRole('dialog')
          .evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await button('View patch').first().click();
      await page.getByText('No changes in this patch').waitFor();
      await button('Mark reviewed').click();
      await button('Undo review').waitFor();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60000,
);
