import type { DirectWebDriver } from './direct-webdriver.js';
import { reportVisible } from './report-visible.js';

/** What the app says when a part or a page did not arrive. */
export const MISSING =
  /Couldn.t (?:load|open)|Trying again|Station was updated|Reload Station/u;

/** The page's own words, or the names of what it shows while it loads. */
export function onScreen(driver: DirectWebDriver) {
  return driver.execute(() => {
    const main = document.querySelector<HTMLElement>('main');
    if (!main) return '';
    const waiting = Array.from(
      main.querySelectorAll('[role="status"], [aria-busy="true"]'),
      (element) => element.getAttribute('aria-label') ?? '',
    );
    return [main.innerText, ...waiting].join(' ').replace(/\s+/gu, ' ').trim();
  });
}

export async function waitFor(
  driver: DirectWebDriver,
  what: string,
  isThere: (words: string) => boolean | Promise<boolean>,
  beforeRead?: () => void,
) {
  await driver.waitUntil(
    async () => {
      beforeRead?.();
      const words = await onScreen(driver);
      return !MISSING.test(words) && (await isThere(words));
    },
    { timeout: 60_000, timeoutMsg: `${what} did not open.` },
  );
}

export type HomeStep =
  | 'ready-state'
  | 'visibility'
  | 'on-screen'
  | 'find-element';

export async function waitForHome(
  driver: DirectWebDriver,
  mark: (step: HomeStep) => void,
) {
  mark('ready-state');
  await reportVisible(driver, () => mark('visibility'));
  await waitFor(
    driver,
    'Home',
    async () => {
      mark('find-element');
      return Boolean(await driver.findElement('main .start-composer textarea'));
    },
    () => mark('on-screen'),
  );
}
