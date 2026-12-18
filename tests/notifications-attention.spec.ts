import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AttentionItem,
  isStandingAttentionKind,
} from '@kontourai/station-contracts/attention';
import type { Page } from '@playwright/test';
import {
  type AuthenticatedE2ERequest,
  createAuthenticatedE2ERequest,
  expect,
  test,
} from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

/**
 * D9 (`reports/board-notifications-lane/DESIGN.md`): Notifications is an
 * attention queue plus an activity log — "things that need you, and what
 * happened" — and the two are held apart by the SERVER's projection, not by
 * anything this page decides.
 *
 * Everything below is seeded through the real `POST /notifications` on the
 * live instance: an `approval-request` category is what
 * `AttentionProjectionService`'s `isApprovalNotification` promotes into the
 * attention queue, and an `info` category is ordinary activity. So the split
 * the page renders is an OBSERVATION of that projection. If someone ever
 * re-derives "needs attention" in the client, the two rows stop landing in
 * the regions asserted here.
 *
 * The load-bearing assertion is 6-OPS-29's: the bulk action empties the
 * attention queue and leaves the activity log at exactly the count it had.
 * The affordance it replaced ("Clear notifications") did the opposite —
 * emptied the attention queue while claiming to clear history.
 */

const API = resolveE2EApiBase();

const APPROVAL_TITLE = 'D9 approval request';
const ACTIVITY_TITLE = 'D9 activity item';

interface AttentionSnapshot {
  items: AttentionItem[];
  pendingCount: number;
}

async function readAttention(
  request: AuthenticatedE2ERequest,
): Promise<AttentionSnapshot> {
  const response = await request.get(`${API}/api/attention`);
  expect(response.status(), 'GET /api/attention').toBe(200);
  return (await response.json()).data as AttentionSnapshot;
}

/**
 * Clear prior per-event attention through its real dismissal routes. Standing
 * setup notices remain true until configuration changes and are deliberately
 * not acknowledgeable. Later assertions compare the seeded delta with that
 * server-owned baseline and verify that bulk dismissal preserves it.
 */
async function resetInbox(request: AuthenticatedE2ERequest): Promise<void> {
  const cleared = await request.delete(`${API}/notifications`);
  expect(cleared.status(), 'DELETE /notifications').toBe(200);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const snapshot = await readAttention(request);
    if (
      snapshot.items.every(
        (item) => item.acknowledgedAt || isStandingAttentionKind(item.kind),
      )
    )
      return;
    for (const item of snapshot.items) {
      if (item.acknowledgedAt || isStandingAttentionKind(item.kind)) continue;
      const acknowledgement = await request.post(
        `${API}/api/attention/${encodeURIComponent(item.id)}/ack`,
      );
      expect(acknowledgement.status(), `acknowledging ${item.kind}`).toBe(200);
    }
  }
  expect(
    (await readAttention(request)).items.filter(
      (item) => !item.acknowledgedAt && !isStandingAttentionKind(item.kind),
    ),
    'the inbox still contains dismissible attention from an earlier test',
  ).toEqual([]);
}

/** One item the projection must promote, one it must not. */
async function seedOneOfEach(request: AuthenticatedE2ERequest): Promise<void> {
  const before = await readAttention(request);
  const approval = await request.post(`${API}/notifications`, {
    data: {
      category: 'approval-request',
      title: APPROVAL_TITLE,
      priority: 'high',
      actions: [{ id: 'allow', label: 'Allow', variant: 'primary' }],
    },
  });
  expect(approval.status(), 'seeding the approval').toBe(201);
  const activity = await request.post(`${API}/notifications`, {
    data: {
      category: 'info',
      title: ACTIVITY_TITLE,
      priority: 'normal',
    },
  });
  expect(activity.status(), 'seeding the activity item').toBe(201);
  // The bell renders `pendingCount` straight off this projection
  // (`useAttentionInbox`), so pinning it here is what makes the DOM
  // assertions below observations of the server rather than of themselves.
  expect(
    (await readAttention(request)).pendingCount,
    'exactly one of the two seeded notifications is an attention item',
  ).toBe(before.pendingCount + 1);
}

function attentionRegion(page: Page) {
  return page.getByRole('region', { name: /^Needs attention(?: \(\d+\))?$/ });
}

function activityRegion(page: Page) {
  return page.getByRole('region', { name: 'Activity', exact: true });
}

function bulkDismiss(page: Page) {
  return page.getByRole('button', { name: 'Dismiss eligible items' });
}

/**
 * The toolbar bell. Located by its `title` because the sidebar's own
 * Notifications nav entry shares the unbadged accessible name — the badge is
 * what this spec is reading, so it must read it off the one control that
 * renders it.
 */
// The header toolbar's bell. The sidebar footer has carried a second
// `title="Notifications"` button with the same label since #2080, so the
// unscoped locator matched two elements.
function bell(page: Page) {
  return page.getByRole('banner').locator('button[title="Notifications"]');
}

test.describe('Notifications: attention queue and activity log', () => {
  test.beforeEach(async ({ authenticatedRequest }) => {
    await resetInbox(authenticatedRequest);
    await seedOneOfEach(authenticatedRequest);
  });

  test.afterEach(async ({ authenticatedRequest }) => {
    await resetInbox(authenticatedRequest);
  });

  test('the split inbox opens from the bell and returns to the same list on a phone', async ({
    page,
    authenticatedRequest,
  }, testInfo) => {
    const evidence = process.env.STATION_NOTIFICATION_EVIDENCE_DIR;
    const capture = async (name: string) => {
      await page.screenshot({
        path: testInfo.outputPath(name),
        animations: 'disabled',
      });
      if (evidence) {
        mkdirSync(evidence, { recursive: true });
        cpSync(testInfo.outputPath(name), join(evidence, name));
      }
    };
    const preferences = `${API}/api/me/preferences`;
    const before = await authenticatedRequest.get(preferences);
    expect(before.ok()).toBe(true);
    const original = (await before.json()).data.values;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/notifications');
    await expect(attentionRegion(page).getByText(APPROVAL_TITLE)).toBeVisible();
    await expect(activityRegion(page).getByText(ACTIVITY_TITLE)).toBeVisible();
    await capture('inbox-before-1440.png');
    await page.goto('/settings?view=feature-previews');
    const toggle = page.getByRole('switch', {
      name: 'Enable Notification inbox',
      exact: true,
    });
    await expect(toggle).not.toBeChecked();
    try {
      await toggle.click();
      await expect(toggle).toBeChecked();
      await page.reload();
      await expect(toggle).toBeChecked();
      await page.goto('/settings?view=notifications');
      const alerts = page.getByRole('combobox', { name: 'Show alerts' });
      await expect(alerts).toHaveValue('all');
      await alerts.selectOption('important');
      await page.reload();
      await expect(alerts).toHaveValue('important');
      await page.getByRole('button', { name: 'Try an alert' }).click();
      const toast = page
        .getByTestId('toast-card')
        .filter({ hasText: 'Your alerts are ready' });
      await expect(toast).toBeVisible();
      const icon = toast.locator('.toast-card__icon');
      await expect(icon).toHaveCSS('animation-name', 'toast-check');
      await capture('alert-settings.png');
      await toast
        .getByRole('button', { name: 'Open Your alerts are ready' })
        .press('Enter');
      await expect(page).toHaveURL(/\/notifications$/);
      await expect(toast).toHaveCount(0);
      await expect(
        page
          .getByRole('region', { name: 'Recent app messages' })
          .getByText('Your alerts are ready'),
      ).toBeVisible();
      await page.goto('/settings?view=notifications');
      await alerts.selectOption('all');
      await page.getByRole('link', { name: 'Change motion settings' }).click();
      const motion = page.getByRole('radiogroup', { name: 'Motion' });
      await expect(motion.getByRole('radio', { name: 'System' })).toBeFocused();
      const savedMotion = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/me/preferences' &&
          response.request().method() === 'PATCH' &&
          response.request().postDataJSON()?.motion === 'expressive',
      );
      await motion.getByText('Expressive', { exact: true }).click();
      expect(await (await savedMotion).json()).toMatchObject({
        success: true,
        data: { values: { motion: 'expressive' } },
      });
      await page.reload();
      await expect(
        motion.getByRole('radio', { name: 'Expressive' }),
      ).toBeChecked();
      await page.goto('/settings?view=notifications');
      await page.getByRole('button', { name: 'Try an alert' }).click();
      await expect(icon).toHaveCSS('animation-name', 'toast-pop');
      await toast.getByRole('button', { name: 'Dismiss notification' }).click();
      await expect(toast).toHaveCount(0);
      const details = page.getByRole('region', {
        name: 'Notification details',
      });
      const row = page.getByRole('button', {
        name: APPROVAL_TITLE,
        exact: true,
      });
      const views = page.getByRole('tablist', { name: 'Notification views' });
      const needs = views.getByRole('tab', { name: /^Needs attention/ });
      const appearance = page.getByRole('radiogroup', {
        name: 'Mode',
        exact: true,
      });
      for (const theme of ['light', 'dark'] as const) {
        await page.goto('/appearance');
        const mode = appearance.getByText(
          theme === 'light' ? 'Light' : 'Dark',
          { exact: true },
        );
        await expect(mode).toBeVisible();
        const current = await authenticatedRequest.get(preferences);
        expect(current.ok()).toBe(true);
        if ((await current.json()).data.values.theme !== theme) {
          const saved = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === '/api/me/preferences' &&
              response.request().method() === 'PATCH' &&
              response.request().postDataJSON()?.theme === theme,
          );
          await mode.click();
          expect(await (await saved).json()).toMatchObject({
            success: true,
            data: { values: { theme } },
          });
        }
        for (const width of [390, 1440]) {
          await page.setViewportSize({
            width,
            height: width === 390 ? 844 : 900,
          });
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          await expect(
            motion.getByRole('radio', { name: 'Expressive' }),
          ).toBeChecked();
          await motion.scrollIntoViewIfNeeded();
          expect(
            await motion.evaluate((group) => {
              const rect = group.getBoundingClientRect();
              return (
                rect.left >= 0 &&
                rect.right <= innerWidth &&
                group.scrollWidth <= group.clientWidth
              );
            }),
          ).toBe(true);
          await capture(`motion-${width}-${theme}.png`);
        }
        await bell(page).click();
        await page
          .getByRole('button', { name: 'View all notifications' })
          .click();
        await expect(page).toHaveURL(/\/notifications$/);
        for (const width of [1440, 390]) {
          await page.setViewportSize({
            width,
            height: width === 390 ? 844 : 900,
          });
          await page.reload();
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          await expect(needs).toHaveAttribute('aria-selected', 'true');
          await expect(row).toBeVisible();
          const filters = page.getByRole('button', {
            name: 'Filters',
            exact: true,
          });
          await filters.click();
          await expect(page.getByLabel('From', { exact: true })).toBeVisible();
          const search = page.getByPlaceholder('Search notifications…');
          await search.fill('unmatched');
          await expect(row).toHaveCount(0);
          await expect(search).toBeFocused();
          await search.clear();
          await filters.click();
          await expect(row).toBeVisible();
          await row.focus();
          await expect(row).toBeFocused();
          await capture(`inbox-list-${width}-${theme}.png`);
          await row.press('Enter');
          await expect(details.getByText(APPROVAL_TITLE)).toBeVisible();
          await expect(
            details.getByRole('button', { name: 'Allow' }),
          ).toBeEnabled();
          await expect
            .poll(() =>
              details.evaluate((el) => el.scrollWidth - el.clientWidth),
            )
            .toBeLessThanOrEqual(1);
          await capture(`inbox-detail-${width}-${theme}.png`);
          if (width === 390) {
            await expect(row).toBeHidden();
            await page.getByRole('button', { name: /Back to list/ }).click();
            await expect(row).toBeFocused();
          } else {
            await expect(row).toBeVisible();
            const bounds = await row.boundingBox();
            expect((await details.boundingBox())?.x).toBeGreaterThan(
              bounds!.x + bounds!.width - 1,
            );
          }
          await views.getByRole('tab', { name: 'All', exact: true }).click();
          await page.getByRole('button', { name: 'Group by Project' }).click();
          await expect(
            page.getByRole('button', { name: 'No project', exact: true }),
          ).toBeVisible();
          await page
            .getByRole('button', { name: ACTIVITY_TITLE, exact: true })
            .click();
          await expect(details.getByText(ACTIVITY_TITLE)).toBeVisible();
          await expect(
            details.getByRole('button', { name: 'Allow' }),
          ).toHaveCount(0);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    } finally {
      const off = await authenticatedRequest.put(
        `${API}/api/feature-previews/notification-inbox`,
        { data: { enabled: false } },
      );
      const restored = await authenticatedRequest.patch(preferences, {
        data: {
          theme: original.theme ?? null,
          motion: original.motion ?? null,
        },
      });
      expect(off.ok()).toBe(true);
      expect(restored.ok()).toBe(true);
    }
    await page.goto('/notifications');
    await expect(attentionRegion(page).getByText(APPROVAL_TITLE)).toBeVisible();
    await expect(activityRegion(page).getByText(ACTIVITY_TITLE)).toBeVisible();
  });

  test('the bell counts only attention, and the bulk dismissal leaves the activity log at its own count', async ({
    page,
    authenticatedRequest,
  }) => {
    const initial = await readAttention(authenticatedRequest);
    const standingCount = initial.items.filter(
      (item) => !item.acknowledgedAt && isStandingAttentionKind(item.kind),
    ).length;
    await page.goto('/notifications');

    // Two regions, one item each, each in the region the SERVER put it in.
    await expect(
      page.getByRole('heading', {
        name: `Needs attention (${initial.pendingCount})`,
      }),
    ).toBeVisible();
    await expect(attentionRegion(page).getByText(APPROVAL_TITLE)).toBeVisible();
    await expect(activityRegion(page).getByText(ACTIVITY_TITLE)).toBeVisible();
    // The approval is NOT also an activity row: `useAttentionInbox` removes
    // the notification the projection already promoted, so one notification
    // never appears twice under two names.
    await expect(activityRegion(page).getByText(APPROVAL_TITLE)).toHaveCount(0);

    // One label map (`utils/notificationLabels.ts`) — 6-OPS-29's
    // "Approval" / "Approval Request" flip came from two label sources.
    await expect(
      attentionRegion(page)
        .locator('.attention-item')
        .filter({ hasText: APPROVAL_TITLE })
        .locator('.attention-item__type'),
    ).toHaveText('Approval request');

    // The bell badge is this count and only this count.
    await expect(bell(page)).toHaveAttribute(
      'aria-label',
      `Notifications, ${initial.pendingCount} need attention`,
    );

    // The page's own activity receipt, read BEFORE the bulk action so the
    // "unchanged" claim afterwards is a comparison and not a guess.
    const activityReceipt = page.locator('.notifications-page__result-summary');
    await expect(activityReceipt).toHaveText('Showing 1 of 1 activity items');

    await bulkDismiss(page).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(
      'Dismiss 1 eligible item? Activity stays.',
    );
    await dialog
      .getByRole('button', { name: 'Dismiss eligible items' })
      .click();
    // The confirm is answered. It used to stay open and re-render itself
    // against the emptied queue as "Dismiss 0 eligible items?".
    await expect(dialog).toHaveCount(0);

    // ORDER MATTERS, and it is the emptied attention region that has to come
    // first: an "activity is unchanged" assertion evaluated straight after the
    // click passes on the DOM the mutation has not reached yet — a bulk
    // action that also cleared activity would slip
    // past exactly that assertion and be caught one assertion later. Waiting
    // for region 1 to empty is what proves the mutation landed; only then does
    // "activity is still there" mean anything.

    await expect(attentionRegion(page).getByText(APPROVAL_TITLE)).toHaveCount(
      0,
    );
    await expect(bell(page)).toHaveAttribute(
      'aria-label',
      standingCount === 0
        ? 'Notifications'
        : `Notifications, ${standingCount} need attention`,
    );
    for (const item of initial.items.filter((entry) =>
      isStandingAttentionKind(entry.kind),
    )) {
      await expect(
        attentionRegion(page).getByText(item.title, { exact: true }),
      ).toBeVisible();
    }
    // 6-OPS-29, the whole point: activity is untouched, in the DOM and in
    // the store the page is rendering.
    await expect(activityRegion(page).getByText(ACTIVITY_TITLE)).toBeVisible();
    await expect(activityReceipt).toHaveText('Showing 1 of 1 activity items');
    expect(
      (await readAttention(authenticatedRequest)).pendingCount,
      'the server retains exactly the standing notices after dismissal',
    ).toBe(standingCount);
    const remaining = (
      await (await authenticatedRequest.get(`${API}/notifications`)).json()
    ).data as Array<{ title: string }>;
    expect(
      remaining.map((notification) => notification.title),
      'a dismissal of attention deleted no activity',
    ).toContain(ACTIVITY_TITLE);
  });

  /**
   * archive#3779, corrected against the server.
   *
   * The issue reported that a row's own Dismiss DELETES the notification while
   * the bulk action merely acknowledges. It does not: `DELETE
   * /notifications/:id` reaches `NotificationService.dismiss`, which sets
   * `status: 'dismissed'` and KEEPS the record. This test is the observation —
   * the request answers 200, and the row is still on the page and still in
   * `GET /notifications` afterwards, with its action gone.
   *
   * Kept as coverage rather than deleted because the premise it disproves is
   * the kind that gets re-derived from an HTTP verb: the next reader who sees
   * `DELETE` and renames the button "Delete" turns this red.
   */
  test('the row action dismisses the notification and keeps the record', async ({
    page,
    authenticatedRequest,
  }) => {
    await page.goto('/notifications');

    const activity = activityRegion(page);
    await expect(activity.getByText(ACTIVITY_TITLE)).toBeVisible();

    // Scoped to the ROW that carries the seeded title: a live instance posts
    // its own activity (an available-update notice, for one), so the first
    // action in this region is not necessarily this test's.
    const row = activity
      .locator('.notification-card')
      .filter({ hasText: ACTIVITY_TITLE });
    // Secondary actions live in the row's ⋯ menu.
    await row.getByRole('button', { name: 'More actions' }).click();
    const dismiss = page.getByRole('menuitem', { name: 'Dismiss' });
    await expect(dismiss).toBeVisible();

    const dismissed = page.waitForResponse(
      (response) =>
        response.request().method() === 'DELETE' &&
        /\/notifications\/[^/]+$/.test(new URL(response.url()).pathname),
    );
    await dismiss.click();
    expect((await dismissed).status(), 'the dismissal was refused').toBe(200);

    // The record survives — in the store, and on the page.
    const stored = (
      (await (
        await authenticatedRequest.get(`${API}/notifications`)
      ).json()) as {
        data: Array<{ title: string; status: string }>;
      }
    ).data.find((notification) => notification.title === ACTIVITY_TITLE);
    expect(stored, 'the dismissal removed the record').toBeTruthy();
    expect(stored?.status).toBe('dismissed');
    await expect(activity.getByText(ACTIVITY_TITLE)).toBeVisible();
    // What a dismissal takes away is the ACTION, not the row: with nothing
    // left to offer, the row has no menu at all.
    await expect(row.getByRole('button', { name: 'More actions' })).toHaveCount(
      0,
    );
  });

  test('the bulk action is disabled when no dismissible attention remains', async ({
    page,
    authenticatedRequest,
  }) => {
    await resetInbox(authenticatedRequest);
    await page.goto('/notifications');

    expect(
      (await readAttention(authenticatedRequest)).items.filter(
        (item) => !item.acknowledgedAt && !isStandingAttentionKind(item.kind),
      ),
    ).toEqual([]);
    const snapshot = await readAttention(authenticatedRequest);
    if (snapshot.pendingCount === 0) {
      await expect(page.getByText('All caught up')).toBeVisible();
    } else {
      await expect(
        page.getByRole('heading', {
          name: `Needs attention (${snapshot.pendingCount})`,
        }),
      ).toBeVisible();
    }
    await expect(bulkDismiss(page)).toBeDisabled();
  });
});

test.describe('Notifications at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test.beforeEach(async ({ authenticatedRequest }) => {
    await resetInbox(authenticatedRequest);
    await seedOneOfEach(authenticatedRequest);
  });

  test.afterEach(async ({ authenticatedRequest }) => {
    await resetInbox(authenticatedRequest);
  });

  test('the regions stack and both the row action and the bulk action stay 44px targets', async ({
    page,
    authenticatedRequest,
  }) => {
    const initial = await readAttention(authenticatedRequest);
    await page.goto('/notifications');

    await expect(
      page.getByRole('heading', {
        name: `Needs attention (${initial.pendingCount})`,
      }),
    ).toBeVisible();
    await expect(activityRegion(page).getByText(ACTIVITY_TITLE)).toBeVisible();

    // D9 mobile: the attention row's PRIMARY action, not merely some button
    // on the page. The row's own Allow is what a person reaches for.
    const primary = attentionRegion(page).getByRole('button', {
      name: 'Allow',
    });
    await expect(primary).toBeVisible();
    const primaryBox = await primary.boundingBox();
    expect(
      primaryBox,
      'the approval action has no layout box at 390',
    ).toBeTruthy();
    expect(primaryBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);

    const bulk = bulkDismiss(page);
    await expect(bulk).toBeVisible();
    await expect(bulk).toBeEnabled();
    const bulkBox = await bulk.boundingBox();
    expect(bulkBox, 'the bulk action has no layout box at 390').toBeTruthy();
    expect(bulkBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);

    // archive#3779: the row's own dismissal is a tap target of its own,
    // distinct from the bulk one above — its ⋯ menu, then the menu item.
    const rowMenu = activityRegion(page)
      .locator('.notification-card')
      .filter({ hasText: ACTIVITY_TITLE })
      .getByRole('button', { name: 'More actions' });
    await expect(rowMenu).toBeVisible();
    const rowBox = await rowMenu.boundingBox();
    expect(rowBox, 'the row menu has no layout box at 390').toBeTruthy();
    expect(rowBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(rowBox?.width ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    await rowMenu.click();
    const rowAction = page.getByRole('menuitem', { name: 'Dismiss' });
    await expect(rowAction).toBeVisible();
    const itemBox = await rowAction.boundingBox();
    expect(itemBox?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    await page.keyboard.press('Escape');

    // The regions stack: attention sits above activity in the document, and
    // nothing pushes the page sideways.
    const attentionTop = (await attentionRegion(page).boundingBox())?.y ?? -1;
    const activityTop = (await activityRegion(page).boundingBox())?.y ?? -1;
    expect(attentionTop).toBeGreaterThanOrEqual(0);
    expect(activityTop).toBeGreaterThan(attentionTop);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
});

// Controlled provider + real Hono/OrchestrationService/EventStore behind the
// managed app. These cases exercise the browser command and stale-event guard
// together, without an external account or a second runtime authority.
for (const viewport of [
  { label: 'desktop', width: 1440, height: 900 },
  { label: 'mobile', width: 390, height: 844 },
]) {
  test(`exact request inspector waits for full bound content on ${viewport.label}`, async ({
    page,
  }, testInfo) => {
    const { exactRequestBackend } = await import(
      './helpers/exact-request-backend'
    );
    const backend = await exactRequestBackend(
      page,
      testInfo.outputPath('exact-spilled-request.sqlite'),
      { spilled: true },
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/content-binding', async (route) => {
      await gate;
      await route.fallback();
    });
    try {
      await page.setViewportSize(viewport);
      await expect.poll(() => backend.current().state).toBe('found');
      await page.goto('/notifications');
      await page
        .getByRole('button', { name: 'Inspect request', exact: true })
        .click();
      const dialog = page.getByRole('dialog', {
        name: 'Inspect request',
        exact: true,
      });
      const approve = dialog.getByRole('button', {
        name: 'Approve once',
        exact: true,
      });
      await expect(approve).toBeDisabled();
      await expect(dialog.getByRole('button', { name: 'Deny' })).toBeEnabled();
      expect(backend.effects).toEqual([]);
      const capture = async (state: 'loading' | 'ready') => {
        for (const theme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme: theme });
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          await page.screenshot({
            path: testInfo.outputPath(
              'round-11-inspector-' +
                state +
                '-' +
                viewport.width +
                '-' +
                theme +
                '.png',
            ),
            animations: 'disabled',
          });
        }
      };
      await capture('loading');
      release();
      await expect(
        dialog.getByText(/Complete fixture tool content/),
      ).toBeVisible();
      await expect(approve).toBeEnabled();
      await expect(approve).toBeInViewport();
      const reviewedContent = dialog.getByRole('region', {
        name: 'Full request content',
      });
      await expect
        .poll(() =>
          reviewedContent.evaluate(
            (element) => element.scrollHeight > element.clientHeight,
          ),
        )
        .toBe(true);
      await capture('ready');
      await approve.click();
      await expect
        .poll(() => backend.effects)
        .toEqual([{ requestId: 'browser-request', decision: 'accept' }]);
    } finally {
      release();
      await backend.close();
    }
  });

  test(`exact request inspector records one decision on ${viewport.label}`, async ({
    page,
  }, testInfo) => {
    const { exactRequestBackend } = await import(
      './helpers/exact-request-backend'
    );
    const backend = await exactRequestBackend(
      page,
      testInfo.outputPath('exact-request.sqlite'),
    );
    try {
      await page.setViewportSize(viewport);
      await expect.poll(() => backend.current().state).toBe('found');
      await page.goto('/notifications');
      await page
        .getByRole('button', { name: 'Inspect request', exact: true })
        .click();
      const dialog = page.getByRole('dialog', {
        name: 'Inspect request',
        exact: true,
      });
      const approve = dialog.getByRole('button', {
        name: 'Approve once',
        exact: true,
      });
      await expect(approve).toBeEnabled();
      await expect(dialog).toHaveCSS('opacity', '1');
      await page.screenshot({
        path: testInfo.outputPath(`request-inspector-${viewport.label}.png`),
        animations: 'disabled',
      });
      await approve.click();
      await expect.poll(() => backend.effects.length).toBe(1);
      await expect
        .poll(
          () =>
            backend
              .receipts()
              .filter(
                (receipt) =>
                  receipt.commandType === 'respondToRequest' &&
                  receipt.status === 'accepted',
              ).length,
        )
        .toBe(1);
    } finally {
      await backend.close();
    }
  });
}

for (const [width, theme, escalated] of [
  [390, 'light', true],
  [390, 'dark', true],
  [1440, 'light', true],
  [1440, 'dark', true],
  [390, 'light', false],
] as const) {
  test(`the Inbox attributes only a genuine guardian reason (${width}, ${theme}, ${escalated})`, async ({
    page,
  }, testInfo) => {
    const { exactRequestBackend } = await import(
      './helpers/exact-request-backend'
    );
    const reason =
      'The only-if-asked rule requires a person for this file inspection.';
    const backend = await exactRequestBackend(
      page,
      testInfo.outputPath('guardian-request.sqlite'),
      { approval: escalated ? { guardianReason: reason } : {} },
    );
    try {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme });
      await expect.poll(() => backend.current().state).toBe('found');
      const inspection = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === 'GET' &&
          url.pathname ===
            '/api/orchestration/sessions/browser-request-session/requests/browser-request' &&
          url.searchParams.get('eventId') === 'browser-opened-a'
        );
      });
      await page.goto('/notifications');
      expect((await inspection).ok()).toBe(true);
      const approval = page.getByRole('button', {
        name: 'Approve once',
        exact: true,
      });
      await expect(approval).toBeEnabled();
      const quotation = page.locator('q').filter({ hasText: reason });
      if (escalated) {
        await expect(
          page.getByText('Approval guardian', { exact: true }),
        ).toBeVisible();
        await expect(quotation).toHaveCount(1);
        await page
          .locator('.station-startup')
          .first()
          .waitFor({ state: 'hidden' });
        await testInfo.attach('guardian-approval', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
      } else {
        await expect(
          page.getByText('Approval guardian', { exact: true }),
        ).toHaveCount(0);
        await expect(quotation).toHaveCount(0);
      }
      await expect(
        page.locator('q').filter({ hasText: 'Fake guardian field' }),
      ).toHaveCount(0);
      await approval.click();
      await expect.poll(() => backend.effects.length).toBe(1);
      await expect(approval).toHaveCount(0);
    } finally {
      await backend.close();
    }
  });
}

for (const width of [390, 1440]) {
  test(`the Project row counts the server approval until its actual request is resolved (${width}px)`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    const { exactRequestBackend } = await import(
      './helpers/exact-request-backend'
    );
    const request = createAuthenticatedE2ERequest(page.request);
    const slug = 'sidebar-approval-project';
    const otherSlug = 'sidebar-idle-project';
    const createProject = async (name: string, slug: string) => {
      const response = await request.post(`${API}/api/projects`, {
        data: { name, slug },
      });
      expect(response.status()).toBe(201);
    };
    await createProject('Approval project', slug);
    await createProject('Unaffected project', otherSlug);
    const backend = await exactRequestBackend(
      page,
      testInfo.outputPath('sidebar-request.sqlite'),
      { projectSlug: slug },
    );
    try {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await expect.poll(() => backend.current().state).toBe('found');
      const projection = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/attention' &&
          response.ok(),
      );
      await page.goto('/notifications');
      expect((await (await projection).json()).data.items).toContainEqual(
        expect.objectContaining({ kind: 'approval', projectSlug: slug }),
      );
      const mobile = width === 390;
      const drawer = page.getByRole('navigation', {
        name: 'Mobile navigation',
      });
      const toggle = page.getByRole('banner').getByRole('button', {
        name: 'Toggle menu',
        exact: true,
      });
      if (mobile) await toggle.click();
      const rail = mobile
        ? drawer
        : page.getByRole('navigation', { name: 'Primary navigation' });
      const project = rail.getByRole('button', { name: /^Approval project/ });
      const other = rail.getByRole('button', { name: /^Unaffected project/ });
      await expect(project).toHaveAccessibleName(
        'Approval project Needs you: 1',
      );
      await expect(other).not.toHaveAccessibleName(/Needs you/);
      if (mobile)
        await drawer.getByRole('button', { name: 'Close navigation' }).click();
      await attentionRegion(page)
        .getByRole('button', { name: 'Approve once', exact: true })
        .click();
      await expect.poll(() => backend.effects.length).toBe(1);
      if (mobile) await toggle.click();
      await expect(project).not.toHaveAccessibleName(/Needs you/);
    } finally {
      await backend.close();
      for (const projectSlug of [slug, otherSlug]) {
        expect(
          (await request.delete(`${API}/api/projects/${projectSlug}`)).ok(),
        ).toBe(true);
      }
    }
  });
}

test('exact request inspector refuses a same-ID request reopened after inspection', async ({
  page,
}, testInfo) => {
  const { exactRequestBackend } = await import(
    './helpers/exact-request-backend'
  );
  const backend = await exactRequestBackend(
    page,
    testInfo.outputPath('exact-request.sqlite'),
  );
  try {
    await expect.poll(() => backend.current().state).toBe('found');
    await page.goto('/notifications');
    await page
      .getByRole('button', { name: 'Inspect request', exact: true })
      .click();
    const dialog = page.getByRole('dialog', {
      name: 'Inspect request',
      exact: true,
    });
    await expect(
      dialog.getByRole('button', { name: 'Approve once' }),
    ).toBeEnabled();
    backend.reopen();
    await expect
      .poll(() => {
        const value = backend.current();
        return value.state === 'found' ? value.event.id : null;
      })
      .toBe('browser-opened-b');
    await dialog.getByRole('button', { name: 'Approve once' }).click();
    await expect(
      dialog.getByText("Couldn't confirm the decision"),
    ).toBeVisible();
    expect(backend.effects).toHaveLength(0);
    expect(
      backend
        .receipts()
        .some(
          (receipt) =>
            receipt.commandType === 'respondToRequest' &&
            receipt.status === 'rejected',
        ),
    ).toBe(true);
    await dialog.getByRole('button', { name: 'Check request again' }).click();
    await expect(
      dialog.getByText(/changed after the attention item/),
    ).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: 'Approve once' }),
    ).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath('request-inspector-stale.png'),
      animations: 'disabled',
    });
  } finally {
    await backend.close();
  }
});
