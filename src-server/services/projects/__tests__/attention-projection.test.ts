import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isAcknowledgeableAttentionKind,
  needsYou,
} from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { pluginProposalHref } from '@kontourai/station-contracts/plugin';
import type { ProviderSession } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { sessionAttentionDisposition } from '@kontourai/station-contracts/session-attention';
import {
  SESSION_LIFECYCLE_STATES,
  type SessionLifecycleState,
} from '@kontourai/station-contracts/session-lifecycle';
import {
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import type { ToolAccessRequest } from '@kontourai/station-contracts/tool-library';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createLogger } from '../../../utils/logger.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import {
  APPROVAL_BETWEEN_TURNS_EVENTS,
  INTERRUPTED_WITH_NO_REQUEST_EVENTS,
  INTERRUPTED_WITH_ORPHANED_APPROVAL_EVENTS,
  INTERRUPTED_WITH_SETTLED_APPROVAL_EVENTS,
  SETTLEMENT_OBSERVATION,
  SETTLEMENT_SESSION,
  SETTLEMENT_THREAD_ID,
} from '../../orchestration/__tests__/helpers/request-settlement-fixtures.js';
import {
  FileConversationAcknowledgementStore,
  PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
} from '../../orchestration/conversation-acknowledgement-store.js';
import { ConversationWorkStateStore } from '../../orchestration/conversation-work-state-store.js';
import { projectRequestAnswerability } from '../../orchestration/open-requests.js';
import { buildOrchestrationSessionSummary } from '../../orchestration/orchestration-session-state.js';
import { PluginLifecycleProposalService } from '../../plugins/plugin-lifecycle-proposals.js';
import {
  AttentionProjectionService,
  type PausedGateReviewAggregate,
  type PausedGateReviewSource,
} from '../attention-projection.js';
import { FileAttentionSnoozeStore } from '../attention-snooze-store.js';
import { PersonalSnoozes } from '../personal-snoozes.js';

const now = '2026-07-23T12:00:00.000Z';
const makeOwnerAttentionTempDir = trackTempDirs();

function baseSession(overrides: Record<string, unknown> = {}) {
  return {
    threadId: 'thread-default',
    createdAt: now,
    updatedAt: now,
    provider: 'test',
    status: 'idle',
    controlMode: 'station-owned',
    isLoaded: false,
    isPersisted: true,
    eventCount: 0,
    ...overrides,
  };
}

/**
 * archive#1779: the attention projection now reads `session.answerability`
 * off the summaries `listSessionReadModel` hands it — the decoration the
 * server computes once at emission (ADR 0012) — instead of calling a private
 * service channel. These fixtures therefore decorate through the REAL
 * derivation rather than pinning a constant: a stub that always answered
 * `answerable` would silently contradict production for every past-resuming
 * session, which is exactly the class of case the archive#1284 block below
 * exists to pin.
 *
 * The two process-local facts the pure function cannot know are supplied
 * here: threads are not attached in these fixtures, and providers are
 * registered unless the test names the thread in `unanswerable` (the
 * `provider_absent` arm).
 */
function decorate(unanswerable: string[]) {
  return (session: unknown) => {
    const summary = session as {
      threadId: string;
      lifecycleState?: SessionLifecycleState;
    };
    return {
      ...summary,
      answerability: projectRequestAnswerability({
        threadAttachment: 'detached',
        lifecycleState: summary.lifecycleState,
        providerRegistered: !unanswerable.includes(summary.threadId),
        observedBy: 'test-instance#0',
        observedAt: now,
      }),
    };
  };
}

function makeService(opts: {
  snoozing?: ConstructorParameters<typeof AttentionProjectionService>[12];
  notifications?: Notification[];
  signInWorkingSince?: NonNullable<
    ConstructorParameters<typeof AttentionProjectionService>[13]
  >['signInWorkingSince'];
  connectedEngine?: NonNullable<
    ConstructorParameters<typeof AttentionProjectionService>[13]
  >['connectedEngine'];
  toolLibrary?: ConstructorParameters<typeof AttentionProjectionService>[11];
  sessions?: unknown[];
  flowRuns?: Record<string, unknown>;
  console?: Record<string, { gates: unknown[] }>;
  approvalRegistry?: {
    has: (approvalId: string) => boolean;
    canRead?: (approvalId: string, authority: unknown) => boolean;
  };
  sessionEvents?: Record<string, unknown[]>;
  /** threadIds the read-time projection reports as unanswerable (archive#1745). */
  unanswerable?: string[];
  failuresSince?: () => string;
  /** archive#1914: the acknowledgement store, and the identity that scopes it. */
  acknowledgementStore?: {
    isOwnerDevice?: (deviceId: string) => boolean;
    getMany(
      userId: string,
      conversationIds: readonly string[],
    ): ReadonlyMap<string, string>;
    acknowledge(input: {
      userId: string;
      conversationId: string;
      updatedAt: string;
    }): void;
  };
  getUserId?: () => string;
  /**
   * Who each chat belongs to, for the Session read rule (`canUserReadSession`,
   * an exact owner match here) and for which chats Station knows. Absent: the
   * stub reads every listed session for every reader.
   */
  sessionOwners?: Record<string, string>;
  /** #765 D5: the pairing service's current request list. */
  pairingRequests?: unknown[];
  /**
   * #1536 D8: what stands between Station's own Agent and running. A function
   * lets a test change the requirement between reads (review M2).
   */
  stationSetupRequirement?:
    | { agentSlug: string; agentName: string; reason: string }
    | null
    | (() => { agentSlug: string; agentName: string; reason: string } | null);
  /**
   * #2064 D4: the two sources the inbox widened onto. Both are the LIVE
   * arrays/thunks the projection reads on every `list()`, not a snapshot, so
   * a test can add or resolve a source item between reads and watch the
   * projection follow — which is the only way to show the counts are derived
   * rather than stamped.
   */
  proposedChanges?: unknown[];
  automations?: () => Promise<readonly SchedulerJob[]>;
  accessTokensWaiting?: () => readonly never[];
  openLogins?: () => readonly string[];
  waitingDevices?: () => readonly {
    id: string;
    name: string;
    since: number;
    approvedBy?: string;
    scope: string;
  }[];
  tokenMaker?: (tokenId: string) => string | undefined;
  openPrincipal?: (principalId: string) => boolean;
  loginOfDevice?: (deviceId: string) => string | undefined;
  /** #2323 S5: the real proposal store, read live on every `list()`. */
  pluginProposals?: Pick<PluginLifecycleProposalService, 'listOpen'>;
  gateReviews?:
    | (() => Promise<PausedGateReviewAggregate>)
    | readonly PausedGateReviewSource[];
}) {
  const {
    notifications = [],
    sessions = [],
    flowRuns = {},
    console = {},
    approvalRegistry,
    sessionEvents = {},
    unanswerable = [],
    acknowledgementStore,
    // The reader is the Station owner unless a test names another: a row
    // that names no chat is the owner's alone (RD-7).
    getUserId = () => LOCAL_OPERATOR_PRINCIPAL_ID,
    pairingRequests,
    stationSetupRequirement,
    proposedChanges,
    pluginProposals,
    gateReviews,
  } = opts;
  // Production receives a complete registry dependency. Keep older fixtures
  // terse while supplying its harmless personal-mode default explicitly.
  const projectionApprovalRegistry = approvalRegistry
    ? {
        has: approvalRegistry.has,
        canRead: approvalRegistry.canRead ?? (() => true),
      }
    : undefined;
  return new AttentionProjectionService(
    { list: () => notifications } as never,
    {
      listSessionReadModel: async (authority: { userId: string }) =>
        sessions
          .filter(
            (session) =>
              !opts.sessionOwners ||
              opts.sessionOwners[(session as { threadId: string }).threadId] ===
                authority.userId,
          )
          .map(decorate(unanswerable)),
      ...(opts.sessionOwners
        ? {
            canUserReadSession: (
              threadId: string,
              authority: { userId: string },
            ) => opts.sessionOwners![threadId] === authority.userId,
            sessionHasNamedOwner: (threadId: string) =>
              opts.sessionOwners![threadId] !== undefined,
          }
        : {}),
      readSessionFlowRun: async (threadId: string) =>
        flowRuns[threadId] ?? null,
      // Defaults every thread to "no events" (never null) so a session with
      // no explicit `sessionEvents` entry falls through to the honest
      // lifecycle-only fallback rather than throwing — mirrors
      // OrchestrationService.readSession's real "session with no events"
      // shape, just never the "session not found at all" null case (no test
      // here needs that distinction).
      // Named methods narrow the events exactly as the real reader does
      // (#5739), so every open-request case here runs the narrowed read.
      readSession: async (
        threadId: string,
        _authority: unknown,
        options?: { eventMethods: readonly string[] },
      ) => ({
        session: {} as never,
        events: (sessionEvents[threadId] ?? []).filter(
          (event) =>
            !options ||
            options.eventMethods.includes(
              (event as { method?: string }).method ?? '',
            ),
        ),
      }),
    } as never,
    {
      getRunConsole: async (_cwd: string, runId: string) =>
        console[runId] ?? { gates: [] },
    } as never,
    projectionApprovalRegistry,
    acknowledgementStore,
    getUserId,
    pairingRequests
      ? () => ({ listRequests: () => pairingRequests as never })
      : undefined,
    stationSetupRequirement === undefined
      ? undefined
      : async () =>
          typeof stationSetupRequirement === 'function'
            ? stationSetupRequirement()
            : stationSetupRequirement,
    proposedChanges
      ? ({
          list: (filters: { status?: string[] }) =>
            proposedChanges.filter(
              (change) =>
                !filters.status ||
                filters.status.includes((change as { status: string }).status),
            ),
        } as never)
      : undefined,
    gateReviews === undefined
      ? undefined
      : typeof gateReviews === 'function'
        ? gateReviews
        : async () => ({ items: gateReviews, unavailableProjects: [] }),
    pluginProposals,
    opts.toolLibrary,
    opts.snoozing,
    {
      automations: opts.automations,
      accessTokensWaiting: opts.accessTokensWaiting,
      openLogins: opts.openLogins,
      waitingDevices: opts.waitingDevices,
      tokenMaker: opts.tokenMaker,
      openPrincipal: opts.openPrincipal,
      loginOfDevice: opts.loginOfDevice,
      signInWorkingSince: opts.signInWorkingSince,
      connectedEngine: opts.connectedEngine,
      errorCutOffWork: (threadId) => threadId === 'worked',
      failuresSince: opts.failuresSince,
    },
  );
}

function requestOpened(overrides: Record<string, unknown> = {}) {
  return {
    eventId: `evt-${Math.random().toString(36).slice(2)}`,
    provider: 'test',
    threadId: 'thread-default',
    createdAt: now,
    requestId: 'req-1',
    method: 'request.opened',
    requestType: 'approval',
    title: 'Allow bash',
    ...overrides,
  };
}

function requestResolved(overrides: Record<string, unknown> = {}) {
  return {
    eventId: `evt-${Math.random().toString(36).slice(2)}`,
    provider: 'test',
    threadId: 'thread-default',
    createdAt: now,
    requestId: 'req-1',
    method: 'request.resolved',
    status: 'approved',
    ...overrides,
  };
}

function registryApproval(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 'registry-approval-1',
    source: 'approval-inbox',
    category: 'approval-request',
    title: 'Allow tool',
    priority: 'high',
    status: 'delivered',
    createdAt: now,
    updatedAt: now,
    actions: [{ id: 'accept', label: 'Allow once' }],
    metadata: {
      requestKind: 'registry',
      approvalId: 'approval-registry-1',
      sessionId: 'conversation-1',
      sessionKind: 'managed',
    },
    ...overrides,
  };
}

describe('AttentionProjectionService', () => {
  test('does not project bravo attention or acknowledgements to hosted alpha', async () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [
        { id: 'alpha', authority: 'alpha.example.test' },
        { id: 'bravo', authority: 'bravo.example.test' },
      ],
    });
    const alpha = sessionReadAuthorityFromRequest(
      'alpha',
      { tenantId: registry.tenants[0].id },
      registry,
    );
    const acknowledgementStore = {
      getMany: () => new Map(),
      acknowledge: () => {},
    };
    const projection = new AttentionProjectionService(
      {
        list: () => [
          {
            id: 'bravo-notification',
            source: 'approval-inbox',
            category: 'approval-request',
            title: 'bravo secret',
            priority: 'high',
            status: 'delivered',
            createdAt: now,
            updatedAt: now,
            metadata: { sessionId: 'bravo-session' },
          },
        ],
      } as never,
      {
        listSessionReadModel: async (authority: any) =>
          authority.tenantExecutionContext?.tenantId === 'alpha'
            ? [
                baseSession({
                  threadId: 'alpha-session',
                  lifecycleState: 'needs_input',
                  answerability: { answerable: true },
                }),
              ]
            : [
                baseSession({
                  threadId: 'bravo-session',
                  lifecycleState: 'needs_input',
                  answerability: { answerable: true },
                }),
              ],
        readSessionFlowRun: async () => null,
        readSession: async () => ({ session: {} as never, events: [] }),
      } as never,
      { getRunConsole: async () => ({ gates: [] }) } as never,
      undefined,
      acknowledgementStore,
    );

    const result = await projection.list(alpha);
    expect(JSON.stringify(result)).not.toContain('bravo');
    expect(
      await projection.acknowledge('session-failed:bravo-session', alpha),
    ).toBe(false);
  });

  // RD-7, personal: an approval row about a chat is for whoever may read that
  // chat; one naming no chat Station knows is the Station owner's alone.
  test('approval rows follow the Session read rule of their chat', async () => {
    const MEMBER = 'human:tailscale-serve:member@example.test';
    const approval = (id: string, sessionId?: string): Notification => ({
      id,
      source: 'approval-inbox',
      category: 'approval-request',
      title: `Allow ${id}`,
      priority: 'high',
      status: 'delivered',
      createdAt: now,
      updatedAt: now,
      metadata: sessionId ? { sessionId } : {},
    });
    const service = makeService({
      notifications: [
        approval('owner-row', 'owner-chat'),
        approval('member-row', 'member-chat'),
        approval('unlisted-owner-row', 'owner-background'),
        approval('no-chat-row'),
        approval('unknown-chat-row', 'agent-own-id'),
      ],
      sessions: [
        baseSession({ threadId: 'owner-chat', lifecycleState: 'needs_input' }),
        baseSession({ threadId: 'member-chat', lifecycleState: 'needs_input' }),
      ],
      sessionOwners: {
        'owner-chat': LOCAL_OPERATOR_PRINCIPAL_ID,
        'member-chat': MEMBER,
        'owner-background': LOCAL_OPERATOR_PRINCIPAL_ID,
      },
    });
    const rows = async (userId: string) =>
      (
        await service.list(
          sessionReadAuthorityFromRequest(userId, undefined, undefined),
        )
      ).items
        .filter((item) => item.kind === 'approval')
        .map((item) => item.id)
        .sort();
    expect(await rows(LOCAL_OPERATOR_PRINCIPAL_ID)).toEqual([
      'approval:no-chat-row',
      'approval:owner-row',
      'approval:unknown-chat-row',
      'approval:unlisted-owner-row',
    ]);
    expect(await rows(MEMBER)).toEqual(['approval:member-row']);
  });

  test('keeps active persisted approvals and suppresses their lifecycle duplicate', async () => {
    const notification: Notification = {
      id: 'approval-1',
      source: 'approval-inbox',
      category: 'approval-request',
      title: 'Allow tool',
      priority: 'high',
      status: 'delivered',
      createdAt: now,
      updatedAt: now,
      actions: [{ id: 'accept', label: 'Allow once' }],
      metadata: { sessionId: 'thread/one', sessionKind: 'runtime' },
    };
    const projection = makeService({
      notifications: [notification],
      sessions: [
        baseSession({
          threadId: 'thread/one',
          lifecycleState: 'review_pending',
        }),
        baseSession({
          threadId: 'thread two',
          lifecycleState: 'needs_input',
        }),
      ],
    });

    await expect(projection.list()).resolves.toEqual({
      pendingCount: 2,
      needsYouCount: 2,
      needsYouCountByProject: {},
      items: expect.arrayContaining([
        expect.objectContaining({
          kind: 'approval',
          // The notification href every channel opens (`notificationSessionHref`).
          openHref: '/?chat=thread%2Fone&dock=open',
        }),
        expect.objectContaining({
          kind: 'needs_input',
          // The same dock-chat href the notification beside it opens.
          openHref: '/?chat=thread%20two&dock=open',
        }),
      ]),
    });
  });

  test('two Sessions of one conversation count once, as one chat', async () => {
    const { items } = await makeService({
      sessions: [
        baseSession({ threadId: 'first', lifecycleState: 'needs_input' }),
        baseSession({
          threadId: 'later',
          conversationId: 'first',
          lifecycleState: 'needs_input',
        }),
        baseSession({
          threadId: 'paired',
          conversationId: 'first',
          lifecycleState: 'needs_input',
          delegation: { taskId: 'task', environmentKind: 'peer' },
        }),
      ],
    }).list();

    expect(needsYou({ items })).toMatchObject({ requests: 2, chats: 2 });
    expect(
      items.map(({ sessionId, conversationId }) => [sessionId, conversationId]),
    ).toEqual(
      expect.arrayContaining([
        ['first', undefined],
        ['later', 'first'],
        ['paired', undefined],
      ]),
    );
  });

  test('filters closed approval notifications and routes project sessions to chat', async () => {
    const projection = makeService({
      notifications: [
        {
          id: 'closed',
          source: 'approval-inbox',
          category: 'approval-request',
          title: 'Closed',
          priority: 'high',
          status: 'actioned',
          createdAt: now,
          updatedAt: now,
        },
      ],
      sessions: [
        baseSession({
          threadId: 'thread',
          lifecycleState: 'review_pending',
          projectSlug: 'my project',
        }),
      ],
    });

    await expect(projection.list()).resolves.toEqual({
      pendingCount: 1,
      needsYouCount: 1,
      needsYouCountByProject: { 'my project': 1 },
      items: [
        expect.objectContaining({
          kind: 'review_pending',
          // archive#1284 AC4: the project-scoped href now carries dock=open.
          openHref: '/projects/my%20project?chat=thread&dock=open',
        }),
      ],
    });
  });

  test('derives all three gate kinds from the Flow console projection', async () => {
    const sessions = [
      baseSession({
        threadId: 'thread-route-back',
        lifecycleState: 'running',
        projectSlug: 'proj-a',
      }),
      baseSession({
        threadId: 'thread-blocked',
        lifecycleState: 'running',
        projectSlug: 'proj-a',
      }),
      baseSession({
        threadId: 'thread-exception',
        lifecycleState: 'running',
        projectSlug: 'proj-a',
      }),
    ];
    const flowRuns = {
      'thread-route-back': {
        runId: 'run-1',
        definitionId: 'd1',
        cwd: '/proj-a',
        run: { openGates: [{ id: 'build-gate', step: 'build' }] },
      },
      'thread-blocked': {
        runId: 'run-2',
        definitionId: 'd1',
        cwd: '/proj-a',
        run: { openGates: [{ id: 'test-gate', step: 'test' }] },
      },
      'thread-exception': {
        runId: 'run-3',
        definitionId: 'd1',
        cwd: '/proj-a',
        run: { openGates: [{ id: 'verify-gate', step: 'verify' }] },
      },
    };
    const consoleByRun = {
      'run-1': {
        gates: [
          {
            id: 'build-gate',
            step_id: 'build',
            status: 'route-back',
            is_open: true,
            route_back_to: 'implement',
            attempt: 2,
            max_attempts: 3,
          },
        ],
      },
      'run-2': {
        gates: [
          {
            id: 'test-gate',
            step_id: 'test',
            status: 'block',
            is_open: true,
          },
        ],
      },
      'run-3': {
        gates: [
          {
            id: 'verify-gate',
            step_id: 'verify',
            status: 'block',
            is_open: true,
            limit_exceeded: true,
            attempt: 3,
          },
        ],
      },
    };

    const service = makeService({ sessions, flowRuns, console: consoleByRun });
    const result = await service.list();

    expect(result.pendingCount).toBe(3);
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'gate-route-back',
          title: 'Route back: build',
          routeBackTo: 'implement',
          attempt: 2,
          maxAttempts: 3,
          openHref: '/projects/proj-a/flow-console?run=run-1',
          source: {
            threadId: 'thread-route-back',
            runId: 'run-1',
            gateId: 'build-gate',
            projectSlug: 'proj-a',
          },
        }),
        expect.objectContaining({
          kind: 'gate-blocked',
          title: 'Blocked: test',
          openHref: '/projects/proj-a/flow-console?run=run-2',
        }),
        expect.objectContaining({
          kind: 'gate-exception',
          requestInstanceId: 'gate-exception:proj-a:run-3:verify-gate:3',
          title: 'Exception pending: verify',
          limitExceeded: true,
          openHref: '/projects/proj-a/flow-console?run=run-3',
        }),
      ]),
    );
  });

  test('a gate-exception item takes precedence over the review lifecycle shadow for the same session', async () => {
    const sessions = [
      baseSession({
        threadId: 'thread-both',
        lifecycleState: 'review_pending',
        projectSlug: 'proj-b',
      }),
    ];
    const flowRuns = {
      'thread-both': {
        runId: 'run-9',
        definitionId: 'd1',
        cwd: '/proj-b',
        run: { openGates: [{ id: 'gate-9', step: 'verify' }] },
      },
    };
    const consoleByRun = {
      'run-9': {
        gates: [
          {
            id: 'gate-9',
            step_id: 'verify',
            status: 'block',
            is_open: true,
            limit_exceeded: true,
          },
        ],
      },
    };

    const service = makeService({ sessions, flowRuns, console: consoleByRun });
    const result = await service.list();

    expect(result.pendingCount).toBe(1);
    expect(result.items[0].kind).toBe('gate-exception');
  });

  test('does not surface a gate whose exception was already accepted', async () => {
    const sessions = [
      baseSession({
        threadId: 'thread-accepted',
        lifecycleState: 'running',
        projectSlug: 'proj-c',
      }),
    ];
    const flowRuns = {
      'thread-accepted': {
        runId: 'run-4',
        definitionId: 'd1',
        cwd: '/proj-c',
        run: { openGates: [{ id: 'gate-4', step: 'verify' }] },
      },
    };
    const consoleByRun = {
      'run-4': {
        gates: [
          {
            id: 'gate-4',
            step_id: 'verify',
            status: 'block',
            is_open: true,
            limit_exceeded: true,
            accepted_exception_id: 'ex-1',
          },
        ],
      },
    };

    const service = makeService({ sessions, flowRuns, console: consoleByRun });
    const result = await service.list();

    expect(result.pendingCount).toBe(0);
  });

  test('skips gate derivation for terminal sessions and sessions without an open Flow run', async () => {
    const sessions = [
      baseSession({ threadId: 'thread-done', lifecycleState: 'completed' }),
      baseSession({ threadId: 'thread-no-run', lifecycleState: 'running' }),
    ];
    const flowRuns = {
      'thread-no-run': null,
    };

    const service = makeService({ sessions, flowRuns });
    const result = await service.list();

    expect(result.pendingCount).toBe(0);
  });

  test('gate copy uses verdict vocabulary and never the word "approval"', async () => {
    const sessions = [
      baseSession({
        threadId: 'thread-route-back',
        lifecycleState: 'running',
        projectSlug: 'proj-a',
      }),
      baseSession({
        threadId: 'thread-blocked',
        lifecycleState: 'running',
        projectSlug: 'proj-a',
      }),
      baseSession({
        threadId: 'thread-exception',
        lifecycleState: 'running',
        projectSlug: 'proj-a',
      }),
    ];
    const flowRuns = {
      'thread-route-back': {
        runId: 'run-1',
        definitionId: 'd1',
        cwd: '/proj-a',
        run: { openGates: [{ id: 'build-gate', step: 'build' }] },
      },
      'thread-blocked': {
        runId: 'run-2',
        definitionId: 'd1',
        cwd: '/proj-a',
        run: { openGates: [{ id: 'test-gate', step: 'test' }] },
      },
      'thread-exception': {
        runId: 'run-3',
        definitionId: 'd1',
        cwd: '/proj-a',
        run: { openGates: [{ id: 'verify-gate', step: 'verify' }] },
      },
    };
    const consoleByRun = {
      'run-1': {
        gates: [
          {
            id: 'build-gate',
            step_id: 'build',
            status: 'route-back',
            is_open: true,
          },
        ],
      },
      'run-2': {
        gates: [
          { id: 'test-gate', step_id: 'test', status: 'block', is_open: true },
        ],
      },
      'run-3': {
        gates: [
          {
            id: 'verify-gate',
            step_id: 'verify',
            status: 'block',
            is_open: true,
            limit_exceeded: true,
          },
        ],
      },
    };

    const service = makeService({ sessions, flowRuns, console: consoleByRun });
    const result = await service.list();

    expect(result.pendingCount).toBe(3);
    for (const item of result.items) {
      expect(item.title.toLowerCase()).not.toContain('approval');
    }
    const kinds = result.items.map((item) => item.kind).sort();
    expect(kinds).toEqual([
      'gate-blocked',
      'gate-exception',
      'gate-route-back',
    ]);
  });

  test('an approval-request notification without resolvable session metadata omits openHref (no dead "Open session" link)', async () => {
    // Mirrors a synthetic notification POSTed to /notifications with only
    // {title, body, category: 'approval-request'} — no metadata at all, so
    // there is no session to deep-link into.
    const notification: Notification = {
      id: 'synthetic-1',
      source: 'api',
      category: 'approval-request',
      title: 'Synthetic notice',
      body: 'No session behind this one.',
      priority: 'normal',
      status: 'delivered',
      createdAt: now,
      updatedAt: now,
    };
    const projection = makeService({ notifications: [notification] });

    const result = await projection.list();

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toEqual(
      expect.objectContaining({ kind: 'approval', title: 'Synthetic notice' }),
    );
    expect(result.items[0]).not.toHaveProperty('openHref');
  });

  test('an approval-request notification with a sessionId but no resolvable project/kind still omits openHref', async () => {
    // sessionId alone (no projectSlug, no runtime/managed sessionKind) is
    // not enough for approvalOpenHref to resolve a real deep link.
    const notification: Notification = {
      id: 'partial-1',
      source: 'api',
      category: 'approval-request',
      title: 'Partial metadata',
      priority: 'normal',
      status: 'delivered',
      createdAt: now,
      updatedAt: now,
      metadata: { sessionId: 'thread-partial' },
    };
    const projection = makeService({ notifications: [notification] });

    const result = await projection.list();

    expect(result.items[0]).not.toHaveProperty('openHref');
  });

  test('orphan expiry: a registry-backed approval whose ApprovalRegistry entry no longer exists is not projected as active', async () => {
    const projection = makeService({
      notifications: [registryApproval()],
      approvalRegistry: { has: () => false },
    });

    const result = await projection.list();

    expect(result.items).toHaveLength(0);
    expect(result.pendingCount).toBe(0);
  });

  test('#3382: a stored approval notification is shown in display form beside its persisted actions', async () => {
    const RLO = String.fromCodePoint(0x202e);
    const NEL = String.fromCodePoint(0x85);
    const projection = makeService({
      notifications: [
        registryApproval({
          title: `Allow ${RLO}exe.txt${NEL}now`,
          body: `First line${RLO}\nrm${NEL}-rf /`,
        }),
      ],
      approvalRegistry: { has: (id) => id === 'approval-registry-1' },
    });

    const [item] = (await projection.list()).items;

    expect(item!.title).toBe('Allow exe.txt now');
    // A body keeps its line breaks; only what it hides is taken out.
    expect(item!.body).toBe('First line\nrm -rf /');
  });

  test('orphan expiry: a registry-backed approval whose ApprovalRegistry entry still exists stays active', async () => {
    const projection = makeService({
      notifications: [registryApproval()],
      approvalRegistry: { has: (id) => id === 'approval-registry-1' },
    });

    const result = await projection.list();

    expect(result.items).toHaveLength(1);
    expect(result.pendingCount).toBe(1);
    expect(result.items[0]).toEqual(
      expect.objectContaining({ kind: 'approval' }),
    );
  });

  test('orphan expiry: without an approvalRegistry dependency (unwired callers) registry-backed approvals keep projecting (unchanged behavior)', async () => {
    const projection = makeService({ notifications: [registryApproval()] });

    const result = await projection.list();

    expect(result.items).toHaveLength(1);
    expect(result.pendingCount).toBe(1);
  });

  test('hosted attention suppresses unbound approvals while personal attention remains unchanged', async () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
    });
    const hostedAuthority = sessionReadAuthorityFromRequest(
      'alpha-user',
      { tenantId: registry.tenants[0].id },
      registry,
    );
    const notification = registryApproval({
      metadata: { requestKind: 'registry', approvalId: 'unbound' },
    });
    const projection = makeService({
      notifications: [notification],
      approvalRegistry: { has: () => true, canRead: () => false },
    });

    expect((await projection.list(hostedAuthority)).items).toHaveLength(0);
    expect((await projection.list()).items).toHaveLength(1);
  });

  test('orphan expiry: an approval notification without requestKind metadata (synthetic/legacy) is never treated as orphaned', async () => {
    const projection = makeService({
      notifications: [
        {
          id: 'synthetic-2',
          source: 'api',
          category: 'approval-request',
          title: 'Synthetic notice',
          priority: 'normal',
          status: 'delivered',
          createdAt: now,
          updatedAt: now,
        },
      ],
      approvalRegistry: { has: () => false },
    });

    const result = await projection.list();

    expect(result.items).toHaveLength(1);
    expect(result.pendingCount).toBe(1);
  });

  test('a session with both an open approval and a gate-exception keeps both items (approval never dropped)', async () => {
    const notification: Notification = {
      id: 'approval-2',
      source: 'approval-inbox',
      category: 'approval-request',
      title: 'Allow tool',
      priority: 'high',
      status: 'delivered',
      createdAt: now,
      updatedAt: now,
      actions: [{ id: 'accept', label: 'Allow once' }],
      metadata: { sessionId: 'thread-both', sessionKind: 'runtime' },
    };
    const projection = makeService({
      notifications: [notification],
      sessions: [
        baseSession({
          threadId: 'thread-both',
          lifecycleState: 'review_pending',
          projectSlug: 'proj-a',
        }),
      ],
      flowRuns: {
        'thread-both': {
          runId: 'run-both',
          definitionId: 'd1',
          cwd: '/proj-a',
          run: { openGates: [{ id: 'verify-gate', step: 'verify' }] },
        },
      },
      console: {
        'run-both': {
          gates: [
            {
              id: 'verify-gate',
              step_id: 'verify',
              status: 'block',
              is_open: true,
              limit_exceeded: true,
            },
          ],
        },
      },
    });

    const result = await projection.list();
    const kinds = result.items.map((item) => item.kind).sort();
    // Both decision surfaces survive; only the coarser lifecycle shadow
    // (review_pending) is suppressed.
    expect(kinds).toEqual(['approval', 'gate-exception']);
    expect(result.pendingCount).toBe(2);
  });

  // archive#1185: needs_input/review_pending items project from the open
  // request.opened event's requestType — the real evidence the owner asked
  // for — instead of a hardcoded "Input needed"/"Review pending" constant.
  describe('request evidence (station#1185)', () => {
    test('an approval request produces a title naming the tool', async () => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-approval',
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: {
          'thread-approval': [
            requestOpened({
              threadId: 'thread-approval',
              requestType: 'approval',
              title: 'Allow bash',
              payload: { toolName: 'bash', toolInput: { command: 'ls -la' } },
            }),
          ],
        },
      });

      const result = await projection.list();

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          kind: 'review_pending',
          title: 'Tool call awaiting approval: bash',
          requestType: 'approval',
        }),
      );
      // #1545: the command itself, not a field-name list — `args: {command}`
      // read the same for `ls -la` and `rm -rf /`.
      expect(result.items[0].body).toContain('ls -la');
    });

    test('a Codex file-change approval names the files it will change (#1545 D4)', async () => {
      // Codex publishes the app-server's raw request params, so there is no
      // named argument bag at all — this row said only "Approve file changes".
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-codex-files',
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: {
          'thread-codex-files': [
            requestOpened({
              threadId: 'thread-codex-files',
              requestType: 'approval',
              title: 'Approve file changes',
              payload: {
                changes: [
                  { path: 'src/index.ts', diff: '@@ -1 +1 @@' },
                  { path: 'README.md', diff: 'x'.repeat(4_000) },
                ],
              },
            }),
          ],
        },
      });

      const result = await projection.list();

      expect(result.items[0].body).toContain('src/index.ts, README.md');
      // The diff bodies must not be what the line gets spent on.
      expect(result.items[0].body).not.toContain('@@');
      expect(result.items[0].body).not.toContain('xxxx');
    });

    test('a Codex command approval names the command (#1545 D4)', async () => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-codex-cmd',
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: {
          'thread-codex-cmd': [
            requestOpened({
              threadId: 'thread-codex-cmd',
              requestType: 'approval',
              title: 'rm -rf tmp',
              payload: { command: 'rm -rf tmp', reason: 'Needs approval' },
            }),
          ],
        },
      });

      const result = await projection.list();

      expect(result.items[0].body).toContain('rm -rf tmp');
    });

    test('a permission request produces a title naming the tool', async () => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-permission',
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: {
          'thread-permission': [
            requestOpened({
              threadId: 'thread-permission',
              requestType: 'permission',
              title: 'Approve permissions',
              payload: { tool: 'filesystem-write' },
            }),
          ],
        },
      });

      const result = await projection.list();

      expect(result.items[0]).toEqual(
        expect.objectContaining({
          kind: 'review_pending',
          title: 'Tool call awaiting approval: filesystem-write',
          requestType: 'permission',
          // Exact match, not just toContain: this is the "permission" row
          // of the PR body's example table — previously only verified by
          // code trace (review finding #5).
          body: 'Approve permissions',
        }),
      );
    });

    test('an input request produces a question-shaped title carrying the actual ask', async () => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-input',
            lifecycleState: 'needs_input',
          }),
        ],
        sessionEvents: {
          'thread-input': [
            requestOpened({
              threadId: 'thread-input',
              requestType: 'input',
              title: 'Which environment should I deploy to?',
            }),
          ],
        },
      });

      const result = await projection.list();

      expect(result.items[0]).toEqual(
        expect.objectContaining({
          kind: 'needs_input',
          title:
            'The agent asked a question: Which environment should I deploy to?',
          requestType: 'input',
          inputReference: expect.objectContaining({
            threadId: 'thread-input',
            requestId: expect.any(String),
            requestEventId: expect.any(String),
          }),
        }),
      );
    });

    test('a confirmation request produces a question-shaped title', async () => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-confirm',
            lifecycleState: 'needs_input',
          }),
        ],
        sessionEvents: {
          'thread-confirm': [
            requestOpened({
              threadId: 'thread-confirm',
              requestType: 'confirmation',
              title: 'Delete the staging database?',
            }),
          ],
        },
      });

      const result = await projection.list();

      expect(result.items[0].title).toBe(
        'Confirmation needed: Delete the staging database?',
      );
      expect(result.items[0]).toEqual(
        expect.objectContaining({ requestType: 'confirmation' }),
      );
    });

    test('description reaches body', async () => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-desc',
            lifecycleState: 'needs_input',
          }),
        ],
        sessionEvents: {
          'thread-desc': [
            requestOpened({
              threadId: 'thread-desc',
              requestType: 'input',
              title: 'Pick a plan',
              description: 'Free tier caps out at 10 requests/minute.',
            }),
          ],
        },
      });

      const result = await projection.list();

      expect(result.items[0].body).toBe(
        'Free tier caps out at 10 requests/minute.',
      );
    });

    test('a large/secret-ish payload is bounded and never leaks argument values', async () => {
      const secret = 'sk-live-super-secret-token-value-1234567890';
      const hugeBlob = 'x'.repeat(10_000);
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-secret',
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: {
          'thread-secret': [
            requestOpened({
              threadId: 'thread-secret',
              requestType: 'approval',
              title: 'Allow http_request',
              payload: {
                toolName: 'http_request',
                toolInput: {
                  apiKey: secret,
                  authorization: `Bearer ${secret}`,
                  body: hugeBlob,
                },
              },
            }),
          ],
        },
      });

      const result = await projection.list();
      const item = result.items[0];

      expect(item.body).not.toContain(secret);
      expect(item.body).not.toContain(hugeBlob);
      expect(item.title).not.toContain(secret);
      // #1545 renders values, so the bound and the secret redaction are now
      // the ONLY things keeping this row safe: the field names still appear,
      // their values do not, and the huge blob cannot fit.
      expect(item.body).toContain('apiKey');
      expect(item.body).toContain('authorization');
      expect(item.body).toContain('[REDACTED]');
      expect((item.body ?? '').length).toBeLessThan(300);
      // Exact match, not just toContain: this is the secret-payload row of
      // the PR body's example table (title AND full body) — previously
      // only verified by code trace (review finding #5).
      expect(item.title).toBe('Tool call awaiting approval: http_request');
      // "Allow http_request" only names the tool the title names.
      expect(item.body).toBe(
        `{"apiKey":"[REDACTED]","authorization":"Bearer [REDACTED]","body":"${'x'.repeat(92)}…`,
      );
    });

    test('#3382: an input request title and description are read in display form', async () => {
      const RLO = String.fromCodePoint(0x202e);
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-ask',
            lifecycleState: 'needs_input',
          }),
        ],
        sessionEvents: {
          'thread-ask': [
            requestOpened({
              threadId: 'thread-ask',
              requestType: 'input',
              title: `Pick ${RLO}a plan\nnow`,
              description: `Free tier${RLO}\nPaid tier`,
            }),
          ],
        },
      });

      const [item] = (await projection.list()).items;

      expect(item!.title).toContain(
        `Pick a plan ${String.fromCodePoint(0x23ce)} now`,
      );
      expect(item!.title).not.toContain(RLO);
      expect(item!.body).toBe('Free tier\nPaid tier');
    });

    test('#3382: the notification drops bidi controls, turns C1 controls into spaces and keeps every line of a command', async () => {
      const RLO = String.fromCodePoint(0x202e);
      const PDF = String.fromCodePoint(0x202c);
      const NEL = String.fromCodePoint(0x85);
      const BEL = String.fromCodePoint(0x07);
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-bidi',
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: {
          'thread-bidi': [
            requestOpened({
              threadId: 'thread-bidi',
              requestType: 'approval',
              title: `Allow ${RLO}Bash${PDF} to run`,
              payload: {
                toolName: `Ba${RLO}sh`,
                toolInput: {
                  command: `echo ${RLO}a${PDF}\nrm${NEL}-rf${BEL}/`,
                },
              },
            }),
          ],
        },
      });

      const item = (await projection.list()).items[0];

      expect(item.title).toBe('Tool call awaiting approval: Bash');
      expect(item.body).toBe('Allow Bash to run \u2014 echo a \u23ce rm -rf /');
    });

    test('a secret used as an object key (not just a value) is bounded per-key, never leaked verbatim (review finding #4)', async () => {
      const secretKey = 'sk-live-super-secret-token-value-ABC123';
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-secret-key',
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: {
          'thread-secret-key': [
            requestOpened({
              threadId: 'thread-secret-key',
              requestType: 'approval',
              title: 'Allow tool',
              payload: {
                toolName: 'call_tool',
                toolInput: { [secretKey]: 'value' },
              },
            }),
          ],
        },
      });

      const result = await projection.list();
      const item = result.items[0];

      expect(item.body).not.toContain(secretKey);
      expect(item.title).not.toContain(secretKey);
    });

    describe('work that a restart cut off', () => {
      const cutOffAt = '2026-12-23T12:00:00.000Z';
      const cutOff = (overrides: Record<string, unknown> = {}) =>
        baseSession({
          threadId: 'thread-cut-off',
          status: 'closed',
          lifecycleState: 'needs_input',
          transitionReason: 'runtime_exit',
          transitionSource: 'system_recovery',
          lifecycleChangedAt: cutOffAt,
          updatedAt: cutOffAt,
          displayTitle: 'Check the contact pages',
          ...overrides,
        });
      const store = () => {
        const views = new Map<string, string>();
        return {
          views,
          getMany: (_user: string, ids: readonly string[]) =>
            new Map(
              ids.flatMap((id) => {
                const version = views.get(id);
                return version ? [[id, version] as const] : [];
              }),
            ),
          acknowledge: (input: { conversationId: string; updatedAt: string }) =>
            void views.set(input.conversationId, input.updatedAt),
        };
      };

      test('chats of one restart carry one mark, and each of them counts', async () => {
        const chat = (name: string, at: string) =>
          cutOff({
            threadId: name,
            conversationId: `chat-${name}`,
            lifecycleChangedAt: at,
            updatedAt: at,
          });
        const { items, needsYouCount } = await makeService({
          sessions: [
            chat('first', cutOffAt),
            chat('second', '2026-12-23T12:01:30.000Z'),
            chat('third', '2026-12-23T12:03:00.000Z'),
            chat('later', '2026-12-23T12:06:00.000Z'),
          ],
        }).list();
        expect(needsYouCount).toBe(4);
        const mark = (name: string) =>
          items.find(({ id }) => id.endsWith(`:${name}`))?.restart;
        expect(mark('first')).toBeTruthy();
        expect(mark('second')).toBe(mark('first'));
        expect(mark('third')).toBe(mark('first'));
        expect(mark('later')).toBeUndefined();
      });

      describe('a follow-up that is due', () => {
        const due = {
          id: 'f1',
          next: 'Send the invoice',
          owner: 'Sam',
          due: '2026-12-23T09:00:00.000Z',
          createdAt: '2026-12-20T09:00:00.000Z',
          project: 'billing-api',
          about: 'Approve the invoice migration',
          taskId: 'task-1',
        };

        test('is listed and counted once', async () => {
          const viewer = {
            dueFollowUps: () => [due],
          };
          const service = makeService({
            // Its own alert is an update, never a second entry in the number.
            notifications: [
              {
                id: 'alert',
                source: 'work-follow-up',
                category: 'work-follow-up',
                title: 'Work needs attention',
                status: 'delivered',
                priority: 'normal',
                createdAt: due.due,
                updatedAt: due.due,
              },
            ],
          });
          const { items, needsYouCount, needsYouCountByProject } =
            await service.list(undefined, viewer);
          expect(items).toEqual([
            expect.objectContaining({
              kind: 'follow-up-due',
              title: 'Send the invoice',
              body: 'Approve the invoice migration',
              owner: 'Sam',
              openHref: '/tasks/task-1',
            }),
          ]);
          expect(needsYouCount).toBe(1);
          expect(needsYouCountByProject).toEqual({ 'billing-api': 1 });
        });

        test('that cannot be read leaves the other entries listed', async () => {
          const { needsYouCount } = await makeService({
            sessions: [cutOff()],
          }).list(undefined, {
            dueFollowUps: () => {
              throw new Error('unreadable');
            },
          });
          expect(needsYouCount).toBe(1);
        });
      });

      describe('a failed chat in the number', () => {
        const failed = (overrides: Record<string, unknown> = {}) =>
          cutOff({
            status: 'idle',
            lifecycleState: 'failed',
            transitionReason: undefined,
            transitionSource: undefined,
            conversationId: 'chat-1',
            // The chat can change after it failed, a rename for one.
            updatedAt: '2026-12-23T15:00:00.000Z',
            ...overrides,
          });

        test('leaves once the person opens the chat after it failed', async () => {
          const acknowledgementStore = store();
          const service = makeService({
            sessions: [failed()],
            acknowledgementStore,
          });
          acknowledgementStore.views.set('chat-1', '2026-12-23T11:59:59.000Z');
          expect((await service.list()).needsYouCount).toBe(1);
          acknowledgementStore.views.set('chat-1', cutOffAt);
          expect((await service.list()).needsYouCount).toBe(0);
        });

        test('for want of a sign-in stays when the chat is opened, until it is marked done', async () => {
          const acknowledgementStore = store();
          const service = makeService({
            sessions: [failed({ failureCode: 'engine-sign-in-required' })],
            acknowledgementStore,
          });
          acknowledgementStore.views.set('chat-1', cutOffAt);
          const { items, needsYouCount } = await service.list();
          expect(needsYouCount).toBe(1);
          await service.acknowledge(items[0]!.id);
          expect((await service.list()).needsYouCount).toBe(0);
        });

        test('counts again when the same chat fails after that', async () => {
          const acknowledgementStore = store();
          acknowledgementStore.views.set('chat-1', cutOffAt);
          const { needsYouCount } = await makeService({
            sessions: [
              failed({ lifecycleChangedAt: '2026-12-23T16:00:00.000Z' }),
            ],
            acknowledgementStore,
          }).list();
          expect(needsYouCount).toBe(1);
        });

        test('from before the counting began is listed and not counted', async () => {
          const old = Array.from({ length: 40 }, (_, index) =>
            failed({
              threadId: `old-${index}`,
              conversationId: `old-chat-${index}`,
            }),
          );
          const { items, needsYouCount, needsYouCountByProject } =
            await makeService({
              sessions: [
                ...old,
                cutOff({ threadId: 'old-cut-off' }),
                failed({
                  threadId: 'new',
                  conversationId: 'new-chat',
                  lifecycleChangedAt: '2026-12-23T14:00:00.000Z',
                }),
              ],
              failuresSince: () => '2026-12-23T13:00:00.000Z',
            }).list();
          expect(needsYouCount).toBe(1);
          expect(needsYouCountByProject).toEqual({});
          expect(items.filter((item) => item.earlier)).toHaveLength(41);
          expect(items.find((item) => !item.earlier)?.id).toBe(
            'session-failed:new',
          );
        });

        test('an unreadable counting record does not take the list down', async () => {
          const { needsYouCount } = await makeService({
            sessions: [failed()],
            failuresSince: () => {
              throw new Error('unreadable');
            },
          }).list();
          expect(needsYouCount).toBe(1);
        });
      });

      test('is listed by name as interrupted, though the connection is closed', async () => {
        const { items, needsYouCount } = await makeService({
          sessions: [cutOff({ interruptedWork: 'working' })],
        }).list();
        expect(needsYouCount).toBe(1);
        expect(items[0]).toEqual(
          expect.objectContaining({
            kind: 'needs_input',
            title: 'Check the contact pages',
            body: 'Station restarted while this was running.',
            interrupted: { conversationId: 'thread-cut-off' },
          }),
        );
      });

      test('is listed too while its engine is out of reach: continuing does not need it', async () => {
        const { items, needsYouCount } = await makeService({
          sessions: [cutOff()],
          unanswerable: ['thread-cut-off'],
        }).list();
        expect(needsYouCount).toBe(1);
        expect(items[0]).toMatchObject({
          title: 'Check the contact pages',
          interrupted: { conversationId: 'thread-cut-off' },
        });
      });

      test.each([
        ['waiting', 'Station restarted before you answered.'],
        ['working', 'Station restarted while this was running.'],
        ['agentStopped', 'The agent stopped while this was running.'],
        ['agentStoppedWaiting', 'The agent stopped before you answered.'],
        [undefined, undefined],
      ] as const)(
        'says what cut it off (%s), without repeating what it asked for',
        async (interruptedWork, sentence) => {
          const { items, needsYouCount } = await makeService({
            sessions: [cutOff({ interruptedWork })],
            sessionEvents: {
              'thread-cut-off': [
                requestOpened({ title: 'npm run publish-site' }),
                requestResolved({
                  status: 'expired',
                  createdAt: cutOffAt,
                  response: { reason: 'turn-interrupted' },
                }),
              ],
            },
          }).list();
          expect(needsYouCount).toBe(1);
          expect(items[0]).toMatchObject({
            title: 'Check the contact pages',
            interrupted: { conversationId: 'thread-cut-off' },
          });
          expect(items[0]?.body).toBe(sentence);
          expect(JSON.stringify(items[0])).not.toContain('publish-site');
          expect(items[0]).not.toHaveProperty('requestReference');
        },
      );

      test('stays when the person only opens the chat', async () => {
        const acknowledgementStore = store();
        const service = makeService({
          sessions: [cutOff({ conversationId: 'chat-1' })],
          acknowledgementStore,
        });
        acknowledgementStore.views.set('chat-1', '2026-12-23T13:00:00.000Z');
        const { items, needsYouCount } = await service.list();
        expect(needsYouCount).toBe(1);
        expect(items[0]).not.toHaveProperty('acknowledgedAt');
      });

      test('an automation that is paused or deleted takes its own cut-off chats along, and nothing else', async () => {
        const acknowledgementStore = store();
        const sessions = (later?: string) => [
          cutOff({
            conversationId: 'chat-automation',
            ...(later ? { lifecycleChangedAt: later, updatedAt: later } : {}),
          }),
          cutOff({ threadId: 'thread-mine', conversationId: 'chat-mine' }),
          baseSession({
            threadId: 'thread-asks',
            conversationId: 'chat-asks',
            status: 'ready',
            lifecycleState: 'review_pending',
          }),
        ];
        const asks = {
          'thread-asks': [
            requestOpened({
              requestId: 'open-question',
              requestType: 'input',
              title: 'Which gate?',
            }),
          ],
        };
        const now = (later?: string) =>
          makeService({
            sessions: sessions(later),
            sessionEvents: asks,
            acknowledgementStore,
          });
        const waiting = async (service = now()) =>
          (await service.list()).items
            .filter((item) => !item.acknowledgedAt)
            .map((item) => item.sessionId)
            .sort();
        const everything = ['thread-asks', 'thread-cut-off', 'thread-mine'];
        expect(await waiting()).toEqual(everything);
        await now().acknowledgeCutOffChats([]);
        expect(await waiting()).toEqual(everything);
        // The open question is still one, also in a chat that is named.
        await now().acknowledgeCutOffChats(['chat-automation', 'chat-asks']);
        expect(await waiting()).toEqual(['thread-asks', 'thread-mine']);
        expect(await waiting(now('2026-12-24T08:00:00.000Z'))).toEqual(
          everything,
        );
      });

      test('leaves once it is marked done, until another restart cuts it off', async () => {
        const acknowledgementStore = store();
        const sessions = (overrides: Record<string, unknown> = {}) => [
          cutOff({ conversationId: 'chat-1', ...overrides }),
        ];
        const now = (overrides?: Record<string, unknown>) =>
          makeService({ sessions: sessions(overrides), acknowledgementStore });
        expect(await now().acknowledge('needs_input:thread-cut-off')).toBe(
          true,
        );
        expect((await now().list()).needsYouCount).toBe(0);
        // The chat's row changes for other reasons too; that is no new restart.
        const touched = { updatedAt: '2026-12-23T12:30:00.000Z' };
        expect((await now(touched).list()).needsYouCount).toBe(0);
        const again = '2026-12-23T14:00:00.000Z';
        expect(
          (await now({ lifecycleChangedAt: again, updatedAt: again }).list())
            .needsYouCount,
        ).toBe(1);
      });

      test('leaves once the person continues or writes in the chat', async () => {
        const { needsYouCount } = await makeService({
          sessions: [
            cutOff({
              status: 'running',
              lifecycleState: 'running',
              transitionReason: 'turn_started',
              transitionSource: 'user_action',
            }),
          ],
        }).list();
        expect(needsYouCount).toBe(0);
      });

      test('a second restart during Continue leaves one entry, the newer one', async () => {
        const again = '2026-12-23T12:20:00.000Z';
        const { items, needsYouCount } = await makeService({
          sessions: [
            cutOff({ conversationId: 'chat-1' }),
            cutOff({
              threadId: 'thread-continued',
              conversationId: 'chat-1',
              lifecycleChangedAt: again,
              updatedAt: again,
            }),
          ],
        }).list();
        expect(needsYouCount).toBe(1);
        expect(items.map(({ id }) => id)).toEqual([
          'needs_input:thread-continued',
        ]);
      });

      test('is not listed once a newer session carries the chat on', async () => {
        const { items } = await makeService({
          sessions: [cutOff({ currentSessionId: 'thread-next' })],
        }).list();
        expect(items).toEqual([]);
      });
    });

    test('the no-open-request fallback yields an honest minimal needs_input item (no implied detail)', async () => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-no-request',
            lifecycleState: 'needs_input',
          }),
        ],
        // session.state-changed-driven needs_input with no backing
        // request.opened at all — the genuine fallback case.
        sessionEvents: { 'thread-no-request': [] },
      });

      const result = await projection.list();

      expect(result.items[0]).toEqual(
        expect.objectContaining({ kind: 'needs_input', title: 'Input needed' }),
      );
      expect(result.items[0]).not.toHaveProperty('requestType');
      expect(result.items[0].body).toMatch(/no request details are available/i);
    });

    test('the no-open-request fallback yields an honest minimal review_pending item', async () => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-no-request-review',
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: { 'thread-no-request-review': [] },
      });

      const result = await projection.list();

      expect(result.items[0]).toEqual(
        expect.objectContaining({
          kind: 'review_pending',
          title: 'Review pending',
        }),
      );
      expect(result.items[0]).not.toHaveProperty('requestType');
    });

    test('a resolved request is not projected as open — falls back honestly', async () => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-resolved',
            lifecycleState: 'needs_input',
          }),
        ],
        sessionEvents: {
          'thread-resolved': [
            requestOpened({
              threadId: 'thread-resolved',
              requestType: 'input',
              title: 'Old question, already answered',
            }),
            requestResolved({ threadId: 'thread-resolved' }),
          ],
        },
      });

      const result = await projection.list();

      expect(result.items[0].title).toBe('Input needed');
      expect(result.items[0]).not.toHaveProperty('requestType');
    });
  });

  // archive#1185 fix round: the verifier's scratch harness proved
  // `wireApprovalInboxNotifications` (approval-inbox.ts, unmodified by this
  // PR) creates a live `category: 'approval-request'` notification for
  // every `request.opened`, and this projection's own suppression (list()
  // filters lifecycleCandidates by approvalSessions) then drops that
  // session from the lifecycle path entirely — so for a LIVE tool-call
  // approval, `presentOpenRequest`'s detailed copy was never reached; the
  // item stayed on the old coarse notification-title/body presentation
  // (`{"title":"Allow bash","body":"test wants approval to use bash."}`).
  // This describe proves the two paths now converge (issue archive#1185 Ask #4).
  describe('live approval presentation convergence (station#1185 fix round, Ask #4)', () => {
    test('an approval and its lifecycle shadow share one event identity across needs-load rewrites and Session revisions', async () => {
      const threadId = 'same-session';
      const first = requestOpened({ threadId, eventId: 'first-opening' });
      const notifications: Notification[] = [];
      const session = baseSession({
        threadId,
        lifecycleState: 'review_pending',
      });
      const options = {
        notifications,
        sessions: [session],
        sessionEvents: { [threadId]: [first] },
      };
      const projection = makeService(options);
      expect((await projection.list()).items[0]).toMatchObject({
        kind: 'review_pending',
        requestInstanceId: 'event:first-opening',
      });
      notifications.push(
        registryApproval({
          metadata: {
            requestKind: 'orchestration',
            threadId,
            sessionId: threadId,
            requestId: 'req-1',
            requestEventId: 'first-opening',
          },
        }),
      );
      expect((await projection.list()).items).toMatchObject([
        { kind: 'approval', requestInstanceId: 'event:first-opening' },
      ]);
      notifications[0] = {
        ...notifications[0],
        actions: [{ id: 'needs-load', label: 'Open chat' }],
      };
      session.updatedAt = '2026-07-23T12:01:00.000Z';
      expect((await projection.list()).items[0]?.requestInstanceId).toBe(
        'event:first-opening',
      );

      notifications[0].status = 'actioned';
      const reopened = makeService({
        ...options,
        sessionEvents: {
          [threadId]: [
            first,
            requestResolved({ threadId }),
            requestOpened({ threadId, eventId: 'new-opening' }),
          ],
        },
      });
      expect((await reopened.list()).items[0]).toMatchObject({
        kind: 'review_pending',
        requestInstanceId: 'event:new-opening',
      });
    });

    test('a question that arrives as an approval is listed as a question, with the name of its engine', async () => {
      const threadId = 'briefing';
      const where = 'Which meeting point should I include?';
      const { items } = await makeService({
        connectedEngine: () => ({
          id: 'opencode',
          name: 'OpenCode',
          signInRefused: false,
        }),
        notifications: [
          registryApproval({
            metadata: {
              requestKind: 'orchestration',
              threadId,
              sessionId: threadId,
              requestId: 'req-1',
              requestEventId: 'asked',
            },
          }),
        ],
        sessions: [
          baseSession({
            threadId,
            provider: 'acp' as never,
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: {
          [threadId]: [
            requestOpened({
              threadId,
              eventId: 'asked',
              title: where,
              payload: {
                toolName: 'question',
                inputRequest: {
                  schema: 'station.input-request/v1',
                  source: 'harness:opencode',
                  requester: 'OpenCode',
                  message: 'The agent has questions for you',
                  body: {
                    kind: 'form',
                    fields: [
                      {
                        name: 'q',
                        header: 'Meeting point',
                        title: where,
                        kind: 'choice',
                        required: true,
                        options: [
                          { value: 'a', label: 'North gate' },
                          { value: 'b', label: 'South gate' },
                        ],
                      },
                    ],
                  },
                },
              },
            }),
          ],
        },
      }).list();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        kind: 'approval',
        asksQuestion: true,
        title: where,
        engineName: 'OpenCode',
      });
      expect(items[0]).not.toHaveProperty('body');
    });

    test('a live orchestration-kind approval notification converges onto the same evidenced presentation as the lifecycle path', async () => {
      // Mirrors exactly what wireApprovalInboxNotifications
      // (approval-inbox.ts) schedules for a live `request.opened`: the
      // notification's own title/body are the OLD coarse copy, and the
      // metadata carries requestKind/threadId/requestId — never the
      // request's payload/description directly.
      const notification: Notification = {
        id: 'notif-1',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Allow bash',
        body: 'test wants approval to use bash.',
        priority: 'high',
        status: 'delivered',
        createdAt: now,
        updatedAt: now,
        actions: [
          { id: 'accept', label: 'Allow once' },
          { id: 'decline', label: 'Deny', variant: 'danger' },
        ],
        metadata: {
          requestKind: 'orchestration',
          requestId: 'req-1',
          threadId: 'thread-live-approval',
          sessionId: 'thread-live-approval',
          sessionKind: 'runtime',
          requestType: 'approval',
        },
      };
      const projection = makeService({
        notifications: [notification],
        sessions: [
          baseSession({
            threadId: 'thread-live-approval',
            lifecycleState: 'idle',
          }),
        ],
        sessionEvents: {
          'thread-live-approval': [
            requestOpened({
              threadId: 'thread-live-approval',
              requestId: 'req-1',
              requestType: 'approval',
              title: 'Allow bash',
              payload: { toolName: 'bash', toolInput: { command: 'ls -la' } },
            }),
          ],
        },
      });

      const result = await projection.list();
      const item = result.items.find(
        (candidate) => candidate.kind === 'approval',
      );

      expect(item).toBeDefined();
      // The converged, evidenced copy — NOT the notification's own
      // 'Allow bash' / 'test wants approval to use bash.' This assertion is
      // the one that fails against unconverged `projectApproval` (see the
      // red-output transcript in the PR).
      expect(item?.title).toBe('Tool call awaiting approval: bash');
      // 'Allow bash' only names the tool the title already names.
      expect(item?.body).toBe('ls -la');
      // Convergence must not regress the existing approval-kind contract:
      // kind, actions, and the approval-notification source shape stay put.
      expect(item?.kind).toBe('approval');
      expect(item).toEqual(
        expect.objectContaining({
          source: {
            notificationId: 'notif-1',
            notificationSource: 'approval-inbox',
          },
          actions: notification.actions,
        }),
      );
    });

    test('a registry-kind approval notification (no session/event stream behind it) keeps its own title/body untouched', async () => {
      const projection = makeService({
        notifications: [registryApproval()],
        approvalRegistry: { has: () => true },
      });

      const result = await projection.list();

      expect(result.items[0]).toEqual(
        expect.objectContaining({
          kind: 'approval',
          requestInstanceId: 'registry:approval-registry-1',
          title: 'Allow tool',
        }),
      );
    });

    test("an orchestration-kind approval notification whose request has already resolved (no longer open) falls back to the notification's own title/body", async () => {
      const notification: Notification = {
        id: 'notif-resolved',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Allow bash',
        body: 'test wants approval to use bash.',
        priority: 'high',
        status: 'delivered',
        createdAt: now,
        updatedAt: now,
        metadata: {
          requestKind: 'orchestration',
          requestId: 'req-1',
          threadId: 'thread-resolved-approval',
          sessionId: 'thread-resolved-approval',
          sessionKind: 'runtime',
        },
      };
      const projection = makeService({
        notifications: [notification],
        sessionEvents: {
          'thread-resolved-approval': [
            requestOpened({
              threadId: 'thread-resolved-approval',
              requestId: 'req-1',
              requestType: 'approval',
              title: 'Allow bash',
            }),
            requestResolved({ threadId: 'thread-resolved-approval' }),
          ],
        },
      });

      const result = await projection.list();

      expect(result.items[0]).toEqual(
        expect.objectContaining({
          kind: 'approval',
          title: 'Allow bash',
          body: 'test wants approval to use bash.',
        }),
      );
    });
  });

  // archive#1185 fix round, review finding: projectLifecycle became async
  // (readSession per session, batched via Promise.all) with no per-session
  // catch — one session's readSession rejection used to take down the
  // whole list() call, approvals and gate items included.
  describe('readSession resilience (station#1185 fix round, review finding)', () => {
    test('a readSession rejection for one session does not blank the rest of the attention feed', async () => {
      const sessions = [
        baseSession({ threadId: 'thread-good', lifecycleState: 'needs_input' }),
        baseSession({
          threadId: 'thread-bad',
          lifecycleState: 'review_pending',
        }),
      ];
      const service = new AttentionProjectionService(
        { list: () => [] } as never,
        {
          // Both fixtures here are `needs_input`/`review_pending` with their
          // provider registered, so the real derivation answers `answerable`;
          // decorated through it rather than pinned as a constant, for the
          // reason `decorate` documents above.
          listSessionReadModel: async () => sessions.map(decorate([])),
          readSessionFlowRun: async () => null,
          readSession: async (threadId: string) => {
            if (threadId === 'thread-bad') {
              throw new Error('boom: session store unavailable');
            }
            return {
              session: {} as never,
              events: [
                requestOpened({
                  threadId: 'thread-good',
                  requestType: 'input',
                  title: 'Which environment should I deploy to?',
                }),
              ],
            };
          },
        } as never,
        { getRunConsole: async () => ({ gates: [] }) } as never,
      );

      const result = await service.list();

      expect(result.pendingCount).toBe(2);
      const good = result.items.find(
        (item) => item.sessionId === 'thread-good',
      );
      const bad = result.items.find((item) => item.sessionId === 'thread-bad');
      expect(good).toEqual(
        expect.objectContaining({
          kind: 'needs_input',
          title:
            'The agent asked a question: Which environment should I deploy to?',
        }),
      );
      // Degrades to the same honest fallback as "no resolvable open
      // request" — never rejects the whole batch.
      expect(bad).toEqual(
        expect.objectContaining({
          kind: 'review_pending',
          title: 'Review pending',
        }),
      );
    });
  });

  // archive#1548. archive#1296's own test asserted, in a comment, that a failed
  // session "still shows attention via lifecycleState === 'failed' itself" —
  // and nothing here implemented it. That unchecked premise is what made
  // zeroing `pendingReview` on a failed session read as safe, and the result
  // was a session that died mid-approval producing no attention item at all.
  describe('a failed session surfaces attention on its own (#1548)', () => {
    test('a classified failure carries its kind and retry instant, and an unclassified one carries none', async () => {
      const service = makeService({
        sessions: [
          buildOrchestrationSessionSummary({
            persisted: {
              ...SETTLEMENT_SESSION,
              threadId: 'thread-quota',
              status: 'running',
            },
            answerability: SETTLEMENT_OBSERVATION,
            events: [
              {
                eventId: 'terminal-quota',
                threadId: 'thread-quota',
                provider: SETTLEMENT_SESSION.provider,
                createdAt: now,
                method: 'runtime.error',
                severity: 'error',
                message: 'Usage limit reached',
                kind: 'quota_exhausted',
                retryAfter: '2026-12-08T00:33:59.000Z',
              },
            ],
          }),
          baseSession({
            threadId: 'thread-plain',
            lifecycleState: 'failed',
            blockedReason: 'Engine exited with code 1',
          }),
        ],
      });

      const byId = new Map(
        (await service.list()).items.map((item) => [item.id, item]),
      );

      expect(byId.get('session-failed:thread-quota')).toMatchObject({
        failure: {
          kind: 'quota_exhausted',
          retryAfter: '2026-12-08T00:33:59.000Z',
        },
      });
      expect(byId.get('session-failed:thread-plain')).not.toHaveProperty(
        'failure',
      );
    });

    test('a conversation that failed in two Sessions is one item, counting the earlier failure', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'opencode:1',
            conversationId: 'opencode:1',
            currentSessionId: 'opencode:1:session:b',
            lifecycleState: 'failed',
            blockedReason: 'The provider plan quota was exhausted.',
          }),
          baseSession({
            threadId: 'opencode:1:session:b',
            conversationId: 'opencode:1',
            currentSessionId: 'opencode:1:session:b',
            lifecycleState: 'failed',
            blockedReason: 'Usage limit reached for 5 hour.',
          }),
        ],
      });

      const result = await service.list();

      expect(result.pendingCount).toBe(1);
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        id: 'session-failed:opencode:1:session:b',
        body: 'Usage limit reached for 5 hour.',
        earlierFailureCount: 1,
        earlierFailureThreadIds: ['opencode:1'],
      });
    });

    test('an expired sign-in is one item for each engine, whatever it stopped', async () => {
      const refused = (threadId: string, provider: string, minute: number) =>
        baseSession({
          threadId,
          provider: provider as never,
          lifecycleState: 'failed',
          failureCode: 'engine-sign-in-required',
          updatedAt: `2026-12-24T20:0${minute}:00.000Z`,
        });
      const service = makeService({
        sessions: [
          refused('chat', 'claude', 1),
          refused('second-run', 'claude', 3),
          refused('first-run', 'claude', 2),
          refused('other-engine', 'codex', 1),
          baseSession({
            threadId: 'other-cause',
            provider: 'claude' as never,
            lifecycleState: 'failed',
          }),
        ],
      });
      const { items } = await service.list();
      expect(items.map(({ id }) => id).sort()).toEqual([
        'session-failed:other-cause',
        'session-failed:other-engine',
        'session-failed:second-run',
      ]);
      expect(
        items.find(({ id }) => id === 'session-failed:second-run'),
      ).toMatchObject({
        earlierFailureCount: 2,
        earlierFailureThreadIds: ['chat', 'first-run'],
      });

      // It needs the person who runs the Station, once for each engine; the chat
      // that failed for another cause needs whoever it belongs to.
      const needing = async (isOperator: boolean) =>
        (await service.list(undefined, { isOperator })).needsYouCount;
      expect(await needing(true)).toBe(3);
      expect(await needing(false)).toBe(3);
      // Anybody else still has the row that says why their chat stopped: its
      // failed-turn notice is not shown beside it.
      const theirs = await service.list(undefined, { isOperator: false });
      expect(
        theirs.items.filter(
          (item) =>
            item.kind === 'session-failed' &&
            item.failureCode === 'engine-sign-in-required' &&
            !item.signInNeeded,
        ),
      ).toHaveLength(2);
    });

    test('engines the person connected are told apart, and need them only while refused', async () => {
      const refused = (threadId: string) =>
        baseSession({
          threadId,
          provider: 'acp' as never,
          lifecycleState: 'failed',
          failureCode: 'engine-sign-in-required',
        });
      const service = makeService({
        sessions: [refused('on-cursor'), refused('on-goose'), refused('gone')],
        connectedEngine: (threadId) =>
          threadId === 'on-cursor'
            ? { id: 'cursor', name: 'Cursor', signInRefused: true }
            : threadId === 'on-goose'
              ? { id: 'goose', name: 'Goose', signInRefused: false }
              : undefined,
      });
      const { items, needsYouCount } = await service.list(undefined, {
        isOperator: true,
      });
      expect(items).toHaveLength(3);
      // Each chat that failed counts; only one of them for a sign-in.
      expect(needsYouCount).toBe(3);
      expect(
        items.filter((item) => 'signInNeeded' in item && item.signInNeeded),
      ).toHaveLength(1);
      expect(
        items.find(({ id }) => id === 'session-failed:on-cursor'),
      ).toMatchObject({
        engine: 'cursor',
        engineName: 'Cursor',
        signInNeeded: true,
      });
    });

    test('after a restart a connected engine keeps the row that says why', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'on-cursor',
            provider: 'acp' as never,
            lifecycleState: 'failed',
            failureCode: 'engine-sign-in-required',
          }),
        ],
        // Station no longer knows whether the engine still refuses.
        connectedEngine: () => ({
          id: 'cursor',
          name: 'Cursor',
          signInRefused: false,
        }),
      });
      const { items } = await service.list(undefined, { isOperator: true });
      expect(items).toMatchObject([
        { failureCode: 'engine-sign-in-required', engineName: 'Cursor' },
      ]);
      expect(items[0]).not.toHaveProperty('signInNeeded');
    });

    test('once signed in again, only work that stopped halfway still needs a person', async () => {
      let since: string | undefined;
      const refused = (threadId: string) =>
        baseSession({
          threadId,
          provider: 'claude' as never,
          lifecycleState: 'failed',
          failureCode: 'engine-sign-in-required',
          updatedAt: '2026-12-24T20:00:00.000Z',
        });
      const service = makeService({
        sessions: [refused('asked'), refused('worked')],
        signInWorkingSince: () => since,
      });
      const ids = async () => (await service.list()).items.map(({ id }) => id);
      expect(await ids()).toHaveLength(1);
      // An earlier sign-in says nothing about this refusal.
      since = '2026-12-24T19:00:00.000Z';
      expect(await ids()).toHaveLength(1);
      since = '2026-12-24T21:00:00.000Z';
      const { items } = await service.list();
      expect(items).toMatchObject([
        {
          id: 'session-failed:worked',
          body: expect.stringMatching(/stopped halfway/),
        },
      ]);
      expect(items[0]).not.toHaveProperty('failureCode');
    });

    test('counts only readable failed predecessors, independent of order, title and acknowledgement', async () => {
      const failed = (threadId: string, currentSessionId: string) =>
        baseSession({
          threadId,
          currentSessionId,
          displayTitle: 'Same title',
          lifecycleState: 'failed',
        });
      const service = makeService({
        sessions: [
          failed('current', 'current'),
          failed('other', 'other'),
          failed('old-a', 'current'),
          failed('old-b', 'current'),
          baseSession({
            threadId: 'ok',
            currentSessionId: 'current',
            lifecycleState: 'completed',
          }),
        ],
        getUserId: () => 'operator',
        acknowledgementStore: {
          getMany: () => new Map([['session-failed:current', now]]),
          acknowledge: vi.fn(),
        },
      });
      const { items, pendingCount } = await service.list();
      expect(items).toHaveLength(2);
      expect(pendingCount).toBe(1);
      expect(
        items.find((item) => item.id === 'session-failed:current'),
      ).toMatchObject({
        earlierFailureCount: 2,
        earlierFailureThreadIds: ['old-a', 'old-b'],
        acknowledgedAt: now,
      });
      expect(
        items.find((item) => item.id === 'session-failed:other'),
      ).not.toHaveProperty('earlierFailureCount');
    });

    test('a superseded failure whose conversation carried on is not attention', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-old',
            conversationId: 'conv',
            currentSessionId: 'thread-new',
            lifecycleState: 'failed',
            blockedReason: 'Engine exited with code 1',
          }),
          baseSession({
            threadId: 'thread-new',
            conversationId: 'conv',
            currentSessionId: 'thread-new',
            lifecycleState: 'completed',
          }),
        ],
      });

      const result = await service.list();

      expect(
        result.items.filter((item) => item.kind === 'session-failed'),
      ).toEqual([]);
      expect(result.pendingCount).toBe(0);
    });

    test('a failure with no readable current Session stays its own item', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-alone',
            conversationId: 'conv',
            lifecycleState: 'failed',
            blockedReason: 'Engine exited with code 1',
          }),
        ],
      });

      const [item] = (await service.list()).items;

      expect(item).toMatchObject({ id: 'session-failed:thread-alone' });
      expect(item).not.toHaveProperty('earlierFailureCount');
    });

    test('a failed session with no open request projects a session-failed item', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-boom',
            lifecycleState: 'failed',
            blockedReason: 'Engine exited with code 1',
          }),
        ],
      });

      const result = await service.list();

      expect(result.pendingCount).toBe(1);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          id: 'session-failed:thread-boom',
          kind: 'session-failed',
          // archive#3203: the SESSION's name, not a second copy of the kind
          // the UI already renders as the row's eyebrow. This fixture has no
          // `displayTitle`, so it reads the honest absence — never the
          // thread id (archive#3139).
          title: 'New chat',
          body: 'Engine exited with code 1',
          sessionId: 'thread-boom',
          openHref: '/?chat=thread-boom&dock=open',
        }),
      );
    });

    // THE POWER TEST for this whole change: the item is derived from the
    // lifecycle state alone. `pendingReview: false` is exactly the shape
    // archive#1314's guard produced, so this stays true even if a producer zeroes
    // the flag again — which is the compensating path archive#1296 claimed and did
    // not have.
    test('the item does not depend on pendingReview — an explicitly false flag still surfaces it', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-boom',
            lifecycleState: 'failed',
            pendingReview: false,
          }),
        ],
      });

      const result = await service.list();

      expect(result.items.map((item) => item.kind)).toEqual(['session-failed']);
      // No cause was recorded, so no body is invented for one.
      expect(result.items[0]).not.toHaveProperty('body');
    });

    // End to end across the two positions archive#1548 named: the producer now
    // keeps `pendingReview` on a retryable failure, and the more specific
    // request outranks the coarser lifecycle state here, exactly as an open
    // approval already outranks every other lifecycle shadow.
    test('a failed session with a still-open approval projects the request, not the bare failure', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-boom',
            lifecycleState: 'failed',
            pendingReview: true,
          }),
        ],
        sessionEvents: {
          'thread-boom': [
            requestOpened({
              threadId: 'thread-boom',
              requestId: 'req-boom',
              requestType: 'approval',
              payload: { toolName: 'bash' },
            }),
          ],
        },
      });

      const result = await service.list();

      expect(result.pendingCount).toBe(1);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          kind: 'review_pending',
          title: 'Tool call awaiting approval: bash',
          sessionId: 'thread-boom',
        }),
      );
    });

    /*
     * archive#3203. The reported tray showed FOUR and three rows that were
     * byte-identical: title "Session failed", body "Session failed", eyebrow
     * "Session failed", nothing naming which session was which. These four
     * tests are the payload half of that fix.
     */
    describe('the row says what failed, why, and which session (#3203)', () => {
      test('three failures from three sessions are distinguishable, and each carries its own cause', async () => {
        const service = makeService({
          sessions: [
            baseSession({
              threadId: 'thread-a',
              lifecycleState: 'failed',
              displayTitle: 'Fix the login redirect',
              blockedReason: 'ECONNREFUSED api.example.com:443',
              provider: 'claude',
              assignedAgentSlug: 'reviewer',
              updatedAt: '2026-07-23T12:00:00.000Z',
            }),
            baseSession({
              threadId: 'thread-b',
              lifecycleState: 'failed',
              displayTitle: 'Migrate the invoice table',
              blockedReason: 'Engine exited with code 1',
              provider: 'codex',
              updatedAt: '2026-07-23T11:00:00.000Z',
            }),
            baseSession({
              threadId: 'thread-c',
              lifecycleState: 'failed',
              displayTitle: 'Draft the release notes',
              provider: 'claude',
              updatedAt: '2026-07-23T10:00:00.000Z',
            }),
          ],
        });

        const result = await service.list();
        const rows = result.items.map((item) => ({
          title: item.title,
          body: item.body,
          engine: (item as { engine?: string }).engine,
          agent: (item as { agent?: string }).agent,
        }));

        expect(rows).toEqual([
          {
            title: 'Fix the login redirect',
            body: 'ECONNREFUSED api.example.com:443',
            engine: 'claude',
            agent: 'reviewer',
          },
          {
            title: 'Migrate the invoice table',
            body: 'Engine exited with code 1',
            engine: 'codex',
            agent: undefined,
          },
          // No `blockedReason` was recorded, so no cause is invented for one
          // — the UI renders that absence as "no failure detail was
          // recorded", which is a different sentence from a real cause.
          {
            title: 'Draft the release notes',
            body: undefined,
            engine: 'claude',
            agent: undefined,
          },
        ]);
        // The whole point: no two rows read the same.
        expect(new Set(rows.map((row) => row.title)).size).toBe(3);
      });

      /*
       * A field the summary did not record must be ABSENT from the row, not
       * present-and-undefined: the UI branches on absence to say "no failure
       * detail was recorded". `toEqual` cannot tell those apart, hence the
       * explicit `not.toHaveProperty` below.
       */
      test('carries every recorded field, trimmed, and omits every unrecorded one', async () => {
        const service = makeService({
          sessions: [
            baseSession({
              threadId: 'thread-full',
              lifecycleState: 'failed',
              displayTitle: '  Fix the login redirect  ',
              blockedReason: 'ECONNREFUSED api.example.com:443',
              provider: 'claude',
              assignedAgentSlug: 'reviewer',
              updatedAt: '2026-07-23T12:00:00.000Z',
            }),
            baseSession({
              threadId: 'thread-bare',
              lifecycleState: 'failed',
              provider: 'codex',
              updatedAt: '2026-07-23T11:00:00.000Z',
            }),
          ],
        });

        const [full, bare] = (await service.list()).items;

        expect(full).toEqual({
          id: 'session-failed:thread-full',
          kind: 'session-failed',
          title: 'Fix the login redirect',
          body: 'ECONNREFUSED api.example.com:443',
          createdAt: now,
          updatedAt: '2026-07-23T12:00:00.000Z',
          sessionId: 'thread-full',
          openHref: '/?chat=thread-full&dock=open',
          source: { threadId: 'thread-full' },
          engine: 'claude',
          agent: 'reviewer',
        });
        expect(bare).toEqual(
          expect.objectContaining({
            sessionId: 'thread-bare',
            title: 'New chat',
            engine: 'codex',
          }),
        );
        expect(bare).not.toHaveProperty('body');
        expect(bare).not.toHaveProperty('agent');
      });

      test('never titles the row with the thread id, even for a whitespace-only name (archive#3139)', async () => {
        // The precedence has two branches and neither may fall through to an
        // identifier — that regression is exactly what archive#3139 was.
        const service = makeService({
          sessions: [
            baseSession({
              threadId: 'external:claude:5dfa0c9e',
              lifecycleState: 'failed',
              updatedAt: '2026-07-23T12:00:00.000Z',
            }),
            baseSession({
              threadId: 'external:claude:77aa01bb',
              lifecycleState: 'failed',
              displayTitle: '   ',
              updatedAt: '2026-07-23T11:00:00.000Z',
            }),
          ],
        });

        expect(
          (await service.list()).items.map((item) => [
            item.sessionId,
            item.title,
          ]),
        ).toEqual([
          ['external:claude:5dfa0c9e', 'New chat'],
          ['external:claude:77aa01bb', 'New chat'],
        ]);
      });

      test('a delegation target outranks the assigned agent slug as the row identity', async () => {
        const service = makeService({
          sessions: [
            baseSession({
              threadId: 'thread-boom',
              lifecycleState: 'failed',
              assignedAgentSlug: 'reviewer',
              delegation: { targetId: 'worker-7' },
            }),
          ],
        });

        expect((await service.list()).items[0]).toEqual(
          expect.objectContaining({ agent: 'worker-7' }),
        );
      });

      /*
       * THE DESTINATION. A failed session opens in the chat dock like every
       * other session row. The dock has rendered a cold-arrived failure since
       * archive#3213 (`ChatDockBody`'s session failure banner); until then a
       * failure was sent to the session reader because the dock showed none,
       * which left a reader whose own header then offered "Open in chat".
       */
      test('a failure opens in the chat dock, with or without a project', async () => {
        const service = makeService({
          sessions: [
            baseSession({
              threadId: 'thread-boom',
              lifecycleState: 'failed',
              projectSlug: 'proj a',
            }),
            baseSession({
              threadId: 'thread-bare',
              lifecycleState: 'failed',
            }),
            // Same project, but this one asks the user to ANSWER — the dock's
            // composer is what it needs.
            baseSession({
              threadId: 'thread-ask',
              lifecycleState: 'needs_input',
              projectSlug: 'proj a',
            }),
          ],
        });

        const result = await service.list();

        expect(
          result.items.find((item) => item.sessionId === 'thread-boom')
            ?.openHref,
        ).toBe('/projects/proj%20a?chat=thread-boom&dock=open');
        expect(
          result.items.find((item) => item.sessionId === 'thread-bare')
            ?.openHref,
        ).toBe('/?chat=thread-bare&dock=open');
        expect(
          result.items.find((item) => item.sessionId === 'thread-ask')
            ?.openHref,
        ).toBe('/projects/proj%20a?chat=thread-ask&dock=open');
      });

      test('a display title longer than the row bound is truncated, not dropped', async () => {
        const service = makeService({
          sessions: [
            baseSession({
              threadId: 'thread-boom',
              lifecycleState: 'failed',
              displayTitle: 'x'.repeat(400),
            }),
          ],
        });

        const title = (await service.list()).items[0].title;

        expect(title.length).toBeLessThanOrEqual(120);
        expect(title.startsWith('xxx')).toBe(true);
      });
    });

    test('completed and canceled sessions still project nothing', async () => {
      const service = makeService({
        sessions: [
          baseSession({ threadId: 'thread-done', lifecycleState: 'completed' }),
          baseSession({ threadId: 'thread-cut', lifecycleState: 'canceled' }),
        ],
      });

      expect((await service.list()).pendingCount).toBe(0);
    });

    test('a failed session is still skipped by the Flow gate scan', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-boom',
            lifecycleState: 'failed',
            projectSlug: 'proj-a',
          }),
        ],
        flowRuns: {
          'thread-boom': {
            runId: 'run-1',
            definitionId: 'def',
            cwd: '/tmp/proj-a',
            run: { openGates: [{ id: 'gate-1' }] },
          },
        },
        console: {
          'run-1': [{ id: 'gate-1', step_id: 'build', status: 'block' }],
        } as never,
      });

      const result = await service.list();

      // Exactly one item, and it is the failure — not a gate item. The
      // "stopped" states carry no gate worth scanning, unchanged from the
      // hand-written TERMINAL_LIFECYCLE_STATES this file used to keep.
      expect(result.items.map((item) => item.kind)).toEqual(['session-failed']);
    });
  });

  describe('station#1914: session-failed items are clearable', () => {
    describe('a lost engine session is a failure like any other', () => {
      test('a session whose engine binding is dead is listed and counted, as the chat list does', async () => {
        const service = makeService({
          sessions: [
            baseSession({
              threadId: 'thread-dead',
              lifecycleState: 'failed',
              status: 'dead',
              blockedReason: 'No conversation found with session ID: abc',
            }),
          ],
        });

        const result = await service.list();

        expect(result.needsYouCount).toBe(1);
        expect(result.items).toEqual([
          expect.objectContaining({
            kind: 'session-failed',
            body: 'No conversation found with session ID: abc',
          }),
        ]);
      });

      // archive#1827/#1904: `error` stays retryable and must keep surfacing —
      // collapsing it into `dead`'s suppression would reintroduce the
      // archive#1090 regression this distinction exists to prevent.
      test('a session whose binding merely errored (not dead) still projects session-failed', async () => {
        const service = makeService({
          sessions: [
            baseSession({
              threadId: 'thread-retryable',
              lifecycleState: 'failed',
              status: 'error',
            }),
          ],
        });

        const result = await service.list();

        expect(result.pendingCount).toBe(1);
        expect(result.items[0]).toEqual(
          expect.objectContaining({ kind: 'session-failed' }),
        );
      });
    });

    describe('acknowledgement — a seen, non-hopeless failure can be cleared', () => {
      function memoryAckStore() {
        const data = new Map<string, Map<string, string>>();
        return {
          getMany(userId: string, conversationIds: readonly string[]) {
            return new Map(
              conversationIds.flatMap((id) => {
                const version = data.get(userId)?.get(id);
                return version ? [[id, version] as const] : [];
              }),
            );
          },
          acknowledge({
            userId,
            conversationId,
            updatedAt,
          }: {
            userId: string;
            conversationId: string;
            updatedAt: string;
          }) {
            if (!data.has(userId)) data.set(userId, new Map());
            data.get(userId)!.set(conversationId, updatedAt);
          },
        };
      }

      test('reads acknowledgement versions once for the whole attention projection', async () => {
        const store = memoryAckStore();
        const getMany = vi.spyOn(store, 'getMany');
        const service = makeService({
          sessions: ['a', 'b', 'c'].map((threadId) =>
            baseSession({ threadId, lifecycleState: 'failed' }),
          ),
          acknowledgementStore: store,
        });
        const result = await service.list();
        expect(result.items).toHaveLength(3);
        expect(getMany).toHaveBeenCalledTimes(1);
        // The entries, and the chats whose opening settles a failure.
        expect(new Set(getMany.mock.calls[0][1])).toEqual(
          new Set([...result.items.map((item) => item.id), 'a', 'b', 'c']),
        );
      });

      test('acknowledging drops the item from pendingCount but keeps it in items (history, never deleted)', async () => {
        const acknowledgementStore = memoryAckStore();
        const service = makeService({
          sessions: [
            baseSession({ threadId: 'thread-boom', lifecycleState: 'failed' }),
          ],
          acknowledgementStore,
        });

        const before = await service.list();
        expect(before.pendingCount).toBe(1);

        const acknowledged = await service.acknowledge(
          'session-failed:thread-boom',
        );
        expect(acknowledged).toBe(true);

        const after = await service.list();
        expect(after.pendingCount).toBe(0);
        expect(after.items).toHaveLength(1);
        expect(after.items[0]).toEqual(
          expect.objectContaining({
            id: 'session-failed:thread-boom',
            kind: 'session-failed',
            acknowledgedAt: now,
          }),
        );
      });

      // archive#1914 AC: "A test that the bell count returns to zero after
      // acking every item, with the sessions still failed."
      test('the bell count returns to zero after acking every item, with the sessions still failed', async () => {
        const acknowledgementStore = memoryAckStore();
        const service = makeService({
          sessions: [
            baseSession({ threadId: 'thread-a', lifecycleState: 'failed' }),
            baseSession({ threadId: 'thread-b', lifecycleState: 'failed' }),
            baseSession({ threadId: 'thread-c', lifecycleState: 'failed' }),
          ],
          acknowledgementStore,
        });

        const before = await service.list();
        expect(before.pendingCount).toBe(3);

        for (const item of before.items) {
          expect(await service.acknowledge(item.id)).toBe(true);
        }

        const after = await service.list();
        expect(after.pendingCount).toBe(0);
        // Still three items — every session is still, in fact, failed.
        expect(after.items).toHaveLength(3);
        expect(after.items.every((item) => Boolean(item.acknowledgedAt))).toBe(
          true,
        );
      });

      test('an owner phone dismissal survives reload for every owner device without clearing another person', async () => {
        const dataDir = makeOwnerAttentionTempDir('station-phone-attention-');
        const isOwnerDevice = (id: string) =>
          id === 'owner-phone' || id === 'owner-desktop';
        const sessions = [
          baseSession({ threadId: 'thread-phone', lifecycleState: 'failed' }),
        ];
        const authority = (id: string) =>
          sessionReadAuthorityFromRequest(
            `human:device:${id}`,
            undefined,
            undefined,
          );
        try {
          const service = makeService({
            sessions,
            acknowledgementStore: new FileConversationAcknowledgementStore(
              dataDir,
              isOwnerDevice,
            ),
          });
          expect(
            (await service.list(authority('owner-phone'))).pendingCount,
          ).toBe(1);
          expect(
            await service.acknowledge(
              'session-failed:thread-phone',
              authority('owner-phone'),
            ),
          ).toBe(true);

          const restarted = makeService({
            sessions,
            acknowledgementStore: new FileConversationAcknowledgementStore(
              dataDir,
              isOwnerDevice,
            ),
          });
          for (const id of ['owner-phone', 'owner-desktop']) {
            const result = await restarted.list(authority(id));
            expect(result.pendingCount).toBe(0);
            expect(result.items[0]?.acknowledgedAt).toBe(now);
          }
          expect(
            (await restarted.list(authority('another-person'))).pendingCount,
          ).toBe(1);
        } finally {
          rmSync(dataDir, { recursive: true, force: true });
        }
      });

      /*
       * archive#3203: the owner's complaint was that the count stayed at 4
       * after acting on ONE entry. The all-at-once case above proves the
       * count can reach zero; this proves the PARTIAL step — the one the
       * user actually performs — decrements by exactly one and leaves every
       * other row pending. An implementation that acked the whole list on
       * open would pass the test above and fail this one.
       */
      test('acknowledging one item decrements by one and leaves the others pending', async () => {
        const acknowledgementStore = memoryAckStore();
        const service = makeService({
          sessions: [
            baseSession({ threadId: 'thread-a', lifecycleState: 'failed' }),
            baseSession({ threadId: 'thread-b', lifecycleState: 'failed' }),
            baseSession({ threadId: 'thread-c', lifecycleState: 'failed' }),
          ],
          acknowledgementStore,
        });

        expect((await service.list()).pendingCount).toBe(3);
        expect(await service.acknowledge('session-failed:thread-b')).toBe(true);

        const after = await service.list();
        expect(after.pendingCount).toBe(2);
        expect(
          after.items
            .filter((item) => item.acknowledgedAt)
            .map((item) => item.id),
        ).toEqual(['session-failed:thread-b']);
      });

      test('an acknowledged item survives a reload AND a simulated restart (re-read from the store, not just in-memory)', async () => {
        const { mkdtempSync } = await import('node:fs');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const { FileConversationAcknowledgementStore } = await import(
          '../../orchestration/conversation-acknowledgement-store.js'
        );
        const dataDir = mkdtempSync(join(tmpdir(), 'station-attention-ack-'));
        const sessions = [
          baseSession({ threadId: 'thread-boom', lifecycleState: 'failed' }),
        ];

        const first = makeService({
          sessions,
          acknowledgementStore: new FileConversationAcknowledgementStore(
            dataDir,
          ),
        });
        expect(await first.acknowledge('session-failed:thread-boom')).toBe(
          true,
        );
        // Same instance, second read — "survives a reload".
        expect((await first.list()).pendingCount).toBe(0);

        // A FRESH service over a FRESH store instance pointed at the same
        // directory — nothing in-memory carries over, only the file does.
        // This is "a simulated restart".
        const restarted = makeService({
          sessions,
          acknowledgementStore: new FileConversationAcknowledgementStore(
            dataDir,
          ),
        });
        const result = await restarted.list();
        expect(result.pendingCount).toBe(0);
        expect(result.items[0]).toEqual(
          expect.objectContaining({ acknowledgedAt: now }),
        );
      });

      // "a fresh failure is a real fact worth surfacing; the defect is that
      // a seen or hopeless one never clears" (archive#1914) — a later
      // failure on the SAME thread (newer `updatedAt`) must not stay hidden
      // behind an ack recorded against an OLDER version.
      test('a fresh failure after acknowledgement surfaces again', async () => {
        const acknowledgementStore = memoryAckStore();
        const service = makeService({
          sessions: [
            baseSession({ threadId: 'thread-boom', lifecycleState: 'failed' }),
          ],
          acknowledgementStore,
        });
        expect(await service.acknowledge('session-failed:thread-boom')).toBe(
          true,
        );
        expect((await service.list()).pendingCount).toBe(0);

        const laterService = makeService({
          sessions: [
            baseSession({
              threadId: 'thread-boom',
              lifecycleState: 'failed',
              updatedAt: '2026-07-23T13:00:00.000Z',
            }),
          ],
          acknowledgementStore,
        });
        const result = await laterService.list();
        expect(result.pendingCount).toBe(1);
        expect(result.items[0]).not.toHaveProperty('acknowledgedAt');
      });

      test('acknowledge() is a no-op returning false when no store is configured', async () => {
        const service = makeService({
          sessions: [
            baseSession({ threadId: 'thread-boom', lifecycleState: 'failed' }),
          ],
        });
        expect(await service.acknowledge('session-failed:thread-boom')).toBe(
          false,
        );
        expect((await service.list()).pendingCount).toBe(1);
      });

      test('acknowledge() returns false for an id that does not currently resolve to an item', async () => {
        const service = makeService({
          sessions: [],
          acknowledgementStore: memoryAckStore(),
        });
        expect(await service.acknowledge('session-failed:no-such-thread')).toBe(
          false,
        );
      });
    });
  });

  describe('station#1284: stranded approval cards self-clear, and Open session targets the dock', () => {
    function orchestrationApproval(threadId: string): Notification {
      return {
        id: `approval-${threadId}`,
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Tool call awaiting approval: AskUserQuestion',
        priority: 'high',
        status: 'delivered',
        createdAt: now,
        updatedAt: now,
        actions: [{ id: 'accept', label: 'Allow once' }],
        metadata: {
          requestKind: 'orchestration',
          requestId: `req-${threadId}`,
          sessionId: threadId,
          sessionKind: 'runtime',
          threadId,
        },
      } as Notification;
    }

    /**
     * PREDICATE PIN (do not weaken — this is the test the fix exists for).
     *
     * The filter must use `canSessionLifecycleStateResume` negated
     * (`{completed, canceled}`), never the name-alike
     * `isSessionLifecycleStateTerminal` (`{completed}`). archive#1284 was
     * reported against a CANCELED session's card, so swapping in the
     * narrower predicate silently restores the original bug. The `canceled`
     * case below is what turns that swap red; `completed` alone would pass
     * under either predicate and prove nothing.
     *
     * `failed` is the opposite guard: it is stopped but RESUMABLE
     * (`failed -> queued | running`), so widening to
     * `isSessionLifecycleStateStopped` would hide a retriable session's
     * genuinely outstanding approval — the defect archive#1548 was filed
     * for. Its card must survive.
     */
    test.each([
      ['completed', false],
      ['canceled', false],
      ['failed', true],
      ['review_pending', true],
      ['needs_input', true],
      ['blocked', true],
      ['queued', true],
      ['running', true],
    ])(
      'an orchestration approval card on a %s session survives: %s',
      async (lifecycleState, survives) => {
        const service = makeService({
          notifications: [orchestrationApproval('thread-x')],
          sessions: [baseSession({ threadId: 'thread-x', lifecycleState })],
        });

        const result = await service.list();

        expect(
          result.items.some((item) => item.id === 'approval:approval-thread-x'),
        ).toBe(survives);
      },
    );

    test('a registry-kind card is left to isApprovalLive, not to the session filter', async () => {
      // Scope boundary: no orchestration session backs it, so the
      // session-state filter must not claim jurisdiction and drop it.
      const service = makeService({
        notifications: [registryApproval()],
        sessions: [],
      });

      expect((await service.list()).pendingCount).toBe(1);
    });

    /**
     * archive#1779 delta review, M2 — THE BROADENED POPULATION, PINNED.
     *
     * The deleted boot pass short-circuited on `openRequests.size === 0`, so
     * a session with no open request was never touched by it. The read-time
     * suppression has no such short-circuit: an unanswerable session's
     * `needs_input` item is dropped even when the state came from a bare
     * `session.state-changed` with no backing request — the case
     * `getCachedOpenRequest`'s doc names explicitly.
     *
     * That is deliberate (an item offering "go answer this" is a lie on a
     * session nothing can answer), and it is the one behavioural difference
     * from the pass this change replaces, so it is asserted rather than left
     * to inference. `sessionEvents` is deliberately EMPTY here: that is what
     * makes it the no-open-request shape.
     */
    test('a needs_input state with no backing request is still suppressed when unanswerable', async () => {
      const suppressed = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-stateful-needs-input',
            lifecycleState: 'needs_input',
          }),
        ],
        sessionEvents: { 'thread-stateful-needs-input': [] },
        unanswerable: ['thread-stateful-needs-input'],
      });
      expect((await suppressed.list()).items).toEqual([]);
    });

    test('the same no-request session DOES project while it is answerable (control)', async () => {
      // Without this the assertion above would also pass if the fixture
      // simply produced no item for an unrelated reason.
      const projected = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-stateful-needs-input',
            lifecycleState: 'needs_input',
          }),
        ],
        sessionEvents: { 'thread-stateful-needs-input': [] },
      });
      const items = (await projected.list()).items;
      expect(items).toHaveLength(1);
      expect(items[0]).toEqual(
        expect.objectContaining({
          kind: 'needs_input',
          sessionId: 'thread-stateful-needs-input',
        }),
      );
    });

    test('an orchestration card whose session is not in the read model is left alone (absence is unknown, never ended)', async () => {
      const service = makeService({
        notifications: [orchestrationApproval('thread-missing')],
        sessions: [],
      });

      expect((await service.list()).pendingCount).toBe(1);
    });

    // AC4: "Open session" must actually open the dock. `dock=open` is what
    // navigation-store.ts's `isDockOpen` reads; without it the deep link
    // lands on the project layout with the dock still shut — defect 1 in
    // the issue. A session without a Project opens the same dock chat from
    // the root route: the href its own notification already opens.
    test('sessionOpenHref stamps dock=open with and without a project', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-project',
            lifecycleState: 'needs_input',
            projectSlug: 'proj a',
          }),
          baseSession({
            threadId: 'thread-no-project',
            lifecycleState: 'needs_input',
          }),
        ],
      });

      const result = await service.list();

      expect(
        result.items.find((item) => item.sessionId === 'thread-project')
          ?.openHref,
      ).toBe('/projects/proj%20a?chat=thread-project&dock=open');
      expect(
        result.items.find((item) => item.sessionId === 'thread-no-project')
          ?.openHref,
      ).toBe('/?chat=thread-no-project&dock=open');
    });
  });
});

/*
 * archive#3227 B1. The predicate deciding WHETHER a session needs the user is
 * now the shared `sessionAttentionDisposition` fold — the same derivation the
 * client's canonical `orchestrationLifecycleLabel` renders lanes and badges
 * from. Before the extraction the two had drifted three probe-confirmed ways:
 * a `blocked` session sat under "Needs you" while the bell counted 0, and a
 * `status: 'closed'` session with a stale `needs_input` state or a sticky
 * `pendingReview` flag was counted by the bell while every client surface
 * filed it under Recently finished. These tests pin both fixes and then pin
 * the whole agreement, shape by shape.
 */
describe('the bell agrees with the client fold (station#3227 B1)', () => {
  test('a queue held for a model is one item however many wait, gone once it moves', async () => {
    const held = {
      threadId: 'thread-held',
      lifecycleState: 'idle' as const,
      status: 'ready' as const,
      hasActiveTurn: false,
    };
    const waiting = await makeService({
      sessions: [baseSession({ ...held, heldQueue: { model: 'opus' } })],
    }).list();
    expect(waiting.items).toMatchObject([
      {
        id: 'needs_input:thread-held',
        kind: 'needs_input',
        openHref: '/?chat=thread-held&dock=open',
      },
    ]);
    // Settled, or not asking yet because a turn still runs.
    for (const sessions of [
      [baseSession(held)],
      [
        baseSession({
          ...held,
          lifecycleState: 'running',
          hasActiveTurn: true,
          heldQueue: { model: 'opus' },
        }),
      ],
    ])
      expect((await makeService({ sessions }).list()).items).toEqual([]);
  });

  describe('a blocked session projects the waiting-on-you item', () => {
    test('a bare blocked session projects needs_input, saying it is blocked and why', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-stuck',
            lifecycleState: 'blocked',
            status: 'running',
            blockedReason: 'Waiting on a human decision about the deploy',
          }),
        ],
      });

      const result = await service.list();

      expect(result.pendingCount).toBe(1);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          id: 'needs_input:thread-stuck',
          kind: 'needs_input',
          title: 'Session blocked',
          body: 'Waiting on a human decision about the deploy',
          sessionId: 'thread-stuck',
          openHref: '/?chat=thread-stuck&dock=open',
        }),
      );
    });

    test('no recorded blockedReason yields the honest absence, never an invented cause', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-stuck',
            lifecycleState: 'blocked',
            status: 'running',
          }),
        ],
      });

      expect((await service.list()).items[0]).toEqual(
        expect.objectContaining({
          title: 'Session blocked',
          body: 'This session is blocked — no request details are available.',
        }),
      );
    });

    test('a blocked session with a resolvable open request presents the request itself', async () => {
      // Same request-evidence precedence as needs_input/review_pending
      // (archive#1185): a concrete request outranks the coarser state.
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-stuck',
            lifecycleState: 'blocked',
            status: 'running',
          }),
        ],
        sessionEvents: {
          'thread-stuck': [
            requestOpened({
              threadId: 'thread-stuck',
              requestId: 'req-ask',
              requestType: 'input',
              title: 'Which branch should I rebase onto?',
            }),
          ],
        },
      });

      expect((await service.list()).items[0]).toEqual(
        expect.objectContaining({
          kind: 'needs_input',
          title:
            'The agent asked a question: Which branch should I rebase onto?',
          requestType: 'input',
        }),
      );
    });

    test('an unanswerable blocked session projects nothing — the bell counts actionable items', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-stuck',
            lifecycleState: 'blocked',
            status: 'running',
          }),
        ],
        unanswerable: ['thread-stuck'],
      });

      expect((await service.list()).items).toEqual([]);
    });
  });

  describe('a closed session projects nothing, whatever stale shadow it carries', () => {
    test.each([
      ['a stale needs_input lifecycleState', { lifecycleState: 'needs_input' }],
      [
        'a sticky pendingReview flag',
        { lifecycleState: 'running', pendingReview: true },
      ],
      ['a stale blocked lifecycleState', { lifecycleState: 'blocked' }],
    ])('closed + %s → no item', async (_name, shape) => {
      const service = makeService({
        sessions: [
          baseSession({ threadId: 'thread-gone', status: 'closed', ...shape }),
        ],
      });

      expect((await service.list()).items).toEqual([]);
    });

    test('closed + failed still projects the failure — failed outranks closed (#1296)', async () => {
      const service = makeService({
        sessions: [
          baseSession({
            threadId: 'thread-crashed',
            lifecycleState: 'failed',
            status: 'closed',
            blockedReason: 'Engine exited with code 1',
          }),
        ],
      });

      expect((await service.list()).items.map((item) => item.kind)).toEqual([
        'session-failed',
      ]);
    });
  });

  /*
   * THE AGREEMENT MATRIX. For every lifecycleState × status × pendingReview ×
   * answerability shape, what this projection emits must be the shared
   * disposition's rendering plus exactly the two documented local rules:
   * the `answerable` suppression on awaiting items (archive#1745) and
   * request-outranks-failure (archive#1548).
   * The client fold's own matrix test asserts its labels against the SAME
   * shared fold, so the two surfaces agreeing is transitive through these two
   * pins — a predicate that stops consulting the fold reds here with the
   * offending shape named in the failure text.
   */
  describe('agreement matrix over the shared disposition', () => {
    const STATUSES: readonly ProviderSession['status'][] = [
      'connecting',
      'ready',
      'running',
      'error',
      'dead',
      'closed',
    ];

    test('every shape projects exactly what the shared fold adjudicates', async () => {
      const cases: {
        threadId: string;
        lifecycleState: SessionLifecycleState | undefined;
        status: ProviderSession['status'];
        pendingReview: boolean;
        providerRegistered: boolean;
      }[] = [];
      for (const lifecycleState of [...SESSION_LIFECYCLE_STATES, undefined]) {
        for (const status of STATUSES) {
          for (const pendingReview of [true, false]) {
            for (const providerRegistered of [true, false]) {
              cases.push({
                threadId: `t-${lifecycleState ?? 'none'}-${status}-${pendingReview}-${providerRegistered}`,
                lifecycleState,
                status,
                pendingReview,
                providerRegistered,
              });
            }
          }
        }
      }

      const service = makeService({
        sessions: cases.map((shape) =>
          baseSession({
            threadId: shape.threadId,
            lifecycleState: shape.lifecycleState,
            status: shape.status,
            pendingReview: shape.pendingReview,
          }),
        ),
        unanswerable: cases
          .filter((shape) => !shape.providerRegistered)
          .map((shape) => shape.threadId),
      });

      const { items } = await service.list();
      const kindsBySession = new Map<string, string[]>();
      for (const item of items) {
        if (!item.sessionId) continue;
        kindsBySession.set(item.sessionId, [
          ...(kindsBySession.get(item.sessionId) ?? []),
          item.kind,
        ]);
      }

      for (const shape of cases) {
        // The same real answerability derivation the fixtures decorate with —
        // never a stubbed constant (archive#1779).
        const { answerable } = projectRequestAnswerability({
          threadAttachment: 'detached',
          lifecycleState: shape.lifecycleState,
          providerRegistered: shape.providerRegistered,
          observedBy: 'test-instance#0',
          observedAt: now,
        });
        const disposition = sessionAttentionDisposition(shape);
        let expected: string[] = [];
        if (disposition.state === 'failed') {
          expected =
            answerable && shape.pendingReview
              ? ['review_pending'] // archive#1548: the open request outranks the bare failure
              : ['session-failed'];
        } else if (disposition.state === 'awaiting') {
          expected = answerable
            ? [disposition.via === 'blocked' ? 'needs_input' : disposition.via]
            : []; // archive#1745: the bell counts actionable items only
        }
        expect({
          shape: shape.threadId,
          kinds: kindsBySession.get(shape.threadId) ?? [],
        }).toEqual({ shape: shape.threadId, kinds: expected });
      }
    });
  });
});

describe('device pairing requests need attention (#765 D5)', () => {
  const requestNow = Date.now();

  function pairingRequest(overrides: Record<string, unknown> = {}) {
    return {
      requestId: 'pair-req-1',
      offerId: 'offer-1',
      deviceName: 'Test Phone',
      scope: 'orchestration:read',
      createdAt: requestNow - 1_000,
      expiresAt: requestNow + 60_000,
      source: 'pairing-code',
      status: 'pending',
      ...overrides,
    };
  }

  test('a pending, unexpired request projects an actionable attention item', async () => {
    const projection = makeService({ pairingRequests: [pairingRequest()] });

    const result = await projection.list(undefined, {
      mayDecidePairingRequests: true,
    });
    expect(result.pendingCount).toBe(1);
    expect(result.items).toEqual([
      {
        id: 'device-pairing:pair-req-1',
        requestInstanceId: 'pairing:pair-req-1',
        kind: 'device-pairing',
        title: 'A device is asking to connect',
        body: 'Test Phone is waiting for approval on this Station.',
        createdAt: new Date(requestNow - 1_000).toISOString(),
        updatedAt: new Date(requestNow - 1_000).toISOString(),
        deviceName: 'Test Phone',
        // What it asks for, so the review dialog can show and limit it.
        requestedScope: 'orchestration:read',
        unchosenScope: 'orchestration:read',
        requestKind: 'device',
        viewerCanDecide: true,
        viewerCanApprove: true,
        viewerCanDeny: true,
        openHref: '/inbox?pairing=pair-req-1',
        source: { requestId: 'pair-req-1' },
      },
    ]);
  });

  test('an unknown caller fails closed: the request is there, but not whose or what it asks for', async () => {
    const projection = makeService({
      pairingRequests: [
        pairingRequest({ deviceName: 'Casey’s Phone', scope: 'coding:exec' }),
      ],
    });

    const result = await projection.list();
    expect(result.items).toEqual([
      {
        id: 'device-pairing:pair-req-1',
        requestInstanceId: 'pairing:pair-req-1',
        kind: 'device-pairing',
        title: 'A device is asking to connect',
        body: 'A device is waiting for approval on this Station.',
        createdAt: new Date(requestNow - 1_000).toISOString(),
        updatedAt: new Date(requestNow - 1_000).toISOString(),
        deviceName: 'A device',
        viewerCanDecide: false,
        viewerCanApprove: false,
        viewerCanDeny: false,
        openHref: '/inbox?pairing=pair-req-1',
        source: { requestId: 'pair-req-1' },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('Casey');
    expect(JSON.stringify(result)).not.toContain('coding:exec');
  });

  test('a signed-in account with optional binding goes to the connect dialog', async () => {
    const projection = makeService({
      pairingRequests: [
        pairingRequest({
          accountCandidate: {
            issuer: 'private-issuer',
            subject: 'private-subject',
            displayName: 'Private Person',
          },
        }),
      ],
    });
    const result = await projection.list(undefined, {
      mayDecidePairingRequests: true,
    });
    expect(result.items).toMatchObject([
      { kind: 'device-pairing', requiresAccountBinding: true },
    ]);
    expect(result.items[0]).not.toHaveProperty('requestedScope');
    expect(JSON.stringify(result)).not.toContain('private-subject');
  });

  test('account-bound requests expose only a generic handoff, not the candidate identity', async () => {
    const projection = makeService({
      pairingRequests: [
        pairingRequest({
          requireAccountBinding: true,
          accountCandidate: {
            issuer: 'private-issuer',
            subject: 'private-subject',
            displayName: 'Private Person',
          },
        }),
      ],
    });
    const result = await projection.list(undefined, {
      mayDecidePairingRequests: true,
    });
    expect(result.items).toEqual([
      expect.objectContaining({
        kind: 'device-pairing',
        requiresAccountBinding: true,
        title: 'A device is asking to connect',
        body: 'A device is waiting for approval on this Station.',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('Private Person');
    expect(JSON.stringify(result)).not.toContain('private-subject');
  });

  test('a viewer the boundary would admit gets viewerCanDecide: true; one it would refuse gets false (#765 D5)', async () => {
    const projection = makeService({ pairingRequests: [pairingRequest()] });

    const decider = await projection.list(undefined, {
      mayDecidePairingRequests: true,
    });
    expect(decider.items).toEqual([
      expect.objectContaining({
        kind: 'device-pairing',
        viewerCanDecide: true,
      }),
    ]);

    const bystander = await projection.list(undefined, {
      mayDecidePairingRequests: false,
    });
    expect(bystander.items).toEqual([
      expect.objectContaining({
        kind: 'device-pairing',
        viewerCanDecide: false,
        deviceName: 'A device',
      }),
    ]);
    expect(JSON.stringify(bystander)).not.toContain('Test Phone');
  });

  test('confirmed, denied, and expired requests project nothing', async () => {
    const projection = makeService({
      pairingRequests: [
        // Approved — waiting on the device's exchange; the decision is made.
        pairingRequest({ requestId: 'pair-confirmed', status: 'confirmed' }),
        pairingRequest({ requestId: 'pair-denied', status: 'denied' }),
        // Pending but past its window — cannot be approved any more.
        pairingRequest({
          requestId: 'pair-expired',
          expiresAt: requestNow - 1,
        }),
      ],
    });

    await expect(projection.list()).resolves.toEqual({
      items: [],
      pendingCount: 0,
      needsYouCount: 0,
      needsYouCountByProject: {},
    });
  });

  test('no pairing source resolvable projects nothing (and never throws)', async () => {
    const projection = makeService({});
    await expect(projection.list()).resolves.toEqual({
      items: [],
      pendingCount: 0,
      needsYouCount: 0,
      needsYouCountByProject: {},
    });
  });

  test('joins the mirror activity notification for inbox dedupe', async () => {
    const projection = makeService({
      pairingRequests: [pairingRequest()],
      notifications: [
        {
          id: 'pairing-notification-1',
          source: 'device-pairing',
          category: 'pairing-request',
          title: 'A device is asking to pair',
          priority: 'high',
          status: 'delivered',
          createdAt: now,
          updatedAt: now,
          metadata: { requestId: 'pair-req-1' },
        } as Notification,
        // A different request's notification must not be joined.
        {
          id: 'pairing-notification-other',
          source: 'device-pairing',
          category: 'pairing-request',
          title: 'A device is asking to pair',
          priority: 'high',
          status: 'delivered',
          createdAt: now,
          updatedAt: now,
          metadata: { requestId: 'pair-req-other' },
        } as Notification,
      ],
    });

    const result = await projection.list();
    expect(result.items).toEqual([
      expect.objectContaining({
        kind: 'device-pairing',
        source: {
          requestId: 'pair-req-1',
          notificationId: 'pairing-notification-1',
        },
      }),
    ]);
  });

  test('hosted reads never see host pairing requests', async () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
    });
    const alpha = sessionReadAuthorityFromRequest(
      'alpha',
      { tenantId: registry.tenants[0].id },
      registry,
    );
    const projection = makeService({ pairingRequests: [pairingRequest()] });

    await expect(projection.list(alpha)).resolves.toEqual({
      items: [],
      pendingCount: 0,
      needsYouCount: 0,
      needsYouCountByProject: {},
    });
  });

  test('acknowledging a pairing item drops it from the pending count without deleting it', async () => {
    const acked = new Map<string, string>();
    const projection = makeService({
      pairingRequests: [pairingRequest()],
      acknowledgementStore: {
        getMany: (userId, ids) =>
          new Map(
            ids.flatMap((id) => {
              const version = acked.get(`${userId}:${id}`);
              return version ? [[id, version] as const] : [];
            }),
          ),
        acknowledge: ({ userId, conversationId, updatedAt }) => {
          acked.set(`${userId}:${conversationId}`, updatedAt);
        },
      },
    });

    const before = (await projection.list()).items[0]?.requestInstanceId;
    expect(before).toBe('pairing:pair-req-1');
    expect(await projection.acknowledge('device-pairing:pair-req-1')).toBe(
      true,
    );
    const result = await projection.list();
    expect(result.items[0]?.requestInstanceId).toBe(before);
    expect(result.pendingCount).toBe(0);
    expect(result.items).toEqual([
      expect.objectContaining({
        id: 'device-pairing:pair-req-1',
        acknowledgedAt: expect.any(String),
      }),
    ]);
  });
});

/**
 * #1536 D8. The inbox read "All caught up · Nothing needs you right now" on
 * a fresh home whose New Chat picker, one surface away, marked the Station
 * row "Needs: No enabled LLM provider connection is configured."
 */
describe('Station cannot run its own Agent (#1536 D8)', () => {
  const requirement = {
    agentSlug: 'station',
    agentName: 'Station',
    reason: 'No enabled LLM provider connection is configured.',
  };

  test("projects the requirement, in the picker's own sentence", async () => {
    const service = makeService({ stationSetupRequirement: requirement });

    const result = await service.list();

    expect(result.pendingCount).toBe(1);
    expect(result.items).toEqual([
      expect.objectContaining({
        id: 'setup-incomplete:model-connection:station',
        kind: 'setup-incomplete',
        title: 'Agent “Station” needs setup',
        body: 'No enabled LLM provider connection is configured.',
        openHref: '/connections/models',
        source: { requirement: 'model-connection', agentSlug: 'station' },
      }),
    ]);
  });

  test('projects nothing once the Agent resolves', async () => {
    const service = makeService({ stationSetupRequirement: null });

    await expect(service.list()).resolves.toEqual({
      items: [],
      pendingCount: 0,
      needsYouCount: 0,
      needsYouCountByProject: {},
    });
  });

  test('is unavailable, not assumed, when no resolver is wired', async () => {
    const service = makeService({});

    await expect(service.list()).resolves.toEqual({
      items: [],
      pendingCount: 0,
      needsYouCount: 0,
      needsYouCountByProject: {},
    });
  });

  /**
   * Review M1: "Dismiss all" mapped every item to the acknowledge route, and
   * the row only came back because its `updatedAt` moved on the next read — an
   * accident, not a refusal.
   */
  test('cannot be acknowledged away, because it is still true afterwards', async () => {
    const acked = new Map<string, string>();
    const service = makeService({
      stationSetupRequirement: requirement,
      acknowledgementStore: {
        getMany: (userId, conversationIds) =>
          new Map(
            conversationIds.flatMap((conversationId) => {
              const version = acked.get(`${userId}:${conversationId}`);
              return version === undefined
                ? []
                : [[conversationId, version] as const];
            }),
          ),
        acknowledge: ({ userId, conversationId, updatedAt }) => {
          acked.set(`${userId}:${conversationId}`, updatedAt);
        },
      },
    });

    expect(
      await service.acknowledge('setup-incomplete:model-connection:station'),
    ).toBe(false);
    expect(acked.size).toBe(0);
    const result = await service.list();
    expect(result.pendingCount).toBe(1);
    expect(result.items[0]?.acknowledgedAt).toBeUndefined();
  });

  /**
   * Review M2: a read-time stamp made this row outrank every live approval on
   * every read — an artefact of the timestamp, not a priority anyone chose —
   * and made acknowledgement versioning meaningless.
   */
  test('says since when it has been true, not when the projection last looked', async () => {
    const service = makeService({ stationSetupRequirement: requirement });

    const first = (await service.list()).items[0];
    await new Promise((settle) => setTimeout(settle, 3));
    const second = (await service.list()).items[0];

    expect(second?.updatedAt).toBe(first?.updatedAt);
    expect(second?.createdAt).toBe(first?.createdAt);
  });

  test('a changed requirement is a new observation', async () => {
    let current = requirement;
    const service = makeService({
      stationSetupRequirement: () => current,
    });

    const before = (await service.list()).items[0]?.updatedAt;
    current = {
      ...requirement,
      reason:
        'Multiple enabled LLM provider connections require an explicit default.',
    };
    await new Promise((settle) => setTimeout(settle, 3));
    const after = (await service.list()).items[0];

    expect(after?.body).toContain('explicit default');
    expect(after?.updatedAt).not.toBe(before);
  });

  test('sorts below a live approval, whatever the clock says', async () => {
    const older = new Date(Date.parse(now) - 3_600_000).toISOString();
    const service = makeService({
      stationSetupRequirement: requirement,
      notifications: [registryApproval({ createdAt: older, updatedAt: older })],
      sessions: [baseSession({ threadId: 'conversation-1' })],
      approvalRegistry: { has: () => true },
    });

    const { items } = await service.list();

    // A live approval an hour old still leads a standing notice observed now.
    expect(items.map((item) => item.kind)).toEqual([
      'approval',
      'setup-incomplete',
    ]);
  });

  test('host model configuration is not projected to a hosted tenant read', async () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
    });
    const service = makeService({ stationSetupRequirement: requirement });

    const result = await service.list(
      sessionReadAuthorityFromRequest(
        'alpha',
        { tenantId: registry.tenants[0].id },
        registry,
      ),
    );

    expect(result.items).toEqual([]);
  });
});

describe('exact attention request references', () => {
  test('permission references capture their exact open event and Session', async () => {
    const projection = makeService({
      sessions: [
        baseSession({
          threadId: 'exact-session',
          lifecycleState: 'review_pending',
        }),
      ],
      sessionEvents: {
        'exact-session': [
          requestOpened({
            threadId: 'exact-session',
            requestId: 'exact-request',
            eventId: 'exact-event',
            requestType: 'permission',
          }),
        ],
      },
    });
    const item = (await projection.list()).items[0];
    expect(item).toMatchObject({
      requestReference: {
        threadId: 'exact-session',
        requestId: 'exact-request',
        requestEventId: 'exact-event',
      },
    });
  });
  test.each(['input', 'confirmation'])(
    '%s requests retain the ordinary Session fallback',
    async (requestType) => {
      const projection = makeService({
        sessions: [
          baseSession({
            threadId: 'fallback-session',
            lifecycleState: 'review_pending',
          }),
        ],
        sessionEvents: {
          'fallback-session': [
            requestOpened({ threadId: 'fallback-session', requestType }),
          ],
        },
      });
      expect((await projection.list()).items[0]).not.toHaveProperty(
        'requestReference',
      );
    },
  );
  test('a request payload cannot retarget the Session that owns its attention row', async () => {
    const projection = makeService({
      sessions: [
        baseSession({
          threadId: 'owner-session',
          lifecycleState: 'review_pending',
        }),
      ],
      sessionEvents: {
        'owner-session': [requestOpened({ threadId: 'foreign-session' })],
      },
    });
    expect((await projection.list()).items[0]).not.toHaveProperty(
      'requestReference',
    );
  });
});

test('tool requests project their instance ID for the operator', async () => {
  const request: ToolAccessRequest = {
    id: 'tool-request-1',
    projectId: 'project',
    projectSlug: 'project',
    projectName: 'Fixture project',
    requesterId: 'member',
    requesterName: 'Fixture member',
    sourceId: 'tool',
    sourceName: 'Fixture tool',
    sourceKind: 'plugin',
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };
  const projection = makeService({
    toolLibrary: { requests: () => [request] },
  });
  expect(
    (await projection.list(undefined, { isOperator: true })).items,
  ).toMatchObject([
    { kind: 'tool-request', requestInstanceId: 'tool-request:tool-request-1' },
  ]);
  expect((await projection.list()).items).toEqual([]);
});

/**
 * #2064 (D4): the inbox widened to carry every item meaning "a human must
 * decide" — proposed-change decisions and paused gate reviews, which used to
 * be reachable only from `/review-queue` and which neither the bell badge nor
 * any project row could see.
 */
describe('AttentionProjectionService proposed changes and gate reviews', () => {
  function pendingChange(overrides: Record<string, unknown> = {}) {
    return {
      id: 'change-1',
      sessionId: 'thread-1',
      projectId: 'orchard',
      path: 'src/index.ts',
      changeType: 'modify',
      contentKind: 'code',
      sourceRuntime: 'claude',
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      baseSnapshot: null,
      proposedSnapshot: null,
      decisions: [],
      ...overrides,
    };
  }

  function pausedReview(
    overrides: Partial<PausedGateReviewSource> = {},
  ): PausedGateReviewSource {
    return {
      reviewSessionRef: 'review-session-1',
      projectSlug: 'orchard',
      workflowSubjectRef: 'flow:build#7',
      sessionName: 'Survey gate review',
      updatedAt: now,
      pendingDecisions: 2,
      ...overrides,
    };
  }

  test('a pending proposed change projects a decidable item scoped to its project', async () => {
    const projection = makeService({ proposedChanges: [pendingChange()] });
    const item = (await projection.list()).items.find(
      (candidate) => candidate.kind === 'proposed-change',
    );
    expect(item).toMatchObject({
      id: 'proposed-change:change-1',
      requestInstanceId: 'proposed-change:change-1',
      title: 'src/index.ts',
      projectSlug: 'orchard',
      path: 'src/index.ts',
      contentKind: 'code',
      sourceRuntime: 'claude',
      source: { proposedChangeId: 'change-1', projectSlug: 'orchard' },
    });
  });

  test('an already-decided change projects nothing — the status filter is the whole adjudication', async () => {
    const projection = makeService({
      proposedChanges: [pendingChange({ status: 'approved' })],
    });
    expect(
      (await projection.list()).items.filter(
        (item) => item.kind === 'proposed-change',
      ),
    ).toEqual([]);
  });

  test('a paused gate review with unresolved items projects a gate-review item', async () => {
    const projection = makeService({ gateReviews: [pausedReview()] });
    const item = (await projection.list()).items.find(
      (candidate) => candidate.kind === 'gate-review',
    );
    expect(item).toMatchObject({
      id: 'gate-review:review-session-1',
      requestInstanceId: 'gate-review:review-session-1',
      kind: 'gate-review',
      title: 'Survey gate review',
      projectSlug: 'orchard',
      pendingDecisions: 2,
      openHref: '/projects/orchard/layouts/review?review=review-session-1',
      source: {
        reviewSessionRef: 'review-session-1',
        projectSlug: 'orchard',
        workflowSubjectRef: 'flow:build#7',
      },
    });
  });

  test('a review session with every item decided is finished work, not an ask', async () => {
    const projection = makeService({
      gateReviews: [pausedReview({ pendingDecisions: 0 })],
    });
    expect(
      (await projection.list()).items.filter(
        (item) => item.kind === 'gate-review',
      ),
    ).toEqual([]);
  });

  test('an unreadable gate-review source degrades to no gate items, never a blank inbox', async () => {
    const projection = makeService({
      proposedChanges: [pendingChange()],
      gateReviews: async () => {
        throw new Error('workspace unreadable');
      },
    });
    const { items } = await projection.list();
    expect(items.filter((item) => item.kind === 'gate-review')).toEqual([]);
    expect(
      items.filter((item) => item.kind === 'proposed-change'),
    ).toHaveLength(1);
  });

  /**
   * #2064 review MED-2 — the reviewer's executed case. Survey's
   * `reviewSessionSummary` files an UNDECIDED item whose `candidateSetStatus`
   * is `escalated` under `escalated`, not `unresolved`, while continuation
   * still needs a recorded result for it. Reading `summary.unresolved` made
   * the inbox silent for exactly the sessions most stuck.
   */
  test('a gate whose remaining items are all escalated still needs a person', async () => {
    const projection = makeService({
      // The shape the reviewer reproduced: nothing in `unresolved`, two items
      // with no decision recorded, run still paused.
      gateReviews: [pausedReview({ pendingDecisions: 2 })],
    });
    const item = (await projection.list()).items.find(
      (candidate) => candidate.kind === 'gate-review',
    );
    expect(item).toMatchObject({ kind: 'gate-review', pendingDecisions: 2 });
    expect(item?.body).toBe('2 awaiting a decision · flow:build#7');
  });

  /**
   * #2064 review LOW-4. `/api/attention` polls every 10s per client and the
   * aggregate walks every workspace and replays every review session, warning
   * once per unreadable project as it goes.
   */
  test('repeated reads inside the cache window hit the review aggregate once', async () => {
    let calls = 0;
    const projection = makeService({
      gateReviews: async () => {
        calls += 1;
        return { items: [pausedReview()], unavailableProjects: [] };
      },
    });
    await projection.list();
    await projection.list();
    await projection.list();
    expect(calls).toBe(1);
    // Still projecting from the cached read, not silently emptied by it.
    expect(
      (await projection.list()).items.filter(
        (item) => item.kind === 'gate-review',
      ),
    ).toHaveLength(1);
  });

  /**
   * #2064 review (c): a project Station could not read contributes zero gate
   * items, and zero items must never be reported as "nothing needs you".
   */
  test('a project the review aggregate could not read is reported, not silently empty', async () => {
    const projection = makeService({
      gateReviews: async () => ({
        items: [],
        unavailableProjects: [
          { projectSlug: 'orchard', reason: 'workspace-unreadable' },
        ],
      }),
    });
    const { items, unavailableSources } = await projection.list();
    expect(items.filter((item) => item.kind === 'gate-review')).toEqual([]);
    expect(unavailableSources).toEqual([
      {
        source: 'gate-reviews',
        projectSlug: 'orchard',
        reason: 'workspace-unreadable',
      },
    ]);
  });

  test('a fully-covered read reports no gap at all, rather than an empty one', async () => {
    const projection = makeService({ gateReviews: [pausedReview()] });
    expect(await projection.list()).not.toHaveProperty('unavailableSources');
  });

  test('an aggregate that fails whole is reported as unreadable, not as no reviews', async () => {
    const projection = makeService({
      gateReviews: async () => {
        throw new Error('workspace unreadable');
      },
    });
    const { unavailableSources } = await projection.list();
    expect(unavailableSources).toEqual([
      { source: 'gate-reviews', reason: 'review sessions unreadable' },
    ]);
  });

  /**
   * #2064 product decision (a): these two kinds resolve by BEING DECIDED.
   * Acking one would drop a live, blocking ask out of the bell and out of its
   * project's count while the change stayed undecided, and nothing would bring
   * it back — the item re-derives with the same `updatedAt` every read.
   */
  test('a pending decision cannot be acknowledged away', async () => {
    const acknowledged = new Map<string, string>();
    const projection = makeService({
      proposedChanges: [pendingChange()],
      gateReviews: [pausedReview()],
      acknowledgementStore: {
        getMany: () => acknowledged,
        acknowledge: ({ conversationId, updatedAt }) =>
          void acknowledged.set(conversationId, updatedAt),
      },
    });
    expect(await projection.acknowledge('proposed-change:change-1')).toBe(
      false,
    );
    expect(await projection.acknowledge('gate-review:review-session-1')).toBe(
      false,
    );
    // Refused, not silently recorded: nothing reached the store, so the two
    // items are still counted.
    expect(acknowledged.size).toBe(0);
    expect((await projection.list()).pendingCount).toBe(2);
  });

  test('hosted reads project neither: the host stores carry no tenancy predicate', async () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
    });
    const projection = makeService({
      proposedChanges: [pendingChange()],
      gateReviews: [pausedReview()],
    });
    const hosted = sessionReadAuthorityFromRequest(
      'alpha',
      { tenantId: registry.tenants[0].id },
      registry,
    );
    const { items } = await projection.list(hosted);
    expect(
      items.filter(
        (item) =>
          item.kind === 'proposed-change' || item.kind === 'gate-review',
      ),
    ).toEqual([]);
  });
});

const OPERATOR = { isOperator: true };

describe('#2323 S5 plugin lifecycle proposal attention', () => {
  const homes: string[] = [];
  afterAll(() => {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  });
  function proposalStore() {
    const home = mkdtempSync(join(tmpdir(), 'station-s5-attention-'));
    homes.push(home);
    return new PluginLifecycleProposalService(home);
  }

  test('an open proposal projects for the operator with a deep link into Plugins, and stops once dismissed', async () => {
    const store = proposalStore();
    const source = join(tmpdir(), 'plugins', 'pulse');
    const { proposal } = await store.propose({
      kind: 'install',
      source,
      rationale: 'Adds the pulse pane.',
      author: {
        principal: 'agent',
        agentSlug: 'station',
        conversationId: 'c1',
      },
    });
    const projection = makeService({ pluginProposals: store });

    const items = (await projection.list(undefined, OPERATOR)).items.filter(
      (item) => item.kind === 'plugin-lifecycle-proposal',
    );
    expect(items).toEqual([
      expect.objectContaining({
        id: `plugin-lifecycle-proposal:${proposal.id}`,
        requestInstanceId: `plugin-proposal:${proposal.id}`,
        kind: 'plugin-lifecycle-proposal',
        title: 'Install plugin from a local folder',
        rationale: 'Adds the pulse pane.',
        proposalKind: 'install',
        pluginSource: source,
        author: {
          principal: 'agent',
          agentSlug: 'station',
          conversationId: 'c1',
        },
        openHref: pluginProposalHref(proposal.id),
        source: { proposalId: proposal.id },
      }),
    ]);
    expect(items[0]!.openHref).toBe(`/plugins?proposal=${proposal.id}`);
    // Not a session-derived item: the conversation is the tool's report.
    expect(items[0]).not.toHaveProperty('sessionId');
    // The agent's words are never Station's own `body` sentence (L1).
    expect(items[0]).not.toHaveProperty('body');
    expect((await projection.list(undefined, OPERATOR)).pendingCount).toBe(1);

    await store.dismiss(proposal.id);
    expect(
      (await projection.list(undefined, OPERATOR)).items.filter(
        (item) => item.kind === 'plugin-lifecycle-proposal',
      ),
    ).toEqual([]);
  });

  test('an update proposal names the plugin; a completed one no longer projects', async () => {
    const store = proposalStore();
    const { proposal } = await store.propose({
      kind: 'update',
      pluginName: 'pulse',
      rationale: 'v2.',
      author: { principal: 'agent' },
    });
    const projection = makeService({ pluginProposals: store });
    expect(
      (await projection.list(undefined, OPERATOR)).items.find(
        (item) => item.kind === 'plugin-lifecycle-proposal',
      ),
    ).toMatchObject({ title: 'Update plugin: pulse', pluginName: 'pulse' });
    await store.complete(proposal.id, { kind: 'update', pluginName: 'pulse' });
    expect(
      (await projection.list(undefined, OPERATOR)).items.filter(
        (item) => item.kind === 'plugin-lifecycle-proposal',
      ),
    ).toEqual([]);
  });

  test('a person’s proposal names only that a person asked, never which one', async () => {
    const store = proposalStore();
    await store.propose({
      kind: 'remove',
      pluginName: 'pulse',
      rationale: 'Unused.',
      author: { principal: 'person', principalId: 'human:device:phone-1' },
    });
    const projection = makeService({ pluginProposals: store });
    const item = (await projection.list(undefined, OPERATOR)).items.find(
      (candidate) => candidate.kind === 'plugin-lifecycle-proposal',
    );
    // Strict: no principal id rides along into the inbox.
    expect(item && 'author' in item ? item.author : undefined).toStrictEqual({
      principal: 'person',
    });
  });

  test('review M6: proposals project for the operator only', async () => {
    const store = proposalStore();
    await store.propose({
      kind: 'update',
      pluginName: 'pulse',
      rationale: 'v2.',
      author: { principal: 'agent' },
    });
    const projection = makeService({ pluginProposals: store });
    const kinds = async (viewer?: { isOperator?: boolean }) =>
      (await projection.list(undefined, viewer)).items.map((item) => item.kind);
    expect(await kinds(OPERATOR)).toContain('plugin-lifecycle-proposal');
    expect(await kinds({ isOperator: false })).not.toContain(
      'plugin-lifecycle-proposal',
    );
    // Unknown viewer fails closed.
    expect(await kinds()).not.toContain('plugin-lifecycle-proposal');
    expect(
      (await projection.list(undefined, { isOperator: false })).pendingCount,
    ).toBe(0);
  });

  test('a git proposal’s title names only the host it would come from', async () => {
    const store = proposalStore();
    await store.propose({
      kind: 'install',
      source: 'https://github.com/org/pulse',
      rationale: 'r',
      author: { principal: 'agent' },
    });
    const projection = makeService({ pluginProposals: store });
    expect(
      (await projection.list(undefined, OPERATOR)).items.find(
        (item) => item.kind === 'plugin-lifecycle-proposal',
      ),
    ).toMatchObject({
      title: 'Install plugin from github.com',
      pluginSource: 'https://github.com/org/pulse',
    });
  });

  test('a proposal cannot be acknowledged away; only completing or dismissing resolves it', async () => {
    expect(isAcknowledgeableAttentionKind('plugin-lifecycle-proposal')).toBe(
      false,
    );
    const store = proposalStore();
    const { proposal } = await store.propose({
      kind: 'remove',
      pluginName: 'pulse',
      rationale: 'Unused.',
      author: { principal: 'agent' },
    });
    const acknowledged = new Map<string, string>();
    const projection = makeService({
      pluginProposals: store,
      acknowledgementStore: {
        getMany: () => acknowledged,
        acknowledge: ({ conversationId, updatedAt }) =>
          void acknowledged.set(conversationId, updatedAt),
      },
    });
    expect(
      await projection.acknowledge(`plugin-lifecycle-proposal:${proposal.id}`),
    ).toBe(false);
    expect(acknowledged.size).toBe(0);
  });

  test('hosted reads project no plugin proposals', async () => {
    const store = proposalStore();
    await store.propose({
      kind: 'remove',
      pluginName: 'pulse',
      rationale: 'Unused.',
      author: { principal: 'agent' },
    });
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
    });
    const projection = makeService({ pluginProposals: store });
    const hosted = sessionReadAuthorityFromRequest(
      'alpha',
      { tenantId: registry.tenants[0].id },
      registry,
    );
    expect(
      (await projection.list(hosted, OPERATOR)).items.filter(
        (item) => item.kind === 'plugin-lifecycle-proposal',
      ),
    ).toEqual([]);
  });
});

/**
 * #3071: the feed is built from the REAL summary fold and the same event log
 * `readSession` returns, so these cases cover the projection's two inputs
 * together: the session's kind (from the summary) and the request evidence
 * (from `collectOpenRequests`).
 */
describe('#3071: a request its interrupted turn left behind is not an approval', () => {
  async function feedFor(events: CanonicalRuntimeEvent[]) {
    const session = buildOrchestrationSessionSummary({
      persisted: SETTLEMENT_SESSION,
      events,
      answerability: SETTLEMENT_OBSERVATION,
    });
    return makeService({
      sessions: [session],
      sessionEvents: { [SETTLEMENT_THREAD_ID]: events },
    }).list();
  }

  test('a genuine approval between turns is offered as an approval', async () => {
    const result = await feedFor(APPROVAL_BETWEEN_TURNS_EVENTS);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      kind: 'review_pending',
      title: 'Tool call awaiting approval: Allow bash',
      requestType: 'approval',
    });
    expect(result.pendingCount).toBe(1);
  });

  test.each([
    ['resolved by recovery', INTERRUPTED_WITH_SETTLED_APPROVAL_EVENTS],
    ['orphaned in a pre-fix log', INTERRUPTED_WITH_ORPHANED_APPROVAL_EVENTS],
  ])(
    'an interrupted turn’s approval, %s, projects exactly what an interrupted turn with no request does',
    async (_label, events) => {
      const [withRequest, withoutRequest] = await Promise.all([
        feedFor(events),
        feedFor(INTERRUPTED_WITH_NO_REQUEST_EVENTS),
      ]);
      // The interruption itself still needs the user (to continue); what is
      // gone is the approval: no review_pending item, no request to answer.
      // Its text may say that the request ended; nothing else differs.
      const withoutText = ({ items }: typeof withRequest) =>
        items.map(({ body: _body, ...item }) => item);
      expect(withoutText(withRequest)).toEqual(withoutText(withoutRequest));
      expect(withRequest.pendingCount).toBe(withoutRequest.pendingCount);
      expect(withRequest.items).toHaveLength(1);
      expect(withRequest.items[0]).toMatchObject({ kind: 'needs_input' });
      expect(withRequest.items[0]).not.toHaveProperty('requestType');
      expect(JSON.stringify(withRequest.items)).not.toContain('req-1');
      expect(JSON.stringify(withRequest.items)).not.toContain('Allow bash');
    },
  );
});

describe('versioned attention snooze', () => {
  const tempDir = trackTempDirs();
  const personalSnoozes = (home: string) =>
    new PersonalSnoozes(
      new ConversationWorkStateStore(home),
      new FileAttentionSnoozeStore(home),
    );
  async function fixture() {
    const home = tempDir('attention-snooze-');
    const registry = new FeaturePreviewRegistry(
      home,
      createLogger({ name: 'snooze-test' }),
    );
    const preview = registry.bind({
      id: 'attention-snooze',
      label: 'Attention snooze',
      description: 'Test snooze',
    });
    await registry.setEnabled('attention-snooze', true);
    let clock = Date.parse(now);
    const snoozing = {
      store: personalSnoozes(home),
      preview,
      now: () => clock,
    };
    const sessions = [
      baseSession({ threadId: 'snooze', lifecycleState: 'failed' }),
    ];
    return {
      home,
      registry,
      snoozing,
      sessions,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }
  const id = 'session-failed:snooze';
  const until = '2026-07-23T13:00:00.000Z';

  test('snooze removes pending count, retains the item, and expires at until', async () => {
    const f = await fixture();
    const service = makeService(f);
    expect((await service.list()).pendingCount).toBe(1);
    expect(await service.snooze(id, until)).toBe(until);
    expect(await service.list()).toMatchObject({
      pendingCount: 0,
      items: [{ id, snoozedUntil: until }],
    });
    f.advance(3_600_000);
    const expired = await service.list();
    expect(expired.pendingCount).toBe(1);
    expect(expired.items[0]).not.toHaveProperty('snoozedUntil');
  });

  test('a newer failure resurfaces immediately during the snooze', async () => {
    const f = await fixture();
    const service = makeService(f);
    await service.snooze(id, until);
    f.sessions[0].updatedAt = '2026-07-23T12:01:00.000Z';
    const result = await service.list();
    expect(result.pendingCount).toBe(1);
    expect(result.items[0]).not.toHaveProperty('snoozedUntil');
  });

  test('a failure in a successor Session resurfaces through its folded row, which snoozes on its own', async () => {
    const f = await fixture();
    const service = makeService(f);
    await service.snooze(id, until);
    expect((await service.list()).pendingCount).toBe(0);

    const failSuccessor = (threadId: string) => {
      for (const session of f.sessions)
        Object.assign(session, { currentSessionId: threadId });
      f.sessions.push(
        baseSession({
          threadId,
          currentSessionId: threadId,
          lifecycleState: 'failed',
        }),
      );
    };

    failSuccessor('snooze:b');
    const resurfaced = await service.list();
    expect(resurfaced.pendingCount).toBe(1);
    expect(resurfaced.items).toHaveLength(1);
    expect(resurfaced.items[0]).toMatchObject({
      id: 'session-failed:snooze:b',
      earlierFailureThreadIds: ['snooze'],
    });
    expect(resurfaced.items[0]).not.toHaveProperty('snoozedUntil');

    expect(await service.snooze('session-failed:snooze:b', until)).toBe(until);
    expect(await service.list()).toMatchObject({
      pendingCount: 0,
      items: [
        {
          id: 'session-failed:snooze:b',
          earlierFailureCount: 1,
          snoozedUntil: until,
        },
      ],
    });

    failSuccessor('snooze:c');
    const again = await service.list();
    expect(again.pendingCount).toBe(1);
    expect(again.items).toHaveLength(1);
    expect(again.items[0]).toMatchObject({
      id: 'session-failed:snooze:c',
      earlierFailureCount: 2,
    });
    expect(again.items[0]).not.toHaveProperty('snoozedUntil');
  });

  test('snooze persists across service/store recreation and unsnooze restores pending', async () => {
    const f = await fixture();
    await makeService(f).snooze(id, until);
    const restarted = makeService({
      ...f,
      snoozing: { ...f.snoozing, store: personalSnoozes(f.home) },
    });
    expect((await restarted.list()).pendingCount).toBe(0);
    await restarted.unsnooze(id);
    await restarted.unsnooze(id);
    expect((await restarted.list()).pendingCount).toBe(1);
  });

  test('per-request users share no snooze or unsnooze state', async () => {
    const f = await fixture();
    const service = makeService(f);
    const a = sessionReadAuthorityFromRequest('human:a', undefined, undefined);
    const b = sessionReadAuthorityFromRequest('human:b', undefined, undefined);
    await service.snooze(id, until, a);
    expect((await service.list(a)).pendingCount).toBe(0);
    expect((await service.list(b)).pendingCount).toBe(1);
    await service.unsnooze(id, b);
    expect((await service.list(a)).pendingCount).toBe(0);
  });

  test('a standing requirement can be snoozed while acknowledgement stays refused', async () => {
    const f = await fixture();
    const service = makeService({
      ...f,
      sessions: [],
      acknowledgementStore: new FileConversationAcknowledgementStore(f.home),
      stationSetupRequirement: {
        agentSlug: 'station',
        agentName: 'Station',
        reason: 'Configure a provider',
      },
    });
    const item = (await service.list()).items[0]!;
    expect(item.kind).toBe('setup-incomplete');
    expect(await service.acknowledge(item.id)).toBe(false);
    // It is dated when the Station noticed it, which is really now.
    f.advance(Date.now() - Date.parse(now));
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await service.snooze(item.id, later);
    expect(await service.list()).toMatchObject({
      pendingCount: 0,
      items: [{ snoozedUntil: later }],
    });
  });

  test('decision-resolved kinds snooze without acknowledging or deciding their source', async () => {
    const f = await fixture();
    const service = makeService({
      ...f,
      sessions: [],
      acknowledgementStore: new FileConversationAcknowledgementStore(f.home),
      proposedChanges: [
        {
          id: 'change',
          projectId: 'project',
          path: 'file.ts',
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        },
      ],
      gateReviews: [
        {
          reviewSessionRef: 'review',
          projectSlug: 'project',
          workflowSubjectRef: 'flow:build',
          sessionName: 'Review',
          updatedAt: now,
          pendingDecisions: 1,
        },
      ],
    });
    const initial = await service.list();
    expect(initial.items.map((item) => item.kind).sort()).toEqual([
      'gate-review',
      'proposed-change',
    ]);
    for (const item of initial.items) {
      expect(await service.acknowledge(item.id)).toBe(false);
      await service.snooze(item.id, until);
    }
    const result = await service.list();
    expect(result.pendingCount).toBe(0);
    expect(result.items).toHaveLength(2);
    expect(result.items.map((item) => item.requestInstanceId)).toEqual(
      initial.items.map((item) => item.requestInstanceId),
    );
    expect(
      result.items.every(
        (item) => item.snoozedUntil === until && !item.acknowledgedAt,
      ),
    ).toBe(true);
  });

  test('one snooze quiets every open request of a chat, and a new one brings all back', async () => {
    const f = await fixture();
    Object.assign(f.sessions[0], { lifecycleState: 'running' });
    const request = (name: string, at = now) =>
      registryApproval({
        id: name,
        createdAt: at,
        updatedAt: at,
        metadata: {
          requestKind: 'registry',
          approvalId: name,
          sessionId: 'snooze',
        },
      });
    const notifications = [request('first'), request('second')];
    const service = makeService({
      ...f,
      notifications,
      approvalRegistry: { has: () => true },
    });
    const { items, needsYouCount } = await service.list();
    // Both are listed; their chat counts once.
    expect(items).toHaveLength(2);
    expect(needsYouCount).toBe(1);
    await service.snooze(items[0].id, until);
    expect((await service.list()).needsYouCount).toBe(0);

    notifications.push(request('third', '2026-07-23T12:01:00.000Z'));
    const again = await service.list();
    expect(again.items.filter((item) => !item.snoozedUntil)).toHaveLength(3);
    expect(again.needsYouCount).toBe(1);
  });

  test("an engine's missing sign-in and the chat it was found in are put off apart", async () => {
    const f = await fixture();
    Object.assign(f.sessions[0], {
      provider: 'claude',
      lifecycleState: 'failed',
      lifecycleChangedAt: now,
      failureCode: 'engine-sign-in-required',
    });
    // A later session of the same chat asks something.
    f.sessions.push(
      baseSession({ threadId: 'asks', conversationId: 'snooze' }),
    );
    const service = makeService({
      ...f,
      notifications: [
        registryApproval({
          id: 'approval',
          createdAt: now,
          updatedAt: now,
          metadata: {
            requestKind: 'registry',
            approvalId: 'approval',
            sessionId: 'asks',
          },
        }),
      ],
      approvalRegistry: { has: () => true },
    });
    const operator = { isOperator: true };
    const waiting = async () =>
      (await service.list(undefined, operator)).items
        .filter((item) => !item.snoozedUntil)
        .map(({ kind }) => kind)
        .sort();
    expect(await waiting()).toEqual(['approval', 'session-failed']);
    const { items } = await service.list(undefined, operator);
    const id = (kind: string) =>
      items.find((item) => item.kind === kind)?.id ?? '';

    await service.snooze(id('approval'), until, undefined, operator);
    expect(await waiting()).toEqual(['session-failed']);
    await service.unsnooze(id('approval'), undefined, operator);
    await service.snooze(id('session-failed'), until, undefined, operator);
    expect(await waiting()).toEqual(['approval']);
  });

  test('a finished answer leaves the chat snoozed, a new failure wakes it', async () => {
    const f = await fixture();
    Object.assign(f.sessions[0], {
      lifecycleState: 'running',
      conversationId: 'chat',
      lifecycleChangedAt: now,
    });
    const notifications = [
      registryApproval({
        metadata: {
          requestKind: 'registry',
          approvalId: 'asked-before',
          sessionId: 'snooze',
        },
      }),
    ];
    const service = makeService({
      ...f,
      notifications,
      approvalRegistry: { has: () => true },
    });
    const [approval] = (await service.list()).items;
    expect(approval).toMatchObject({ kind: 'approval', sessionId: 'snooze' });
    expect(await service.snooze(approval.id, until)).toBe(until);

    // The answer beside the open request is done: nothing new to decide.
    Object.assign(f.sessions[0], {
      lifecycleState: 'completed',
      lifecycleChangedAt: '2026-07-23T12:01:00.000Z',
      updatedAt: '2026-07-23T12:01:00.000Z',
    });
    expect((await service.list()).needsYouCount).toBe(0);

    notifications.length = 0;
    Object.assign(f.sessions[0], {
      lifecycleState: 'failed',
      lifecycleChangedAt: '2026-07-23T12:02:00.000Z',
      updatedAt: '2026-07-23T12:02:00.000Z',
    });
    const awake = (await service.list()).items;
    expect(awake.map(({ kind }) => kind)).toEqual(['session-failed']);
    expect(awake[0]).not.toHaveProperty('snoozedUntil');
    expect(
      new ConversationWorkStateStore(f.home).readSnoozes(
        PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
      ).chat.until,
    ).toBeNull();
  });

  test('changing the preview choice gates direct mutations and read decoration', async () => {
    const f = await fixture();
    const service = makeService(f);
    await service.snooze(id, until);
    await f.registry.setEnabled('attention-snooze', false);
    expect((await service.list()).pendingCount).toBe(1);
    await expect(service.snooze(id, until)).rejects.toThrow(
      'Enable Attention snooze',
    );
    await expect(service.unsnooze(id)).rejects.toThrow(
      'Enable Attention snooze',
    );
    await f.registry.setEnabled('attention-snooze', true);
    expect((await service.list()).pendingCount).toBe(0);
  });
});

test('structured questions keep exact request inspection despite input display metadata', async () => {
  const { mapServerRequestToEvent } = await import(
    '../../../providers/adapters/codex-adapter-events.js'
  );
  const event = mapServerRequestToEvent(
    'question-thread',
    'question-id',
    'item/tool/requestUserInput',
    {
      questions: [
        { id: 'goal', header: 'Goal', question: 'Which goal?', options: null },
      ],
    },
    now,
  )!;
  const summary = buildOrchestrationSessionSummary({
    loaded: baseSession({
      threadId: event.threadId,
      provider: 'codex',
      status: 'running',
    }) as ProviderSession,
    events: [event],
    openRequestIds: [event.requestId],
    answerability: SETTLEMENT_OBSERVATION,
  });
  expect(summary.openRequestKinds).toEqual({ 'question-id': 'input' });
  const projection = await makeService({
    sessions: [summary],
    sessionEvents: { [event.threadId]: [event] },
  }).list();
  expect(projection.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'review_pending',
        requestReference: {
          threadId: event.threadId,
          requestId: event.requestId,
          requestEventId: event.eventId,
        },
      }),
    ]),
  );
  expect(projection.items.some((item) => 'inputReference' in item)).toBe(false);
});

describe('access tokens that wait for the owner', () => {
  const token = (name: string) =>
    ({ id: `id-${name}`, name, waiting: 'maker-not-recorded' }) as never;
  const entries = async (
    service: ReturnType<typeof makeService>,
    isOperator = true,
  ) =>
    (await service.list(undefined, { isOperator } as never)).items.filter(
      ({ kind }) => kind === 'access-tokens-waiting',
    );

  test('are one entry for the owner, until each is settled', async () => {
    const tokens = ['Backup', 'Deploy', 'c', 'd'].map(token);
    const service = makeService({ accessTokensWaiting: () => tokens });
    const [first, ...others] = await entries(service);
    expect(others).toEqual([]);
    expect(first).toMatchObject({
      title:
        '4 access tokens stopped working: Station can’t tell which device made them',
      tokenNames: ['Backup', 'Deploy', 'c', 'd'],
      body: 'Keep or revoke them on Station’s computer: in the app, or with “station environment people”. Or replace your own in Settings on your phone.',
      source: { tokenIds: ['id-Backup', 'id-Deploy', 'id-c', 'id-d'] },
      openHref: '/station/people',
    });
    const read = await service.list(undefined, { isOperator: true } as never);
    expect(read.needsYouCount).toBe(1);
    // Reading it again is no news.
    expect((await entries(service))[0]!.updatedAt).toBe(first!.updatedAt);

    tokens.splice(1);
    expect((await entries(service))[0]).toMatchObject({
      title:
        'An access token stopped working: Station can’t tell which device made it',
      tokenNames: ['Backup'],
      body: 'Keep or revoke it on Station’s computer: in the app, or with “station environment people”. Or replace your own in Settings on your phone.',
    });
    tokens.splice(0);
    expect(await entries(service)).toEqual([]);
  });

  test('marking the notice done leaves the token waiting', async () => {
    const versions = new Map<string, string>();
    const service = makeService({
      accessTokensWaiting: () => [token('Backup')],
      acknowledgementStore: {
        getMany: () => versions,
        acknowledge: ({ conversationId, updatedAt }) => {
          versions.set(conversationId, updatedAt);
        },
      },
    });
    const [notice] = await entries(service);
    expect(
      await service.acknowledge(notice!.id, undefined, undefined, {
        isOperator: true,
      }),
    ).toBe(true);
    expect(await entries(service)).toMatchObject([
      {
        acknowledgedAt: notice!.updatedAt,
        source: { tokenIds: ['id-Backup'] },
      },
    ]);
  });

  test('both long token names survive separately from the directions', async () => {
    const names = [
      'nightly-production-database-backup-us-west',
      'nightly-production-database-backup-us-east',
    ];
    const service = makeService({
      accessTokensWaiting: () => names.map(token),
    });
    const [notice] = await entries(service);
    expect(notice?.body).toContain(
      'Keep or revoke them on Station’s computer: in the app, or with “station environment people”. Or replace your own in Settings on your phone.',
    );
    expect(notice).toMatchObject({ tokenNames: names });
    expect(notice?.body?.length).toBeLessThanOrEqual(140);
  });

  test('are nobody else’s to see, and none when they can’t be read', async () => {
    const service = makeService({
      accessTokensWaiting: () => [token('Backup')],
    });
    expect(await entries(service, false)).toEqual([]);
    const unread = makeService({
      accessTokensWaiting: () => {
        throw new Error('not opened yet');
      },
    });
    expect(await entries(unread)).toEqual([]);
  });
});

describe('“Is <login> you?”', () => {
  const entries = async (
    service: ReturnType<typeof makeService>,
    isOperator = true,
  ) =>
    (await service.list(undefined, { isOperator } as never)).items.filter(
      ({ kind }) => kind === 'login-owner',
    );

  test('is one entry per login for the owner, until it is answered', async () => {
    const logins = ['casey@example.test', 'sam@example.test'];
    const service = makeService({ openLogins: () => logins });
    const first = await entries(service);
    expect(first).toMatchObject([
      {
        title: 'Is casey@example.test you?',
        source: { login: 'casey@example.test' },
      },
      { title: 'Is sam@example.test you?' },
    ]);
    const read = await service.list(undefined, { isOperator: true } as never);
    expect(read.needsYouCount).toBe(2);
    // Reading it again is no news.
    expect((await entries(service))[0]!.updatedAt).toBe(first[0]!.updatedAt);
    expect(await entries(service, false)).toEqual([]);
    logins.splice(0);
    expect(await entries(service)).toEqual([]);
  });
});

describe('automations that won’t run', () => {
  const held = (name: string, over: Partial<SchedulerJob> = {}) =>
    ({
      name,
      provider: 'built-in',
      prompt: 'x',
      enabled: true,
      wontRun: 'another-person',
      unattendedPrincipal: { kind: 'scheduled-job', jobId: `id-${name}` },
      ...over,
    }) as SchedulerJob;
  const runs = held('mine', { wontRun: undefined });
  const entries = async (
    service: ReturnType<typeof makeService>,
    isOperator = true,
  ) =>
    (await service.list(undefined, { isOperator } as never)).items.filter(
      ({ kind }) => kind === 'automations-held',
    );

  test('are one entry for the owner, counted once, until each is settled', async () => {
    const jobs = [
      runs,
      held('digest', { displayName: 'Daily digest' }),
      held('b'),
      held('c'),
      held('d'),
      // Off already: it waits for nobody.
      held('paused', { enabled: false }),
    ];
    const service = makeService({ automations: async () => jobs });
    const [first, ...others] = await entries(service);
    expect(others).toEqual([]);
    expect(first).toMatchObject({
      title: "4 automations won't run",
      body: 'Daily digest, b, c and 1 more. Take over what you want to keep.',
      source: { jobIds: ['id-digest', 'id-b', 'id-c', 'id-d'] },
      openHref: '/automations',
    });
    const read = await service.list(undefined, { isOperator: true } as never);
    expect(read.needsYouCount).toBe(1);
    // Reading it again is no news.
    expect((await entries(service))[0]!.updatedAt).toBe(first!.updatedAt);

    jobs.splice(2);
    expect((await entries(service))[0]).toMatchObject({
      title: "An automation won't run",
      openHref: '/automations/digest',
    });
    jobs.splice(1);
    expect(await entries(service)).toEqual([]);
  });

  test('are nobody else’s to see', async () => {
    const service = makeService({
      automations: async () => [held('digest')],
    });
    expect(await entries(service, false)).toEqual([]);
  });

  test('a scheduler that cannot be read leaves the rest of the inbox', async () => {
    const service = makeService({
      automations: async () => {
        throw new Error('database is locked');
      },
    });
    expect(await entries(service)).toEqual([]);
  });
});

describe('the owner’s answers after an update', () => {
  const PAIRED = Date.parse('2026-10-01T00:00:00.000Z');
  const phone = {
    id: 'phone-1',
    name: 'Old phone',
    since: PAIRED,
    approvedBy: 'the Station owner',
    scope: 'orchestration:read',
  };
  const PHONE =
    'First answer whose this phone is; its automations may come back by themselves.';
  const SIGN_IN =
    'First answer whose this sign-in is; its automations may come back by themselves.';
  const BOTH =
    'First answer whose these phones and sign-ins are; their automations may come back by themselves.';
  const held = (name: string, userId?: string) =>
    ({
      name,
      provider: 'built-in',
      prompt: 'x',
      enabled: true,
      wontRun: 'another-person',
      unattendedPrincipal: { kind: 'scheduled-job', jobId: `id-${name}` },
      ...(userId ? { createdBy: { userId } } : {}),
    }) as SchedulerJob;
  const viewer = (over: Record<string, boolean> = {}) =>
    ({ isOperator: true, mayAnswerOwner: true, ...over }) as never;
  const read = async (
    service: ReturnType<typeof makeService>,
    who = viewer(),
  ) => (await service.list(undefined, who)).items;

  test('a waiting phone is asked of who may answer it, at the time it was paired', async () => {
    const devices = [phone];
    const service = makeService({ waitingDevices: () => devices });
    const items = await read(service);
    expect(items.filter(({ kind }) => kind === 'device-owner')).toEqual([
      expect.objectContaining({
        id: 'device-owner:phone-1',
        title: 'Is “Old phone” your device?',
        createdAt: new Date(PAIRED).toISOString(),
        updatedAt: new Date(PAIRED).toISOString(),
        source: {
          deviceId: 'phone-1',
          deviceName: 'Old phone',
          addedAt: PAIRED,
          approvedBy: 'the Station owner',
          scope: 'orchestration:read',
        },
      }),
    ]);
    // Read again, or by a new Station after a restart: the same entry.
    const restarted = makeService({ waitingDevices: () => devices });
    expect(await read(restarted)).toEqual(items);
    for (const who of [
      viewer({ mayAnswerOwner: false }),
      viewer({ isOperator: false }),
    ])
      expect(
        (await read(service, who)).some(({ kind }) => kind === 'device-owner'),
      ).toBe(false);
    devices.splice(0);
    expect(await read(service)).toEqual([]);
    const unread = makeService({
      waitingDevices: () => {
        throw new Error('not opened yet');
      },
    });
    expect(await read(unread)).toEqual([]);
  });

  test('come as sign-in, phone, then tokens and automations; the rest keep their places', async () => {
    const service = makeService({
      openLogins: () => ['casey@example.test'],
      waitingDevices: () => [{ ...phone, since: Date.now() + 60_000 }],
      accessTokensWaiting: () =>
        [{ id: 't', name: 'Backup', waiting: 'maker-not-recorded' }] as never,
      automations: async () => [held('digest')],
    });
    const kinds = (await read(service)).map(({ kind }) => kind);
    expect(kinds.indexOf('login-owner')).toBeLessThan(
      kinds.indexOf('device-owner'),
    );
    expect(kinds.indexOf('device-owner')).toBeLessThan(
      Math.min(
        kinds.indexOf('access-tokens-waiting'),
        kinds.indexOf('automations-held'),
      ),
    );
  });

  test('automations say to answer first only while their question is open', async () => {
    const devices = [phone];
    const logins = ['casey@example.test'];
    const jobs = [held('from-phone', 'human:device:phone-1')];
    const service = makeService({
      waitingDevices: () => devices,
      openLogins: () => logins,
      automations: async () => jobs,
    });
    const body = async (who = viewer()) =>
      (await read(service, who)).find(({ kind }) => kind === 'automations-held')
        ?.body;
    expect(await body()).toBe(`from-phone. ${PHONE}`);
    // Somebody who isn't asked about the phone isn't told to answer it.
    expect(await body(viewer({ mayAnswerOwner: false }))).toBe(
      'from-phone. Take over what you want to keep.',
    );
    // An open sign-in's automation: every owner sees that question.
    jobs.push(held('from-login', 'human:tailscale-serve:Casey@example.test'));
    expect(await body(viewer({ mayAnswerOwner: false }))).toBe(
      `from-phone, from-login. ${SIGN_IN} Take over the others you want to keep.`,
    );
    // A deleted phone has nothing to answer: Take over is never held back.
    jobs.push(held('from-deleted', 'human:device:gone'));
    expect(await body()).toBe(
      `from-phone, from-login, from-deleted. ${BOTH} Take over the others you want to keep.`,
    );
    // With the answers, the line is gone.
    devices.splice(0);
    logins.splice(0);
    expect(await body()).toBe(
      'from-phone, from-login, from-deleted. Take over what you want to keep.',
    );
  });

  test('a deleted phone whose sign-in is still open: answer first, as for any open question', async () => {
    const service = makeService({
      openPrincipal: (id) => id === 'human:device:deleted-under-open-login',
      automations: async () => [
        held('from-deleted', 'human:device:deleted-under-open-login'),
      ],
    });
    for (const who of [viewer(), viewer({ mayAnswerOwner: false })])
      expect(
        (await read(service, who)).find(
          ({ kind }) => kind === 'automations-held',
        )?.body,
      ).toBe(`from-deleted. ${SIGN_IN}`);
  });

  test('a phone under an open sign-in and that sign-in are one question, not two', async () => {
    const service = makeService({
      openLogins: () => ['casey@example.test'],
      openPrincipal: (id) => id === 'human:device:caseys-phone',
      loginOfDevice: (id) =>
        id === 'caseys-phone' ? 'Casey@example.test' : undefined,
      automations: async () => [
        held('from-the-phone', 'human:device:caseys-phone'),
        held('from-the-sign-in', 'human:tailscale-serve:casey@example.test'),
      ],
    });
    expect(
      (await read(service)).find(({ kind }) => kind === 'automations-held')
        ?.body,
    ).toBe(`from-the-phone, from-the-sign-in. ${SIGN_IN}`);
  });

  test('one token at a time is offered, only where the keep route takes the answer', async () => {
    const service = makeService({
      accessTokensWaiting: () =>
        ['a', 'b'].map((id) => ({
          id,
          name: `Token ${id}`,
          ownerPrincipalId: 'human:local:operator',
          scope: 'orchestration:read',
          waiting: 'maker-unconfirmed',
        })) as never,
      tokenMaker: (id) => (id === 'a' ? 'Old phone' : undefined),
    });
    const tokens = async (who: never) =>
      (await read(service, who)).find(
        ({ kind }) => kind === 'access-tokens-waiting',
      );
    expect(await tokens(viewer({ mayKeepWaitingTokens: true }))).toMatchObject({
      nextToKeep: {
        id: 'a',
        name: 'Token a',
        ownerPrincipalId: 'human:local:operator',
        scope: 'orchestration:read',
        madeBy: 'Old phone',
      },
    });
    expect(await tokens(viewer())).not.toHaveProperty('nextToKeep');
  });
});
