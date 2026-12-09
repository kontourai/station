import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const stamp = '2026-12-08T12:00:00.000Z';
const longFailureTitle =
  'Investigate the intermittent deploy verification failure in the staging release pipeline';
const longFailureReason =
  'Engine exited with code 1: ECONNREFUSED while checking the report service. '.repeat(
    9,
  );
const exact = {
  threadId: 'review-build',
  requestId: 'tool-review',
  requestEventId: 'open-tool-review',
};
const input = {
  threadId: 'report-notes',
  requestId: 'question',
  requestEventId: 'open-question',
};
const command = 'npm run test:focused -- reports.test.ts';
const longCommand = Array.from(
  { length: 6 },
  (_, index) => `node scripts/check-report.mjs --section=${index + 1}`,
).join('\n');

async function fixture(
  page: Page,
  options: { empty?: boolean; command?: string; longFailure?: boolean } = {},
) {
  const items: AttentionItem[] = options.empty
    ? []
    : [
        {
          id: 'approval:mirrored',
          kind: 'approval',
          title: 'Check the report changes',
          projectSlug: 'sample',
          createdAt: stamp,
          updatedAt: stamp,
          openHref: '/?chat=review-build&dock=open',
          requestReference: exact,
          source: {
            notificationId: 'mirrored',
            notificationSource: 'approval-inbox',
          },
          actions: [
            { id: 'accept', label: 'Allow once' },
            { id: 'decline', label: 'Deny' },
            { id: 'acceptForSession', label: 'Allow for this session' },
          ],
        },
        {
          id: 'needs_input:report-notes',
          kind: 'needs_input',
          title: 'Which report should I compare?',
          createdAt: stamp,
          updatedAt: stamp,
          openHref: '/?chat=report-notes&dock=open',
          source: { threadId: input.threadId },
          requestType: 'input',
          inputReference: input,
        },
        {
          id: 'session-failed:summary',
          kind: 'session-failed',
          title: options.longFailure ? longFailureTitle : 'Weekly summary',
          body: options.longFailure
            ? longFailureReason
            : 'The report source did not respond.',
          createdAt: stamp,
          updatedAt: stamp,
          openHref: '/?chat=summary&dock=open',
          source: { threadId: 'summary' },
        },
      ];
  const notifications: Notification[] = options.empty
    ? []
    : [
        {
          id: 'mirrored',
          source: 'approval-inbox',
          category: 'approval-request',
          title: 'Check the report changes',
          status: 'delivered',
          priority: 'high',
          createdAt: stamp,
          updatedAt: stamp,
        },
        {
          id: 'done',
          source: 'turn-completion',
          category: 'turn-completed',
          title: 'Prepared the report outline',
          status: 'delivered',
          priority: 'normal',
          createdAt: stamp,
          updatedAt: stamp,
          metadata: {
            threadId: 'report-outline',
            chatTitle: 'Report outline',
            turnId: 'outline-turn',
          },
          completionRevision: 1,
        },
      ];
  const decisions: unknown[] = [];
  const replies: unknown[] = [];

  await page.route('**/api/feature-previews', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: [{ id: 'attention-snooze', label: 'Snooze', enabled: true }],
      },
    });
  });
  await page.route('**/api/system/status', (route) =>
    route.fulfill({
      json: {
        ready: true,
        prerequisites: [],
        acp: { connected: false, connections: [] },
        providers: { configuredChatReady: true, configured: [], detected: {} },
        capabilities: { chat: { ready: true, source: 'test' } },
        clis: {},
      },
    }),
  );
  await page.route('**/api/attention', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          items,
          pendingCount: items.length,
          needsYouCount: options.empty ? 0 : 2,
        },
      },
    }),
  );
  await page.route(
    (url) => url.pathname === '/notifications',
    (route) =>
      route.request().resourceType() === 'document'
        ? route.fallback()
        : route.request().method() === 'GET'
          ? route.fulfill({ json: { success: true, data: notifications } })
          : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(
    '**/notifications/*/action/*',
    rejectUnexpectedFixtureRequest,
  );
  await page.route(
    '**/api/orchestration/sessions/review-build/requests/tool-review?*',
    (route) =>
      route.fulfill({
        json: {
          success: true,
          data: {
            state: 'open',
            reference: exact,
            requestType: 'approval',
            provider: 'codex',
            title: 'Check the report changes',
            openedAt: stamp,
            decisionBody: options.command ?? command,
            canRespond: true,
            answerability: { answerable: true },
          },
        },
      }),
  );
  await page.route('**/api/orchestration/commands', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    if (body.type !== 'respondToRequest')
      return rejectUnexpectedFixtureRequest(route);
    decisions.push(body);
    return route.fulfill({
      json: {
        success: true,
        receipt: {
          commandId: 'receipt',
          commandType: 'respondToRequest',
          status: 'accepted',
          threadId: exact.threadId,
          createdAt: stamp,
        },
      },
    });
  });
  await page.route(
    '**/api/orchestration/sessions/report-notes/input-requests/question?*',
    (route) =>
      route.fulfill({
        json: {
          success: true,
          data: {
            state: 'open',
            reference: input,
            provider: 'claude',
            engineId: 'claude',
            agentId: 'reviewer',
            conversationId: input.threadId,
            capabilities: [],
          },
        },
      }),
  );
  await page.route('**/api/orchestration/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    if (body.expectedInputRequest?.requestEventId !== input.requestEventId)
      return rejectUnexpectedFixtureRequest(route);
    replies.push(body);
    return route.fulfill({
      json: foregroundMessageReceiptEnvelope({
        conversationId: input.threadId,
        agent: 'reviewer',
      }),
    });
  });
  return { decisions, replies };
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const directory = process.env.STATION_INBOX_SCREENSHOT_DIR;
  await expect(page.locator('.station-startup-frame')).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    animations: 'disabled',
  });
  if (directory) {
    await mkdir(directory, { recursive: true });
    await copyFile(
      testInfo.outputPath(`${name}.png`),
      join(directory, `${name}.png`),
    );
  }
}

async function viewportWidth(locator: Locator) {
  return locator.evaluate((node) => ({
    client: node.clientWidth,
    scroll: node.scrollWidth,
  }));
}

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`Inbox at ${width}px in ${theme}`, () => {
      test.use({
        viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: theme,
        hasTouch: width === 390,
      });
      test('opens the legacy address, shows decision controls and one update action, and captures both screens', async ({
        page,
      }, testInfo) => {
        const { decisions, replies } = await fixture(page);
        await page.goto('/notifications?category=approval-request');
        await expect(page).toHaveURL(/\/inbox$/);
        const inbox = page.locator('.notifications-page');
        await expect(
          page.getByRole('heading', { name: 'Inbox', level: 1 }),
        ).toBeVisible();
        await expect(
          inbox.getByRole('heading', { name: 'Needs you · 2' }),
        ).toBeVisible();
        await expect(inbox.getByText(command)).toBeVisible();
        await expect(inbox.getByRole('tab', { name: 'Snoozed' })).toBeVisible();
        const replyInput = inbox.getByRole('textbox', { name: 'Message' });
        await expect(replyInput).toBeEnabled();
        expect((await replyInput.boundingBox())!.width).toBeGreaterThan(180);
        await expect(
          inbox.getByText('Check the report changes', { exact: true }),
        ).toHaveCount(1);
        const done = inbox
          .locator('.notification-history__item')
          .filter({ hasText: 'Report outline' });
        await expect(
          done.getByRole('link', { name: 'Open chat' }),
        ).toBeVisible();
        await expect(done.locator('.notification-history__action')).toHaveCount(
          1,
        );
        const filter = inbox.getByRole('combobox', { name: 'Project' });
        await expect(
          filter.getByRole('option', { name: 'All projects' }),
        ).toBeAttached();
        const search = inbox.getByRole('searchbox');
        if (width === 390) {
          const picker = await filter.boundingBox();
          const inputBox = await search.boundingBox();
          const tabs = await inbox.getByRole('tablist').boundingBox();
          const frame = await inbox.boundingBox();
          expect(
            Math.abs(
              picker!.y +
                picker!.height / 2 -
                inputBox!.y -
                inputBox!.height / 2,
            ),
          ).toBeLessThan(3);
          expect(tabs!.width).toBeGreaterThanOrEqual(frame!.width - 2);
        }
        const geometry = await viewportWidth(inbox);
        expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await capture(page, testInfo, `inbox-${width}-${theme}`);

        await page.getByRole('button', { name: 'Inbox, 2 need you' }).click();
        const bell = page.locator('.notification-history');
        await expect(
          bell.getByRole('heading', { name: 'Needs you · 2' }),
        ).toBeVisible();
        await expect(bell.getByText(command)).toBeVisible();
        const bellReply = bell.getByRole('textbox', { name: 'Message' });
        await expect(bellReply).toBeEnabled();
        expect((await bellReply.boundingBox())!.width).toBeGreaterThan(180);
        await expect(
          bell.getByRole('link', { name: 'Open inbox' }),
        ).toBeVisible();
        if (width === 390) {
          await expect(
            page.getByRole('dialog', { name: 'Needs you · 2' }),
          ).toBeVisible();
          const approval = bell
            .locator('article')
            .filter({ hasText: 'Check the report changes' });
          const targets = [
            await approval
              .getByRole('link', { name: 'Open chat' })
              .boundingBox(),
            await approval.getByRole('button', { name: 'Deny' }).boundingBox(),
            await approval
              .getByRole('button', { name: 'Allow once' })
              .boundingBox(),
          ];
          for (const box of targets) {
            expect(box?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
            expect(box?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
          }
          expect(Math.abs(targets[0]!.y - targets[2]!.y)).toBeLessThanOrEqual(
            2,
          );
        }
        await capture(page, testInfo, `bell-${width}-${theme}`);
        await bell.getByRole('button', { name: 'Allow once' }).click();
        await expect(bell.getByText('Allowed once.')).toBeVisible();
        expect(decisions).toEqual([
          expect.objectContaining({
            decision: 'accept',
            threadId: exact.threadId,
            requestId: exact.requestId,
            expectedRequestEventId: exact.requestEventId,
          }),
        ]);
        await bell.getByRole('textbox').fill('Compare the weekly report.');
        await bell.getByRole('button', { name: 'Send answer' }).click();
        await expect(bell.getByText('Answer sent.')).toBeVisible();
        expect(replies).toEqual([
          expect.objectContaining({
            message: 'Compare the weekly report.',
            expectedInputRequest: input,
          }),
        ]);
        await expect(page).toHaveURL(/\/inbox$/);
        await bell.getByRole('button', { name: 'Close inbox' }).click();
        await page
          .getByRole('button', { name: 'Notification settings' })
          .click();
        await expect(page).toHaveURL(/\/settings\?view=notifications$/);
        await page.goBack();
        await expect(page).toHaveURL(/\/inbox$/);
        await page.goForward();
        await expect(page).toHaveURL(/\/settings\?view=notifications$/);
      });

      test('captures the empty Inbox after both reads have settled', async ({
        page,
      }, testInfo) => {
        await fixture(page, { empty: true });
        await page.goto('/inbox');
        await expect(page.getByText('Nothing needs you')).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await capture(page, testInfo, `inbox-empty-${width}-${theme}`);
      });
    });
  }
}

test('phone: a clipped exact command must be expanded before Allow once', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { decisions } = await fixture(page, { command: longCommand });
  await page.goto('/inbox');
  const approval = page
    .locator('.notifications-page article')
    .filter({ hasText: 'Check the report changes' });
  await expect(
    approval.getByRole('button', { name: 'Allow once' }),
  ).toBeDisabled();
  expect(decisions).toEqual([]);
  await approval.getByRole('button', { name: 'Show all' }).click();
  await expect(
    approval.getByRole('button', { name: 'Allow once' }),
  ).toBeEnabled();
  await approval.getByRole('button', { name: 'Allow once' }).click();
  await expect(approval.getByText('Allowed once.')).toBeVisible();
  expect(decisions).toHaveLength(1);
});

test('the Inbox question row sends one exact answer and stays on the page', async ({
  page,
}) => {
  const { replies } = await fixture(page);
  await page.goto('/inbox');
  const reply = page.getByRole('textbox', { name: 'Message' });
  await reply.fill('Compare the weekly report.');
  await page.getByRole('button', { name: 'Send answer' }).click();
  await expect(page.getByText('Answer sent.')).toBeVisible();
  expect(replies).toEqual([
    expect.objectContaining({
      message: 'Compare the weekly report.',
      expectedInputRequest: input,
    }),
  ]);
  await expect(page).toHaveURL(/\/inbox$/);
});

test('phone: a long failure title and cause stay inside the Inbox and bell', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page, { longFailure: true });
  await page.goto('/inbox');
  for (const surface of ['.notifications-page', '.notification-history']) {
    if (surface === '.notification-history') {
      await page.getByRole('button', { name: 'Inbox, 2 need you' }).click();
    }
    const view = page.locator(surface);
    const row = view
      .locator('.notification-history__item')
      .filter({ hasText: longFailureTitle });
    await expect(row.getByText(longFailureTitle)).toBeVisible();
    const cause = row.getByTestId('attention-cause');
    await expect(cause).toContainText('ECONNREFUSED');
    expect(
      await cause.evaluate((node) => node.scrollHeight > node.clientHeight),
    ).toBe(true);
    const rowWidth = await viewportWidth(row);
    expect(rowWidth.scroll).toBeLessThanOrEqual(rowWidth.client + 2);
    const box = (await row.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(391);
  }
});
