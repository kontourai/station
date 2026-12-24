import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import type {
  UsageRollup,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import { chatDockShell, chooseChatRegionRow } from './helpers/region-placement';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';
import { enableChatWorkspacePreview } from './helpers/station-shell-fixtures';
import { json, mockTaskFirstHome } from './helpers/task-first-home';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

/**
 * Home with work on it: what needs the person and what runs, what finished,
 * the Projects, then the charts and their tables. The usage, automation, Task and
 * session answers are fixtures; the page, its layout and its links are real.
 */
const DAY = 86_400_000;
const now = Date.now();
const utcDay = (ago: number) =>
  new Date(now - ago * DAY).toISOString().slice(0, 10);

const session = (
  id: string,
  title: string,
  minutesAgo: number,
  extra: Record<string, unknown> = {},
) => ({
  threadId: id,
  conversationId: id,
  displayTitle: title,
  provider: 'codex',
  model: 'gpt-5.3-codex',
  projectSlug: 'station',
  assignedAgentSlug: 'codex-agent',
  status: 'ready',
  lifecycleState: 'idle',
  hasActiveTurn: false,
  createdAt: new Date(now - (minutesAgo + 60) * 60_000).toISOString(),
  updatedAt: new Date(now - minutesAgo * 60_000).toISOString(),
  isLoaded: true,
  isPersisted: true,
  eventCount: 0,
  controlMode: 'station-owned',
  answerability: { answerable: true },
  ...extra,
});
const needsInput = { lifecycleState: 'needs_input' };
const working = {
  status: 'running',
  lifecycleState: 'running',
  hasActiveTurn: true,
};
const SESSIONS = [
  session('s0', 'Tidy the release notes', 1),
  session('s1', 'Approve the invoice migration', 4, needsInput),
  session('s2', 'Pick the tax regions', 6, needsInput),
  session('s3', 'Choose a retry limit', 8, needsInput),
  session('s4', 'Confirm the new domain', 10, needsInput),
  session('s5', 'Trim the pricing bundle', 12, working),
  session('s6', 'Check links in the docs', 14, { projectSlug: undefined }),
];

const task = (id: string, status: string) => ({
  id,
  projectId: 'station',
  title: `Task ${id}`,
  description: '',
  priority: 'normal',
  status,
  createdBy: 'user',
  createdAt: new Date(now - DAY).toISOString(),
  updatedAt: new Date(now - DAY).toISOString(),
});
const TASKS = [task('t1', 'blocked'), task('t2', 'todo'), task('t3', 'done')];

const job = (
  name: string,
  displayName: string,
  outcomes: readonly string[],
): SchedulerJob =>
  ({
    name,
    displayName,
    provider: 'built-in',
    prompt: 'Report what changed.',
    enabled: true,
    consecutiveFailures: outcomes.at(-1) === 'failed' ? 1 : 0,
    recentOutcomes: { outcomes, more: false },
  }) as SchedulerJob;
const JOBS = [
  job('nightly', 'Nightly dependency check for every workspace package', [
    ...Array(11).fill('worked'),
    'failed',
  ]),
  job('weekly', 'Weekly changelog', ['worked', 'skipped']),
];

/** Fourteen days: engine tokens on some, nothing recorded on the rest. */
function usage(url: URL): UsageRollup {
  const provider = url.searchParams.get('provider');
  const tokens: Record<string, Record<number, number>> = {
    claude: { 0: 1_000_000, 1: 2_000_000, 5: 500_000 },
    codex: { 0: 400_000, 1: 1_000_000 },
  };
  const window = { from: utcDay(13), to: utcDay(0) };
  const engines = provider ? [provider] : Object.keys(tokens);
  const rows: UsageRollupRow[] = [5, 1, 0].flatMap((ago) => {
    const inputTokens = engines.reduce(
      (sum, engine) => sum + (tokens[engine]?.[ago] ?? 0),
      0,
    );
    return inputTokens
      ? [
          {
            key: `day:${utcDay(ago)}`,
            day: utcDay(ago),
            stationId: 'fixture',
            provider: engines[0],
            inputTokens,
            receiptCount: 1,
            pricingStatus: 'partial',
            ...(ago === 0
              ? {
                  reportedCostBuckets: [{ currency: 'USD', amount: 4.5 }],
                  estimatedCostBuckets: [
                    { currency: 'USD', amount: 9.25, pricingSnapshotId: 'p' },
                  ],
                }
              : {}),
          },
        ]
      : [];
  });
  return {
    window,
    rows,
    receipts: [],
    coverage: [
      {
        stationId: 'fixture',
        state: 'partial',
        window,
        observedTurnCount: 12,
        usageReportedTurnCount: 9,
        providers: Object.keys(tokens).map((engine) => ({
          provider: engine,
          state: 'complete',
          window,
          observedTurnCount: 6,
        })),
      },
    ],
  };
}

type Theme = 'light' | 'dark';
async function openHome(
  page: Page,
  options: {
    width: number;
    height?: number;
    theme?: Theme;
    sessions?: readonly unknown[];
    projects?: readonly unknown[];
    tasks?: readonly unknown[];
    jobs?: readonly SchedulerJob[];
    usageFails?: () => boolean;
    /** Holds the usage answer back until it settles. */
    usageWaits?: Promise<void>;
    path?: string;
  },
) {
  const { width, height = 900, theme = 'dark' } = options;
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await mockTaskFirstHome(page, { historyCount: 1 });
  await installMockOrchestrationSse(page);
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(json(options.sessions ?? SESSIONS)),
  );
  await page.route('**/api/tasks', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json(options.tasks ?? TASKS))
      : route.fallback(),
  );
  if (options.projects) {
    await page.route('**/api/projects', (route) =>
      route.fulfill(json(options.projects)),
    );
    // A Station with no Project offers setups found elsewhere; none here.
    await page.route('**/api/setup-imports/sources', (route) =>
      route.fulfill(json([])),
    );
  }
  await page.route('**/scheduler/jobs', (route) =>
    route.fulfill(json(options.jobs ?? JOBS)),
  );
  // The rows prefetch their transcripts; none of these chats has any events.
  await page.route(
    /\/api\/orchestration\/(sessions|conversations)\/[^/]+\/event-window/,
    (route) => {
      const id = new URL(route.request().url()).pathname.split('/').at(-2);
      return route.fulfill(
        json({
          protocolVersion: 1,
          session: SESSIONS.find(({ threadId }) => threadId === id),
          events: [],
          hasMore: false,
          watermark: 0,
        }),
      );
    },
  );
  await page.route('**/api/conversations?**', (route) =>
    route.fulfill(
      json({
        hasMore: false,
        items: [
          {
            id: 's6',
            source: 'runtime',
            agentSlug: 'codex-agent',
            title: 'Check links in the docs',
            createdAt: SESSIONS[6].createdAt,
            updatedAt: SESSIONS[6].updatedAt,
            messageCount: 4,
            mutable: false,
            readState: { unread: true, version: 1 },
          },
        ],
      }),
    ),
  );
  await page.route('**/api/analytics/usage-rollup**', async (route) => {
    await options.usageWaits;
    return options.usageFails?.()
      ? route.fulfill({
          status: 503,
          json: { success: false, error: 'Usage store is busy' },
        })
      : route.fulfill(json(usage(new URL(route.request().url()))));
  });
  // Home is only built for the Chat workspace; its off side is going.
  await enableChatWorkspacePreview(page);
  await page.goto(options.path ?? '/');
}

const box = async (locator: Locator) => {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Nothing is drawn there');
  return bounds;
};
const part = (page: Page, name: string | RegExp) =>
  page.getByRole('region', { name });
/** The charts have their figures, so the device knows each one's size. */
const chartsDrawn = (page: Page) =>
  expect(
    part(page, 'Tokens')
      .getByRole('list', { name: 'Engines' })
      .getByRole('listitem'),
  ).toHaveCount(2);
/** Every part of the board: its name, place and size. */
const places = (page: Page) =>
  page
    .locator('.home-board')
    .locator('> section, .home-stats__pane')
    .evaluateAll((parts) =>
      parts.map((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const name =
          element.getAttribute('data-chart') ??
          element.querySelector('h2')?.firstChild?.textContent;
        return [
          name,
          ...[x, y + window.scrollY, width, height].map(Math.round),
        ].join(' ');
      }),
    );
const calmWork = {
  sessions: SESSIONS.filter((one) => one.lifecycleState !== 'needs_input'),
  tasks: TASKS.filter(({ status }) => status !== 'blocked'),
  jobs: [JOBS[1]],
};

for (const width of [390, 834, 1440, 2200]) {
  test.describe(`${width}px`, () => {
    // A phone's targets answer to a finger, not to a narrow window.
    test.use({ hasTouch: width < 768, isMobile: width < 768 });
    for (const theme of ['light', 'dark'] as const) {
      test(`Home says what waits, where to pick up and how it is going at ${width}px in ${theme}`, async ({
        page,
      }, testInfo) => {
        await openHome(page, { width, theme });
        await chartsDrawn(page);
        const names = ['Start work'];
        const start = await box(page.getByRole('form', { name: 'Start work' }));
        const order = [start];
        for (const name of [
          /^Needs you 6$/,
          /^Working now 1$/,
          /^Finished 1$/,
          /^Your projects$/,
          /^The last 14 days$/,
        ]) {
          await expect(part(page, name)).toBeVisible();
          names.push(String(name));
          order.push(await box(part(page, name)));
        }
        const [, needs, working, finished, projects, stats] = order;
        expect(needs.y).toBeGreaterThanOrEqual(start.y + start.height);
        if (width < 1440) {
          for (const [index, next] of order.slice(1).entries())
            expect(next.y, names[index + 1]).toBeGreaterThanOrEqual(
              order[index].y + order[index].height,
            );
        } else {
          expect(working.y).toBeCloseTo(needs.y, 0);
          expect(working.x).toBeGreaterThan(needs.x + needs.width);
          expect(projects.x).toBeCloseTo(needs.x, 0);
        }
        if (width === 2200) {
          expect(finished.y).toBeCloseTo(needs.y, 0);
          expect(stats.y).toBeCloseTo(projects.y, 0);
          expect(finished.x + finished.width).toBeCloseTo(
            stats.x + stats.width,
            0,
          );
        }

        // Each thing once in the lists of work, and a request is only ever
        // opened from here.
        const lists = page.locator(
          '.home-board__needs, .home-board__working, .home-board__finished',
        );
        await expect(
          lists.getByText('Pick the tax regions', { exact: true }),
        ).toHaveCount(1);
        // Read out as "New: …", so it is found by its end.
        await expect(lists.getByText(/Check links in the docs$/)).toHaveCount(
          1,
        );
        await expect(page.getByRole('button', { name: /Allow/ })).toHaveCount(
          0,
        );

        // Nothing runs off the page or over another, and touch has its targets.
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          ),
        ).toBeLessThanOrEqual(0);
        for (const heading of await page.locator('.home-board__heading').all())
          expect(
            await heading.evaluate((node) =>
              [...node.children]
                .map((child) => child.getBoundingClientRect())
                .filter(({ width: wide }) => wide > 1)
                .every(
                  (rect, at, all) => at === 0 || rect.left >= all[at - 1].right,
                ),
            ),
            (await heading.textContent()) ?? '',
          ).toBe(true);
        if (width === 390)
          for (const target of await page
            .locator('.home-board')
            .locator('button, [role="slider"], .home-board__link')
            .all())
            expect(
              (await box(target)).height,
              (await target.textContent()) ?? '',
            ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        await page.screenshot({
          path: testInfo.outputPath(`home-${width}-${theme}.png`),
          fullPage: true,
        });
      });
    }
  });
}

test('the charts work from the keyboard and each has a table', async ({
  page,
}) => {
  await openHome(page, { width: 1440 });
  const plot = page.getByRole('slider', { name: 'Tokens on a day' });
  await expect(page.getByRole('list', { name: 'Engines' })).toBeVisible();
  await plot.focus();
  await expect(plot).toHaveAttribute(
    'aria-valuetext',
    /: 1\.4M tokens \(.*Claude Code 1M.*\)$/,
  );
  await page.keyboard.press('ArrowLeft');
  await expect(plot).toHaveAttribute('aria-valuetext', /: 3M tokens /);
  await page.keyboard.press('Home');
  // Station has no record for that day, which is not a zero.
  await expect(plot).toHaveAttribute('aria-valuetext', /: no usage recorded$/);

  await page.getByRole('button', { name: 'Show tables' }).click();
  for (const name of ['Tokens by engine', 'Automation runs'])
    await expect(page.getByRole('table', { name })).toBeVisible();
  await expect(
    page
      .getByRole('table', { name: 'Tokens by engine' })
      .getByText('No record'),
  ).toHaveCount(11);
  await page.getByRole('button', { name: 'Show charts' }).click();
  await expect(plot).toBeVisible();
});

test('Needs you lists five and opens the rest in place', async ({ page }) => {
  await openHome(page, { width: 1440 });
  const needs = part(page, 'Needs you 6');
  await expect(needs.getByRole('listitem')).toHaveCount(5);
  const all = needs.getByRole('button', { name: 'Show all 6' });
  await all.click();
  await expect(needs.getByRole('listitem')).toHaveCount(6);
  await expect(needs.getByRole('button', { name: 'Show fewer' })).toBeFocused();
});

test('the message box opens over the page: nothing under it moves', async ({
  page,
}) => {
  for (const width of [1440, 390]) {
    await openHome(page, { width });
    await chartsDrawn(page);
    const before = await places(page);
    const field = page.getByRole('textbox', {
      name: 'What would you like done?',
    });
    await field.click();
    await field.fill('Tidy the release notes\nand send them\nto the team');
    await expect(page.locator('.start-composer[data-open]')).toBeVisible();
    expect(await places(page)).toEqual(before);
    await field.fill('');
    await page.keyboard.press('Escape');
    await field.blur();
    await expect(page.locator('.start-composer[data-open]')).toHaveCount(0);
    expect(await places(page)).toEqual(before);
  }
});

test('Finished leaves when its chat has been opened', async ({ page }) => {
  await openHome(page, { width: 1440 });
  await expect(
    part(page, 'Finished 1').getByText('Check links in the docs'),
  ).toBeVisible();
  // Opened on another device: the Station now says it was read.
  await page.route('**/api/conversations?**', (route) =>
    route.fulfill(json({ hasMore: false, items: [] })),
  );
  await page.reload();
  await expect(part(page, 'Your projects')).toBeVisible();
  await expect(part(page, /^Finished/)).toHaveCount(0);
});

for (const width of [390, 1440]) {
  test.describe(`${width}px in place`, () => {
    test.use({ hasTouch: width < 768, isMobile: width < 768 });
    test(`usage that comes late, fails and comes back by itself moves nothing at ${width}px`, async ({
      page,
    }) => {
      let fails = false;
      let answer = () => {};
      const usageWaits = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await page.clock.install();
      const options: Parameters<typeof openHome>[1] = {
        width,
        usageFails: () => fails,
      };
      await openHome(page, options);
      await chartsDrawn(page);
      options.usageWaits = usageWaits;
      await page.reload();
      const tokens = part(page, 'Tokens');
      const notice = tokens.getByRole('status').filter({ hasText: /^From / });
      await expect(tokens).toHaveAttribute('aria-busy', 'true');
      await expect(
        part(page, 'Automations').getByText(/^Latest runs of each/),
      ).toBeVisible();
      const loading = await places(page);
      expect(loading.length).toBeGreaterThan(6);

      answer();
      await chartsDrawn(page);
      expect(await places(page)).toEqual(loading);

      // The next refresh fails: the figures stay, marked, where they were.
      fails = true;
      await page.clock.fastForward(301_000);
      await expect(notice).toBeVisible();
      expect(await places(page)).toEqual(loading);

      // Nobody presses anything.
      await expect(
        tokens.getByRole('button', { name: /Retry|Refresh/ }),
      ).toHaveCount(0);
      fails = false;
      await page.clock.fastForward(61_000);
      await expect(notice).toHaveCount(0);
      expect(await places(page)).toEqual(loading);
    });
  });

  test.describe(`${width}px before its code`, () => {
    // Its offline copy would answer before the hold below.
    test.use({
      hasTouch: width < 768,
      isMobile: width < 768,
      serviceWorkers: 'block',
    });
    for (const calm of [false, true])
      test(`Home has its shape before its code at ${width}px, ${calm ? 'nothing' : 'work'} waiting`, async ({
        page,
      }) => {
        let arrive = () => {};
        const code = new Promise<void>((resolve) => {
          arrive = resolve;
        });
        let holding = false;
        let held = 0;
        await page.route(/\/assets\/HomeBoard[^/]*\.js$/, async (route) => {
          if (holding) {
            held += 1;
            await code;
          }
          await route.continue();
        });
        await openHome(page, { width, ...(calm && calmWork) });
        await chartsDrawn(page);
        holding = true;
        await page.reload();
        await expect.poll(() => held).toBeGreaterThan(0);
        await expect(page.locator('.home-frame')).toBeVisible();
        await expect(part(page, 'Tokens')).toHaveCount(0);
        const frames = await places(page);
        expect(frames).toHaveLength(7);
        arrive();
        await chartsDrawn(page);
        expect(await places(page)).toEqual(frames);
      });
  });

  test(`the first-run Home has no board and reads no figures at ${width}px`, async ({
    page,
  }) => {
    const reads: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (/^\/(api\/analytics\/usage-rollup|scheduler\/jobs)$/.test(pathname))
        reads.push(pathname);
    });
    await openHome(page, { width, sessions: [], tasks: [], projects: [] });
    await expect(page.getByRole('form', { name: 'Start work' })).toBeVisible();
    // Past the idle period the board would have loaded in.
    await expect(
      page.getByRole('heading', { name: 'Start your first conversation' }),
    ).toBeVisible();
    await expect(page.locator('.home-board')).toHaveCount(0);
    expect(reads).toEqual([]);
  });
}

test.describe('chats stay one step from the sidebar', () => {
  for (const width of [1440, 390]) {
    test(`the sidebar lists places, not chats, and Chats holds the list at ${width}px`, async ({
      page,
    }) => {
      const phone = width === 390;
      await openHome(page, { width });
      if (phone)
        await page.getByRole('button', { name: 'Toggle menu' }).click();
      const nav = page.getByRole('navigation', {
        name: phone ? 'Mobile navigation' : 'Primary navigation',
      });
      const rows = nav.locator('.sidebar__body');
      await expect(
        nav.getByRole('button', { name: 'Chats', exact: true }),
      ).toBeVisible();
      const order = await rows
        .getByRole('button', { name: /^(Home|Chats|Automations)$/ })
        .allInnerTexts();
      expect(order.map((text) => text.trim())).toEqual([
        'Home',
        'Chats',
        'Automations',
      ]);
      await expect(nav.getByTestId('inbox-row')).toHaveCount(0);
      await expect(
        nav.getByRole('button', { name: /search chats/i }),
      ).toHaveCount(0);

      await nav.getByRole('button', { name: 'Chats', exact: true }).click();
      const list = phone
        ? page.getByRole('region', { name: 'Chats', exact: true })
        : page.getByRole('complementary', { name: 'Chats' });
      const row = (title: string) =>
        list.getByTestId('inbox-row').filter({ hasText: title });
      await expect(row('Approve the invoice migration')).toBeVisible();
      await expect(row('Trim the pricing bundle')).toBeVisible();
      await expect(row('Check links in the docs')).toHaveAttribute(
        'data-unread',
        '',
      );
      if (phone) return;

      // What the sidebar's own list and toolbar offered.
      await list.getByRole('combobox', { name: 'Status' }).selectOption({
        label: 'Needs you',
      });
      await expect(row('Trim the pricing bundle')).toHaveCount(0);
      await expect(row('Approve the invoice migration')).toBeVisible();
      await list.getByRole('combobox', { name: 'Status' }).selectOption({
        label: 'All statuses',
      });
      await page.keyboard.press('ControlOrMeta+o');
      const palette = page.getByRole('dialog', { name: 'Open chat' });
      await expect(palette).toBeVisible();
      await palette
        .getByRole('combobox', { name: 'Search chats' })
        .fill('pricing');
      await expect(
        palette.getByRole('option', { name: /Trim the pricing bundle/ }),
      ).toBeVisible();
      await expect(
        palette.getByRole('option', { name: /Approve the invoice/ }),
      ).toHaveCount(0);
      await expect(palette.getByText('Open in dock')).toBeVisible();
      await page.keyboard.press('Escape');

      // Marked done there, a chat leaves Home; the list can reopen it.
      const title = 'Check links in the docs';
      await nav.getByRole('button', { name: 'Home', exact: true }).click();
      await expect(part(page, 'Finished 1').getByText(title)).toBeVisible();
      await nav.getByRole('button', { name: 'Chats', exact: true }).click();
      await row(title).hover();
      await row(title)
        .getByRole('button', { name: `Actions for ${title}` })
        .click();
      await page
        .getByRole('menuitem', { name: 'Mark done', exact: true })
        .click();
      await nav.getByRole('button', { name: 'Home', exact: true }).click();
      await expect(part(page, /^Needs you/)).toBeVisible();
      await expect(part(page, /^Finished/)).toHaveCount(0);
    });
  }

  // Without the Chats page the row opens the dock's own list, and the list
  // takes focus whether or not the dock was already showing it.
  for (const width of [1440, 768, 390]) {
    test(`with Chat workspace off, Chats opens the dock's list at ${width}px`, async ({
      page,
    }) => {
      const phone = width < 1024;
      await openHome(page, { width });
      await mockRuntimeConversation(page, {
        id: 's5',
        agentSlug: 'codex-agent',
        title: 'Trim the pricing bundle',
        provider: 'codex',
        model: 'gpt-5.3-codex',
        projectSlug: 'station',
        canContinue: true,
        turns: () => [],
      });
      // What an open chat asks for beside its transcript: nothing here.
      for (const [path, data] of [
        [
          '/api/orchestration/agent-schedule/s5',
          { wakeUps: [], jobProposals: [], jobs: [] },
        ],
        ['/api/terminal/runs', { runs: [] }],
        [
          '/api/orchestration/sessions/s5/worktree-settlement',
          { settlement: null, worktree: null },
        ],
      ] as const)
        await page.route(
          (url) => url.pathname === path,
          (route) => route.fulfill(json(data)),
        );
      await page.route('**/api/conversations/s3/open', (route) =>
        route.fulfill({
          status: 503,
          json: { success: false, error: 'Chat is unavailable' },
        }),
      );
      const nav = page.getByRole('navigation', {
        name: phone ? 'Mobile navigation' : 'Primary navigation',
      });
      const openMenu = async () => {
        if (phone)
          await page.getByRole('button', { name: 'Toggle menu' }).click();
      };
      const list = phone
        ? page.getByRole('region', { name: 'Chats', exact: true })
        : page.getByRole('complementary', { name: 'Chats', exact: true });
      const pick = async (title: string) => {
        await list
          .getByTestId('inbox-row')
          .filter({ hasText: title })
          .getByRole('button', { name: new RegExp(`^${title}`) })
          .click();
        if (phone) await expect(list).toBeHidden();
      };
      await openMenu();
      await expect(
        nav
          .locator('.sidebar__body')
          .getByRole('button', { name: /^(Home|Chats|Automations)\b/ }),
      ).toHaveText([/^Home/, /^Chats/, /^Automations/]);
      const row = nav.getByRole('button', {
        name: /^Chats, .*opens the list in the dock$/,
      });
      await row.press('Enter');
      await expect(list).toBeFocused();
      await expect(
        list
          .getByTestId('inbox-row')
          .filter({ hasText: 'Approve the invoice migration' }),
      ).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/');
      // Home stays whole behind a dock opened before its board loaded.
      await expect(part(page, 'Tokens')).toBeAttached();

      // From a chat with an unsent draft: back at the list, the draft kept.
      await pick('Trim the pricing bundle');
      const composer = page
        .locator('#chat-dock')
        .getByRole('textbox', { name: /message/i });
      await composer.fill('Keep this draft');
      await openMenu();
      await row.click();
      await expect(list).toBeFocused();
      await pick('Trim the pricing bundle');
      await expect(composer).toHaveValue('Keep this draft');

      // From a chat that could not be opened, which the dock has no chat for.
      if (!phone) return;
      await openMenu();
      await row.click();
      await pick('Choose a retry limit');
      await expect(page.getByText("Couldn't check this chat.")).toBeVisible();
      await openMenu();
      await row.click();
      await expect(list).toBeFocused();
    });
  }

  test('Chats leaves a third-party session for the list on a phone', async ({
    page,
  }) => {
    const title = 'Watch the terminal run';
    const attached = session('x1', title, 2, {
      controlMode: 'read-only-attached',
    });
    await openHome(page, { width: 390, sessions: [...SESSIONS, attached] });
    await page.route('**/api/orchestration/sessions/x1', (route) =>
      route.fulfill(json({ session: attached, events: [] })),
    );
    const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
    const row = nav.getByRole('button', {
      name: /opens the list in the dock$/,
    });
    const list = page.getByRole('region', { name: 'Chats', exact: true });
    const openList = async () => {
      await page.getByRole('button', { name: 'Toggle menu' }).click();
      await row.click();
      await expect(list).toBeFocused();
    };
    await openList();
    await list
      .getByTestId('inbox-row')
      .filter({ hasText: title })
      .getByRole('button', { name: new RegExp(`^${title}`) })
      .click();
    await expect(list).toBeHidden();
    await expect(
      chatDockShell(page).getByText(title, { exact: true }).first(),
    ).toBeVisible();
    // The dock has no chat of its own chosen here.
    expect(new URL(page.url()).searchParams.get('chat')).toBeNull();
    await openList();
  });

  test('Chats opens a side dock where it is, at its menu of chats', async ({
    page,
  }) => {
    await openHome(page, { width: 1440 });
    const nav = page.getByRole('navigation', { name: 'Primary navigation' });
    await nav
      .getByRole('button', { name: /opens the list in the dock$/ })
      .click();
    await chooseChatRegionRow(page, 'Move to Right');
    const dock = chatDockShell(page);
    await expect(dock).toHaveClass(/chat-dock--right/);
    await nav.getByRole('button', { name: /opens the dock$/ }).click();
    await expect(dock).toHaveClass(/chat-dock--right/);
    const more = dock.getByRole('button', { name: /^More dock actions/ });
    await expect(more).toBeFocused();
    await more.press('Enter');
    await page.getByRole('menuitem', { name: /^Open chat…/ }).click();
    await expect(page.getByRole('dialog', { name: 'Open chat' })).toBeVisible();
  });
});
