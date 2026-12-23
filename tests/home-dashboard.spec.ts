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
 * Home with work on it: four figures, the charts and their tables, what needs
 * the person, and the rest of the work. The usage, automation, Task and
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
  await page.route('**/scheduler/jobs', (route) => route.fulfill(json(JOBS)));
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
  await page.goto(options.path ?? '/');
}

const box = async (locator: Locator) => {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Nothing is drawn there');
  return bounds;
};
const chart = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true });
/** The charts have their figures, so the device knows each one's size. */
const chartsDrawn = (page: Page) =>
  expect(
    chart(page, 'Tokens by engine')
      .getByRole('list', { name: 'Engines' })
      .getByRole('listitem'),
  ).toHaveCount(2);

for (const width of [390, 768, 1440]) {
  test.describe(`${width}px`, () => {
    // A phone's targets answer to a finger, not to a narrow window.
    test.use({ hasTouch: width < 768, isMobile: width < 768 });
    for (const theme of ['light', 'dark'] as const) {
      test(`Home leads with its figures and charts at ${width}px in ${theme}`, async ({
        page,
      }, testInfo) => {
        await openHome(page, { width, theme });
        const glance = page.getByRole('region', { name: /^At a glance/ });
        await expect(
          glance.getByRole('link', {
            name: /^Tokens 4\.9M Last 14 days (?:· )?From 9 of 12 turns$/,
          }),
        ).toBeVisible();
        await expect(
          glance.getByRole('link', {
            name: /^Reported cost \$4\.50 Last 14 days (?:· )?\$9\.25 est\.$/,
          }),
        ).toBeVisible();
        const tokens = chart(page, 'Tokens by engine');
        const tasks = chart(page, 'Open Tasks by Project');
        const automations = chart(page, 'Automation runs');
        await expect(
          tokens.getByRole('list', { name: 'Engines' }),
        ).toBeVisible();
        await expect(tasks).toBeVisible();
        await expect(automations).toBeVisible();

        // The composer is first, then the figures, then the first chart.
        const start = await box(page.getByRole('form', { name: 'Start work' }));
        const figure = await box(glance.getByRole('link').first());
        const first = await box(tokens);
        expect(figure.y).toBeGreaterThanOrEqual(start.y + start.height);
        expect(first.y).toBeGreaterThan(figure.y);
        const needs = await box(
          page.getByRole('region', { name: /^Needs you · \d+$/ }),
        );
        if (width === 1440) {
          // Two charts whole on the first screen, with Needs you beside them.
          const dock = await box(page.locator('.chat-dock').first());
          for (const card of [tokens, tasks]) {
            const bounds = await box(card);
            expect(bounds.y + bounds.height).toBeLessThanOrEqual(dock.y);
          }
          expect(needs.x).toBeGreaterThan(first.x + first.width);
          expect(needs.y).toBeLessThan(first.y + first.height);
        } else if (width === 390) {
          expect(needs.y + needs.height).toBeLessThanOrEqual(first.y);
        }

        // Nothing runs off the page, a name is whole, and touch has its targets.
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          ),
        ).toBeLessThanOrEqual(0);
        const name = automations.getByText(JOBS[0].displayName!, {
          exact: true,
        });
        expect(
          await name.evaluate((node) => ({
            wide: node.scrollWidth <= node.clientWidth + 1,
            tall: node.scrollHeight <= node.clientHeight + 1,
          })),
        ).toEqual({ wide: true, tall: true });
        if (width === 390)
          for (const target of await page
            .locator('.home-view__board')
            .locator('a, button, [role="slider"]')
            .all())
            expect(
              (await box(target)).height,
              await target.innerText(),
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
  for (const name of [
    'Tokens by engine',
    'Open Tasks by Project',
    'Automation runs',
    'Where the work has been',
  ])
    await expect(page.getByRole('table', { name })).toBeVisible();
  await expect(
    page
      .getByRole('table', { name: 'Tokens by engine' })
      .getByText('No record'),
  ).toHaveCount(11);
  await page.getByRole('button', { name: 'Show charts' }).click();
  await expect(plot).toBeVisible();
});

test('Needs you lists three, opens the rest in place, and its figure leads there', async ({
  page,
}) => {
  await openHome(page, { width: 1440 });
  const lane = page.getByRole('region', { name: 'Needs you · 5' });
  await expect(lane).toBeVisible();
  await expect(lane.getByTestId('inbox-row')).toHaveCount(3);
  await page.getByRole('button', { name: /^Needs you 5 Now/ }).click();
  await expect(
    lane.getByRole('heading', { name: 'Needs you · 5' }),
  ).toBeFocused();
  await lane.getByRole('button', { name: 'Show all 5' }).click();
  await expect(lane.getByTestId('inbox-row')).toHaveCount(5);
  await expect(
    lane.getByTestId('inbox-row').nth(3).locator('button').first(),
  ).toBeFocused();
});

test('with nothing waiting, Continue follows the figures on a phone', async ({
  page,
}) => {
  await openHome(page, {
    width: 390,
    sessions: SESSIONS.filter((one) => one.lifecycleState !== 'needs_input'),
    tasks: TASKS.filter(({ status }) => status !== 'blocked'),
  });
  const tokens = await box(chart(page, 'Tokens by engine'));
  await expect(page.getByRole('region', { name: /^Needs you/ })).toHaveCount(0);
  const figures = await box(
    page
      .getByRole('region', { name: /^At a glance/ })
      .getByRole('list')
      .first(),
  );
  const next = await box(page.getByRole('region', { name: /^Continue/ }));
  expect(next.y).toBeGreaterThanOrEqual(figures.y + figures.height);
  expect(tokens.y).toBeGreaterThanOrEqual(next.y + next.height);
});

test('a blocked Task that comes late moves nothing on a phone, and its figure leads to it', async ({
  page,
}) => {
  await openHome(page, {
    width: 390,
    sessions: SESSIONS.filter((one) => one.lifecycleState !== 'needs_input'),
  });
  await chartsDrawn(page);
  let answer = () => {};
  const late = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/tasks', async (route) => {
    await late;
    await route.fallback();
  });
  await page.reload();
  const next = page.getByRole('region', { name: /^Continue/ });
  const tokens = chart(page, 'Tokens by engine');
  await chartsDrawn(page);
  const before = [await box(next), await box(tokens)];
  answer();
  const needs = page.getByRole('region', { name: 'Needs you · 1' });
  await expect(needs).toBeVisible();
  expect([await box(next), await box(tokens)]).toEqual(before);
  await page.getByRole('button', { name: /^Needs you 1/ }).click();
  await expect(needs).toBeInViewport();
});

test('an empty chart is one row, and charts that turn out full leave what is focused where it is', async ({
  page,
}) => {
  await openHome(page, { width: 390, tasks: [] });
  await chartsDrawn(page);
  const tasks = chart(page, 'Open Tasks by Project');
  await expect(tasks.getByText('No open Tasks')).toBeVisible();
  await expect(tasks.getByRole('button', { name: 'New task' })).toBeVisible();
  expect((await box(tasks)).height).toBeLessThan(100);

  // A device that has not seen this Station, and a read that comes late.
  let answer = () => {};
  const late = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/scheduler/jobs', async (route) => {
    await late;
    await route.fallback();
  });
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('station.home-card-sizes'))
        localStorage.removeItem(key);
  });
  await page.reload();
  const tokens = chart(page, 'Tokens by engine');
  await expect(tokens.getByText(/^4\.9M tokens in the last/)).toBeVisible();
  const row = page
    .getByRole('region', { name: 'Recent work' })
    .getByTestId('inbox-row')
    .first()
    .getByRole('button')
    .first();
  await row.focus();
  const before = await box(row);
  const short = await box(tokens);
  answer();
  await chartsDrawn(page);
  expect((await box(tokens)).height).toBeGreaterThan(short.height * 3);
  expect((await box(row)).y).toBeCloseTo(before.y, 0);
});

test('a failed usage read says so and recovers, and the other charts stay', async ({
  page,
}) => {
  let fails = true;
  await openHome(page, { width: 1440, usageFails: () => fails });
  const tokens = chart(page, 'Tokens by engine');
  await expect(tokens.getByText("Couldn't load usage")).toBeVisible();
  await expect(
    page.getByRole('link', { name: /^Tokens Unavailable Last 14 days$/ }),
  ).toBeVisible();
  await expect(chart(page, 'Open Tasks by Project')).toBeVisible();
  fails = false;
  await tokens.getByRole('button', { name: 'Retry' }).click();
  await expect(tokens.getByRole('list', { name: 'Engines' })).toBeVisible();
  await page.getByRole('link', { name: /^Tokens 4\.9M/ }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/usage');
});

for (const width of [390, 1440]) {
  test.describe(`${width}px in place`, () => {
    test.use({ hasTouch: width < 768, isMobile: width < 768 });
    test(`usage that comes late, fails and recovers moves nothing at ${width}px`, async ({
      page,
    }, testInfo) => {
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
      const tokens = chart(page, 'Tokens by engine');
      const engines = tokens.getByRole('list', { name: 'Engines' });
      const notice = tokens.getByRole('status').filter({ hasText: /^From / });
      /** Where every figure, card and list on the board is. */
      const places = () =>
        page
          .locator('.home-view__board')
          .locator('section, .home-dash__figure')
          .evaluateAll((parts) =>
            parts.map((part) => {
              const { x, y, width: w, height } = part.getBoundingClientRect();
              const name = part.querySelector(
                'h2, h3, .home-dash__figure-label',
              );
              return [
                name?.firstChild?.textContent,
                ...[x, y + window.scrollY, w, height].map(Math.round),
              ].join(' ');
            }),
          );
      const picture = (name: string) =>
        page.screenshot({
          path: testInfo.outputPath(`home-${width}-${name}.png`),
          fullPage: true,
        });
      await expect(
        chart(page, 'Automation runs').getByText(/^Latest/),
      ).toBeVisible();
      await expect(tokens).toHaveAttribute('aria-busy', 'true');
      const loading = await places();
      expect(loading.length).toBeGreaterThan(6);
      await picture('loading');

      answer();
      await expect(engines.getByRole('listitem')).toHaveCount(2);
      expect(await places()).toEqual(loading);
      await picture('read');

      // The next refresh fails: the figures stay, marked, where they were.
      fails = true;
      await page.clock.fastForward(301_000);
      await expect(notice).toBeVisible();
      await expect(
        page.getByRole('link', { name: /^Tokens\s?, As of .+ 4\.9M/ }),
      ).toBeVisible();
      expect(await places()).toEqual(loading);
      await picture('failed-refresh');

      fails = false;
      await notice.getByRole('button', { name: 'Refresh' }).click();
      // One press clears it: no second notice about the engines follows.
      await expect(tokens.locator('.held-read-note')).toHaveCount(0);
      expect(await places()).toEqual(loading);
    });
  });

  test.describe(`${width}px before the figures`, () => {
    // Its offline copy would answer before the hold below.
    test.use({
      hasTouch: width < 768,
      isMobile: width < 768,
      serviceWorkers: 'block',
    });
    for (const calm of [false, true])
      test(`Continue keeps its place when the figures arrive at ${width}px, ${calm ? 'nothing' : 'work'} waiting`, async ({
        page,
      }) => {
        let arrive = () => {};
        const code = new Promise<void>((resolve) => {
          arrive = resolve;
        });
        let holding = false;
        let held = 0;
        await page.route(/\/assets\/HomeDashboard[^/]*\.js$/, async (route) => {
          if (holding) {
            held += 1;
            await code;
          }
          await route.continue();
        });
        await openHome(page, {
          width,
          ...(calm && {
            sessions: SESSIONS.filter(
              (one) => one.lifecycleState !== 'needs_input',
            ),
            tasks: TASKS.filter(({ status }) => status !== 'blocked'),
          }),
        });
        await chartsDrawn(page);
        holding = true;
        await page.reload();
        const next = page.getByRole('region', { name: /^Continue/ });
        const place = async () => {
          const { x, y, width: w } = await box(next);
          return [x, y, w].map(Math.round);
        };
        await expect.poll(() => held).toBeGreaterThan(0);
        await expect(chart(page, 'Tokens by engine')).toHaveCount(0);
        const before = await place();
        /** Every figure's and card's name, place and size. */
        const named = (selector: string) =>
          page.locator('.home-view__board').evaluate(
            (board, parts) =>
              [...board.querySelectorAll(parts)].map((part) => {
                const { x, y, width: w, height } = part.getBoundingClientRect();
                const name =
                  part.querySelector('h3, .home-dash__figure-label') ?? part;
                return [
                  name.textContent?.replace(/ · \d+$/, ''),
                  ...[x, y + window.scrollY, w, height].map(Math.round),
                ].join(' ');
              }),
            selector,
          );
        // The board has its shape before its code: every part, named.
        const frames = await named('.home-dash__needs, .home-frame__card');
        expect(frames).toHaveLength(calm ? 8 : 9);
        arrive();
        await chartsDrawn(page);
        expect(await place()).toEqual(before);
        expect(
          await named(
            '.home-dash__figure, .home-dash__needs, .home-dash__card',
          ),
        ).toEqual(frames);
      });
  });

  for (const [state, projects] of [
    ['first-run', []],
    ['empty', undefined],
  ] as const) {
    test(`the ${state} Home has no figures and no charts at ${width}px`, async ({
      page,
    }) => {
      const reads: string[] = [];
      page.on('request', (request) => {
        const { pathname } = new URL(request.url());
        if (/^\/(api\/analytics\/usage-rollup|scheduler\/jobs)$/.test(pathname))
          reads.push(pathname);
      });
      await openHome(page, { width, sessions: [], tasks: [], projects });
      await expect(
        page.getByRole('form', { name: 'Start work' }),
      ).toBeVisible();
      // Past the idle period the figures would have loaded in.
      await expect(
        state === 'empty'
          ? page.getByText('Nothing here yet')
          : page.getByRole('heading', {
              name: 'Start your first conversation',
            }),
      ).toBeVisible();
      await expect(
        page.getByRole('region', { name: /^At a glance/ }),
      ).toHaveCount(0);
      await expect(page.locator('.home-view__board')).toHaveCount(0);
      expect(reads).toEqual([]);
    });
  }
}

test.describe('chats stay one step from the sidebar', () => {
  for (const width of [1440, 390]) {
    test(`the sidebar lists places, not chats, and Chats holds the list at ${width}px`, async ({
      page,
    }) => {
      const phone = width === 390;
      await openHome(page, { width });
      await enableChatWorkspacePreview(page);
      await page.reload();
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

      // Marked done there, a chat leaves Home's lists; Home can reopen it.
      const title = 'Check links in the docs';
      await row(title).hover();
      await row(title)
        .getByRole('button', { name: `Actions for ${title}` })
        .click();
      await page
        .getByRole('menuitem', { name: 'Mark done', exact: true })
        .click();
      await nav.getByRole('button', { name: 'Home', exact: true }).click();
      const recent = page.getByRole('region', { name: 'Recent work' });
      const done = recent.getByRole('button', { name: 'Marked done · 1' });
      await expect(done).toBeVisible();
      await expect(recent.getByText(title)).toHaveCount(0);
      await done.click();
      const kept = recent.getByTestId('inbox-row').filter({ hasText: title });
      await kept.hover();
      await kept.getByRole('button', { name: `Actions for ${title}` }).click();
      await page.getByRole('menuitem', { name: 'Reopen', exact: true }).click();
      await expect(done).toHaveCount(0);
      await expect(recent.getByText(title)).toBeVisible();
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
      // Home stays whole behind a dock opened before its figures loaded.
      await expect(chart(page, 'Tokens by engine')).toBeAttached();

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
