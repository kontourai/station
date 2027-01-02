import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, TestInfo } from '@playwright/test';

// Optional release evidence from the same fixture and interaction as the test.
export async function captureSchedule(
  testInfo: TestInfo,
  screen: string,
  surface: Locator,
) {
  const directory = process.env.STATION_S4_SHOT_DIR;
  if (!directory) return;
  const page = surface.page();
  const original = await page.locator('html').getAttribute('data-theme');
  try {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const filename = `${screen}-${page.viewportSize()?.width}-${theme}.png`;
      await surface.screenshot({
        path: testInfo.outputPath(filename),
        animations: 'disabled',
      });
      await copyFile(testInfo.outputPath(filename), join(directory, filename));
    }
  } finally {
    await page.evaluate((theme) => {
      if (theme === null) delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = theme;
    }, original);
  }
}
