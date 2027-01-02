import { expect, type Locator, test } from '@playwright/test';

/** Only the first Project navigation in a fresh page loads Station from scratch. */
export async function openProjectForFirstTime(path: string, landmark: Locator) {
  const opening = `First opening of ${path}`;
  const timeout = 15_000;
  const started = performance.now();
  let opened = false;
  try {
    await landmark.page().goto(path, { timeout });
    // Navigation and the visible page share one budget. Zero disables the timeout.
    const remaining = Math.ceil(timeout - (performance.now() - started));
    if (remaining <= 0) throw new Error(`${opening} exceeded ${timeout}ms`);
    await expect(landmark, `${opening} should show ${landmark}`).toBeVisible({
      timeout: remaining,
    });
    opened = true;
  } finally {
    const elapsed = Math.round(performance.now() - started);
    console.log(
      `[project-open] ${test.info().title} | ${opening} | ${opened ? 'visible' : 'failed'} in ${elapsed}ms`,
    );
  }
}
