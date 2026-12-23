import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { webkit } from '@playwright/test';
import { expect, test } from 'vitest';
import { workFixture } from './turn-work-fixture';

test.for([
  [390, 'dark', 'chromium'],
  [1440, 'light', 'chromium'],
  [390, 'light', 'chromium'],
  [1440, 'dark', 'chromium'],
  [390, 'dark', 'webkit'],
  [1440, 'light', 'webkit'],
] as const)(
  'resumes at the new reply and explicitly reviews a renamed file in Work at %i px in %s (%s)',
  { timeout: 60_000 },
  async ([width, theme, engine], context) => {
    if (engine === 'webkit' && !existsSync(webkit.executablePath())) {
      context.skip('Playwright WebKit is not installed');
    }
    const { browser, page, errors } = await workFixture(width, theme, engine);
    try {
      page.setDefaultTimeout(8000);
      const panel = page.getByRole('region', { name: 'Work' });
      const button = (name: string | RegExp) =>
        panel.getByRole('button', { name });
      const evidence =
        engine === 'chromium' ? process.env.STATION_UI_EVIDENCE_DIR : undefined;
      await page.waitForFunction('!!window.stage');
      await page.evaluate("window.stage('reading',161)");
      // The same last row is also mounted before the reader records visits.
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
      const started = performance.now();
      await page.evaluate("window.stage('review',166)");
      await page.locator('.chat-message-anchor').first().waitFor();
      expect(
        await page.evaluate("window.reads.filter(r=>r.includes('/inventory'))"),
      ).toEqual([]);
      await page.evaluate('window.work()');
      await button('First new message').focus();
      await page.keyboard.press('Enter');
      if (width === 390) await panel.waitFor({ state: 'hidden' });
      await page.waitForFunction(
        `(()=>{const bounds=document.querySelector('[data-transcript-row="work:message:80-1"]')?.getBoundingClientRect();return bounds&&bounds.top>=0&&bounds.top<innerHeight})()`,
      );
      const resumed = performance.now();
      if (width === 390) await page.evaluate('window.work()');
      const file = button(/Search.tsx.*Filter.tsx/);
      await file.waitFor();
      await button('Settings review.md').waitFor();
      expect(await panel.getByText(/Sources/).count()).toBe(0);
      expect(await panel.getByText('Tool calls · 4+').count()).toBe(1);
      expect(await button('No result 1+').count()).toBe(1);
      expect(
        await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await file.focus();
      await page.keyboard.press('Space');
      await button('Map the Settings flow').waitFor();
      expect(await button('View patch').count()).toBe(2);
      expect(
        await page.evaluate(
          "window.reads.filter(r=>r.includes('diff')).length",
        ),
      ).toBe(0);
      await page.evaluate((patch) => {
        Object.assign(window, { patch });
      }, [
        'diff --git a/src/Search.tsx b/src/Search.tsx',
        '--- a/src/Search.tsx',
        '+++ b/src/Search.tsx',
        '@@ -1 +1 @@',
        '-<input />',
        '+<input aria-label="Search settings" />',
        '',
      ].join('\n'));
      await button('View patch').first().click();
      await panel
        .getByText('src/Search.tsx', { exact: true })
        .first()
        .waitFor();
      expect(
        await page.evaluate("window.reads.filter(r=>r.includes('diff'))"),
      ).toEqual([
        '/api/orchestration/sessions/first/checkpoints?diff=turn-80&review=1',
      ]);
      await button('Mark reviewed').click();
      await button('Undo review').waitFor();
      for (const label of ['Hide patch', 'Undo review']) {
        expect(
          await button(label).evaluate((node) =>
            Math.abs(
              node.getBoundingClientRect().right -
                node.parentElement!.getBoundingClientRect().right,
            ),
          ),
        ).toBeLessThanOrEqual(1);
      }
      const diff = await panel
        .getByText('src/Search.tsx', { exact: true })
        .first()
        .boundingBox();
      const undo = await button('Undo review').boundingBox();
      expect(diff && undo && undo.y >= diff.y + diff.height).toBe(true);
      if (evidence) {
        await mkdir(evidence, { recursive: true });
        await writeFile(
          resolve(evidence, `journey-${width}-${theme}.json`),
          JSON.stringify({
            width,
            theme,
            resumeMs: Math.round(resumed - started),
            reviewMs: Math.round(performance.now() - started),
          }),
        );
        await page.screenshot({
          path: resolve(evidence, `review-${width}-${theme}.png`),
          animations: 'disabled',
        });
      }
      await file.click();
      await panel.evaluate((node) => (node.scrollTop = 0));
      if (evidence)
        await page.screenshot({
          path: resolve(evidence, `after-${width}-${theme}.png`),
          animations: 'disabled',
        });
      await button('Settings review.md').click();
      await button('Inspect output').waitFor();
      await button('Keep file').waitFor();
      for (const label of ['Inspect output', 'Keep file']) {
        const box = await button(label).boundingBox();
        expect(box?.height).toBeGreaterThanOrEqual(44);
        expect(box?.width).toBeGreaterThanOrEqual(44);
        expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
      }

      await panel.getByText('Before handoff 1').click();
      await button('Search notes.md').waitFor();
      await button('No result 1+').click();
      await button('List folders').waitFor();
      await button('Failed 1+').click();
      await button('Run tests').waitFor();
      expect(await button('List folders').count()).toBe(0);
      await button('Latest answer').click();
      await button(/Empty.tsx/).waitFor();
      expect(await file.count()).toBe(0);
      await panel.getByText('Outputs unavailable').waitFor();
      expect(await button('Settings review.md').count()).toBe(0);
      expect(
        await page.evaluate(
          "window.reads.some(r=>r.includes('scope=current-answer&turnId=turn-82'))",
        ),
      ).toBe(true);
      expect(errors).toEqual([]);
    } catch (err) {
      console.error(
        errors,
        await page.locator('.chat-inspector').allTextContents(),
      );
      throw err;
    } finally {
      await browser.close();
    }
  },
);
