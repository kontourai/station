import { writeFileSync } from 'node:fs';
import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import {
  type BootReadDelays,
  type BootStabilityReport,
  delayAppChunks,
  installBootStabilityProbe,
  REALISTIC_BOOT_DELAYS,
  readBootStability,
  scaleBootDelays,
  stageBootReads,
  startBootFilmstrip,
  waitForPersistedQueryCache,
} from './helpers/boot-stability-probe';
import { mockChatShell } from './helpers/chat-shell-fixture';
import { test } from './helpers/fixture-audit';
import {
  installMockOrchestrationSse,
  seedActiveChats,
} from './helpers/orchestration';
import {
  ANSWER,
  mockStoredTurnDirectory,
  storeConversation,
  THREAD_ID,
} from './helpers/stored-conversation-fixture';
import { mockTaskFirstHome } from './helpers/task-first-home';

const homeFixture = async (page: Page) => {
  await mockTaskFirstHome(page, { historyCount: 24 });
  await installMockOrchestrationSse(page);
};

/**
 * An established person reopening Station: the first visit fills the
 * persisted query cache, the appearance cache and the last place, then the
 * measured visit loads the same address in a new document with every read
 * staged in a realistic order.
 */
const ROUTES: {
  name: string;
  path: string;
  setup?: (page: Page) => Promise<void>;
  ready: (page: Page) => Locator;
}[] = [
  {
    name: 'home',
    path: '/',
    ready: (page) => page.getByRole('heading', { name: 'Your projects' }),
  },
  {
    name: 'settings',
    path: '/settings',
    setup: async (page) => {
      await homeFixture(page);
      // Settings also reads the telemetry choices and who sees which plugin.
      await page.route(
        (url) =>
          url.pathname === '/api/usage-telemetry/status' ||
          url.pathname === '/api/plugins/visibility',
        (route) => {
          const { pathname } = new URL(route.request().url());
          if (route.request().method() !== 'GET') return route.fallback();
          return route.fulfill({
            json:
              pathname === '/api/plugins/visibility'
                ? {
                    success: true,
                    data: {
                      principals: [
                        {
                          id: 'local-operator',
                          display: 'Operator',
                          revoked: false,
                          operator: true,
                          plugins: [],
                        },
                      ],
                    },
                  }
                : {
                    success: true,
                    data: {
                      publishers: {},
                      liteInventoryRevision: 'fixture',
                      liteInventory: {},
                    },
                  },
          });
        },
      );
    },
    ready: (page) =>
      page.getByRole('main').getByRole('heading', { level: 1 }).first(),
  },
  {
    name: 'conversation',
    path: `/?chat=${THREAD_ID}&dock=open`,
    setup: async (page) => {
      await mockChatShell(page);
      await installMockOrchestrationSse(page);
      await storeConversation(page);
      await mockStoredTurnDirectory(page);
      await seedActiveChats(page, [
        {
          sessionId: THREAD_ID,
          conversationId: THREAD_ID,
          agentSlug: 'station',
          projectSlug: 'default',
          projectName: 'Default',
          model: 'model-selected',
          title: 'Stored pricing review',
          provider: 'bedrock',
          orchestrationSessionStarted: true,
        },
      ]);
    },
    ready: (page) => page.getByText(ANSWER, { exact: true }),
  },
  {
    name: 'project',
    path: '/projects/station',
    ready: (page) =>
      page.getByRole('textbox', { name: 'What would you like done?' }),
  },
];

const FILMSTRIP = process.env.STATION_BOOT_FILMSTRIP === '1';
const SLOW = process.env.STATION_BOOT_SLOW === '1';
/**
 * `STATION_BOOT_SURVEY=1` adds every route at both widths in both themes,
 * asserting only that each settles: the measurement set for comparing two
 * builds, too slow for the product suite.
 */
const SURVEY = process.env.STATION_BOOT_SURVEY === '1';

type MeasureOptions = {
  /** Reads that answer later than the realistic order, checked first. */
  lateReads?: BootReadDelays;
  /** App chunks (by file name) that arrive late. */
  lateChunks?: { name: RegExp; delayMs: number };
};

async function measureReopen(
  page: Page,
  info: TestInfo,
  route: (typeof ROUTES)[number],
  label: string,
  options: MeasureOptions = {},
): Promise<BootStabilityReport> {
  await (route.setup ?? homeFixture)(page);
  await installBootStabilityProbe(page);
  await page.goto(route.path);
  await expect(route.ready(page)).toBeVisible({ timeout: 20_000 });
  await readBootStability(page);
  // The reopen restores what the first visit persisted.
  await waitForPersistedQueryCache(page);
  const delays = SLOW
    ? scaleBootDelays(REALISTIC_BOOT_DELAYS, 4)
    : REALISTIC_BOOT_DELAYS;
  await stageBootReads(page, [...(options.lateReads ?? []), ...delays]);
  const delayed =
    options.lateChunks && (await delayAppChunks(page, options.lateChunks));
  const stopFilmstrip = FILMSTRIP
    ? await startBootFilmstrip(page, info, label)
    : undefined;
  await page.goto(route.path);
  const report = await readBootStability(page);
  await expect(route.ready(page)).toBeVisible();
  // A file with another name would be measured on time.
  if (delayed) expect(delayed, 'files held back').not.toEqual([]);
  const filmstrip = await stopFilmstrip?.();
  const body = JSON.stringify({ label, filmstrip, ...report }, null, 1);
  writeFileSync(info.outputPath(`boot-${label}.json`), body);
  await info.attach(`boot-${label}.json`, {
    body,
    contentType: 'application/json',
  });
  return report;
}

async function reopen(
  page: Page,
  info: TestInfo,
  name: (typeof ROUTES)[number]['name'],
  width: number,
  theme: 'light' | 'dark',
  options?: MeasureOptions,
) {
  const route = ROUTES.find((candidate) => candidate.name === name)!;
  test.setTimeout(90_000);
  await page.setViewportSize({ width, height: width > 768 ? 900 : 844 });
  await page.emulateMedia({ colorScheme: theme });
  const report = await measureReopen(
    page,
    info,
    route,
    `${name}-${width}-${theme}`,
    options,
  );
  expect(report.settled, 'the screen stops changing').toBe(true);
  return report;
}

const shiftSummary = (report: BootStabilityReport) =>
  JSON.stringify(report.layoutShift.topSources.slice(0, 4));

/**
 * The layout shift that moved one region: Layout Instability names up to
 * five moved elements per shift, and the probe sums each element's share.
 * Require the region on the settled screen. A child that appeared with
 * its parent and stayed still has no pop event of its own.
 */
function shiftOf(report: BootStabilityReport, region: string) {
  expect(
    report.visibleKeys.some((key) => key.includes(region)),
    `${region} was visible at settlement`,
  ).toBe(true);
  return report.layoutShift.topSources
    .filter((source) => source.node.includes(region))
    .reduce((sum, source) => sum + source.value, 0);
}

// Layout Instability counts every shift from navigation start, including
// those under the launch splash, so the ceilings hold whether a late answer
// lands before or after the splash leaves.

test('reopening Home keeps the collapsed dock at its bar while Chat loads', async ({
  page,
}, info) => {
  const report = await reopen(page, info, 'home', 1440, 'light');
  // A placeholder in the collapsed dock grew it 136px and shrank it back,
  // moving the page above it (0.016 to 0.021).
  expect(shiftOf(report, '#chat-dock'), shiftSummary(report)).toBeLessThan(
    0.005,
  );
});

test('reopening a Project on a phone keeps its sections in place when its lists answer', async ({
  page,
}, info) => {
  const report = await reopen(page, info, 'project', 390, 'dark', {
    // The lists answer after the page shows, so their placeholders are seen.
    lateReads: [
      [/^\/api\/tasks$/, 1_500],
      [/^\/api\/projects\/[^/]+\/channels$/, 1_500],
    ],
  });
  // A two-row Tasks placeholder above Recent chats, gone once Tasks answered
  // with none, moved Recent chats and the stacked aside up (0.081).
  expect(report.layoutShift.total, shiftSummary(report)).toBeLessThan(0.05);
});

test('reopening a Project on desktop keeps its overview in place once the splash leaves', async ({
  page,
}, info) => {
  const report = await reopen(page, info, 'project', 1440, 'light');
  // The Overview's lists held a two-row placeholder that the Recent chats
  // section and the sections above it then replaced. They now hold the height
  // they last settled at until both reads answer.
  expect(report.layoutShift.afterReveal, shiftSummary(report)).toBeLessThan(
    0.005,
  );
});

test('reopening an open chat on a phone shows the dock at its resting height', async ({
  page,
}, info) => {
  const report = await reopen(page, info, 'conversation', 390, 'light');
  // The dock mounted at the saved desktop height and its height transition
  // played the correction to the phone's Half level (320px to 380px, 0.045),
  // and the header's empty loading bar (5px) grew to the real 49px header,
  // pushing the chat down 44px (0.022).
  expect(shiftOf(report, '#chat-dock'), shiftSummary(report)).toBeLessThan(
    0.005,
  );
  expect(
    shiftOf(report, 'chat-dock__workspace'),
    shiftSummary(report),
  ).toBeLessThan(0.005);
  // The transcript's status room came on only once the rows replaced the
  // opening status, a frame after them: the composer's box reached up 62px
  // and the transcript's end took the room, lifting every row (0.025 and
  // 0.010). It is decided while the conversation is still opening now.
  expect(shiftOf(report, 'chat-messages'), shiftSummary(report)).toBeLessThan(
    0.005,
  );
  expect(shiftOf(report, 'div.chat-input'), shiftSummary(report)).toBeLessThan(
    0.005,
  );
});

test.describe('late side panels', () => {
  // Station's service worker would answer the delayed chunks itself.
  test.use({ serviceWorkers: 'block' });

  test('reopening an open chat keeps the transcript in place while its side panels load', async ({
    page,
  }, info) => {
    const report = await reopen(page, info, 'conversation', 1440, 'light', {
      lateChunks: {
        name: /^(ChatDockInboxPanel|SessionContextCard)\b/,
        delayMs: 800,
      },
    });
    // The chats panel arriving late pushed the conversation 300px right and
    // the This chat card narrowed it by 280px (0.045 to 0.055).
    expect(
      shiftOf(report, 'chat-dock__conversation-surface'),
      shiftSummary(report),
    ).toBeLessThan(0.01);
  });

  test('reopening an open chat keeps the dock in place when Chat replaces the region bar controls', async ({
    page,
  }, info) => {
    const report = await reopen(page, info, 'conversation', 1440, 'light', {
      // The file that holds Chat (`scripts/vite-start-packs.ts`).
      lateChunks: { name: /^start-chat-/, delayMs: 800 },
    });
    // Until Chat's code arrives the region bar shows its own controls, whose
    // Expand button was 32px tall beside 28px neighbours: the header was 4px
    // taller, and the whole open dock moved up when Chat's controls replaced
    // them (0.010 for the header's controls and as much again for the dock).
    expect(
      shiftOf(report, 'chat-dock__header-actions'),
      shiftSummary(report),
    ).toBeLessThan(0.002);
    expect(report.layoutShift.afterReveal, shiftSummary(report)).toBeLessThan(
      0.004,
    );
  });
});

if (SURVEY) {
  for (const width of [1440, 390]) {
    for (const theme of ['light', 'dark'] as const) {
      for (const route of ROUTES) {
        test(`survey: reopening ${route.path} at ${width}px in ${theme} settles`, async ({
          page,
        }, info) => {
          await reopen(page, info, route.name, width, theme);
        });
      }
    }
  }
}
