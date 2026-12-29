import type { DirectWebDriver } from './direct-webdriver.js';

/**
 * Named fixture seam: the app pauses its connection probe while its window
 * is hidden, so on a locked or asleep screen it stays on its first state.
 * This reports the window visible, as while somebody uses the app, and says
 * what the screen was.
 */
export async function reportVisible(
  driver: DirectWebDriver,
  onReady?: () => void,
): Promise<'hidden' | 'visible'> {
  await driver.waitUntil(
    () => driver.execute(() => document.readyState !== 'loading'),
    { timeout: 60_000, timeoutMsg: 'The app page never loaded.' },
  );
  onReady?.();
  return driver.execute(() => {
    const wasHidden = document.visibilityState === 'hidden';
    if (wasHidden) {
      // Assigned, not written in a literal: a literal's `get:` is a named
      // function, which the test runner wraps in a helper the page lacks.
      const state: PropertyDescriptor = { configurable: true };
      state.get = () => 'visible';
      Reflect.defineProperty(document, 'visibilityState', state);
      const hidden: PropertyDescriptor = { configurable: true };
      hidden.get = () => false;
      Reflect.defineProperty(document, 'hidden', hidden);
      document.dispatchEvent(new Event('visibilitychange'));
    }
    return wasHidden ? 'hidden' : 'visible';
  });
}
