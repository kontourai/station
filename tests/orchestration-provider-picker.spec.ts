import { expect, test } from '@playwright/test';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import {
  openChatRegion,
  seedActiveChats,
  seedOrchestrationRoutes,
} from './helpers/orchestration';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';

test.describe('Orchestration Execution Settings', () => {
  test.beforeEach(async ({ page }) => {
    await seedOrchestrationRoutes(page);
    await page.route('**/api/orchestration/commands', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: null }),
      }),
    );
  });

  test('opens delivery settings for an active chat without triggering onboarding', async ({
    page,
  }) => {
    await seedActiveChats(page, [
      {
        sessionId: 'session-1',
        conversationId: 'conv-1',
        agentSlug: 'dev-agent',
        model: 'claude-sonnet',
        provider: 'bedrock',
        providerOptions: {},
        orchestrationSessionStarted: false,
        ephemeralMessages: [],
        inputHistory: [],
      },
    ]);
    const status = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/system/status',
    );
    await page.goto('/projects/dev/layouts/code?chat=conv-1');
    await status;

    // The status was read and the dock is up.
    const dockActions = page.getByRole('button', { name: 'More dock actions' });
    await expect(dockActions).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Chat settings is the bar's gear, beside ⋯.
    await page
      .getByRole('button', { name: 'Chat settings', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Chat settings' }),
    ).toBeVisible();
    const delivery = page.getByRole('combobox', { name: 'Answer delivery' });
    await delivery.selectOption({ label: 'Reveal text at a steady pace' });
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page
      .getByRole('button', { name: 'Chat settings', exact: true })
      .click();
    await expect(delivery.locator('option:checked')).toHaveText(
      'Reveal text at a steady pace',
    );
  });

  test('round-trips persisted provider options through foreground execution', async ({
    page,
  }) => {
    const executionRequests: Array<Record<string, unknown>> = [];
    const model = 'gpt-5.3-codex';
    const providerOptions = { reasoningEffort: 'xhigh', fastMode: true };
    await seedActiveChats(page, [
      {
        sessionId: 'session-1',
        conversationId: 'conv-1',
        agentSlug: 'dev-agent',
        model,
        requestedModel: model,
        requestedProviderOptions: providerOptions,
        agentConnectionId: 'codex',
        executionMode: 'external',
        provider: 'codex',
        projectSlug: 'dev',
        providerOptions: {
          reasoningEffort: 'xhigh',
          fastMode: true,
        },
        orchestrationSessionStarted: false,
        ephemeralMessages: [],
        inputHistory: [],
      },
    ]);
    await mockRuntimeConversation(page, {
      id: 'conv-1',
      agentSlug: 'dev-agent',
      title: 'Dev Agent Chat',
      projectSlug: 'dev',
      provider: 'codex',
      model,
      canContinue: true,
      turns: () => [],
    });
    const agent = {
      slug: 'dev-agent',
      name: 'Dev Agent',
      execution: { agentConnectionId: 'codex' },
    };
    await page.route('**/api/agents', (route) =>
      route.fulfill({ json: { success: true, data: [agent] } }),
    );
    await page.route('**/api/agents/dev-agent', (route) =>
      route.fulfill({ json: { success: true, data: agent } }),
    );
    await page.route('**/api/connections/agents', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            agentConnectionFixture({
              id: 'codex',
              name: 'Codex',
              type: 'codex',
              kind: 'agent',
              enabled: true,
              status: 'ready',
              config: { engineId: 'codex' },
              runtimeCatalog: {
                source: 'live',
                models: [
                  {
                    id: model,
                    name: model,
                    originalId: model,
                    capabilities: {
                      supportsEffort: true,
                      supportedEffortLevels: ['xhigh'],
                      supportsFastMode: true,
                    },
                  },
                ],
                builtInModels: [],
              },
            }),
          ],
        },
      }),
    );
    await page.route('**/api/orchestration/chat', async (route) => {
      const request = route.request().postDataJSON() as Record<string, unknown>;
      executionRequests.push(request);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          foregroundMessageReceiptEnvelope({
            conversationId: String(request.conversationId ?? 'conv-1'),
            agent: 'dev-agent',
          }),
        ),
      });
    });

    await page.goto('/projects/dev/layouts/code?chat=conv-1');
    await openChatRegion(page);

    await page.getByPlaceholder(/^Type a message/).fill('Inspect the repo');
    await page.getByRole('button', { name: 'Send', exact: true }).click();

    await expect.poll(() => executionRequests.length).toBe(1);
    expect(executionRequests[0]).toMatchObject({
      conversationId: 'conv-1',
      message: 'Inspect the repo',
      target: {
        agent: 'dev-agent',
        workspace: { kind: 'project', projectSlug: 'dev' },
        model: {
          override: model,
          options: {
            effort: 'xhigh',
            fastMode: true,
          },
        },
      },
    });
  });
});
