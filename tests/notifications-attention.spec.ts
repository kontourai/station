import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AttentionItem,
  isStandingAttentionKind,
} from '@kontourai/station-contracts/attention';
import type { Locator, Page, TestInfo } from '@playwright/test';
import {
  type AuthenticatedE2ERequest,
  createAuthenticatedE2ERequest,
  expect,
  test,
} from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const API = resolveE2EApiBase();

const APPROVAL_TITLE = 'Fixture approval request';
const UPDATE_TITLE = 'Fixture update';

interface AttentionSnapshot {
  items: AttentionItem[];
  needsYouCount: number;
}

async function readAttention(
  request: AuthenticatedE2ERequest,
): Promise<AttentionSnapshot> {
  const response = await request.get(`${API}/api/attention`);
  expect(response.status(), 'GET /api/attention').toBe(200);
  return (await response.json()).data as AttentionSnapshot;
}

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
async function seedOneOfEach(request: AuthenticatedE2ERequest) {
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
      title: UPDATE_TITLE,
      priority: 'normal',
    },
  });
  expect(activity.status(), 'seeding the activity item').toBe(201);
  expect((await readAttention(request)).needsYouCount).toBe(
    before.needsYouCount + 1,
  );
  return ((await activity.json()).data as { id: string }).id;
}

function views(page: Page) {
  return page.getByRole('tablist', { name: 'Notification views' });
}

/** A row in the Inbox list, named by its title. */
function listRow(page: Page, title: string) {
  return page.getByRole('button', { name: title, exact: true });
}

function details(page: Page) {
  return page.getByRole('region', { name: 'Notification details' });
}

const PREFERENCES = `${API}/api/me/preferences`;

/** Keeps a picture with the run, and where a review run collects them. */
function evidenceCapture(page: Page, testInfo: TestInfo) {
  const evidence = process.env.STATION_NOTIFICATION_EVIDENCE_DIR;
  return async (name: string) => {
    await page.screenshot({
      path: testInfo.outputPath(name),
      animations: 'disabled',
    });
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      cpSync(testInfo.outputPath(name), join(evidence, name));
    }
  };
}

/** Reads the person's choices; the result puts them back. */
async function preferencesToRestore(request: AuthenticatedE2ERequest) {
  const before = await request.get(PREFERENCES);
  expect(before.ok()).toBe(true);
  const original = (await before.json()).data.values;
  return async () => {
    const restored = await request.patch(PREFERENCES, {
      data: {
        theme: original.theme ?? null,
        motion: original.motion ?? null,
      },
    });
    expect(restored.ok()).toBe(true);
  };
}

function bell(page: Page) {
  return page.getByRole('banner').getByRole('button', { name: /^Inbox/ });
}

test.describe('Inbox with persisted Station updates', () => {
  test.beforeEach(async ({ authenticatedRequest }) => {
    await resetInbox(authenticatedRequest);
  });

  test.afterEach(async ({ authenticatedRequest }) => {
    await resetInbox(authenticatedRequest);
  });

  test('alert and motion choices persist in Settings', async ({
    page,
    authenticatedRequest,
  }, testInfo) => {
    const capture = evidenceCapture(page, testInfo);
    const restore = await preferencesToRestore(authenticatedRequest);
    await page.setViewportSize({ width: 1440, height: 900 });
    try {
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
      await expect(page).toHaveURL(/\/inbox$/);
      await expect(toast).toHaveCount(0);
      await expect(
        page
          .getByRole('region', { name: 'Recent app messages' })
          .getByText('Your alerts are ready'),
      ).toBeVisible();
      await page.goto('/settings?view=notifications');
      await alerts.selectOption('all');
      await page.setViewportSize({ width: 390, height: 844 });
      const motionLink = page.getByRole('link', {
        name: 'Change motion settings',
      });
      await expect(motionLink).toBeVisible();
      const target = await motionLink.boundingBox();
      expect(target?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(target?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      await motionLink.press('Enter');
      const motion = page.getByRole('radiogroup', { name: 'Motion' });
      await expect(motion.getByRole('radio', { name: 'System' })).toBeFocused();
      await page.setViewportSize({ width: 1440, height: 900 });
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
        const current = await authenticatedRequest.get(PREFERENCES);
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
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    } finally {
      await restore();
    }
  });

  test('the split inbox opens from the bell and returns to the same list on a phone', async ({
    page,
    authenticatedRequest,
  }, testInfo) => {
    await seedOneOfEach(authenticatedRequest);
    const capture = evidenceCapture(page, testInfo);
    const restore = await preferencesToRestore(authenticatedRequest);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/inbox');
    // Needs attention lists the request; All lists the update too.
    await expect(listRow(page, APPROVAL_TITLE)).toBeVisible();
    await views(page).getByRole('tab', { name: 'All', exact: true }).click();
    await expect(listRow(page, UPDATE_TITLE)).toBeVisible();
    await views(page)
      .getByRole('tab', { name: /^Needs attention/ })
      .click();
    await capture('inbox-before-1440.png');
    try {
      const details = page.getByRole('region', {
        name: 'Notification details',
      });
      const row = page.getByRole('button', {
        name: APPROVAL_TITLE,
        exact: true,
      });
      const views = page.getByRole('tablist', { name: 'Notification views' });
      const needs = views.getByRole('tab', { name: /^Needs attention/ });
      for (const theme of ['light', 'dark'] as const) {
        const chosen = await authenticatedRequest.patch(PREFERENCES, {
          data: { theme },
        });
        expect(chosen.ok()).toBe(true);
        await page.goto('/appearance');
        await bell(page).click();
        await page.getByRole('link', { name: 'Open inbox' }).click();
        await expect(page).toHaveURL(/\/inbox$/);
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
          await expect(
            page.getByRole('heading', { level: 1, name: 'Inbox', exact: true }),
          ).toBeVisible();
          await expect(row).toBeVisible();
          if (width === 390) {
            const tabs = views.getByRole('tab');
            await expect(tabs).toHaveCount(4);
            for (const tab of await tabs.all()) {
              const box = await tab.boundingBox();
              expect(box?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
              expect(box?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
            }
          }
          const filters = page.getByRole('button', {
            name: 'Filters',
            exact: true,
          });
          await filters.click();
          await expect(page.getByLabel('From', { exact: true })).toBeVisible();
          const search = page.getByPlaceholder('Search the inbox…');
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
          // A synthetic approval has no verified request to act on.
          await expect(details.getByText('Needs approval')).toBeVisible();
          await expect(
            details.getByRole('button', { name: /^(Allow|Allow once)$/ }),
          ).toHaveCount(0);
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
            .getByRole('button', { name: UPDATE_TITLE, exact: true })
            .click();
          await expect(details.getByText(UPDATE_TITLE)).toBeVisible();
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
      await restore();
    }
  });

  test('the Inbox reconciles a stored update delivered before the live stream opens', async ({
    page,
    authenticatedRequest,
  }) => {
    await seedOneOfEach(authenticatedRequest);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = false;
    await page.route('**/api/orchestration/events?*', async (route) => {
      waiting = true;
      await gate;
      await route.continue();
    });
    const title = 'Report completed during startup';
    try {
      await page.goto('/inbox');
      await views(page).getByRole('tab', { name: 'All', exact: true }).click();
      await expect(listRow(page, UPDATE_TITLE)).toBeVisible();
      await expect.poll(() => waiting).toBe(true);
      const created = await authenticatedRequest.post(`${API}/notifications`, {
        data: { category: 'info', title, priority: 'high' },
      });
      expect(created.status()).toBe(201);
      const { id } = (await created.json()).data;
      await expect
        .poll(async () => {
          const read = await authenticatedRequest.get(
            `${API}/notifications?inbox=1`,
          );
          expect(read.ok()).toBe(true);
          return (await read.json()).data.find(
            (row: { id: string }) => row.id === id,
          )?.status;
        })
        .toBe('delivered');
    } finally {
      release();
    }
    await expect(listRow(page, title)).toBeVisible();
    await expect(
      page.getByTestId('toast-card').filter({ hasText: title }),
    ).toHaveCount(0);
  });

  test('Mark all done leaves server-side approval state and the bell count intact', async ({
    page,
    authenticatedRequest,
  }) => {
    const updateId = await seedOneOfEach(authenticatedRequest);
    const initial = await readAttention(authenticatedRequest);
    await page.goto('/notifications');
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      views(page).getByRole('tab', {
        name: new RegExp(`^Needs attention\\s*${initial.needsYouCount}$`),
      }),
    ).toBeVisible();
    const approval = listRow(page, APPROVAL_TITLE);
    await expect(approval).toBeVisible();
    // Needs attention lists the request, never the update.
    await expect(listRow(page, UPDATE_TITLE)).toHaveCount(0);
    const bellName = `Inbox, ${initial.needsYouCount} ${initial.needsYouCount === 1 ? 'needs' : 'need'} you`;
    await expect(bell(page)).toHaveAccessibleName(bellName);
    await views(page).getByRole('tab', { name: 'All', exact: true }).click();
    await expect(listRow(page, UPDATE_TITLE)).toBeVisible();
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === 'DELETE' &&
        new URL(response.url()).pathname ===
          `/notifications/activity/${updateId}`,
    );
    await page.getByRole('button', { name: 'Mark all done' }).click();
    await expect(
      page.getByRole('button', { name: 'Undo', exact: true }),
    ).toBeVisible();
    expect((await saved).ok()).toBe(true);
    expect((await readAttention(authenticatedRequest)).needsYouCount).toBe(
      initial.needsYouCount,
    );
    await expect(approval).toBeVisible();
    await expect(bell(page)).toHaveAccessibleName(bellName);
    const response = await authenticatedRequest.get(`${API}/notifications`);
    expect(response.ok()).toBe(true);
    expect((await response.json()).data).toContainEqual(
      expect.objectContaining({ id: updateId, status: 'dismissed' }),
    );
  });

  test('the update row menu records Mark done and keeps the record', async ({
    page,
    authenticatedRequest,
  }) => {
    const updateId = await seedOneOfEach(authenticatedRequest);
    await page.goto('/inbox');
    await views(page).getByRole('tab', { name: 'All', exact: true }).click();
    await listRow(page, UPDATE_TITLE).click();
    await details(page).getByRole('button', { name: 'More actions' }).click();
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === 'DELETE' &&
        new URL(response.url()).pathname ===
          `/notifications/activity/${updateId}`,
    );
    await page.getByRole('menuitem', { name: 'Mark done' }).click();
    expect((await saved).ok()).toBe(true);
    const response = await authenticatedRequest.get(`${API}/notifications`);
    expect(response.ok()).toBe(true);
    expect((await response.json()).data).toContainEqual(
      expect.objectContaining({ id: updateId, status: 'dismissed' }),
    );
  });

  test('the phone keeps the update menu and bulk control reachable', async ({
    page,
    authenticatedRequest,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedOneOfEach(authenticatedRequest);
    await page.goto('/inbox');
    await views(page).getByRole('tab', { name: 'All', exact: true }).click();
    const bulk = page.getByRole('button', { name: 'Mark all done' });
    await expect(bulk).toBeVisible();
    await listRow(page, UPDATE_TITLE).click();
    for (const control of [
      details(page).getByRole('button', { name: 'More actions' }),
    ]) {
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(box?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    }
    await page.getByRole('button', { name: /Back to list/ }).click();
    const box = await bulk.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(box?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
});

/**
 * The exact request in the Inbox's details. A wide Inbox selects the first
 * request by itself; a phone lists first, so the person opens the row.
 */
async function openRequest(page: Page) {
  const request = page.getByTestId('exact-request-inline');
  const row = page.locator('[data-split-pane-nav^="item:attention:"]').first();
  await expect(request.or(row).first()).toBeVisible();
  if (!(await request.isVisible())) await row.click();
  await expect(request).toBeVisible();
  return request;
}

async function allowAfterReading(scope: Page | Locator) {
  const approval = scope.getByRole('button', {
    name: 'Allow once',
    exact: true,
  });
  const expand = scope.getByRole('button', { name: 'Show all', exact: true });
  await expect(approval).toBeVisible();
  if (await expand.isVisible()) {
    await expect(approval).toBeDisabled();
    await expand.click();
  }
  await expect(approval).toBeEnabled();
  return approval;
}

// Controlled provider + real Hono/OrchestrationService/EventStore behind the
// managed app. These cases exercise the browser command and stale-event guard
// together, without an external account or a second runtime authority.
for (const viewport of [
  { label: 'desktop', width: 1440, height: 900 },
  { label: 'mobile', width: 390, height: 844 },
]) {
  test(`inline exact request waits for full bound content on ${viewport.label}`, async ({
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
      await page.goto('/inbox');
      const request = await openRequest(page);
      const approve = request.getByRole('button', {
        name: 'Allow once',
        exact: true,
      });
      await expect(approve).toBeHidden();
      await expect(request.getByRole('button', { name: 'Deny' })).toBeEnabled();
      expect(backend.effects).toEqual([]);

      release();
      await expect(
        request.getByText(/Complete fixture tool content/),
      ).toBeVisible();
      const showAll = request.getByRole('button', { name: 'Show all' });
      if (await showAll.isVisible()) await showAll.click();
      await expect(approve).toBeEnabled();
      await approve.click();
      await expect
        .poll(() => backend.effects)
        .toEqual([{ requestId: 'browser-request', decision: 'accept' }]);
    } finally {
      release();
      await backend.close();
    }
  });

  test(`the inline exact request records one decision on ${viewport.label}`, async ({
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
      await page.goto('/inbox');
      const request = await openRequest(page);
      const approve = await allowAfterReading(request);
      await expect(request.getByText(/fixture_read/)).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`inbox-inline-request-${viewport.label}.png`),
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
      await page.goto('/inbox');
      const request = await openRequest(page);
      expect((await inspection).ok()).toBe(true);
      const approval = await allowAfterReading(request);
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
      // The local receipt hides Allow before the server projects the decision.
      // Keep the SQLite reader alive until the Inbox has read that result.
      const refresh = page.waitForResponse(
        (response) =>
          backend.effects.length > 0 &&
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname === '/api/attention',
      );
      await approval.click();
      const result = await refresh;
      expect(result.ok()).toBe(true);
      expect((await result.json()).data.items).not.toContainEqual(
        expect.objectContaining({ kind: 'approval' }),
      );
      expect(backend.effects).toEqual([
        { requestId: 'browser-request', decision: 'accept' },
      ]);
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
      await page.goto('/inbox');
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
      const project = rail
        .getByRole('button')
        .and(rail.getByTitle('Open Approval project'));
      const other = rail
        .getByRole('button')
        .and(rail.getByTitle('Open Unaffected project'));
      await expect(project).toHaveAccessibleName(
        'Approval project Needs you: 1',
      );
      await expect(other).toHaveAccessibleName('Unaffected project');
      if (mobile)
        await drawer.getByRole('button', { name: 'Close navigation' }).click();
      const allow = await allowAfterReading(await openRequest(page));
      await allow.click();
      await expect.poll(() => backend.effects.length).toBe(1);
      if (mobile) await toggle.click();
      await expect(project).toHaveAccessibleName('Approval project');
      await expect(other).toHaveAccessibleName('Unaffected project');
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

test('the inline approval refuses a same-ID request reopened after inspection', async ({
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
    await page.goto('/inbox');
    const request = page.getByTestId('exact-request-inline');
    const allow = await allowAfterReading(request);
    backend.reopen();
    await expect
      .poll(() => {
        const value = backend.current();
        return value.state === 'found' ? value.event.id : null;
      })
      .toBe('browser-opened-b');
    await allow.click();
    await expect(
      request.getByText("Couldn't confirm the decision"),
    ).toBeVisible();
    expect(backend.effects).toHaveLength(0);
    expect(
      backend
        .receipts()
        .filter(
          (receipt) =>
            receipt.commandType === 'respondToRequest' &&
            receipt.status === 'accepted',
        ),
    ).toHaveLength(0);
    await expect(allow).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath('inbox-inline-stale.png'),
      animations: 'disabled',
    });
  } finally {
    await backend.close();
  }
});
