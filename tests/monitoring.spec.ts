import { expect, type Page, test } from '@playwright/test';
import { FIRST_RENDER_TIMEOUT_MS } from './helpers/region-placement';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const BASE_EVENTS = [
  {
    timestamp: '2026-04-26T16:00:00.100Z',
    'timestamp.ms': 100,
    'trace.id': 'trace-agent-start-0001',
    'gen_ai.operation.name': 'invoke_agent',
    'span.kind': 'start',
    'station.agent.slug': 'planner-agent',
    'gen_ai.conversation.id': 'conversation:alpha-123456',
    'station.input.chars': 420,
  },
  {
    timestamp: '2026-04-26T16:00:01.200Z',
    'timestamp.ms': 200,
    'trace.id': 'trace-tool-call-0002',
    'gen_ai.operation.name': 'execute_tool',
    'span.kind': 'start',
    'station.agent.slug': 'planner-agent',
    'gen_ai.conversation.id': 'conversation:alpha-123456',
    'gen_ai.tool.name': 'read_file',
    'gen_ai.tool.call.id': 'tool-call-alpha-000001',
    'gen_ai.tool.call.arguments': {
      path: 'docs/strategy/roadmap.md',
      config: { apiKey: '[REDACTED]' },
    },
  },
  {
    timestamp: '2026-04-26T16:00:02.300Z',
    'timestamp.ms': 300,
    'trace.id': 'trace-tool-result-0003',
    'gen_ai.operation.name': 'execute_tool',
    'span.kind': 'end',
    'station.agent.slug': 'planner-agent',
    'gen_ai.conversation.id': 'conversation:alpha-123456',
    'gen_ai.tool.name': 'read_file',
    'gen_ai.tool.call.id': 'tool-call-alpha-000001',
    'gen_ai.tool.call.result': {
      ok: true,
      lines: 42,
      connection: 'postgres://[REDACTED]@db.example.test/app',
    },
  },
  {
    timestamp: '2026-04-26T16:00:03.400Z',
    'timestamp.ms': 400,
    'trace.id': 'trace-health-0004',
    'gen_ai.operation.name': 'invoke_agent',
    'span.kind': 'log',
    'station.agent.slug': 'review-agent',
    'station.health.healthy': false,
    'station.health.checks': { runtime: true, model: false },
    'station.health.integrations': [
      {
        id: 'codex-acp',
        type: 'acp',
        connected: false,
        metadata: { transport: 'stdio', toolCount: 8 },
      },
    ],
  },
  {
    timestamp: '2026-04-26T16:00:04.500Z',
    'timestamp.ms': 500,
    'trace.id': 'trace-reasoning-0005',
    'gen_ai.operation.name': 'chat',
    'span.kind': 'event',
    'station.agent.slug': 'historical-agent',
    'station.reasoning.text': `Need to verify the monitoring lane before closing coverage. Bearer [REDACTED] ${'Checking history. '.repeat(100)}End of long record`,
  },
];

const NORMAL_BADGE = 'codex-acp (8 tools)';
const LONG_INTEGRATION_ID = `mcp__${'release_evidence_registry_'.repeat(6)}`;
const LONG_BADGE = `${LONG_INTEGRATION_ID} (24 tools)`;
const LONG_INTEGRATION_EVENT = {
  timestamp: '2026-04-26T16:00:05.600Z',
  'timestamp.ms': 600,
  'trace.id': 'trace-health-0006',
  'gen_ai.operation.name': 'invoke_agent',
  'span.kind': 'log',
  'station.agent.slug': 'review-agent',
  'station.health.healthy': true,
  'station.health.integrations': [
    {
      id: LONG_INTEGRATION_ID,
      type: 'mcp',
      connected: true,
      metadata: { transport: 'stdio', toolCount: 24 },
    },
  ],
};

async function seedMonitoringRoutes(
  page: Page,
  events: Record<string, unknown>[] = BASE_EVENTS,
) {
  const historyRequests: string[] = [];
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );

  await page.addInitScript(() => {
    class MockEventSource extends EventTarget {
      url: string;
      readyState = 1;
      onopen: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;

      constructor(url: string) {
        super();
        this.url = url;
        setTimeout(() => {
          const event = new Event('open');
          this.dispatchEvent(event);
          this.onopen?.(event);
        }, 0);
      }

      close() {
        this.readyState = 2;
      }
    }

    window.EventSource = MockEventSource as unknown as typeof EventSource;
  });

  await page.route('**/monitoring/stats', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          agents: [
            {
              slug: 'planner-agent',
              name: 'Planner Agent',
              status: 'running',
              model: 'gpt-5.5',
              conversationCount: 1,
              messageCount: 12,
              cost: 0.031,
              healthy: true,
            },
            {
              slug: 'review-agent',
              name: 'Review Agent',
              status: 'active',
              model: 'gpt-5.4-mini',
              conversationCount: 1,
              messageCount: 7,
              cost: 0.014,
              healthy: false,
            },
          ],
          summary: {
            totalAgents: 2,
            activeAgents: 2,
            runningAgents: 1,
            totalMessages: 19,
            totalCost: 0.045,
          },
        },
      }),
    });
  });

  await page.route('**/monitoring/metrics?*', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          metrics: [
            {
              agentSlug: 'planner-agent',
              messageCount: 12,
              conversationCount: 1,
              totalCost: 0.031,
            },
            {
              agentSlug: 'review-agent',
              messageCount: 7,
              conversationCount: 1,
              totalCost: 0.014,
            },
          ],
        },
      }),
    });
  });

  await page.route('**/monitoring/events?*', async (route) => {
    const requestUrl = route.request().url();
    historyRequests.push(requestUrl);
    const url = new URL(requestUrl);
    const start = url.searchParams.get('start');
    const end = url.searchParams.get('end');
    const isClearAllRange =
      start &&
      end &&
      Math.abs(new Date(end).getTime() - new Date(start).getTime()) < 60_000;

    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: isClearAllRange ? [] : events,
      }),
    });
  });

  return { historyRequests };
}

test.describe('Monitoring', () => {
  for (const width of [1440, 430]) {
    for (const theme of ['dark', 'light']) {
      test(`keeps Live and Clear All in place when the time range changes at ${width}px in ${theme}`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 900 });
        await seedMonitoringRoutes(page);
        await page.goto('/developer/telemetry');
        const live = page.getByRole('button', { name: 'LIVE', exact: true });
        await expect(live).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        const clear = page.getByRole('button', {
          name: 'CLEAR ALL',
          exact: true,
        });
        await expect(clear).toBeVisible();
        await expect(page.locator('.time-filter-button')).toContainText(
          'Last 5 min',
        );
        await expect(page.getByTestId('monitoring-active-sessions')).toHaveText(
          '0',
        );
        await page.evaluate(() => document.fonts.ready);
        const readActions = () =>
          page.locator('.monitoring-toolbar').evaluate((toolbar) => {
            const origin = toolbar.getBoundingClientRect();
            // Keep Chromium layout precision and discard float subtraction noise.
            const toLayoutUnits = (pixels: number) => Math.round(pixels * 64);
            return [
              ...toolbar.querySelectorAll('.live-mode-toggle, .btn-secondary'),
            ].map((button) => {
              const rect = button.getBoundingClientRect();
              return {
                x: toLayoutUnits(rect.x - origin.x),
                y: toLayoutUnits(rect.y - origin.y),
                width: toLayoutUnits(rect.width),
                height: toLayoutUnits(rect.height),
              };
            });
          });
        const initialActions = await readActions();
        expect(initialActions).toHaveLength(2);

        await page.getByRole('button', { name: /Last 5 min/i }).click();
        await page
          .getByRole('button', { name: 'Relative', exact: true })
          .click();
        await page.getByRole('button', { name: /Last 30 days/i }).click();
        await expect(page.locator('.time-filter-button')).toContainText(
          'Last 30 days',
        );
        await expect.poll(readActions).toEqual(initialActions);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        await page.screenshot({
          path: testInfo.outputPath('monitoring-controls.png'),
        });
      });
    }
  }

  for (const width of [1440, 430]) {
    test(`keeps the search prompt, log actions and integration badges usable at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await seedMonitoringRoutes(page, [
        ...BASE_EVENTS,
        LONG_INTEGRATION_EVENT,
      ]);
      await page.goto('/developer/telemetry');
      await expect(page.locator('.log-entry')).toHaveCount(6, {
        timeout: FIRST_RENDER_TIMEOUT_MS,
      });
      await page.evaluate(() => document.fonts.ready);

      // Measure the rendered text lines, not only the pill's own box.
      const readBadge = (text: string) =>
        page.getByText(text, { exact: true }).evaluate((pill) => {
          const range = document.createRange();
          range.selectNodeContents(pill);
          const glyphs = [...range.getClientRects()];
          const box = pill.getBoundingClientRect();
          const row = pill.closest('.log-data')!.getBoundingClientRect();
          return {
            lines: new Set(glyphs.map((line) => Math.round(line.top))).size,
            textInsidePill: glyphs.every(
              (line) => line.left >= box.left && line.right <= box.right,
            ),
            // One pixel absorbs fractional layout, not a clipped character.
            pillInsideRow:
              box.left >= row.left - 1 && box.right <= row.right + 1,
            shareOfRow: box.width / row.width,
          };
        });

      expect(await readBadge(NORMAL_BADGE)).toMatchObject({
        lines: 1,
        textInsidePill: true,
        pillInsideRow: true,
      });
      const long = await readBadge(LONG_BADGE);
      expect(long).toMatchObject({ textInsidePill: true, pillInsideRow: true });
      // The long id must really wrap, and use the row's width while it does.
      expect(long.lines).toBeGreaterThan(1);
      expect(long.shareOfRow).toBeGreaterThan(0.5);
      expect(
        await page
          .locator('.log-stream')
          .evaluate((stream) => stream.scrollWidth - stream.clientWidth),
      ).toBeLessThanOrEqual(0);

      // A placeholder exposes no text box, so lay the same string out as the
      // field's value and restore it before the page can react.
      const search = page.getByRole('textbox', { name: 'Search logs' });
      const hiddenPrompt = await search.evaluate((element) => {
        const input = element as HTMLInputElement;
        input.value = input.placeholder;
        const hidden = input.scrollWidth - input.clientWidth;
        input.value = '';
        return hidden;
      });
      expect(hiddenPrompt).toBeLessThanOrEqual(0);

      const tool = page.getByRole('button', { name: 'TOOL', exact: true });
      await expect(tool).toHaveAttribute('aria-pressed', 'true');
      await tool.click();
      await expect(tool).toHaveAttribute('aria-pressed', 'false');

      const follow = page.getByRole('button', {
        name: 'Auto Follow',
        exact: true,
      });
      await follow.click();
      await expect(follow).toHaveAttribute('aria-pressed', 'false');
      await follow.press('Space');
      await expect(follow).toHaveAttribute('aria-pressed', 'true');

      const longQuery = 'release evidence registry '.repeat(12).trim();
      const clear = page.getByRole('button', {
        name: 'Clear search',
        exact: true,
      });
      await search.fill(longQuery);
      await clear.click();
      await expect(search).toHaveValue('');
      await search.fill(longQuery);
      await search.press('Tab');
      await expect(clear).toBeFocused();
      await clear.press('Enter');
      await expect(search).toHaveValue('');

      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    });
  }

  test('monitoring covers history, filters, search, sidebar counts, and time ranges', async ({
    page,
  }) => {
    const { historyRequests } = await seedMonitoringRoutes(page);

    await page.goto('/developer/telemetry');

    // Monitoring is a Developer tab now, not a page-layout root of its own:
    // `MonitoringView.tsx:274` renders `pane-host monitoring-page`, and the
    // `page__title` above it belongs to the Developer page frame, which prints
    // the ACTIVE TAB's label ("Telemetry") under the "Developer" eyebrow
    // (`DeveloperView.tsx:40-42`, `page-frame-registry.ts:85`). The old
    // `.page.page--full` classes moved off this view with that change, so the
    // three-class selector matched nothing.
    //
    // Kept as a class assertion rather than dropped: it is what proves the
    // route mounted the Monitoring view itself instead of an empty Developer
    // shell, and the heading assertion below cannot — `MonitoringHeader`'s
    // "Monitoring" title renders inside the view either way.
    await expect(page.locator('.pane-host.monitoring-page')).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByRole('heading', { name: 'Monitoring' }),
    ).toBeVisible();
    await expect(
      page.getByText('Event stream: connected', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Planner Agent')).toBeVisible();
    await expect(page.getByText('Review Agent')).toBeVisible();
    await expect(page.getByText('2 Configured • 1 Historical')).toBeVisible();
    const messageCounts = page
      .locator('.meta-item')
      .filter({ hasText: 'Messages:' })
      .locator('.meta-value');
    await expect(messageCounts).toHaveText(['12', '7']);

    const logEntries = page.locator('.log-entry');
    const reloadHistory = async () => {
      await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            response.ok() &&
            response.request().method() === 'GET' &&
            url.pathname === '/monitoring/events' &&
            url.searchParams.has('start') &&
            url.searchParams.has('end')
          );
        }),
        page.reload(),
      ]);
      await expect(logEntries).toHaveCount(5);
    };
    await expect(logEntries).toHaveCount(5);
    await expect(logEntries.filter({ hasText: 'AGENT-START' })).toHaveCount(1);
    await expect(logEntries.filter({ hasText: 'TOOL-CALL' })).toHaveCount(1);
    await expect(logEntries.filter({ hasText: 'REASONING' })).toHaveCount(1);

    await page.getByRole('button', { name: 'TOOL' }).click();
    await expect(logEntries).toHaveCount(3);
    await expect(logEntries.filter({ hasText: 'read_file' })).toHaveCount(0);

    await page.getByRole('button', { name: 'TOOL' }).click();
    await page
      .getByPlaceholder(/Search logs/i)
      .fill('Need to verify the monitoring lane');
    await expect(logEntries).toHaveCount(1);
    await expect(logEntries.filter({ hasText: 'REASONING' })).toHaveCount(1);

    const live = page.getByRole('button', { name: 'LIVE', exact: true });
    await expect(live).toHaveAttribute('aria-pressed', 'true');
    await live.click();
    await expect(live).toHaveAttribute('aria-pressed', 'false');
    await page.getByPlaceholder(/Search logs/i).fill('End of long record');
    await expect(logEntries).toHaveCount(1);
    await live.click();
    await expect(live).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByPlaceholder(/Search logs/i)).toHaveValue(
      'End of long record',
    );
    await expect(logEntries.filter({ hasText: 'REASONING' })).toHaveCount(1);

    await page.getByTitle('Clear search').click();
    await expect(logEntries).toHaveCount(5);

    await page.getByText('Planner Agent').click();
    await expect(page.getByText('agent:planner-agent')).toBeVisible();
    await expect(logEntries).toHaveCount(3);

    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    const remove = page.getByRole('button', {
      name: 'Remove agent:planner-agent filter',
    });
    await expect(remove).toBeVisible();
    const box = await remove.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    await remove.getByText('agent:planner-agent').click();
    await expect(remove).toBeHidden();
    await page.setViewportSize(viewport);
    await expect(logEntries).toHaveCount(5);

    await logEntries
      .filter({ hasText: 'AGENT-START' })
      .getByTitle('Filter by conversation')
      .click();
    await expect(page.getByText(/conversation:alpha-/)).toBeVisible();
    await expect(logEntries).toHaveCount(3);

    await reloadHistory();

    await logEntries
      .filter({ hasText: 'TOOL-CALL' })
      .getByTitle('Filter by tool call ID')
      .click();
    await expect(page.getByText('tool:tool-call-alpha-000001')).toBeVisible();
    await expect(logEntries).toHaveCount(2);

    await reloadHistory();

    await logEntries
      .filter({ hasText: 'HEALTH' })
      .getByTitle(/trace-health-0004/)
      .click();
    await expect(page.getByText('trace:...lth-0004')).toBeVisible();
    await expect(logEntries).toHaveCount(1);

    await page
      .getByRole('button', { name: 'Remove trace:...lth-0004 filter' })
      .click();
    await expect(logEntries).toHaveCount(5);

    const initialHistoryCount = historyRequests.length;
    await page.getByRole('button', { name: /Last 5 min/i }).click();
    await page.getByRole('button', { name: 'Relative' }).click();
    await page.getByRole('button', { name: /Last 15 minutes/i }).click();
    await expect
      .poll(() => historyRequests.length)
      .toBeGreaterThan(initialHistoryCount);

    const latestHistoryUrl = new URL(
      historyRequests[historyRequests.length - 1],
    );
    expect(latestHistoryUrl.searchParams.get('start')).toBeTruthy();
    expect(latestHistoryUrl.searchParams.get('end')).toBeTruthy();

    await page.getByRole('button', { name: 'CLEAR ALL' }).click();
    await expect(logEntries).toHaveCount(0);
    await expect(page.getByText('No events yet')).toBeVisible();
    await expect(page.getByText('Waiting for agent activity…')).toBeVisible();
  });
});
