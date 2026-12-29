import type { PluginVisibilityDirectory } from '@kontourai/station-contracts/plugin-visibility';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import type { KeepAwakeStatus } from '@kontourai/station-contracts/system-status';
import type {
  UsageRollup,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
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

/** The bell's items: each chat that asks, a device and a paused automation. */
const at = new Date(now - 20 * 60_000).toISOString();
const ASKS = [
  {
    id: 'device-pairing:ipad',
    kind: 'device-pairing',
    title: 'Kitchen iPad asks to connect',
    source: { requestId: 'ipad' },
    createdAt: at,
    updatedAt: at,
  },
  {
    id: 'automation-stopped:sorting',
    kind: 'automation-stopped',
    title: 'Sort new issues',
    source: { jobName: 'sorting' },
    openHref: '/automations?job=sorting',
    createdAt: at,
    updatedAt: at,
  },
];
const attention = (
  sessions: readonly unknown[],
  asks: readonly unknown[] = ASKS,
) => [
  ...(sessions as typeof SESSIONS)
    .filter((one) => one.lifecycleState === 'needs_input')
    .map((one) => ({
      id: `needs_input:${one.threadId}`,
      kind: 'needs_input',
      title: one.displayTitle,
      sessionId: one.threadId,
      source: { threadId: one.threadId },
      openHref: `/chats/${one.threadId}`,
      projectSlug: one.projectSlug,
      createdAt: one.createdAt,
      updatedAt: one.updatedAt,
    })),
  ...asks,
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

/** What Settings reads, for a visit that begins there and not on Home. */
async function answerSettings(page: Page) {
  const answers = {
    '/api/plugins/visibility': json({
      principals: [
        {
          id: 'local-operator',
          display: 'Station operator',
          revoked: false,
          plugins: [],
          operator: true,
        },
      ],
    } satisfies PluginVisibilityDirectory),
    '/api/system/keep-awake': json({
      state: 'idle',
      work: { chats: 0, automations: 0, jobs: 0 },
      batteryFloorPercent: 20,
      platform: 'linux',
    } satisfies KeepAwakeStatus),
    // No page here shows it, so it is one that cannot be read.
    '/api/usage-telemetry/status': {
      status: 503,
      json: { success: false, error: 'Usage reporting is unavailable' },
    },
  };
  for (const [path, answer] of Object.entries(answers))
    await page.route(`**${path}`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(answer)
        : route.fallback(),
    );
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
    /** What asks something and is no chat. */
    asks?: readonly unknown[];
    usageFails?: () => boolean;
    /** Holds the usage answer back until it settles. */
    usageWaits?: Promise<void>;
    path?: string;
    /** Other answers than these, set before the page opens. */
    answers?: (page: Page) => Promise<unknown>;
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
  await page.route('**/api/attention', (route) => {
    const items = attention(options.sessions ?? SESSIONS, options.asks);
    return route.fulfill(json({ items, pendingCount: items.length }));
  });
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
  if (options.path === '/settings') await answerSettings(page);
  await options.answers?.(page);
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
/**
 * Home as on any later visit: it knows how many rows there were. A first one
 * is drawn within a second, on a slow computer before its answers.
 */
async function openKnownHome(
  page: Page,
  options: Parameters<typeof openHome>[1],
) {
  await openHome(page, options);
  await chartsDrawn(page);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.entries(localStorage)
          .filter(([key]) => key.startsWith('station.home-card-sizes.v1:'))
          .map(([, kept]) => JSON.parse(kept).needs),
      ),
    )
    .toEqual([6]);
  await page.reload();
  await chartsDrawn(page);
}
/** The app shows Home once it knows the Projects, and keeps them from then. */
const keepsProjects = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(async () => {
        const done = <Result>(request: IDBRequest<Result>) =>
          new Promise<Result>((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
        for (const { name = '' } of await indexedDB.databases()) {
          const base = await done(indexedDB.open(name));
          try {
            for (const store of base.objectStoreNames) {
              const kept = await done(
                base.transaction(store).objectStore(store).getAll(),
              );
              if (/slug\W+station\W+name\W+Station/.test(JSON.stringify(kept)))
                return true;
            }
          } finally {
            base.close();
          }
        }
        return false;
      }),
    )
    .toBe(true);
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
  asks: [],
};

for (const width of [390, 834, 1440, 2200]) {
  test.describe(`${width}px`, () => {
    // A phone's targets answer to a finger, not to a narrow window.
    test.use({ hasTouch: width < 768, isMobile: width < 768 });
    for (const theme of ['light', 'dark'] as const) {
      test(`Home says what waits, where to pick up and how it is going at ${width}px in ${theme}`, async ({
        page,
      }, testInfo) => {
        await openKnownHome(page, { width, theme });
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
            // The "i" has its target around it (`InfoTip.css`).
            .locator(
              'button:not(.info-tip__trigger), [role="slider"], .home-board__link, .home-projects__row a',
            )
            .all())
            expect(
              (await box(target)).height,
              (await target.textContent()) ?? '',
            ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        if (width === 390)
          for (const target of await page
            .locator('.home-board .info-tip__trigger')
            .all())
            expect(
              await target.evaluate((node) => {
                const { width: wide, height } = getComputedStyle(
                  node,
                  '::before',
                );
                return Math.min(
                  Number.parseFloat(wide),
                  Number.parseFloat(height),
                );
              }),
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

test('Needs you lists four and opens the rest in place', async ({ page }) => {
  await openKnownHome(page, { width: 1440 });
  const needs = part(page, 'Needs you 6');
  await expect(needs.getByRole('listitem')).toHaveCount(4);
  const all = needs.getByRole('button', { name: 'Show all' });
  await all.click();
  await expect(needs.getByRole('listitem')).toHaveCount(6);
  await expect(needs.getByRole('button', { name: 'Show fewer' })).toBeFocused();
});

for (const width of [320, 390, 1440])
  test.describe(`${width}px, somebody new`, () => {
    test.use({ hasTouch: width < 768, isMobile: width < 768 });
    test(`one job is suggested in the box, on one line, and moves nothing at ${width}px`, async ({
      page,
    }) => {
      await openHome(page, {
        width,
        sessions: [],
        tasks: [],
        asks: [],
        answers: (page) =>
          page.route('**/api/conversations?**', (route) =>
            route.fulfill(json({ hasMore: false, items: [] })),
          ),
      });
      const form = page.getByRole('form', { name: 'Start work' });
      const field = form.getByRole('textbox');
      const job = form.getByRole('button', { name: /^Use suggestion: / });
      await expect(job).toHaveText('Try: Plan a small app for this weekend');
      const [frame, at] = [await box(form), await box(job)];
      expect(at.x).toBeGreaterThanOrEqual(frame.x);
      expect(at.x + at.width).toBeLessThanOrEqual(frame.x + frame.width);
      expect(at.y + at.height).toBeLessThanOrEqual(frame.y + frame.height);
      // The box is higher by that line, and so is its place on the page.
      const next = await box(part(page, 'Needs you'));
      expect(frame.y + frame.height).toBeLessThanOrEqual(next.y);
      expect(at.height).toBeGreaterThanOrEqual(44);
      // Whole, and on one line; beside the question it covers none of it.
      const words = job.locator('span').first();
      expect(
        await words.evaluate((node) => [
          node.scrollWidth <= node.clientWidth,
          node.getClientRects().length,
        ]),
      ).toEqual([true, 1]);
      if (width === 1440) {
        const question = await field.evaluate((node: HTMLTextAreaElement) => {
          const context = document.createElement('canvas').getContext('2d');
          if (!context) throw new Error('No canvas');
          const style = getComputedStyle(node);
          context.font = style.font;
          return (
            node.getBoundingClientRect().x +
            Number.parseFloat(style.paddingInlineStart) +
            context.measureText(node.placeholder).width
          );
        });
        expect(at.x).toBeGreaterThanOrEqual(question);
      }

      const before = await places(page);
      const line = await box(field);
      await job.click();
      await expect(field).toHaveValue('Plan a small app for this weekend');
      await expect(field).toBeFocused();
      await expect(job).toHaveCount(0);
      await page.keyboard.type(', please');
      await expect(field).toHaveValue(
        'Plan a small app for this weekend, please',
      );
      expect((await box(field)).y).toBeCloseTo(line.y, 0);
      expect(await places(page)).toEqual(before);
    });
  });

test('somebody who used Station before this was kept never sees a first job, nor room for one', async ({
  browser,
}) => {
  for (const [chats, record] of [
    // Chats that answer late, with and without what this device kept.
    ['sessions', true],
    ['sessions', false],
    ['inventory', false],
  ] as const) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await page.addInitScript((kept) => {
      const seen = window as unknown as { jobs: number };
      seen.jobs = 0;
      new MutationObserver(() => {
        if (document.querySelector('.start-suggestion')) seen.jobs += 1;
      }).observe(document, { childList: true, subtree: true });
      // As written before `chats` was in it.
      if (kept)
        localStorage.setItem(
          `station.home-card-sizes.v1:${location.origin}`,
          JSON.stringify({ projects: 1, finished: 1, seenAt: 1 }),
        );
    }, record);
    let answer = () => {};
    const waits = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const late =
      chats === 'inventory'
        ? '**/api/conversations?**'
        : '**/api/orchestration/sessions/read-model';
    await openHome(page, {
      width: 390,
      tasks: [],
      asks: [],
      ...(chats === 'inventory' && { sessions: [] }),
      answers: (page) =>
        page.route(late, async (route) => {
          await waits;
          await route.fallback();
        }),
    });
    const form = page.getByRole('form', { name: 'Start work' });
    await expect(form).toBeVisible();
    await page.waitForTimeout(1_500);
    if (record) await expect(form).not.toHaveAttribute('data-new');
    const answered = page.waitForResponse(late);
    answer();
    await answered;
    if (chats === 'sessions')
      await expect(part(page, 'Finished 1')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(
      await page.evaluate(() => (window as unknown as { jobs: number }).jobs),
      `${chats}, ${record}`,
    ).toBe(0);
    await context.close();
  }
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
  await expect(part(page, 'Finished').getByText('Nothing new')).toBeVisible();
});

/** Where everything stands that can be read or pressed under the box. */
const readable = (page: Page) =>
  page.evaluate(() => {
    const places: Record<string, string> = {};
    for (const node of document.querySelectorAll(
      '.home-board :is(h2, a, button, .need-row__title, .home-board__calm)',
    )) {
      const { left, top, width, height } = node.getBoundingClientRect();
      if (width < 2 || height < 2 || node.closest('[aria-hidden="true"]'))
        continue;
      const words = (node.textContent ?? '').replace(/\d+/g, '#').trim();
      let name = `${node.tagName} ${words}`;
      while (name in places) name += "'";
      places[name] = `${Math.round(left)} ${Math.round(top)}`;
    }
    return places;
  });
const LATE = {
  'what has been opened': '**/api/conversations?**',
  'the chats': '**/api/orchestration/sessions/read-model',
  'the bell': '**/api/attention',
} as const;
const ONE_CHAT = SESSIONS.filter(({ threadId }) => threadId === 's6');

for (const width of [390, 1440])
  test.describe(`${width}px, answers that come late`, () => {
    test.use({ hasTouch: width < 768, isMobile: width < 768 });
    for (const [chats, sessions] of [
      ['no chat', []],
      ['one chat', ONE_CHAT],
      ['many chats', SESSIONS],
    ] as const)
      for (const [late, address] of Object.entries(LATE))
        test(`${late} moves nothing that could be read, ${chats}, ${width}px`, async ({
          page,
        }) => {
          let answer = () => {};
          let waits: Promise<void> | undefined;
          const hold = () => {
            waits = new Promise((resolve) => {
              answer = resolve;
            });
          };
          hold();
          await openHome(page, {
            width,
            sessions,
            asks: [],
            path: '/settings',
          });
          await page.route(address, async (route) => {
            await waits;
            await route.fallback();
          });
          for (const visit of ['first', 'return']) {
            await page.goto('/');
            await expect(
              part(page, /^Your projects$/)
                .getByRole('listitem')
                .first(),
            ).toBeVisible();
            await expect(part(page, 'Automations')).toBeVisible();
            const before = await readable(page);
            const settled = page.waitForResponse(address);
            answer();
            await settled;
            if (chats !== 'no chat')
              await expect(part(page, 'Finished 1')).toBeVisible();
            const after = await readable(page);
            const moved = Object.entries(before).filter(
              ([name, place]) => name in after && after[name] !== place,
            );
            expect(moved, visit).toEqual([]);
            hold();
          }
        });
  });

/** Where the parts stand that can be seen, by name. */
const partsSeen = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('.home-board > section')]
        .filter((node) => node.checkVisibility({ visibilityProperty: true }))
        .map((node) => [
          node.querySelector('h2')?.firstChild?.textContent ?? '',
          node.getBoundingClientRect().top,
        ]),
    ),
  );
const EVERY = { ...LATE, 'the Projects': '**/api/projects' };
const ORDERS = [
  ['the Projects', 'the bell', 'the chats', 'what has been opened'],
  ['what has been opened', 'the chats', 'the bell', 'the Projects'],
  ['the chats', 'the Projects', 'what has been opened', 'the bell'],
  ['the bell', 'what has been opened', 'the Projects', 'the chats'],
] as const;

for (const width of [390, 1440])
  test.describe(`${width}px on a slow line`, () => {
    test.use({ hasTouch: width < 768, isMobile: width < 768 });
    for (const [chats, sessions] of [
      ['one chat', ONE_CHAT],
      ['many chats', SESSIONS],
    ] as const)
      for (const order of ORDERS)
        test(`no part moves once it is drawn: ${chats}, ${order.join(', ')}, ${width}px`, async ({
          page,
        }) => {
          const answers = new Map<string, () => void>();
          const waits = new Map<string, Promise<void>>();
          const hold = () => {
            for (const name of order)
              waits.set(
                name,
                new Promise((resolve) => answers.set(name, resolve)),
              );
          };
          await openHome(page, { width, sessions, path: '/settings' });
          await keepsProjects(page);
          hold();
          for (const name of order)
            await page.route(EVERY[name], async (route) => {
              await waits.get(name);
              await route.fallback();
            });
          for (const visit of ['first', 'return']) {
            await page.goto('/');
            await expect(
              page.locator('.home-view__dash:not([data-wait])'),
            ).toBeVisible();
            let seen = await partsSeen(page);
            expect(Object.keys(seen).slice(0, 4), visit).toEqual([
              'Needs you',
              'Working now',
              'Finished',
              'Your projects',
            ]);
            for (const name of order) {
              const settled = page.waitForResponse(EVERY[name]);
              answers.get(name)?.();
              await settled;
              // Its rows, and what they ask for in turn.
              await page.waitForTimeout(250);
              const now = await partsSeen(page);
              for (const [title, top] of Object.entries(seen))
                expect(
                  Math.abs((now[title] ?? Number.NaN) - top),
                  `${visit}: ${title} after ${name}`,
                ).toBeLessThanOrEqual(1);
              seen = now;
            }
            await expect(part(page, 'Finished 1')).toBeVisible();
            await expect(part(page, /^The last 14 days$/)).toBeVisible();
            hold();
          }
        });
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

test("a Project's three lines start at one edge on a phone, each with its own touch target", async ({
  page,
}) => {
  await openHome(page, { width: 390 });
  const row = part(page, /^Your projects$/)
    .getByRole('listitem')
    .first();
  await expect(row.locator('.home-projects__last')).toBeVisible();
  const [edges, height, targets] = await row.evaluate((node) => {
    const words = (selector: string) => {
      const range = document.createRange();
      const text = document.createTreeWalker(
        node.querySelector(selector) as Element,
        NodeFilter.SHOW_TEXT,
      );
      let found = text.nextNode();
      // Past the initials in the Project's icon.
      while (
        found?.parentElement?.closest('.home-projects__icon, [data-titled]')
      )
        found = text.nextNode();
      range.selectNodeContents(found as Node);
      return Math.round(range.getBoundingClientRect().left);
    };
    return [
      [
        words('.home-projects__name'),
        words('.home-projects__tasks'),
        words('.home-projects__last'),
      ],
      node.getBoundingClientRect().height,
      [...node.querySelectorAll('a, button')].map((target) => {
        const { top, bottom, width, height } = target.getBoundingClientRect();
        return { top, bottom, width, height };
      }),
    ] as const;
  });
  expect(new Set(edges).size, edges.join(' ')).toBe(1);
  expect(targets).toHaveLength(3);
  for (const [index, target] of targets.entries()) {
    expect(target.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(target.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    if (index)
      expect(target.top).toBeGreaterThanOrEqual(targets[index - 1].bottom);
  }
  expect(height).toBeLessThanOrEqual(3 * 44 + 1);
});

for (const [width, scale] of [
  [320, 1],
  [320, 1.3],
  [375, 1.15],
  [1440, 1],
] as const)
  test.describe(`${width}px at ${Math.round(scale * 100)}%`, () => {
    // A phone's scrollbar lies over the page and takes none of its width.
    test.use({ hasTouch: width < 768, isMobile: width < 768 });
    test(`All Tasks stands beside New project, and the heading stays whole: ${Math.round(scale * 100)}% at ${width}px`, async ({
      page,
    }) => {
      await openHome(page, { width });
      const projects = part(page, /^Your projects$/);
      const all = projects.getByRole('link', {
        name: 'All Tasks',
        exact: true,
      });
      // Read out in full, also where only its mark is drawn.
      const add = projects.getByRole('button', {
        name: 'New project',
        exact: true,
      });
      await expect(all).toHaveAttribute('href', '/tasks');
      await page.evaluate(
        (factor) =>
          document.documentElement.style.setProperty(
            '--st-font-scale',
            `${factor}`,
          ),
        scale,
      );
      const drawn = () =>
        add
          .locator('[data-may-shorten]')
          .evaluate((node) => node.getBoundingClientRect().width > 1);
      await expect.poll(drawn).toBe(!(width === 320 && scale > 1));
      const heading = projects.locator('.home-board__heading');
      const title = heading.getByRole('heading');
      expect(
        await title.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      const [room, name, link, button] = await Promise.all(
        [heading, title, all, add].map(box),
      );
      // Beside the name, or under it in larger letters.
      if (link.y < name.y + name.height)
        expect(name.x + name.width).toBeLessThanOrEqual(link.x);
      else expect(scale).toBeGreaterThan(1);
      // Level with each other, whether words or a mark.
      const middle = ({ y, height }: typeof link) => y + height / 2;
      expect(Math.abs(middle(link) - middle(button))).toBeLessThan(1);
      expect(link.x + link.width).toBeLessThanOrEqual(button.x);
      expect(button.x + button.width).toBeLessThanOrEqual(
        room.x + room.width + 1,
      );
      if (width < 768)
        for (const target of [link, button]) {
          expect(target.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
          expect(target.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        }
    });
  });

test('All Tasks opens the page of every Task', async ({ page }) => {
  await openHome(page, { width: 1440 });
  await part(page, /^Your projects$/)
    .getByRole('link', { name: 'All Tasks', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'All Tasks', exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/tasks$/);
});

for (const [width, scale] of [
  [320, 1.3],
  [375, 1.15],
  [390, 1],
] as const)
  test(`names and headings stay whole, and the bars give way: ${Math.round(scale * 100)}% at ${width}px`, async ({
    page,
  }) => {
    await openHome(page, {
      width,
      projects: ['Web', 'Data pipeline', 'Customer portal 2'].map((name) => ({
        id: `project-${name}`,
        // The app reads the first one's layouts; the fixture knows this one's.
        slug: name === 'Web' ? 'station' : name.replaceAll(' ', '-'),
        name,
        hasWorkingDirectory: true,
        layoutCount: 0,
        hasKnowledge: false,
        agents: ['codex-agent'],
        createdAt: SESSIONS[0].createdAt,
        updatedAt: SESSIONS[0].updatedAt,
      })),
    });
    await chartsDrawn(page);
    await page.evaluate(
      (factor) =>
        document.documentElement.style.setProperty(
          '--st-font-scale',
          `${factor}`,
        ),
      scale,
    );
    const rows = part(page, /^Your projects$/).getByRole('listitem');
    await expect(rows.first().locator('.sr-only').first()).toHaveText(
      /in the last \d+ days/,
    );
    const look = () =>
      page.evaluate(() => {
        const cut = (node: Element) => node.scrollWidth > node.clientWidth;
        const names = [
          ...document.querySelectorAll('.home-projects__title'),
        ].map((node) => cut(node) && node.textContent);
        const days = [
          ...document.querySelectorAll('div.home-projects__days'),
        ].map((node) => {
          const said = node
            .querySelector('.sr-only')
            ?.textContent?.match(/last (\d+) days/)?.[1];
          return [
            node.querySelectorAll('[aria-hidden]').length,
            Number(said ?? 0),
          ];
        });
        const heading = document.querySelector(
          '.home-board__stats .home-board__heading',
        ) as Element;
        const edge = heading.getBoundingClientRect().right + 1;
        return {
          names: names.filter(Boolean),
          untrue: days.filter(([drawn, said]) => drawn !== said),
          shown: days.map(([drawn]) => drawn),
          heading: [...document.querySelectorAll('.home-board__heading h2')]
            .filter(cut)
            .map((node) => node.textContent),
          uneven: [...heading.querySelectorAll('.home-board__link')]
            .map((node) => {
              const range = document.createRange();
              range.selectNodeContents(node);
              return [...range.getClientRects()].filter(
                ({ width: wide }) => wide > 1,
              )[0].bottom;
            })
            .filter((bottom, _, [first]) => Math.abs(bottom - first) >= 0.75),
          links: [...heading.querySelectorAll('.home-board__link')]
            .map((node) => node.getBoundingClientRect())
            .filter(({ height, right }) => height < 44 || right > edge).length,
        };
      });
    const whole = { names: [], untrue: [], heading: [], links: 0, uneven: [] };
    await expect.poll(look).toMatchObject(whole);
    // The newest seven, or none, only where fourteen have no room.
    const { shown } = await look();
    expect(shown.every((days) => [0, 7, 14].includes(days))).toBe(true);
    if (width === 320) expect(shown).toContain(7);
    else {
      // A system that draws wider letters may have no room beside the longest.
      const [short, longest, middle] = shown;
      expect([short, middle]).toEqual([14, 14]);
      expect(longest).toBeGreaterThanOrEqual(width === 375 ? 7 : 14);
    }
  });

for (const [width, scale] of [
  [320, 0.85],
  [320, 1.3],
  [1440, 1.3],
] as const)
  test(`rows follow the size of the text: ${Math.round(scale * 100)}% at ${width}px`, async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.clear());
    await openHome(page, {
      width,
      projects: [
        {
          id: 'project-station',
          slug: 'station',
          name: 'A Project whose name is far longer than its column is wide, even on a desk',
          hasWorkingDirectory: true,
          layoutCount: 0,
          hasKnowledge: false,
          agents: ['codex-agent'],
          createdAt: SESSIONS[0].createdAt,
          updatedAt: SESSIONS[0].updatedAt,
        },
      ],
      tasks: [
        ...Array.from({ length: 12 }, (_, at) => task(`open-${at}`, 'todo')),
        ...Array.from({ length: 3 }, (_, at) => task(`stuck-${at}`, 'blocked')),
      ],
    });
    await expect(page.getByText(/^15 (Tasks )?open$/).first()).toBeAttached();
    // The setting is this one factor (`font-preferences.ts`).
    await page.evaluate(
      (factor) =>
        document.documentElement.style.setProperty(
          '--st-font-scale',
          `${factor}`,
        ),
      scale,
    );
    const faults = () =>
      page.evaluate(() => {
        const lines = (node: Element) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return [...range.getClientRects()].filter(
            ({ width: wide, height }) => wide > 1 && height > 1,
          );
        };
        const found: string[] = [];
        // The boxes that are drawn: a shortened title has more lines than it
        // shows.
        for (const row of document.querySelectorAll('.home-board li')) {
          const at = row.getBoundingClientRect();
          for (const part of row.querySelectorAll(
            '.need-row__title, .need-row__detail, .need-row__time, .need-row__do, .home-projects__title, .home-projects__tasks, .home-projects__work',
          )) {
            const { top, bottom, height } = part.getBoundingClientRect();
            if (height && (top < at.top - 1 || bottom > at.bottom + 1))
              found.push(`cut: ${part.className} ${part.textContent}`);
          }
        }
        const row = document.querySelector('.home-projects__row') as Element;
        const [name, tasks, last] = ['name', 'tasks', 'last'].map((part) =>
          lines(row.querySelector(`.home-projects__${part}`) as Element),
        );
        const end = (of: DOMRect[]) =>
          Math.max(...of.map(({ bottom }) => bottom));
        const start = (of: DOMRect[]) => Math.min(...of.map(({ top }) => top));
        if (innerWidth < 736 && start(tasks) < end(name)) found.push('name');
        if (innerWidth < 736 && start(last) < end(tasks)) found.push('tasks');
        const title = row.querySelector('.home-projects__title') as HTMLElement;
        if (getComputedStyle(title).textOverflow !== 'ellipsis')
          found.push('no ellipsis');
        if (title.scrollWidth <= title.clientWidth) found.push('name fits');
        return found;
      });
    await expect.poll(faults).toEqual([]);
  });

for (const width of [390, 1440])
  test(`the line of Tasks opens its Tasks at ${width}px`, async ({ page }) => {
    await openHome(page, { width });
    await page.route('**/api/projects/station/layouts/tasks', (route) =>
      route.fulfill(
        json({
          id: 'layout-tasks',
          projectSlug: 'station',
          type: 'tasks',
          name: 'Tasks',
          slug: 'tasks',
          config: {},
        }),
      ),
    );
    const line = part(page, /^Your projects$/)
      .getByRole('listitem')
      .locator('.home-projects__tasks > a')
      .first();
    await line.scrollIntoViewIfNeeded();
    const { x, y, width: wide, height } = await box(line);
    await page.mouse.click(x + wide / 2, y + height / 2);
    await expect
      .poll(() => new URL(page.url()).pathname)
      .toBe('/projects/station/layouts/tasks');
  });

test("a question's row says it once: on its button", async ({ page }) => {
  await openKnownHome(page, { width: 1440 });
  const row = part(page, /^Needs you/)
    .getByRole('listitem')
    .filter({ hasText: 'Pick the tax regions' });
  await expect(row.getByRole('button', { name: /^Answer:/ })).toBeVisible();
  await expect(row).not.toContainText('Question');
});

test('Needs you says the number the bell and the panel say', async ({
  page,
}) => {
  await openHome(page, { width: 1440 });
  await expect(part(page, 'Needs you 6')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Inbox, 6 need you', exact: true }),
  ).toBeVisible();
  // Its parts: four are chats, all of one Project.
  const panel = page.getByRole('navigation', { name: 'Primary navigation' });
  await expect(
    panel.getByRole('button', { name: 'Chats, 4 need you' }),
  ).toBeVisible();
  await expect(
    panel.getByRole('button', { name: /^Station.*Needs you: 4/ }),
  ).toBeVisible();
  // The table of the Projects says no other number about what waits.
  await expect(part(page, 'Your projects')).toContainText('2 open');
  await expect(part(page, 'Your projects')).not.toContainText(/waiting/);
});

for (const [width, visit, status] of [
  [390, 'first', 503],
  [390, 'return', 503],
  [1440, 'first', 503],
  [1440, 'return', 403],
] as const)
  test(`agents that cannot be read are said where they are chosen, cover nothing and come back by themselves: ${status}, ${visit} visit at ${width}px`, async ({
    page,
  }) => {
    let fails = visit === 'first';
    await page.clock.install();
    await openHome(page, {
      width,
      path: visit === 'first' ? '/' : '/no-such-page',
      answers: async () => {
        await page.route(/\/api\/agents(\?|$)/, (route) =>
          fails
            ? route.fulfill({
                status,
                json: { success: false, error: 'Agents are busy' },
              })
            : route.fallback(),
        );
      },
    });
    if (visit === 'return') {
      fails = true;
      await page.goto('/');
    }
    const start = page.getByRole('form', { name: 'Start work' });
    const said = start.getByText("Couldn't load your agents · Trying again");
    // Quiet while it may only be the Station that is away for a moment.
    for (let at = 0; at < 6 && !(await said.isVisible()); at += 1)
      await page.clock.runFor(4_000);
    await expect(said).toBeVisible();
    // It stands while the next try is under way.
    await page.clock.runFor(6_000);
    await expect(said).toBeVisible();
    await expect(start.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await expect(start.getByRole('alert')).toHaveCount(0);
    const [form, words, needs] = await Promise.all([
      box(start),
      box(said),
      box(page.getByRole('heading', { name: /^Needs you/ })),
    ]);
    expect(form.y + form.height).toBeLessThanOrEqual(needs.y);
    expect(words.y + words.height).toBeLessThanOrEqual(form.y + form.height);
    expect(words.x + words.width).toBeLessThanOrEqual(form.x + form.width);

    fails = false;
    await page.clock.runFor(61_000);
    await expect(said).toHaveCount(0);
    await expect(
      start.getByRole('group', { name: 'Chat setup' }),
    ).toBeVisible();
    expect(await box(start)).toEqual(form);
  });

test('a chat marked done in the list leaves Finished', async ({ page }) => {
  await openHome(page, { width: 1440 });
  // The list also looks for the words inside the chats; none has them.
  await page.route('**/api/conversations/search?**', (route) =>
    route.fulfill(json([])),
  );
  const title = 'Check links in the docs';
  await expect(part(page, 'Finished 1').getByText(title)).toBeVisible();
  const panel = page.getByRole('navigation', { name: 'Primary navigation' });
  await panel.getByRole('button', { name: /^Chats/ }).click();
  const list = page.getByRole('complementary', { name: 'Chats' });
  const row = list.getByTestId('inbox-row').filter({ hasText: title });
  await list.getByRole('searchbox', { name: 'Search chats' }).fill('links');
  await expect(row).toHaveAttribute('data-unread', '');
  await row.hover();
  await row.getByRole('button', { name: `Actions for ${title}` }).click();
  await page.getByRole('menuitem', { name: 'Mark done', exact: true }).click();
  await panel.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(part(page, /^Needs you/)).toBeVisible();
  await expect(part(page, 'Finished 1')).toHaveCount(0);
  await expect(part(page, /^Finished/).getByText(title)).toHaveCount(0);
});

for (const width of [390, 1440]) {
  test(`a long title in Finished ends in an ellipsis and is never cut across at ${width}px`, async ({
    page,
  }) => {
    const title =
      'Fix the checkout total when a coupon expires while the cart is still open in another window of the same browser and the price has changed';
    await openHome(page, {
      width,
      sessions: SESSIONS.map((one) =>
        one.threadId === 's6' ? { ...one, displayTitle: title } : one,
      ),
    });
    const line = part(page, 'Finished 1').getByText(title);
    await expect(line).toBeVisible();
    expect(
      await line.evaluate((node) => {
        const size = Number.parseFloat(getComputedStyle(node).fontSize);
        const row = node.closest('li')!.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        return {
          oneLine: node.scrollHeight < 2 * size,
          ellipsis: node.scrollWidth > node.clientWidth,
          whole: box.top >= row.top && box.bottom <= row.bottom,
        };
      }),
    ).toEqual({ oneLine: true, ellipsis: true, whole: true });
  });
}

for (const width of [390, 1440])
  test(`a chat that failed needs you, and does not stand under Finished as well, at ${width}px`, async ({
    page,
  }) => {
    const failed = 'Check links in the docs';
    await openHome(page, {
      width,
      sessions: calmWork.sessions.map((one) =>
        one.threadId === 's6' ? { ...one, lifecycleState: 'failed' } : one,
      ),
      asks: [
        {
          id: 'session-failed:s6',
          kind: 'session-failed',
          title: failed,
          body: 'HTTP 500',
          engine: 'codex',
          sessionId: 's6',
          source: { threadId: 's6' },
          openHref: '/chats/s6',
          createdAt: at,
          updatedAt: at,
        },
      ],
    });
    const needs = part(page, 'Needs you 1');
    await expect(needs.getByText(failed)).toBeVisible();
    await expect(needs.getByRole('button', { name: /^See why/ })).toBeVisible();
    // The chats have answered, so Finished knows what it holds.
    const finished = part(page, 'Finished');
    await expect(finished.getByText('Nothing new')).toBeVisible();
    await expect(finished.getByText(failed)).toHaveCount(0);
    // The bell says the same number, and that it is a failure.
    await expect(
      page.getByRole('button', {
        name: 'Inbox, 1 needs you, including a failure',
        exact: true,
      }),
    ).toBeVisible();
  });

for (const width of [390, 1440]) {
  test(`an engine that must be signed in again is asked for once, right there, at ${width}px`, async ({
    page,
  }) => {
    await openHome(page, {
      width,
      sessions: SESSIONS.map((one) =>
        one.threadId === 's6' ? { ...one, lifecycleState: 'failed' } : one,
      ),
      asks: [
        ...ASKS,
        {
          id: 'session-failed:s6',
          kind: 'session-failed',
          title: 'Check links in the docs',
          body: 'HTTP 401',
          engine: 'codex',
          failureCode: 'engine-sign-in-required',
          signInNeeded: true,
          source: { threadId: 's6' },
          openHref: '/chats/s6',
          createdAt: at,
          updatedAt: at,
        },
      ],
      answers: async (target) => {
        const read = (path: string, data: unknown) =>
          target.route(`**/api/connections/agent/codex/${path}`, (route) =>
            route.request().method() === 'GET'
              ? route.fulfill(json(data))
              : route.fallback(),
          );
        // An account that is signed in would close the sign-in at once.
        await read('accounts*', {
          engine: 'codex',
          activeProfileRef: null,
          allowed: { signIn: true },
          accounts: [
            {
              ref: null,
              label: 'Default account',
              authState: 'unauthenticated',
              login: 'device-code',
              signInAllowed: true,
            },
          ],
        });
        await read('account-login*', { login: null });
      },
    });
    const needs = part(page, 'Needs you 7');
    // Nothing on that engine works until then, so it is the first row.
    const row = needs.getByRole('listitem').first();
    await expect(row).toContainText('Codex needs a sign-in');
    await expect(row).toContainText("Agents on it can't work");
    // The chat it stopped has no second line of its own.
    await expect(part(page, /^Your projects$/)).toBeVisible();
    await expect(
      part(page, /^Finished/).getByText('Check links in the docs'),
    ).toHaveCount(0);
    const signIn = row.getByRole('button', { name: 'Sign in to Codex' });
    // As large as the buttons under it.
    const answer = needs.getByRole('button', { name: /^Answer:/ }).first();
    const size = async (button: Locator) => {
      const { width: wide, height: high } = await box(button);
      return { wide, high };
    };
    expect(await size(signIn)).toEqual(await size(answer));
    await signIn.click();
    const dialog = page.getByRole('dialog', { name: 'Sign in to Codex' });
    await expect(dialog.getByRole('button').first()).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  });
}
