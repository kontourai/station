import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type AttentionItem,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import type { PullRequestLinkIdentity } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { Notification } from '@kontourai/station-contracts/notification';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { buildAuthorityNamespace } from '../src-ui/src/lib/authorityNamespace';
import type { OutboundDispatchTurn } from '../src-ui/src/lib/outboundQueue';
import { seedDeveloperPreview } from './helpers/developer-previews';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  SHELL_FIXTURE_ENVIRONMENT_ID,
  shellAuthorityObservation,
} from './helpers/station-shell-fixtures';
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

const feedbackPullRequest: PullRequestLinkIdentity = {
  provider: 'github',
  host: 'github.com',
  repository: { owner: 'example', name: 'reports' },
  ref: '42',
};

function pausedFeedback(viewerMayChange: boolean): AttentionItem {
  const conversationId = viewerMayChange ? 'writer-chat' : 'reader-chat';
  return {
    id: `pull-request-feedback:${conversationId}`,
    kind: 'pull-request-feedback',
    title: viewerMayChange ? 'Report checks paused' : 'Shared checks paused',
    createdAt: stamp,
    updatedAt: stamp,
    sessionId: conversationId,
    source: { conversationId, identity: feedbackPullRequest },
    reason: 'round-limit',
    pullRequestUrl: 'https://github.com/example/reports/pull/42',
    openHref: `/?chat=${conversationId}`,
    viewerMayChange,
  };
}

async function fixture(
  page: Page,
  options: {
    empty?: boolean;
    command?: string;
    longFailure?: boolean;
    settleApproval?: boolean;
    additionalItems?: AttentionItem[];
    additionalNotifications?: Notification[];
  } = {},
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
        doneUpdate,
      ];
  items.push(...(options.additionalItems ?? []));
  notifications.push(...(options.additionalNotifications ?? []));
  let resolved = false;
  const decisions: unknown[] = [];
  const replies: unknown[] = [];

  await page.route('**/api/feature-previews', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: [],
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
          needsYouCount: items.filter(isNeedsYouAttentionItem).length,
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
          data: resolved
            ? {
                state: 'resolved',
                reference: exact,
                message: 'This request has already been resolved.',
              }
            : {
                state: 'open',
                reference: exact,
                requestType: 'approval',
                provider: 'codex',
                title: 'Check the report changes',
                openedAt: stamp,
                decisionBody: options.command ?? command,
                allowedDecisions: approvalDecisions({
                  sessionGrantLabel: 'Allow for this session',
                }),
                canRespond: true,
                allowedDecisions: approvalDecisions(),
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
    if (options.settleApproval) {
      resolved = true;
      items.splice(
        items.findIndex((item) => item.id === 'approval:mirrored'),
        1,
      );
      const mirror = notifications.find((item) => item.id === 'mirrored');
      if (mirror) mirror.status = 'actioned';
    }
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
  return { decisions, replies, items };
}

const signInFailure: AttentionItem = {
  id: 'session-failed:summary',
  kind: 'session-failed',
  title: 'Weekly summary',
  body: 'Engine sign-in required.',
  failureCode: 'engine-sign-in-required',
  engine: 'codex',
  createdAt: stamp,
  updatedAt: stamp,
  openHref: '/?chat=summary&dock=open',
  source: { threadId: 'summary' },
};

const doneUpdate: Notification = {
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
};

function registryRequest(title: string, index: number): AttentionItem {
  return {
    id: `approval:digest-${index}`,
    kind: 'approval',
    title,
    createdAt: stamp,
    updatedAt: stamp,
    openHref: `/?chat=digest-${index}`,
    source: {
      notificationId: `digest-${index}`,
      notificationSource: 'approval-inbox',
    },
    actions: [],
  };
}

async function seedUnconfirmedDelivery(page: Page) {
  const observation = shellAuthorityObservation(SHELL_FIXTURE_ENVIRONMENT_ID);
  await page.route(
    '**/api/orchestration/conversations/report-outline/turn-deliveries/outline-send',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: {
              success: true,
              data: {
                outcome: 'indeterminate',
                conversationId: 'report-outline',
                clientTurnId: 'outline-send',
              },
            },
          })
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/api/auth/authority', (route) =>
    route.fulfill({ json: observation }),
  );
  await page.route('**/inbox-fixture-bootstrap', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Inbox fixture storage</title>',
    }),
  );
  await page.goto('/inbox-fixture-bootstrap');
  const turn: OutboundDispatchTurn = {
    clientTurnId: 'outline-send',
    providerTurnId: 'outline-turn',
    sessionId: 'report-outline',
    agentSlug: 'reviewer',
    content: 'Prepare the report outline.',
    attempts: 1,
    createdAt: Date.parse(stamp),
    status: 'may-have-started',
    station: {
      apiBase: new URL(page.url()).origin,
      environmentId: observation.environmentId,
      authorityNamespace: buildAuthorityNamespace(observation),
    },
  };
  await page.evaluate(async (entry) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('station-outbound-queue');
      request.onupgradeneeded = () => request.result.createObjectStore('queue');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction('queue', 'readwrite');
        transaction
          .objectStore('queue')
          .put([entry], 'station-outbound-queue-v1');
        transaction.oncomplete = () => {
          db.close();
          resolve();
        };
        transaction.onabort = () => {
          db.close();
          reject(transaction.error);
        };
      };
    });
  }, turn);
}

function holdFixtureResponse() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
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

/** The Inbox page: a list of notifications beside the one it shows. */
function inboxPage(page: Page) {
  return page.locator('.notification-inbox');
}

function inboxTab(page: Page, name: string | RegExp) {
  return page
    .getByRole('tablist', { name: 'Notification views' })
    .getByRole(
      'tab',
      typeof name === 'string' ? { name, exact: true } : { name },
    );
}

/** A row in the Inbox list, named by its title. */
function inboxRow(page: Page, title: string | RegExp) {
  return inboxPage(page).getByRole(
    'button',
    typeof title === 'string' ? { name: title, exact: true } : { name: title },
  );
}

function inboxDetails(page: Page) {
  return page.getByRole('region', { name: 'Notification details' });
}

/** Opens a row's details; a phone shows them in place of the list. */
async function openInboxRow(page: Page, title: string | RegExp) {
  await inboxRow(page, title).click();
  const details = inboxDetails(page);
  await expect(details).toBeVisible();
  // A phone slides the details sheet in; measure only after it settles.
  await details.evaluate((node) =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => {
          const target = (animation.effect as KeyframeEffect | null)?.target;
          return target instanceof Element && target.contains(node);
        })
        .map((animation) => animation.finished),
    ),
  );
  return details;
}

/** Returns to the list from a row's details on a phone; a no-op when wide. */
async function backToInboxList(page: Page) {
  const back = page.getByRole('button', { name: /Back to list/ });
  if (await back.isVisible()) await back.click();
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
        const { decisions, replies } = await fixture(page, {
          settleApproval: true,
        });
        await page.goto('/notifications?category=approval-request');
        await expect(page).toHaveURL(/\/inbox$/);
        const inbox = inboxPage(page);
        await expect(
          page.getByRole('heading', { name: 'Notifications', level: 1 }),
        ).toBeVisible();
        // Needs attention counts the two requests and the failed update.
        await expect(inboxTab(page, /^Needs attention\s*3$/)).toHaveAttribute(
          'aria-selected',
          'true',
        );
        await expect(inboxRow(page, 'Check the report changes')).toHaveCount(1);
        let details = await openInboxRow(page, 'Check the report changes');
        await expect(details.getByText(command)).toBeVisible();
        await backToInboxList(page);
        details = await openInboxRow(page, 'Which report should I compare?');
        const replyInput = details.getByRole('textbox', { name: 'Message' });
        await expect(replyInput).toBeEnabled();
        await expect(
          inbox.getByRole('button', { name: /^Agent & model/ }),
        ).toHaveCount(0);
        expect((await replyInput.boundingBox())!.width).toBeGreaterThan(180);
        if (width === 390) {
          await page.evaluate(() =>
            document.documentElement.style.setProperty(
              '--st-font-scale',
              '0.9',
            ),
          );
          await expect(replyInput).toHaveCSS('font-size', '16px');
          await page.evaluate(() =>
            document.documentElement.style.removeProperty('--st-font-scale'),
          );
        }
        await backToInboxList(page);
        await inboxTab(page, 'All').click();
        details = await openInboxRow(page, 'Report outline');
        await expect(
          details.getByRole('link', { name: 'Open chat' }),
        ).toBeVisible();
        await backToInboxList(page);
        await inboxTab(page, /^Needs attention/).click();
        await page
          .getByRole('button', { name: 'Filters', exact: true })
          .click();
        const filter = inbox.getByRole('combobox', { name: 'Project' });
        await expect(
          filter.getByRole('option', { name: 'All projects' }),
        ).toBeAttached();
        await page
          .getByRole('button', { name: 'Filters', exact: true })
          .click();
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
            await approval
              .getByRole('button', { name: 'Details', exact: true })
              .boundingBox(),
          ];
          for (const box of targets) {
            expect(box?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
            expect(box?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
          }
          expect(Math.abs(targets[1]!.y - targets[2]!.y)).toBeLessThanOrEqual(
            2,
          );
        }
        await capture(page, testInfo, `bell-${width}-${theme}`);
        const requests = bell.getByTestId('attention-item');
        const approvalIndex = (await requests.allTextContents()).findIndex(
          (row) => row.includes('Check the report changes'),
        );
        expect(approvalIndex).toBeGreaterThanOrEqual(0);
        const settledRead = page.waitForResponse(async (response) => {
          if (
            new URL(response.url()).pathname !== '/notifications' ||
            response.request().resourceType() === 'document' ||
            !response.ok()
          )
            return false;
          const { data }: { data: Notification[] } = await response.json();
          return data.some(
            (item) => item.id === 'mirrored' && item.status === 'actioned',
          );
        });
        await bell.getByRole('button', { name: 'Allow once' }).click();
        await settledRead;
        await expect(
          bell.getByRole('heading', { name: 'Needs you · 1' }),
        ).toBeVisible();
        await expect(
          page.getByRole('button', { name: 'Inbox, 1 needs you' }),
        ).toBeAttached();
        const decided = requests.nth(approvalIndex);
        await expect(decided.getByText('Allowed once.')).toBeVisible();
        await expect(decided.getByText('Needs approval')).toHaveCount(0);
        await expect(
          bell.getByText('Check the report changes', { exact: true }),
        ).toHaveCount(1);
        await expect(
          bell.getByRole('button', { name: 'Allow once' }),
        ).toHaveCount(0);
        // The page keeps one row for the failed update.
        await expect(
          inbox.getByRole('button', {
            name: 'Weekly summary',
            exact: true,
            includeHidden: true,
          }),
        ).toHaveCount(1);
        await capture(page, testInfo, `bell-confirmed-${width}-${theme}`);
        expect(decisions).toEqual([
          expect.objectContaining({
            decision: 'accept',
            threadId: exact.threadId,
            requestId: exact.requestId,
            expectedRequestEventId: exact.requestEventId,
          }),
        ]);
        await bell.getByRole('textbox').fill('Compare the weekly report.');
        expect((await bellReply.boundingBox())!.width).toBeGreaterThan(180);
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
        await expect(bell).toHaveCount(0);
        await page.getByRole('button', { name: 'Inbox, 1 needs you' }).click();
        await expect(bell.getByText('Answer sent.')).toBeVisible();
        await expect(bell.getByText('Weekly summary')).toHaveCount(1);
        await expect(
          bell.getByRole('button', { name: 'Send answer' }),
        ).toHaveCount(0);
        await expect(bell.getByText('Allowed once.')).toHaveCount(0);
        await expect(
          bell.getByText('Check the report changes', { exact: true }),
        ).toHaveCount(0);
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
        await expect(
          inboxPage(page).getByText('Nothing needs your attention'),
        ).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await capture(page, testInfo, `inbox-empty-${width}-${theme}`);
        await page.getByRole('button', { name: 'Inbox', exact: true }).click();
        const bell = page.locator('.notification-history');
        await expect(
          bell.getByRole('heading', { name: 'Inbox' }),
        ).toBeVisible();
        await expect(bell.getByText('Nothing needs you')).toBeVisible();
        await expect(
          bell.getByText(
            'Approvals, questions, and finished or failed work land here.',
          ),
        ).toBeVisible();
        await capture(page, testInfo, `bell-empty-${width}-${theme}`);
      });

      test('captures sign-in recovery, an unconfirmed Done message, and Undo on both Inbox surfaces', async ({
        page,
      }, testInfo) => {
        await fixture(page, {
          empty: true,
          additionalItems: [signInFailure],
          additionalNotifications: [doneUpdate],
        });
        await seedUnconfirmedDelivery(page);
        await page.route(
          '**/api/connections/agent/codex/accounts?fields=sign-in',
          (route) =>
            route.fulfill({
              json: {
                success: true,
                data: {
                  engine: 'codex',
                  activeProfileRef: null,
                  accounts: [
                    {
                      ref: null,
                      label: 'Personal',
                      authState: 'unauthenticated',
                      login: 'device-code',
                      signInAllowed: true,
                    },
                  ],
                },
              },
            }),
        );
        await page.goto('/inbox');
        await inboxTab(page, 'All').click();
        const updates = await openInboxRow(page, 'Weekly summary');
        await expect(
          updates.getByRole('link', { name: 'Sign in to Codex' }),
        ).toBeVisible();
        await backToInboxList(page);
        const delivery = await openInboxRow(page, 'Report outline');
        await expect(
          delivery.getByText('Last message may not have arrived'),
        ).toBeVisible();
        const check = delivery.getByRole('button', {
          name: 'Check delivery in Report outline',
        });
        await check.scrollIntoViewIfNeeded();
        await expect(check).toBeInViewport();
        await capture(page, testInfo, `inbox-updates-${width}-${theme}`);
        await backToInboxList(page);

        await inboxPage(page)
          .getByRole('button', { name: 'Mark all done' })
          .click();
        const notices = page.getByTestId('toast-stack');
        await expect(notices.getByText('2 updates marked done')).toBeVisible();
        const undo = notices.getByRole('button', { name: 'Undo', exact: true });
        if (width === 390) {
          await page
            .getByRole('button', { name: 'Notification settings' })
            .click({ trial: true });
        }
        await capture(page, testInfo, `inbox-undo-${width}-${theme}`);
        await undo.click();
        await expect(
          (await openInboxRow(page, 'Weekly summary')).getByRole('link', {
            name: 'Sign in to Codex',
          }),
        ).toBeVisible();

        await page.getByRole('button', { name: 'Inbox', exact: true }).click();
        const bell = page.locator('.notification-history');
        await bell.getByRole('button', { name: 'Mark updates done' }).click();
        await expect(
          bell.getByText('Marked done', { exact: true }),
        ).toHaveCount(2);
        await capture(page, testInfo, `bell-undo-${width}-${theme}`);
        await bell
          .getByRole('button', { name: 'Undo', exact: true })
          .first()
          .click();
        await expect(
          bell.getByRole('link', { name: 'Sign in to Codex' }),
        ).toBeVisible();
      });

      test('captures the clamped command on the page and in the bell', async ({
        page,
      }, testInfo) => {
        await fixture(page, { command: longCommand });
        await page.goto('/inbox');
        const inbox = await openInboxRow(page, 'Check the report changes');
        await expect(
          inbox.getByRole('button', { name: 'Show all', exact: true }),
        ).toBeInViewport();
        await expect(
          inbox.getByRole('button', { name: 'Allow once' }),
        ).toBeDisabled();
        await capture(page, testInfo, `inbox-clamped-${width}-${theme}`);
        await backToInboxList(page);
        await page.getByRole('button', { name: 'Inbox, 2 need you' }).click();
        const bell = page.locator('.notification-history');
        await expect(
          bell.getByRole('button', { name: 'Show all', exact: true }),
        ).toBeInViewport();
        await expect(
          bell.getByRole('button', { name: 'Allow once' }),
        ).toBeDisabled();
        await capture(page, testInfo, `bell-clamped-${width}-${theme}`);
      });

      test('captures the paused feedback writer action and menu', async ({
        page,
      }, testInfo) => {
        await fixture(page, {
          empty: true,
          additionalItems: [pausedFeedback(true)],
        });
        await page.goto('/inbox');
        const updates = await openInboxRow(page, 'Report checks paused');
        await expect(
          updates.getByRole('button', { name: 'Send again' }),
        ).toBeVisible();
        await updates.getByRole('button', { name: 'More actions' }).click();
        const menu = page.getByRole('menu', {
          name: 'More actions',
          exact: true,
        });
        for (const name of [
          'Open chat',
          'Open pull request',
          'Turn off agent feedback',
        ]) {
          await expect(menu.getByRole('menuitem', { name })).toBeVisible();
        }
        await capture(page, testInfo, `inbox-feedback-${width}-${theme}`);
      });

      if (width === 390 && theme === 'light') {
        test('captures the paused feedback reader remedy and chat link', async ({
          page,
        }, testInfo) => {
          await fixture(page, {
            empty: true,
            additionalItems: [pausedFeedback(false)],
          });
          await page.goto('/inbox');
          const updates = await openInboxRow(page, 'Shared checks paused');
          await expect(
            updates.getByRole('link', { name: 'Open chat' }),
          ).toHaveAttribute('href', '/?chat=reader-chat');
          await expect(
            updates.getByText(
              "Change this from the chat on this Station's owner device.",
            ),
          ).toBeVisible();
          await capture(page, testInfo, 'inbox-feedback-reader-390-light');
        });
      }

      test('captures loading and retryable failures on the page and in the bell', async ({
        page,
      }, testInfo) => {
        await fixture(page, { empty: true });
        const load = holdFixtureResponse();
        let failed = true;
        await page.route(
          (url) => url.pathname === '/notifications',
          async (route) => {
            if (route.request().resourceType() === 'document')
              return route.fallback();
            if (route.request().method() !== 'GET')
              return rejectUnexpectedFixtureRequest(route);
            await load.promise;
            return failed
              ? route.fulfill({
                  status: 500,
                  json: { success: false, error: 'Could not read updates.' },
                })
              : route.fulfill({ json: { success: true, data: [] } });
          },
        );
        await page.goto('/inbox');
        const inbox = inboxPage(page);
        const bell = page.locator('.notification-history');
        // Activity waits on the held notifications read.
        await inboxTab(page, 'Activity').click();
        try {
          await expect(
            inbox.getByRole('status', { name: 'Loading list' }),
          ).toBeVisible();
          await capture(page, testInfo, `inbox-loading-${width}-${theme}`);
          await page
            .getByRole('button', { name: 'Inbox', exact: true })
            .click();
          await expect(bell.getByLabel('Loading inbox')).toBeVisible();
          await expect(bell.getByText('Nothing needs you')).toHaveCount(0);
          await capture(page, testInfo, `bell-loading-${width}-${theme}`);
        } finally {
          load.release();
        }
        const bellRetry = bell.getByRole('button', { name: 'Retry' });
        await expect(bell.getByText("Couldn't load the inbox")).toBeVisible({
          timeout: 12000,
        });
        await expect(bellRetry).toBeVisible();
        await capture(page, testInfo, `bell-failure-${width}-${theme}`);
        await bell.getByRole('button', { name: 'Close inbox' }).click();
        await expect(inbox.getByText("Couldn't load activity")).toBeVisible();
        await expect(
          inbox.getByRole('button', { name: 'Retry' }),
        ).toBeVisible();
        await expect(inbox.getByText('No activity yet')).toHaveCount(0);
        await capture(page, testInfo, `inbox-failure-${width}-${theme}`);
        failed = false;
        await inbox.getByRole('button', { name: 'Retry' }).click();
        await expect(inbox.getByText('No activity yet')).toBeVisible();
      });

      test('captures filtered empty, Snoozed, and the bell overflow count', async ({
        page,
      }, testInfo) => {
        const { items } = await fixture(page, {
          empty: true,
          additionalItems: [
            ...Array.from({ length: 5 }, (_, i) =>
              registryRequest(`Review report ${i + 1}`, i),
            ),
            {
              ...registryRequest('Review weekly digest', 5),
              snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
            },
            {
              ...registryRequest('Review monthly digest', 6),
              snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
            },
          ],
        });
        await page.goto('/inbox');
        await page.getByRole('button', { name: 'Inbox, 5 need you' }).click();
        const bell = page.locator('.notification-history');
        await expect(bell.getByText('Showing 3 of 5')).toBeInViewport();
        await capture(page, testInfo, `bell-overflow-${width}-${theme}`);
        await bell.getByRole('button', { name: 'Close inbox' }).click();
        const search = inboxPage(page).getByRole('textbox', {
          name: 'Search notifications…',
        });
        await search.fill('Unmatched report title');
        await expect(
          inboxPage(page).getByText(
            'Nothing in notifications matches “Unmatched report title”',
          ),
        ).toBeVisible();
        await capture(page, testInfo, `inbox-filtered-empty-${width}-${theme}`);
        await search.fill('');

        // Snoozed requests are listed apart, below the list, each with Wake now.
        const snoozed = page.getByRole('region', { name: 'Snoozed · 2' });
        await expect(
          snoozed.getByRole('button', { name: 'Wake now' }),
        ).toHaveCount(2);
        await capture(page, testInfo, `inbox-snoozed-${width}-${theme}`);

        // Exercise both the HTTP rejection and its recovery through the Inbox.
        const wake = holdFixtureResponse();
        let attempts = 0;
        const weekly = snoozed
          .getByRole('listitem')
          .filter({ hasText: 'Review weekly digest' });
        const monthly = snoozed
          .getByRole('listitem')
          .filter({ hasText: 'Review monthly digest' });
        await page.route(
          '**/api/attention/approval%3Adigest-5/snooze',
          async (route) => {
            if (route.request().method() !== 'DELETE')
              return rejectUnexpectedFixtureRequest(route);
            attempts += 1;
            if (attempts === 1) {
              await wake.promise;
              return route.fulfill({
                status: 409,
                json: { success: false, error: 'This request changed.' },
              });
            }
            items.splice(
              items.findIndex((item) => item.id === 'approval:digest-5'),
              1,
              registryRequest('Review weekly digest', 5),
            );
            return route.fulfill({ json: { success: true } });
          },
        );
        try {
          await weekly.getByRole('button', { name: 'Wake now' }).click();
          await expect(
            weekly.getByRole('button', { name: 'Waking…' }),
          ).toBeDisabled();
          await expect(
            monthly.getByRole('button', { name: 'Wake now' }),
          ).toBeDisabled();
        } finally {
          wake.release();
        }
        await expect(page.getByText(/Couldn't wake it/)).toBeVisible();
        await weekly.getByRole('button', { name: 'Wake now' }).click();
        const remaining = page.getByRole('region', { name: 'Snoozed · 1' });
        await expect(
          remaining.getByText('Review monthly digest'),
        ).toBeVisible();
        await expect(remaining.getByText('Review weekly digest')).toHaveCount(
          0,
        );
        expect(attempts).toBe(2);
      });
    });
  }
}

test.describe('phone Inbox swipe actions', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('Snooze and Mark done stay separated inside a short update', async ({
    page,
  }) => {
    const title = 'Weekly report available';
    await seedDeveloperPreview(page, 'experimentalSheetGesturesEnabled');
    await fixture(page, {
      empty: true,
      additionalNotifications: [
        {
          id: 'report-ready',
          title,
          category: 'info',
          source: 'reports',
          priority: 'normal',
          status: 'delivered',
          completionRevision: 1,
          createdAt: stamp,
          updatedAt: stamp,
        },
      ],
    });
    await page.goto('/inbox');
    await page.getByRole('tab', { name: /^Activity/ }).tap();
    await page.getByRole('button', { name: title }).tap();
    const detail = page.getByRole('region', { name: 'Notification details' });
    const heading = detail.getByText(title);
    await heading.tap({ trial: true });
    const box = await heading.boundingBox();
    if (!box) throw new Error('Missing update title');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const touch = await page.context().newCDPSession(page);
    try {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y }],
      });
      for (const dx of [20, 60, 100, 140]) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x - dx, y }],
        });
      }
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      });
    } finally {
      await touch.detach();
    }
    const snooze = detail.getByRole('button', { name: 'Snooze', exact: true });
    const done = detail.getByRole('button', { name: 'Mark done', exact: true });
    await done.tap({ trial: true });
    await detail.evaluate(async (node) => {
      await Promise.all(
        node
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished),
      );
    });
    const row = await detail
      .locator('.notification-history__row')
      .boundingBox();
    const first = await snooze.boundingBox();
    const second = await done.boundingBox();
    if (!row || !first || !second) throw new Error('Missing swipe controls');
    for (const target of [first, second]) {
      expect(target.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(target.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(target.x).toBeGreaterThanOrEqual(row.x);
      expect(target.y).toBeGreaterThanOrEqual(row.y);
      expect(target.y + target.height).toBeLessThanOrEqual(row.y + row.height);
      expect(target.x + target.width).toBeLessThanOrEqual(row.x + row.width);
    }
    expect(first.x + first.width).toBeLessThan(second.x);
    await snooze.tap();
    await expect(
      page.getByRole('menuitem', { name: /^In 1 hour/ }),
    ).toBeVisible();
  });
});

test('phone: a snoozed approval link focuses its row, wakes the request and keeps its copy out of Updates', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const title = 'Review the paused change';
  const copyTitle = 'Stored paused approval';
  const approval = registryRequest(title, 5);
  const { items } = await fixture(page, {
    empty: true,
    additionalItems: [
      {
        ...approval,
        snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
      },
    ],
    additionalNotifications: [
      {
        id: 'digest-5',
        source: 'approval-inbox',
        category: 'approval-request',
        title: copyTitle,
        status: 'delivered',
        priority: 'high',
        createdAt: stamp,
        updatedAt: stamp,
      },
      doneUpdate,
    ],
  });
  await page.route('**/api/attention/approval%3Adigest-5/snooze', (route) => {
    if (route.request().method() !== 'DELETE')
      return rejectUnexpectedFixtureRequest(route);
    items[0] = approval;
    return route.fulfill({ json: { success: true } });
  });

  const link = '/inbox?approval=digest-5';
  await page.goto(link);
  // The snoozed request is listed apart, below the list, and focused.
  const row = page
    .getByRole('region', { name: 'Snoozed · 1' })
    .getByRole('listitem')
    .filter({ hasText: title });
  await expect(row).toBeFocused();
  await expect(row.getByRole('button', { name: 'Wake now' })).toBeEnabled();
  await expect(page.getByText(copyTitle, { exact: true })).toHaveCount(0);

  // All lists the update, never the snoozed request or its stored copy.
  await inboxTab(page, 'All').click();
  await expect(inboxRow(page, 'Report outline')).toBeVisible();
  await expect(page.getByText(copyTitle, { exact: true })).toHaveCount(0);
  await expect(inboxRow(page, title)).toHaveCount(0);

  await page.goto(link);
  await expect(row).toBeFocused();
  await row.getByRole('button', { name: 'Wake now' }).click();
  // Awake, it is the linked request again.
  await expect(
    inboxDetails(page).getByText(title, { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(copyTitle, { exact: true })).toHaveCount(0);
});

test('phone: a cold live approval link focuses the matching row after startup', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const title = 'Review the live change';
  const approval = registryRequest(title, 5);
  await fixture(page, {
    empty: true,
    additionalItems: [
      approval,
      {
        ...registryRequest('Review the paused change', 6),
        snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
      },
    ],
    additionalNotifications: [
      {
        id: 'digest-5',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Stored live approval',
        status: 'delivered',
        priority: 'high',
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
  });

  // An old link's tab and query no longer hide the request it names.
  await page.goto('/inbox?tab=snoozed&approval=digest-5&q=unrelated');
  await expect(
    inboxDetails(page).getByText(title, { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Stored live approval')).toHaveCount(0);
});

test('phone: an expired approval stays out of Updates and its Snoozed link reports unavailability during a partial read', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const expiredApproval: Notification = {
    id: 'expired-approval',
    category: 'approval-request',
    source: 'approval-inbox',
    title: 'Review the expired report',
    status: 'expired',
    priority: 'high',
    createdAt: stamp,
    updatedAt: stamp,
  };
  await fixture(page, {
    empty: true,
    additionalNotifications: [expiredApproval, doneUpdate],
  });
  await page.route('**/api/attention', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: {
          items: [],
          pendingCount: 0,
          needsYouCount: 0,
          unavailableSources: [
            {
              source: 'gate-reviews',
              projectSlug: 'sample',
              reason: 'Review sessions unreadable',
            },
          ],
        },
      },
    });
  });

  await page.goto('/inbox');
  const inbox = inboxPage(page);
  await inboxTab(page, 'All').click();
  await expect(inboxRow(page, 'Report outline')).toBeVisible();
  await expect(inbox.getByText(expiredApproval.title)).toHaveCount(0);

  const trigger = page.getByRole('button', { name: 'Inbox', exact: true });
  await trigger.click();
  const bell = page.locator('.notification-history');
  await bell.getByRole('button', { name: 'Close inbox' }).click();
  await expect(bell).toHaveCount(0);
  await trigger.click();
  await expect(bell.getByText('Report outline')).toBeVisible();
  await expect(bell.getByText(expiredApproval.title)).toHaveCount(0);

  await page.goto('/inbox?approval=expired-approval');
  await expect(
    inbox.getByText('That approval request is no longer available.'),
  ).toBeVisible();
  await expect(
    inbox.getByText(/sample \(Review sessions unreadable\)/),
  ).toBeVisible();
  await expect(inbox.getByText(expiredApproval.title)).toHaveCount(0);
  await expect(inbox.getByRole('button', { name: 'Allow once' })).toHaveCount(
    0,
  );
  await expect(inbox.getByRole('button', { name: 'Deny' })).toHaveCount(0);
});

test('the closed bell counts from attention and an expired mirror never controls the lifecycle row', async ({
  page,
}) => {
  await fixture(page, {
    empty: true,
    additionalItems: [
      {
        id: 'review_pending:review-build',
        kind: 'review_pending',
        title: 'Check the expired report change',
        source: { threadId: exact.threadId },
        requestReference: exact,
        openHref: '/?chat=review-build',
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
    additionalNotifications: [
      {
        id: 'expired-lifecycle-mirror',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Stored expired review',
        status: 'expired',
        priority: 'high',
        createdAt: stamp,
        updatedAt: stamp,
        metadata: { ...exact, requestKind: 'orchestration' },
      },
      doneUpdate,
    ],
  });

  const inboxReads: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/notifications?inbox=1'))
      inboxReads.push(request.url());
  });
  await page.goto('/automations');
  await expect(page.locator('.notification-history')).toHaveCount(0);
  const badge = page.getByRole('button', { name: 'Inbox, 1 needs you' });
  await expect(badge).toBeVisible();
  expect(inboxReads).toEqual([]);
  const scopedRead = page.waitForResponse((response) =>
    response.url().endsWith('/notifications?inbox=1'),
  );
  await badge.click();
  await scopedRead;
  const bell = page.locator('.notification-history');
  await expect(bell.getByText('Report outline')).toBeVisible();
  await expect(bell.getByText('Check the expired report change')).toBeVisible();
  await expect(bell.getByText('Stored expired review')).toHaveCount(0);
  await expect(bell.getByRole('button', { name: 'Allow once' })).toBeEnabled();
  await expect(bell.getByRole('button', { name: 'Deny' })).toBeEnabled();
  await expect(badge).toBeAttached();
});

test('the first bell open suppresses a request that disappeared before the stored read refreshed', async ({
  page,
}) => {
  const request = registryRequest('Review the expiring change', 7);
  const { items } = await fixture(page, {
    empty: true,
    additionalItems: [request],
    additionalNotifications: [
      {
        id: 'digest-7',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Stored expiring approval',
        status: 'delivered',
        priority: 'high',
        createdAt: stamp,
        updatedAt: stamp,
      },
      doneUpdate,
    ],
  });

  await page.goto('/automations');
  await expect(page.getByRole('button', { name: /^Inbox,/ })).toBeVisible();
  items.splice(0, 1);
  const bell = page.getByRole('button', { name: 'Inbox', exact: true });
  await expect(bell).toBeVisible({ timeout: 12_000 });
  await bell.click();

  const popover = page.locator('.notification-history');
  await expect(popover.getByText('Report outline')).toBeVisible();
  await expect(popover.getByText('Stored expiring approval')).toHaveCount(0);
  await expect(popover.getByRole('button', { name: 'Allow once' })).toHaveCount(
    0,
  );
});

test('phone: a clipped exact command must be expanded before Allow once', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { decisions } = await fixture(page, { command: longCommand });
  await page.goto('/inbox');
  const approval = await openInboxRow(page, 'Check the report changes');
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
  await expect(
    approval.getByRole('button', { name: /^(Allow once|Deny|Wake now)$/ }),
  ).toHaveCount(0);
  expect(decisions).toHaveLength(1);
});

test('the Inbox question row sends one exact answer and stays on the page', async ({
  page,
}) => {
  const { replies } = await fixture(page);
  await page.goto('/inbox');
  const question = await openInboxRow(page, 'Which report should I compare?');
  const reply = question.getByRole('textbox', { name: 'Message' });
  await reply.fill('Compare the weekly report.');
  await question.getByRole('button', { name: 'Send answer' }).click();
  await expect(page.getByText('Answer sent.')).toBeVisible();
  expect(replies).toEqual([
    expect.objectContaining({
      message: 'Compare the weekly report.',
      expectedInputRequest: input,
    }),
  ]);
  await expect(page).toHaveURL(/\/inbox$/);
});

test('a split Inbox answer replaces Snooze and Send with the receipt while the read is stale', async ({
  page,
}) => {
  const { replies } = await fixture(page);
  await page.goto('/inbox');
  await page
    .getByRole('button', { name: 'Which report should I compare?' })
    .click();
  const detail = page.getByRole('region', { name: 'Notification details' });
  const more = detail.getByRole('button', { name: 'More actions' });
  await more.click();
  await expect(
    page.getByRole('menuitem', { name: /^In 1 hour/ }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await detail.getByRole('textbox', { name: 'Message' }).fill('Weekly report');
  const send = detail.getByRole('button', { name: 'Send answer' });
  await send.click();
  await expect(detail.getByText('Answer sent.')).toBeVisible();
  await expect(more).toHaveCount(0);
  await expect(send).toHaveCount(0);
  await expect(detail.getByRole('link', { name: 'Open chat' })).toBeVisible();
  expect(replies).toHaveLength(1);
});

test('phone: a long failure title and cause stay inside the Inbox and bell', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page, { longFailure: true });
  await page.goto('/inbox');
  for (const surface of ['page', '.notification-history']) {
    let row: Locator;
    if (surface === 'page') {
      row = await openInboxRow(page, longFailureTitle);
    } else {
      await backToInboxList(page);
      await page.getByRole('button', { name: 'Inbox, 2 need you' }).click();
      row = page
        .locator(surface)
        .locator('.notification-history__item')
        .filter({ hasText: longFailureTitle });
    }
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

for (const width of [1440, 390]) {
  test(`at ${width}px both Inbox surfaces align approval and question actions and place update metadata first`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await fixture(page);
    await page.goto('/inbox');
    // The page shows one request at a time beside its list.
    const inbox = await openInboxRow(page, 'Check the report changes');
    const pageAllow = inbox.getByRole('button', { name: 'Allow once' });
    await pageAllow.waitFor();
    const pageAction = (await pageAllow.boundingBox())!;
    {
      const deny = inbox.getByRole('button', { name: 'Deny' });
      const open = (await inbox
        .getByRole('link', { name: 'Open chat' })
        .boundingBox())!;
      const details = (await inbox
        .getByRole('button', { name: 'Details', exact: true })
        .boundingBox())!;
      await expect
        .soft(deny, 'Deny keeps its danger tone on the page')
        .toHaveClass(/button--danger/);
      expect
        .soft(Math.abs(details.y - open.y), 'Details and Open chat share a row')
        .toBeLessThan(6);
      expect
        .soft(open.x, 'decision buttons sit to the right of the links')
        .toBeLessThan((await deny.boundingBox())!.x);
    }
    await backToInboxList(page);
    const bell = page.locator('.notification-history');
    for (const view of [bell]) {
      await page.getByRole('button', { name: 'Inbox, 2 need you' }).click();
      await expect(
        bell.getByRole('textbox', { name: 'Message' }),
      ).toBeEnabled();
      const approval = view
        .locator('article')
        .filter({ hasText: 'Check the report changes' });
      const question = view
        .locator('article')
        .filter({ hasText: 'Which report should I compare?' });
      const deny = approval.getByRole('button', { name: 'Deny' });
      const approve = approval.getByRole('button', { name: 'Allow once' });
      const open = approval.getByRole('link', { name: 'Open chat' });
      const details = approval.getByRole('button', {
        name: 'Details',
        exact: true,
      });
      await expect
        .soft(deny, 'Deny keeps its danger tone')
        .toHaveClass(/button--danger/);
      const action = (await approve.boundingBox())!;
      expect
        .soft(
          action.height,
          'default decision button is the same size on both surfaces',
        )
        .toBe(pageAction.height);
      const detailsBox = (await details.boundingBox())!;
      const openBox = (await open.boundingBox())!;
      expect
        .soft(
          Math.abs(detailsBox.y - openBox.y),
          'Details and Open chat share a row',
        )
        .toBeLessThan(6);
      const denyBox = (await deny.boundingBox())!;
      const bar = (await approval
        .locator('.exact-request__bar')
        .boundingBox())!;
      const actions = (await approval
        .locator('.exact-request__actions')
        .boundingBox())!;
      expect
        .soft(actions.x + actions.width, 'decisions align with the right edge')
        .toBeCloseTo(bar.x + bar.width, 0);
      expect
        .soft(
          denyBox.x >= openBox.x + openBox.width ||
            denyBox.y >= openBox.y + openBox.height,
          'decisions follow the links without overlapping when they wrap',
        )
        .toBe(true);
      const questionLink = (await question
        .getByRole('link', { name: 'Open chat' })
        .boundingBox())!;
      expect
        .soft(
          Math.abs(questionLink.x - detailsBox.x),
          'both rows start their links at the same inset',
        )
        .toBeLessThan(4);
      const update = view
        .locator('.notification-history__item')
        .filter({ hasText: 'Weekly summary' });
      const label = (await update
        .getByText('Failed', { exact: true })
        .boundingBox())!;
      const updateTitle = update.getByText('Weekly summary', { exact: true });
      const title = (await updateTitle.boundingBox())!;
      const approvalMenu = (await approval
        .getByRole('button', { name: 'More actions' })
        .boundingBox())!;
      const approvalTitle = approval.getByText('Check the report changes', {
        exact: true,
      });
      const font = (node: Element) => {
        const { fontSize, fontWeight } = getComputedStyle(node);
        return { fontSize, fontWeight };
      };
      expect
        .soft(
          await updateTitle.evaluate(font),
          'update and approval titles share size and weight',
        )
        .toEqual(await approvalTitle.evaluate(font));
      const menu = (await update
        .getByRole('button', { name: 'More actions' })
        .boundingBox())!;
      expect
        .soft(label.y, 'status appears above the update title')
        .toBeLessThan(title.y);
      expect
        .soft(menu.y, 'menu appears above the update title')
        .toBeLessThan(title.y);
      expect
        .soft(
          Math.abs(
            menu.x + menu.width / 2 - approvalMenu.x - approvalMenu.width / 2,
          ),
          'update and approval menus share their right inset',
        )
        .toBeLessThanOrEqual(2);
    }
    const openInbox = bell.getByRole('link', { name: 'Open inbox' });
    // On a phone the sheet puts this link under the pointer that opened it.
    await bell.getByRole('heading', { name: 'Needs you · 2' }).hover();
    expect
      .soft(
        await openInbox.evaluate(
          (node) => getComputedStyle(node).textDecorationLine,
        ),
        'Open inbox has the same resting link treatment as Open chat',
      )
      .toBe('none');
    if (width === 1440) {
      await openInbox.hover();
      expect
        .soft(
          await openInbox.evaluate((node) => ({
            decoration: getComputedStyle(node).textDecorationLine,
            background: getComputedStyle(node).backgroundColor,
          })),
          'hover underlines the link without adding a background',
        )
        .toEqual({ decoration: 'underline', background: 'rgba(0, 0, 0, 0)' });
    }
  });
}

test('Inbox and bell offer one scoped Send again for a paused pull request writer and a chat link for a reader', async ({
  page,
}) => {
  await fixture(page, {
    empty: true,
    additionalItems: [pausedFeedback(true), pausedFeedback(false)],
  });
  const sent: unknown[] = [];
  await page.route('**/api/pull-request-feedback/conversations/**', (route) => {
    const request = route.request();
    if (
      request.method() !== 'POST' ||
      !new URL(request.url()).pathname.endsWith('/writer-chat/send-again')
    )
      return rejectUnexpectedFixtureRequest(route);
    sent.push(request.postDataJSON());
    return route.fulfill({
      json: { success: true, data: { conversationId: 'writer-chat' } },
    });
  });
  await page.goto('/inbox');
  const menu = page.getByRole('menu', { name: 'More actions', exact: true });
  for (const surface of ['page', '.notification-history']) {
    // The page shows one update at a time; the bell lists them together.
    const onPage = surface === 'page';
    if (!onPage)
      await page.getByRole('button', { name: 'Inbox', exact: true }).click();
    const view = page.locator(surface);
    const writer = onPage
      ? inboxDetails(page)
      : view
          .locator('.notification-history__item')
          .filter({ hasText: 'Report checks paused' });
    const reader = onPage
      ? inboxDetails(page)
      : view
          .locator('.notification-history__item')
          .filter({ hasText: 'Shared checks paused' });
    if (onPage) await openInboxRow(page, 'Report checks paused');
    const sendAgain = writer.getByRole('button', { name: 'Send again' });
    await expect(sendAgain).toBeVisible();
    await expect(writer.getByRole('link', { name: 'Open chat' })).toHaveCount(
      0,
    );
    await writer.getByRole('button', { name: 'More actions' }).click();
    await expect(
      menu.getByRole('menuitem', { name: 'Turn off agent feedback' }),
    ).toBeVisible();
    await expect(
      menu.getByRole('menuitem', { name: 'Open pull request' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    if (onPage) {
      await backToInboxList(page);
      await openInboxRow(page, 'Shared checks paused');
    }
    await expect(
      reader.getByRole('link', { name: 'Open chat' }),
    ).toHaveAttribute('href', '/?chat=reader-chat');
    await expect(
      reader.getByRole('button', { name: 'Send again' }),
    ).toHaveCount(0);
    await reader.getByRole('button', { name: 'More actions' }).click();
    await expect(menu).toBeVisible();
    await expect(
      menu.getByRole('menuitem', { name: 'Turn off agent feedback' }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    if (onPage) {
      await backToInboxList(page);
      await openInboxRow(page, 'Report checks paused');
    }
    await sendAgain.click();
    await expect.poll(() => sent.length).toBe(onPage ? 1 : 2);
  }
  expect(sent).toEqual([
    { identity: feedbackPullRequest },
    { identity: feedbackPullRequest },
  ]);
});
