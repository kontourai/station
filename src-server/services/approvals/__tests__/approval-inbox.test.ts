import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createElicitationCallback } from '../../../runtime/conversation/stream-orchestrator.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { ON_ACTIVITY_CARD_METADATA_KEY } from '../../notifications/delivery/card-alerted-categories.js';
import { NotificationService } from '../../notifications/notification-service.js';
import { EventBus } from '../../orchestration/event-bus.js';
import type { OrchestrationService } from '../../orchestration/orchestration-service.js';
import { RequestEventGuardError } from '../../orchestration/request-inspection.js';
import { AttentionProjectionService } from '../../projects/attention-projection.js';
import {
  ApprovalInboxNotificationProvider,
  wireApprovalInboxNotifications,
} from '../approval-inbox.js';
import { ApprovalRegistry } from '../approval-registry.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  approvalDuration: { record: vi.fn() },
  approvalInboxOps: { add: vi.fn() },
  approvalOps: { add: vi.fn() },
  attentionGateScanDuration: { record: vi.fn() },
  attentionProjectionLoads: { add: vi.fn() },
  attentionProjectionResults: { record: vi.fn() },
  notificationOps: { add: vi.fn() },
  jsonFileStoreWriteBytes: { record: vi.fn() },
}));

const logger = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
};

/**
 * Approval-inbox observations exercise the provider's ordering and action
 * contract. They retain the real durable notification document, but not the
 * process-birth-aware cross-process lock: that infrastructure is covered by
 * NotificationService's lock tests and can transiently be unavailable to a
 * sandboxed Windows test worker. A lock-probe failure is deliberately caught
 * by `NotificationService.dispatch`; using it here turns an approval-law
 * observation into a silent, platform-dependent empty inbox.
 */
const acquireTestMutationLock = async () => async () => {};

describe('approval inbox notifications', () => {
  let bus: EventBus;
  let dir: string;
  let notificationService: NotificationService;

  async function emit(
    event: Parameters<EventBus['emit']>[0],
    data?: Parameters<EventBus['emit']>[1],
  ): Promise<void> {
    bus.emit(event, data);
    await notificationService.drainAsyncDispatch();
  }
  let approvalRegistry: ApprovalRegistry;
  let orchestrationService: Pick<
    OrchestrationService,
    | 'dispatch'
    | 'isEphemeralSession'
    | 'isReadOnlyAttachedSession'
    | 'readRequestOutcome'
    | 'resolveSessionProjectSlug'
    | 'readApprovalContentBinding'
  >;
  let provider: ApprovalInboxNotificationProvider;

  test('an external transcript request never raises an approval notification', async () => {
    vi.mocked(orchestrationService.isReadOnlyAttachedSession).mockReturnValue(
      true,
    );
    await emit('orchestration:event', {
      event: {
        eventId: 'external-request',
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        provider: 'codex',
        threadId: 'external-thread',
        turnId: 'external-turn',
        requestId: 'external-approval',
        requestType: 'approval',
        title: 'External approval',
      },
    });
    expect(await notificationService.list()).toEqual([]);
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'approval-inbox-'));
    bus = new EventBus();
    notificationService = new NotificationService(bus, dir, 999_999, {
      acquireMutationLock: acquireTestMutationLock,
    });
    approvalRegistry = new ApprovalRegistry(logger, { eventBus: bus });
    orchestrationService = {
      dispatch: vi
        .fn<OrchestrationService['dispatch']>()
        .mockResolvedValue(undefined),
      // These tests exercise the LIVE bus path; the persisted log is not
      // what they are about, so the convergence sweep reads every request
      // as still open and leaves everything alone.
      readRequestOutcome: vi
        .fn<OrchestrationService['readRequestOutcome']>()
        .mockReturnValue({ state: 'undetermined' }),
      resolveSessionProjectSlug: vi
        .fn<OrchestrationService['resolveSessionProjectSlug']>()
        .mockReturnValue(undefined),
      isReadOnlyAttachedSession: vi
        .fn<OrchestrationService['isReadOnlyAttachedSession']>()
        .mockReturnValue(false),
      isEphemeralSession: vi
        .fn<OrchestrationService['isEphemeralSession']>()
        .mockReturnValue(false),
      // A stored request with nothing spilled: Allow is offered.
      readApprovalContentBinding: vi
        .fn<OrchestrationService['readApprovalContentBinding']>()
        .mockImplementation((threadId, requestId) => ({
          requestEventId: `event-${requestId}`,
          request: {
            eventId: `event-${requestId}`,
            provider: 'codex',
            threadId,
            createdAt: new Date().toISOString(),
            method: 'request.opened',
            requestId,
            requestType: 'approval',
            title: 'Needs approval',
          },
          bound: [],
          required: false,
          viewedContentDigest: `sha256-${'0'.repeat(64)}`,
        })),
    };
    provider = new ApprovalInboxNotificationProvider({
      approvalRegistry,
      orchestrationService,
    });
    notificationService.addProvider(provider);
    wireApprovalInboxNotifications(bus, provider, notificationService, logger);
    await notificationService.start();
  });

  afterEach(async () => {
    await notificationService.shutdown();
    rmSync(dir, { force: true, recursive: true });
  });

  test('creates actionable notifications for orchestration approvals', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        payload: { toolName: 'bash.exec' },
        provider: 'codex',
        requestId: 'req-1',
        requestType: 'approval',
        threadId: 'thread-1',
        title: 'Needs approval',
      },
    });

    const notifications = await notificationService.list();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toEqual(
      expect.objectContaining({
        category: 'approval-request',
        title: 'Needs approval',
        metadata: expect.objectContaining({
          sessionId: 'thread-1',
          sessionKind: 'runtime',
        }),
        actions: expect.arrayContaining([
          expect.objectContaining({ id: 'acceptForSession' }),
        ]),
      }),
    );

    await notificationService.action(notifications[0].id, 'acceptForSession');

    expect(orchestrationService.dispatch).toHaveBeenCalledWith({
      type: 'respondToRequest',
      threadId: 'thread-1',
      requestId: 'req-1',
      decision: 'acceptForSession',
    });
  });

  // docs/design/event-content-spill.md: a request whose gated call holds
  // spilled content (a Codex file change's diff) must be loaded before it
  // is allowed, so its card offers only Deny; opening it is the review.
  const fileChangeRequest = {
    createdAt: new Date().toISOString(),
    eventId: 'event-fc',
    method: 'request.opened' as const,
    payload: { itemId: 'item-fc', threadId: 'codex-thread' },
    provider: 'codex',
    requestId: 'req-fc',
    requestType: 'approval' as const,
    threadId: 'thread-fc',
    title: 'Approve file changes',
  };
  const needsLoad = () =>
    vi
      .mocked(orchestrationService.readApprovalContentBinding)
      .mockImplementation(() => ({
        requestEventId: 'event-fc',
        request: fileChangeRequest,
        bound: [],
        required: true,
        viewedContentDigest: `sha256-${'d'.repeat(64)}`,
      }));
  const cardLabels = async () =>
    (await notificationService.list())[0]!.actions?.map(
      (action) => action.label,
    );
  // What an open client is told: the action lists of every
  // `notification:updated` the bus carried, in order.
  const updatedActionLabels = () => {
    const seen: string[][] = [];
    bus.subscribe((message) => {
      if (message.event !== SERVER_EVENTS.NOTIFICATION_UPDATED) return;
      const actions = (message.data as { actions?: { label: string }[] })
        ?.actions;
      seen.push((actions ?? []).map((action) => action.label));
    });
    return seen;
  };

  test('offers only Deny when the request cannot be read back', async () => {
    vi.mocked(orchestrationService.readApprovalContentBinding).mockReturnValue(
      null,
    );
    await emit('orchestration:event', { event: fileChangeRequest });
    expect(await cardLabels()).toEqual(['Deny']);
  });

  test('a spilled bound call that arrives later turns the card into Deny only', async () => {
    await emit('orchestration:event', { event: fileChangeRequest });
    expect(await cardLabels()).toContain('Allow once');
    const updates = updatedActionLabels();
    needsLoad();
    // A call this request does not gate changes nothing.
    await emit('orchestration:event', {
      event: {
        eventId: 'start-other',
        provider: 'codex',
        threadId: 'thread-fc',
        createdAt: new Date().toISOString(),
        method: 'tool.started',
        toolCallId: 'item-other',
        toolName: 'apply_patch',
        spilledContent: { v: 1, count: 1, bytes: 40_000 },
      },
    });
    expect(await cardLabels()).toContain('Allow once');
    await emit('orchestration:event', {
      event: {
        eventId: 'start-fc',
        provider: 'codex',
        threadId: 'thread-fc',
        createdAt: new Date().toISOString(),
        method: 'tool.started',
        toolCallId: 'item-fc',
        itemId: 'item-fc',
        toolName: 'apply_patch',
        spilledContent: { v: 1, count: 1, bytes: 40_000 },
      },
    });
    expect(await cardLabels()).toEqual(['Deny']);
    // Open clients are told, so none keeps showing Allow.
    expect(updates).toEqual([['Deny']]);
  });

  test('an allow the server refuses for unloaded content leaves the card offering only Deny', async () => {
    await emit('orchestration:event', { event: fileChangeRequest });
    const [card] = await notificationService.list();
    const updates = updatedActionLabels();
    needsLoad();
    vi.mocked(orchestrationService.dispatch).mockRejectedValueOnce(
      new RequestEventGuardError(
        'request_content_not_loaded',
        'Load the full request before allowing it.',
      ),
    );
    await expect(
      notificationService.action(card!.id, 'accept'),
    ).rejects.toMatchObject({ code: 'request_content_not_loaded' });
    expect(await cardLabels()).toEqual(['Deny']);
    expect(updates).toEqual([['Deny']]);
    // Still answerable: Deny goes through.
    await notificationService.action(card!.id, 'decline');
    expect(orchestrationService.dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: 'req-fc', decision: 'decline' }),
    );
  });

  test('a refusal for another reason does not rewrite the card', async () => {
    await emit('orchestration:event', { event: fileChangeRequest });
    const [card] = await notificationService.list();
    // The binding would call for a load: only the refusal's code decides.
    needsLoad();
    vi.mocked(orchestrationService.dispatch).mockRejectedValueOnce(
      new RequestEventGuardError(
        'request_event_changed',
        'The request changed since it was shown.',
      ),
    );
    await expect(
      notificationService.action(card!.id, 'accept'),
    ).rejects.toMatchObject({ code: 'request_event_changed' });
    expect(await cardLabels()).toContain('Allow once');
  });

  test('a rewrite that races the request settling does not re-register the card', async () => {
    await emit('orchestration:event', { event: fileChangeRequest });
    const [card] = await notificationService.list();
    // Settled elsewhere between the binding read and the rewrite.
    await notificationService.markStatus(card!.id, 'actioned');
    needsLoad();
    const remember = vi.spyOn(provider, 'remember');
    await emit('orchestration:event', {
      event: {
        eventId: 'start-fc',
        provider: 'codex',
        threadId: 'thread-fc',
        createdAt: new Date().toISOString(),
        method: 'tool.started',
        toolCallId: 'item-fc',
        itemId: 'item-fc',
        toolName: 'apply_patch',
        spilledContent: { v: 1, count: 1, bytes: 40_000 },
      },
    });
    expect(remember).not.toHaveBeenCalled();
  });

  test('offers only Deny when the server binding needs a content load', async () => {
    needsLoad();
    emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        eventId: 'event-fc',
        method: 'request.opened',
        payload: { itemId: 'item-fc', threadId: 'codex-thread' },
        provider: 'codex',
        requestId: 'req-fc',
        requestType: 'approval',
        threadId: 'thread-fc',
        title: 'Approve file changes',
      },
    });
    await vi.waitFor(async () =>
      expect(await notificationService.list()).toHaveLength(1),
    );
    const [card] = await notificationService.list();
    expect(card!.actions?.map((action) => action.label)).toEqual(['Deny']);
  });

  test('a Claude Bash ask with a suggested prefix offers the prefix action, which sends the rule scope', async () => {
    emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        payload: {
          toolName: 'Bash',
          toolInput: { command: 'npm ls react' },
          decisionReason: 'This command requires approval',
          claudeAsk: { decisionReasonType: 'other' },
          suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Bash', ruleContent: 'npm ls *' }],
              behavior: 'allow',
              destination: 'localSettings',
            },
          ],
        },
        provider: 'claude',
        requestId: 'req-npm',
        eventId: 'event-npm',
        requestType: 'approval',
        threadId: 'thread-npm',
        title: 'Allow Bash',
      },
    });
    await vi.waitFor(async () =>
      expect(await notificationService.list()).toHaveLength(1),
    );
    const [card] = await notificationService.list();
    expect(card!.actions?.map((action) => action.label)).toEqual([
      'Allow once',
      'Allow "npm ls *" for this session',
      'Allow all Bash commands for this session',
      'Deny',
    ]);
    await notificationService.action(card!.id, 'acceptForSessionRule');
    expect(orchestrationService.dispatch).toHaveBeenCalledWith({
      type: 'respondToRequest',
      threadId: 'thread-npm',
      requestId: 'req-npm',
      expectedRequestEventId: 'event-npm',
      decision: 'acceptForSession',
      sessionGrantScope: 'rule',
    });
  });

  test('the single-call Claude approval inbox card offers only Allow once and Deny', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        payload: { toolName: 'mcp__reports__read', singleCallApproval: true },
        provider: 'claude',
        requestId: 'req-reports',
        eventId: 'event-reports',
        requestType: 'approval',
        threadId: 'thread-reports',
        title: 'Allow Reports',
      },
    });
    const [card] = await notificationService.list();
    expect(card?.actions?.map(({ id }) => id)).toEqual(['accept', 'decline']);
  });

  test('offers the session-wide grant only where the adapter marked the request, and sends the typed scope', async () => {
    const openShell = (requestId: string, payload: Record<string, unknown>) =>
      emit('orchestration:event', {
        event: {
          createdAt: new Date().toISOString(),
          method: 'request.opened',
          payload: {
            toolName: 'shell',
            rawInput: { action: 'shell' },
            ...payload,
          },
          provider: 'acp',
          requestId,
          eventId: `event-${requestId}`,
          requestType: 'approval',
          threadId: 'thread-all',
          title: 'Allow shell',
        },
      });
    await openShell('req-plain', {});
    await openShell('req-all', { sessionGrantAll: true });
    const cards = await notificationService.list();
    const card = (requestId: string) =>
      cards.find((entry) => entry.metadata?.requestId === requestId);
    expect(card('req-plain')?.actions?.map((action) => action.id)).toEqual([
      'accept',
      'acceptForSession',
      'decline',
    ]);
    expect(card('req-all')?.actions?.map((action) => action.label)).toEqual([
      'Allow once',
      'Allow all shell calls for this session',
      'Allow everything for this session',
      'Deny',
    ]);
    await notificationService.action(
      card('req-all')!.id,
      'acceptForSessionAll',
    );
    expect(orchestrationService.dispatch).toHaveBeenCalledWith({
      type: 'respondToRequest',
      threadId: 'thread-all',
      requestId: 'req-all',
      expectedRequestEventId: 'event-req-all',
      decision: 'acceptForSession',
      sessionGrantScope: 'all',
    });
  });

  describe('the Station browser server grant', () => {
    const open = (payload: Record<string, unknown>) =>
      emit('orchestration:event', {
        event: {
          createdAt: new Date().toISOString(),
          method: 'request.opened',
          payload,
          provider: 'claude',
          requestId: 'req-browser',
          eventId: 'event-browser',
          requestType: 'approval',
          threadId: 'thread-browser',
          title: 'Allow station-browser',
        },
      });
    const browserCall = {
      toolName: 'mcp__station-browser__browser_click',
      toolInput: {},
    };

    test('is offered beside the per-tool action, only when the adapter found the call authentic, and sends the typed scope', async () => {
      await open({ ...browserCall, stationBrowserServer: true });
      const [card] = await notificationService.list();
      expect(card.actions?.map((action) => action.label)).toEqual([
        'Allow once',
        'Allow all station-browser.browser_click calls for this session',
        'Allow the Station browser for this session',
        'Deny',
      ]);

      await notificationService.action(card.id, 'acceptForSessionServer');
      expect(orchestrationService.dispatch).toHaveBeenCalledWith({
        type: 'respondToRequest',
        threadId: 'thread-browser',
        requestId: 'req-browser',
        expectedRequestEventId: 'event-browser',
        decision: 'acceptForSession',
        sessionGrantScope: 'server',
      });
    });

    test('the per-tool action sends no scope', async () => {
      await open({ ...browserCall, stationBrowserServer: true });
      const [card] = await notificationService.list();
      await notificationService.action(card.id, 'acceptForSession');
      expect(orchestrationService.dispatch).toHaveBeenCalledWith({
        type: 'respondToRequest',
        threadId: 'thread-browser',
        requestId: 'req-browser',
        expectedRequestEventId: 'event-browser',
        decision: 'acceptForSession',
      });
    });

    test('a call named like the browser tool, without the adapter finding, is not offered it', async () => {
      await open(browserCall);
      const [card] = await notificationService.list();
      expect(card.actions?.map((action) => action.id)).toEqual([
        'accept',
        'acceptForSession',
        'decline',
      ]);
    });
  });

  test('#2916: a plan exit is persisted without a session-grant action', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        payload: { toolName: 'ExitPlanMode', toolInput: { plan: 'Step 1' } },
        provider: 'claude',
        requestId: 'req-plan-exit',
        requestType: 'approval',
        threadId: 'thread-plan-exit',
        title: 'Allow ExitPlanMode',
      },
    });

    const notifications = await notificationService.list();
    expect(notifications[0].actions?.map((candidate) => candidate.id)).toEqual([
      'accept',
      'decline',
    ]);
  });

  test('#3390: a harness question offers no decision the orchestration route would refuse', async () => {
    // The ACP adapter's shape for an engine's `cursor/ask_question`: a form,
    // named so no session grant is derived for it.
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        eventId: 'evt-question',
        method: 'request.opened',
        payload: {
          toolCallId: 'call_123',
          toolName: 'cursor/ask_question',
          inputRequest: {
            schema: 'station.input-request/v1',
            source: 'harness:cursor',
            requester: 'Lab Engine',
            message: 'Need input',
            body: {
              kind: 'form',
              fields: [
                {
                  name: 'q1',
                  kind: 'choice',
                  title: 'Which mode should I use?',
                  required: true,
                  options: [
                    { value: '0', label: 'Agent' },
                    { value: '1', label: 'Plan' },
                  ],
                },
              ],
            },
          },
        },
        provider: 'acp',
        requestId: 'req-question',
        requestType: 'approval',
        threadId: 'thread-question',
        title: 'Need input',
      },
    });

    const notifications = await notificationService.list();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].actions ?? []).toEqual([]);
    // Named for who asked, never "acp wants approval to use cursor/…".
    expect(notifications[0].body).toBe('Lab Engine asked a question.');
  });

  test('an engine link offers no Allow, which would say a link nobody showed was opened', async () => {
    // The ACP adapter's shape for Kiro's `_kiro/openExternalUrl`.
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        eventId: 'evt-link',
        method: 'request.opened',
        payload: {
          inputRequest: {
            schema: 'station.input-request/v1',
            source: 'harness:kiro',
            requester: 'Kiro',
            message: 'Sign in to the docs MCP server',
            body: {
              kind: 'url',
              url: 'https://auth.example.com/authorize?x=1',
              purpose: 'mcp-sign-in',
            },
          },
        },
        provider: 'acp',
        requestId: 'req-link',
        requestType: 'approval',
        threadId: 'thread-link',
        title: 'Kiro wants you to sign in',
      },
    });

    const [notification] = await notificationService.list();
    expect(notification.actions ?? []).toEqual([]);
    expect(notification.body).toBe('Kiro wants you to sign in.');
  });

  test('a plan review is worded as a plan review, for the engine that sent it', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        eventId: 'evt-plan-review',
        method: 'request.opened',
        payload: {
          toolCallId: 'call_124',
          toolName: 'cursor/create_plan',
          inputRequest: {
            schema: 'station.input-request/v1',
            source: 'harness:cursor',
            requester: 'Lab Engine',
            message: 'Refactor tabs layout',
            body: {
              kind: 'form',
              fields: [
                {
                  name: 'review',
                  kind: 'choice',
                  title: "Approve Lab Engine's plan?",
                  required: true,
                  options: [
                    { value: 'approve', label: 'Approve' },
                    { value: 'reject', label: 'Reject' },
                  ],
                },
              ],
            },
          },
        },
        provider: 'acp',
        requestId: 'req-plan-review',
        requestType: 'approval',
        threadId: 'thread-plan-review',
        title: 'Lab Engine wants you to review a plan: Refactor tabs layout',
      },
    });

    const [notification] = await notificationService.list();
    expect(notification.title).toBe(
      'Lab Engine wants you to review a plan: Refactor tabs layout',
    );
    expect(notification.body).toBe('Lab Engine wants you to review a plan.');
    expect(notification.actions ?? []).toEqual([]);
  });

  test('#2915: a Claude file edit is persisted without the auto-accept action, which only the command route can honour', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        payload: {
          toolName: 'Edit',
          toolInput: { file_path: '/work/a/x.ts' },
          suggestions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        },
        provider: 'claude',
        requestId: 'req-edit-inbox',
        requestType: 'approval',
        threadId: 'thread-edit-inbox',
        title: 'Allow Edit',
      },
    });

    const notifications = await notificationService.list();
    expect(notifications[0].actions?.map((candidate) => candidate.id)).toEqual([
      'accept',
      'decline',
    ]);
  });

  // Owner decision (2026-11-16): a session answer is offered on every tool
  // approval; a built-in tool that changes authority is the exception.
  test('a built-in tool that changes authority is persisted without a session-grant action', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        payload: {
          toolName: 'mcp__station-control__update_config',
          toolInput: {},
        },
        provider: 'claude',
        requestId: 'req-authority',
        requestType: 'approval',
        threadId: 'thread-authority',
        title: 'Allow update_config',
      },
    });

    const notifications = await notificationService.list();
    expect(notifications[0].actions?.map((candidate) => candidate.id)).toEqual([
      'accept',
      'decline',
    ]);
  });

  test('#2915: a Claude read with nothing to forward still offers the session grant', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        payload: { toolName: 'Read', toolInput: { file_path: '/work/b/x' } },
        provider: 'claude',
        requestId: 'req-read-ask-rule',
        requestType: 'approval',
        threadId: 'thread-read-ask-rule',
        title: 'Allow Read',
      },
    });

    const notifications = await notificationService.list();
    expect(notifications[0].actions?.map((candidate) => candidate.id)).toEqual([
      'accept',
      'acceptForSession',
      'decline',
    ]);
  });

  describe('#1545: the persisted standing-grant label says what it grants', () => {
    // This label is stored ON the notification and rendered verbatim by
    // `AttentionCard`'s `ApprovalActions`, so a bare "Allow for Session" here is
    // what the durable inbox row shows however the live toast is worded. It read
    // as a grant for the one call in front of you; it is a grant for every later
    // call to the same tool in the session.
    test.each([
      [
        'a reported tool name',
        { toolName: 'bash.exec' },
        'Allow all bash.exec calls for this session',
      ],
      [
        'an MCP wire name, read the way a person would',
        { toolName: 'mcp__station-control__list_agents' },
        'Allow all station-control.list_agents calls for this session',
      ],
      [
        'a station-agent payload naming the tool under `tool`',
        { tool: 'Bash', toolArgs: { command: 'ls' } },
        'Allow all Bash commands for this session',
      ],
      [
        // #2915: a Claude read-only tool's session grant is its folder rule.
        'a Claude read-only tool as the folder grant it is',
        {
          toolName: 'Read',
          toolInput: { file_path: '/work/b/x' },
          suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Read', ruleContent: '//work/b/**' }],
              behavior: 'allow',
              destination: 'session',
            },
          ],
        },
        'Allow reading this folder for this session',
      ],
      [
        // ACP publishes `rawInput` and `toolCallId` and no tool name. Stay
        // generic rather than reaching for `event.title`, which is adapter
        // display text — for Codex the literal shell command.
        'no reported tool name at all',
        { rawInput: { command: 'git status' } },
        'Allow for this session',
      ],
    ])('names %s', async (_case, payload, expected) => {
      await emit('orchestration:event', {
        event: {
          createdAt: new Date().toISOString(),
          method: 'request.opened',
          payload,
          provider: 'codex',
          requestId: 'req-label',
          requestType: 'approval',
          threadId: 'thread-label',
          title: 'rm -rf /var/tmp/scratch',
        },
      });

      const notifications = await notificationService.list();
      const action = notifications[0].actions?.find(
        (candidate) => candidate.id === 'acceptForSession',
      );
      expect(action?.label).toBe(expected);
      // The other two labels are per-call and must stay as they are.
      expect(
        notifications[0].actions?.map((candidate) => candidate.label),
      ).toEqual(['Allow once', expected, 'Deny']);
    });
  });

  test('hydrates a legacy persisted approval through production wiring before start', async () => {
    const legacyNotification = await notificationService.schedule(
      'approval-inbox',
      {
        category: 'approval-request',
        title: 'Persisted approval',
        priority: 'high',
        actions: [
          { id: 'accept', label: 'Allow once', variant: 'primary' },
          { id: 'decline', label: 'Deny', variant: 'danger' },
        ],
        metadata: {
          provider: 'codex',
          requestId: 'request-legacy',
          requestKey: 'orchestration:thread-legacy:request-legacy',
          requestKind: 'orchestration',
          requestType: 'approval',
          sessionId: 'thread-legacy',
          sessionKind: 'runtime',
          threadId: 'thread-legacy',
        },
      },
    );
    await notificationService.shutdown();
    const storePath = join(dir, 'notifications.json');
    const legacyDocument = JSON.parse(readFileSync(storePath, 'utf8')) as Array<
      Record<string, unknown>
    >;
    for (const notification of legacyDocument) delete notification.revision;
    writeFileSync(storePath, JSON.stringify(legacyDocument), 'utf8');

    notificationService = new NotificationService(bus, dir, 999_999, {
      acquireMutationLock: acquireTestMutationLock,
    });
    provider = new ApprovalInboxNotificationProvider({
      approvalRegistry,
      orchestrationService,
    });
    notificationService.addProvider(provider);

    expect(() =>
      wireApprovalInboxNotifications(
        bus,
        provider,
        notificationService,
        logger,
      ),
    ).not.toThrow();

    expect(await notificationService.list()).toEqual([
      expect.objectContaining({
        id: legacyNotification.id,
        status: 'delivered',
        title: 'Persisted approval',
      }),
    ]);
    expect(JSON.parse(readFileSync(storePath, 'utf8'))).toEqual(
      legacyDocument.map((notification) => ({ ...notification, revision: 1 })),
    );
  });

  test('stamps metadata.projectSlug on an orchestration approval notification when the session has a project (station#1284 AC4)', async () => {
    (
      orchestrationService.resolveSessionProjectSlug as ReturnType<typeof vi.fn>
    ).mockReturnValue('my-project');

    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        payload: { toolName: 'bash.exec' },
        provider: 'codex',
        requestId: 'req-project',
        requestType: 'approval',
        threadId: 'thread-project',
        title: 'Needs approval',
      },
    });

    const notifications = await notificationService.list();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].metadata).toEqual(
      expect.objectContaining({ projectSlug: 'my-project' }),
    );
    expect(orchestrationService.resolveSessionProjectSlug).toHaveBeenCalledWith(
      'thread-project',
    );
  });

  /**
   * archive#1284 (HIGH 3, call-site half). `resolveSessionProjectSlug`
   * replays a session's whole event log to decorate a deep link, and it
   * runs inside `EventBus.emit`. A throw there used to take the entire
   * approval-inbox listener off the bus permanently; even with the bus
   * fixed, an escaping throw would abort this handler mid-flight and the
   * approval notification would never be created at all. Decoration must
   * never gate the notification.
   */
  test('a throwing resolveSessionProjectSlug still yields a notification (without projectSlug), and a later request.resolved still clears it', async () => {
    (
      orchestrationService.resolveSessionProjectSlug as ReturnType<typeof vi.fn>
    ).mockImplementation(() => {
      throw new Error('event replay blew up');
    });

    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        provider: 'codex',
        requestId: 'req-slug-throws',
        requestType: 'approval',
        threadId: 'thread-slug-throws',
        title: 'Needs approval',
      },
    });

    const notifications = await notificationService.list();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].metadata).not.toHaveProperty('projectSlug');

    // And the listener is still wired: the resolution clears the card.
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.resolved',
        provider: 'codex',
        requestId: 'req-slug-throws',
        status: 'approved',
        threadId: 'thread-slug-throws',
      },
    });
    await notificationService.drainAsyncDispatch();
    expect((await notificationService.list())[0].status).toBe('actioned');
  });

  test('omits metadata.projectSlug for a session with no project binding', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        provider: 'codex',
        requestId: 'req-no-project',
        requestType: 'approval',
        threadId: 'thread-no-project',
        title: 'Needs approval',
      },
    });

    const notifications = await notificationService.list();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].metadata).not.toHaveProperty('projectSlug');
  });

  test('marks orchestration notifications actioned when the request resolves', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        provider: 'claude',
        requestId: 'req-2',
        requestType: 'approval',
        threadId: 'thread-2',
        title: 'Needs approval',
      },
    });
    const [notification] = await notificationService.list();

    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.resolved',
        provider: 'claude',
        requestId: 'req-2',
        status: 'approved',
        threadId: 'thread-2',
      },
    });

    await notificationService.drainAsyncDispatch();
    expect((await notificationService.list())[0]).toEqual(
      expect.objectContaining({
        id: notification.id,
        status: 'actioned',
      }),
    );
    expect(orchestrationService.dispatch).not.toHaveBeenCalled();
  });

  describe('#6083: a request ID reused on a thread', () => {
    const opening = (eventId: string) => ({
      event: {
        createdAt: new Date().toISOString(),
        eventId,
        method: 'request.opened',
        payload: { toolName: 'bash.exec' },
        provider: 'codex',
        requestId: 'req-reused',
        requestType: 'approval',
        threadId: 'thread-reused',
        title: 'Needs approval',
      },
    });
    const resolution = (status: 'approved' | 'expired') => ({
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.resolved',
        provider: 'codex',
        requestId: 'req-reused',
        status,
        threadId: 'thread-reused',
      },
    });

    test.each(['actioned', 'expired', 'dismissed'] as const)(
      'after a %s card, the later opening gets a live card of its own, and decisions settle only it',
      async (prior) => {
        await emit('orchestration:event', opening('event-a'));
        const [first] = await notificationService.list();
        if (prior === 'dismissed') await notificationService.dismiss(first!.id);
        else
          await emit(
            'orchestration:event',
            resolution(prior === 'expired' ? 'expired' : 'approved'),
          );
        expect(
          (await notificationService.list()).find(({ id }) => id === first!.id),
        ).toMatchObject({ status: prior });

        await emit('orchestration:event', opening('event-b'));
        const cards = await notificationService.list();
        expect(cards).toHaveLength(2);
        const earlier = cards.find(({ id }) => id === first!.id);
        const later = cards.find(({ id }) => id !== first!.id);
        // The earlier card keeps its settled status and its own event.
        expect(earlier).toMatchObject({
          status: prior,
          metadata: expect.objectContaining({ requestEventId: 'event-a' }),
        });
        expect(later).toMatchObject({
          status: 'delivered',
          metadata: expect.objectContaining({
            requestEventId: 'event-b',
            requestKey: 'orchestration:thread-reused:req-reused',
          }),
        });

        // Decisions are bound to the later opening's event.
        vi.mocked(orchestrationService.dispatch).mockClear();
        await notificationService.action(later!.id, 'accept');
        expect(orchestrationService.dispatch).toHaveBeenCalledWith({
          type: 'respondToRequest',
          threadId: 'thread-reused',
          requestId: 'req-reused',
          expectedRequestEventId: 'event-b',
          decision: 'accept',
        });
        const settled = await notificationService.list();
        expect(settled.find(({ id }) => id === later!.id)).toMatchObject({
          status: 'actioned',
        });
        expect(settled.find(({ id }) => id === first!.id)).toMatchObject({
          status: prior,
        });
      },
    );

    test.each(['dismissing', 'clearing activity of'] as const)(
      '%s the superseded card declines nothing, and the live card still settles',
      async (how) => {
        await emit('orchestration:event', opening('event-a'));
        const [first] = await notificationService.list();
        await emit('orchestration:event', opening('event-b'));
        const later = (await notificationService.list()).find(
          ({ id }) => id !== first!.id,
        );
        expect(later).toMatchObject({ status: 'delivered' });
        vi.mocked(orchestrationService.dispatch).mockClear();

        if (how === 'dismissing') await notificationService.dismiss(first!.id);
        else await notificationService.clearActivity();
        await notificationService.drainAsyncDispatch();
        // The live request that reused the ID is not answered for anyone.
        expect(orchestrationService.dispatch).not.toHaveBeenCalled();
        expect(
          (await notificationService.list()).find(({ id }) => id === later!.id),
        ).toMatchObject({ status: 'delivered' });

        await emit('orchestration:event', resolution('approved'));
        expect(
          (await notificationService.list()).find(({ id }) => id === later!.id),
        ).toMatchObject({ status: 'actioned' });
      },
    );

    test('dismissing a live card declines only the opening it was for', async () => {
      await emit('orchestration:event', opening('event-a'));
      const [card] = await notificationService.list();
      await notificationService.dismiss(card!.id);
      await notificationService.drainAsyncDispatch();
      expect(orchestrationService.dispatch).toHaveBeenCalledWith({
        type: 'respondToRequest',
        threadId: 'thread-reused',
        requestId: 'req-reused',
        expectedRequestEventId: 'event-a',
        decision: 'decline',
      });
    });

    test('a rewrite for the same opening still dedupes to its one card', async () => {
      await emit('orchestration:event', opening('event-a'));
      await emit('orchestration:event', opening('event-a'));
      expect(await notificationService.list()).toHaveLength(1);
    });

    test('a later opening while the earlier card is still live expires it and delivers its own', async () => {
      await emit('orchestration:event', opening('event-a'));
      const [first] = await notificationService.list();
      await emit('orchestration:event', opening('event-b'));
      const cards = await notificationService.list();
      expect(cards).toHaveLength(2);
      expect(cards.find(({ id }) => id === first!.id)).toMatchObject({
        status: 'expired',
      });
      expect(cards.find(({ id }) => id !== first!.id)).toMatchObject({
        status: 'delivered',
        metadata: expect.objectContaining({ requestEventId: 'event-b' }),
      });
      // Its resolution settles the live card only.
      await emit('orchestration:event', resolution('approved'));
      const settled = await notificationService.list();
      expect(settled.find(({ id }) => id !== first!.id)).toMatchObject({
        status: 'actioned',
      });
      expect(settled.find(({ id }) => id === first!.id)).toMatchObject({
        status: 'expired',
      });
    });
  });

  test('creates notifications for approval registry requests and actions them through the registry', async () => {
    const approvalPromise = approvalRegistry.register('approval-1', {
      metadata: {
        agentName: 'Workspace Agent',
        source: 'runtime',
        title: 'fs.read',
        toolName: 'fs.read',
      },
    });
    await notificationService.drainAsyncDispatch();

    const [notification] = await notificationService.list();
    expect(notification.body).toContain('Workspace Agent wants to use fs.read');
    expect(notification.metadata).toEqual(
      expect.objectContaining({
        sessionKind: 'managed',
      }),
    );
    // The registry card offers the one-call decision and Deny, in the same
    // words as every other approval surface.
    expect(
      notification.actions?.map((action) => [action.id, action.label]),
    ).toEqual([
      ['accept', 'Allow once'],
      ['decline', 'Deny'],
    ]);

    await notificationService.action(notification.id, 'accept');

    await expect(approvalPromise).resolves.toBe(true);
  });

  // The plain registry path and the Station Agent relay share the usual
  // Activity card eligibility. The relay reuses one durable notification
  // while handing its decision to the exact orchestration request.
  test.each<[string, string | undefined, boolean | 'throws', boolean]>([
    ['a Station-agent relay turn', 'thread-7', false, true],
    ['an ephemeral Station-agent relay turn', 'thread-7', true, false],
    [
      'a Station-agent relay turn whose ephemeral lookup throws',
      'thread-7',
      'throws',
      false,
    ],
    ['a plain managed chat', undefined, false, false],
  ])(
    'a registry approval from %s (relay thread %s, ephemeral %s) is marked as on the card: %s',
    async (_label, orchestrationThreadId, ephemeral, onCard) => {
      vi.mocked(orchestrationService.isEphemeralSession).mockImplementation(
        (threadId) => {
          if (ephemeral === 'throws')
            throw new Error('ephemeral lookup failed');
          return ephemeral && threadId === 'thread-7';
        },
      );
      const elicit = createElicitationCallback(
        { name: 'Reviewer', tools: { autoApprove: [] } } as any,
        new Map(),
        approvalRegistry,
        { inject: vi.fn() } as any,
        logger,
        () => 'thread-7',
        orchestrationThreadId,
      );
      const approval = elicit({ type: 'tool-approval', toolName: 'fs.write' });
      await notificationService.drainAsyncDispatch();

      const [registry] = await notificationService.list();
      expect(registry?.metadata).toMatchObject({
        requestKind: 'registry',
        sessionId: 'thread-7',
      });
      expect(registry?.metadata?.[ON_ACTIVITY_CARD_METADATA_KEY] === true).toBe(
        onCard,
      );

      if (orchestrationThreadId) {
        const requestId = registry?.metadata?.approvalId as string;
        await emit('orchestration:event', {
          event: {
            eventId: 'approval-opened',
            createdAt: new Date().toISOString(),
            method: 'request.opened',
            provider: 'station-agent',
            requestId,
            requestType: 'approval',
            threadId: orchestrationThreadId,
            title: 'fs.write',
          },
        });
        const rows = await notificationService.list();
        expect(rows).toHaveLength(1);
        const [row] = rows;
        expect(row.id).toBe(registry.id);
        expect(row.metadata).toMatchObject({
          requestKind: 'orchestration',
          requestEventId: 'approval-opened',
        });
        expect(row.metadata?.[ON_ACTIVITY_CARD_METADATA_KEY] === true).toBe(
          onCard,
        );
        vi.mocked(orchestrationService.dispatch).mockImplementationOnce(
          async (command) => {
            expect(command).toMatchObject({
              type: 'respondToRequest',
              threadId: orchestrationThreadId,
              requestId,
              expectedRequestEventId: 'approval-opened',
              decision: 'accept',
            });
            expect(approvalRegistry.resolve(requestId, true)).toBe(true);
          },
        );
      }

      await notificationService.action(registry!.id, 'accept');
      await expect(approval).resolves.toBe(true);
    },
  );

  test('does not action or forget a registry notification when trusted settlement reports stale', async () => {
    const approvalPromise = approvalRegistry.register('approval-stale', {
      metadata: {
        agentName: 'Workspace Agent',
        source: 'runtime',
        title: 'fs.read',
        toolName: 'fs.read',
      },
    });
    await notificationService.drainAsyncDispatch();
    const [notification] = await notificationService.list();
    const resolve = vi
      .spyOn(approvalRegistry, 'resolve')
      .mockReturnValueOnce(false);

    await expect(
      notificationService.action(notification.id, 'accept'),
    ).rejects.toThrow('Approval request is no longer pending');
    expect((await notificationService.list())[0]).toMatchObject({
      id: notification.id,
      status: 'delivered',
    });

    // The target remains available for a genuine later settlement rather
    // than silently turning the failed attempt into an actioned card.
    resolve.mockRestore();
    await notificationService.action(notification.id, 'accept');
    await expect(approvalPromise).resolves.toBe(true);
  });

  /**
   * Slice 2 (open-session-728): the "Open session" button on an
   * approval-request card is real only when AttentionProjectionService can
   * resolve a session target from the notification's metadata. This proves
   * both live approval-request creation paths — the registry path (mirrors
   * stream-orchestrator.ts's elicitation callback, which always supplies
   * `conversationId` from the active chat's `operationContext`) and the
   * orchestration path (mirrors station-agent-adapter/acp-adapter's
   * `request.opened` events, which always carry `threadId`) — pin the
   * session metadata the button needs, end to end through the real
   * projection service (not just field presence).
   */
  test('registry and orchestration approval notifications both resolve a real "Open session" target', async () => {
    const projection = new AttentionProjectionService(
      notificationService,
      {
        listSessionReadModel: async () => [],
        readSessionFlowRun: async () => null,
        readSession: async () => ({ session: {} as never, events: [] }),
      },
      { getRunConsole: async () => ({ gates: [] }) } as never,
    );

    // Registry path: mirrors createElicitationCallback's real call, which
    // always passes `conversationId: getConversationId()` for an active chat.
    void approvalRegistry.register('approval-registry-1', {
      metadata: {
        agentName: 'Workspace Agent',
        conversationId: 'conversation-42',
        source: 'runtime',
        title: 'fs.read',
        toolName: 'fs.read',
      },
    });

    // Orchestration path: mirrors a canonical `request.opened` event, which
    // always carries `threadId`.
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        provider: 'codex',
        requestId: 'req-target',
        requestType: 'approval',
        threadId: 'thread-target',
        title: 'Needs approval',
      },
    });

    // The Station owner reads both; neither names a chat Station knows here.
    const read = async (userId: string) =>
      (
        await projection.list(
          sessionReadAuthorityFromRequest(userId, undefined, undefined),
        )
      ).items.filter((item) => item.kind === 'approval');
    expect(await read('human:tailscale-serve:member@example.test')).toEqual([]);
    const approvals = await read(LOCAL_OPERATOR_PRINCIPAL_ID);
    expect(approvals).toHaveLength(2);
    for (const item of approvals) {
      expect(item.openHref).toBeTruthy();
      expect(item.openHref).not.toBe('/notifications');
    }
  });

  /**
   * Seeds a hydrated orchestration approval card the way a previous boot
   * would have left one behind: still `delivered`, with the metadata the
   * convergence sweep parses.
   */
  async function seedHydratedOrchestrationApproval(
    threadId: string,
    requestId: string,
  ) {
    return await notificationService.schedule('approval-inbox', {
      category: 'approval-request',
      title: 'Tool call awaiting approval: shell.exec',
      priority: 'high',
      actions: [
        { id: 'accept', label: 'Allow once', variant: 'primary' },
        { id: 'decline', label: 'Deny', variant: 'danger' },
      ],
      dedupeTag: `orchestration:${threadId}:${requestId}`,
      metadata: {
        provider: 'codex',
        requestId,
        requestKey: `orchestration:${threadId}:${requestId}`,
        requestKind: 'orchestration',
        requestType: 'approval',
        sessionId: threadId,
        sessionKind: 'runtime',
        threadId,
      },
    });
  }

  test.each([
    [
      'station-agent tool',
      'station-agent',
      { toolName: 'Bash' },
      ['accept', 'decline'],
    ],
    [
      'Codex MCP form',
      'codex',
      {
        requestedSchema: {
          type: 'object',
          properties: { reason: { type: 'string' } },
        },
      },
      ['decline'],
    ],
    [
      'Codex URL-mode MCP request',
      'codex',
      {
        serverName: 'fixture',
        mode: 'url',
        url: 'https://fixture.example/continue',
        elicitationId: 'fixture-elicitation',
      },
      ['decline'],
    ],
    [
      'Claude tool',
      'claude',
      { toolName: 'Bash' },
      ['accept', 'acceptForSession', 'decline'],
    ],
  ] as const)(
    'keeps only current choices on a restored %s approval notification',
    async (_name, engine, payload, decisions) => {
      const request = {
        method: 'request.opened',
        eventId: 'original-approval-event',
        threadId: 'restored-session',
        requestId: 'pending-approval',
        requestType: 'approval',
        provider: engine,
        title: 'Review request',
        createdAt: new Date().toISOString(),
        payload,
      } as const;
      const requestKey = 'orchestration:restored-session:pending-approval';
      const previous = await notificationService.schedule('approval-inbox', {
        category: 'approval-request',
        title: request.title,
        actions: [
          { id: 'accept', label: 'Allow once', variant: 'primary' },
          {
            id: 'acceptForSession',
            label: 'Allow for this session',
            variant: 'secondary',
          },
          { id: 'decline', label: 'Deny', variant: 'danger' },
        ],
        dedupeTag: requestKey,
        metadata: {
          provider: engine,
          requestKind: 'orchestration',
          requestKey,
          requestEventId: request.eventId,
          requestId: request.requestId,
          threadId: request.threadId,
        },
      });
      vi.mocked(orchestrationService.readRequestOutcome).mockReturnValue({
        state: 'open',
        request,
      });
      let signalRewriteEntered!: () => void;
      let releaseRewrite!: () => void;
      const rewriteEntered = new Promise<void>((resolve) => {
        signalRewriteEntered = resolve;
      });
      const rewriteReleased = new Promise<void>((resolve) => {
        releaseRewrite = resolve;
      });
      const schedule = notificationService.schedule.bind(notificationService);
      const isUrl = 'mode' in payload && payload.mode === 'url';
      const rewrite = isUrl
        ? vi
            .spyOn(notificationService, 'schedule')
            .mockImplementationOnce(async (...args) => {
              signalRewriteEntered();
              await rewriteReleased;
              return schedule(...args);
            })
        : undefined;
      const unsubscribe = wireApprovalInboxNotifications(
        bus,
        provider,
        notificationService,
        logger,
      );
      try {
        if (isUrl) {
          await rewriteEntered;
          const duringRewrite = await notificationService.get(previous.id);
          expect(duringRewrite?.actions).toEqual([]);
          await expect(
            notificationService.action(previous.id, 'accept'),
          ).resolves.toBe('not-actionable');
          expect(orchestrationService.dispatch).not.toHaveBeenCalled();
        }
        releaseRewrite();
        await notificationService.drainAsyncDispatch();
        const restored = (await notificationService.list()).find(
          ({ id }) => id === previous.id,
        );
        expect(restored?.status).toBe('delivered');
        expect(restored?.actions?.map(({ id }) => id)).toEqual(decisions);
      } finally {
        releaseRewrite();
        rewrite?.mockRestore();
        unsubscribe();
      }
    },
  );

  test.each([
    [
      'the exact open event',
      'thread-relayed',
      'approval-opened',
      undefined,
      'dismissed',
    ],
    [
      'a different event',
      'thread-relayed',
      'other-event',
      undefined,
      'delivered',
    ],
    [
      'a persisted key naming a different pair',
      'thread-other',
      'approval-opened',
      undefined,
      'delivered',
    ],
    [
      'a concurrently answered twin',
      'thread-relayed',
      'approval-opened',
      'actioned',
      'actioned',
    ],
    [
      'a concurrently expired twin',
      'thread-relayed',
      'approval-opened',
      'expired',
      'expired',
    ],
    [
      'a concurrently revised twin',
      'thread-relayed',
      'approval-opened',
      'updated',
      'delivered',
    ],
  ] as const)(
    'reconciles a legacy registry twin against %s',
    async (_label, threadId, eventId, concurrent, status) => {
      const metadata = {
        approvalId: 'legacy-approval',
        conversationId: 'thread-relayed',
        orchestrationThreadId: 'thread-relayed',
        requestKey: 'approval:legacy-approval',
        requestKind: 'registry',
      };
      const legacy = await notificationService.schedule('approval-inbox', {
        category: 'approval-request',
        title: 'Old relay notification',
        dedupeTag: metadata.requestKey,
        metadata,
      });
      const canonical = await notificationService.schedule('approval-inbox', {
        category: 'approval-request',
        title: 'Exact relay notification',
        dedupeTag: 'orchestration:thread-relayed:legacy-approval',
        metadata: {
          provider: 'station-agent',
          requestId: metadata.approvalId,
          threadId,
          requestEventId: 'approval-opened',
          requestKind: 'orchestration',
          requestKey: 'orchestration:thread-relayed:legacy-approval',
        },
      });
      vi.mocked(orchestrationService.readRequestOutcome).mockReturnValue({
        state: 'open',
        request: {
          method: 'request.opened',
          provider: 'station-agent',
          requestType: 'approval',
          requestId: metadata.approvalId,
          threadId,
          eventId,
          title: 'Allow write',
          createdAt: new Date().toISOString(),
        },
      });
      if (concurrent) {
        const markStatus =
          notificationService.markStatus.bind(notificationService);
        vi.spyOn(notificationService, 'markStatus').mockImplementationOnce(
          async (id, next, observed) => {
            expect(id).toBe(legacy.id);
            if (concurrent === 'updated') {
              await notificationService.schedule('approval-inbox', {
                category: 'approval-request',
                title: 'Revised relay notification',
                dedupeTag: metadata.requestKey,
                metadata,
              });
            } else {
              await markStatus(id, concurrent);
            }
            await markStatus(id, next, observed);
          },
        );
      }
      wireApprovalInboxNotifications(
        bus,
        provider,
        notificationService,
        logger,
      );
      await notificationService.drainAsyncDispatch();

      const notifications = await notificationService.list();
      const observedLegacy = notifications.find((row) => row.id === legacy.id);
      expect(observedLegacy?.status).toBe(status);
      if (concurrent === 'updated') {
        expect(observedLegacy?.title).toBe('Revised relay notification');
      }
      expect(notifications.find((row) => row.id === canonical.id)?.status).toBe(
        'delivered',
      );
    },
  );

  /**
   * THE `undetermined` SKIP ARM (round-3 verification: injection 2).
   *
   * Half of this change's headline claim is that "I could not look" and
   * "the log has never heard of this request" are different facts a
   * consumer must act on differently. Nothing proved it: the
   * `{ state: 'undetermined' }` in this file's `beforeEach` is an inert
   * setup default (its own comment says so — it exists to keep the LIVE-bus
   * tests from being disturbed by the sweep), not an assertion. Removing
   * `outcome.state === 'undetermined'` from the sweep's skip condition left
   * all 133 tests green while a live, genuinely-open approval was silently
   * marked `actioned` — a decision claimed on a card nobody answered.
   */
  test('an undetermined replay leaves a live approval card exactly as it was (station#1284 HIGH 2)', async () => {
    const notification = await seedHydratedOrchestrationApproval(
      'thread-undetermined',
      'req-undetermined',
    );
    expect(notification.status).toBe('delivered');
    (
      orchestrationService.readRequestOutcome as ReturnType<typeof vi.fn>
    ).mockReturnValue({ state: 'undetermined' });

    // Re-wiring re-runs hydration + the convergence sweep; the sweep is
    // idempotent and this is the only way to sweep an already-seeded card.
    wireApprovalInboxNotifications(bus, provider, notificationService, logger);
    await notificationService.drainAsyncDispatch();

    const swept = (await notificationService.list()).find(
      (item) => item.id === notification.id,
    );
    expect(swept?.status).toBe('delivered');
    expect(orchestrationService.readRequestOutcome).toHaveBeenCalledWith(
      'thread-undetermined',
      'req-undetermined',
    );
  });

  /**
   * Same arm, opposite direction — without this, the assertion above could
   * be satisfied by a sweep that never resolves anything at all.
   */
  test('an unrecorded replay DOES expire the same card, so the undetermined skip is a decision and not inaction', async () => {
    const notification = await seedHydratedOrchestrationApproval(
      'thread-unrecorded',
      'req-unrecorded',
    );
    (
      orchestrationService.readRequestOutcome as ReturnType<typeof vi.fn>
    ).mockReturnValue({ state: 'unrecorded' });

    wireApprovalInboxNotifications(bus, provider, notificationService, logger);
    await notificationService.drainAsyncDispatch();

    const swept = (await notificationService.list()).find(
      (item) => item.id === notification.id,
    );
    expect(swept?.status).toBe('expired');
  });

  /**
   * THE SWEEP'S READ-ERROR ISOLATION (round-3 verification: injection 3).
   *
   * `convergeHydratedOrchestrationApprovals` wraps its per-thread replay in
   * a try/catch because a read failure is not evidence the request ended.
   * Deleting that catch left every test green — while a single failing
   * replay would throw straight out of `wireApprovalInboxNotifications`,
   * i.e. out of the boot path that wires the inbox, taking the healthy
   * cards' convergence with it.
   */
  test('a throwing readRequestOutcome leaves the card untouched and does not escape wiring', async () => {
    const notification = await seedHydratedOrchestrationApproval(
      'thread-read-throws',
      'req-read-throws',
    );
    (
      orchestrationService.readRequestOutcome as ReturnType<typeof vi.fn>
    ).mockImplementation(() => {
      throw new Error('SQLITE_IOERR: disk read failure');
    });

    expect(() =>
      wireApprovalInboxNotifications(
        bus,
        provider,
        notificationService,
        logger,
      ),
    ).not.toThrow();
    await notificationService.drainAsyncDispatch();

    const swept = (await notificationService.list()).find(
      (item) => item.id === notification.id,
    );
    expect(swept?.status).toBe('delivered');
    expect(logger.warn).toHaveBeenCalledWith(
      'Could not replay an approval request during convergence',
      expect.objectContaining({ threadId: 'thread-read-throws' }),
    );
  });

  test('observes persisted approval state without exposing its private target', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        provider: 'codex',
        requestId: 'req-observe',
        requestType: 'approval',
        threadId: 'thread-observe',
        title: 'Observe approval',
      },
    });
    const [notification] = await notificationService.list();
    if (!notification) throw new Error('Expected approval notification');
    (
      orchestrationService.readRequestOutcome as ReturnType<typeof vi.fn>
    ).mockReturnValue({
      state: 'open',
      request: {
        createdAt: notification.createdAt,
        method: 'request.opened',
        provider: 'codex',
        requestId: 'req-observe',
        requestType: 'approval',
        threadId: 'thread-observe',
        title: 'Observe approval',
      },
    });
    expect(provider.observe(notification)).toEqual({ state: 'open' });
    expect(
      provider.observe({ ...notification, source: 'generic-api' }),
    ).toEqual({ state: 'stale' });
    (
      orchestrationService.readRequestOutcome as ReturnType<typeof vi.fn>
    ).mockReturnValue({ state: 'resolved', status: 'approved' });
    expect(provider.observe(notification)).toEqual({ state: 'resolved' });
    expect(JSON.stringify(provider.observe(notification))).not.toContain(
      'req-observe',
    );
  });

  test('rejects unknown approval actions instead of failing open', async () => {
    await emit('orchestration:event', {
      event: {
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        provider: 'codex',
        requestId: 'req-3',
        requestType: 'approval',
        threadId: 'thread-3',
        title: 'Needs approval',
      },
    });

    const [orchestrationNotification] = await notificationService.list();
    await expect(
      notificationService.action(orchestrationNotification.id, 'allow-all'),
    ).resolves.toBe('not-actionable');

    const registryApprovalPromise = approvalRegistry.register('approval-2', {
      metadata: {
        agentName: 'Workspace Agent',
        source: 'runtime',
        title: 'fs.write',
        toolName: 'fs.write',
      },
    });
    await notificationService.drainAsyncDispatch();
    const notifications = await notificationService.list();
    const registryNotification = notifications.find(
      (item) => item.metadata?.approvalId === 'approval-2',
    );
    if (!registryNotification) {
      throw new Error('Expected registry notification');
    }

    await expect(
      notificationService.action(registryNotification.id, 'allow-all'),
    ).resolves.toBe('not-actionable');

    approvalRegistry.resolve('approval-2', false);
    await expect(registryApprovalPromise).resolves.toBe(false);
  });
});
