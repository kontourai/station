import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import { buildThreadUsageTree } from '@kontourai/station-shared/thread-usage-tree';
import { expect, test } from '@playwright/test';
import { contrastRatio } from './helpers/color-contrast';
import { modelConnectionFixture } from './helpers/connection-fixtures';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationEventWindow,
  installMockOrchestrationSse,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import { dragDockTo } from './helpers/region-placement';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';

const DEFAULT_PROJECT = {
  id: 'p-default',
  slug: 'default',
  name: 'Default',
  description: 'Default project',
  hasWorkingDirectory: false,
  layoutCount: 0,
  hasKnowledge: false,
};

const DEFAULT_AGENT = {
  slug: 'station',
  name: 'Station',
  description: 'Default agent with full access to manage Station',
  source: 'local',
  engineId: 'station',
  engineDisplayName: 'Station',
  engineDefault: true,
  available: true,
  model: 'llama3.2',
};

// Supply the same binding in the picker and the accepted turn. The shell
// can start from bootstrap data without ever requesting /config/app.
const OLLAMA = modelConnectionFixture({
  id: 'ollama-local',
  name: 'Ollama',
  config: {
    defaultModel: DEFAULT_AGENT.model,
    modelOptions: [
      {
        id: DEFAULT_AGENT.model,
        name: 'Llama3.2',
        originalId: DEFAULT_AGENT.model,
      },
    ],
  },
});

function json(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

async function seedDefaultAgentRoutes(
  page: import('@playwright/test').Page,
  options?: {
    chatFailure?: boolean;
    /** Fail every chat request after this many have succeeded. */
    failAfterRequests?: number;
    inventorySource?: 'store' | 'runtime';
    initialConversations?: Array<{
      canRename?: boolean;
      id: string;
      resourceId: string;
      userId: string;
      title: string;
      createdAt: string;
      updatedAt: string;
    }>;
    initialMessagesByConversation?: Record<string, any[]>;
  },
) {
  const state = {
    conversations: (options?.initialConversations ?? []) as Array<{
      canRename?: boolean;
      id: string;
      resourceId: string;
      userId: string;
      title: string;
      createdAt: string;
      updatedAt: string;
    }>,
    messagesByConversation: (options?.initialMessagesByConversation ??
      {}) as Record<string, any[]>,
  };
  const executionRequests: Array<{
    conversationId?: string;
    message?: string;
  }> = [];

  const conversationInventory = () =>
    state.conversations.map((conversation) => ({
      id: conversation.id,
      source: options?.inventorySource ?? ('store' as const),
      agentSlug: 'station',
      projectSlug: 'default',
      title: conversation.title,
      canRename: conversation.canRename,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      messageCount: state.messagesByConversation[conversation.id]?.length ?? 0,
      mutable: true,
      answerability: { answerable: true },
    }));

  await installMockOrchestrationSse(page);
  await installMockOrchestrationEventWindow(page, 'station-agent');
  // Without a read-model the dock reports "Session record missing." for the
  // thread this fixture just started, and the chat never adopts its
  // conversation id — so chat-scoped commands cannot target the conversation. Reported from the executed turns, so it
  // cannot claim a session the test never started.
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill(
      json({
        success: true,
        data: executionRequests
          .map((request) => request.conversationId)
          .filter((id): id is string => typeof id === 'string')
          .map((threadId) => ({
            threadId,
            provider: 'station-agent',
            status: 'ready',
            lifecycleState: 'idle',
            controlMode: 'station-owned',
            answerability: { answerable: true },
            isLoaded: true,
            isPersisted: true,
            eventCount: 2,
            createdAt: '2026-04-12T00:00:00Z',
            updatedAt: '2026-04-12T00:00:10Z',
          })),
      }),
    ),
  );

  await Promise.all([
    // Keep a live boot response from preselecting another engine before the
    // fixture's Agent and provider reads settle.
    page.route('**/api/boot', (route) =>
      route.fulfill(
        json({
          version: 1,
          sections: {
            projects: { data: { success: true, data: [DEFAULT_PROJECT] } },
            agents: { data: { success: true, data: [DEFAULT_AGENT] } },
          },
        }),
      ),
    ),
    page.route('**/api/system/status', (route) =>
      route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          providers: {
            configuredChatReady: true,
            configured: [
              {
                id: 'ollama-local',
                type: 'ollama',
                enabled: true,
                capabilities: ['llm'],
              },
            ],
            detected: { ollama: true, bedrock: false },
          },
          capabilities: {
            chat: { ready: true, source: 'ollama' },
            runtime: { ready: false, source: null },
            knowledge: { ready: false, source: null },
            acp: { ready: false, source: null },
          },
          recommendation: null,
          prerequisites: [],
          clis: { codex: false, claude: false, 'kiro-cli': false },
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
    page.route('**/api/models', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              modelId: 'llama3.2',
              modelName: 'Llama 3.2',
              outputModalities: ['TEXT'],
            },
          ],
        }),
      ),
    ),
    page.route('**/api/projects', (route) =>
      route.fulfill(json({ success: true, data: [DEFAULT_PROJECT] })),
    ),
    page.route('**/api/projects/default', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            ...DEFAULT_PROJECT,
            agents: ['station'],
            createdAt: '2026-04-12T00:00:00Z',
            updatedAt: '2026-04-12T00:00:00Z',
          },
        }),
      ),
    ),
    page.route('**/api/agents', (route) =>
      route.fulfill(json({ success: true, data: [DEFAULT_AGENT] })),
    ),
    page.route('**/api/agents/station', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            ...DEFAULT_AGENT,
            toolsConfig: { mcpServers: ['station-control'], autoApprove: [] },
          },
        }),
      ),
    ),
    page.route('**/agents/station/tools', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              id: 'station-control_list_agents',
              server: 'station-control',
              toolName: 'list_agents',
              originalName: 'station-control_list_agents',
              description: 'List all configured agents',
              parameters: { properties: {} },
            },
            {
              id: 'station-control_create_prompt',
              server: 'station-control',
              toolName: 'create_prompt',
              originalName: 'station-control_create_prompt',
              description: 'Create a prompt',
              parameters: { properties: { name: { type: 'string' } } },
            },
          ],
        }),
      ),
    ),
    page.route('**/api/connections/agents', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    ),
    page.route('**/api/connections/models', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [OLLAMA],
        }),
      ),
    ),
    page.route('**/config/app', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            defaultModel: DEFAULT_AGENT.model,
            defaultLLMProvider: OLLAMA.id,
          },
        }),
      ),
    ),
    page.route('**/api/bedrock/models', (route) =>
      route.fulfill(json({ models: [] })),
    ),
    page.route(/\/agents\/station\/conversations(?:\?.*)?$/, (route) =>
      route.fulfill(json({ success: true, data: state.conversations })),
    ),
    page.route('**/api/conversations**', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/conversations') {
        return route.fulfill(
          json({
            success: true,
            data: { items: conversationInventory(), hasMore: false },
          }),
        );
      }
      const conversationId = url.pathname.split('/').filter(Boolean).pop();
      const conversation = conversationInventory().find(
        (entry) => entry.id === conversationId,
      );
      return route.fulfill(
        conversation
          ? json({ success: true, data: conversation })
          : json({ success: false, error: 'Not found' }, 404),
      );
    }),
    page.route('**/agents/station/conversations/*/messages', (route) => {
      const match = route
        .request()
        .url()
        .match(/\/agents\/station\/conversations\/([^/]+)\/messages/);
      const conversationId = match?.[1]
        ? decodeURIComponent(match[1])
        : 'unknown';
      route.fulfill(
        json({
          success: true,
          data: state.messagesByConversation[conversationId] || [],
        }),
      );
    }),
    page.route('**/agents/station/conversations/*/stats', (route) =>
      route.fulfill(
        json({
          success: true,
          data: {
            // Required by `parseConversationStatsResponse`
            // (`packages/contracts/src/runtime.ts:137-168`); without it the
            // Usage inspector rejects the whole payload.
            modelId: 'llama3.2',
            contextTokens: 120,
            contextWindowPercentage: 1.5,
            systemPromptTokens: 20,
            mcpServerTokens: 10,
            userMessageTokens: 30,
            assistantMessageTokens: 60,
            inputTokens: 30,
            outputTokens: 60,
            totalTokens: 90,
            turns: 1,
            toolCalls: 0,
            estimatedCost: 0,
            // Every field is required per model:
            // `isConversationModelStats` (`packages/contracts/src/runtime.ts:120-134`)
            // demands all seven, and one missing key rejects the WHOLE
            // payload.
            modelStats: {
              'llama3.2': {
                inputTokens: 30,
                outputTokens: 60,
                totalTokens: 90,
                contextTokens: 120,
                turns: 1,
                toolCalls: 0,
                estimatedCost: 0,
              },
            },
          },
        }),
      ),
    ),
    page.route('**/agents/station/conversations/*', async (route) => {
      const match = route
        .request()
        .url()
        .match(/\/agents\/station\/conversations\/([^/?]+)/);
      const conversationId = match?.[1]
        ? decodeURIComponent(match[1])
        : 'unknown';

      if (route.request().method() === 'PATCH') {
        const body = route.request().postDataJSON() as { title?: string };
        state.conversations = state.conversations.map((conversation) =>
          conversation.id === conversationId
            ? {
                ...conversation,
                title: body.title || conversation.title,
                updatedAt: '2026-04-12T00:00:20Z',
              }
            : conversation,
        );
        await route.fulfill(
          json({
            success: true,
            data: state.conversations.find(
              (conversation) => conversation.id === conversationId,
            ),
          }),
        );
        return;
      }

      if (route.request().method() === 'DELETE') {
        state.conversations = state.conversations.filter(
          (conversation) => conversation.id !== conversationId,
        );
        delete state.messagesByConversation[conversationId];
        await route.fulfill(json({ success: true }));
        return;
      }

      await route.fallback();
    }),
    page.route('**/api/orchestration/chat', async (route) => {
      const request = route.request().postDataJSON() as {
        conversationId?: string;
        message?: string;
      };
      executionRequests.push(request);
      if (
        options?.chatFailure ||
        (options?.failAfterRequests !== undefined &&
          executionRequests.length > options.failAfterRequests)
      ) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          headers: { [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE },
          body: JSON.stringify({
            success: false,
            error: 'Synthetic provider failure',
          }),
        });
        return;
      }

      const conversationId = request.conversationId ?? 'conv-default-1';
      const title = executionRequests[0]?.message;
      if (!title) throw new Error('Missing opening message');
      state.conversations = [
        {
          id: conversationId,
          resourceId: 'default',
          userId: 'casey',
          title,
          createdAt: '2026-04-12T00:00:00Z',
          updatedAt: '2026-04-12T00:00:10Z',
        },
      ];
      state.messagesByConversation[conversationId] = [
        {
          role: 'user',
          parts: [{ type: 'text', text: 'say hi in 3 words' }],
          metadata: { timestamp: '2026-04-12T00:00:01Z' },
        },
        {
          role: 'assistant',
          parts: [{ type: 'text', text: 'Hi from Station!' }],
          metadata: { timestamp: '2026-04-12T00:00:02Z' },
        },
      ];

      await route.fulfill(
        json(
          foregroundMessageReceiptEnvelope({
            conversationId,
            providerTurnId: `provider-turn-${executionRequests.length}`,
            agent: 'station',
            resolution: {
              provider: 'station-agent',
              modelLaunchPlan: {
                kind: 'station-resolved',
                modelConnectionId: OLLAMA.id,
                modelId: DEFAULT_AGENT.model,
                evidence: 'catalog-accepted',
              },
            },
          }),
        ),
      );
    }),
    page.route('**/events', (route) => route.abort()),
  ]);

  return { executionRequests };
}

/**
 * Opens the dock's New chat draft and checks the identity it advertises, then
 * (when `firstMessage` is given) Sends it. With exactly one chat-ready agent —
 * all this fixture seeds — the draft opens with that agent preselected and no
 * card list; choosing an Agent or Model never starts an engine, Send does
 * (#3201, `docs/design/chat-composer.md` "Starting and resuming work").
 * Without `firstMessage` the dock is left empty so a test can open an existing
 * conversation instead.
 */
async function openDefaultAgentSession(
  page: import('@playwright/test').Page,
  options?: {
    firstMessage?: string;
    /** When given, the opening turn is answered so the composer is idle. */
    answerWith?: Array<{ message?: string; conversationId?: string }>;
  },
) {
  await page.addInitScript(() => {
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([
        {
          id: 'c1',
          name: 'Dev Server',
          url: window.location.origin,
          lastConnected: Date.now(),
        },
      ]),
    );
    localStorage.setItem('station-connect-connections-active', 'c1');
    localStorage.setItem('lastProject', 'default');
    localStorage.removeItem('recentAgents');
  });
  await page.goto('/?dock=open');
  if (options?.firstMessage === undefined) return;
  await expect(
    page
      .locator('#chat-dock')
      .getByRole('button', { name: 'New chat', exact: true }),
  ).toBeVisible({ timeout: 15_000 });

  await page
    .locator('#chat-dock')
    .getByRole('button', { name: 'New chat', exact: true })
    .click();
  const draft = page
    .getByRole('region', { name: 'New chat', exact: true })
    .getByRole('form', { name: 'Start work' });
  // The right agent and model are preselected: the start composer's Agent
  // chip names both, and its project chip the context they resolve in.
  await expect(
    await runSetupControl(draft, (panel) =>
      panel.getByRole('button', {
        name: 'Agent: Station · Llama3.2',
        exact: true,
      }),
    ),
  ).toBeVisible({ timeout: 10_000 });
  await expect(draft.getByRole('button', { name: /^Project: / })).toBeVisible();
  await closeRunSetup(page);
  await draft
    .getByRole('textbox', { name: 'What would you like done?', exact: true })
    .fill(options.firstMessage);
  await draft.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('region', { name: 'New chat' })).toHaveCount(0);
  await waitForMockOrchestrationSse(page);
  if (options.answerWith) {
    const requests = options.answerWith;
    await expect
      .poll(() =>
        requests.some((request) => request.message === options.firstMessage),
      )
      .toBe(true);
    const threadId = requests.find(
      (request) => request.message === options.firstMessage,
    )?.conversationId;
    expect(threadId).toBeTruthy();
    await emitDefaultReply(
      page,
      threadId!,
      'turn-open-1',
      options.firstMessage,
      'Chat ready.',
    );
    await expect(
      page.locator('textarea[placeholder*="Write a message"]'),
    ).toBeVisible({ timeout: 10_000 });
  }
  // Check the accepted chat's reply trigger after the opening turn (#6559).
  await expect(
    page.locator('.chat-input .chat-controls-row').getByRole('button', {
      name: 'Agent & model: Station, Ollama, Llama3.2',
      exact: true,
    }),
  ).toBeVisible({ timeout: 10_000 });
}

async function emitDefaultReply(
  page: import('@playwright/test').Page,
  threadId: string,
  turnId = 'turn-default-1',
  prompt = 'say hi in 3 words',
  reply = 'Hi from Station!',
) {
  const event = (suffix: string, method: string, extra = {}) =>
    emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        eventId: `${turnId}-${suffix}`,
        provider: 'station-agent',
        threadId,
        turnId,
        createdAt: '2026-04-12T00:00:00Z',
        method,
        ...extra,
      },
    });

  await event('started', 'turn.started', { prompt });
  await event('delta', 'content.text-delta', {
    itemId: `item-${turnId}`,
    delta: reply,
  });
  await event('completed', 'turn.completed');
}

test.describe('Default agent workflow', () => {
  test('supports key slash commands and persists sent chats to history', async ({
    page,
  }) => {
    const { executionRequests } = await seedDefaultAgentRoutes(page);
    await openDefaultAgentSession(page, {
      firstMessage: 'open the chat',
      answerWith: executionRequests,
    });
    // The draft's Send is the only thing that has reached the engine so far.
    expect(executionRequests.map((request) => request.message)).toEqual([
      'open the chat',
    ]);

    const textarea = page.locator('textarea[placeholder*="Write a message"]');
    const sendButton = page.getByRole('button', { name: 'Send', exact: true });

    for (const [command, matcher] of [
      [
        '/mcp',
        /This chat’s agent doesn’t support MCP servers, so there are none to show/,
      ],
      [
        '/tools',
        /This chat’s agent doesn’t run tools, so there are none to list/,
      ],
      // Playbooks merged into Skills: `/prompts` is no longer a command at all
      // (the composer answers "Unknown command: /prompts"). The command that
      // lists the commands is `/commands`
      // (`src-ui/src/slashCommands/builtins.ts:70-115`), and with no custom
      // commands and no command skills seeded it says so.
      ['/commands', /No commands defined/],
    ] as const) {
      await closeRunSetup(page);
      await textarea.fill(command);
      await sendButton.click();
      await expect(page.locator('body')).toContainText(matcher);
    }

    // Slash commands are answered locally: none of them reached the engine.
    expect(executionRequests.map((request) => request.message)).toEqual([
      'open the chat',
    ]);

    await closeRunSetup(page);
    await textarea.fill('say hi in 3 words');
    await sendButton.click();
    await expect
      .poll(() =>
        executionRequests.some(
          (request) => request.message === 'say hi in 3 words',
        ),
      )
      .toBe(true);
    const threadId = executionRequests.find(
      (request) => request.message === 'say hi in 3 words',
    )?.conversationId;
    expect(threadId).toBeTruthy();
    await emitDefaultReply(page, threadId!);
    await expect(page.locator('body')).toContainText('Hi from Station!');

    await page.route(
      `**/api/orchestration/conversations/${encodeURIComponent(threadId!)}/usage-tree`,
      (route) =>
        route.fulfill(
          json({
            success: true,
            data: buildThreadUsageTree({
              conversationId: threadId!,
              threadId: threadId!,
              provider: 'ollama',
              receipts: [],
              subagents: [],
              delegates: [],
            }),
          }),
        ),
    );
    const pathnameBeforeUsage = new URL(page.url()).pathname;
    await closeRunSetup(page);
    await textarea.fill('/usage');
    await sendButton.click();
    await expect(page).toHaveURL(
      (url) => url.pathname === `/usage/${encodeURIComponent(threadId!)}`,
    );
    // At this width the chat's inspector lies over the chat, as a dialog.
    const usage = page
      .getByRole('dialog', { name: 'Details', exact: true })
      .getByRole('region', { name: 'Usage', exact: true });
    await expect(
      usage.getByRole('heading', { name: 'This chat used', exact: true }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Close inspector', exact: true })
      .click();
    await expect(usage).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL((url) => url.pathname === pathnameBeforeUsage);

    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    await closeRunSetup(page);
    await textarea.fill('/clear');
    await sendButton.click();
    await expect(
      transcript.getByText(
        '/clear isn’t a Station command. Use /new for a new chat.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      transcript.getByText('Hi from Station!', { exact: true }),
    ).toBeVisible();

    await textarea.fill('/new');
    await sendButton.click();
    const newChat = page.getByRole('region', { name: 'New chat', exact: true });
    await expect(
      newChat.getByRole('textbox', { name: 'What would you like done?' }),
    ).toHaveValue('');
    expect(executionRequests.map((request) => request.message)).toEqual([
      'open the chat',
      'say hi in 3 words',
    ]);

    await expect(
      page
        .getByRole('complementary', { name: 'Chats' })
        .locator('.inbox-row')
        .getByRole('button', { name: /^open the chat Station / }),
    ).toHaveCount(1);
  });

  test('#749 resolves one runtime inventory row before opening and revalidates it after reload', async ({
    page,
  }) => {
    const conversationId = 'conversation-authoritative-open';
    const currentSessionId = `${conversationId}:child:2`;
    await seedDefaultAgentRoutes(page, {
      inventorySource: 'runtime',
      initialConversations: [
        {
          id: conversationId,
          resourceId: 'station',
          userId: 'casey',
          title: 'Authoritative conversation',
          createdAt: '2026-04-12T00:00:00Z',
          updatedAt: '2026-04-12T00:00:10Z',
        },
      ],
      initialMessagesByConversation: {
        [conversationId]: [
          {
            role: 'user',
            parts: [{ type: 'text', text: 'What does this stand on?' }],
          },
          {
            role: 'assistant',
            parts: [{ type: 'text', text: 'The recorded basis.' }],
          },
        ],
      },
    });

    let openRequests = 0;
    await page.route(
      `**/api/conversations/${conversationId}/open`,
      async (route) => {
        openRequests += 1;
        await route.fulfill(
          json({
            success: true,
            data: {
              status: 'resolved',
              conversation: {
                id: conversationId,
                source: 'runtime',
                agentSlug: 'station',
                projectSlug: 'default',
                title: 'Authoritative conversation',
                createdAt: '2026-04-12T00:00:00Z',
                updatedAt: '2026-04-12T00:00:10Z',
                messageCount: 2,
                mutable: false,
                answerability: { answerable: true },
              },
              currentSessionId,
              execution: {
                sessionId: currentSessionId,
                agentId: 'station',
                provider: 'station-agent',
                model: DEFAULT_AGENT.model,
              },
              transcript: {
                available: true,
                owner: 'runtime',
                messageCount: 2,
              },
              canContinue: true,
              answerability: { answerable: true },
              recoveryActions: [],
            },
          }),
        );
      },
    );
    await page.route('**/api/orchestration/sessions/read-model', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              threadId: currentSessionId,
              provider: 'ollama',
              status: 'ready',
              lifecycleState: 'idle',
              controlMode: 'station-owned',
              answerability: { answerable: true },
              isLoaded: true,
              isPersisted: true,
              eventCount: 2,
              createdAt: '2026-04-12T00:00:00Z',
              updatedAt: '2026-04-12T00:00:10Z',
            },
          ],
        }),
      ),
    );
    await page.route(
      `**/api/orchestration/conversations/${conversationId}/event-window**`,
      (route) =>
        route.fulfill(
          json({
            success: true,
            data: {
              protocolVersion: 1,
              conversationId,
              currentSessionId,
              sessionLineage: [
                {
                  sessionId: currentSessionId,
                  agentSlug: 'station',
                  agentDisplayName: 'Station',
                },
              ],
              handoffs: [],
              contextBoundaries: [],
              events: [
                {
                  sequence: 1,
                  event: {
                    eventId: 'authoritative-open-started',
                    provider: 'ollama',
                    threadId: currentSessionId,
                    turnId: 'authoritative-open-turn',
                    createdAt: '2026-04-12T00:00:00Z',
                    method: 'turn.started',
                    prompt: 'What does this stand on?',
                  },
                },
                {
                  sequence: 2,
                  event: {
                    eventId: 'authoritative-open-completed',
                    provider: 'ollama',
                    threadId: currentSessionId,
                    turnId: 'authoritative-open-turn',
                    createdAt: '2026-04-12T00:00:01Z',
                    method: 'turn.completed',
                    outputText: 'The recorded basis.',
                    finishReason: 'stop',
                  },
                },
              ],
              hasMore: false,
              watermark: 2,
            },
          }),
        ),
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await openDefaultAgentSession(page);
    await dragDockTo(page, 'right');
    const dock = page.locator('#chat-dock');
    const more = dock.getByRole('button', { name: /^More dock actions/ });
    const picker = page.getByRole('dialog', { name: 'Open chat' });
    const row = picker.getByRole('button', {
      name: /Authoritative conversation/,
    });
    const savedPlacement = () =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('station-device-settings-v1') ?? '{}')
            .values?.dockSlotPlacement,
      );
    await expect(dock).toHaveClass(/chat-dock--right/);
    await expect.poll(savedPlacement).toBe('right');
    await more.click();
    await page.getByRole('menuitem', { name: /^Open chat…/ }).press('Enter');
    await expect(row).toBeVisible();
    await row.hover();
    expect(
      await contrastRatio(row.getByText('2 messages', { exact: true })),
    ).toBeGreaterThanOrEqual(4.5);
    await expect(dock).toHaveClass(/chat-dock--right/);
    await expect.poll(savedPlacement).toBe('right');
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(more).toBeFocused();
    await more.press('Enter');
    await page.getByRole('menuitem', { name: /^Open chat…/ }).click();
    await row.press('Enter');

    await expect(picker).not.toBeVisible();
    await expect
      .poll(() => openRequests, { message: 'authoritative open request' })
      .toBe(1);
    await expect(page.getByText('The recorded basis.')).toBeVisible();
    await expect(
      page.locator('textarea[placeholder*="Write a message"]'),
    ).toBeEnabled();
    await expect(page.getByText(/is read-only/)).toHaveCount(0);

    await expect.poll(savedPlacement).toBe('right');
    await page.reload();
    await expect(dock).toHaveClass(/chat-dock--right/);
    await expect.poll(savedPlacement).toBe('right');
    await expect
      .poll(() => openRequests, { message: 'reload revalidation request' })
      .toBeGreaterThanOrEqual(2);
    await expect(
      page.locator('textarea[placeholder*="Write a message"]'),
    ).toBeEnabled();
    await expect(page.getByText(/is read-only/)).toHaveCount(0);
  });

  test('keeps a refused follow-up visible with its failure and recovery actions', async ({
    page,
  }) => {
    const { executionRequests } = await seedDefaultAgentRoutes(page, {
      failAfterRequests: 1,
    });
    // The draft's Send opens the chat and succeeds; the failing send is the
    // follow-up typed into the dock's own composer.
    await openDefaultAgentSession(page, {
      firstMessage: 'open the chat',
      answerWith: executionRequests,
    });

    const textarea = page.locator('textarea[placeholder*="Write a message"]');
    await closeRunSetup(page);
    await textarea.fill('trigger failure');
    const refusal = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/orchestration/chat' &&
        response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const refused = await refusal;
    expect(refused.status()).toBe(500);
    expect(refused.request().postDataJSON()).toMatchObject({
      conversationId: executionRequests[0].conversationId,
      message: 'trigger failure',
    });
    expect(await refused.json()).toMatchObject({
      success: false,
      error: 'Synthetic provider failure',
    });
    const failed = page
      .getByRole('log', { name: 'Conversation transcript' })
      .getByRole('article')
      .filter({ hasText: 'trigger failure' });
    await expect(
      failed.getByRole('status').filter({ hasText: /^Not sent$/ }),
    ).toBeVisible();
    await expect(
      failed.getByRole('button', { name: 'Send now' }),
    ).toBeEnabled();
    await expect(failed.getByRole('button', { name: 'Discard' })).toBeEnabled();
    await failed.getByText('Details', { exact: true }).click();
    await expect(failed.locator('details[open]')).toContainText(
      'Synthetic provider failure',
    );
    await expect(textarea).toHaveValue('trigger failure');
    expect(executionRequests.map((request) => request.message)).toEqual([
      'open the chat',
      'trigger failure',
    ]);
  });

  const rawBedrockFailure =
    'AccessDeniedException: User is not authorized to perform: bedrock:InvokeModel';
  for (const failure of [
    {
      name: 'renders one safe failure card when a persisted Station turn is reopened',
      code: 'station_agent_turn_failed',
      title: 'This turn did not complete',
      body: 'The Station agent could not finish this turn.',
    },
    {
      name: 'translates an uncoded persisted Bedrock access failure',
      code: undefined,
      title: 'Model is not enabled for this account/region',
      body: "This model isn't enabled for your AWS account in the selected region yet.",
    },
  ])
    test(failure.name, async ({ page }) => {
      const conversationId = 'conv-failed';
      const marker = failure.code ? `CHAT_ERROR:${failure.code}` : 'CHAT_ERROR';
      await seedDefaultAgentRoutes(page, {
        inventorySource: 'runtime',
        initialConversations: [
          {
            id: conversationId,
            resourceId: 'station',
            userId: 'casey',
            title: 'Failed Chat',
            createdAt: '2026-04-12T00:00:00Z',
            updatedAt: '2026-04-12T00:00:10Z',
          },
        ],
        initialMessagesByConversation: {
          [conversationId]: [
            {
              role: 'user',
              parts: [{ type: 'text', text: 'trigger failure' }],
            },
            {
              role: 'user',
              parts: [
                {
                  type: 'text',
                  text: `[SYSTEM_EVENT] [${marker}] ${rawBedrockFailure}`,
                },
              ],
            },
          ],
        },
      });
      const event = {
        provider: 'station-agent',
        threadId: conversationId,
        turnId: 'failed-bedrock-turn',
      };
      await mockRuntimeConversation(page, {
        id: conversationId,
        agentSlug: 'station',
        title: 'Failed Chat',
        projectSlug: 'default',
        provider: 'station-agent',
        model: DEFAULT_AGENT.model,
        canContinue: true,
        turns: () => [
          [
            {
              ...event,
              eventId: 'bedrock-started',
              method: 'turn.started',
              createdAt: '2026-04-12T00:00:00Z',
              prompt: 'trigger failure',
            },
            {
              ...event,
              eventId: 'bedrock-error',
              method: 'runtime.error',
              createdAt: '2026-04-12T00:00:10Z',
              severity: 'error',
              ...(failure.code ? { code: failure.code } : {}),
              message: rawBedrockFailure,
            },
          ],
        ],
      });
      await page.route('**/api/orchestration/sessions/read-model', (route) =>
        route.fulfill(
          json({
            success: true,
            data: [
              {
                threadId: conversationId,
                conversationId,
                assignedAgentSlug: 'station',
                projectSlug: 'default',
                displayTitle: 'Failed Chat',
                provider: 'station-agent',
                status: 'failed',
                lifecycleState: 'idle',
                controlMode: 'station-owned',
                answerability: { answerable: true },
                isLoaded: true,
                isPersisted: true,
                eventCount: 2,
                createdAt: '2026-04-12T00:00:00Z',
                updatedAt: '2026-04-12T00:00:10Z',
              },
            ],
          }),
        ),
      );
      await page.addInitScript(() => {
        localStorage.setItem(
          'station-connect-connections',
          JSON.stringify([
            {
              id: 'c1',
              name: 'Dev Server',
              url: window.location.origin,
              lastConnected: Date.now(),
            },
          ]),
        );
        localStorage.setItem('station-connect-connections-active', 'c1');
        localStorage.setItem('lastProject', 'default');
        localStorage.removeItem('recentAgents');
      });
      await page.goto('/?dock=open');
      await page.getByRole('button', { name: /^More dock actions/ }).click();
      await page.getByRole('menuitem', { name: /^Open chat…/ }).press('Enter');
      // The search in the list of chats, which holds them all.
      const list = page.getByRole('complementary', {
        name: 'Chats',
        exact: true,
      });
      await expect(
        list.getByRole('searchbox', { name: 'Search chats' }),
      ).toBeFocused();
      const row = list.getByRole('button', { name: /^Failed Chat\b/ });
      await expect(row).toBeVisible();
      await row.click();

      const transcript = page.getByRole('log', {
        name: 'Conversation transcript',
      });
      await expect(transcript).toContainText('trigger failure');
      await expect(
        transcript.getByText(failure.title, { exact: true }),
      ).toHaveCount(1);
      await expect(
        transcript.getByText(failure.body, { exact: true }),
      ).toHaveCount(1);
      if (!failure.code)
        await expect(transcript).toContainText('AWS Bedrock console');
      await expect(
        transcript.getByRole('button', { name: 'Send again', exact: true }),
      ).toBeVisible();
      await expect(
        transcript.getByRole('button', {
          name: 'Troubleshoot this',
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.locator('body')).not.toContainText(
        'AccessDeniedException',
      );
    });

  test('supports history rename, delete, and clear-all flows', async ({
    page,
  }) => {
    await seedDefaultAgentRoutes(page, {
      initialConversations: [
        {
          id: 'conv-a',
          resourceId: 'default',
          userId: 'casey',
          title: 'Alpha Chat',
          canRename: true,
          createdAt: '2026-04-12T00:00:00Z',
          updatedAt: '2026-04-12T00:00:10Z',
        },
        {
          id: 'conv-b',
          resourceId: 'default',
          userId: 'casey',
          title: 'Beta Chat',
          canRename: true,
          createdAt: '2026-04-12T00:00:00Z',
          updatedAt: '2026-04-12T00:00:05Z',
        },
      ],
    });
    await page.addInitScript(() => {
      localStorage.setItem(
        'station-connect-connections',
        JSON.stringify([
          {
            id: 'c1',
            name: 'Dev Server',
            url: window.location.origin,
            lastConnected: Date.now(),
          },
        ]),
      );
      localStorage.setItem('station-connect-connections-active', 'c1');
      localStorage.setItem('lastProject', 'default');
      localStorage.removeItem('recentAgents');
    });
    await page.goto('/?dock=open');
    const list = page.getByRole('complementary', { name: 'Chats' });
    const row = (title: string) =>
      list.locator('.inbox-row').filter({ hasText: title });
    await expect(row('Alpha Chat')).toBeVisible({ timeout: 15_000 });
    await expect(row('Beta Chat')).toBeVisible();

    const act = async (title: string, action: string) => {
      await row(title).hover();
      await row(title)
        .getByRole('button', { name: `Actions for ${title}` })
        .click();
      await page.getByRole('menuitem', { name: action, exact: true }).click();
    };
    await closeRunSetup(page);
    await act('Alpha Chat', 'Rename…');
    const rename = page.getByRole('dialog', { name: 'Rename chat' });
    await rename.getByLabel('Chat name').fill('Renamed Chat');
    await rename.getByRole('button', { name: 'Save' }).click();
    await expect(row('Renamed Chat')).toBeVisible();
    await expect(row('Alpha Chat')).toHaveCount(0);

    await act('Beta Chat', 'Delete chat…');
    const ask = page.getByRole('alertdialog', { name: 'Delete “Beta Chat”?' });
    await expect(ask).toContainText('This can’t be undone.');
    await ask.getByRole('button', { name: 'Delete chat', exact: true }).click();
    await expect(row('Beta Chat')).toHaveCount(0);
    await expect(row('Renamed Chat')).toBeVisible();
  });
});
