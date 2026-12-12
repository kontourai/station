import type { Page } from '@playwright/test';

// A resize can replace the sheet entrance with a popover transition. Reading
// the current set each frame follows the replacement even when Chromium
// rejects the old animation's finished promise with AbortError.
export async function waitForPickerPaint(page: Page) {
  await page.waitForFunction(
    () =>
      !document
        .getAnimations()
        .some(
          (animation) =>
            animation.timeline === document.timeline &&
            animation.effect?.getTiming().iterations !== Infinity &&
            (animation.pending || animation.playState === 'running'),
        ),
  );
}
