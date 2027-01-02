import { agentId } from '@kontourai/station-contracts/agent-identity';
import type {
  ApprovalAttentionItem,
  AttentionRequestInspection,
} from '@kontourai/station-contracts/attention';
import { eventRequestInstance } from '@kontourai/station-contracts/attention-request-instance';
import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import { actionsFromApprovalDecisions } from '@kontourai/station-contracts/notification';
import type { ConversationOpenResolution } from '@kontourai/station-contracts/orchestration';
import { ORCHESTRATION_STREAM_CAUGHT_UP_EVENT } from '@kontourai/station-contracts/runtime-events';
import { WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-coding-panels';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { expect, type Locator, type Page } from '@playwright/test';
import { monitorBrowserHealth } from './helpers/browser-health';
import { openCodingView } from './helpers/coding-stack';
import { backgroundPaint, contrastRatio } from './helpers/color-contrast';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { assertScreenTheme } from './helpers/gallery-screen-theme';
import {
  CODING_LAYOUT,
  emitMockOrchestrationEvent,
  installMockOrchestrationConversationEventWindow,
  installMockOrchestrationEventWindow,
  installMockOrchestrationSse,
  openChatRegion,
  seedActiveChats,
  seedOrchestrationRoutes,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import {
  FIRST_RENDER_TIMEOUT_MS,
  openChooserFromToggle,
} from './helpers/region-placement';
import { enableChatWorkspacePreview } from './helpers/station-shell-fixtures';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';
import {
  attachTimeline,
  installTranscriptFrameSampler,
  markTimeline,
  trackTimelineRow,
  waitForStableTranscript,
} from './helpers/transcript-frame-sampler';

const isDevConversationRoute = (url: URL) =>
  url.pathname === '/chats/conv-1' && url.searchParams.get('project') === 'dev';

async function openDevConversationInDock(page: Page) {
  await page
    .locator('#chat-workspace-pane')
    .getByRole('button', { name: 'More', exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Open in dock' }).click();
  await expect(page).toHaveURL(
    (url) => url.pathname === '/' && url.searchParams.get('chat') === 'conv-1',
  );
}

/** The open conversation, resolved to the Session the live events name. */
async function serveDevConversation(page: Page) {
  await page.route('**/api/conversations/conv-1/open', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    const data: ConversationOpenResolution = {
      status: 'resolved',
      currentSessionId: 'session-1',
      conversation: {
        id: 'conv-1',
        source: 'runtime',
        title: 'Dev Agent Chat',
        agentSlug: agentId('dev-agent'),
        projectSlug: 'dev',
        createdAt: '2026-04-05T11:59:58.000Z',
        updatedAt: '2026-04-05T11:59:59.000Z',
        messageCount: 2,
        mutable: false,
        answerability: { answerable: true },
      },
      execution: {
        sessionId: 'session-1',
        agentId: agentId('dev-agent'),
        provider: 'codex',
        engineConnectionId: 'codex',
        model: 'claude-sonnet',
      },
      transcript: { available: true, owner: 'runtime', messageCount: 2 },
      canContinue: true,
      callerAccess: { continue: true, startChat: true },
      answerability: { answerable: true },
      recoveryActions: [],
    };
    return route.fulfill({ json: { success: true, data } });
  });
}

/** A permission announced to the chat before its card reaches the transcript. */
async function serveDevApproval(page: Page) {
  const reference = {
    threadId: 'session-1',
    requestId: 'req-1',
    requestEventId: 'open-req-1',
  };
  const openedAt = '2026-04-05T12:00:05.000Z';
  const allowedDecisions = approvalDecisions({ singleCallApproval: true });
  const item: ApprovalAttentionItem = {
    id: 'approval:dev-permission',
    kind: 'approval',
    requestInstanceId: eventRequestInstance(reference.requestEventId),
    title: 'Approve permissions',
    sessionId: reference.threadId,
    conversationId: 'conv-1',
    projectSlug: 'dev',
    openHref: '/chats/conv-1?project=dev',
    createdAt: openedAt,
    updatedAt: openedAt,
    requestReference: reference,
    source: {
      notificationId: 'dev-permission',
      notificationSource: 'approval-inbox',
    },
    allowedDecisions,
    actions: actionsFromApprovalDecisions(allowedDecisions),
  };
  let phase: 'before' | 'open' | 'accepted' = 'before';
  const commands: unknown[] = [];
  // Let the receipt arrive before the refreshed list, as on a slow connection.
  let release!: () => void;
  const refreshAllowed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === '/api/attention',
    async (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      if (phase === 'accepted') await refreshAllowed;
      const items = phase === 'open' ? [item] : [];
      const count = items.length;
      return route.fulfill({
        json: {
          success: true,
          data: { items, pendingCount: count, needsYouCount: count },
        },
      });
    },
  );
  await page.route(
    (url) =>
      url.pathname === '/api/orchestration/sessions/session-1/requests/req-1',
    (route) => {
      const request = route.request();
      if (
        phase === 'before' ||
        request.method() !== 'GET' ||
        new URL(request.url()).searchParams.get('eventId') !==
          reference.requestEventId
      )
        return rejectUnexpectedFixtureRequest(route);
      const data: AttentionRequestInspection =
        phase === 'accepted'
          ? { state: 'resolved', reference, message: 'Already answered.' }
          : {
              state: 'open',
              reference,
              requestType: 'permission',
              provider: 'codex',
              title: item.title,
              openedAt,
              toolName: 'shell_exec',
              decisionBody: 'ls',
              allowedDecisions,
              canRespond: true,
              answerability: { answerable: true },
            };
      return route.fulfill({ json: { success: true, data } });
    },
  );
  await page.route('**/api/orchestration/commands', (route) => {
    const request = route.request();
    if (request.method() !== 'POST')
      return rejectUnexpectedFixtureRequest(route);
    const body = request.postDataJSON();
    commands.push(body);
    if (
      phase !== 'open' ||
      body?.type !== 'respondToRequest' ||
      body.threadId !== reference.threadId ||
      body.requestId !== reference.requestId ||
      body.expectedRequestEventId !== reference.requestEventId ||
      body.decision !== 'accept'
    )
      return rejectUnexpectedFixtureRequest(route);
    phase = 'accepted';
    return route.fulfill({
      json: {
        success: true,
        receipt: {
          commandId: 'accept-req-1',
          commandType: 'respondToRequest',
          status: 'accepted',
          threadId: reference.threadId,
          createdAt: '2026-04-05T12:00:06.000Z',
        },
      },
    });
  });
  return {
    commands,
    release,
    open: () => {
      phase = 'open';
      return emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: {
          eventId: reference.requestEventId,
          provider: 'codex',
          threadId: reference.threadId,
          createdAt: openedAt,
          method: 'request.opened',
          requestId: reference.requestId,
          requestType: 'permission',
          allowedDecisions,
          title: item.title,
          description: 'Needs network access',
          payload: { toolName: 'shell_exec', toolCallId: 'tool-1' },
        },
      });
    },
  };
}

/** The dev conversation open and caught up, with a sender of live events. */
async function openLiveConversation(page: Page) {
  await serveDevConversation(page);
  await enableChatWorkspacePreview(page);
  await page.goto('/projects/dev/layouts/code?chat=conv-1');
  await expect(page).toHaveURL(isDevConversationRoute, {
    timeout: FIRST_RENDER_TIMEOUT_MS,
  });
  await waitForMockOrchestrationSse(page);
  await expect(page.getByText('Ready.', { exact: true })).toBeVisible();
  await emitMockOrchestrationEvent(
    page,
    ORCHESTRATION_STREAM_CAUGHT_UP_EVENT,
    {},
  );
  let sent = 0;
  const emit = (event: Record<string, unknown>) =>
    emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          provider: 'codex',
          threadId: 'session-1',
          createdAt: `2026-04-05T12:00:0${sent++}.000Z`,
          ...event,
        },
      },
      // As the server numbers them: past the two events already stored.
      // A late end re-reads the window, and later text joins it by number.
      { sequence: 2 + sent },
    );
  const say = (turnId: string, delta: string) =>
    emit({
      method: 'content.text-delta',
      turnId,
      itemId: `text-${turnId}`,
      delta,
    });
  return { emit, say };
}

const answerBasisProjection = {
  version: 'surface.basis-projection/v1',
  answer: {
    owner: { authority: '@kontourai/thread' },
    state: 'available',
    observedAt: '2026-04-05T11:59:59.000Z',
    value: {
      ref: {
        authority: '@kontourai/thread',
        schemaVersion: '1.2.0',
        kind: 'assistant-message',
        standing: 'observed',
        threadId: 'session-1',
        messageId: 'message-turn-0',
      },
      fact: 'answer-observed',
      observedAt: '2026-04-05T11:59:59.000Z',
    },
  },
  standing: 'execution-only',
  unresolvedReason: null,
  assessment: {
    owner: { authority: '@kontourai/surface' },
    state: 'not-captured',
    observedAt: '2026-04-05T11:59:59.000Z',
  },
  regions: {
    inputs: [],
    execution: [],
    process: [],
    outcomes: [],
    support: [],
    sources: [],
    live: [],
  },
  relationships: [],
  gaps: [],
};

test.describe('Orchestration Chat Flow', () => {
  test.beforeEach(async ({ page }) => {
    await seedActiveChats(page, [
      {
        sessionId: 'session-1',
        conversationId: 'conv-1',
        agentSlug: 'dev-agent',
        projectSlug: 'dev',
        model: 'claude-sonnet',
        provider: 'codex',
        providerOptions: {
          reasoningEffort: 'high',
          fastMode: false,
        },
        orchestrationSessionStarted: true,
        ephemeralMessages: [],
        inputHistory: [],
      },
    ]);
    await installMockOrchestrationSse(page);
    await seedOrchestrationRoutes(page);
    // `ChatDockBody.tsx:751-770` mounts the transcript list — and with it the
    // streaming shell and every tool row — only once the projected transcript
    // already HAS a message, rendering a "No messages yet" filler otherwise
    // (archive#2467 gated the heavy list on content). A live `turn.started` does not
    // append one: `hooks/orchestration/turnHandlers.ts:51-100` opens the turn
    // and ignores `event.prompt`. So the durable window has to carry one
    // settled prior turn, or every locator below has nothing to resolve
    // against. Registered after `seedOrchestrationRoutes`, so it wins.
    await installMockOrchestrationEventWindow(page, 'codex', {
      'session-1': [
        {
          method: 'turn.started',
          provider: 'codex',
          threadId: 'session-1',
          turnId: 'turn-0',
          createdAt: '2026-04-05T11:59:58.000Z',
          prompt: 'Set up the repo',
        },
        {
          method: 'turn.completed',
          provider: 'codex',
          threadId: 'session-1',
          turnId: 'turn-0',
          createdAt: '2026-04-05T11:59:59.000Z',
          outputText: 'Ready.',
        },
      ],
    });
    await installMockOrchestrationConversationEventWindow(
      page,
      (conversationId) => (conversationId === 'conv-1' ? ['session-1'] : []),
    );
    // Without this the dock reports "Session record missing." — the fixture
    // claims a started session that the live read-model has never heard of —
    // and that alert quotes the last known turn verbatim, which makes
    // transcript text assertions ambiguous.
    await page.route('**/api/orchestration/sessions/read-model', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            {
              threadId: 'session-1',
              provider: 'codex',
              status: 'running',
              lifecycleState: 'running',
              hasActiveTurn: true,
              controlMode: 'station-owned',
              answerability: { answerable: true },
              isLoaded: true,
              isPersisted: true,
              eventCount: 2,
              createdAt: '2026-04-05T11:59:58.000Z',
              updatedAt: '2026-04-05T12:00:00.000Z',
            },
          ],
        }),
      }),
    );
  });

  test('restores direct-answer Basis with the canonical Project id, never its route slug', async ({
    page,
  }) => {
    await page.route(
      '**/api/orchestration/sessions/session-1/turns/turn-0/basis',
      (route) =>
        route.fulfill({
          json: { success: true, data: answerBasisProjection },
        }),
    );
    // J-4.3 retires the built-in Coding view. A declared Project stack still
    // owns a persisted pane host and must restore Basis with the Project ID.
    await page.route('**/api/projects/dev/layouts/code', (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      return route.fulfill({
        json: {
          success: true,
          data: {
            ...CODING_LAYOUT,
            type: 'answer-evidence',
            name: 'Answer evidence',
            presentation: 'stack',
            drillIns: [WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID],
          },
        },
      });
    });
    await page.goto('/projects/dev/layouts/code');
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.keys(window.localStorage).find((key) =>
              key.includes('workspace-pane-host:v2:project:p1:l1'),
            ),
          ),
        { timeout: FIRST_RENDER_TIMEOUT_MS },
      )
      .not.toBeUndefined();
    const persistedKey = await page.evaluate(() =>
      Object.keys(window.localStorage).find((key) =>
        key.includes('workspace-pane-host:v2:project:p1:l1'),
      ),
    );
    expect(persistedKey).toBeTruthy();
    await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      if (!raw) throw new Error('missing Project pane host document');
      const document = JSON.parse(raw);
      const instanceId = 'basis:direct:2:p1|9:session-1|6:turn-0';
      const instance = {
        version: '1.0',
        descriptorId: 'pane:builtin:basis',
        instanceId,
        stateKey: instanceId,
        boundContext: {
          projectId: 'p1',
          sessionId: 'session-1',
          turnId: 'turn-0',
          sourceId: 'builtin:workspace-basis:direct',
        },
      };
      document.instances.push(instance);
      document.activeInstanceId = instanceId;
      const addToFirstTabs = (node: any): boolean => {
        if (node.type === 'tabs') {
          node.instanceIds.push(instanceId);
          node.selectedInstanceId = instanceId;
          return true;
        }
        return addToFirstTabs(node.first) || addToFirstTabs(node.second);
      };
      if (!addToFirstTabs(document.root))
        throw new Error('missing Project pane tab group');
      window.localStorage.setItem(key, JSON.stringify(document));
    }, persistedKey!);
    await page.reload();
    // The restored pane is a drill-in of the declared stack.
    await openCodingView(page, /Basis/);
    await expect(page.locator('.station-basis-pane')).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Basis' })).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.values(window.localStorage).find((value) =>
            value.includes('pane:builtin:basis'),
          ),
        ),
      )
      .toContain('"projectId":"p1"');
    expect(
      await page.evaluate(() =>
        Object.values(window.localStorage).some(
          (value) =>
            value.includes('pane:builtin:basis') &&
            value.includes('"projectId":"dev"'),
        ),
      ),
    ).toBe(false);
  });

  test('renders transcript, tool activity, and approval UI from canonical events', async ({
    page,
  }, testInfo) => {
    const browserHealth = await monitorBrowserHealth(page);
    const approval = await serveDevApproval(page);
    await page.route('**/api/system/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configured: [
              {
                id: 'codex',
                type: 'codex',
                enabled: true,
                capabilities: ['llm'],
              },
            ],
            detected: { ollama: false, bedrock: false },
          },
          capabilities: {
            chat: {
              ready: true,
              source: 'codex',
            },
          },
        }),
      });
    });

    await serveDevConversation(page);

    // J-4.3 keeps the saved Coding link through the standalone Chats route.
    await enableChatWorkspacePreview(page);
    await page.goto('/projects/dev/layouts/code?chat=conv-1');
    await expect(page).toHaveURL(isDevConversationRoute, {
      timeout: FIRST_RENDER_TIMEOUT_MS,
    });
    await page.reload();
    await expect(page.locator('#chat-workspace-pane')).toBeVisible();
    await expect(page.locator('#chat-dock')).toHaveCount(0);
    await waitForMockOrchestrationSse(page);
    await expect(page.getByText('Ready.', { exact: true })).toBeVisible();

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:00.000Z',
        method: 'session.started',
        sessionId: 'session-1',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:01.000Z',
        method: 'session.configured',
        sessionId: 'session-1',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:02.000Z',
        method: 'turn.started',
        turnId: 'turn-1',
        prompt: 'Inspect the repo',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:03.000Z',
        method: 'tool.started',
        turnId: 'turn-1',
        itemId: 'tool-1',
        toolCallId: 'tool-1',
        toolName: 'shell_exec',
        arguments: { command: 'ls', cwd: '/tmp/test' },
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:04.000Z',
        method: 'tool.progress',
        turnId: 'turn-1',
        itemId: 'tool-1',
        toolCallId: 'tool-1',
        message: 'listing files',
      },
    });
    // Negative control: if the transcript list still fails to mount, this says
    // so here rather than leaving the tool assertions to report a missing
    // element with no explanation.
    await expect(page.locator('.streaming-message')).toHaveCount(1);
    await expect(page.locator('.tool-call__progress')).toHaveText(
      'listing files',
    );
    // The active tool owns its progress; a second working/progress footer
    // would duplicate it and consume space in the compact transcript.
    await expect(page.locator('.streaming-activity')).toHaveCount(0);
    await expect(page.locator('.tool-call__label--active')).toHaveCount(1);
    await expect(
      page.getByRole('button', { name: 'Running ls' }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#chat-workspace-pane')).toBeVisible();
    await expect(page.locator('#chat-dock')).toHaveCount(0);
    // The server finishes replay before delivering new live requests.
    await emitMockOrchestrationEvent(
      page,
      ORCHESTRATION_STREAM_CAUGHT_UP_EVENT,
      {},
    );
    // The unsequenced announcement reaches the pill before the projected
    // transcript has a card. Review must find this opening in the Inbox.
    await approval.open();
    const review = page.getByRole('button', {
      name: 'Needs approval · Review',
      exact: true,
    });
    await expect(review).toBeVisible();
    await expect(page.locator('.notification-container')).toHaveCount(0);
    // The pill floats in with a scale transform; measure the settled box.
    await review.evaluate((pill) =>
      Promise.all(pill.getAnimations().map((animation) => animation.finished)),
    );
    const reviewBox = await review.boundingBox();
    expect(reviewBox).not.toBeNull();
    expect(reviewBox!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(reviewBox!.x).toBeGreaterThanOrEqual(0);
    expect(reviewBox!.x + reviewBox!.width).toBeLessThanOrEqual(390);

    await review.click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === '/inbox' &&
        url.searchParams.get('thread') === 'session-1' &&
        url.searchParams.get('request') === 'req-1',
    );
    const needs = page.getByRole('region', { name: /^Needs you/ });
    await expect(needs).toHaveAccessibleName('Needs you 1');
    const row = needs.getByTestId('attention-item');
    await expect(row).toBeFocused();
    await expect(row.getByText('ls', { exact: true })).toBeVisible();
    const allow = row.getByRole('button', { name: 'Allow once', exact: true });
    await expect(allow).toBeVisible();
    const allowBox = await allow.boundingBox();
    expect(allowBox).not.toBeNull();
    expect(allowBox!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    expect(approval.commands).toHaveLength(0);
    try {
      await allow.click();
      await expect(row.getByText('Allowed once.')).toBeVisible();
      await expect(allow).toHaveCount(0);
      expect(approval.commands).toEqual([
        expect.objectContaining({
          type: 'respondToRequest',
          threadId: 'session-1',
          requestId: 'req-1',
          expectedRequestEventId: 'open-req-1',
          decision: 'accept',
        }),
      ]);
    } finally {
      approval.release();
    }
    await expect(needs).toHaveAccessibleName('Needs you');
    await expect(
      needs.getByRole('button', { name: /^(Allow once|Deny)$/ }),
    ).toHaveCount(0);
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:06.000Z',
        method: 'request.resolved',
        requestId: 'req-1',
        status: 'approved',
      },
    });
    await expect(
      page.getByRole('dialog', { name: 'Needs approval' }),
    ).toBeHidden();

    // The Inbox answers in place. Back returns to the same standalone chat.
    await page.goBack();
    await expect(page).toHaveURL(isDevConversationRoute);
    await expect(page.locator('#chat-workspace-pane')).toBeVisible();
    await expect(page.getByText('Ready.', { exact: true })).toBeVisible();
    await expect(review).toHaveCount(0);
    await expect(page.locator('#chat-dock')).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => document.activeElement !== document.body))
      .toBe(true);
    await page.keyboard.press('Tab');
    await expect(page.locator('#chat-workspace-pane :focus')).toHaveCount(1);
    await testInfo.attach('approval-focus', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    await page.setViewportSize({ width: 1280, height: 720 });
    await openDevConversationInDock(page);
    await expect(page.locator('#chat-dock')).toBeVisible();
    await expect(page.locator('#chat-workspace-pane')).toHaveCount(0);

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:07.000Z',
        method: 'tool.completed',
        turnId: 'turn-1',
        itemId: 'tool-1',
        toolCallId: 'tool-1',
        toolName: 'shell_exec',
        status: 'success',
        output: {
          output: 'file-a',
          exitCode: 0,
        },
      },
    });
    // Completion clears the tool's animation and collapsed progress
    // line — a settled row repeating its last progress message would read as
    // ongoing activity (archive#2652 redesign). The final message is
    // retained in the row's expanded detail, asserted after the turn
    // settles below.
    await expect(page.locator('.tool-call__label--active')).toHaveCount(0);
    await expect(page.locator('.tool-call__progress')).toBeHidden();
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:08.000Z',
        method: 'content.text-delta',
        turnId: 'turn-1',
        itemId: 'msg-1',
        delta: 'Repo looks healthy.',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:09.000Z',
        method: 'turn.completed',
        turnId: 'turn-1',
        finishReason: 'stop',
        outputText: 'Repo looks healthy.',
      },
    });

    await expect(
      page
        .getByRole('log', { name: 'Conversation transcript' })
        .getByText('Repo looks healthy.'),
    ).toBeVisible();
    // Reload the completed mock event window before expanding the history
    // row. The live row can be replaced while catch-up is still in progress.
    await page.reload();
    await openChatRegion(page);
    await expect(
      page
        .getByRole('log', { name: 'Conversation transcript' })
        .getByText('Repo looks healthy.'),
    ).toBeVisible();

    // archive#2652 redesign: the settled activity is a quiet inline row (no
    // "Show N work activities" gate) labelled by its command. Expanding it
    // reveals the exact tool name and the final progress message as the
    // historical record.
    const activityRow = page.getByRole('button', { name: 'Ran ls' });
    await expect(activityRow).toBeVisible();
    await activityRow.click();
    await expect(page.getByText('shell_exec')).toBeVisible();
    await expect(page.locator('.tool-call__last-progress')).toHaveText(
      'listing files',
    );
    await expect(
      page.getByText('Awaiting tool approval (1)'),
    ).not.toBeVisible();
    await expect(review).toHaveCount(0);
    expect(approval.commands).toHaveLength(1);
    browserHealth.assertHealthy();
  });

  /**
   * #2917, in a real browser: jsdom has no layout, so only Chromium can say
   * whether the inline approval card keeps its label and glyphs clear of its
   * buttons. The card here is the pending-approvals strip's ToolCallDisplay —
   * an open request no transcript row answers — driven through the real
   * answer path into each state the issue names: pending, refused ("was not
   * delivered"), and "no longer open" (buttons disabled).
   */
  for (const late of [
    { name: 'completion', event: { method: 'turn.completed' } },
    {
      name: 'failure',
      event: {
        method: 'runtime.error',
        severity: 'error',
        message: 'The first engine call broke',
      },
    },
  ]) {
    test(`an earlier turn's late ${late.name} leaves the streaming answer whole, live and after a reload`, async ({
      page,
    }, testInfo) => {
      const { emit, say } = await openLiveConversation(page);
      const capture = (stage: string) =>
        page.screenshot({
          path: testInfo.outputPath(`late-${late.name}-${stage}.png`),
        });
      const answer = page.getByText('Second answer, still whole.', {
        exact: true,
      });
      const failure = page.getByText(
        'Another turn failed: The first engine call broke',
      );
      const failures = late.name === 'failure' ? 1 : 0;

      await emit({ method: 'turn.started', turnId: 'a', prompt: 'First ask' });
      await say('a', 'First answer.');
      await emit({ method: 'turn.started', turnId: 'b', prompt: 'Second ask' });
      await say('b', 'Second answer, ');
      await expect(page.getByText('Second answer,')).toBeVisible();
      await emit({ turnId: 'a', ...late.event });
      await say('b', 'still whole.');

      await expect(answer).toHaveCount(1);
      // The later turn is still the one running.
      await expect(
        page.getByRole('button', { name: 'Stop the current turn' }),
      ).toBeVisible();
      const workingChat = page
        .getByRole('complementary', { name: 'Chats' })
        .getByRole('region', { name: /^Working\b/ })
        .getByRole('button', { name: /\bDev Agent Chat\b/ })
        .and(page.locator('[aria-current="true"]'));
      await expect(workingChat).toBeVisible();
      await expect(workingChat).toHaveAccessibleName(/\bDev Working\b/);
      await expect(failure).toHaveCount(failures);
      // No card that could be read as this answer's own failure.
      await expect(
        page.getByText('Station couldn’t complete this'),
      ).toHaveCount(0);
      await capture('live');

      await emit({
        method: 'turn.completed',
        turnId: 'b',
        outputText: 'Second answer, still whole.',
      });
      // B's settled row carries its actions; an open one has none.
      await expect(
        page
          .getByRole('article')
          .filter({ has: answer })
          .getByRole('button', { name: 'Copy answer' }),
      ).toHaveCount(1);
      await expect(answer).toHaveCount(1);
      await expect(failure).toHaveCount(failures);
      await capture('ended');

      await page.reload();
      await expect(page).toHaveURL(isDevConversationRoute);
      await waitForMockOrchestrationSse(page);
      await expect(answer).toHaveCount(1);
      await expect(answer).toBeVisible();
      await expect(
        page.getByText('First answer.', { exact: true }),
      ).toHaveCount(1);
      await expect(failure).toHaveCount(failures);
      await capture('reloaded');
    });
  }

  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      test.describe(`Stop at ${width}px in ${theme}`, () => {
        test.use({
          viewport: { width, height: width === 390 ? 844 : 900 },
          hasTouch: width === 390,
          colorScheme: theme,
        });

        test('keeps the reply and composer still until the stopped answer ends', async ({
          page,
        }, testInfo) => {
          await installTranscriptFrameSampler(page);
          await page.clock.setFixedTime(new Date('2026-04-05T12:00:06.000Z'));
          const { emit, say } = await openLiveConversation(page);
          const turnId = 'stock';
          let release!: () => void;
          const receipt = new Promise<void>((resolve) => {
            release = resolve;
          });
          await page.route('**/api/orchestration/commands', async (route) => {
            const command = route.request().postDataJSON();
            if (
              command.type !== 'interruptTurn' ||
              command.threadId !== 'session-1'
            )
              return rejectUnexpectedFixtureRequest(route);
            await receipt;
            return route.fulfill({
              json: {
                success: true,
                data: { outcome: 'cooperative', threadId: 'session-1', turnId },
              },
            });
          });

          // The end must actually scroll on both screens or a jump can go unnoticed.
          await emit({
            method: 'turn.started',
            turnId: 'earlier',
            prompt: 'Show the daily counts.',
          });
          await emit({
            method: 'turn.completed',
            turnId: 'earlier',
            outputText: Array.from(
              { length: 36 },
              (_, i) => `Day ${i + 1} had ${20 + i} orders.`,
            ).join('\n\n'),
          });
          await emit({
            method: 'turn.started',
            turnId,
            prompt: 'How much flour do we have left?',
          });
          await say(turnId, 'Counting stock…');
          const log = page.getByRole('log', {
            name: 'Conversation transcript',
          });
          const row = log
            .locator('.chat-message-anchor')
            .filter({ hasText: 'Counting stock…' });
          await expect(row).toBeInViewport();
          const key = await row.getAttribute('data-chat-message-key');
          if (!key) throw new Error('The live reply has no transcript key');
          await trackTimelineRow(page, key);
          await waitForStableTranscript(page);
          expect(
            await log.evaluate((element) => element.scrollTop),
          ).toBeGreaterThan(0);
          await assertScreenTheme(page, 'stop', theme);
          const capture = (stage: string) =>
            page.screenshot({
              path: testInfo.outputPath(`stop-${width}-${theme}-${stage}.png`),
            });
          await markTimeline(page, 'before-stop');
          await capture('working');
          const status = page.locator('[data-chat-status-pill]');
          try {
            await page
              .getByRole('button', { name: 'Stop the current turn' })
              .click();
            await expect(status).toHaveText('Stopping…');
            await capture('stopping');
          } finally {
            release();
          }
          await waitForStableTranscript(page);
          await expect(status).toHaveText('Stopping…');
          await expect(log.getByText(/^Stopped\./)).toHaveCount(0);
          await expect(
            row.getByRole('button', { name: 'Copy answer' }),
          ).toHaveCount(0);
          await emit({ method: 'turn.aborted', turnId, reason: 'interrupted' });
          await expect(
            row.getByText('Canceled', { exact: true }),
          ).toBeVisible();
          // Desktop hides action buttons until hover. The outcome must stay.
          await page.mouse.move(0, 0);
          const outcome = row
            .getByRole('group', { name: 'Message actions' })
            .getByText('Canceled', { exact: true });
          await expect(outcome).toHaveCSS('opacity', '1');
          const reply = row.getByText('Counting stock…', { exact: true });
          expect((await outcome.boundingBox())!.x).toBeCloseTo(
            (await reply.boundingBox())!.x,
            0,
          );
          await expect(status).toHaveCount(0);
          await expect(
            row.getByRole('button', { name: 'Copy answer' }),
          ).toBeInViewport();
          await waitForStableTranscript(page);
          await capture('canceled');
          const timeline = await attachTimeline(page, testInfo, 'stop');
          const start = timeline.marks.find(
            (mark) => mark.label === 'before-stop',
          )!.t;
          const frames = timeline.frames.filter((frame) => frame.t >= start);
          expect(frames.length).toBeGreaterThan(20);
          expect(frames.every((frame) => frame.tracked && frame.composer)).toBe(
            true,
          );
          for (const positions of [
            frames.map(
              (frame) =>
                frame.logBottom - frame.clientHeight + frame.tracked!.offset,
            ),
            frames.map((frame) => frame.composer!.top),
          ])
            expect(
              Math.max(...positions) - Math.min(...positions),
            ).toBeLessThanOrEqual(1);
        });
      });
    }
  }

  test('a reply that is cut off is explained once, live and after a reload', async ({
    page,
  }, testInfo) => {
    const { emit, say } = await openLiveConversation(page);
    const explanation = page.getByText(
      'The response ended early. Check the work before continuing.',
    );
    await emit({ method: 'turn.started', turnId: 'a', prompt: 'First ask' });
    await say('a', 'Half an answer');
    await expect(page.getByText('Half an answer')).toBeVisible();
    await emit({
      method: 'turn.aborted',
      turnId: 'a',
      reason: 'stream_ended_without_finish',
    });
    await expect(explanation).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Stop the current turn' }),
    ).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath('late-cutoff-live.png'),
    });
    await expect(explanation).toHaveCount(1);

    await page.reload();
    await waitForMockOrchestrationSse(page);
    await expect(page.getByText('Half an answer')).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('late-cutoff-reloaded.png'),
    });
    await expect(explanation).toHaveCount(1);
    await expect(page.getByText('stream_ended_without_finish')).toHaveCount(0);
  });

  test('keeps the approval card label visible and its glyphs clear of its controls at 360px and 720px (decisions in the #3331 request sheet) and in a narrow desktop dock, with legible buttons in both themes (#2917)', async ({
    page,
  }, testInfo) => {
    const browserHealth = await monitorBrowserHealth(page);
    let answer: 'refuse' | 'unconfirmed' | 'settled' = 'refuse';
    let requestId = 'req-2917';
    let requestEventId = 'evt-req-2917';
    await page.route('**/api/system/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configured: [
              {
                id: 'codex',
                type: 'codex',
                enabled: true,
                capabilities: ['llm'],
              },
            ],
            detected: { ollama: false, bedrock: false },
          },
          capabilities: {
            chat: {
              ready: true,
              source: 'codex',
            },
          },
        }),
      });
    });
    await page.route('**/api/orchestration/commands', async (route) => {
      if (answer === 'unconfirmed') {
        await route.fulfill({
          status: 408,
          contentType: 'application/json',
          body: JSON.stringify({
            error:
              'Request to https://remote.example.ts.net/api/orchestration/commands timed out after 15000ms',
          }),
        });
        return;
      }
      await route.fulfill({
        status: 409,
        headers: { [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE },
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: 'The engine connection closed before the answer landed.',
        }),
      });
    });
    await page.route(
      /\/api\/orchestration\/sessions\/session-1\/requests\/req-2917(?:-desktop)?(?:\?|$)/,
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            answer === 'settled'
              ? {
                  success: true,
                  data: {
                    state: 'resolved',
                    reference: {
                      threadId: 'session-1',
                      requestId,
                      requestEventId,
                    },
                    message: 'Answered elsewhere.',
                  },
                }
              : answer === 'unconfirmed'
                ? {
                    success: true,
                    data: {
                      state: 'unavailable',
                      reference: {
                        threadId: 'session-1',
                        requestId,
                        requestEventId,
                      },
                      message: 'Station is unavailable.',
                    },
                  }
                : { success: false },
          ),
        });
      },
    );

    // History, not a live emit: the strip reads the durable event window,
    // which is what a reload with a request still open presents.
    await installMockOrchestrationEventWindow(page, 'codex', {
      'session-1': [
        {
          method: 'turn.started',
          provider: 'codex',
          threadId: 'session-1',
          turnId: 'turn-0',
          createdAt: '2026-04-05T11:59:58.000Z',
          prompt: 'Set up the repo',
        },
        {
          method: 'turn.completed',
          provider: 'codex',
          threadId: 'session-1',
          turnId: 'turn-0',
          createdAt: '2026-04-05T11:59:59.000Z',
          outputText: 'Ready.',
        },
        {
          method: 'request.opened',
          provider: 'codex',
          threadId: 'session-1',
          createdAt: '2026-04-05T12:00:05.000Z',
          eventId: requestEventId,
          requestId,
          requestType: 'permission',
          allowedDecisions: approvalDecisions({
            sessionGrantLabel: 'Allow for this session',
          }),
          title: 'Approve command',
          payload: {
            toolName: 'shell_exec',
            toolInput: {
              command:
                'npm run test:focused -- src-ui/src/components/chat/ToolCallDisplay.tsx --reporter=verbose',
            },
          },
        },
      ],
    });
    // J-4.3 sends the saved Coding link to the Project dock when the preview
    // is off. This journey exercises that placement's phone request sheet.
    await page.goto('/projects/dev/layouts/code?chat=conv-1');
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === '/projects/dev' &&
        url.searchParams.get('chat') === 'conv-1' &&
        url.searchParams.get('dock') === 'open',
      { timeout: FIRST_RENDER_TIMEOUT_MS },
    );
    await page.reload();
    await expect(page.locator('#chat-dock')).toBeVisible();
    await expect(page.locator('#chat-workspace-pane')).toHaveCount(0);
    await waitForMockOrchestrationSse(page);
    await expect(page.getByText('Ready.', { exact: true })).toBeVisible();
    await page.addStyleTag({
      content:
        '*, *::before, *::after { transition: none !important; animation: none !important; }',
    });
    const card = page
      .getByRole('region', { name: 'Approvals waiting on you' })
      .locator('.tool-call');
    const allowOnce = card.getByRole('button', {
      name: 'Allow once',
      exact: true,
    });
    await expect(allowOnce).toBeVisible();

    // On a phone width (#3331) the row carries one Answer control and the
    // decisions move into the shared request sheet; the desktop row keeps
    // Deny, Allow once and the session-grant overflow trigger inline.
    const expectClearLayout = async (
      context: string,
      controls = '.tool-call__actions .action-row button',
      controlCount = 3,
    ) => {
      const label = await card.locator('.tool-call__label').boundingBox();
      expect(label, `${context}: label box`).not.toBeNull();
      // Collapsed to 0px on main at 360px (every state) and at 720px once
      // the refused sentence showed.
      expect(label!.width, `${context}: label width`).toBeGreaterThan(40);
      // The line keeps at least its 10rem (160px) basis, or the whole row
      // when the row is narrower: sharing a row with the actions must never
      // squeeze it below that (squeezed, the label read as one letter).
      const row = await card.locator('.tool-call__row').boundingBox();
      const line = await card.locator('.tool-call__line').boundingBox();
      expect(line!.width, `${context}: line width`).toBeGreaterThanOrEqual(
        Math.min(160, row!.width) - 1,
      );
      const buttons = await card.locator(controls).evaluateAll((nodes) =>
        nodes.map((node) => {
          const r = node.getBoundingClientRect();
          return {
            text: node.textContent,
            x: r.x,
            y: r.y,
            w: r.width,
            h: r.height,
          };
        }),
      );
      expect(buttons, context).toHaveLength(controlCount);
      const glyphs = await card
        .locator('.tool-call__glyph, .tool-call__awaiting, .tool-call__chevron')
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const r = node.getBoundingClientRect();
            return {
              name: node.className,
              x: r.x,
              y: r.y,
              w: r.width,
              h: r.height,
            };
          }),
        );
      expect(
        glyphs.length,
        `${context}: glyphs rendered`,
      ).toBeGreaterThanOrEqual(2);
      const overlaps = glyphs.flatMap((glyph) =>
        buttons
          .filter(
            (button) =>
              glyph.x < button.x + button.w &&
              button.x < glyph.x + glyph.w &&
              glyph.y < button.y + button.h &&
              button.y < glyph.y + glyph.h,
          )
          .map((button) => `${glyph.name} over ${button.text}`),
      );
      expect(overlaps, `${context}: glyph/button overlap`).toEqual([]);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        `${context}: no horizontal overflow`,
      ).toBe(true);
    };

    const expectLegibleButtons = async (
      context: string,
      buttons: Locator = card.locator(
        '.tool-call__actions .action-row > button:not([aria-haspopup="menu"])',
      ),
      controlCount = 2,
    ) => {
      await expect(
        buttons,
        `${context}: expected controls rendered`,
      ).toHaveCount(controlCount);
      const measure = async (button: Locator, label: string) => {
        // contrastRatio does not model element opacity, which is how the
        // disabled and hover states used to fade the text under 4.5:1. Pin
        // it separately so the ratio below is the painted one.
        expect(
          await button.evaluate((node) => getComputedStyle(node).opacity),
          `${label}: opacity`,
        ).toBe('1');
        // Inactive controls are exempt from 4.5:1, but the disabled state
        // must stay legible (3:1) and read as inactive: it paints no fill.
        const disabled = await button.isDisabled();
        expect(
          await contrastRatio(button),
          `${label}: contrast`,
        ).toBeGreaterThanOrEqual(disabled ? 3 : 4.5);
        if (disabled)
          expect(
            (await backgroundPaint(button)).alpha,
            `${label}: disabled fill`,
          ).toBe(0);
      };
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((value) => {
          document.documentElement.setAttribute('data-theme', value);
        }, theme);
        for (const button of await buttons.all()) {
          const label = `${context} ${theme} ${await button.textContent()}`;
          await page.mouse.move(0, 0);
          await measure(button, label);
          if (await button.isEnabled()) {
            await button.hover();
            await measure(button, `${label} (hover)`);
          }
        }
      }
      await page.mouse.move(0, 0);
    };

    await page.setViewportSize({ width: 360, height: 800 });
    await expect(page.locator('#chat-dock')).toBeVisible();
    const sheet = page.getByRole('dialog', { name: 'Needs approval' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Close and answer later' }).click();
    await expect(sheet).toBeHidden();
    const answerControl = card.getByRole('button', {
      name: 'Answer',
      exact: true,
    });
    await expect(answerControl).toBeVisible();
    await expect(allowOnce).toHaveCount(0);
    await expectClearLayout('pending 360', '.request-sheet-trigger', 1);
    await expectLegibleButtons('pending row', answerControl, 1);

    await answerControl.click();
    const sheetActions = sheet.getByRole('button', {
      name: /^(Allow once|Deny)$/,
    });
    await expect(sheetActions).toHaveCount(2);
    const sheetAllow = sheet.getByRole('button', {
      name: 'Allow once',
      exact: true,
    });
    await expect(sheetAllow).toBeVisible();
    await expectLegibleButtons('pending sheet', sheetActions);

    await sheetAllow.click();
    await expect(sheet.getByRole('alert')).toContainText(
      'Your decision was not delivered',
    );
    await expectClearLayout('refused 360', '.request-sheet-trigger', 1);
    await expectLegibleButtons('refused sheet', sheetActions);
    await page.setViewportSize({ width: 720, height: 800 });
    // 720px is still a phone-class width (max-width 768px): the sheet stays
    // open over the row, and the row keeps its label beside Answer.
    await expect(sheet).toBeVisible();
    await expectClearLayout('refused 720', '.request-sheet-trigger', 1);

    answer = 'settled';
    await page.setViewportSize({ width: 360, height: 800 });
    await sheetAllow.click();
    // Station says the request is settled: this view missed its resolution.
    // It leaves the sheet (here its only request, so the sheet closes) rather
    // than staying on screen as the request to answer, and the view catches
    // its history up.
    await expect(sheet).toBeHidden();
    await expectClearLayout('settled 360', '.request-sheet-trigger', 1);

    // A desktop viewport (above the 768px breakpoint, so the shared mobile
    // `[class*="__actions"]` wrap rule does not apply) with the card in the
    // real narrow right dock. The actions must wrap inside the card rather
    // than overflow it with buttons squeezed into vertical letters.
    await emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          method: 'request.resolved',
          provider: 'codex',
          threadId: 'session-1',
          createdAt: '2026-04-05T12:00:05.500Z',
          eventId: 'evt-resolved-2917',
          requestId,
          status: 'approved',
        },
      },
      { sequence: 4 },
    );
    answer = 'refuse';
    requestId = 'req-2917-desktop';
    requestEventId = 'evt-req-2917-desktop';
    await emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          method: 'request.opened',
          provider: 'codex',
          threadId: 'session-1',
          createdAt: '2026-04-05T12:00:06.000Z',
          eventId: requestEventId,
          requestId,
          requestType: 'permission',
          allowedDecisions: approvalDecisions({
            sessionGrantLabel: 'Allow for this session',
          }),
          title: 'Approve command',
          payload: {
            toolName: 'shell_exec',
            toolInput: {
              command:
                'npm run test:focused -- src-ui/src/components/chat/ToolCallDisplay.tsx --reporter=verbose',
            },
          },
        },
      },
      { sequence: 5 },
    );
    await page.setViewportSize({ width: 1280, height: 800 });
    const rightChooser = await openChooserFromToggle(page, 'Right');
    await rightChooser.getByRole('menuitem', { name: /^Chat( |$)/ }).click();
    await expect(rightChooser).toBeHidden();
    await testInfo.attach('region-controls', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await expect(page.locator('.chat-dock')).toHaveClass(/chat-dock--right/);
    await page.addStyleTag({
      content:
        '*, *::before, *::after { transition: none !important; animation: none !important; }',
    });
    await expect(allowOnce).toBeEnabled();
    const dockWidth = (await page.locator('.chat-dock').boundingBox())!.width;
    expect(dockWidth, 'right dock is a narrow column').toBeLessThanOrEqual(480);
    const expectActionsContained = async (context: string) => {
      const cardBox = (await card.boundingBox())!;
      const actionsBox = (await card
        .locator('.tool-call__actions')
        .boundingBox())!;
      expect(
        actionsBox.x + actionsBox.width,
        `${context}: actions inside the card`,
      ).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5);
      // Deny and Allow once; the session choices sit in the overflow menu.
      const decisionButtons = card.locator(
        '.tool-call__actions .action-row > button:not([aria-haspopup="menu"])',
      );
      await expect(decisionButtons).toHaveCount(2);
      const lineCounts = await decisionButtons.evaluateAll((nodes) =>
        nodes.map((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return new Set(
            [...range.getClientRects()].map((rect) => Math.round(rect.top)),
          ).size;
        }),
      );
      expect(lineCounts, `${context}: button labels on one line`).toEqual([
        1, 1,
      ]);
    };
    await expectClearLayout('desktop right dock pending');
    await expectActionsContained('desktop right dock pending');
    await allowOnce.click();
    await expect(card.getByRole('alert')).toContainText(
      'Your decision was not delivered',
    );
    await expectClearLayout('desktop right dock refused');
    await expectActionsContained('desktop right dock refused');

    const desktopEnabledWidths = await card
      .locator('.tool-call__actions .action-row button')
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().width),
      );
    answer = 'unconfirmed';
    await allowOnce.click();
    await expect(card.getByRole('alert')).toContainText(
      'Delivery is not confirmed',
    );
    await expect(allowOnce).toBeDisabled();
    const actionsBox = await card.locator('.tool-call__actions').boundingBox();
    const detailsBox = await card.locator('.tool-call__details').boundingBox();
    expect(
      actionsBox!.y,
      'decisions follow the command preview',
    ).toBeGreaterThanOrEqual(detailsBox!.y + detailsBox!.height);
    await expectClearLayout('desktop uncertain delivery');
    const checkStatus = card.getByRole('button', { name: 'Check status' });
    const [unavailableStatus] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname ===
            `/api/orchestration/sessions/session-1/requests/${requestId}`,
      ),
      checkStatus.click(),
    ]);
    expect(await unavailableStatus.json()).toMatchObject({
      data: { state: 'unavailable' },
    });
    await expect(card.getByRole('alert')).toContainText(
      'Delivery is not confirmed.',
    );
    await expect(card.getByRole('alert')).toContainText(
      'Check this request before trying again.',
    );
    await expect(allowOnce).toBeDisabled();
    await expect(checkStatus).toBeEnabled();
    answer = 'settled';
    await checkStatus.click();
    await expect(card.getByRole('status')).toHaveText('Already answered.');
    await expectClearLayout('desktop inspected decision');

    // The disabled "no longer open" state of the inline buttons. Only a
    // desktop renders them since #3331 (a phone answers in the request
    // sheet), so this is where their disabled styling is pinned. The 720px
    // label-row check this test once made has no subject any more: 720px is
    // under the 768px phone query, where the row carries only Answer.
    answer = 'settled';
    await expect(card.getByRole('status')).toHaveText('Already answered.');
    await expect(allowOnce).toBeDisabled();
    // Disabling restyles the buttons without resizing them: a border that
    // appears only when disabled shifted every button by 2px on click.
    const desktopDisabledWidths = await card
      .locator('.tool-call__actions .action-row button')
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().width),
      );
    expect(desktopDisabledWidths).toHaveLength(3);
    desktopDisabledWidths.forEach((width, index) => {
      expect(
        Math.abs(width - desktopEnabledWidths[index]),
        `desktop button ${index} width change on disable`,
      ).toBeLessThan(0.5);
    });
    await expectClearLayout('desktop right dock no longer open');
    await expectLegibleButtons('desktop right dock no longer open');
    browserHealth.assertHealthy();
  });

  /**
   * #3382: right-to-left letters in a pending command must not move the
   * text around them. Measured in Chromium's own layout: each character's
   * box, read left to right line by line, must equal the logical text with
   * only the right-to-left run itself reversed. Isolating a whole word moved
   * its Latin part too (`echo שלום;rm` read as "echo rm;…").
   */
  test('a pending command with right-to-left letters keeps its visual order in the label and the details (#3382)', async ({
    page,
  }) => {
    const hebrew = String.fromCodePoint(0x5e9, 0x5dc, 0x5d5, 0x5dd);
    const reversed = [...hebrew].reverse().join('');
    const lineOne = `echo ${hebrew};rm -rf /tmp/x`;
    const lineTwo = `cat ${hebrew}/../../etc/passwd`;
    // Two runs separated only by a space: unisolated, they swap places.
    const world = String.fromCodePoint(0x5e2, 0x5d5, 0x5dc, 0x5dd);
    const worldReversed = [...world].reverse().join('');
    const lineThree = `cp ${hebrew} ${world} x != y`;
    await installMockOrchestrationEventWindow(page, 'codex', {
      'session-1': [
        {
          method: 'turn.started',
          provider: 'codex',
          threadId: 'session-1',
          turnId: 'turn-0',
          createdAt: '2026-04-05T11:59:58.000Z',
          prompt: 'Set up the repo',
        },
        {
          method: 'turn.completed',
          provider: 'codex',
          threadId: 'session-1',
          turnId: 'turn-0',
          createdAt: '2026-04-05T11:59:59.000Z',
          outputText: 'Ready.',
        },
        {
          method: 'request.opened',
          provider: 'codex',
          threadId: 'session-1',
          createdAt: '2026-04-05T12:00:05.000Z',
          eventId: 'evt-req-rtl',
          requestId: 'req-rtl',
          requestType: 'approval',
          allowedDecisions: approvalDecisions({ singleCallApproval: true }),
          title: 'Approve command',
          payload: {
            toolName: 'Bash',
            toolInput: { command: `${lineOne}\n${lineTwo}\n${lineThree}` },
          },
        },
      ],
    });
    await page.route('**/api/system/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configured: [
              {
                id: 'codex',
                type: 'codex',
                enabled: true,
                capabilities: ['llm'],
              },
            ],
            detected: { ollama: false, bedrock: false },
          },
          capabilities: { chat: { ready: true, source: 'codex' } },
        }),
      });
    });
    await page.goto('/projects/dev/layouts/code?chat=conv-1');
    await page.evaluate(() => {
      sessionStorage.setItem(
        'activeChats',
        JSON.stringify([
          {
            sessionId: 'session-1',
            conversationId: 'conv-1',
            agentSlug: 'dev-agent',
            model: 'claude-sonnet',
            provider: 'codex',
            providerOptions: { reasoningEffort: 'high', fastMode: false },
            orchestrationSessionStarted: true,
            ephemeralMessages: [],
            inputHistory: [],
          },
        ]),
      );
    });
    await page.reload();
    await openChatRegion(page);
    await waitForMockOrchestrationSse(page);
    await expect(page.getByText('Ready.', { exact: true })).toBeVisible();
    const card = page
      .getByRole('region', { name: 'Approvals waiting on you' })
      .locator('.tool-call');
    const block = card.locator('.tool-call__code--command');
    // Multi-line, so the details are open beside Allow and Deny.
    await expect(block).toBeVisible();

    /** The element's characters as laid out: left to right, line by line. */
    const visualText = (locator: Locator) =>
      locator.evaluate((element) => {
        const boxes: Array<{ top: number; left: number; char: string }> = [];
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? '';
          for (let index = 0; index < text.length; index += 1) {
            if (text[index] === '\n') continue;
            const range = document.createRange();
            range.setStart(node, index);
            range.setEnd(node, index + 1);
            const rect = range.getBoundingClientRect();
            boxes.push({
              top: Math.round(rect.top),
              left: rect.left,
              char: text[index]!,
            });
          }
        }
        const lines = new Map<number, typeof boxes>();
        for (const box of boxes) {
          const line = [...lines.keys()].find(
            (top) => Math.abs(top - box.top) <= 3,
          );
          lines.set(line ?? box.top, [
            ...(lines.get(line ?? box.top) ?? []),
            box,
          ]);
        }
        return [...lines.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, line]) =>
            line
              .sort((a, b) => a.left - b.left)
              .map((box) => box.char)
              .join(''),
          );
      });

    expect(await visualText(card.locator('.tool-call__label'))).toEqual([
      `Run echo ${reversed};rm -rf /tmp/x (+2 lines)`,
    ]);
    expect(await visualText(block)).toEqual([
      `echo ${reversed};rm -rf /tmp/x`,
      `cat ${reversed}/../../etc/passwd`,
      `cp ${reversed} ${worldReversed} x != y`,
    ]);
    // Read literally: no ligatures or contextual alternates, which redraw
    // `../` after right-to-left text and turn `!=` into a symbol.
    const typography = await block.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        ligatures: style.fontVariantLigatures,
        features: style.fontFeatureSettings,
      };
    });
    expect(typography.ligatures).toBe('none');
    expect(typography.features).toContain('"calt" 0');
    expect(typography.features).toContain('"liga" 0');
  });

  test('the chat shortcut shows the chat ready to type, and hides it again', async ({
    page,
  }) => {
    await serveDevConversation(page);
    await enableChatWorkspacePreview(page);
    await page.goto('/?dock=open&chat=conv-1');
    const box = page.locator('#chat-dock .chat-input textarea');
    await expect(box).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });
    const toggle = page.getByRole('button', {
      name: 'Bottom region',
      exact: true,
    });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('ControlOrMeta+d');
    await expect(box).toBeFocused();
    await page.keyboard.press('ControlOrMeta+d');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  test('a hidden chat list stays hidden after a reload', async ({ page }) => {
    await serveDevConversation(page);
    await enableChatWorkspacePreview(page);
    await page.goto('/chats/conv-1');
    const list = page.locator('.chats-split__list');
    await expect(list).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });
    await page.getByRole('button', { name: /Hide chats/ }).click();
    await expect(list).toBeHidden();
    await page.reload();
    await expect(page.getByRole('button', { name: /Show chats/ })).toBeVisible({
      timeout: FIRST_RENDER_TIMEOUT_MS,
    });
    await expect(list).toBeHidden();
  });

  test('the draft and the open tool survive a window as narrow as a phone', async ({
    page,
  }) => {
    await serveDevConversation(page);
    await enableChatWorkspacePreview(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/projects/dev?dock=open&chat=conv-1');
    const box = page.locator('#chat-dock .chat-input textarea');
    await expect(box).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });
    const right = page.locator('.app__main > [data-region="right"]');
    await page
      .getByRole('button', { name: 'Right region', exact: true })
      .click();
    await right.getByRole('button', { name: /^Changes/ }).click();
    const tab = right.getByRole('tab', { name: 'Changes', exact: true });
    await expect(tab).toBeVisible();
    await box.fill('Refund order 1042');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(tab).toBeHidden();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(tab).toBeVisible();
    await expect(box).toHaveValue('Refund order 1042');
  });

  for (const [device, viewport] of [
    ['a desktop, with a tool beside it', { width: 1440, height: 900 }],
    ['a phone', { width: 390, height: 844 }],
  ] as const)
    test(`a page with an open chat comes to rest on ${device}`, async ({
      page,
    }) => {
      await serveDevConversation(page);
      await enableChatWorkspacePreview(page);
      await page.setViewportSize(viewport);
      await page.goto('/projects/dev?dock=open&chat=conv-1');
      await expect(page.getByText('Ready.', { exact: true })).toBeVisible({
        timeout: FIRST_RENDER_TIMEOUT_MS,
      });
      if (viewport.width > 768) {
        const right = page.locator('.app__main > [data-region="right"]');
        await page
          .getByRole('button', { name: 'Right region', exact: true })
          .click();
        await right.getByRole('button', { name: /^Changes/ }).click();
      }
      // The old fault redrew 7,000 times in two seconds and never stopped.
      const redrawn = () =>
        page.evaluate(async () => {
          let count = 0;
          const observer = new MutationObserver((records) => {
            count += records.length;
          });
          observer.observe(document.body, {
            subtree: true,
            childList: true,
            attributes: true,
            characterData: true,
          });
          await new Promise((done) => setTimeout(done, 2_000));
          observer.disconnect();
          return count;
        });
      await expect.poll(redrawn, { timeout: 20_000 }).toBeLessThanOrEqual(60);
    });

  /** The closed bar's room on screen, and what the shell says it takes. */
  const closedBar = (page: Page) =>
    page.locator('.app__main > [data-region="bottom"]').evaluate((dock) => ({
      real: window.innerHeight - dock.getBoundingClientRect().top,
      said: Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          '--dock-slot-size',
        ),
      ),
    }));
  const announcesItsHeight = async (page: Page, state: string) => {
    await expect
      .poll(async () => {
        const { real, said } = await closedBar(page);
        return `${Math.round(real * 10) / 10} of ${said}`;
      }, state)
      .toMatch(/^([\d.]+) of \1$/);
  };

  test('a closed bottom panel is as high as everything above it is told', async ({
    page,
  }) => {
    await serveDevConversation(page);
    await enableChatWorkspacePreview(page);
    await page.goto('/projects/dev?dock=open&chat=conv-1');
    await expect(page.getByText('Ready.', { exact: true })).toBeVisible({
      timeout: FIRST_RENDER_TIMEOUT_MS,
    });
    const toggle = page.getByRole('button', {
      name: 'Bottom region',
      exact: true,
    });
    await toggle.click();
    // 1152 is a 1440 window at 125 %; 700 has the phone's bar.
    for (const width of [1440, 1152, 800, 700]) {
      await page.setViewportSize({ width, height: 720 });
      await announcesItsHeight(page, `a chat at ${width}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addStyleTag({ content: ':root { font-size: 150% }' });
    await announcesItsHeight(page, 'a chat with larger text');

    await toggle.click({ button: 'right' });
    await page
      .getByRole('menuitem', { name: /^Terminal/ })
      .first()
      .click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await announcesItsHeight(page, 'two tabs');

    await page.goto('/projects/dev');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false', {
      timeout: FIRST_RENDER_TIMEOUT_MS,
    });
    await announcesItsHeight(page, 'nothing open');
  });

  test('a closed bar keeps its height while its chat is still loading', async ({
    page,
  }) => {
    await serveDevConversation(page);
    await enableChatWorkspacePreview(page);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = false;
    await page.route(
      /\/ChatWorkspaceHeader(?:-[\w-]+\.js|\.tsx)(?:\?.*)?$/,
      async (route) => {
        asked = true;
        await held;
        await route.continue();
      },
    );
    await page.goto('/projects/dev?chat=conv-1');
    await expect
      .poll(() => asked, { timeout: FIRST_RENDER_TIMEOUT_MS })
      .toBe(true);
    await expect(
      page.locator('.chat-dock.is-collapsed .panel-header'),
    ).toBeVisible({ timeout: FIRST_RENDER_TIMEOUT_MS });
    await announcesItsHeight(page, 'before the header has loaded');
    release();
    await expect(
      page.locator('.panel-header .chat-workspace-header'),
    ).toBeAttached();
    await announcesItsHeight(page, 'after it');
  });

  test.describe('on a wide touch tablet', () => {
    test.use({
      viewport: { width: 1440, height: 1000 },
      hasTouch: true,
      isMobile: true,
    });

    test('a closed bar with controls for a finger announces its height too', async ({
      page,
    }) => {
      await serveDevConversation(page);
      await enableChatWorkspacePreview(page);
      await page.goto('/projects/dev?chat=conv-1');
      await expect(page.locator('.chat-dock.is-collapsed')).toBeVisible({
        timeout: FIRST_RENDER_TIMEOUT_MS,
      });
      for (const size of [
        { width: 1440, height: 1000 },
        { width: 1024, height: 768 },
      ]) {
        await page.setViewportSize(size);
        await announcesItsHeight(page, `a tablet at ${size.width}`);
        const { real } = await closedBar(page);
        expect(real).toBeGreaterThanOrEqual(44);
      }
    });

    test('a tool opens beside the chat, and another takes its place', async ({
      page,
    }) => {
      await serveDevConversation(page);
      await enableChatWorkspacePreview(page);
      await page.goto('/projects/dev/layouts/code?chat=conv-1');
      await expect(page).toHaveURL(isDevConversationRoute, {
        timeout: FIRST_RENDER_TIMEOUT_MS,
      });
      const answer = page.getByText('Ready.', { exact: true });
      await expect(answer).toBeVisible();
      // This device draws no dock here, so it offers no menu for one.
      await expect(
        page.getByRole('button', { name: 'Regions', exact: true }),
      ).toHaveCount(0);
      await page
        .locator('#chat-workspace-pane')
        .getByRole('button', { name: 'More', exact: true })
        .tap();
      await page.getByRole('menuitem', { name: /^Details/ }).tap();
      const picker = page.getByRole('button', { name: /^Chat inspector/ });
      for (const tool of ['Files', 'Changes']) {
        await picker.tap();
        await page.getByRole('menuitemradio', { name: tool }).tap();
        await expect(picker).toHaveAccessibleName(new RegExp(tool));
        // Beside the chat, which stays in view, not over it.
        await expect(answer).toBeInViewport();
        const chat = (await answer.boundingBox())!;
        expect((await picker.boundingBox())!.x).toBeGreaterThan(
          chat.x + chat.width,
        );
      }
    });
  });
});
