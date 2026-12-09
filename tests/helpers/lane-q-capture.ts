import { expect, type Locator, type TestInfo } from '@playwright/test';

export async function captureProviderEvidence(
  target: Locator,
  testInfo: TestInfo,
  name: string,
) {
  const page = target.page();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await target.screenshot({
      path: testInfo.outputPath(`lane-q-${name}-${theme}.png`),
      animations: 'disabled',
      caret: 'hide',
    });
  }
}
