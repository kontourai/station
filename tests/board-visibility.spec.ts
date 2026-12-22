import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  type AuthenticatedE2ERequest,
  expect,
  test,
} from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import {
  FIRST_RENDER_TIMEOUT_MS,
  openPillInRegionThroughMenu,
} from './helpers/region-placement';

const API = resolveE2EApiBase();
const suffix = randomUUID().slice(0, 8);
const NO_RUN_SLUG = `d8-board-no-run-${suffix}`;
const NO_RUN_NAME = 'D8 Board No Run';
const WITH_RUN_SLUG = `d8-board-with-run-${suffix}`;
const WITH_RUN_NAME = 'D8 Board With Run';
const TASK_SLUG = 'd8-demo-task';
const REDIRECT_NOTICE =
  'This project has no Builder runs yet; the Board appears when one starts';

function writeBuilderRun(workspace: string): void {
  const task = join(workspace, '.kontourai', 'flow-agents', TASK_SLUG);
  mkdirSync(task, { recursive: true });
  writeFileSync(
    join(task, 'state.json'),
    JSON.stringify({
      schema_version: '1.0',
      task_slug: TASK_SLUG,
      status: 'in_progress',
      phase: 'execution',
      updated_at: '2026-08-20T00:00:00Z',
      flow_run: {
        run_id: 'd8-run',
        definition_id: 'builder.build',
        definition_version: '1',
        status: 'in_progress',
        current_step: 'execution',
        run_ref: 'run:d8-run',
        open_gate_ids: [],
      },
      next_action: { status: 'continue', summary: 'run checks' },
    }),
  );
}

const created: string[] = [];
let workspace: string;

async function seedProject(
  request: AuthenticatedE2ERequest,
  slug: string,
  name: string,
  hasRun: boolean,
) {
  const workingDirectory = join(workspace, slug);
  mkdirSync(workingDirectory);
  if (hasRun) writeBuilderRun(workingDirectory);
  const project = await request.post(`${API}/api/projects`, {
    data: { name, slug, workingDirectory },
  });
  expect(project.status(), `creating ${slug}`).toBe(201);
  created.push(slug);
  const url = `${API}/api/projects/${slug}`;
  const layout = await request.post(`${url}/layouts`, {
    data: { slug: 'notes', name: 'Notes', type: 'custom' },
  });
  expect(layout.status(), `giving ${slug} a layout`).toBe(201);
  const availability = await request.get(`${url}/operating-state/availability`);
  expect(availability.status()).toBe(200);
  expect((await availability.json()).data.hasBuilderRun, slug).toBe(hasRun);
}

// Use the real operating-state index and the server's Project and Layout IDs for placement.
test.beforeEach(async ({ authenticatedRequest }) => {
  workspace = mkdtempSync(join(tmpdir(), 'd8-board-'));
  await seedProject(authenticatedRequest, NO_RUN_SLUG, NO_RUN_NAME, false);
  await seedProject(authenticatedRequest, WITH_RUN_SLUG, WITH_RUN_NAME, true);
});

test.afterEach(async ({ authenticatedRequest }) => {
  try {
    for (const slug of created.splice(0)) {
      const url = `${API}/api/projects/${slug}`;
      const deleted = await authenticatedRequest.delete(url);
      expect.soft(deleted.status(), `deleting ${slug}`).toBe(200);
      const check = await authenticatedRequest.get(url);
      expect.soft(check.status(), `confirming removal of ${slug}`).toBe(404);
    }
  } finally {
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  }
});

function sidebarViews(page: Page, name: string) {
  return page.getByRole('toolbar', {
    name: `${name} views in sidebar`,
    exact: true,
  });
}

function sessionBoard(page: Page, name: string) {
  return sidebarViews(page, name).getByRole('button', {
    name: 'Session board',
    exact: true,
  });
}

async function expectRedirect(page: Page) {
  await page.goto(`/projects/${NO_RUN_SLUG}/session-board`);
  await expect(page).toHaveURL(
    (url) => url.pathname === `/projects/${NO_RUN_SLUG}`,
    { timeout: 20_000 },
  );
  await expect(page.getByText(REDIRECT_NOTICE)).toBeVisible();
}

async function expectBoard(page: Page) {
  await page.goto(`/projects/${WITH_RUN_SLUG}/session-board`);
  const header = page.locator('.page-frame__header');
  await expect(header.locator('.page__title')).toHaveText('Board', {
    timeout: 20_000,
  });
  await expect(header.locator('.page__subtitle')).toHaveText(WITH_RUN_NAME);
  await expect(page.locator('.board-receipt')).toHaveText('1 item in flight', {
    timeout: 20_000,
  });
  await expect(page.getByText('1 item in flight')).toHaveCount(1);
  await expect(header.locator('.page__actions')).not.toContainText('in flight');
  await expect(page.getByText(REDIRECT_NOTICE)).toHaveCount(0);
  await expect(page).toHaveURL(
    (url) => url.pathname === `/projects/${WITH_RUN_SLUG}/session-board`,
  );
}

test.describe('Session board availability', () => {
  test('without a Builder run, redirect to Overview with a reason and no Session board', async ({
    page,
  }) => {
    await expectRedirect(page);
    const views = sidebarViews(page, NO_RUN_NAME);
    await expect(
      views.getByRole('button', { name: 'Notes', exact: true }),
    ).toBeVisible();
    await expect(
      views.getByRole('button', { name: 'Overview', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(sessionBoard(page, NO_RUN_NAME)).toHaveCount(0);
  });

  test('with a Builder run, select Session board and show one receipt for the Project', async ({
    page,
  }) => {
    await expectBoard(page);
    await expect(sessionBoard(page, WITH_RUN_NAME)).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('Notes opens in Right and survives reload while Session board offers no placement', async ({
    page,
  }) => {
    await page.goto(`/projects/${WITH_RUN_SLUG}`);
    const notes = sidebarViews(page, WITH_RUN_NAME).getByRole('button', {
      name: 'Notes',
      exact: true,
    });
    await expect(notes).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });
    await openPillInRegionThroughMenu(page, notes, 'Notes', 'Right');
    const right = page.locator('.chat-dock--right');
    const move = right.getByRole('button', { name: 'Move Notes', exact: true });
    await expect(move).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });

    // The successful Notes placement proves the lazy menu already loaded.
    await sessionBoard(page, WITH_RUN_NAME).click({ button: 'right' });
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.reload();
    await expect(move).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });
  });
});

test.describe('Session board at 390x844', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  test('the redirect and receipt fit and the populated stage is in view', async ({
    page,
  }) => {
    await expectRedirect(page);
    const overflow = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
    expect(
      await overflow(),
      'the redirect must fit the phone',
    ).toBeLessThanOrEqual(0);

    await expectBoard(page);
    expect(
      await overflow(),
      'the Board must fit the phone',
    ).toBeLessThanOrEqual(0);

    // archive#3777: the kanban strip scrolls inside the page, so the document
    // check above passes while IN FLIGHT — the only populated column — sits
    // entirely off-screen with its count. The tab strip is what states the
    // columns that the scroller hides; without it the reader lands on what
    // looks like an empty board.
    const stages = page.getByRole('tablist', { name: 'Flow stages' });
    await expect(stages).toBeVisible({ timeout: 20_000 });
    const tabs = stages.getByRole('tab');
    await expect(tabs).toHaveCount(
      await page.locator('.board-columns > *').count(),
    );
    // Every tab is a real tap target, and the strip names the populated column.
    for (const tab of await tabs.all()) {
      const box = await tab.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    await expect(stages).toContainText('In flight');

    // The board lands ON the work rather than on an empty BACKLOG: the first
    // populated column is the one scrolled into view.
    const landed = await page.evaluate(() => {
      const scroller = document.querySelector('.board-columns');
      if (!scroller) return null;
      const columns = [...scroller.children] as HTMLElement[];
      const populated = columns.findIndex(
        (column) => column.querySelectorAll('.board-cards > *').length > 0,
      );
      return {
        populated,
        scrollLeft: Math.round(scroller.scrollLeft),
        populatedOffset:
          populated >= 0
            ? Math.round(
                columns[populated].offsetLeft -
                  (scroller as HTMLElement).offsetLeft,
              )
            : -1,
      };
    });
    expect(landed?.populated ?? -1).toBeGreaterThan(0);
    expect(
      Math.abs((landed?.scrollLeft ?? 0) - (landed?.populatedOffset ?? 0)),
    ).toBeLessThanOrEqual(2);
  });
});
