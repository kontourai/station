import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import { chatDockShell } from './helpers/region-placement';
import { enableChatWorkspacePreview } from './helpers/station-shell-fixtures';
import { strayPresses } from './helpers/stray-presses';
import { json, mockTaskFirstHome } from './helpers/task-first-home';

/**
 * The left panel lists places and Projects, no chats. What it no longer lists
 * is one press away: every chat on the Chats page, by search, and a new one
 * from its Project's own row. The sessions, Projects and requests are
 * fixtures; the panel, the dock and the pages are real.
 */
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const chat = (
  id: string,
  title: string,
  projectSlug: string | undefined,
  minutes: number,
  extra: Record<string, unknown> = {},
) => ({
  threadId: id,
  conversationId: id,
  displayTitle: title,
  provider: 'codex',
  model: 'gpt-5.3-codex',
  projectSlug,
  assignedAgentSlug: 'codex-agent',
  status: 'ready',
  lifecycleState: 'idle',
  hasActiveTurn: false,
  createdAt: ago(minutes + 60),
  updatedAt: ago(minutes),
  isLoaded: true,
  isPersisted: true,
  eventCount: 0,
  controlMode: 'station-owned',
  answerability: { answerable: true },
  ...extra,
});
const CHATS = [
  chat('c1', 'Approve the invoice migration', 'billing', 4, {
    lifecycleState: 'needs_input',
  }),
  chat('c2', 'Trim the pricing page bundle', 'station', 6, {
    status: 'running',
    lifecycleState: 'running',
    hasActiveTurn: true,
  }),
  chat('c3', 'Explain the failing nightly job', 'billing', 40),
  chat('c4', 'Tidy the release notes', undefined, 90),
];
/** Nobody has touched it for days. */
const OLD = chat('c5', 'Rename the staging cluster', undefined, 6 * 24 * 60);
const project = (slug: string, name: string) => ({
  slug,
  name,
  hasWorkingDirectory: true,
  workingDirectory: `/workspace/${slug}`,
  layoutCount: 0,
  hasKnowledge: false,
  agents: ['codex-agent'],
  createdAt: ago(9_000),
  updatedAt: ago(4),
});

async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
  await mockTaskFirstHome(page, { historyCount: 1 });
  await installMockOrchestrationSse(page);
  await page.route('**/api/projects', (route) =>
    route.fulfill(
      json([project('station', 'Station'), project('billing', 'Billing API')]),
    ),
  );
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(json([...CHATS, OLD])),
  );
  await page.route(
    /\/api\/orchestration\/(sessions|conversations)\/[^/]+\/event-window/,
    (route) => {
      const id = new URL(route.request().url()).pathname.split('/').at(-2);
      return route.fulfill(
        json({
          protocolVersion: 1,
          session: [...CHATS, OLD].find(({ threadId }) => threadId === id),
          events: [],
          hasMore: false,
          watermark: 0,
        }),
      );
    },
  );
  // "staging" matches a title. The parallel transcript search has no hits.
  await page.route('**/api/conversations/search?query=staging', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json([]))
      : route.fallback(),
  );
  // The hover card's read, when the mouse comes to rest on a chat.
  await page.route(
    /\/api\/orchestration\/sessions\/c\d\/inventory\?/,
    (route) =>
      route.fulfill({
        status: 503,
        json: { success: false, error: 'Session inventory unavailable' },
      }),
  );
  await page.route('**/api/attention', (route) =>
    route.fulfill(
      json({
        items: [
          {
            id: 'needs_input:c1',
            kind: 'needs_input',
            title: 'Which ledger?',
            sessionId: 'c1',
            source: { threadId: 'c1' },
            openHref: '/chats/c1',
            projectSlug: 'billing',
            createdAt: ago(4),
            updatedAt: ago(4),
          },
        ],
        pendingCount: 1,
      }),
    ),
  );
  await page.route('**/api/conversations/work-state', (route) =>
    route.fulfill(json({ settled: {} })),
  );
  await enableChatWorkspacePreview(page);
  await page.goto('/');
}

/** A row says its Project and state first; its menu starts with "Actions". */
const rowOf = (title: string) => new RegExp(`^(?!Actions).*${title}`);

const chatList = (page: Page, phone: boolean) =>
  phone
    ? page.locator('.mobile-inbox:visible')
    : page.getByRole('complementary', { name: 'Chats', exact: true });

/**
 * Where a chat stands that nobody has touched for days: Earlier, folded from
 * the start, or Idle where a chat stays open until it is settled.
 */
const oldSection = (list: Locator) =>
  list.getByRole('button', { name: /^(Earlier|Idle)/ });

/**
 * Folds the old chat's section away and finds the chat by its name. The
 * desktop's list opens the section for as long as the search lasts; a phone
 * searches in a window of its own.
 */
async function findOld(page: Page, list: Locator, phone: boolean) {
  const row = list.getByRole('button', { name: rowOf(OLD.displayTitle) });
  const section = oldSection(list);
  await expect(section).toBeVisible();
  if ((await section.getAttribute('aria-expanded')) === 'true')
    await section.click();
  await expect(section).toHaveAttribute('aria-expanded', 'false');
  await expect(row).toHaveCount(0);
  if (phone) {
    await page
      .getByRole('button', { name: 'Search chats', exact: true })
      .click();
    await page.getByRole('combobox', { name: 'Search chats' }).fill('staging');
    await expect(page.getByRole('option', { name: /staging/ })).toBeVisible();
    await page.keyboard.press('Escape');
    return;
  }
  const field = list.getByRole('searchbox', { name: 'Search chats' });
  await field.fill('staging');
  await expect(row).toBeVisible();
  await field.fill('');
  await expect(row).toHaveCount(0);
}

for (const width of [1440, 390]) {
  const phone = width < 768;
  test.describe(`${width}px`, () => {
    test.use({ hasTouch: phone, isMobile: phone });
    test(`the left panel lists no chats and leads to all of them at ${width}px`, async ({
      page,
    }) => {
      await open(page, width);
      if (phone)
        await page.getByRole('button', { name: 'Toggle menu' }).click();
      const panel = page.getByRole('navigation', {
        name: phone ? 'Mobile navigation' : 'Primary navigation',
      });
      const chats = panel.getByRole('button', { name: 'Chats, 1 needs you' });
      await expect(chats).toBeVisible();
      await expect(
        panel.getByRole('button', { name: /^Billing API/ }).first(),
      ).toBeVisible();
      // Home, Chats, Automations, in this order.
      const places = await Promise.all(
        [
          panel.getByRole('button', { name: 'Home', exact: true }),
          chats,
          panel.getByRole('button', { name: 'Automations', exact: true }),
        ].map(async (row) => (await row.boundingBox())?.y ?? Number.NaN),
      );
      expect(places).toEqual([...places].sort((a, b) => a - b));
      for (const { displayTitle } of CHATS)
        await expect(panel.getByText(displayTitle)).toHaveCount(0);
      await expect(
        panel.getByRole('button', { name: /Search chats|Filter chats/ }),
      ).toHaveCount(0);

      await chats.click();
      await expect(page).toHaveURL(/\/chats/);
      const list = chatList(page, phone);
      await findOld(page, list, phone);
      await oldSection(list).click();
      for (const { displayTitle } of [...CHATS, OLD])
        await expect(
          list.getByRole('button', { name: rowOf(displayTitle) }),
        ).toBeVisible();
    });

    test(`the dock's list finds an old chat by its name at ${width}px`, async ({
      page,
    }) => {
      await open(page, width);
      const dock = chatDockShell(page);
      const list = chatList(page, phone);
      if (phone) await dock.getByRole('button', { name: /^Chats/ }).click();
      // The folded desktop panel opens with its list when its tab is pressed.
      else await dock.getByRole('tab', { name: 'Chat', exact: true }).click();
      await expect(list).toBeVisible();
      await findOld(page, list, phone);
    });
  });
}

test('a mouse press in a Project row reaches the button it points at', async ({
  page,
}) => {
  await open(page, 1440);
  const rows = page
    .getByRole('navigation', { name: 'Primary navigation' })
    .locator('.sidebar__project-row-main');
  // One without and one with a number at its end.
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText('1');
  const drawn = (row: Locator) =>
    row.evaluate((node) => {
      const { backgroundColor, outlineStyle } = getComputedStyle(node);
      return { fill: backgroundColor, ring: outlineStyle };
    });
  for (const row of await rows.all()) {
    const rest = await drawn(row);
    await row.getByRole('button').first().hover();
    const { fill } = await drawn(row);
    expect(fill).not.toBe(rest.fill);
    const buttons = await row.getByRole('button').all();
    expect(buttons).toHaveLength(4);
    let end = 0;
    for (const button of buttons) {
      const box = await button.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(end);
      end = (box?.x ?? 0) + (box?.width ?? 0);
      expect(await strayPresses(page, button)).toEqual([]);
      // The row stays filled wherever in it the mouse is.
      expect((await drawn(row)).fill).toBe(fill);
    }
  }
  // The ring goes round the whole row, as the fill does.
  await rows.nth(1).getByRole('button').first().focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  expect((await drawn(rows.nth(1))).ring).toBe('solid');
  await page.keyboard.press('Tab');
  expect((await drawn(rows.nth(1))).ring).toBe('none');
  const actions = page.getByRole('button', {
    name: 'Billing API actions',
    exact: true,
  });
  const owner = rows.filter({ has: actions });
  await page.mouse.move(1, 1);
  const rest = await drawn(owner);
  await actions.click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await page.mouse.move(1, 1);
  await expect(owner).not.toHaveCSS('background-color', rest.fill);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(owner).toHaveCSS('background-color', rest.fill);
  await expect(page).toHaveURL(/\/$/);
});
