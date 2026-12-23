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
