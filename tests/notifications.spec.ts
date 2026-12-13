import type { Page } from '@playwright/test';
import { expect, test } from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';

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
