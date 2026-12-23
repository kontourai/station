import { agentId } from '@kontourai/station-contracts/agent-identity';
import { expect, type Locator, type Page } from '@playwright/test';
import { backgroundPaint, contrastRatio } from './helpers/color-contrast';
import { test } from './helpers/fixture-audit';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  openChatRegion,
  seedActiveChats,
  seedOrchestrationRoutes,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';
import { enableChatWorkspacePreview } from './helpers/station-shell-fixtures';

test.describe('Flow gate verdicts in session UI', () => {
  test.beforeEach(async ({ page }) => {
    await seedActiveChats(page, [
      {
        sessionId: 'session-1',
        conversationId: 'conv-1',
        // A different child or connection retires the prior Flow binding
        // when the conversation opens, even if its event has just arrived.
        currentSessionId: 'session-1',
        agentConnectionId: 'codex',
        executionMode: 'external',
        agentSlug: 'dev-agent',
        model: 'claude-sonnet',
        provider: 'codex',
        orchestrationSessionStarted: false,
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
          provider: 'codex',
          engineConnectionId: 'codex',
          model: 'claude-sonnet',
        },
      },
    });
  });

  async function checkContrast(
    page: Page,
    card: Locator,
    labels: Record<string, Locator>,
  ) {
    for (const theme of ['dark', 'light']) {
      await page.evaluate((name) => {
        document.documentElement.setAttribute('data-theme', name);
      }, theme);
      // The transcript can paint a gradient behind the card. Contrast measured
      // from ancestor colors alone cannot account for that backdrop.
      expect.soft((await backgroundPaint(card)).alpha, theme).toBe(1);
      for (const [label, text] of Object.entries(labels)) {
        await expect(text).toBeVisible();
        expect
          .soft(await contrastRatio(text), `${theme} ${label}`)
          .toBeGreaterThanOrEqual(4.5);
      }
    }
  }

  async function openAttachedRun(
    page: Page,
    binding: 'current' | 'unknown' = 'current',
  ) {
    const opened = page.waitForResponse('**/api/conversations/conv-1/open');
    await page.goto('/?dock=open&maximize=true&chat=conv-1');
    await openChatRegion(page);
    await waitForMockOrchestrationSse(page);
    expect(await (await opened).json()).toMatchObject({
      success: true,
      data: {
        currentSessionId: 'session-1',
        execution: { engineConnectionId: 'codex' },
      },
    });

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        eventId: 'session-started-1',
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-06-11T12:00:00.000Z',
        method: 'session.started',
        sessionId: 'session-1',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        eventId: 'flow-attached-1',
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-06-11T12:00:01.000Z',
        method: 'flow.run-attached',
        runId: 'session-thread-1',
        // Not `station-delivery`: that retired id is redacted to "Legacy delivery
        // checks" by `flowRunDisplayIdentity`
        // (`packages/contracts/src/flow-presentation.ts:1-17`), so the marker could
        // never print a run id. The redaction is covered a layer down by
        // `src-ui/src/__tests__/FlowRunAttachedMarker.test.tsx:27, 139`.
        definitionId: 'delivery-v2',
        cwd: '/tmp/test',
        resumed: false,
        currentStep: 'verify',
        freshness:
          binding === 'unknown'
            ? undefined
            : {
                lastEvaluatedAt: null,
                gateOutcomeCount: 0,
                evidenceCount: 0,
              },
      },
    });

    if (binding === 'unknown') return;
    // Flow-gated marker in the conversation plus session-level indicator.
    await expect(page.getByText(/Flow-gated session/)).toBeVisible();
    await expect(
      page.getByText('delivery-v2 · session-thread-1'),
    ).toBeVisible();
    await expect(page.getByText('Flow-gated', { exact: true })).toBeVisible();
  }

  test('a phone shows an unknown gate without clipping or claiming enforcement', async ({
    page,
  }) => {
    await enableChatWorkspacePreview(page);
    await openAttachedRun(page, 'unknown');
    await page.setViewportSize({ width: 390, height: 844 });
    const chip = page
      .locator('.chat-workspace-header')
      .getByText('Gate unknown', { exact: true });
    await expect(chip).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByText('Flow-attached session', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Evaluation state not reported/)).toBeVisible();
    await expect(page.getByText(/Flow-gated/)).toHaveCount(0);
  });

  test('the chat workspace header shows the attached run while reading the conversation', async ({
    page,
  }) => {
    await enableChatWorkspacePreview(page);
    await openAttachedRun(page);
    const header = page.locator('.chat-workspace-header');
    await expect(header.getByText('Flow-gated', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      header.getByText('Flow-gated', { exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await header.getByRole('button', { name: 'Back to Chats' }).click();
    await expect(header.getByText('Flow-gated', { exact: true })).toHaveCount(
      0,
    );
  });

  test('renders route-back guidance, a passing report and a block requiring an exception', async ({
    page,
  }) => {
    await openAttachedRun(page);
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        eventId: 'flow-verdict-route-back-1',
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-06-11T12:00:02.000Z',
        method: 'flow.gate-verdict',
        runId: 'session-thread-1',
        verdict: 'route-back',
        gateId: 'verify',
        summary: 'Verification gate failed.',
        nextAction: 'Fix the failing unit tests, then request completion.',
        missing: ['unit-test-report'],
        routeBackTo: 'implement',
        attempt: 2,
        maxAttempts: 3,
        currentStep: 'implement',
        freshness: {
          lastEvaluatedAt: '2026-06-11T12:00:02.000Z',
          gateOutcomeCount: 1,
          evidenceCount: 0,
        },
      },
    });

    const routed = page.getByRole('region', {
      name: 'Flow gate verdict: route-back',
    });
    await expect(
      routed.getByText('Fix the failing unit tests, then request completion.'),
    ).toBeVisible();
    await expect(routed.getByText('implement')).toBeVisible();
    const title = routed.getByText('Flow gate routed work back');
    const attempt = routed.getByText('attempt 2 of 3');
    const missing = routed.getByRole('listitem');
    await expect(missing).toHaveText('unit-test-report');
    await checkContrast(page, routed, { title, attempt, missing });

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        eventId: 'flow-verdict-pass-1',
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-06-11T12:00:03.000Z',
        method: 'flow.gate-verdict',
        runId: 'session-thread-1',
        verdict: 'pass',
        summary: 'All gates satisfied.',
        reportPaths: {
          json: '.kontourai/flow/runs/session-thread-1/report.json',
          markdown: '.kontourai/flow/runs/session-thread-1/report.md',
        },
        currentStep: 'release',
        freshness: {
          lastEvaluatedAt: '2026-06-11T12:00:03.000Z',
          gateOutcomeCount: 1,
          evidenceCount: 1,
        },
      },
    });

    const passed = page.getByRole('region', {
      name: 'Flow gate verdict: pass',
      exact: true,
    });
    await checkContrast(page, passed, {
      title: passed.getByText('Flow gate passed', { exact: true }),
    });
    await expect(
      passed.getByText('All gates satisfied.', { exact: true }),
    ).toBeVisible();
    await expect(
      passed.getByText('.kontourai/flow/runs/session-thread-1/report.md', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      passed.getByRole('button', {
        name: 'Copy Run report (markdown) path',
        exact: true,
      }),
    ).toBeVisible();

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        eventId: 'blocked-test',
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-06-11T12:00:04.000Z',
        method: 'flow.gate-verdict',
        runId: 'session-thread-1',
        verdict: 'block',
        summary: 'The policy review is missing.',
        missing: ['review'],
        exceptionRequired: true,
        currentStep: 'release',
      },
    });
    const blocked = page.getByRole('region', {
      name: 'Flow gate verdict: block',
      exact: true,
    });
    await expect(blocked.getByRole('listitem')).toHaveText('review');
    await checkContrast(page, blocked, {
      title: blocked.getByText('Flow gate blocked completion'),
      exception: blocked.getByText(
        'A human-accepted exception is required to proceed.',
      ),
    });
  });
});
