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
 * back. Each of those steps fails at once instead, naming the screen. Routes,
 * API requests, `page.evaluate` on stored values and media emulation still
 * work.
 */
export async function cleanUpWithoutApp(
  page: Page,
  screen: string,
  cleanup: () => Promise<void>,
): Promise<void> {
  const restore: (() => void)[] = [];
  const refuse = (target: object, label: string, names: readonly string[]) => {
    for (const name of names) {
      if (typeof Reflect.get(target, name) !== 'function') continue;
      const own = Object.getOwnPropertyDescriptor(target, name);
      Object.defineProperty(target, name, {
        configurable: true,
        writable: true,
        value: async () => {
          throw new Error(
            `The cleanup of Gallery screen "${screen}" used ${label}.${name === '_expect' ? 'expect' : name}() after its page was left. The app is gone by then: put back stored values, routes or server data instead.`,
          );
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
}
