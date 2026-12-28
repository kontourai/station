import { join } from 'node:path';
import type { AutomationEvent } from '@kontourai/station-contracts/automation';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { pullRequestSemanticKey } from '@kontourai/telltale';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createAutomationActionsRuntime } from '../../../runtime/automation-actions-runtime.js';
import type { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import type { ThreadInboxDelivery } from '../../orchestration/thread-inbox.js';
import {
  type AutomationChatHoldPorts,
  createAutomationChatHold,
} from '../automation-chat-hold.js';
import { recordAutomationEvent } from '../automation-intake.js';
import { automationConfigurationFingerprint } from '../automation-intent.js';
import { createAutomationLedger } from '../automation-ledger.js';
import { planRuleProposal } from '../automation-proposals.js';
import { AutomationStore } from '../automation-store.js';

const NOW = Date.now() - 10_000;
const SHA = 'b'.repeat(40);

function makeWorkflowEvent(
  sourceId: string,
  runId: string,
  conclusion: 'failure' | 'success',
): AutomationEvent {
  return {
    schemaVersion: 1,
    eventId: `evt-${runId}-${conclusion}`,
    sourceId,
    sourceKind: 'github-webhook',
    type: 'github.workflow_run.completed',
    semanticKey: `workflow_run:${runId}:1:completed`,
    occurredAt: new Date(NOW - 5_000).toISOString(),
    receivedAt: new Date(NOW).toISOString(),
    fields: {
      repository: 'kontourai/station',
      'workflow.path': '.github/workflows/ci.yml',
      'run.id': runId,
      'run.run_attempt': '1',
      'run.event': 'push',
      'run.conclusion': conclusion,
      'run.head_branch': 'main',
      'run.head_repository': 'kontourai/station',
      'run.head_repository_id': '101',
      'run.cross_repository': 'false',
      'run.head_sha': SHA,
      'run.html_url': `https://github.com/kontourai/station/actions/runs/${runId}`,
    },
  };
}

describe('post-to-thread action + closeOn + human-promoted hold lift', () => {
  const makeHome = trackTempDirs();

  test('post-to-thread fires alert into persistent thread, dedups episode, and posts in-place resolution when closeOn fires', async () => {
    const home = makeHome('station-post-to-thread-');
    const store = new AutomationStore(home);
    const createdSource = await store.createSource({
      kind: 'github-webhook',
      name: 'CI Webhooks',
      repository: 'kontourai/station',
      grants: [
        {
          projectId: 'proj-1',
          agentId: 'guardian',
          actions: ['post-to-thread'],
        },
      ],
    });
    const sourceId = createdSource.source.id;
    await store.setEnabled({
      kind: 'source',
      id: sourceId,
      expectedFingerprint: automationConfigurationFingerprint(store.read()),
      enabled: true,
    });

    const rule = await store.createRule({
      name: 'Main CI Guardian',
      sourceId,
      match: {
        type: 'github.workflow_run.completed',
        where: {
          'workflow.path': '.github/workflows/ci.yml',
          'run.conclusion': 'failure',
        },
      },
      episode: {
        keyFields: ['repository', 'workflow.path'],
        closeOn: {
          type: 'github.workflow_run.completed',
          where: {
            'workflow.path': '.github/workflows/ci.yml',
            'run.conclusion': 'success',
          },
        },
        maxAttempts: 1,
      },
      action: {
        kind: 'post-to-thread',
        projectId: 'proj-1',
        agentId: 'guardian',
        threadId: 'thread-guardian-main',
        instructions: 'Investigate CI failure on main.',
        closeMessage: 'Main CI recovered and is green again.',
        budget: { maxTurns: 4, maxTokens: 100_000, maxWallRuntimeMs: 60_000 },
      },
      rateLimit: { maxStartsPerHour: 6 },
    });
    await store.setEnabled({
      kind: 'rule',
      id: rule.id,
      expectedFingerprint: automationConfigurationFingerprint(store.read()),
      mode: 'live',
    });

    const ledger = createAutomationLedger({
      directory: join(home, 'automation'),
    });
    const source = store.read().sources[0]!;
    const rules = store.actionableRules(sourceId);

    // 1. Failing workflow run opens episode and retains post-to-thread intent
    const fail1 = recordAutomationEvent({
      ledger,
      rules,
      source,
      event: makeWorkflowEvent(sourceId, '1001', 'failure'),
      transportId: 'del-1',
      now: NOW,
    });
    expect(fail1.outcome).toBe('matched');
    expect(fail1.openedEpisodeIds).toEqual(['1001']);

    // 2. Second failure on same keyFields stays within the same open episode (deduped!)
    const fail2 = recordAutomationEvent({
      ledger,
      rules,
      source,
      event: makeWorkflowEvent(sourceId, '1002', 'failure'),
      transportId: 'del-2',
      now: NOW + 1_000,
    });
    expect(fail2.openedEpisodeIds).toEqual([]);

    const inboxSubmissions: Array<{
      conversationId: string;
      clientTurnId: string;
      message: string;
    }> = [];
    const recordedRuleStarts: unknown[] = [];
    const previews = {
      bind: () => ({
        select: <T>({ enabled }: { enabled: () => T; disabled: () => T }) =>
          enabled(),
      }),
    } as unknown as FeaturePreviewRegistry;
    const runtime = createAutomationActionsRuntime({
      hosted: false,
      featurePreviews: previews,
      store,
      projects: { listProjects: () => [{ id: 'proj-1', slug: 'station' }] },
      checkAgentStart: async () => undefined,
      steppedEngine: {
        check: async () => ({ supported: false, message: '' }),
        unchanged: () => false,
        modelProvider: () => {
          throw new Error('post-to-thread must not resolve a model provider');
        },
      },
      ledger: () => ledger,
      existingLedger: () => ledger,
      taskGraph: {
        by: () =>
          ({
            createTaskIdempotent: async () => {
              throw new Error('post-to-thread must not create a Task');
            },
            updateTaskStatus: async () => {
              throw new Error('post-to-thread must not update a Task');
            },
            recordAutomationTaskRun: async () => undefined,
          }) as never,
        readTaskView: () => null,
      },
      taskDispatcher: {} as never,
      orchestration: {
        registerTurnAdmission: () => () => undefined,
        interruptTurn: async () => undefined,
        recordSessionBlocked: () => false,
        recordAskWhereUndecided: () => undefined,
        recordPersonTakeover: () => undefined,
        hasActiveTurn: () => false,
        currentConversationSessionId: (id) => id,
        sessionRecordedOwnerId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
        sessionSteppedAutomationGround: () => undefined,
        sessionEngineProvider: () => undefined,
        configureSteppedModelProviders: () => undefined,
        conversationArchiveBlocked: () => false,
      },
      eventStore: {
        listEvents: () => [],
        conversationForSession: (id) => ({
          conversationId: id,
          sessionId: id,
          ordinal: 1,
          createdAt: new Date(0).toISOString(),
        }),
        conversationSessions: () => [],
        readProjectTaskRoomExecutionBinding: () => undefined,
        taskMemoryStore: () => ({ listOpenQuestions: () => [] }) as never,
        readTurnDigestFacts: () => ({ turns: [], hasMore: false }) as never,
        taskReviewStore: () => ({ listThreadEntries: () => [] }) as never,
        recordAutomationRuleSessionStart: (start) => {
          recordedRuleStarts.push(start);
        },
        clearAutomationRuleSessionStart: () => undefined,
        promoteAutomationRuleSession: () => undefined,
      },
      eventBus: new EventBus(),
      inbox: () => ({
        submit: (input) => {
          if (
            !inboxSubmissions.some(
              (s) =>
                s.conversationId === input.conversationId &&
                s.clientTurnId === input.clientTurnId,
            )
          ) {
            inboxSubmissions.push({
              conversationId: input.conversationId,
              clientTurnId: input.clientTurnId,
              message: input.payload.message,
            });
          }
          return { outcome: 'queued' as const, entry: {} as never };
        },
        entry: (conversationId, clientTurnId) =>
          inboxSubmissions.some(
            (s) =>
              s.conversationId === conversationId &&
              s.clientTurnId === clientTurnId,
          )
            ? ({ state: 'queued' } as never)
            : undefined,
      }),
      logger: { warn: () => undefined } as never,
    });

    await runtime.tick();

    // Alert was posted directly into the persistent thread, with NO hold imposed
    // because github.workflow_run.completed is sanitized closed-schema telemetry!
    expect(inboxSubmissions).toHaveLength(1);
    expect(inboxSubmissions[0]!.conversationId).toBe('thread-guardian-main');
    expect(inboxSubmissions[0]!.message).toContain(
      'Investigate CI failure on main.',
    );
    expect(recordedRuleStarts).toHaveLength(0);

    // 3. Green recovery event matches closeOn -> closes episode and posts in-place resolution notice!
    const recovery = recordAutomationEvent({
      ledger,
      rules,
      source,
      event: makeWorkflowEvent(sourceId, '1003', 'success'),
      transportId: 'del-3',
      now: NOW + 5_000,
    });
    expect(recovery.closedEpisodeIds).toEqual(['1001']);

    await runtime.tick();
    expect(inboxSubmissions).toHaveLength(2);
    expect(inboxSubmissions[1]!.conversationId).toBe('thread-guardian-main');
    expect(inboxSubmissions[1]!.clientTurnId).toBe(
      `automation-close:${rule.id}:1001`,
    );
    expect(inboxSubmissions[1]!.message).toContain(
      'Main CI recovered and is green again.',
    );
    expect(inboxSubmissions[1]!.message).toContain('episode 1001 closed');

    runtime.close();
    ledger.close();
  });

  test('propose_automation_rule validates post-to-thread and renders threadId on confirmation card', async () => {
    const home = makeHome('station-post-to-thread-');
    const store = new AutomationStore(home);
    const created = await store.createSource({
      kind: 'github-webhook',
      name: 'CI Webhooks',
      repository: 'kontourai/station',
      grants: [
        {
          projectId: 'proj-1',
          agentId: 'guardian',
          actions: ['post-to-thread'],
        },
      ],
    });
    const plan = await planRuleProposal(
      {
        name: 'Post CI failures to Guardian thread',
        sourceId: created.source.id,
        match: {
          type: 'github.workflow_run.completed',
          where: {
            'workflow.path': '.github/workflows/ci.yml',
            'run.conclusion': 'failure',
          },
        },
        action: {
          kind: 'post-to-thread',
          projectId: 'proj-1',
          agentId: 'guardian',
          threadId: 'conv-1',
          instructions: 'Post alert into Guardian thread.',
          closeMessage: 'Resolved.',
          budget: { maxTurns: 3, maxTokens: 50_000, maxWallRuntimeMs: 60_000 },
        },
        rateLimit: { maxStartsPerHour: 4 },
      },
      {
        conversationId: 'conv-1',
        authority: {
          bind: async (projectId, agentId) => ({
            projectId,
            projectSlug: 'station',
            agentId,
            agentProject: null,
            agentDigest: 'd1',
            agentIncarnation: 'i1',
          }),
        },
        configuration: () => store.read(),
        proposal: () => undefined,
        untrusted: false,
      },
    );
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.kind === 'rule') {
      expect(plan.rule.action.kind).toBe('post-to-thread');
      expect(plan.description.opens).toContain('conv-1');
    }

    // Proposing post-to-thread targeting another conversation is refused as authority escalation
    const crossThread = await planRuleProposal(
      {
        name: 'Hijack another thread',
        sourceId: created.source.id,
        match: {
          type: 'github.workflow_run.completed',
          where: {
            'workflow.path': '.github/workflows/ci.yml',
            'run.conclusion': 'failure',
          },
        },
        action: {
          kind: 'post-to-thread',
          projectId: 'proj-1',
          agentId: 'guardian',
          threadId: 'other-users-thread',
          instructions: 'Post into someone else thread.',
          budget: { maxTurns: 3, maxTokens: 50_000, maxWallRuntimeMs: 60_000 },
        },
        rateLimit: { maxStartsPerHour: 4 },
      },
      {
        conversationId: 'conv-1',
        authority: {
          bind: async (projectId, agentId) => ({
            projectId,
            projectSlug: 'station',
            agentId,
            agentProject: null,
            agentDigest: 'd1',
            agentIncarnation: 'i1',
          }),
        },
        configuration: () => store.read(),
        proposal: () => undefined,
        untrusted: false,
      },
    );
    expect(crossThread.ok).toBe(false);
    if (!crossThread.ok) {
      expect(crossThread.code).toBe('automation_proposal_exceeds_authority');
    }

    // github.pull_request.synchronize admitting outside authors refuses auto/connection-default approval
    const prOutside = await planRuleProposal(
      {
        name: 'PR sync outside authors',
        sourceId: created.source.id,
        match: {
          type: 'github.pull_request.synchronize',
          where: { 'pull_request.base_ref': 'main' },
        },
        action: {
          kind: 'post-to-thread',
          projectId: 'proj-1',
          agentId: 'guardian',
          threadId: 'conv-1',
          instructions: 'Watch PR sync.',
          approvalMode: 'auto',
          budget: { maxTurns: 2, maxTokens: 20_000, maxWallRuntimeMs: 60_000 },
        },
        rateLimit: { maxStartsPerHour: 4 },
      },
      {
        conversationId: 'conv-1',
        authority: {
          bind: async (projectId, agentId) => ({
            projectId,
            projectSlug: 'station',
            agentId,
            agentProject: null,
            agentDigest: 'd1',
            agentIncarnation: 'i1',
          }),
        },
        configuration: () => store.read(),
        proposal: () => undefined,
        untrusted: false,
      },
    );
    expect(prOutside.ok).toBe(false);
    if (!prOutside.ok) {
      expect(prOutside.code).toBe('automation_proposal_exceeds_authority');
    }

    // Store validation also refuses connection-default on PR synchronize admitting outside authors
    await expect(
      store.createRule({
        name: 'PR sync outside authors connection-default',
        sourceId: created.source.id,
        match: {
          type: 'github.pull_request.synchronize',
          where: { 'pull_request.base_ref': 'main' },
        },
        action: {
          kind: 'post-to-thread',
          projectId: 'proj-1',
          agentId: 'guardian',
          threadId: 'conv-1',
          instructions: 'Watch PR sync.',
          approvalMode: 'connection-default',
          budget: { maxTurns: 2, maxTokens: 20_000, maxWallRuntimeMs: 60_000 },
        },
        rateLimit: { maxStartsPerHour: 4 },
      }),
    ).rejects.toThrow(/outside GitHub authors require approvalMode ask/);
  });

  test('automation_chat_held lifts for sanitized telemetry on human-owned/promoted threads while untrusted external triggers STAY strictly held', () => {
    const basePorts = (
      starts: Record<
        string,
        {
          taskId: string;
          eventType?: string;
          humanOwnedThread?: boolean;
          humanPromoted?: boolean;
        }
      >,
      promotedConversations = new Set<string>(),
    ): AutomationChatHoldPorts => ({
      conversationForSession: (id) => ({
        conversationId: id,
        sessionId: id,
        ordinal: 1,
        createdAt: new Date(0).toISOString(),
      }),
      conversationSessions: (id) => [
        { sessionId: id, createdAt: '2026-12-25T10:00:00.000Z' },
      ],
      ruleStartFor: (id) => starts[id],
      humanPromoted: (convId) => promotedConversations.has(convId),
      recordingSince: () => '2026-12-01T00:00:00.000Z',
    });

    const hold = createAutomationChatHold(
      basePorts(
        {
          // 1. Sanitized workflow_run on human-owned thread -> NOT held
          'sanitized-owned': {
            taskId: '',
            eventType: 'github.workflow_run.completed',
            humanOwnedThread: true,
          },
          // 2. Sanitized check_suite promoted by authenticated human reply ("fix asap") -> hold lifted!
          'sanitized-promoted': {
            taskId: 'task-ci-1',
            eventType: 'github.check_suite.completed',
          },
          // 3. Sanitized workflow_run NOT yet promoted and NOT human-owned -> still held until human replies
          'sanitized-unpromoted': {
            taskId: 'task-ci-2',
            eventType: 'github.workflow_run.completed',
          },
          // 4. NEGATIVE: Untrusted external issue trigger -> STAYS HELD even when humanPromoted is true!
          'untrusted-issue': {
            taskId: 'task-issue-1',
            eventType: 'github.issue.opened',
            humanPromoted: true,
          },
          // 5. NEGATIVE: Untrusted external PR trigger -> STAYS HELD even when humanPromoted is true!
          'untrusted-pr': {
            taskId: 'task-pr-1',
            eventType: 'github.pull_request.opened',
            humanPromoted: true,
          },
          // 6. NEGATIVE: Legacy rule start with no eventType -> fail closed, STAYS HELD!
          'legacy-unknown': {
            taskId: 'task-legacy-1',
            humanPromoted: true,
          },
        },
        new Set([
          'sanitized-promoted',
          'untrusted-issue',
          'untrusted-pr',
          'legacy-unknown',
        ]),
      ),
    );

    expect(hold.forConversation('sanitized-owned')).toBeUndefined();
    expect(hold.heldFrom('sanitized-owned', { sessionId: 'other' })).toBe(
      false,
    );

    expect(hold.forConversation('sanitized-promoted')).toBeUndefined();
    expect(hold.callerHeld({ sessionId: 'sanitized-promoted' })).toBe(false);

    expect(hold.forConversation('sanitized-unpromoted')?.held).toBe(true);

    // Negative assertions: external-author and unknown-provenance chats MUST stay held!
    expect(hold.forConversation('untrusted-issue')?.held).toBe(true);
    expect(hold.heldFrom('untrusted-issue', { sessionId: 'other' })).toBe(true);
    expect(hold.forConversation('untrusted-pr')?.held).toBe(true);
    expect(hold.forConversation('legacy-unknown')?.held).toBe(true);
  });

  test('post-to-thread enforces real budgets (excluding prior thread turns), holds untrusted triggers with empty taskId, refuses nonexistent thread, and keeps untrusted hold sticky', async () => {
    const home = makeHome('station-post-to-thread-budget-hold-');
    const eventStore = new EventStore(join(home, 'events.sqlite'));
    const store = new AutomationStore(home);
    const createdSource = await store.createSource({
      kind: 'github-webhook',
      name: 'PR Hooks',
      repository: 'kontourai/station',
      grants: [
        {
          projectId: 'proj-1',
          agentId: 'guardian',
          actions: ['post-to-thread'],
        },
      ],
    });
    const sourceId = createdSource.source.id;
    await store.setEnabled({
      kind: 'source',
      id: sourceId,
      expectedFingerprint: automationConfigurationFingerprint(store.read()),
      enabled: true,
    });

    // Rule 1: sanitized telemetry with tight token budget (1000 tokens, 1 turn)
    const budgetRule = await store.createRule({
      name: 'Budgeted Guardian',
      sourceId,
      match: {
        type: 'github.workflow_run.completed',
        where: {
          'workflow.path': '.github/workflows/ci.yml',
          'run.conclusion': 'failure',
        },
      },
      action: {
        kind: 'post-to-thread',
        projectId: 'proj-1',
        agentId: 'guardian',
        threadId: 'thread-budget',
        instructions: 'Triage within budget.',
        budget: { maxTurns: 1, maxTokens: 1_000, maxWallRuntimeMs: 60_000 },
      },
      rateLimit: { maxStartsPerHour: 6 },
    });
    // Rule 2: untrusted PR trigger posting into a thread -> MUST hold even with taskId === ''
    const untrustedRule = await store.createRule({
      name: 'Untrusted PR Post',
      sourceId,
      match: {
        type: 'github.pull_request.synchronize',
        where: { 'pull_request.base_ref': 'main' },
      },
      action: {
        kind: 'post-to-thread',
        projectId: 'proj-1',
        agentId: 'guardian',
        threadId: 'thread-untrusted',
        instructions: 'Inspect PR sync.',
        budget: { maxTurns: 2, maxTokens: 10_000, maxWallRuntimeMs: 60_000 },
      },
      rateLimit: { maxStartsPerHour: 6 },
    });
    for (const ruleId of [budgetRule.id, untrustedRule.id]) {
      await store.setEnabled({
        kind: 'rule',
        id: ruleId,
        expectedFingerprint: automationConfigurationFingerprint(store.read()),
        mode: 'live',
      });
    }

    const ledger = createAutomationLedger({
      directory: join(home, 'automation'),
    });
    const eventBus = new EventBus();
    const interruptedSessions: string[] = [];
    const submitted: Parameters<ThreadInboxDelivery['submit']>[0][] = [];
    const askRecordedSessions: string[] = [];
    const markedUntrusted: string[] = [];
    const eventsByThread = new Map<
      string,
      Array<{ payload: Record<string, unknown> }>
    >([
      [
        'thread-budget',
        [
          // Pre-existing historical turn with 50,000 tokens must NOT trip the new run's 1,000 token budget!
          {
            payload: {
              method: 'turn.started',
              threadId: 'thread-budget',
              turnId: 'turn-historical-1',
              createdAt: new Date(NOW - 30_000).toISOString(),
            },
          },
          {
            payload: {
              method: 'token-usage.updated',
              threadId: 'thread-budget',
              turnId: 'turn-historical-1',
              provider: 'claude',
              promptTokens: 30000,
              completionTokens: 20000,
              totalTokens: 50000,
              createdAt: new Date(NOW - 25_000).toISOString(),
            },
          },
          {
            payload: {
              method: 'turn.completed',
              threadId: 'thread-budget',
              turnId: 'turn-historical-1',
              createdAt: new Date(NOW - 20_000).toISOString(),
            },
          },
        ],
      ],
      ['thread-untrusted', []],
    ]);

    const previews = {
      bind: () => ({
        select: <T>({ enabled }: { enabled: () => T; disabled: () => T }) =>
          enabled(),
      }),
    } as unknown as FeaturePreviewRegistry;

    const existingThreads = new Set(['thread-budget', 'thread-untrusted']);
    const runtime = createAutomationActionsRuntime({
      hosted: false,
      featurePreviews: previews,
      untrustedMarks: () => ({
        mark: (id: string) => {
          markedUntrusted.push(id);
        },
      }),
      store,
      projects: { listProjects: () => [{ id: 'proj-1', slug: 'station' }] },
      checkAgentStart: async () => undefined,
      steppedEngine: {
        check: async () => ({ supported: false, message: '' }),
        unchanged: () => false,
        modelProvider: () => {
          throw new Error('unused');
        },
      },
      ledger: () => ledger,
      existingLedger: () => ledger,
      taskGraph: {
        by: () =>
          ({
            createTaskIdempotent: async () => {
              throw new Error('post-to-thread must not create a Task');
            },
            updateTaskStatus: async () => {
              throw new Error('post-to-thread must not update a Task');
            },
            recordAutomationTaskRun: async () => undefined,
          }) as never,
        readTaskView: () => null,
      },
      taskDispatcher: {} as never,
      orchestration: {
        registerTurnAdmission: () => () => undefined,
        interruptTurn: async (sessionId) => {
          interruptedSessions.push(sessionId);
        },
        recordSessionBlocked: () => false,
        recordAskWhereUndecided: (sessionId) => {
          askRecordedSessions.push(sessionId);
        },
        recordPersonTakeover: () => undefined,
        hasActiveTurn: () => false,
        currentConversationSessionId: (id) => id,
        sessionRecordedOwnerId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
        sessionSteppedAutomationGround: () => undefined,
        sessionEngineProvider: () => undefined,
        configureSteppedModelProviders: () => undefined,
        conversationArchiveBlocked: () => false,
      },
      eventStore: {
        listEvents: (sessionId) =>
          (sessionId ? (eventsByThread.get(sessionId) ?? []) : []) as never,
        conversationForSession: (id) =>
          id && existingThreads.has(id)
            ? {
                conversationId: id,
                sessionId: id,
                ordinal: 1,
                createdAt: new Date(0).toISOString(),
              }
            : undefined,
        conversationSessions: () => [],
        readProjectTaskRoomExecutionBinding: () => undefined,
        taskMemoryStore: () => ({ listOpenQuestions: () => [] }) as never,
        readTurnDigestFacts: () => ({ turns: [], hasMore: false }) as never,
        taskReviewStore: () => ({ listThreadEntries: () => [] }) as never,
        recordAutomationRuleSessionStart: (start) =>
          eventStore.recordAutomationRuleSessionStart(start),
        clearAutomationRuleSessionStart: (sessionId, intentId) =>
          eventStore.clearAutomationRuleSessionStart(sessionId, intentId),
        promoteAutomationRuleSession: (sessionId) =>
          eventStore.promoteAutomationRuleSession(sessionId),
      },
      eventBus,
      inbox: () => ({
        submit: (entry) => {
          submitted.push(entry);
          return { outcome: 'queued' as const, entry: {} as never };
        },
        entry: () => ({ state: 'queued' }) as never,
      }),
      logger: { warn: () => undefined } as never,
    });

    const source = store.read().sources[0]!;
    const rules = store.actionableRules(sourceId);

    // Exercise refusal before the two active runs fill the concurrent action limit.
    const missingThreadRule = await store.createRule({
      name: 'Missing Thread Rule',
      sourceId,
      match: {
        type: 'github.workflow_run.completed',
        where: {
          'workflow.path': '.github/workflows/missing.yml',
          'run.conclusion': 'failure',
        },
      },
      action: {
        kind: 'post-to-thread',
        projectId: 'proj-1',
        agentId: 'guardian',
        threadId: 'thread-does-not-exist',
        instructions: 'Should be refused.',
        budget: { maxTurns: 1, maxTokens: 1_000, maxWallRuntimeMs: 60_000 },
      },
      rateLimit: { maxStartsPerHour: 6 },
    });
    await store.setEnabled({
      kind: 'rule',
      id: missingThreadRule.id,
      expectedFingerprint: automationConfigurationFingerprint(store.read()),
      mode: 'live',
    });
    recordAutomationEvent({
      ledger,
      rules: store.actionableRules(sourceId),
      source,
      event: {
        ...makeWorkflowEvent(sourceId, '2099', 'failure'),
        fields: {
          ...makeWorkflowEvent(sourceId, '2099', 'failure').fields,
          'workflow.path': '.github/workflows/missing.yml',
        },
      },
      transportId: 'del-missing-1',
      now: NOW,
    });
    const pending = ledger
      .listActionIntents({ actionKinds: ['post-to-thread'] })
      .find((i) => i.ruleId === missingThreadRule.id);
    expect(pending?.state).toBe('pending');
    await runtime.tick();
    const missingIntent = ledger.readIntent(pending!.intentId);
    expect(missingIntent?.state).toBe('refused');
    expect(missingIntent?.reason).toBe('target_thread_unavailable');

    // 1. Trigger budgeted post-to-thread
    recordAutomationEvent({
      ledger,
      rules,
      source,
      event: makeWorkflowEvent(sourceId, '2001', 'failure'),
      transportId: 'del-budget-1',
      now: NOW,
    });
    await runtime.tick();

    // Historical 50,000 tokens MUST NOT have interrupted the thread!
    expect(interruptedSessions).toEqual([]);
    expect(askRecordedSessions).toContain('thread-budget');

    // Now the chat gives it its turn, which spends 1,500 tokens (> 1,000 maxTokens)
    const startedEvent = {
      method: 'turn.started',
      threadId: 'thread-budget',
      turnId: 'turn-post-1',
      createdAt: new Date(NOW + 1_000).toISOString(),
    };
    const usageEvent = {
      method: 'token-usage.updated',
      threadId: 'thread-budget',
      turnId: 'turn-post-1',
      provider: 'claude',
      promptTokens: 900,
      completionTokens: 600,
      totalTokens: 1500,
      createdAt: new Date(NOW + 2_000).toISOString(),
    };
    await runtime.runPlacement(
      { ...submitted.at(-1)!, threadId: 'thread-budget' },
      async () => {
        eventsByThread
          .get('thread-budget')!
          .push({ payload: startedEvent }, { payload: usageEvent });
        eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
          event: startedEvent,
        });
        return {
          outcome: 'started',
          conversationId: 'thread-budget',
          sessionId: 'thread-budget',
          turnId: 'turn-post-1',
        };
      },
    );
    eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, { event: usageEvent });
    expect(interruptedSessions).toEqual(['thread-budget']);

    // 2. Trigger untrusted PR synchronize post-to-thread -> MUST hold via real EventStore even though taskId === ''!
    recordAutomationEvent({
      ledger,
      rules,
      source,
      event: {
        schemaVersion: 1,
        eventId: 'evt-pr-sync-1',
        sourceId,
        sourceKind: 'github-webhook',
        type: 'github.pull_request.synchronize',
        semanticKey: pullRequestSemanticKey('888', 'synchronize'),
        occurredAt: new Date(NOW).toISOString(),
        receivedAt: new Date(NOW).toISOString(),
        fields: {
          repository: 'kontourai/station',
          'pull_request.id': '888',
          'pull_request.number': '88',
          'pull_request.html_url':
            'https://github.com/kontourai/station/pull/88',
          'pull_request.author_association': 'FIRST_TIME_CONTRIBUTOR',
          'pull_request.created_at': new Date(NOW - 10_000).toISOString(),
          'pull_request.draft': 'false',
          'pull_request.base_ref': 'main',
          'pull_request.head_sha': SHA,
          'pull_request.head_repository_id': '999',
          'pull_request.cross_repository': 'true',
          'pull_request.merged': 'false',
        },
      },
      transportId: 'del-pr-1',
      now: NOW + 3_000,
    });
    await runtime.tick();

    expect(markedUntrusted).toContain('thread-untrusted');
    const realHold = createAutomationChatHold({
      conversationForSession: (id) => ({
        conversationId: id,
        sessionId: id,
        ordinal: 1,
        createdAt: new Date(0).toISOString(),
      }),
      conversationSessions: (id) => [
        { sessionId: id, createdAt: new Date(0).toISOString() },
      ],
      ruleStartFor: (id) => eventStore.readAutomationRuleSessionStart(id),
      recordingSince: () => eventStore.automationRuleSessionStartsSince(),
    });
    // taskId === '' MUST still produce held: true!
    expect(realHold.forConversation('thread-untrusted')?.held).toBe(true);

    // Even after human promotion OR a later sanitized telemetry start on the same session,
    // untrusted provenance is sticky and NEVER downgraded!
    eventStore.promoteAutomationRuleSession('thread-untrusted');
    eventStore.recordAutomationRuleSessionStart({
      sessionId: 'thread-untrusted',
      taskId: '',
      ruleId: budgetRule.id,
      intentId: 'later-sanitized',
      eventType: 'github.workflow_run.completed',
    });
    expect(realHold.forConversation('thread-untrusted')?.held).toBe(true);

    runtime.close();
    ledger.close();
    eventStore.close();
  });
});
