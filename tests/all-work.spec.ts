import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import { installTaskRoomFixture } from './helpers/room-gallery-fixtures';
import { enableChatWorkspacePreview } from './helpers/station-shell-fixtures';
import { json, mockTaskFirstHome } from './helpers/task-first-home';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

/**
 * All Tasks: every Task of every Project on one page, reached from Home and by
 * search. The Tasks, Projects, chats and requests are fixtures; Home, the
 * page, the search and the way back are real.
 */
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const task = (
  id: string,
  title: string,
  status: string,
  projectId = 'station',
  extra: Record<string, unknown> = {},
) => ({
  id,
  projectId,
  title,
  description: '',
  priority: 'normal',
  status,
  createdBy: 'user',
  createdAt: ago(9_000),
  updatedAt: ago(30),
  ...extra,
});
const project = (slug: string, name: string) => ({
  id: `id-${slug}`,
  slug,
  name,
  hasWorkingDirectory: true,
  workingDirectory: `/workspace/${slug}`,
  layoutCount: 1,
  hasKnowledge: false,
  agents: ['codex-agent'],
  createdAt: ago(9_000),
  updatedAt: ago(4),
});
const ASKING: OrchestrationSessionSummary = {
  threadId: 'asks',
  conversationId: 'asks',
  displayTitle: 'Move the invoices',
  provider: 'codex',
  model: 'gpt-5.3-codex',
  projectSlug: 'station',
  assignedAgentSlug: agentId('codex-agent'),
  status: 'ready',
  lifecycleState: 'needs_input',
  hasActiveTurn: false,
  createdAt: ago(60),
  updatedAt: ago(3),
  isLoaded: true,
  isPersisted: true,
  eventCount: 0,
  controlMode: 'station-owned',
  answerability: { answerable: true },
};
const FINISHED = 'Ship the pricing page';
const OPENED = 'Fix the Android sign-in crash';
/** What each Project must say: Home the open ones, the page both. */
const COUNTS = {
  station: { name: 'Station', open: 24, waiting: 2 },
  website: { name: 'Website', open: 1, waiting: 0 },
};
const tasks = (openedId: string) => [
  // Its agent asks something: it needs a person, and does not count as waiting.
  task('asked', 'Move the invoices', 'blocked', 'station', {
    sessionId: ASKING.threadId,
    updatedAt: ago(3),
  }),
  task('blocked', 'Renew the certificate', 'blocked'),
  task('review', 'Rewrite the setup guide', 'review'),
  task('done', FINISHED, 'done'),
  task('canceled', 'Try the old importer', 'canceled'),
  task('site', 'Update the icons', 'todo', 'website'),
  task('site-done', 'Pick a typeface', 'done', 'website'),
  // Enough for the page to scroll.
  ...Array.from({ length: 20 }, (_, index) =>
    task(`more-${index}`, `Check export ${index + 1}`, 'todo', 'station', {
      updatedAt: ago(60 + index),
    }),
  ),
  // The oldest, so it stands at the end of the list.
  task(openedId, OPENED, 'todo', 'station', {
    createdAt: '2026-11-04T12:00:00.000Z',
    updatedAt: '2026-11-04T12:00:00.000Z',
    workChatConversationIds: [],
  }),
];

async function open(page: Page, width: number, theme: 'light' | 'dark') {
  await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await mockTaskFirstHome(page, { historyCount: 1 });
  await installMockOrchestrationSse(page);
  const room = await installTaskRoomFixture(page, {
    slug: 'station',
    projectUuid: 'id-station',
    scene: 'thread',
  });
  await page.route('**/api/tasks', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json(tasks(room.taskId)))
      : route.fallback(),
  );
  // The Task's page asks whether it is shared; it is not.
  await page.route(
    `**/api/projects/station/shared-work/${room.taskId}/publication`,
    (route) =>
      route.fulfill(
        json({
          kind: 'unshared',
          project: {
            stationId: 'fixture',
            localProjectId: 'id-station',
            localProjectSlug: 'station',
            portableProjectId: 'portable-station',
          },
          task: { id: room.taskId, createdAt: '2026-11-04T12:00:00.000Z' },
        }),
      ),
  );
  await page.route('**/api/projects', (route) =>
    route.fulfill(
      json(
        Object.entries(COUNTS).map(([slug, { name }]) => project(slug, name)),
      ),
    ),
  );
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(json([ASKING])),
  );
  await page.route(
    /\/api\/orchestration\/(sessions|conversations)\/[^/]+\/event-window/,
    (route) =>
      route.fulfill(
        json({
          protocolVersion: 1,
          session: ASKING,
          events: [],
          hasMore: false,
          watermark: 0,
        }),
      ),
  );
  await page.route('**/api/attention', (route) =>
    route.fulfill(
      json({
        items: [
          {
            id: 'needs_input:asks',
            kind: 'needs_input',
            title: 'Which ledger?',
            sessionId: ASKING.threadId,
            source: { threadId: ASKING.threadId },
            openHref: '/chats/asks',
            projectSlug: 'station',
            createdAt: ago(3),
            updatedAt: ago(3),
          },
        ],
        pendingCount: 1,
      }),
    ),
  );
  await enableChatWorkspacePreview(page);
  await page.goto('/');
  return room;
}

const heading = (page: Page) =>
  page.getByRole('heading', { name: 'All Tasks', exact: true, level: 1 });
const rows = (page: Page) => page.locator('.all-work__list > li');
const row = (page: Page, title: string) =>
  rows(page).getByRole('link', { name: new RegExp(title) });
const state = (page: Page) =>
  page.getByRole('button', { name: /^Task state, / });
async function chooseState(page: Page, name: string) {
  await state(page).click();
  await page
    .getByRole('menu', { name: 'Task state' })
    .getByRole('menuitemradio', { name, exact: true })
    .click();
  await expect(state(page)).toHaveAccessibleName(`Task state, ${name}`);
}
async function chooseProject(page: Page, name: string) {
  const trigger = page.getByRole('button', { name: /^Project, / });
  await trigger.click();
  await page
    .getByRole('dialog', { name: 'Project' })
    .getByRole('button', { name, exact: true })
    .click();
  await expect(trigger).toHaveAccessibleName(`Project, ${name}`);
}
const says = (page: Page, count: number) =>
  expect(
    page
      .locator('.all-work')
      .getByRole('status')
      .getByText(`${count} ${count === 1 ? 'Task' : 'Tasks'}`, { exact: true }),
  ).toHaveCount(1);
const top = async (locator: Locator) =>
  Math.round((await locator.boundingBox())?.y ?? Number.NaN);

for (const width of [390, 1440]) {
  const phone = width < 768;
  test.describe(`${width}px`, () => {
    test.use({ hasTouch: phone, isMobile: phone });

    test(`Home and All Tasks say the same numbers at ${width}px, and a finished Task is not open`, async ({
      page,
    }, testInfo) => {
      const room = await open(page, width, 'dark');
      const projects = page.getByRole('region', { name: 'Your projects' });
      // What waits is one number on Home, under "Needs you", and not here.
      for (const { name, open: count } of Object.values(COUNTS)) {
        const said = projects
          .getByRole('listitem')
          .filter({ has: page.getByRole('link', { name, exact: true }) })
          .locator('.home-projects__tasks > a');
        // A phone has no title over the column, so it says "Tasks" itself.
        await expect(said).toHaveAccessibleName(
          new RegExp(
            `^${count} ${phone ? (count === 1 ? 'Task ' : 'Tasks ') : ''}open$`,
          ),
        );
      }
      await projects
        .getByRole('link', { name: 'All Tasks', exact: true })
        .click();
      await expect(heading(page)).toBeVisible();
      await expect(page).toHaveURL(/\/tasks$/);

      await expect(state(page)).toHaveAccessibleName('Task state, Open');
      const all = Object.values(COUNTS);
      await says(
        page,
        all.reduce((sum, { open: count }) => sum + count, 0),
      );
      await expect(row(page, FINISHED)).toHaveCount(0);
      for (const { name, open: count, waiting } of all) {
        await chooseProject(page, name);
        await says(page, count);
        await expect(rows(page)).toHaveCount(count);
        await chooseState(page, 'Waiting');
        await says(page, waiting);
        await expect(rows(page)).toHaveCount(waiting);
        await chooseState(page, 'Open');
      }
      await chooseProject(page, 'All Projects');
      await chooseState(page, 'Done');
      await says(page, 2);
      await expect(row(page, FINISHED)).toContainText('Done');

      await chooseState(page, 'Open');
      await expect(row(page, 'Move the invoices')).toContainText('Needs you');
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(0);
      if (phone)
        for (const target of await page
          .locator('.all-work')
          .locator('a, button, select, input')
          .all())
          expect(
            (await target.boundingBox())?.height,
            (await target.getAttribute('aria-label')) ??
              (await target.textContent()) ??
              '',
          ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      for (const theme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.screenshot({
          path: testInfo.outputPath(`all-work-${width}-${theme}.png`),
        });
      }
      await room.cleanup();
    });

    test(`search leads to All Tasks, and a Task comes back to its place at ${width}px`, async ({
      page,
    }, testInfo) => {
      const room = await open(page, width, 'light');
      await page
        .getByRole('banner')
        .getByRole('button', { name: 'Search or run a command' })
        .click();
      const search = page.getByRole('dialog', { name: 'Command palette' });
      await search.getByRole('combobox').fill('all tasks');
      await search.getByRole('option', { name: /^All Tasks/ }).click();
      await expect(heading(page)).toBeVisible();

      await chooseProject(page, 'Station');
      await chooseState(page, 'All states');
      await expect(page).toHaveURL(/\/tasks\?.*state=all/);
      const place = page.url();
      const opened = row(page, OPENED);
      await opened.scrollIntoViewIfNeeded();
      const first = await top(rows(page).first());
      const before = await top(opened);
      // The page really is scrolled, or coming back to it proves nothing.
      expect(first).toBeLessThan(0);
      await page.screenshot({
        path: testInfo.outputPath(`all-work-end-${width}.png`),
      });

      await opened.click();
      await expect(page).toHaveURL(new RegExp(`/tasks/${room.taskId}`));
      await expect(
        page.getByRole('heading', { name: OPENED }).first(),
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`task-${width}.png`),
      });
      await page.goBack();
      await expect(heading(page)).toBeVisible();
      await expect(page).toHaveURL(place);
      await expect(state(page)).toHaveAccessibleName('Task state, All states');
      await expect
        .poll(async () => Math.abs((await top(opened)) - before))
        .toBeLessThanOrEqual(2);
      await expect(opened).toBeInViewport();
      await room.cleanup();
    });
  });
}
