import {
  type DirectWebDriver,
  webDriverFailureKind,
} from './direct-webdriver.js';

export class VisibilityDeadline extends Error {}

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
  const budgetMs = 60_000;
  const deadline = AbortSignal.timeout(budgetMs);
  const end = performance.now() + budgetMs;
  await driver.waitUntil(
    () =>
      driver.executeWithin(deadline, () => document.readyState !== 'loading'),
    { timeout: budgetMs, timeoutMsg: 'The app page never loaded.' },
  );
  onReady?.();
  while (!deadline.aborted && performance.now() < end) {
    try {
      const state = await driver.executeWithin(deadline, applyVisibility);
      if (deadline.aborted || performance.now() >= end) break;
      if (state !== 'hidden' && state !== 'visible')
        throw new Error('The visibility probe returned no state.');
      return state;
    } catch (error) {
      // While the response body is being read, fetch can report AbortError
      // instead of the signal's TimeoutError. Preserve protocol refusals.
      if (
        deadline.aborted &&
        (error === deadline.reason ||
          (error instanceof DOMException && error.name === 'AbortError'))
      )
        break;
      if (webDriverFailureKind(error) !== 'script timeout') throw error;
      if (!deadline.aborted && performance.now() < end)
        await driver.pause(Math.min(100, end - performance.now()));
    }
  }
  throw new VisibilityDeadline(
    'The visibility probe exhausted the page budget.',
  );
}

// Serialized into WebKit. The script can run even when its answer is lost.
// Remember the first result on this document before dispatching the event.
function applyVisibility() {
  const key = Symbol.for('station.fixture.originalVisibility');
  const original: unknown = Reflect.get(document, key);
  if (original === 'visible' || original === 'hidden') return original;
  const wasHidden = document.visibilityState === 'hidden';
  if (wasHidden) {
    // Assigned, not written in a literal: a literal's `get:` is a named
    // function, which the test runner wraps in a helper the page lacks.
    const state: PropertyDescriptor = { configurable: true };
    state.get = () => 'visible';
    Object.defineProperty(document, 'visibilityState', state);
    const hidden: PropertyDescriptor = { configurable: true };
    hidden.get = () => false;
    Object.defineProperty(document, 'hidden', hidden);
  }
  const result = wasHidden ? 'hidden' : 'visible';
  Object.defineProperty(document, key, { value: result });
  if (wasHidden) document.dispatchEvent(new Event('visibilitychange'));
  return result;
}
