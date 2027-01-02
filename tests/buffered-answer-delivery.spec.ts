import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { expect, type Page } from '@playwright/test';
import { createAuthenticatedE2ERequest } from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationConversationEventWindow,
  installMockOrchestrationEventWindow,
  installMockOrchestrationSse,
  mockConversationEvents,
  openAnswerDelivery,
  openChatRegion,
  seedActiveChats,
  seedOrchestrationRoutes,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';

const SESSION_ID = 'session-1';
const CONVERSATION_ID = 'conv-1';
const PREFERENCES_PATH = '/api/me/preferences';

async function readStationAnswerDelivery(page: Page) {
  const request = createAuthenticatedE2ERequest(page.request);
  const response = await request.get(
    `${resolveE2EApiBase()}${PREFERENCES_PATH}`,
  );
  expect(response.status()).toBe(200);
  const { data } = (await response.json()) as { data: AccountPreferencesView };
  const { bufferedDelivery, smoothReveal } = data.values;
  return { bufferedDelivery, smoothReveal };
}

async function emit(
  page: Page,
  method: string,
  extra: Record<string, unknown> = {},
) {
  const sequence =
    mockConversationEvents(page, CONVERSATION_ID, [SESSION_ID]).length + 1;
  await emitMockOrchestrationEvent(
    page,
    'orchestration:event',
    {
      event: {
        provider: 'codex',
        threadId: SESSION_ID,
        turnId: 'turn-buffered-1',
        createdAt: '2026-09-20T12:00:00.000Z',
        method,
        ...extra,
      },
    },
    { sequence },
  );
}

async function settleBrowserFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

test.describe('buffered answer delivery (#585)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-09-20T12:00:05.000Z'));
    await seedActiveChats(page, [
      {
        sessionId: SESSION_ID,
        conversationId: CONVERSATION_ID,
        agentSlug: 'dev-agent',
        model: 'gpt-5',
        provider: 'codex',
        projectSlug: 'dev',
        orchestrationSessionStarted: true,
        ephemeralMessages: [],
        inputHistory: [],
      },
    ]);
    await installMockOrchestrationSse(page);
    await seedOrchestrationRoutes(page, {
      executionBySession: {
        [SESSION_ID]: {
          sessionId: SESSION_ID,
          agentId: agentId('dev-agent'),
          provider: 'codex',
          engineConnectionId: 'codex',
          model: 'gpt-5',
        },
      },
    });
    const preferences: AccountPreferencesView = {
      schemaVersion: 1,
      values: { customizePins: [] },
    };
    await page.route(
      (url) => url.pathname === PREFERENCES_PATH,
      (route) => {
        const request = route.request();
        if (request.method() === 'PATCH') {
          const patch = request.postDataJSON() as Record<string, unknown>;
          const entries = Object.entries(patch);
          if (
            entries.length === 0 ||
            entries.some(
              ([name, value]) =>
                (name !== 'bufferedDelivery' && name !== 'smoothReveal') ||
                typeof value !== 'boolean',
            )
          )
            return rejectUnexpectedFixtureRequest(route);
          Object.assign(preferences.values, patch);
        } else if (request.method() !== 'GET') {
          return rejectUnexpectedFixtureRequest(route);
        }
        return route.fulfill({ json: { success: true, data: preferences } });
      },
    );
    await installMockOrchestrationEventWindow(page, 'codex', {
      [SESSION_ID]: [
        {
          method: 'turn.started',
          provider: 'codex',
          threadId: SESSION_ID,
          turnId: 'turn-0',
          createdAt: '2026-09-20T11:59:58.000Z',
          prompt: 'Set up the repo',
        },
        {
          method: 'turn.completed',
          provider: 'codex',
          threadId: SESSION_ID,
          turnId: 'turn-0',
          createdAt: '2026-09-20T11:59:59.000Z',
          outputText: 'Ready.',
        },
      ],
    });
    await installMockOrchestrationConversationEventWindow(
      page,
      (conversationId) =>
        conversationId === CONVERSATION_ID ? [SESSION_ID] : [],
    );
    await page.route('**/api/orchestration/sessions/read-model', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            {
              threadId: SESSION_ID,
              provider: 'codex',
              status: 'running',
              lifecycleState: 'running',
              hasActiveTurn: true,
              controlMode: 'station-owned',
              answerability: { answerable: true },
              isLoaded: true,
              isPersisted: true,
              eventCount: 2,
              createdAt: '2026-09-20T11:59:58.000Z',
              updatedAt: '2026-09-20T12:00:00.000Z',
            },
          ],
        },
      }),
    );
  });

  test('the device preference reveals at tool, approval, and terminal boundaries and disabling flushes mid-turn', async ({
    page,
  }, testInfo) => {
    await page.goto(
      `/projects/dev/layouts/code?chat=${encodeURIComponent(CONVERSATION_ID)}`,
    );
    await openChatRegion(page);
    await waitForMockOrchestrationSse(page);

    const delivery = await openAnswerDelivery(page);
    const originalStationDelivery = await readStationAnswerDelivery(page);
    const savedChoice = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === PREFERENCES_PATH &&
        response.request().method() === 'PATCH' &&
        response.ok(),
    );
    await delivery.selectOption('buffered');
    const { data: saved } = (await (await savedChoice).json()) as {
      data: AccountPreferencesView;
    };
    expect(saved.values.bufferedDelivery).toBe(true);
    expect(await readStationAnswerDelivery(page)).toEqual(
      originalStationDelivery,
    );
    await expect(delivery).toHaveValue('buffered');
    await page.goBack();
    await openChatRegion(page);

    await emit(page, 'session.started', { sessionId: SESSION_ID });
    await emit(page, 'turn.started', { prompt: 'Buffer this answer.' });
    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });

    await emit(page, 'content.text-delta', {
      itemId: 'answer-1',
      delta: 'Visible at tool boundary.',
    });
    // Give the mocked fetch-SSE reader several paint opportunities. The
    // absence is meaningful only after the frame has crossed into the app.
    await settleBrowserFrames(page);
    await expect(transcript.getByText('Visible at tool boundary.')).toHaveCount(
      0,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole('button', { name: 'Full screen chat', exact: true }),
    ).toBeVisible();
    await expect(transcript).toContainText('Buffer this answer.');
    await expect(transcript).not.toContainText('Visible at tool boundary.');
    const heldMobilePath = testInfo.outputPath(
      'buffered-answer-held-mobile.png',
    );
    await page.screenshot({
      path: testInfo.outputPath('buffered-answer-held-mobile.png'),
      animations: 'disabled',
      fullPage: true,
    });
    await emit(page, 'tool.started', {
      itemId: 'tool-1',
      toolCallId: 'call-1',
      toolName: 'read_file',
      arguments: { path: 'README.md' },
    });
    await expect(transcript).toContainText('Visible at tool boundary.');
    const toolMobilePath = testInfo.outputPath(
      'buffered-answer-tool-boundary-mobile.png',
    );
    await page.screenshot({
      path: testInfo.outputPath('buffered-answer-tool-boundary-mobile.png'),
      animations: 'disabled',
      fullPage: true,
    });
    await emit(page, 'content.text-delta', {
      itemId: 'answer-1',
      delta: ' Visible at approval boundary.',
    });
    await settleBrowserFrames(page);
    await expect(transcript).not.toContainText('Visible at approval boundary.');
    await page.setViewportSize({ width: 1280, height: 720 });
    // The saved Coding link opens Chat in the Project dock, which stays the
    // only Chat across the resize. Hide Chat marks the desktop header.
    const dock = page.getByRole('region', { name: 'Dock', exact: true });
    await expect(
      dock.getByRole('button', { name: 'Hide Chat', exact: true }),
    ).toBeVisible();
    await expect(page.locator('#chat-workspace-pane')).toHaveCount(0);
    const dockTranscript = dock.getByRole('log', {
      name: 'Conversation transcript',
      exact: true,
    });
    await expect(dockTranscript).toBeVisible();
    // The revealed prefix proves this is the same answer, still held after it.
    await expect(dockTranscript).toContainText('Visible at tool boundary.');
    await expect(transcript).not.toContainText('Visible at approval boundary.');
    await emit(page, 'request.opened', {
      requestId: 'approval-1',
      requestType: 'approval',
      allowedDecisions: approvalDecisions({ singleCallApproval: true }),
      title: 'Approve tool use',
      payload: {
        toolName: 'read_file',
        toolCallId: 'call-1',
        toolInput: { path: 'README.md' },
      },
    });
    await expect(transcript).toContainText('Visible at approval boundary.');
    const allowOnce = page.getByRole('button', {
      name: 'Allow once',
      exact: true,
    });
    await expect(allowOnce).toBeVisible();

    await emit(page, 'content.text-delta', {
      itemId: 'answer-1',
      delta: ' Visible at completion.',
    });
    await settleBrowserFrames(page);
    await expect(transcript).not.toContainText('Visible at completion.');
    await emit(page, 'turn.completed', {
      finishReason: 'stop',
      outputText:
        'Visible at tool boundary. Visible at approval boundary. Visible at completion.',
    });
    await expect(transcript).toContainText('Visible at completion.');
    await emit(page, 'request.resolved', {
      requestId: 'approval-1',
      status: 'approved',
    });
    await expect(allowOnce).toBeHidden();
    await expect(
      transcript.locator('p').filter({ hasText: /^Visible at / }),
    ).toHaveText([
      'Visible at tool boundary.',
      'Visible at approval boundary. Visible at completion.',
    ]);

    await emit(page, 'turn.started', {
      turnId: 'turn-buffered-2',
      prompt: 'Switch delivery modes.',
    });
    await emit(page, 'content.text-delta', {
      turnId: 'turn-buffered-2',
      itemId: 'answer-2',
      delta: 'Flushed by disabling.',
    });
    await settleBrowserFrames(page);
    await expect(transcript).not.toContainText('Flushed by disabling.');

    await openAnswerDelivery(page);
    await delivery.selectOption('token');
    await page.goBack();
    await openChatRegion(page);
    await expect(transcript).toContainText('Flushed by disabling.');

    await emit(page, 'content.text-delta', {
      turnId: 'turn-buffered-2',
      itemId: 'answer-2',
      delta: ' Then immediate.',
    });
    await expect(transcript).toContainText(
      'Flushed by disabling. Then immediate.',
    );
    const screenshotPath = testInfo.outputPath('buffered-answer-delivery.png');
    const observationPath = testInfo.outputPath(
      'buffered-answer-delivery.json',
    );
    await page.screenshot({
      path: testInfo.outputPath('buffered-answer-delivery.png'),
      animations: 'disabled',
      fullPage: true,
    });
    await writeFile(
      observationPath,
      `${JSON.stringify(
        {
          preference: 'token',
          observedBoundaries: [
            'tool.started',
            'request.opened',
            'turn.completed',
          ],
          midTurnDisableFlushed: true,
          finalTranscript: 'Flushed by disabling. Then immediate.',
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    const evidenceRoot = join(process.cwd(), '.kontourai', 'chat-563');
    await mkdir(evidenceRoot, { recursive: true });
    await Promise.all([
      copyFile(
        screenshotPath,
        join(evidenceRoot, 'buffered-answer-delivery.png'),
      ),
      copyFile(
        heldMobilePath,
        join(evidenceRoot, 'buffered-answer-held-mobile.png'),
      ),
      copyFile(
        toolMobilePath,
        join(evidenceRoot, 'buffered-answer-tool-boundary-mobile.png'),
      ),
      copyFile(
        observationPath,
        join(evidenceRoot, 'buffered-answer-delivery.json'),
      ),
    ]);
  });
});
