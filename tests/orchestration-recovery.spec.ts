import { agentId } from '@kontourai/station-contracts/agent-identity';
import { expect, test } from '@playwright/test';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  openChatRegion,
  seedActiveChats,
  seedOrchestrationRoutes,
} from './helpers/orchestration';

test.describe('Orchestration Recovery', () => {
  test.beforeEach(async ({ page }) => {
    await installMockOrchestrationSse(page);
    await seedOrchestrationRoutes(page);
    await page.route('**/api/connections/agents', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            agentConnectionFixture({
              id: 'codex',
              type: 'codex',
              name: 'Codex',
              runtimeCatalog: {
                source: 'live',
                models: [
                  {
                    id: 'gpt-5-codex',
                    originalId: 'gpt-5-codex',
                    name: 'GPT-5 Codex',
                    capabilities: {
                      supportsEffort: true,
                      supportedEffortLevels: ['medium', 'high'],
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
  });

  test('keeps a restored conversation binding after snapshot reconciliation', async ({
    page,
  }) => {
    const executionRequests: Array<Record<string, unknown>> = [];
    await seedActiveChats(page, [
      {
        sessionId: 'session-restore',
        currentSessionId: 'session-restore',
        conversationId: 'conv-restore',
        agentSlug: 'dev-agent',
        model: 'gpt-5',
        provider: 'codex',
        agentConnectionId: 'codex',
        projectSlug: 'dev',
        providerOptions: { reasoningEffort: 'medium' },
        requestedModel: 'gpt-5-codex',
        requestedModelSource: 'session override',
        requestedProviderOptions: { reasoningEffort: 'medium' },
        orchestrationSessionStarted: false,
        ephemeralMessages: [],
        inputHistory: [],
      },
    ]);
    await seedOrchestrationRoutes(page, {
      conversations: [
        {
          id: 'conv-restore',
          title: 'Restored Chat',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
      conversationLookups: {
        'conv-restore': {
          id: 'conv-restore',
          currentSessionId: 'session-restore',
          agentSlug: 'dev-agent',
          projectSlug: 'dev',
          title: 'Restored Chat',
        },
      },
      executionBySession: {
        'session-restore': {
          sessionId: 'session-restore',
          agentId: agentId('dev-agent'),
          provider: 'codex',
          engineConnectionId: 'codex',
          model: 'gpt-5',
        },
      },
    });
    await page.route('**/api/orchestration/chat', async (route) => {
      const request = route.request().postDataJSON() as Record<string, unknown>;
      executionRequests.push(request);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          foregroundMessageReceiptEnvelope({
            conversationId: String(request.conversationId ?? ''),
            agent: 'dev-agent',
          }),
        ),
      });
    });

    await page.goto('/projects/dev/layouts/code?chat=conv-restore');
    await openChatRegion(page);
    await emitMockOrchestrationEvent(page, 'orchestration:snapshot', {
      sessions: [
        {
          provider: 'codex',
          threadId: 'session-restore',
          status: 'ready',
          model: 'gpt-5',
        },
      ],
    });

    await page.getByPlaceholder(/^Write a message/).fill('Resume work');
    await page.getByRole('button', { name: 'Send', exact: true }).click();

    await expect.poll(() => executionRequests.length).toBe(1);
    expect(executionRequests[0]).toMatchObject({
      conversationId: 'conv-restore',
      message: 'Resume work',
      target: {
        agent: 'dev-agent',
        // `environment` is deliberately absent here. `foregroundMessageDispatch.ts:38-59`
        // makes it EXCLUSIVE with `workspace`: a turn bound to a project sends
        // `workspace: { kind: 'project', ... }` and no environment, and only an
        // unbound turn carries `environment: { kind: 'current' }`. This fixture
        // seeds `projectSlug: 'dev'`, so asserting both was asserting a payload
        // the client cannot produce.
        //
        // The exclusivity itself is not re-asserted here — it is owned a layer
        // down, by `src-ui/src/__tests__/useActiveChatSessionMessaging.test.ts`
        // (project case: `expect(input.target).not.toHaveProperty('environment')`)
        // and `src-ui/src/hooks/orchestration/__tests__/queueDrain.test.ts`
        // (unbound case: it still carries it). What needs a browser, and stays
        // here, is that the persisted selection reaches the dispatch at all.
        workspace: { kind: 'project', projectSlug: 'dev' },
        model: {
          override: 'gpt-5-codex',
          options: { effort: 'medium' },
        },
      },
    });
  });

  test('uses the persisted conversation binding when the snapshot lacks a session', async ({
    page,
  }) => {
    const executionRequests: Array<Record<string, unknown>> = [];
    await seedActiveChats(page, [
      {
        sessionId: 'session-closed',
        currentSessionId: 'session-closed',
        conversationId: 'conv-closed',
        agentSlug: 'dev-agent',
        model: 'gpt-5-codex',
        provider: 'codex',
        agentConnectionId: 'codex',
        projectSlug: 'dev',
        providerOptions: { reasoningEffort: 'high' },
        requestedModel: 'gpt-5-codex',
        requestedModelSource: 'session override',
        requestedProviderOptions: { reasoningEffort: 'high' },
        orchestrationSessionStarted: true,
        ephemeralMessages: [],
        inputHistory: [],
      },
    ]);
    await seedOrchestrationRoutes(page, {
      conversations: [
        {
          id: 'conv-closed',
          title: 'Closed Chat',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
      conversationLookups: {
        'conv-closed': {
          id: 'conv-closed',
          currentSessionId: 'session-closed',
          agentSlug: 'dev-agent',
          projectSlug: 'dev',
          title: 'Closed Chat',
        },
      },
      executionBySession: {
        'session-closed': {
          sessionId: 'session-closed',
          agentId: agentId('dev-agent'),
          provider: 'codex',
          engineConnectionId: 'codex',
          model: 'gpt-5-codex',
        },
      },
    });
    await page.route('**/api/orchestration/chat', async (route) => {
      const request = route.request().postDataJSON() as Record<string, unknown>;
      executionRequests.push(request);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          foregroundMessageReceiptEnvelope({
            conversationId: String(request.conversationId ?? ''),
            agent: 'dev-agent',
          }),
        ),
      });
    });

    await page.goto('/projects/dev/layouts/code?chat=conv-closed');
    await openChatRegion(page);
    await emitMockOrchestrationEvent(page, 'orchestration:snapshot', {
      sessions: [],
    });

    await page.getByPlaceholder(/^Write a message/).fill('Restart session');
    await page.getByRole('button', { name: 'Send', exact: true }).click();

    await expect.poll(() => executionRequests.length).toBe(1);
    expect(executionRequests[0]).toMatchObject({
      conversationId: 'conv-closed',
      message: 'Restart session',
      target: {
        agent: 'dev-agent',
        // `environment` is deliberately absent here. `foregroundMessageDispatch.ts:38-59`
        // makes it EXCLUSIVE with `workspace`: a turn bound to a project sends
        // `workspace: { kind: 'project', ... }` and no environment, and only an
        // unbound turn carries `environment: { kind: 'current' }`. This fixture
        // seeds `projectSlug: 'dev'`, so asserting both was asserting a payload
        // the client cannot produce.
        //
        // The exclusivity itself is not re-asserted here — it is owned a layer
        // down, by `src-ui/src/__tests__/useActiveChatSessionMessaging.test.ts`
        // (project case: `expect(input.target).not.toHaveProperty('environment')`)
        // and `src-ui/src/hooks/orchestration/__tests__/queueDrain.test.ts`
        // (unbound case: it still carries it). What needs a browser, and stays
        // here, is that the persisted selection reaches the dispatch at all.
        workspace: { kind: 'project', projectSlug: 'dev' },
        model: {
          override: 'gpt-5-codex',
          options: { effort: 'high' },
        },
      },
    });
  });
});
