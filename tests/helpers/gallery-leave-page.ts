import type { Page } from '@playwright/test';

/** Has a query, so Station's service worker leaves it to the page's route. */
const EMPTY_PAGE = '/gallery-between-screens?empty';

/**
 * Replaces a photographed screen with an empty document, so the app is gone
 * before anything it shows is taken away. A screen can end with a dialog open.
 * If the app is still there when the capture removes that screen's Project or
 * shrinks the window, it closes the dialog and goes back one history entry,
 * and a late step back can land after the next screen has opened, returning
 * the capture to the removed Project. The empty document has the app's origin,
 * so a screen's cleanup can still put its browser storage back.
 */
export async function leaveForEmptyPage(
  page: Pick<Page, 'goto' | 'route' | 'unroute'>,
  origin: string,
): Promise<void> {
  const url = `${origin}${EMPTY_PAGE}`;
  // Added last, so no route a screen left behind answers first.
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Between Gallery screens</title>',
    }),
  );
  try {
    await page.goto(url);
  } finally {
    await page.unroute(url);
  }
}

/** What needs the app: actions and waits on an element, keys, the pointer. */
const LOCATOR_ACTIONS = [
  'blur',
  'check',
  'clear',
  'click',
  'dblclick',
  'dispatchEvent',
  'dragTo',
  'fill',
  'focus',
  'hover',
  'press',
  'pressSequentially',
  'selectOption',
  'setChecked',
  'setInputFiles',
  'tap',
  'uncheck',
  'waitFor',
  // What `expect(locator)` calls.
  '_expect',
];
const PAGE_ACTIONS = [
  'click',
  'fill',
  'goBack',
  'goto',
  'press',
  'reload',
  'waitForFunction',
  'waitForSelector',
];
const INPUT_ACTIONS = [
  'click',
  'down',
  'move',
  'press',
  'tap',
  'type',
  'wheel',
];

/**
 * Runs a screen's cleanup after `leaveForEmptyPage`. The app is gone by then,
 * so a click would wait out its whole timeout for a button that cannot come
 * back. Each of those steps fails at once instead, naming the screen, and
 * fails the cleanup even if it caught that error. Routes,
 * API requests, `page.evaluate` on stored values and media emulation still
 * work.
 */
async function withoutApp(
  page: Page,
  screen: string,
  cleanup: () => Promise<void>,
): Promise<void> {
  const restore: (() => void)[] = [];
  let refused: Error | undefined;
  const refuse = (target: object, label: string, names: readonly string[]) => {
    for (const name of names) {
      if (typeof Reflect.get(target, name) !== 'function') continue;
      const own = Object.getOwnPropertyDescriptor(target, name);
      Object.defineProperty(target, name, {
        configurable: true,
        writable: true,
        value: async () => {
          const error = new Error(
            `The cleanup of Gallery screen "${screen}" used ${label}.${name === '_expect' ? 'expect' : name}() after its page was left. The app is gone by then: put back stored values, routes or server data instead.`,
          );
          refused ??= error;
          throw error;
        },
      });
      restore.push(() => {
        if (own) Object.defineProperty(target, name, own);
        else Reflect.deleteProperty(target, name);
      });
    }
  };
  // Every locator shares one prototype, including those a scene made earlier.
  refuse(
    Object.getPrototypeOf(page.locator('html')) as object,
    'locator',
    LOCATOR_ACTIONS,
  );
  refuse(page, 'page', PAGE_ACTIONS);
  refuse(page.keyboard, 'keyboard', INPUT_ACTIONS);
  refuse(page.mouse, 'mouse', INPUT_ACTIONS);
  refuse(page.touchscreen, 'touchscreen', INPUT_ACTIONS);
  try {
    await cleanup();
  } finally {
    for (const undo of restore) undo();
  }
  if (refused) throw refused;
}

/**
 * Runs every step of a cleanup, whatever an earlier one did, and then fails
 * with what went wrong. A skipped step would leave its Project, route or
 * setting behind for the screens after it.
 */
export async function runCleanups(
  steps: readonly (() => Promise<unknown>)[],
): Promise<void> {
  const failures: string[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (failures.length > 0) throw new Error(failures.join('\n'));
}

/** Source text: the scripts lane that tests this has no DOM lib. */
const READ_STORAGE =
  'JSON.stringify([localStorage, sessionStorage].map((store) => Object.entries(store)))';
const writeStorage = (kept: string) =>
  `{
    const kept = JSON.parse(${JSON.stringify(kept)});
    [localStorage, sessionStorage].forEach((store, index) => {
      store.clear();
      for (const [key, value] of kept[index]) store.setItem(key, value);
    });
  }`;

/**
 * Runs each screen's cleanup, after its page was left, for one capture. Call it
 * before the first screen. When a cleanup fails, the browser's stored values go
 * back to what they were after the last good one, or at the start, so a setting it did not undo (a collapsed map, say) does
 * not show in every screen after it.
 */
export async function createScreenCleanup(page: Page, origin: string) {
  await leaveForEmptyPage(page, origin);
  let kept = await page.evaluate<string>(READ_STORAGE);
  return async (
    screen: string,
    cleanup: () => Promise<void>,
  ): Promise<void> => {
    try {
      await withoutApp(page, screen, cleanup);
    } catch (error) {
      await page.evaluate(writeStorage(kept));
      throw error;
    }
    kept = await page.evaluate<string>(READ_STORAGE);
  };
}
