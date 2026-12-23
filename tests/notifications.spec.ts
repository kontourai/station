import { mergeTests, type Page } from '@playwright/test';
import {
  test as authenticatedTest,
  expect,
} from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { test as fixtureTest } from './helpers/fixture-audit';

const test = mergeTests(authenticatedTest, fixtureTest);
const API = resolveE2EApiBase();

/** Wait for the live feed, because ordinary notifications are not replayed. */
async function openNotificationsPage(page: Page): Promise<void> {
  const eventStream = page.waitForResponse(
    (response) => {
      const url = new URL(response.url());
      return (
        url.pathname === '/api/orchestration/events' &&
        url.searchParams.get('includeGeneral') === '1' &&
        response.request().method() === 'GET' &&
        response.ok()
      );
    },
    { timeout: 10_000 },
  );

  await page.goto('/');
  await page.waitForSelector('[class*="app-"]', { timeout: 10_000 });
  await eventStream;
}

test.describe('notification stack recovery', () => {
  test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });

  test('Retry recovers a styled toast once when the browser retains a failed module URL', async ({
    page,
    authenticatedRequest,
  }) => {
    // The first module URL stays unavailable for this document. A separate
    // stylesheet cannot be relied on either after the initial preload failed.
    let failedUrl: string | undefined;
    await page.route(
      (url) => url.pathname.startsWith('/assets/NotificationContainer-'),
      (route) => {
        const url = route.request().url();
        if (new URL(url).pathname.endsWith('.css'))
          return route.abort('failed');
        failedUrl ??= url;
        return url === failedUrl ? route.abort('failed') : route.continue();
      },
    );
    await openNotificationsPage(page);
    const title = 'Waiting for notification recovery';
    const response = await authenticatedRequest.post(`${API}/notifications`, {
      data: { category: 'test', title, ttl: 30000 },
    });
    expect(response.status()).toBe(201);
    const failure = page.getByRole('alert').filter({
      hasText: "Couldn't load notifications.",
    });
    await expect(failure).toBeVisible();
    expect(failedUrl).toBeDefined();
    await failure.getByRole('button', { name: 'Retry' }).click();
    const card = page.getByTestId('toast-card').filter({ hasText: title });
    await expect(card).toBeVisible();
    await expect(card).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.notification-container')).toHaveCSS(
      'position',
      'fixed',
    );
    await expect(failure).toBeHidden();
  });
});

test.describe('Notification System', () => {
  test('UI: notification appears in toast when scheduled via API', async ({
    page,
    authenticatedRequest,
  }, testInfo) => {
    await openNotificationsPage(page);

    // Schedule a notification via API — the SSE bridge should push it to the toast UI
    const response = await authenticatedRequest.post(`${API}/notifications`, {
      data: {
        category: 'test',
        title: 'UI Toast Test',
        body: 'Should appear in the UI',
        ttl: 15000,
      },
    });
    expect(response.status()).toBe(201);

    await expect(page.getByText('UI Toast Test')).toBeVisible({
      timeout: 10_000,
    });

    // Take a screenshot for visual verification regardless
    await page.screenshot({
      path: testInfo.outputPath('notification-toast.png'),
      fullPage: false,
    });
  });

  test('UI: notification with navigateTo shows View button', async ({
    page,
    authenticatedRequest,
  }, testInfo) => {
    await openNotificationsPage(page);

    // Fire notification with navigateTo metadata from within the page context
    const response = await authenticatedRequest.post(`${API}/notifications`, {
      data: {
        category: 'rss-update',
        title: 'New article in Tech Feed',
        body: 'AWS announces new container service',
        priority: 'normal',
        ttl: 60000,
        metadata: {
          navigateTo: { project: 'research', layout: 'rss-reader' },
        },
      },
    });
    expect(response.status()).toBe(201);

    const notification = page.getByTestId('toast-card').filter({
      hasText: 'New article in Tech Feed',
    });
    await expect(notification).toBeVisible({
      timeout: 10_000,
    });
    await expect(
      notification.getByRole('button', { name: 'View' }),
    ).toBeVisible();

    await page.screenshot({
      path: testInfo.outputPath('notification-with-view-button.png'),
      fullPage: false,
    });
  });
});
