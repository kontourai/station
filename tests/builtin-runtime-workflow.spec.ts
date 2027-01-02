import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { expect, type Page, test } from '@playwright/test';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationConversationEventWindow,
  installMockOrchestrationEventWindow,
  installMockOrchestrationSse,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';

const PROJECT = {
  id: 'p-default',
  slug: 'station',
  name: 'Default',
  description: 'Default project',
  hasWorkingDirectory: false,
  layoutCount: 0,
  hasKnowledge: false,
};

const AGENTS = [
  {
    slug: 'claude',
    name: 'Claude Runtime',
    description:
      'Direct chat using Claude Runtime with project working directory context when available.',
    source: 'local',
    execution: {
      agentConnectionId: 'claude',
      modelId: 'claude-sonnet-4-20250514',
    },
  },
  {
    slug: 'codex',
    name: 'Codex Runtime',
    description:
      'Direct chat using Codex Runtime with project working directory context when available.',
    source: 'local',
    execution: {
      agentConnectionId: 'codex',
      modelId: 'gpt-5-codex',
    },
  },
];

type ExecutionRequest = {
  conversationId?: string;
  message?: string;
  target?: { agent?: string };
};

function json(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

/** The bell and the request itself, as Station answers them once it is open. */
async function listApproval(
  page: Page,
  threadId: string,
  requestId: string,
): Promise<{ settle(): void }> {
  let open = true;
  const reference = {
    threadId,
    requestId,
    requestEventId: `${requestId}-opened`,
  };
  const at = '2026-04-12T00:00:02.000Z';
  await page.route(/\/api\/attention(?:\?.*)?$/, (route) =>
    route.fulfill(
      json({
        success: true,
        data: {
          items: (open ? [requestId] : []).map((id) => ({
            id: `approval:${id}`,
            kind: 'approval',
            title: 'Approve tool use',
            createdAt: at,
            updatedAt: at,
            sessionId: threadId,
            openHref: `/?chat=${encodeURIComponent(threadId)}`,
            source: { threadId },
            requestReference: reference,
            allowedDecisions: approvalDecisions(),
          })),
          pendingCount: open ? 1 : 0,
        },
      }),
    ),
  );
  await page.route(
    (url) => url.pathname.endsWith(`/requests/${requestId}`),
    (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            state: open ? 'open' : 'resolved',
            message: 'This request was answered.',
            reference,
            requestType: 'permission',
            provider: 'claude',
            title: 'Approve tool use',
            toolName: 'delete_file',
            body: 'secret.txt',
            decisionBody: JSON.stringify({ path: 'secret.txt' }),
            openedAt: at,
            answerability: { answerable: true },
            canRespond: true,
            allowedDecisions: approvalDecisions(),
          },
        }),
      ),
  );
  return {
    settle: () => {
      open = false;
    },
  };
}

/** The running Session behind the chat, as Station lists it. */
async function seedRunningSession(page: Page, threadId: string, title: string) {
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            threadId,
            conversationId: threadId,
            displayTitle: title,
            provider: 'claude',
            assignedAgentSlug: 'claude',
            projectSlug: 'default',
            status: 'running',
            controlMode: 'station-owned',
            answerability: { answerable: true },
            createdAt: '2026-04-12T00:00:00Z',
            updatedAt: '2026-04-12T00:00:02Z',
            isLoaded: true,
            isPersisted: true,
            eventCount: 3,
          },
        ],
      }),
    ),
  );
}

async function seedRuntimeRoutes(
  page: import('@playwright/test').Page,
  commandBodies: any[] = [],
) {
  const runtimeHistory = {
    claude: [
      {
        id: 'conv-claude-1',
        title: 'Claude history',
        createdAt: '2026-04-12T00:00:00Z',
        updatedAt: '2026-04-12T00:01:00Z',
        messageCount: 2,
      },
    ],
    codex: [
      {
        id: 'conv-codex-1',
        title: 'Codex history',
        createdAt: '2026-04-12T00:00:00Z',
        updatedAt: '2026-04-12T00:01:00Z',
        messageCount: 2,
      },
    ],
  } as Record<string, any[]>;

  await installMockOrchestrationEventWindow(page, 'claude', {
    'conv-claude-1': historicalTurn(
      'conv-claude-1',
      'turn-claude-history',
      'claude',
      'hello claude',
      'Claude says hi',
    ),
    'conv-codex-1': historicalTurn(
      'conv-codex-1',
      'turn-codex-history',
      'codex',
      'hello codex',
      'Codex says hi',
    ),
  });

  const runtimeMessages = {
    'conv-claude-1': [
      {
        role: 'user',
        parts: [{ type: 'text', text: 'hello claude' }],
        metadata: { timestamp: '2026-04-12T00:00:00Z' },
      },
      {
        role: 'assistant',
        parts: [{ type: 'text', text: 'Claude says hi' }],
        metadata: { timestamp: '2026-04-12T00:00:01Z' },
      },
    ],
    'conv-codex-1': [
      {
        role: 'user',
        parts: [{ type: 'text', text: 'hello codex' }],
        metadata: { timestamp: '2026-04-12T00:00:00Z' },
      },
      {
        role: 'assistant',
        parts: [{ type: 'text', text: 'Codex says hi' }],
        metadata: { timestamp: '2026-04-12T00:00:01Z' },
      },
    ],
  } as Record<string, any[]>;

  const runtimeInventory = Object.entries(runtimeHistory).flatMap(
    ([agentSlug, conversations]) =>
      conversations.map((conversation) => ({
        ...conversation,
        source: 'runtime',
        agentSlug,
        projectSlug: 'default',
        mutable: false,
        answerability: { answerable: true },
      })),
  );

  await installMockOrchestrationConversationEventWindow(page, (id) =>
    runtimeInventory.some((entry) => entry.id === id) ? [id] : [],
  );

  await Promise.all([
    page.route('**/api/system/status', (route) =>
      route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          providers: {
            configured: [],
            detected: { ollama: false, bedrock: false },
          },
          capabilities: {
            chat: { ready: true, source: 'codex' },
            runtime: { ready: true, source: 'codex' },
            knowledge: { ready: false, source: null },
            acp: { ready: false, source: null },
          },
          recommendation: null,
          prerequisites: [],
          clis: { codex: true, claude: true, 'kiro-cli': false },
        }),
      ),
    ),
    page.route('**/api/system/capabilities', (route) =>
      route.fulfill(
        json({
          voice: { stt: [], tts: [] },
          context: { providers: [] },
        }),
      ),
    ),
    page.route('**/api/models/capabilities', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    ),
    page.route('**/api/projects', (route) =>
      route.fulfill(json({ success: true, data: [PROJECT] })),
    ),
    page.route('**/api/projects/default', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            ...PROJECT,
            createdAt: '2026-04-12T00:00:00Z',
            updatedAt: '2026-04-12T00:00:00Z',
          },
        }),
      ),
    ),
    page.route('**/api/agents', (route) =>
      route.fulfill(json({ success: true, data: AGENTS })),
    ),
    page.route('**/api/connections/agents', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            agentConnectionFixture({
              id: 'claude',
              kind: 'agent',
              type: 'claude',
              name: 'Claude Runtime',
              enabled: true,
              capabilities: ['agent-runtime'],
              config: {
                executionClass: 'connected',
                defaultModel: 'claude-sonnet-4-20250514',
              },
              runtimeCatalog: {
                source: 'live',
                models: [
                  {
                    id: 'claude-sonnet-4-20250514',
                    name: 'Claude Sonnet 4',
                    originalId: 'claude-sonnet-4-20250514',
                  },
                ],
                builtInModels: [],
              },
              status: 'ready',
              prerequisites: [],
            }),
            agentConnectionFixture({
              id: 'codex',
              kind: 'agent',
              type: 'codex',
              name: 'Codex Runtime',
              enabled: true,
              capabilities: ['agent-runtime'],
              config: {
                executionClass: 'connected',
                defaultModel: 'gpt-5-codex',
              },
              runtimeCatalog: {
                source: 'live',
                models: [
                  {
                    id: 'gpt-5-codex',
                    name: 'GPT-5 Codex',
                    originalId: 'gpt-5-codex',
                  },
                ],
                builtInModels: [],
              },
              status: 'ready',
              prerequisites: [],
            }),
          ],
        }),
      ),
    ),
    page.route('**/api/connections/models', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    ),
    page.route('**/config/app', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            defaultModel: 'claude-sonnet-4-20250514',
          },
        }),
      ),
    ),
    page.route('**/api/orchestration/providers', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            { provider: 'claude', activeSessions: 0, prerequisites: [] },
            { provider: 'codex', activeSessions: 0, prerequisites: [] },
          ],
        }),
      ),
    ),
    page.route('**/api/orchestration/commands', async (route) => {
      const payload = route.request().postDataJSON();
      commandBodies.push(payload);
      await route.fulfill(
        json({
          success: true,
          data: {
            ok: true,
            echoedType: payload?.type,
          },
        }),
      );
    }),
    page.route('**/api/orchestration/chat', async (route) => {
      const payload = route.request().postDataJSON() as ExecutionRequest;
      commandBodies.push(payload);
      const conversationId = payload.conversationId ?? 'runtime-conversation';
      if (!runtimeInventory.some((entry) => entry.id === conversationId)) {
        runtimeInventory.push({
          id: conversationId,
          source: 'runtime',
          agentSlug: payload.target?.agent ?? 'claude',
          title: payload.message ?? 'Runtime conversation',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          messageCount: 1,
          mutable: false,
          answerability: { answerable: true },
        });
      }
      await route.fulfill(
        json(
          foregroundMessageReceiptEnvelope({
            conversationId,
            providerTurnId: `provider-turn-${commandBodies.length}`,
            agent: payload.target?.agent ?? 'claude',
          }),
        ),
      );
    }),
    page.route(/\/agents\/[^/]+\/conversations(?:\?.*)?$/, (route) => {
      const match = new URL(route.request().url()).pathname.match(
        /\/agents\/([^/]+)\/conversations$/,
      );
      const slug = match?.[1] ? decodeURIComponent(match[1]) : '';
      route.fulfill(json({ success: true, data: runtimeHistory[slug] || [] }));
    }),
    page.route('**/agents/*/conversations/*/messages', (route) => {
      const match = route
        .request()
        .url()
        .match(/conversations\/([^/]+)\/messages/);
      const conversationId = match?.[1] ? decodeURIComponent(match[1]) : '';
      route.fulfill(
        json({ success: true, data: runtimeMessages[conversationId] || [] }),
      );
    }),
    page.route('**/api/conversations**', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/conversations') {
        return route.fulfill(
          json({
            success: true,
            data: { items: runtimeInventory, hasMore: false },
          }),
        );
      }
      const parts = url.pathname.split('/').filter(Boolean);
      const isOpen = parts.at(-1) === 'open';
      const conversationId = decodeURIComponent(
        (isOpen ? parts.at(-2) : parts.at(-1)) ?? '',
      );
      const conversation = runtimeInventory.find(
        (entry) => entry.id === conversationId,
      );
      if (isOpen && conversation) {
        return route.fulfill(
          json({
            success: true,
            data: {
              status: 'resolved',
              conversation,
              currentSessionId: conversation.id,
              transcript: {
                available: true,
                owner: 'runtime',
                messageCount: conversation.messageCount,
              },
              canContinue: true,
              answerability: { answerable: true },
              recoveryActions: [],
            },
          }),
        );
      }
      return route.fulfill(
        conversation
          ? json({ success: true, data: conversation })
          : json({ success: false, error: 'Not found' }, 404),
      );
    }),
    page.route('**/events', (route) => route.abort()),
  ]);
}

function historicalTurn(
  threadId: string,
  turnId: string,
  provider: string,
  prompt: string,
  answer: string,
) {
  const base = {
    threadId,
    turnId,
    provider,
    createdAt: '2026-04-12T00:00:00Z',
  };
  return [
    { ...base, eventId: `${turnId}-started`, method: 'turn.started', prompt },
    {
      ...base,
      eventId: `${turnId}-delta`,
      method: 'content.text-delta',
      itemId: `${turnId}-item`,
      delta: answer,
    },
    { ...base, eventId: `${turnId}-completed`, method: 'turn.completed' },
  ];
}

/**
 * Starts a chat on `runtimeName` the one way a chat starts: the dock's New
 * chat opens the start composer, the Agent chip's list chooses the runtime,
 * and Start sends `firstMessage` into the new chat (#3201 removed opening an
 * empty chat from an Agent row; #3362).
 */
async function openRuntimeSession(
  page: import('@playwright/test').Page,
  runtimeName: 'Claude Runtime' | 'Codex Runtime',
  firstMessage: string,
) {
  await page.addInitScript(() => {
    localStorage.setItem('lastProject', 'default');
    localStorage.removeItem('recentAgents');
  });
  await page.goto('/?dock=open');
  await expect(
    page
      .locator('#chat-dock')
      .getByRole('button', { name: 'New chat', exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await page
    .locator('#chat-dock')
    .getByRole('button', { name: 'New chat', exact: true })
    .click();
  const dialog = page.getByRole('region', { name: 'New chat', exact: true });
  const composer = dialog.getByRole('form', { name: 'Start work' });
  await (
    await runSetupControl(composer, (panel) =>
      panel.getByRole('button', { name: /^Agent:/ }),
    )
  ).click({
    timeout: 10_000,
  });
  const agents = page.getByRole('dialog', { name: 'Choose agent' });
  await agents
    .locator('.new-chat-modal__agent', { hasText: runtimeName })
    .click({ timeout: 10_000 });
  await expect(agents).toHaveCount(0);
  // The chip names the runtime that Start will use.
  await expect(
    await runSetupControl(composer, (panel) =>
      panel.getByRole('button', {
        name: new RegExp(`^Agent: ${runtimeName}(?: · [^,]+)?$`),
      }),
    ),
  ).toBeVisible();
  await closeRunSetup(page);
  await composer
    .getByRole('textbox', { name: 'What would you like done?' })
    .fill(firstMessage);
  await composer.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const selectedChat = page
    .getByRole('complementary', { name: 'Chats' })
    .getByRole('region', { name: /^Working/ })
    .locator('button[aria-current="true"]');
  await expect(selectedChat).toBeVisible();
  // A hover row draws the runtime as its mark, named in the mark's tooltip;
  // a row with no mark names it in words.
  await expect
    .poll(async () => {
      const marks = selectedChat.locator('[data-testid="identity-marks"]');
      const title =
        (await marks.count()) > 0
          ? await marks.first().getAttribute('title')
          : null;
      return `${title ?? ''} ${(await selectedChat.textContent()) ?? ''}`;
    })
    .toContain(runtimeName);
}

async function waitForExecutionThread(
  requests: ExecutionRequest[],
  message: string,
) {
  await expect
    .poll(
      () =>
        requests.find((request) => request.message === message)?.conversationId,
    )
    .toBeTruthy();
  return requests.find((request) => request.message === message)!
    .conversationId!;
}

/** The Session behind a chat that ran in Station, which its row comes from. */
async function seedFinishedSession(
  page: import('@playwright/test').Page,
  session: { threadId: string; displayTitle: string; provider: string },
) {
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(
      json({
        success: true,
        data: [
          {
            ...session,
            assignedAgentSlug: session.provider,
            projectSlug: 'default',
            status: 'ready',
            controlMode: 'station-owned',
            createdAt: '2026-04-12T00:00:00Z',
            updatedAt: '2026-04-12T00:01:00Z',
            isLoaded: false,
            isPersisted: true,
            eventCount: 2,
          },
        ],
      }),
    ),
  );
}

/** One chat's row, found by its name whichever section holds it. */
async function openChatFromList(
  page: import('@playwright/test').Page,
  title: string,
) {
  const chats = page.getByRole('complementary', { name: 'Chats', exact: true });
  const search = chats.getByRole('searchbox', { name: 'Search chats' });
  await search.fill(title);
  await chats
    .getByRole('button', { name: new RegExp(`^${title}`) })
    .click({ timeout: 15_000 });
  await search.fill('');
}

test.describe('Built-in runtime chat workflows', () => {
  test('reopens Claude runtime history from the Chats list', async ({
    page,
  }) => {
    await seedRuntimeRoutes(page);
    await seedFinishedSession(page, {
      threadId: 'conv-claude-1',
      displayTitle: 'Claude history',
      provider: 'claude',
    });
    await page.addInitScript(() => {
      localStorage.setItem('lastProject', 'default');
      localStorage.removeItem('recentAgents');
    });
    await page.goto('/?dock=open');
    await openChatFromList(page, 'Claude history');
    const reopened = page
      .getByRole('complementary', { name: 'Chats', exact: true })
      .getByRole('region', { name: /^Earlier/ })
      .getByRole('button', {
        name: /^Claude history (?=.*Claude Runtime).*default Idle .+$/,
      });
    await expect(reopened).toBeVisible();
    await expect(reopened).toHaveAttribute('aria-current', 'true');

    await expect(
      page
        .getByRole('complementary', { name: 'Chats' })
        .locator('button[aria-current="true"]'),
    ).toHaveAccessibleName(/Claude Runtime/);
    await expect(page.locator('body')).toContainText('Claude says hi');
  });

  test('reopens Codex runtime history from the Chats list', async ({
    page,
  }) => {
    await seedRuntimeRoutes(page);
    await seedFinishedSession(page, {
      threadId: 'conv-codex-1',
      displayTitle: 'Codex history',
      provider: 'codex',
    });
    await page.addInitScript(() => {
      localStorage.setItem('lastProject', 'default');
      localStorage.removeItem('recentAgents');
    });
    await page.goto('/?dock=open');
    await openChatFromList(page, 'Codex history');
    const reopened = page
      .getByRole('complementary', { name: 'Chats', exact: true })
      .getByRole('region', { name: /^Earlier/ })
      .getByRole('button', {
        name: /^Codex history (?=.*Codex Runtime).*default Idle .+$/,
      });
    await expect(reopened).toBeVisible();
    await expect(reopened).toHaveAttribute('aria-current', 'true');

    await expect(
      page
        .getByRole('complementary', { name: 'Chats' })
        .locator('button[aria-current="true"]'),
    ).toHaveAccessibleName(/Codex Runtime/);
    await expect(page.locator('body')).toContainText('Codex says hi');
  });

  test('streams a Claude runtime reply end-to-end', async ({ page }) => {
    const commandBodies: any[] = [];
    await installMockOrchestrationSse(page);
    await seedRuntimeRoutes(page, commandBodies);
    await openRuntimeSession(page, 'Claude Runtime', 'hello claude');
    await waitForMockOrchestrationSse(page);

    const threadId = await waitForExecutionThread(
      commandBodies,
      'hello claude',
    );
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:00.000Z',
        method: 'session.started',
        sessionId: threadId,
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:01.000Z',
        method: 'content.text-delta',
        itemId: 'item-1',
        delta: 'Claude streamed a live reply',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:02.000Z',
        method: 'turn.completed',
        turnId: 'turn-1',
      },
    });

    // The seeded history already holds 'Claude says hi', so only a string no
    // fixture carries, read from the transcript itself, proves the stream.
    await expect(
      page.getByRole('log', { name: 'Conversation transcript' }),
    ).toContainText('Claude streamed a live reply');
  });

  test('restores a Claude runtime transcript after a full page reload', async ({
    page,
  }) => {
    /*
     * archive#3782/#3765: a runtime chat is DURABLE. Its first successful turn
     * promotes it to a conversation (`useActiveChatSessionMessaging`'s success
     * path assigns the receipt's `conversationId`), `serializeActiveChats`
     * persists exactly the chats that reached that point, and the dock stamps
     * that same durable identity into `?chat=` — so a plain reload reopens
     * this chat with its transcript. There is no Save affordance to press.
     *
     * Two things had to be true for this phase to run at all, and both are
     * fixed rather than asserted around:
     *   - the mock receipt above now carries `providerTurnId`, without which
     *     the SDK cannot read a response as accepted and every send in this
     *     spec took the indeterminate branch, which promotes nothing;
     *   - `ChatDock`'s `onSessionMigrate` no longer writes
     *     `conversationId ?? null`, which erased the very pointer this phase
     *     reloads with.
     */
    const commandBodies: any[] = [];
    await installMockOrchestrationSse(page);
    await seedRuntimeRoutes(page, commandBodies);
    await openRuntimeSession(page, 'Claude Runtime', 'remember this turn');
    await waitForMockOrchestrationSse(page);

    const threadId = await waitForExecutionThread(
      commandBodies,
      'remember this turn',
    );
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        eventId: 'reload-turn-started',
        provider: 'claude',
        threadId,
        turnId: 'reload-turn',
        createdAt: '2026-04-12T00:00:00.000Z',
        method: 'turn.started',
        prompt: 'remember this turn',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        eventId: 'reload-turn-delta',
        provider: 'claude',
        threadId,
        turnId: 'reload-turn',
        createdAt: '2026-04-12T00:00:01.000Z',
        method: 'content.text-delta',
        itemId: 'reload-item',
        delta: 'I will remember this after reload',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        eventId: 'reload-turn-completed',
        provider: 'claude',
        threadId,
        turnId: 'reload-turn',
        createdAt: '2026-04-12T00:00:02.000Z',
        method: 'turn.completed',
      },
    });
    await expect(page.locator('body')).toContainText(
      'I will remember this after reload',
    );
    const restoredUserTurn = page
      .locator('.chat-messages .message.user')
      .filter({ hasText: 'remember this turn' });
    const restoredAssistantTurn = page
      .locator('.chat-messages .message.assistant')
      .filter({ hasText: 'I will remember this after reload' });
    await expect(restoredUserTurn).toHaveCount(1);
    await expect(restoredAssistantTurn).toHaveCount(1);

    await page.route(
      `**/agents/*/conversations/${encodeURIComponent(threadId)}/messages`,
      (route) =>
        route.fulfill(
          json({
            success: true,
            data: [
              {
                role: 'user',
                parts: [{ type: 'text', text: 'remember this turn' }],
                metadata: { timestamp: '2026-04-12T00:00:00Z' },
              },
              {
                role: 'assistant',
                parts: [
                  {
                    type: 'text',
                    text: 'I will remember this after reload',
                  },
                ],
                metadata: { timestamp: '2026-04-12T00:00:02Z' },
              },
            ],
          }),
        ),
    );
    await page.route('**/api/orchestration/sessions/read-model', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              provider: 'claude',
              threadId,
              status: 'ready',
              controlMode: 'station-owned',
              model: 'claude-sonnet-4-20250514',
              createdAt: '2026-04-12T00:00:00Z',
              updatedAt: '2026-04-12T00:00:02Z',
              isLoaded: true,
              isPersisted: true,
              eventCount: 3,
            },
          ],
        }),
      ),
    );

    await page.reload();
    await expect(page.locator('body')).toContainText(
      'I will remember this after reload',
      { timeout: 15_000 },
    );
    await expect(restoredUserTurn).toHaveCount(1);
    await expect(restoredAssistantTurn).toHaveCount(1);

    await page.route(
      `**/api/conversations/${encodeURIComponent(threadId)}`,
      (route) =>
        route.fulfill(
          json({
            success: true,
            data: {
              id: threadId,
              agentSlug: 'claude',
              projectSlug: 'default',
              title: 'remember this turn',
            },
          }),
        ),
    );
    await page.evaluate(() => sessionStorage.clear());
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/?dock=open&chat=${encodeURIComponent(threadId)}`);
    await expect(page.locator('body')).toContainText(
      'I will remember this after reload',
      { timeout: 15_000 },
    );
    await expect(restoredUserTurn).toHaveCount(1);
    await expect(restoredAssistantTurn).toHaveCount(1);
  });

  test('streams a Codex runtime reply end-to-end', async ({ page }) => {
    const commandBodies: any[] = [];
    await installMockOrchestrationSse(page);
    await seedRuntimeRoutes(page, commandBodies);
    await openRuntimeSession(page, 'Codex Runtime', 'hello codex');
    await waitForMockOrchestrationSse(page);

    const threadId = await waitForExecutionThread(commandBodies, 'hello codex');
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId,
        createdAt: '2026-04-12T00:00:00.000Z',
        method: 'session.started',
        sessionId: threadId,
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId,
        createdAt: '2026-04-12T00:00:01.000Z',
        method: 'content.text-delta',
        itemId: 'item-1',
        delta: 'Codex streamed a live reply',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId,
        createdAt: '2026-04-12T00:00:02.000Z',
        method: 'turn.completed',
        turnId: 'turn-1',
      },
    });

    // The seeded history already holds 'Codex says hi', so only a string no
    // fixture carries, read from the transcript itself, proves the stream.
    await expect(
      page.getByRole('log', { name: 'Conversation transcript' }),
    ).toContainText('Codex streamed a live reply');
  });

  test('renders a tool call and surfaces a runtime error for a Claude runtime turn', async ({
    page,
  }) => {
    const commandBodies: any[] = [];
    await installMockOrchestrationSse(page);
    await seedRuntimeRoutes(page, commandBodies);
    await openRuntimeSession(page, 'Claude Runtime', 'use a tool');
    await waitForMockOrchestrationSse(page);

    const threadId = await waitForExecutionThread(commandBodies, 'use a tool');
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:00.000Z',
        method: 'tool.started',
        itemId: 'item-1',
        toolCallId: 'call-1',
        toolName: 'list_files',
        arguments: { path: '.' },
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:01.000Z',
        method: 'tool.completed',
        itemId: 'item-1',
        toolCallId: 'call-1',
        toolName: 'list_files',
        status: 'success',
        output: 'a.txt',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:02.000Z',
        method: 'runtime.error',
        severity: 'error',
        message: 'model timeout',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:03.000Z',
        method: 'turn.completed',
        turnId: 'turn-1',
      },
    });

    // archive#2652 redesign: the settled activity renders inline as a quiet
    // verb-first row — no "Show N work activities" gate. The row names what
    // the tool did on what (list_files on "." reads "Read ."; #3362 updated
    // this from "Used list files"). Expanding the row preserves the exact
    // tool name in the detail meta...
    const activityRow = page.getByRole('button', { name: /^Read \.(?:›)?$/ });
    await expect(activityRow).toBeVisible();
    await activityRow.click();
    await expect(page.locator('body')).toContainText('list_files');
    // ...and a runtime error must surface, not vanish silently.
    await expect(page.locator('body')).toContainText('model timeout');
  });

  test('on a phone, nothing floats over the page while a chat waits for approval, and its row in Chats opens it', async ({
    page,
  }, testInfo) => {
    const commandBodies: any[] = [];
    await installMockOrchestrationSse(page);
    await seedRuntimeRoutes(page, commandBodies);
    await openRuntimeSession(page, 'Claude Runtime', 'delete a file');
    await waitForMockOrchestrationSse(page);
    const threadId = await waitForExecutionThread(
      commandBodies,
      'delete a file',
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await listApproval(page, threadId, 'req-phone');
    await seedRunningSession(page, threadId, 'delete a file');
    // Station names every event it sends; a card answers by that name.
    for (const event of [
      {
        eventId: 'phone-started',
        method: 'session.started',
        sessionId: threadId,
      },
      {
        eventId: 'phone-turn',
        method: 'turn.started',
        turnId: 'turn-1',
        prompt: 'delete a file',
      },
      {
        eventId: 'phone-tool',
        method: 'tool.started',
        turnId: 'turn-1',
        itemId: 'item-1',
        toolCallId: 'call-1',
        toolName: 'delete_file',
        arguments: { path: 'secret.txt' },
      },
      {
        eventId: 'req-phone-opened',
        method: 'request.opened',
        requestId: 'req-phone',
        requestType: 'permission',
        title: 'Approve tool use',
        payload: { toolName: 'delete_file' },
        allowedDecisions: approvalDecisions(),
      },
    ])
      await emitMockOrchestrationEvent(page, 'orchestration:event', {
        event: {
          provider: 'claude',
          threadId,
          createdAt: '2026-04-12T00:00:01.000Z',
          ...event,
        },
      });

    // The stream says that it is up to date, or the pill goes on saying that
    // it catches up.
    await emitMockOrchestrationEvent(page, 'orchestration:caughtUp', {});

    // In the chat, the composer pill presents the approval, and nothing floats
    // a second copy over the page.
    const pill = page.getByRole('button', { name: 'Needs approval · Review' });
    await expect(pill).toBeVisible({ timeout: 10_000 });
    const floating = page.locator('.notification-container');
    await expect(floating).toHaveCount(0);
    const pillBox = await pill.boundingBox();
    expect(pillBox?.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({
      path: testInfo.outputPath('phone-approval-pill.png'),
      animations: 'disabled',
    });

    // Nor over the Chats list, which covers the chat: the bell counts it.
    await page.getByRole('button', { name: 'Chats', exact: true }).click();
    await expect(pill).toBeHidden();
    await expect(floating).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath('phone-approval-over-chats.png'),
      animations: 'disabled',
    });
    await page
      .getByRole('button', { name: /^delete a file .*Needs approval/ })
      .click();
    await expect(pill).toBeVisible();
    expect(commandBodies.some((body) => body.type === 'respondToRequest')).toBe(
      false,
    );
  });

  test('renders the tool-approval prompt and resolves it for a Claude runtime turn', async ({
    page,
  }) => {
    const commandBodies: any[] = [];
    await installMockOrchestrationSse(page);
    await seedRuntimeRoutes(page, commandBodies);
    await openRuntimeSession(page, 'Claude Runtime', 'delete a file');
    await waitForMockOrchestrationSse(page);

    const threadId = await waitForExecutionThread(
      commandBodies,
      'delete a file',
    );

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:00.000Z',
        eventId: 'approval-started',
        method: 'session.started',
        sessionId: threadId,
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:00.500Z',
        eventId: 'approval-turn',
        method: 'turn.started',
        turnId: 'turn-1',
        prompt: 'delete a file',
      },
    });
    // A tool starts running...
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:01.000Z',
        eventId: 'approval-tool',
        method: 'tool.started',
        turnId: 'turn-1',
        itemId: 'item-1',
        toolCallId: 'call-1',
        toolName: 'delete_file',
        arguments: { path: 'secret.txt' },
      },
    });
    // ...and the runtime opens an approval request for it.
    const approval = await listApproval(page, threadId, 'req-1');
    await seedRunningSession(page, threadId, 'delete a file');
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:02.000Z',
        // Station names every event it sends; a card answers by that name.
        eventId: 'req-1-opened',
        method: 'request.opened',
        turnId: 'turn-1',
        requestId: 'req-1',
        requestType: 'approval',
        title: 'Approve tool use',
        payload: { toolName: 'delete_file', toolCallId: 'call-1' },
        // Station stamps the published choices on every approval it
        // publishes; the card offers only those (#6104).
        allowedDecisions: approvalDecisions(),
      },
    });

    await emitMockOrchestrationEvent(page, 'orchestration:caughtUp', {});

    // The status pill leads to the request's card, whose approve/deny actions
    // must render. The running tool names its target; its verb is not asserted
    // (the product currently words delete_file as a read, filed separately).
    await expect(
      page.getByRole('log', { name: 'Conversation transcript' }),
    ).toContainText('secret.txt');
    const review = page.getByRole('button', {
      name: 'Needs approval · Review',
    });
    await expect(review).toBeVisible({ timeout: 10_000 });
    await review.click();
    const allowOnce = page.getByRole('button', { name: 'Allow once' });
    await expect(allowOnce).toBeVisible();
    await expect(page.getByRole('button', { name: 'Deny' })).toBeVisible();

    // Approving must dispatch a respondToRequest command with the accept
    // decision and the originating requestId, mirroring how the other tests
    // capture sendTurn command bodies.
    await allowOnce.click();

    await expect
      .poll(() =>
        commandBodies.some((body) => body.type === 'respondToRequest'),
      )
      .toBe(true);

    const respond = commandBodies.find(
      (body) => body.type === 'respondToRequest',
    );
    expect(respond.requestId).toBe('req-1');
    expect(respond.expectedRequestEventId).toBe('req-1-opened');
    expect(respond.decision).toBe('accept');
    expect(respond.threadId).toBe(threadId);

    // Resolving the request clears the approval prompt.
    approval.settle();
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'claude',
        threadId,
        createdAt: '2026-04-12T00:00:03.000Z',
        method: 'request.resolved',
        requestId: 'req-1',
        status: 'approved',
      },
    });
    await expect(page.getByRole('button', { name: 'Allow once' })).toHaveCount(
      0,
    );
  });
});
