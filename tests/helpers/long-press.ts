import { expect, type Locator, type Page } from '@playwright/test';

/** Hold beyond Station's 500ms gesture threshold; the caller verifies before and after release. */
export async function pressAndHold(
  page: Page,
  control: Locator,
): Promise<() => Promise<void>> {
  const box = await control.boundingBox();
  expect(box, 'the held control needs a rendered box').not.toBeNull();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;

  // Gallery uses a phone viewport in Chromium without enabling hasTouch.
  if (
    page.context().browser()?.browserType().name() === 'chromium' &&
    (await page.evaluate(
      () =>
        navigator.maxTouchPoints > 0 ||
        matchMedia('(max-width: 768px)').matches,
    ))
  ) {
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y }],
      });
      await page.waitForTimeout(600);
    } catch (error) {
      await session.detach();
      throw error;
    }
    return async () => {
      try {
        await session.send('Input.dispatchTouchEvent', {
          type: 'touchEnd',
          touchPoints: [],
        });
      } finally {
        await session.detach();
      }
    };
  }

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(600);
  return () => page.mouse.up();
}
