import { expect, test } from '@playwright/test';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  openChatRegion,
  seedActiveChats,
  seedOrchestrationRoutes,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';

test.describe('Orchestration Tool Activity Notifications', () => {
  test.beforeEach(async ({ page }) => {
    await seedActiveChats(page, [
      {
        sessionId: 'session-1',
        conversationId: 'conv-1',
        agentSlug: 'dev-agent',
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
      {
        sessionId: 'session-2',
        conversationId: 'conv-2',
        agentSlug: 'dev-agent',
        model: 'claude-sonnet',
        provider: 'codex',
        providerOptions: {
          reasoningEffort: 'medium',
          fastMode: false,
        },
        orchestrationSessionStarted: true,
        ephemeralMessages: [],
        inputHistory: [],
      },
    ]);
    await installMockOrchestrationSse(page);
    await seedOrchestrationRoutes(page, {
      conversations: [
        {
          id: 'conv-1',
          title: 'Foreground Chat',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messageCount: 0,
        },
        {
          id: 'conv-2',
          title: 'Background Chat',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messageCount: 0,
        },
      ],
      conversationLookups: {
        'conv-1': {
          id: 'conv-1',
          currentSessionId: 'session-1',
          agentSlug: 'dev-agent',
          projectSlug: 'dev',
          title: 'Foreground Chat',
        },
        'conv-2': {
          id: 'conv-2',
          currentSessionId: 'session-2',
          agentSlug: 'dev-agent',
          projectSlug: 'dev',
          title: 'Background Chat',
        },
      },
    });
  });

  // #3126 moved background tool outcomes from global toasts to the tool rows.
  test('background tool outcomes stay on their tool rows without global toasts', async ({
    page,
  }) => {
    await page.goto('/projects/dev/layouts/code?chat=conv-1');
    await openChatRegion(page);
    await waitForMockOrchestrationSse(page);

    for (const [index, { command, ...outcome }] of [
      {
        command: 'printf routine',
        status: 'success',
        output: { output: 'routine', exitCode: 0 },
      },
      {
        command: 'cat /fixture/denied',
        status: 'error',
        error: 'Permission denied',
      },
    ].entries()) {
      const event = {
        provider: 'codex',
        threadId: 'session-2',
        createdAt: `2026-04-05T12:00:0${7 + index}.000Z`,
        turnId: `turn-${index + 1}`,
      };
      const tool = {
        itemId: `tool-${index + 1}`,
        toolCallId: `tool-${index + 1}`,
        toolName: 'shell_exec',
      };
      await emitMockOrchestrationEvent(
        page,
        'orchestration:event',
        {
          event: {
            ...event,
            method: 'turn.started',
            prompt: `Check fixture tool ${index + 1}.`,
          },
        },
        { sequence: index * 4 + 1 },
      );
      await emitMockOrchestrationEvent(
        page,
        'orchestration:event',
        {
          event: {
            ...event,
            ...tool,
            method: 'tool.started',
            arguments: { command },
          },
        },
        { sequence: index * 4 + 2 },
      );
      await emitMockOrchestrationEvent(
        page,
        'orchestration:event',
        {
          event: { ...event, ...tool, method: 'tool.completed', ...outcome },
        },
        { sequence: index * 4 + 3 },
      );
      await emitMockOrchestrationEvent(
        page,
        'orchestration:event',
        {
          event: { ...event, method: 'turn.completed', finishReason: 'stop' },
        },
        { sequence: index * 4 + 4 },
      );
    }

    const foregroundReceipt =
      'The foreground stream processed the tool outcomes.';
    const foreground = {
      provider: 'codex',
      threadId: 'session-1',
      createdAt: '2026-04-05T12:00:09.000Z',
      turnId: 'foreground-receipt',
    };
    await emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          ...foreground,
          method: 'turn.started',
          prompt: 'Confirm status.',
        },
      },
      { sequence: 9 },
    );
    await emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          ...foreground,
          method: 'turn.completed',
          outputText: foregroundReceipt,
        },
      },
      { sequence: 10 },
    );
    await expect(
      page.getByRole('log', { name: 'Conversation transcript' }),
    ).toContainText(foregroundReceipt);
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('chat') === 'conv-1',
    );
    const toolToasts = page.locator('[data-testid^="toast-card"]').filter({
      hasText: 'Tool activity',
    });
    await expect(toolToasts).toHaveCount(0);
    await page.goto('/projects/dev/layouts/code?chat=conv-2');
    await openChatRegion(page);

    const transcript = page.getByRole('log', {
      name: 'Conversation transcript',
    });
    const success = transcript
      .locator('.tool-call')
      .filter({ hasText: 'printf routine' });
    const failed = transcript
      .locator('.tool-call')
      .filter({ hasText: 'cat /fixture/denied' });
    await expect(success.getByText('Failed', { exact: true })).toHaveCount(0);
    await expect(failed.getByText('Failed', { exact: true })).toBeVisible();
    await success.getByRole('button').click();
    await expect(
      success.getByText('{"output":"routine","exitCode":0}', { exact: true }),
    ).toBeVisible();
    await failed.getByRole('button').click();
    await expect(
      failed.getByText('Permission denied', { exact: true }),
    ).toBeVisible();
    await expect(toolToasts).toHaveCount(0);
  });
});
