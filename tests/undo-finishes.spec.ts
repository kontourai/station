import type { Page } from '@playwright/test';
import {
  type AuthenticatedE2ERequest,
  test as authenticatedTest,
  expect,
} from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';

const test = authenticatedTest;
const API = resolveE2EApiBase();

interface Subject {
  name: string;
  /** Creates the record and says whether Station still has it. */
  create: (
    api: AuthenticatedE2ERequest,
    title: string,
  ) => Promise<() => Promise<boolean>>;
  /** Opens the page and asks for the change that Undo can still take back. */
  ask: (page: Page, title: string) => Promise<void>;
  /** The request that makes the change. */
  write: (url: URL, method: string) => boolean;
  pending: (title: string) => string;
  done: (title: string) => string;
  kept: (title: string) => string;
  failed: (title: string) => string;
}

async function setApps(api: AuthenticatedE2ERequest, enabled: boolean) {
  const response = await api.put(`${API}/api/feature-previews/pane-apps`, {
    data: { enabled },
  });
  expect(response.status(), await response.text()).toBe(200);
}

function board({ apps }: { apps: boolean }): Subject {
  return {
    name: apps ? 'an app' : 'a Board',
    create: async (api, title) => {
      await setApps(api, apps);
      const slug = title.toLowerCase().replaceAll(' ', '-');
      const created = await api.post(`${API}/api/me/layouts`, {
        data: { slug, name: title },
      });
      expect(created.status()).toBe(201);
      return async () => {
        const list = await api.get(`${API}/api/me/layouts`);
        expect(list.status()).toBe(200);
        return ((await list.json()).data as { slug: string }[]).some(
          (row) => row.slug === slug,
        );
      };
    },
    ask: async (page, title) => {
      await page.goto('/');
      const map = page.getByRole('button', { name: /workspace map$/ });
      if ((await map.getAttribute('aria-label')) === 'Expand workspace map')
        await map.click();
      await page.getByRole('button', { name: title, exact: true }).hover();
      await page.getByRole('button', { name: `${title} actions` }).click();
      const [open, confirm] = apps
        ? ['Remove…', 'Remove']
        : ['Delete', 'Delete'];
      await page.getByRole('menuitem', { name: open, exact: true }).click();
      await page.getByRole('menuitem', { name: confirm, exact: true }).click();
    },
    write: (url, method) =>
      method === 'DELETE' && url.pathname.startsWith('/api/me/layouts/'),
    pending: (title) => `Deleting ${title}…`,
    done: (title) => `Deleted ${title}`,
    kept: (title) => `Kept ${title}`,
    failed: (title) => `${title} was not deleted.`,
  };
}

const inbox: Subject = {
  name: 'an Inbox update',
  create: async (api, title) => {
    const created = await api.post(`${API}/notifications`, {
      data: { title, category: 'job-completed' },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { id } = (await created.json()).data as { id: string };
    return async () => {
      const list = await api.get(`${API}/notifications`);
      expect(list.status()).toBe(200);
      return (
        (await list.json()).data as { id: string; status: string }[]
      ).some((row) => row.id === id && row.status !== 'dismissed');
    };
  },
  ask: async (page, title) => {
    await page.goto('/inbox');
    const row = page.locator('.finished-row').filter({ hasText: title });
    await row.hover();
    await row.getByRole('button', { name: `Actions for ${title}` }).click();
    await page.getByRole('menuitem', { name: 'Mark done' }).click();
  },
  write: (url, method) =>
    method === 'DELETE' && url.pathname.startsWith('/notifications/activity/'),
  pending: () => 'Marking done…',
  done: () => 'Marked done',
  kept: () => 'Reopened',
  failed: () => "Couldn't mark it done.",
};

for (const subject of [board({ apps: false }), board({ apps: true }), inbox]) {
  test.describe(subject.name, () => {
    let title: string;
    let exists: () => Promise<boolean>;
    const notice = (page: Page, text: string) =>
      page.getByTestId('toast-stack').getByText(text, { exact: true });

    test.beforeEach(async ({ authenticatedRequest, page }, testInfo) => {
      title = `Undo ${Date.now()} ${testInfo.workerIndex}`;
      exists = await subject.create(authenticatedRequest, title);
      await subject.ask(page, title);
      await expect(notice(page, subject.pending(title))).toBeVisible();
      expect(await exists(), 'nothing is sent while Undo is offered').toBe(
        true,
      );
    });

    test('is finished when the page is reloaded during the wait', async ({
      page,
    }) => {
      await page.reload();
      await expect.poll(exists).toBe(false);
    });

    test('is finished when the tab is closed during the wait', async ({
      page,
    }) => {
      await page.close();
      await expect.poll(exists).toBe(false);
    });

    test('is left as it was when the tab closes without a connection', async ({
      page,
      context,
    }) => {
      await context.setOffline(true);
      await page.close();
      await context.setOffline(false);
      const again = await context.newPage();
      await again.goto('/inbox');
      await expect(
        again.getByRole('heading', { level: 1, name: 'Inbox' }),
      ).toBeAttached();
      expect(await exists()).toBe(true);
    });

    test('is kept by Undo, also after a reload', async ({ page }) => {
      const writes: string[] = [];
      page.on('request', (request) => {
        if (subject.write(new URL(request.url()), request.method()))
          writes.push(request.url());
      });
      await page
        .getByTestId('toast-stack')
        .getByRole('button', { name: 'Undo', exact: true })
        .click();
      await expect(notice(page, subject.kept(title))).toBeVisible();
      await page.reload();
      await expect(page.getByText(title).first()).toBeVisible();
      expect(writes).toEqual([]);
      expect(await exists()).toBe(true);
    });

    test('says it failed when Station refuses, and Try again finishes it', async ({
      page,
    }) => {
      let refuse = true;
      await page.route(
        (url) =>
          /^\/(api\/me\/layouts|notifications\/activity)\//.test(url.pathname),
        async (route) => {
          const request = route.request();
          if (refuse && subject.write(new URL(request.url()), request.method()))
            await route.fulfill({
              status: 503,
              json: { success: false, error: 'Station is busy.' },
            });
          else await route.fallback();
        },
      );
      // Closing the notice gives up Undo, so the change is sent now.
      await page
        .getByTestId('toast-stack')
        .getByRole('button', { name: /^Dismiss/ })
        .first()
        .click();
      await expect(notice(page, subject.failed(title))).toBeVisible();
      await expect(notice(page, subject.done(title))).toHaveCount(0);
      expect(await exists()).toBe(true);
      refuse = false;
      await page
        .getByTestId('toast-stack')
        .getByRole('button', { name: 'Try again' })
        .click();
      await expect(notice(page, subject.done(title))).toBeVisible();
      expect(await exists()).toBe(false);
    });
  });
}

test.afterAll(async ({ playwright }) => {
  // The preview is left as it was found: off.
  const request = await playwright.request.newContext();
  const { createAuthenticatedE2ERequest } = await import(
    './helpers/authenticated-request'
  );
  await setApps(createAuthenticatedE2ERequest(request), false);
  await request.dispose();
});
