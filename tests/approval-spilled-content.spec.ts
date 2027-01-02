import { createHash } from 'node:crypto';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { viewedContentPreimage } from '@kontourai/station-contracts/runtime-event-content';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/fixture-audit';
import {
  installMockOrchestrationConversationEventWindow,
  installMockOrchestrationEventWindow,
  installMockOrchestrationSse,
  openChatRegion,
  seedActiveChats,
  seedOrchestrationRoutes,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';

/**
 * docs/design/event-content-spill.md, in a real browser: an approval whose
 * content Station stored out of line offers only Deny until the card has
 * loaded the whole request through the content route, then shows the loaded
 * content and offers Allow, and the allow carries the proof of the load.
 * The event windows are fixtures shaped like EventStore's stored form; the
 * content route and `respondToRequest` are captured at their real paths.
 * The content binding is what the server's route returns for these stored
 * events: the request, its bound `tool.started`, and the digest over both
 * computed with the shared contract definition.
 */

const CONTENT = Array.from(
  { length: 1200 },
  (_, index) => `export const value${index} = ${index};`,
).join('\n');
const REF = `sha256-${'e'.repeat(64)}`;
const contentRef = {
  $stationContent: 1,
  ref: REF,
  kind: 'string',
  bytes: CONTENT.length,
  length: CONTENT.length,
  preview: CONTENT.slice(0, 120),
};

const EVENTS = [
  {
    method: 'turn.started',
    provider: 'claude',
    threadId: 'session-1',
    turnId: 'turn-1',
    createdAt: '2026-10-26T12:00:00.000Z',
    prompt: 'Write the generated constants file',
  },
  {
    method: 'tool.started',
    provider: 'claude',
    threadId: 'session-1',
    turnId: 'turn-1',
    itemId: 'toolu_1',
    toolCallId: 'toolu_1',
    toolName: 'Write',
    createdAt: '2026-10-26T12:00:01.000Z',
    spilledContent: { v: 1, count: 1, bytes: CONTENT.length },
    arguments: { file_path: '/repo/src/generated.ts', content: contentRef },
  },
  {
    method: 'request.opened',
    provider: 'claude',
    threadId: 'session-1',
    turnId: 'turn-1',
    createdAt: '2026-10-26T12:00:02.000Z',
    eventId: 'evt-approval-big',
    requestId: 'approval-big',
    requestType: 'approval',
    allowedDecisions: approvalDecisions(),
    title: 'Allow Write',
    spilledContent: { v: 1, count: 1, bytes: CONTENT.length },
    payload: {
      toolName: 'Write',
      toolCallId: 'toolu_1',
      toolInput: { file_path: '/repo/src/generated.ts', content: contentRef },
      suggestions: [],
    },
  },
];

/**
 * Wait until the layout stops moving (the sheet's entrance, content that
 * just loaded): two frames apart, every dialog and the main region keep the
 * same box.
 */
async function settled(page: Page) {
  const boxes = () =>
    page.evaluate(
      () =>
        new Promise<string>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              resolve(
                JSON.stringify(
                  [...document.querySelectorAll('[role="dialog"], main')].map(
                    (element) => {
                      const box = element.getBoundingClientRect();
                      return [box.x, box.y, box.width, box.height];
                    },
                  ),
                ),
              ),
            ),
          ),
        ),
    );
  let previous = await boxes();
  await expect
    .poll(async () => {
      const current = await boxes();
      const stable = current === previous;
      previous = current;
      return stable;
    })
    .toBe(true);
}

/** The session row the chat reads its state from. */
async function routeReadModel(
  page: Page,
  { running, eventCount }: { running: boolean; eventCount: number },
) {
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: [
          {
            threadId: 'session-1',
            provider: 'claude',
            status: running ? 'running' : 'idle',
            lifecycleState: running ? 'running' : 'idle',
            hasActiveTurn: running,
            controlMode: 'station-owned',
            answerability: { answerable: true },
            isLoaded: true,
            isPersisted: true,
            eventCount,
            createdAt: '2026-10-26T12:00:00.000Z',
            updatedAt: '2026-10-26T12:00:03.000Z',
          },
        ],
      }),
    }),
  );
}

async function seedSession(page: Page) {
  await seedActiveChats(page, [
    {
      sessionId: 'session-1',
      conversationId: 'conv-1',
      projectSlug: 'dev',
      agentSlug: 'dev-agent',
      model: 'claude-sonnet',
      provider: 'claude',
      orchestrationSessionStarted: true,
      ephemeralMessages: [],
      inputHistory: [],
    },
  ]);
  await installMockOrchestrationSse(page);
  await seedOrchestrationRoutes(page, {
    executionBySession: {
      'session-1': {
        sessionId: 'session-1',
        agentId: agentId('dev-agent'),
        provider: 'claude',
        engineConnectionId: 'claude',
        model: 'claude-sonnet',
      },
    },
  });
}

async function expectReachable(button: Locator) {
  await expect(button).toBeEnabled();
  await expect(button).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      button.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(x + width / 2, y + height / 2),
        );
      }),
    )
    .toBe(true);
}

async function openChat(
  page: Page,
  viewport: { width: number; height: number },
  colorScheme: 'light' | 'dark',
) {
  await seedSession(page);
  await installMockOrchestrationEventWindow(page, 'claude', {
    'session-1': EVENTS,
  });
  await installMockOrchestrationConversationEventWindow(page, (id) =>
    id === 'conv-1' ? ['session-1'] : [],
  );
  await routeReadModel(page, { running: true, eventCount: EVENTS.length });
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const contentReads: string[] = [];
  await page.route(
    '**/api/orchestration/sessions/session-1/content/**',
    async (route) => {
      contentReads.push(new URL(route.request().url()).pathname);
      await released;
      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Station-Content-Kind': 'string',
          'X-Station-Content-Bytes': String(CONTENT.length),
          'X-Station-Content-Complete': 'true',
        },
        body: CONTENT,
      });
    },
  );
  const [, toolStarted, request] = EVENTS;
  const binding = {
    requestEventId: request!.eventId,
    request,
    bound: [toolStarted],
    required: true,
    viewedContentDigest: `sha256-${createHash('sha256')
      .update(viewedContentPreimage(request, [toolStarted]))
      .digest('hex')}`,
  };
  await page.route(
    '**/api/orchestration/sessions/session-1/requests/approval-big/content-binding',
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: binding }),
      }),
  );
  const posted: Record<string, unknown>[] = [];
  await page.route('**/api/orchestration/commands', async (route) => {
    posted.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { result: null, receipt: { status: 'accepted' } },
      }),
    });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?dock=open&maximize=true&chat=conv-1');
  await openChatRegion(page);
  await waitForMockOrchestrationSse(page);
  await page.evaluate((theme) => {
    document.documentElement.setAttribute('data-theme', theme);
  }, colorScheme);
  if (viewport.width < 1440) await page.setViewportSize(viewport);
  return { release, posted, contentReads, binding };
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [1440, 390]) {
    test(`a spilled approval offers Allow only after loading it whole at ${width} (${colorScheme})`, async ({
      page,
    }, testInfo) => {
      const { release, posted, contentReads, binding } = await openChat(
        page,
        { width, height: width === 390 ? 844 : 900 },
        colorScheme,
      );
      const approval =
        width === 390
          ? page.getByRole('dialog', { name: /Needs approval/ })
          : page.getByRole('region', { name: 'Chat dock', exact: true });
      const allow = approval.getByRole('button', { name: 'Allow once' });
      const deny = approval.getByRole('button', { name: 'Deny', exact: true });
      await expect(
        approval.getByText(
          'Allow is offered once the full request has loaded.',
        ),
      ).toBeVisible();
      await expect(allow).toHaveCount(0);
      expect(contentReads.length).toBeGreaterThan(0);
      await settled(page);
      await expectReachable(deny);
      await page.screenshot({
        path: testInfo.outputPath(
          `spilled-approval-loading-${width}-${colorScheme}.png`,
        ),
      });
      release();
      await expect(
        approval.getByText('export const value1199 = 1199;'),
      ).toBeAttached();
      await settled(page);
      await expectReachable(deny);
      await expectReachable(allow);
      await page.screenshot({
        path: testInfo.outputPath(
          `spilled-approval-loaded-${width}-${colorScheme}.png`,
        ),
      });
      await allow.click();
      await expect
        .poll(() => posted.filter((c) => c.type === 'respondToRequest'))
        .toMatchObject([
          {
            threadId: 'session-1',
            requestId: 'approval-big',
            expectedRequestEventId: 'evt-approval-big',
            decision: 'accept',
            viewedContentDigest: binding.viewedContentDigest,
          },
        ]);
    });
  }
}

const PROMPT = Array.from(
  { length: 900 },
  (_, index) => `Requirement ${index}: keep the generated file stable.`,
).join('\n');
const promptRef = {
  $stationContent: 1,
  ref: `sha256-${'a'.repeat(64)}`,
  kind: 'string',
  bytes: PROMPT.length,
  length: PROMPT.length,
  preview: PROMPT.slice(0, 120),
};
const outputRef = { ...contentRef, ref: `sha256-${'b'.repeat(64)}` };
const HISTORY = [
  {
    method: 'turn.started',
    provider: 'claude',
    threadId: 'session-1',
    turnId: 'turn-1',
    createdAt: '2026-10-26T12:00:00.000Z',
    spilledContent: { v: 1, count: 1, bytes: PROMPT.length },
    prompt: promptRef,
  },
  {
    method: 'tool.started',
    provider: 'claude',
    threadId: 'session-1',
    turnId: 'turn-1',
    itemId: 'toolu_r',
    toolCallId: 'toolu_r',
    toolName: 'Read',
    createdAt: '2026-10-26T12:00:01.000Z',
    arguments: { file_path: '/repo/src/generated.ts' },
  },
  {
    method: 'tool.completed',
    provider: 'claude',
    threadId: 'session-1',
    turnId: 'turn-1',
    itemId: 'toolu_r',
    toolCallId: 'toolu_r',
    toolName: 'Read',
    status: 'success',
    createdAt: '2026-10-26T12:00:02.000Z',
    spilledContent: { v: 1, count: 1, bytes: CONTENT.length },
    output: outputRef,
  },
  {
    method: 'turn.completed',
    provider: 'claude',
    threadId: 'session-1',
    turnId: 'turn-1',
    createdAt: '2026-10-26T12:00:03.000Z',
    outputText: 'Read it.',
  },
];

for (const [colorScheme, width, height] of [
  ['light', 1440, 900],
  ['dark', 1440, 900],
  ['light', 390, 844],
  ['dark', 390, 844],
] as const) {
  test(`spilled history loads on request at ${width} (${colorScheme})`, async ({
    page,
  }, testInfo) => {
    await seedSession(page);
    await installMockOrchestrationEventWindow(page, 'claude', {
      'session-1': HISTORY,
    });
    await installMockOrchestrationConversationEventWindow(page, (id) =>
      id === 'conv-1' ? ['session-1'] : [],
    );
    await routeReadModel(page, { running: false, eventCount: HISTORY.length });
    await page.route(
      '**/api/orchestration/sessions/session-1/content/**',
      async (route) => {
        const ref = new URL(route.request().url()).pathname.split('/').at(-1);
        const body = ref === promptRef.ref ? PROMPT : CONTENT;
        await route.fulfill({
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Station-Content-Kind': 'string',
            'X-Station-Content-Bytes': String(body.length),
            'X-Station-Content-Complete': 'true',
          },
          body,
        });
      },
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/?dock=open&maximize=true&chat=conv-1');
    await openChatRegion(page);
    await waitForMockOrchestrationSse(page);
    await page.evaluate((theme) => {
      document.documentElement.setAttribute('data-theme', theme);
    }, colorScheme);
    if (width < 1440) await page.setViewportSize({ width, height });
    const loads = page.getByRole('button', { name: 'Load full content' });
    await expect(loads.first()).toBeVisible();
    await page.getByText('Read generated.ts').first().click();
    await page.screenshot({
      path: testInfo.outputPath(
        `spilled-history-preview-${width}-${colorScheme}.png`,
      ),
    });
    const count = await loads.count();
    for (let index = 0; index < count; index += 1) await loads.first().click();
    await expect(
      page.getByText('Requirement 899', { exact: false }),
    ).toBeAttached();
    await expect(
      page.getByText('export const value1199 = 1199;', { exact: false }),
    ).toBeAttached();
    await page.screenshot({
      path: testInfo.outputPath(
        `spilled-history-loaded-${width}-${colorScheme}.png`,
      ),
    });
  });
}
