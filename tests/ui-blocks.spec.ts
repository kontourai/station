import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { expect } from '@playwright/test';
import { foregroundMessageReceiptEnvelope } from './helpers/execution-receipt';
import { test } from './helpers/fixture-audit';
import {
  emitMockOrchestrationEvent,
  installMockOrchestrationSse,
  openChatRegion,
  seedActiveChats,
  seedOrchestrationRoutes,
  waitForMockOrchestrationSse,
} from './helpers/orchestration';

test.describe('Structured UI blocks', () => {
  test('renders card and table blocks from persisted conversation parts', async ({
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
    await installMockOrchestrationSse(page);
    await seedOrchestrationRoutes(page);
    await page.route('**/api/orchestration/commands', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: null }),
      }),
    );

    await page.goto('/projects/dev/layouts/code?chat=conv-1');
    await openChatRegion(page);
    await waitForMockOrchestrationSse(page);

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:00.000Z',
        method: 'turn.started',
        turnId: 'turn-1',
      },
    });

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:01.000Z',
        method: 'tool.started',
        turnId: 'turn-1',
        itemId: 'tool-1',
        toolCallId: 'tool-1',
        toolName: 'render_summary',
        arguments: {},
      },
    });

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:02.000Z',
        method: 'tool.completed',
        turnId: 'turn-1',
        itemId: 'tool-1',
        toolCallId: 'tool-1',
        toolName: 'render_summary',
        status: 'success',
        output: {
          uiBlocks: [
            {
              type: 'card',
              title: 'Build Summary',
              body: 'All checks passed',
              fields: [{ label: 'Coverage', value: '98%' }],
            },
            {
              type: 'table',
              title: 'Artifacts',
              columns: ['Name', 'Status'],
              rows: [['report.md', 'generated']],
            },
            {
              type: 'code',
              title: 'Snippet',
              caption: 'verify.sh',
              language: 'bash',
              code: 'npm run verify:static',
            },
          ],
        },
      },
    });

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:03.000Z',
        method: 'turn.completed',
        turnId: 'turn-1',
      },
    });

    await expect(page.getByText('Build Summary')).toBeVisible();
    await expect(page.getByText('All checks passed')).toBeVisible();
    await expect(page.getByText('Coverage')).toBeVisible();
    await expect(page.getByText('98%')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Artifacts' }),
    ).toBeVisible();
    await expect(page.getByText('report.md')).toBeVisible();
    await expect(page.getByText('generated')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Snippet' })).toBeVisible();
    await expect(page.getByText('verify.sh')).toBeVisible();
    await expect(page.getByText('npm run verify:static')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Build Summary')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Artifacts' }),
    ).toBeVisible();
  });

  test('retains form input across responsive reparenting and submits a tagged user turn', async ({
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
    await installMockOrchestrationSse(page);
    // A reopened current Session needs its server-owned execution binding;
    // transcript events and sessionStorage alone cannot authorize submission.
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

    // Capture the form submission's outgoing chat turn.
    let sentBody: string | null = null;
    let releaseResponse!: () => void;
    let markResponseFulfilled!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const responseFulfilled = new Promise<void>((resolve) => {
      markResponseFulfilled = resolve;
    });
    await page.route('**/api/orchestration/chat', async (route) => {
      sentBody = route.request().postData();
      await responseGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          foregroundMessageReceiptEnvelope({
            conversationId: 'conv-1',
            sessionId: 'session-1',
            agent: 'dev-agent',
            resolution: {
              provider: 'codex',
              engine: {
                kind: 'connection',
                connectionId: engineConnectionId('codex'),
              },
            },
          }),
        ),
      });
      markResponseFulfilled();
    });

    await page.goto('/projects/dev/layouts/code?chat=conv-1');
    await openChatRegion(page);
    await waitForMockOrchestrationSse(page);

    await emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          provider: 'codex',
          threadId: 'session-1',
          createdAt: '2026-04-05T12:00:00.000Z',
          method: 'turn.started',
          turnId: 'turn-1',
        },
      },
      { sequence: 1 },
    );
    await emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          provider: 'codex',
          threadId: 'session-1',
          createdAt: '2026-04-05T12:00:01.000Z',
          method: 'tool.completed',
          turnId: 'turn-1',
          itemId: 'tool-f',
          toolCallId: 'tool-f',
          toolName: 'render_component',
          status: 'success',
          output: {
            uiBlock: {
              type: 'form',
              id: 'gate-approve',
              title: 'Approve gate',
              submitLabel: 'Approve',
              fields: [
                {
                  name: 'reviewer',
                  label: 'Reviewer',
                  type: 'text',
                  required: true,
                },
                { name: 'sign_off', label: 'Sign off', type: 'checkbox' },
              ],
            },
          },
        },
      },
      { sequence: 2 },
    );

    await expect(
      page.getByRole('heading', { name: 'Approve gate', exact: true }),
    ).toBeVisible();
    // Scope controls to the rendered form block: the composer's approval-mode
    // chip also has an accessible name starting "Approv…", so a page-wide
    // button lookup is ambiguous and breaks whenever composer labels move.
    const gateForm = page.locator('form').filter({
      has: page.getByRole('heading', { name: 'Approve gate', exact: true }),
    });
    const approveButton = gateForm.getByRole('button', {
      name: 'Approve',
      exact: true,
    });

    // Required-field guard fires before any send.
    await approveButton.click();
    await expect(gateForm.getByText('"Reviewer" is required.')).toBeVisible();
    expect(sentBody).toBeNull();

    // Fill before settlement, then move Chat between its workspace pane and dock.
    const reviewer = gateForm.getByLabel('Reviewer');
    await reviewer.fill('casey');
    await gateForm.getByText('Sign off').click();
    await emitMockOrchestrationEvent(
      page,
      'orchestration:event',
      {
        event: {
          provider: 'codex',
          threadId: 'session-1',
          createdAt: '2026-04-05T12:00:02.000Z',
          method: 'turn.completed',
          turnId: 'turn-1',
        },
      },
      { sequence: 3 },
    );
    await expect(page.locator('.streaming-message')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileDock = page.getByRole('region', {
      name: 'Chat dock',
      exact: true,
    });
    await expect(
      mobileDock.getByRole('button', {
        name: 'Switch tool, current: Chat',
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      mobileDock.getByRole('heading', { name: 'Approve gate', exact: true }),
    ).toBeVisible();
    const notifications = page.getByRole('button', {
      name: /^Dismiss notifications/,
    });
    if (await notifications.isVisible()) await notifications.click();
    await expect(gateForm).toBeVisible();
    await expect(reviewer).toHaveValue('casey');
    await expect(gateForm.getByLabel('Sign off')).toBeChecked();
    try {
      await approveButton.click();
      // The pending send locks the form; acknowledgement alone marks it Submitted.
      await expect(
        gateForm.getByRole('button', { name: 'Sending…' }),
      ).toBeVisible();
      await expect.poll(() => sentBody).not.toBeNull();
      const turn = JSON.parse(sentBody as unknown as string).message as string;
      expect(turn).toContain('Submitted form "Approve gate":');
      expect(turn).toContain('- Reviewer: casey');
      expect(turn).toContain('- Sign off: yes');
      expect(turn).toContain('__stationFormSubmission');
      expect(turn).toContain('"reviewer": "casey"');
    } finally {
      releaseResponse();
    }
    await responseFulfilled;
    await expect(
      gateForm.getByRole('button', { name: 'Submitted' }),
    ).toBeVisible();
  });

  // archive#1399 — a claiming table block with
  // no `derivedFrom` — exactly the `render_summary` shape used in the first
  // test above, from a tool that is NOT `render_component` — must render
  // the visible "Unattested" badge, never silently as if checked.
  test('a claiming table block with no derivedFrom renders the Unattested badge', async ({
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
    await installMockOrchestrationSse(page);
    await seedOrchestrationRoutes(page);

    await page.goto('/projects/dev/layouts/code?chat=conv-1');
    await openChatRegion(page);
    await waitForMockOrchestrationSse(page);

    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:00.000Z',
        method: 'turn.started',
        turnId: 'turn-1',
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:01.000Z',
        method: 'tool.completed',
        turnId: 'turn-1',
        itemId: 'tool-2',
        toolCallId: 'tool-2',
        toolName: 'render_summary',
        status: 'success',
        output: {
          uiBlocks: [
            {
              type: 'table',
              title: 'Artifacts',
              columns: ['Name', 'Status'],
              rows: [['report.md', 'generated']],
              // Deliberately no derivedFrom — the fabricated-claim case.
            },
          ],
        },
      },
    });
    await emitMockOrchestrationEvent(page, 'orchestration:event', {
      event: {
        provider: 'codex',
        threadId: 'session-1',
        createdAt: '2026-04-05T12:00:02.000Z',
        method: 'turn.completed',
        turnId: 'turn-1',
      },
    });

    await expect(
      page.getByRole('heading', { name: 'Artifacts' }),
    ).toBeVisible();
    await expect(page.getByText('Unattested')).toBeVisible();
  });
});
