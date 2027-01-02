import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type AgentId,
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  CONVERSATION_HANDOFF_CARRIED_FIELDS,
  CONVERSATION_HANDOFF_REFUSAL_CODES,
  CONVERSATION_HANDOFF_RESET_FIELDS,
} from '@kontourai/station-contracts/orchestration';
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  continuityBinding,
  continuityRegistry,
  TerminalHandoffAdapter,
} from '../../../__test-utils__/scripted-continuity-adapter.js';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import { nativeSessionIdentityKey } from '../../../providers/adapters/native-resume-binding.js';
import {
  createConversationHandoffIntent,
  type ExecutionTargetExecutionDependencies,
  executeForegroundMessage,
} from '../../../services/execution-target/execution-target-execution.js';
import { FileDelegationAttemptClaimStore } from '../../../services/orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import type { NativeSessionOwnership } from '../../../services/orchestration/native-session-ownership.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const OWNER = 'handoff-qualification-owner';
// The test's user stands for the Station's owner.
testUsesOwnerIds(OWNER);
const ENVIRONMENT = 'handoff-qualification-station';
const CONTEXT_TOKEN = 'HANDOFF-CARRY-731';

type AgentPath = {
  agent: AgentId;
  connectionId: string;
  provider: 'claude' | 'codex';
};

const CLAUDE: AgentPath = {
  agent: agentId('claude'),
  connectionId: 'claude',
  provider: 'claude',
};
const CODEX: AgentPath = {
  agent: agentId('codex'),
  connectionId: 'codex',
  provider: 'codex',
};

function eventually(assertion: () => void | Promise<void>, timeoutMs = 5_000) {
  const started = Date.now();
  return new Promise<void>((resolve, reject) => {
    const check = async () => {
      try {
        await assertion();
        resolve();
      } catch (error) {
        if (Date.now() - started >= timeoutMs) reject(error);
        else setTimeout(check, 10);
      }
    };
    void check();
  });
}

describe('scripted provider Agent handoff qualification (#3912/#731/#3307)', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0))
      rmSync(root, { recursive: true, force: true });
  });

  test.each([
    {
      label: 'Staged Claude Code to Codex with a selected model',
      staged: true,
      source: CLAUDE,
      target: CODEX,
      nativeReturn: false,
      preserveProfile: false,
    },
    {
      label:
        'Handoff refusals against the conversation state carry stable codes',
      staged: true,
      source: CLAUDE,
      target: CODEX,
      nativeReturn: false,
      preserveProfile: false,
      refusalCodes: true,
    },
    {
      label: 'Codex to Claude Code',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: false,
      preserveProfile: false,
    },
    {
      label: 'Claude Code to Codex and native return',
      source: CLAUDE,
      target: CODEX,
      nativeReturn: true,
      preserveProfile: false,
    },
    {
      label: 'Codex to Claude Code and native return',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
    },
    {
      label: 'Same Agent from Claude Code to Codex',
      source: CLAUDE,
      target: CODEX,
      preserveProfile: true,
      nativeReturn: false,
    },
    {
      label: 'Same Agent from Claude Code to Codex and native return',
      source: CLAUDE,
      target: CODEX,
      preserveProfile: true,
      nativeReturn: true,
    },
    {
      label: 'Codex failed native return fences an ordinary follow-up',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      failReturnSeed: true,
    },
    {
      label: 'Codex to Claude Code through two complete native-return cycles',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      repeatNativeReturn: true,
    },
    {
      label: 'Codex native return discloses catch-up over budget',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      oversizedCatchup: true,
    },
    {
      label: 'Codex native return refuses a changed context snapshot',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      raceContextReservation: true,
    },
    {
      label: 'Codex native return retains its pin across a reservation restart',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      restartBeforeReturnStart: true,
    },
    {
      label: 'Codex native return refuses missing seed invocation proof',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      missingSeedInvocation: true,
    },
    {
      label:
        'Codex native return fences identity replacement after continuation resolution',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      rebindBeforeDispatch: true,
    },
    {
      label:
        'Codex handoff seed completed without a delivery witness stays refused',
      source: CLAUDE,
      target: CODEX,
      nativeReturn: false,
      preserveProfile: false,
      dropHandoffSeedWitness: true,
    },
    {
      label:
        'Claude first handoff seed failure redelivers context in a successor',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      failFirstHandoffSeed: 'runtime.error' as const,
    },
    {
      label:
        'Claude first handoff seed interrupted redelivers context in a successor',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      failFirstHandoffSeed: 'turn.aborted' as const,
    },
    {
      label:
        'Claude handoff seed and its redelivery both interrupted redeliver again',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      failFirstHandoffSeed: 'turn.aborted' as const,
      failRedeliveredSeed: true,
    },
    {
      label: 'Codex to Claude Code whose engine refused the start',
      source: CODEX,
      target: CLAUDE,
      nativeReturn: true,
      preserveProfile: false,
      refuseHandoffStart: true,
    },
  ])(
    '$label preserves one Conversation across an explicit, replay-safe Session handoff and an ordinary target turn',
    async ({
      source,
      target,
      preserveProfile,
      staged = false,
      nativeReturn,
      failReturnSeed = false,
      repeatNativeReturn = false,
      oversizedCatchup = false,
      raceContextReservation = false,
      restartBeforeReturnStart = false,
      missingSeedInvocation = false,
      failRedeliveredSeed = false,
      dropHandoffSeedWitness = false,
      failFirstHandoffSeed = undefined as
        | 'runtime.error'
        | 'turn.aborted'
        | undefined,
      rebindBeforeDispatch = false,
      refusalCodes = false,
      refuseHandoffStart = false,
    }) => {
      const targetProfileId = preserveProfile ? source.agent : target.agent;
      const targetRef = preserveProfile
        ? {
            kind: 'agent-execution-override' as const,
            agent: source.agent,
            executionAgent: target.agent,
            expectedDefinitionFingerprint:
              'sha256:0792be2242775718be74c87d7c99dac4af95a3c3863862c9aae70629321d5bbe',
          }
        : target.agent;
      const root = mkdtempSync(join(tmpdir(), 'station-dd-real-handoff-'));
      roots.push(root);
      const databasePath = join(root, 'orchestration.sqlite');
      let store = new EventStore(databasePath);
      let eventBus = new EventBus();
      const ownership: NativeSessionOwnership = {
        assertMutable: (id) => store.assertNativeSessionMutable(id),
        claim: (key, id, rebind) =>
          store.claimNativeSessionIdentity(key, id, rebind),
        retired: (id) => store.recordNativeSessionRetired(id),
      };
      let sourceAdapter = new TerminalHandoffAdapter(
        source.provider,
        nativeReturn,
        ownership,
      );
      let targetAdapter = new TerminalHandoffAdapter(
        target.provider,
        nativeReturn,
        ownership,
      );
      if (staged)
        targetAdapter.metadata.capabilities = [
          ...targetAdapter.metadata.capabilities,
          'image-input',
        ];
      const createService = () =>
        new OrchestrationService({
          adapterRegistry: continuityRegistry([sourceAdapter, targetAdapter]),
          eventBus,
          eventStore: store,
          loadAgentExecutionConfig: async (slug) => ({
            credentialProfileRef: `${slug}-account`,
          }),
          resolveSessionAgent: createSessionAgentResolver({
            loadAgentSpec: async (slug) => ({
              name: slug,
              prompt: `Profile instructions for ${slug}`,
              skills: [],
              tools: { mcpServers: [] },
            }),
            resolveToolServer: async () => null,
            resolveSkillDir: async () => null,
          }),
          logger: { debug: vi.fn(), warn: vi.fn() },
        });
      let service = createService();
      let reservationInterrupted = false;
      const conversationId = `conversation:handoff:${source.provider}-to-${target.provider}`;

      const pathFor = (id: AgentId): AgentPath =>
        id === source.agent ? source : target;
      let beforeDispatch: (() => void) | undefined;
      const executionDeps: ExecutionTargetExecutionDependencies = {
        resolveEnvironmentAccess: async () => ({
          apiBase: 'http://qualification.station',
          environmentId: ENVIRONMENT,
          environmentName: 'Qualification Station',
          kind: 'current',
        }),
        getAgent: async (_access, id) => {
          const path = pathFor(id);
          return {
            slug: id,
            available: true,
            ...(preserveProfile && id === source.agent
              ? {
                  definitionFingerprint:
                    'sha256:0792be2242775718be74c87d7c99dac4af95a3c3863862c9aae70629321d5bbe',
                }
              : {}),
            executionDefault: id === source.agent || id === target.agent,
            execution: {
              agentConnectionId: engineConnectionId(path.connectionId),
            },
          };
        },
        getConnection: async (_access, id) => {
          const path = [source, target].find(
            (candidate) => candidate.connectionId === id,
          );
          if (!path) throw new Error(`unknown qualification connection ${id}`);
          return {
            id: engineConnectionId(path.connectionId),
            name: path.provider === 'claude' ? 'Claude Code' : 'Codex',
            type: `${path.provider}-runtime`,
            kind: 'agent',
            enabled: true,
            status: 'ready',
            capabilities: ['agent-runtime'],
            prerequisites: [],
            config: { provider: path.provider },
          };
        },
        getProject: vi.fn(),
        getProviderAdapter: (provider) => service.getProviderAdapter(provider),
        readSessionBinding: async (_access, id) => continuityBinding(store, id),
        readInitialConversationContext: async (_access, input) =>
          service.prepareInitialConversationForkContext(
            input,
            sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
          ),
        resolveConversationSession: async (_access, id, requested) =>
          service.resolveConversationContinuation(
            id,
            INTERNAL_SESSION_READ_SCOPE,
            requested,
          ),
        prepareConversationHandoff: async (_access, input) => {
          const prepared = await service.prepareConversationHandoff(
            input.conversationId,
            INTERNAL_SESSION_READ_SCOPE,
            {
              agentId: input.agentId,
              provider: input.provider,
              ...(input.executionAgentId
                ? { executionAgentId: input.executionAgentId }
                : {}),
              environmentId: ENVIRONMENT,
              ...(input.connectionId
                ? { connectionId: input.connectionId }
                : {}),
              ...(input.modelId ? { modelId: input.modelId } : {}),
              idempotencyKey: input.idempotencyKey,
              messageDigest: input.messageDigest,
              stagedHandoff: input.stagedHandoff,
            },
          );
          if (
            restartBeforeReturnStart &&
            !reservationInterrupted &&
            input.idempotencyKey === 'return-to-earlier-engine'
          ) {
            reservationInterrupted = true;
            throw new Error(
              'Qualification checkpoint after durable reservation.',
            );
          }
          return prepared;
        },
        readConversationHandoffEffect: async (_access, input) =>
          service.readConversationHandoffStatus(
            input.conversationId,
            input.idempotencyKey,
            INTERNAL_SESSION_READ_SCOPE,
            input.inputDigest,
          ),
        retireNativeReturnSource: async (_access, sessionId) =>
          service.retireNativeReturnSource(
            sessionId,
            INTERNAL_SESSION_READ_SCOPE,
          ),
        retireHandoffPredecessor: async (_access, sessionId) =>
          service.retireHandoffPredecessor(
            sessionId,
            INTERNAL_SESSION_READ_SCOPE,
          ),
        retireNativeContinuationSource: async (_access, sourceId, targetId) =>
          service.retireNativeContinuationSource(
            sourceId,
            targetId,
            INTERNAL_SESSION_READ_SCOPE,
          ),
        startSession: async (_access, input) => {
          const started = await service.startSessionInternal(
            { type: 'start-session', input },
            { userId: OWNER },
            {
              conversationIdentity: {
                conversationId: String(input.metadata?.conversationId),
                environmentId: String(input.metadata?.environmentId),
              },
            },
          );
          if (started.status !== 'accepted') throw new Error(started.message);
          await eventually(() => {
            expect(
              continuityBinding(store, String(input.metadata?.conversationId)),
            ).not.toBeNull();
          });
          // The provider contract returns a started-session handle; this mock
          // drives the real service and reports no handle of its own.
          return undefined;
        },
        sendTurn: async (_access, input, context) => {
          beforeDispatch?.();
          const dispatched = await service.dispatchWithReceipt(
            { type: 'sendTurn', input },
            { userId: OWNER },
            { submissionDigest: context?.submissionDigest },
          );
          if (!dispatched.result || !('turnId' in dispatched.result))
            throw new Error('qualification dispatch returned no turn id');
          return { turnId: dispatched.result.turnId };
        },
        createConversationId: () => conversationId,
      };

      const execute = (
        selected: AgentPath,
        input: {
          message: string;
          conversationId?: string;
          idempotencyKey?: string;
          clientTurnId?: string;
        },
      ) =>
        executeForegroundMessage(
          {
            message: input.message,
            ...(input.clientTurnId ? { clientTurnId: input.clientTurnId } : {}),
            ...(input.conversationId
              ? { conversationId: input.conversationId }
              : {}),
            target: {
              environment: { kind: 'current' },
              agent:
                preserveProfile && selected === target
                  ? targetRef
                  : selected.agent,
            },
            userId: OWNER,
            ...(input.idempotencyKey
              ? {
                  handoffIntent: createConversationHandoffIntent(
                    input.idempotencyKey,
                  ),
                }
              : {}),
          },
          executionDeps,
        );
      let stagedPreviewEnabled = false;
      const createApp = () => {
        const routes = createOrchestrationRoutes(service, {
          delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(
            root,
          ),
          eventBus,
          logger: { debug: vi.fn() },
          getUserId: () => OWNER,
          executeForegroundMessage: (input) =>
            executeForegroundMessage(
              { ...input, userId: OWNER },
              executionDeps,
            ),
          stagedHandoffEnabled: () => stagedPreviewEnabled,
          handoffConversation: (input) =>
            executeForegroundMessage(
              {
                ...input,
                userId: OWNER,
                handoffIntent: createConversationHandoffIntent(
                  input.idempotencyKey,
                  input.stagedHandoff,
                ),
              },
              executionDeps,
            ),
          continueForegroundMessage: (input) =>
            execute(target, {
              message: input.message,
              conversationId: input.conversationId,
              clientTurnId: input.clientTurnId,
            }),
        });
        const app = new Hono();
        app.route('/api/orchestration', routes);
        return app;
      };
      let app = createApp();
      const post = (path: string, body: unknown) =>
        app.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });

      if (preserveProfile) {
        const refused = await post('/api/orchestration/chat', {
          clientTurnId: 'refused-override',
          message: 'An authored Agent is not an engine selector.',
          target: {
            environment: { kind: 'current' },
            agent: {
              kind: 'agent-execution-override',
              agent: source.agent,
              executionAgent: 'arbitrary-authored-agent',
            },
          },
        });
        expect(refused.status, await refused.clone().text()).toBe(400);
        expect(await refused.json()).toMatchObject({
          error: expect.stringMatching(/receiver-owned default engine Agent/),
        });
        expect(sourceAdapter.starts).toHaveLength(0);
        expect(targetAdapter.starts).toHaveLength(0);
        expect(store.conversationSessions(conversationId)).toHaveLength(0);
      }

      sourceAdapter.turnShape = {
        toolCalls: 1,
        toolOutputBytes: 80,
        deltas: 0,
      };
      const started = await post('/api/orchestration/chat', {
        conversationId,
        clientTurnId: 'initial-send',
        message: `Remember ${CONTEXT_TOKEN}.`,
        target: { environment: { kind: 'current' }, agent: source.agent },
      });
      expect(started.status, await started.clone().text()).toBe(200);
      await eventually(async () => {
        expect(
          (
            await service.readCurrentConversationSession(
              conversationId,
              INTERNAL_SESSION_READ_SCOPE,
            )
          )?.session.lifecycleState,
        ).toBe('idle');
      });

      const idempotencyKey = `handoff-${source.provider}-to-${target.provider}`;
      const handoffPath = `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/${staged ? 'staged-handoff' : 'handoff'}`;
      const handoffBody = {
        message: ' Continue and recall the token. ',
        idempotencyKey,
        ...(staged
          ? {
              attachments: [
                {
                  kind: 'image',
                  name: 'pixel.png',
                  mimeType: 'image/png',
                  size: 68,
                  dataUrl:
                    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2foAAAAASUVORK5CYII=',
                },
              ],
              stagedHandoff: {
                expectedCurrentSessionId: conversationId,
                contextPolicy: 'continue-from-history',
              },
            }
          : {}),
        target: {
          environment: { kind: 'current' },
          agent: targetRef,
          ...(staged
            ? {
                expectedEngine: {
                  kind: 'connection',
                  connectionId: target.connectionId,
                },
                model: { override: 'gpt-5.4' },
              }
            : {}),
        },
      };
      if (staged) {
        const disabled = await post(handoffPath, handoffBody);
        expect(disabled.status).toBe(404);
        expect(await disabled.json()).toMatchObject({
          code: 'feature_preview_disabled',
        });
        expect(store.conversationSessions(conversationId)).toHaveLength(1);
        stagedPreviewEnabled = true;

        const withdrawnKey = 'withdraw-before-reservation';
        const withdrawalPath = `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/handoffs/${withdrawnKey}`;
        const withdrawn = await app.request(withdrawalPath, {
          method: 'DELETE',
        });
        expect(withdrawn.status, await withdrawn.clone().text()).toBe(200);
        expect(await withdrawn.json()).toMatchObject({
          data: { outcome: 'withdrawn' },
        });
        const lateSend = await post(handoffPath, {
          ...handoffBody,
          idempotencyKey: withdrawnKey,
        });
        expect(lateSend.status).toBe(409);
        expect(await lateSend.json()).toMatchObject({
          code: 'conversation_handoff_withdrawn',
        });
        expect(store.conversationSessions(conversationId)).toHaveLength(1);
        expect(targetAdapter.starts).toHaveLength(0);
        const dedicatedOverride = await post(handoffPath, {
          ...handoffBody,
          target: {
            ...handoffBody.target,
            agent: {
              kind: 'agent-execution-override',
              agent: source.agent,
              executionAgent: target.agent,
            },
          },
        });
        expect(dedicatedOverride.status).toBe(409);
        expect(await dedicatedOverride.json()).toMatchObject({
          error: expect.stringContaining('Choose a different Agent'),
        });
        expect(store.conversationSessions(conversationId)).toHaveLength(1);
        expect(targetAdapter.starts).toHaveLength(0);

        const unsupportedAttachment = await post(handoffPath, {
          ...handoffBody,
          attachments: [
            {
              kind: 'file',
              name: 'note.txt',
              mimeType: 'text/plain',
              size: 4,
              dataUrl: 'data:text/plain;base64,bm90ZQ==',
            },
          ],
        });
        expect(unsupportedAttachment.status).toBe(409);
        expect(await unsupportedAttachment.json()).toMatchObject({
          error: expect.stringContaining('does not support file attachments'),
        });
        expect(store.conversationSessions(conversationId)).toHaveLength(1);
        expect(targetAdapter.starts).toHaveLength(0);

        const stale = await post(handoffPath, {
          ...handoffBody,
          stagedHandoff: {
            ...handoffBody.stagedHandoff,
            expectedCurrentSessionId: 'superseded-session',
          },
        });
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({
          code: CONVERSATION_HANDOFF_REFUSAL_CODES.sessionChanged,
          error: expect.stringContaining('The current Session changed'),
        });
        expect(store.conversationSessions(conversationId)).toHaveLength(1);
        expect(targetAdapter.starts).toHaveLength(0);

        const repointed = await post(handoffPath, {
          ...handoffBody,
          target: {
            ...handoffBody.target,
            expectedEngine: {
              kind: 'connection',
              connectionId: source.connectionId,
            },
          },
        });
        expect(repointed.status).toBe(409);
        expect(await repointed.json()).toMatchObject({
          code: 'execution_engine_changed',
        });
        expect(store.conversationSessions(conversationId)).toHaveLength(1);
        expect(targetAdapter.starts).toHaveLength(0);
        const inbox = store.threadInboxStore();
        const queuedAt = Date.now();
        const queued = inbox.submit({
          conversationId,
          clientTurnId: 'queued-for-source',
          payload: {
            message: 'This message was queued before switching Agents.',
            actor: { userId: OWNER },
          },
          now: queuedAt,
        });
        expect(queued.kind).toBe('accepted');
        const blocked = await post(handoffPath, handoffBody);
        expect(blocked.status).toBe(409);
        expect(await blocked.json()).toMatchObject({
          code: 'conversation_handoff_predecessor_busy',
          error: expect.stringContaining('queued messages'),
        });
        expect(store.conversationSessions(conversationId)).toHaveLength(1);
        expect(targetAdapter.starts).toHaveLength(0);
        inbox.cancel(conversationId, 'queued-for-source', queuedAt + 1);
        if (refusalCodes) {
          try {
            // A context change reserved and not yet sent: a staged handoff
            // naming the reserved Session still meets it.
            await service.reserveConversationContextBoundary(
              conversationId,
              INTERNAL_SESSION_READ_SCOPE,
              {
                policy: 'continue-from-history',
                idempotencyKey: 'pending-context-change',
                expectedCurrentSessionId: conversationId,
                actorId: OWNER,
              },
            );
            const reservedTail = store
              .conversationSessions(conversationId)
              .at(-1)!.sessionId;
            expect(reservedTail).not.toBe(conversationId);
            const pending = await post(handoffPath, {
              ...handoffBody,
              idempotencyKey: 'handoff-during-context-change',
              stagedHandoff: {
                ...handoffBody.stagedHandoff,
                expectedCurrentSessionId: reservedTail,
              },
            });
            expect(pending.status, await pending.clone().text()).toBe(409);
            expect(await pending.json()).toMatchObject({
              code: CONVERSATION_HANDOFF_REFUSAL_CODES.contextChangePending,
            });
            // A handoff reserved at that change and not started yet.
            await service.prepareConversationHandoff(
              conversationId,
              INTERNAL_SESSION_READ_SCOPE,
              {
                agentId: target.agent,
                provider: target.provider,
                environmentId: ENVIRONMENT,
                connectionId: target.connectionId,
                idempotencyKey: 'reserved-first',
                messageDigest: 'a'.repeat(64),
              },
            );
            const plainPath = `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/handoff`;
            const plainBody = {
              message: 'Continue on the other engine.',
              target: { environment: { kind: 'current' }, agent: target.agent },
            };
            const reused = await post(plainPath, {
              ...plainBody,
              idempotencyKey: 'reserved-first',
            });
            expect(reused.status, await reused.clone().text()).toBe(409);
            expect(await reused.json()).toMatchObject({
              code: CONVERSATION_HANDOFF_REFUSAL_CODES.idempotencyConflict,
            });
            const second = await post(plainPath, {
              ...plainBody,
              idempotencyKey: 'second-handoff',
            });
            expect(second.status, await second.clone().text()).toBe(409);
            expect(await second.json()).toMatchObject({
              code: CONVERSATION_HANDOFF_REFUSAL_CODES.awaitingTarget,
            });
            // An ordinary send to the reserved target, not through the
            // handoff, meets the same reservation on `/chat`.
            const ordinary = await post('/api/orchestration/chat', {
              conversationId,
              clientTurnId: 'ordinary-after-reservation',
              message: 'An ordinary follow-up.',
              target: { environment: { kind: 'current' }, agent: target.agent },
            });
            expect(ordinary.status, await ordinary.clone().text()).toBe(409);
            expect(await ordinary.json()).toMatchObject({
              code: CONVERSATION_HANDOFF_REFUSAL_CODES.awaitingTarget,
            });
            expect(targetAdapter.starts).toHaveLength(0);
          } finally {
            await service.shutdown();
            store.close();
          }
          return;
        }
      }
      targetAdapter.failNextTranscriptSeed = failFirstHandoffSeed !== undefined;
      if (failFirstHandoffSeed)
        targetAdapter.seedFailureMethod = failFirstHandoffSeed;
      if (
        !staged &&
        !nativeReturn &&
        !preserveProfile &&
        !dropHandoffSeedWitness
      ) {
        const readFacts = store.readTurnDigestFacts.bind(store);
        const duringCapture = vi.spyOn(store, 'readTurnDigestFacts');
        duringCapture.mockImplementationOnce((...args) => {
          store.appendEvent({
            provider: source.provider,
            threadId: conversationId,
            turnId: `${source.provider}-handoff-turn-1`,
            eventId: 'tool-reported-during-handoff-capture',
            createdAt: new Date().toISOString(),
            method: 'tool.started',
            itemId: 'late-tool',
            toolCallId: 'late-tool',
            toolName: 'late_read',
          });
          return readFacts(...args);
        });
        try {
          const changedSource = await post(handoffPath, handoffBody);
          expect(await changedSource.text()).toContain(
            'Conversation context changed before its handoff reservation.',
          );
          expect(store.conversationSessions(conversationId)).toHaveLength(1);
          expect(targetAdapter.starts).toHaveLength(0);
        } finally {
          duringCapture.mockRestore();
        }
      }
      if (refuseHandoffStart) {
        try {
          targetAdapter.refuseNextStart = true;
          const refused = await post(handoffPath, handoffBody);
          expect(refused.status, await refused.clone().text()).not.toBe(200);
          const refusedSession = targetAdapter.starts.at(-1)!.threadId;
          await eventually(() =>
            expect(store.readSessionByThread(refusedSession)?.status).toBe(
              'closed',
            ),
          );
          // No turn could carry the switch's context, so the next ordinary
          // send does, in a Session of its own on the same target.
          const next = await post('/api/orchestration/chat', {
            conversationId,
            clientTurnId: 'after-refused-start',
            message: 'Continue on the engine I switched to.',
            target: { environment: { kind: 'current' }, agent: target.agent },
          });
          expect(next.status, await next.clone().text()).toBe(200);
          await eventually(() => expect(targetAdapter.turns).toHaveLength(1));
          const carried = targetAdapter.turns[0]!;
          expect(carried.threadId).not.toBe(refusedSession);
          expect(carried.ambientContext).toContain(CONTEXT_TOKEN);
          expect(sourceAdapter.turns).toHaveLength(1);
        } finally {
          await service.shutdown();
          store.close();
        }
        return;
      }
      const handoff = await post(handoffPath, handoffBody);
      expect(handoff.status, await handoff.clone().text()).toBe(200);
      const handoffReceipt = (await handoff.json()) as {
        data: {
          sessionId: string;
          handoff: {
            predecessorSessionId: string;
            currentSessionId: string;
            outcome: string;
            carried: string[];
            reset: string[];
          };
        };
      };
      if (staged) {
        const reserved = await app.request(
          `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/handoffs/${idempotencyKey}`,
          { method: 'DELETE' },
        );
        expect(reserved.status).toBe(409);
      }
      expect(handoffReceipt.data).toMatchObject({ sessionStarted: true });
      if (failFirstHandoffSeed) {
        try {
          await eventually(async () => {
            expect(
              (
                await service.readConversationHandoffStatus(
                  conversationId,
                  idempotencyKey,
                  INTERNAL_SESSION_READ_SCOPE,
                )
              )?.status,
            ).toBe('failed');
          });
          // The failed seed was never acknowledged, so the handoff Session
          // cannot take an ordinary turn; the next one starts a successor
          // that carries the whole conversation again, and the open read
          // says so rather than leaving the conversation stuck.
          const opened = await service.resolveConversationOpen(
            conversationId,
            sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
          );
          expect(opened).toMatchObject({
            status: 'resolved',
            currentSessionId: handoffReceipt.data.sessionId,
            nextTurnStartsSession: true,
          });
          // Switch, stop, send, stop: the redelivery's own first turn is
          // stopped too.
          targetAdapter.failNextTranscriptSeed = failRedeliveredSeed;
          await execute(target, {
            conversationId,
            message: 'Continue after the first handoff seed failed.',
          });
          await eventually(() => expect(targetAdapter.turns).toHaveLength(2));
          const redelivered = targetAdapter.turns[1]!;
          expect(redelivered.threadId).not.toBe(handoffReceipt.data.sessionId);
          expect(
            store.conversationSessions(conversationId).at(-1)?.sessionId,
          ).toBe(redelivered.threadId);
          expect(redelivered.ambientContext).toContain(CONTEXT_TOKEN);
          expect(redelivered.ambientContext).toContain('read_file (1)');
          // Never the failed Session's native thread: it never took the seed.
          expect(targetAdapter.starts.at(-1)?.resumeCursor).toBeUndefined();
          if (failRedeliveredSeed) {
            await eventually(async () => {
              const current = await service.readCurrentConversationSession(
                conversationId,
                INTERNAL_SESSION_READ_SCOPE,
              );
              expect(current?.session.threadId).toBe(redelivered.threadId);
              expect(current?.session.hasActiveTurn).toBe(false);
              expect(
                store
                  .listEvents(redelivered.threadId)
                  .some((row) => row.payload.method === 'turn.aborted'),
              ).toBe(true);
            });
            // ... send: the stopped continuation seed is redelivered again
            // rather than refused forever.
            await execute(target, {
              conversationId,
              message: 'Continue after the redelivery was stopped too.',
            });
            await eventually(() => expect(targetAdapter.turns).toHaveLength(3));
            const again = targetAdapter.turns[2]!;
            expect(again.threadId).not.toBe(redelivered.threadId);
            expect(again.threadId).not.toBe(handoffReceipt.data.sessionId);
            expect(
              store.conversationSessions(conversationId).at(-1)?.sessionId,
            ).toBe(again.threadId);
            expect(again.ambientContext).toContain(CONTEXT_TOKEN);
            expect(again.ambientContext).toContain('read_file (1)');
            expect(targetAdapter.starts.at(-1)?.resumeCursor).toBeUndefined();
          }
        } finally {
          await service.shutdown();
          store.close();
        }
        return;
      }
      expect(handoffReceipt.data.handoff).toMatchObject({
        predecessorSessionId: conversationId,
        currentSessionId: handoffReceipt.data.sessionId,
        outcome: 'created',
        target: {
          agentId: targetProfileId,
          provider: target.provider,
          ...(preserveProfile ? { executionAgentId: target.agent } : {}),
        },
        carried: [...CONVERSATION_HANDOFF_CARRIED_FIELDS],
        reset: [...CONVERSATION_HANDOFF_RESET_FIELDS],
      });
      expect(handoffReceipt.data.handoff.reset).toEqual(
        expect.arrayContaining([
          'providerNativeCursor',
          'toolState',
          'sessionApprovals',
          'queuedRequests',
        ]),
      );
      // The handoff turn's start names the key the client sent it with
      // (the dialog keys its bubble `handoff:<idempotencyKey>`), not the
      // conversation-derived key Station deduplicates it under.
      await eventually(() => {
        const handoffStart = store
          .listEvents(handoffReceipt.data.sessionId)
          .map((row) => row.payload)
          .find((event) => event.method === 'turn.started');
        expect(handoffStart).toMatchObject({
          clientTurnId: `handoff:${idempotencyKey}`,
        });
      });

      if (staged) app = createApp();
      const replay = await post(handoffPath, handoffBody);
      expect(replay.status, await replay.clone().text()).toBe(200);
      const replayBody = (await replay.json()) as { data: unknown };
      expect(replayBody.data).toMatchObject({
        sessionId: handoffReceipt.data.sessionId,
        // #4162: the handoff started its target Session, and so says the
        // replay of it.
        sessionStarted: true,
        handoff: {
          outcome: 'existing',
          target: {
            agentId: targetProfileId,
            provider: target.provider,
            ...(preserveProfile ? { executionAgentId: target.agent } : {}),
          },
        },
      });
      for (const change of [
        { message: handoffBody.message.trim() },
        { setApprovalMode: 'ask', setApprovalModeBasedOn: null },
        {
          skillExperience: {
            identity: {
              pluginId: 'visual-skill-experience',
              pluginVersion: '1.0.0',
              experienceId: 'inspect',
              incarnation: 'install-a',
              materialization: 'materialization-a',
              contentDigest: `sha256:${'a'.repeat(64)}`,
              definitionDigest: 'b'.repeat(64),
            },
            inputs: { prompt: 'inspect this' },
          },
        },
        {
          expectedInputRequest: {
            threadId: handoffReceipt.data.sessionId,
            requestId: 'input-a',
            requestEventId: 'opened-a',
          },
        },
      ]) {
        const changedRaw = await post(handoffPath, {
          ...handoffBody,
          ...change,
        });
        expect(changedRaw.status, await changedRaw.clone().text()).toBe(409);
        expect(await changedRaw.json()).toMatchObject({
          code: 'client_turn_input_conflict',
        });
      }
      expect(targetAdapter.starts).toHaveLength(1);
      // Simulate an accepted pre-digest row: the old handoff effect still binds
      // trimmed text, while no retry is evidence of the original raw input.
      const legacy = new DatabaseSync(databasePath);
      try {
        legacy
          .prepare(
            "UPDATE orchestration_turn_dedup SET input_digest = NULL, owner_json = json_remove(owner_json, '$.inputDigest') WHERE value = ?",
          )
          .run(`${target.provider}-handoff-turn-1`);
        const legacyReplay = await post(handoffPath, {
          ...handoffBody,
          message: handoffBody.message.trim(),
        });
        expect(legacyReplay.status, await legacyReplay.clone().text()).toBe(
          200,
        );
        expect(
          legacy
            .prepare(
              'SELECT input_digest FROM orchestration_turn_dedup WHERE value = ?',
            )
            .get(`${target.provider}-handoff-turn-1`),
        ).toEqual({ input_digest: null });
      } finally {
        legacy.close();
      }
      expect(targetAdapter.starts).toHaveLength(1);
      await eventually(() => expect(targetAdapter.turns).toHaveLength(1));
      expect(targetAdapter.turns[0]?.ambientContext).toContain(CONTEXT_TOKEN);
      expect(targetAdapter.turns[0]?.ambientContext).toContain(
        'Recorded work from prior turns',
      );
      expect(targetAdapter.turns[0]?.ambientContext).toContain('read_file (1)');
      expect(targetAdapter.turns[0]?.ambientContext).not.toContain(
        '0:'.padEnd(80, 'o'),
      );
      if (staged) {
        expect(targetAdapter.starts[0]).toMatchObject({ modelId: 'gpt-5.4' });
        expect(targetAdapter.starts[0]?.resumeCursor).toBeUndefined();
        expect(targetAdapter.turns[0]).toMatchObject({
          displayInput: handoffBody.message.trim(),
          modelId: 'gpt-5.4',
          attachments: handoffBody.attachments,
        });
      }

      await eventually(async () => {
        expect(
          (
            await service.readCurrentConversationSession(
              conversationId,
              INTERNAL_SESSION_READ_SCOPE,
            )
          )?.session.lifecycleState,
        ).toBe('idle');
      });
      if (dropHandoffSeedWitness) {
        try {
          const handoffSessionId = handoffReceipt.data.sessionId;
          await eventually(async () => {
            const status = await service.readConversationHandoffStatus(
              conversationId,
              idempotencyKey,
              INTERNAL_SESSION_READ_SCOPE,
            );
            expect(status?.contextDelivery?.status).toBe('completed');
          });
          // The turn completed, but nothing now proves the exact seed was
          // delivered: uncertain, not failed, so it must not be redelivered
          // (resending could duplicate it) nor silently skipped.
          store['db']
            .prepare(
              'DELETE FROM orchestration_context_seed_witnesses WHERE thread_id = ?',
            )
            .run(handoffSessionId);
          const status = await service.readConversationHandoffStatus(
            conversationId,
            idempotencyKey,
            INTERNAL_SESSION_READ_SCOPE,
          );
          expect(status?.status).toBe('completed');
          expect(status?.contextDelivery?.status).toBe('indeterminate');
          const opened = await service.resolveConversationOpen(
            conversationId,
            sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
          );
          expect(opened).not.toHaveProperty('nextTurnStartsSession');
          const refused = await execute(target, {
            conversationId,
            message: 'Continue after an unwitnessed handoff seed.',
          }).then(
            () => undefined,
            (error: unknown) => error,
          );
          expect(refused).toMatchObject({
            code: 'conversation-context-unavailable',
            message: expect.stringContaining(
              'Handoff context delivery has not completed.',
            ),
          });
          expect(targetAdapter.turns).toHaveLength(1);
          expect(store.conversationSessions(conversationId)).toHaveLength(2);
        } finally {
          await service.shutdown();
          store.close();
        }
        return;
      }
      const lineageAfterHandoff = store.conversationSessions(conversationId);
      expect(lineageAfterHandoff).toHaveLength(2);
      expect(lineageAfterHandoff[1]?.sessionId).toBe(
        handoffReceipt.data.sessionId,
      );

      const directSwitch = await post('/api/orchestration/chat', {
        clientTurnId: 'direct-switch',
        conversationId,
        message: 'Illegally switch back through ordinary chat.',
        target: { environment: { kind: 'current' }, agent: source.agent },
      });
      expect(directSwitch.status).toBe(400);
      expect(await directSwitch.json()).toMatchObject({
        success: false,
        error: expect.stringMatching(
          /different Environment, Agent, or Station user/,
        ),
      });
      expect(sourceAdapter.turns).toHaveLength(1);
      expect(targetAdapter.turns).toHaveLength(1);

      const ordinary = await post(
        `/api/orchestration/chat/${encodeURIComponent(conversationId)}/continue`,
        {
          clientTurnId: 'ordinary-followup',
          message: oversizedCatchup
            ? 'x'.repeat(40_000)
            : 'Third turn stays on the target Agent.',
        },
      );
      expect(ordinary.status, await ordinary.clone().text()).toBe(200);
      // #2540: the ordinary turn after a handoff runs in the handoff target's
      // live Session — no third Session, and no transcript seed: that engine
      // already holds the context the handoff turn carried to it.
      await eventually(() => {
        expect(targetAdapter.turns).toHaveLength(2);
      });
      expect(targetAdapter.turns[1]?.threadId).toBe(
        handoffReceipt.data.sessionId,
      );
      expect(sourceAdapter.turns).toHaveLength(1);

      const lineage = store.conversationSessions(conversationId);
      expect(new Set(lineage.map((entry) => entry.sessionId))).toHaveLength(2);
      expect(lineage.map((entry) => entry.ordinal)).toEqual([0, 1]);
      expect(continuityBinding(store, conversationId)?.agentId).toBe(
        targetProfileId,
      );
      expect(targetAdapter.starts[0]?.agent?.slug).toBe(targetProfileId);
      expect(targetAdapter.starts[0]?.credentialProfileRef).toBe(
        `${target.agent}-account`,
      );
      if (preserveProfile) {
        expect(targetAdapter.starts[0]?.metadata?.executionAgentId).toBe(
          target.agent,
        );
        expect(
          targetAdapter.starts[0]?.metadata?.expectedDefinitionFingerprint,
        ).toBe(
          'sha256:0792be2242775718be74c87d7c99dac4af95a3c3863862c9aae70629321d5bbe',
        );
        expect(targetAdapter.turns[0]?.ambientContext).toContain(
          `Profile instructions for ${source.agent}`,
        );
        expect(
          await service.readConversationHandoffStatus(
            conversationId,
            idempotencyKey,
            INTERNAL_SESSION_READ_SCOPE,
          ),
        ).toMatchObject({
          marker: {
            targetAgentId: source.agent,
            targetExecutionAgentId: target.agent,
            targetProvider: target.provider,
            expectedDefinitionFingerprint:
              targetAdapter.starts[0]?.metadata?.expectedDefinitionFingerprint,
          },
        });
      }

      if (preserveProfile) {
        const fresh = await post('/api/orchestration/chat', {
          clientTurnId: 'fresh-override',
          conversationId: `${conversationId}:fresh-override`,
          message: 'Start directly on my chosen engine.',
          target: { environment: { kind: 'current' }, agent: targetRef },
        });
        expect(fresh.status, await fresh.clone().text()).toBe(200);
        expect(await fresh.json()).toMatchObject({
          data: {
            resolution: {
              agentId: source.agent,
              executionAgentId: target.agent,
              provider: target.provider,
            },
          },
        });
        expect(targetAdapter.starts.at(-1)?.agent?.slug).toBe(source.agent);
        expect(targetAdapter.starts.at(-1)?.credentialProfileRef).toBe(
          `${target.agent}-account`,
        );
      }

      let returnedSessionId: string | undefined;
      let firstReturnSeedDigest: string | undefined;
      if (nativeReturn) {
        await eventually(async () => {
          expect(
            (
              await service.readCurrentConversationSession(
                conversationId,
                INTERNAL_SESSION_READ_SCOPE,
              )
            )?.session.hasActiveTurn,
          ).toBe(false);
        });
        sourceAdapter.failNextNativeReturn = failReturnSeed;
        let reservedSeedDigest: string | undefined;
        if (restartBeforeReturnStart) {
          const interrupted = await post(
            `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/handoff`,
            {
              message:
                'Recall the token after returning to your earlier engine.',
              idempotencyKey: 'return-to-earlier-engine',
              target: { environment: { kind: 'current' }, agent: source.agent },
            },
          );
          expect(interrupted.status).toBe(409);
          expect(await interrupted.text()).toContain(
            'checkpoint after durable reservation',
          );
          const reserved = store.conversationHandoffByKey(
            conversationId,
            'return-to-earlier-engine',
          );
          expect(reserved?.contextSeed).toBeDefined();
          expect(
            store.readSessionByThread(reserved!.sessionId),
          ).toBeUndefined();
          const authority = sessionReadAuthorityFromRequest(
            OWNER,
            undefined,
            undefined,
          );
          const predecessorId = handoffReceipt.data.sessionId;
          const messages = service.readSessionMessages(
            predecessorId,
            authority,
          );
          expect(messages.length).toBeGreaterThan(0);
          const opened = await service.resolveConversationOpen(
            conversationId,
            authority,
          );
          expect(opened).toMatchObject({
            status: 'resolved',
            currentSessionId: predecessorId,
            transcript: {
              available: true,
              owner: 'runtime',
              messageCount: messages.length,
            },
            canContinue: false,
            recoveryActions: [],
          });
          expect(opened).not.toHaveProperty('continuationPending');
          expect(opened).not.toHaveProperty('nextTurnStartsSession');

          const foreignAuthority = sessionReadAuthorityFromRequest(
            'other-owner',
            undefined,
            undefined,
          );
          expect(
            await service.resolveConversationOpen(
              conversationId,
              foreignAuthority,
            ),
          ).toBeNull();

          const setReservationConversation = store['db'].prepare(
            'UPDATE orchestration_conversation_handoffs SET conversation_id = ? WHERE session_id = ?',
          );
          setReservationConversation.run(
            'foreign-conversation',
            reserved!.sessionId,
          );
          try {
            expect(
              await service.resolveConversationOpen(conversationId, authority),
            ).toBeNull();
          } finally {
            setReservationConversation.run(conversationId, reserved!.sessionId);
          }

          await expect(
            service.resolveConversationContinuation(conversationId, authority, {
              provider: source.provider,
              connectionId: source.connectionId,
            }),
          ).rejects.toMatchObject({
            code: CONVERSATION_HANDOFF_REFUSAL_CODES.awaitingTarget,
          });
          reservedSeedDigest = reserved!.contextSeed!.seedDigest;
          // A later source event must not be folded into this already pinned
          // reservation when Station reopens it.
          const laterTurn = {
            provider: target.provider,
            threadId: handoffReceipt.data.sessionId,
            turnId: 'after-reservation-turn',
            createdAt: new Date().toISOString(),
          } as const;
          store.appendEvent({
            ...laterTurn,
            eventId: 'after-reservation-start',
            method: 'turn.started',
            prompt: 'Context added after reservation.',
          });
          store.appendEvent({
            ...laterTurn,
            eventId: 'after-reservation-complete',
            method: 'turn.completed',
            outputText: 'Late source answer.',
          });
          const sourceTurns = sourceAdapter.turns.length;
          const targetTurns = targetAdapter.turns.length;
          await service.shutdown();
          store.close();
          store = new EventStore(databasePath);
          eventBus = new EventBus();
          sourceAdapter = new TerminalHandoffAdapter(
            source.provider,
            true,
            ownership,
            sourceTurns,
          );
          targetAdapter = new TerminalHandoffAdapter(
            target.provider,
            true,
            ownership,
            targetTurns,
          );
          service = createService();
          app = createApp();
          expect(
            store.conversationHandoffByKey(
              conversationId,
              'return-to-earlier-engine',
            )?.contextSeed?.seedDigest,
          ).toBe(reservedSeedDigest);
        }
        const reserve = store.reserveConversationHandoff.bind(store);
        const reservationSpy = raceContextReservation
          ? vi
              .spyOn(store, 'reserveConversationHandoff')
              .mockImplementationOnce((input) => {
                store.appendEvent({
                  eventId: 'context-changed-before-reservation',
                  method: 'session.configured',
                  provider: target.provider,
                  threadId: input.predecessorSessionId,
                  sessionId: input.predecessorSessionId,
                  createdAt: new Date().toISOString(),
                  metadata: {},
                });
                return reserve(input);
              })
          : undefined;
        const returned = await post(
          `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/handoff`,
          {
            message: 'Recall the token after returning to your earlier engine.',
            idempotencyKey: 'return-to-earlier-engine',
            target: { environment: { kind: 'current' }, agent: source.agent },
          },
        );
        reservationSpy?.mockRestore();
        if (raceContextReservation) {
          try {
            expect(returned.status).toBe(409);
            expect(await returned.text()).toContain('context changed before');
            expect(store.conversationSessions(conversationId)).toHaveLength(2);
            expect(sourceAdapter.turns).toHaveLength(1);
            expect(
              store.conversationHandoffByKey(
                conversationId,
                'return-to-earlier-engine',
              ),
            ).toBeUndefined();
          } finally {
            await service.shutdown();
            store.close();
          }
          return;
        }
        expect(returned.status, await returned.clone().text()).toBe(200);
        const returnedBody = (await returned.json()) as {
          data: { sessionId: string };
        };
        returnedSessionId = returnedBody.data.sessionId;
        await eventually(() =>
          expect(sourceAdapter.turns).toHaveLength(
            restartBeforeReturnStart ? 1 : 2,
          ),
        );
        expect(sourceAdapter.starts.at(-1)).toMatchObject({
          resumeCursor: {
            nativeSessionId: `${source.provider}:native:${conversationId}`,
          },
          requireNativeResumeIdentity: true,
          nativeResumeBindingKey: 'a'.repeat(64),
        });
        expect(sourceAdapter.stopped.has(conversationId)).toBe(true);
        expect(sourceAdapter.turns.at(-1)?.ambientContext).toContain(
          'Conversation while this engine was away',
        );
        expect(sourceAdapter.turns.at(-1)?.ambientContext).toContain(
          oversizedCatchup
            ? 'the full conversation remains stored in Station.'
            : 'Third turn stays on the target Agent.',
        );
        expect(sourceAdapter.turns.at(-1)?.ambientContext).not.toContain(
          `Remember ${CONTEXT_TOKEN}.`,
        );
        if (failReturnSeed) {
          try {
            await eventually(async () => {
              const status = await service.readConversationHandoffStatus(
                conversationId,
                'return-to-earlier-engine',
                INTERNAL_SESSION_READ_SCOPE,
              );
              expect(status?.status).toBe('failed');
              expect(status?.contextDelivery?.status).toBe('failed');
              expect(status?.nativeAcceptedTextThrough).toEqual([]);
              expect(
                status?.contextDelivery?.acceptedTextThrough,
              ).toBeUndefined();
            });
            const refused = await execute(source, {
              conversationId,
              message: 'Continue after the failed return.',
            }).then(
              () => undefined,
              (error: unknown) => error,
            );
            // A native return never resends its catch-up automatically; the
            // refusal carries a closed code the client can render.
            expect(refused).toMatchObject({
              code: 'conversation-context-unavailable',
              message: expect.stringMatching(
                /(?:native.return|handoff).*context|context.*(?:native.return|handoff)/i,
              ),
            });
            expect(sourceAdapter.turns).toHaveLength(2);
          } finally {
            await service.shutdown();
            store.close();
          }
          return;
        }
        const marker = store.conversationHandoffForSession(returnedSessionId!);
        expect(marker?.nativeReturnSourceSessionId).toBe(conversationId);
        expect(marker?.nativeReturnSourceEventId).toBe(
          `${source.provider}-handoff-turn-1:completed`,
        );
        const status = await service.readConversationHandoffStatus(
          conversationId,
          'return-to-earlier-engine',
          INTERNAL_SESSION_READ_SCOPE,
        );
        expect(status?.marker.carried).toContain('nativeSession');
        expect(status?.marker.reset).not.toContain('providerNativeCursor');
        expect(status?.nativeResumeIdentity).toBe('matched');
        if (missingSeedInvocation) {
          const missingInvocation = vi
            .spyOn(store, 'preparedInvocationForClientTurn')
            .mockReturnValue(undefined);
          try {
            const unqualified = await service.readConversationHandoffStatus(
              conversationId,
              'return-to-earlier-engine',
              INTERNAL_SESSION_READ_SCOPE,
            );
            expect(unqualified?.contextDelivery?.status).toBe('indeterminate');
            expect(unqualified?.nativeAcceptedTextThrough).toEqual([]);
            expect(
              unqualified?.contextDelivery?.acceptedTextThrough,
            ).toBeUndefined();
            await expect(
              execute(source, {
                conversationId,
                message: 'Continue without seed invocation proof.',
              }),
            ).rejects.toThrow(/native.return.*context|context.*native.return/i);
            expect(sourceAdapter.turns).toHaveLength(2);
          } finally {
            missingInvocation.mockRestore();
          }
        }
        if (rebindBeforeDispatch) {
          const nativeId = `${source.provider}:native:${conversationId}`;
          const originalIdentity = nativeSessionIdentityKey(
            source.provider,
            'a'.repeat(64),
            nativeId,
          );
          const turnsBefore = sourceAdapter.turns.length;
          beforeDispatch = () =>
            store.claimNativeSessionIdentity(
              nativeSessionIdentityKey(
                source.provider,
                'b'.repeat(64),
                nativeId,
              ),
              returnedSessionId!,
              true,
            );
          try {
            await expect(
              execute(source, {
                conversationId,
                message:
                  'Continue after a concurrent native identity replacement.',
              }),
            ).rejects.toThrow(/context.*delivery|delivery.*context/i);
            expect(sourceAdapter.turns).toHaveLength(turnsBefore);
          } finally {
            beforeDispatch = undefined;
            store.claimNativeSessionIdentity(
              originalIdentity,
              returnedSessionId!,
              true,
            );
          }
        }
        firstReturnSeedDigest = createHash('sha256')
          .update(sourceAdapter.turns.at(-1)!.ambientContext!)
          .digest('hex');
        if (rebindBeforeDispatch) {
          await execute(source, {
            conversationId,
            message: 'Continue under the restored qualified native identity.',
          });
          await eventually(() => expect(sourceAdapter.turns).toHaveLength(3));
        }
        if (restartBeforeReturnStart) {
          expect(firstReturnSeedDigest).toBe(reservedSeedDigest);
          expect(sourceAdapter.turns.at(-1)?.ambientContext).not.toContain(
            'Context added after reservation.',
          );
        }
        if (oversizedCatchup) {
          expect(status?.nativeAcceptedTextThrough).toEqual([]);
          expect(
            status?.contextDelivery?.omission.omittedMessages,
          ).toBeGreaterThan(0);
          expect(status?.contextDelivery?.acceptedTextThrough).toBeUndefined();
        }
        if (repeatNativeReturn) {
          expect(status).toMatchObject({
            contextDelivery: {
              seedDigest: firstReturnSeedDigest,
              status: 'completed',
              omission: { omittedMessages: 0, newestShortened: false },
              acceptedTextThrough: expect.arrayContaining([
                expect.objectContaining({
                  sessionId: handoffReceipt.data.sessionId,
                }),
              ]),
            },
          });
        }
        await eventually(async () =>
          expect(
            (
              await service.readCurrentConversationSession(
                conversationId,
                INTERNAL_SESSION_READ_SCOPE,
              )
            )?.session.lifecycleState,
          ).toBe('idle'),
        );
      }

      const firstReturnedSessionId = returnedSessionId;
      const extraHandoffs: string[] = [];
      if (repeatNativeReturn) {
        for (const [selected, adapter, key, missedMessage] of [
          [
            target,
            targetAdapter,
            'second-away',
            'Recall the token after returning to your earlier engine.',
          ],
          [
            source,
            sourceAdapter,
            'second-return',
            'Second cycle: keep the same conversation.',
          ],
        ] as const) {
          const count = adapter.turns.length;
          const result = await execute(selected, {
            conversationId,
            message: 'Second cycle: keep the same conversation.',
            idempotencyKey: key,
          });
          extraHandoffs.push(result.sessionId);
          returnedSessionId = result.sessionId;
          await eventually(async () => {
            expect(adapter.turns).toHaveLength(count + 1);
            const status = await service.readConversationHandoffStatus(
              conversationId,
              key,
              INTERNAL_SESSION_READ_SCOPE,
            );
            expect(status?.status).toBe('completed');
            expect(status?.nativeResumeIdentity).toBe('matched');
          });
          expect(adapter.turns.at(-1)?.ambientContext).toContain(missedMessage);
          if (selected === source)
            expect(adapter.turns.at(-1)?.ambientContext).not.toContain(
              'Third turn stays on the target Agent.',
            );
          expect(adapter.starts.at(-1)?.resumeCursor).toEqual({
            nativeSessionId: `${selected.provider}:native:${selected === source ? conversationId : handoffReceipt.data.sessionId}`,
          });
        }
        const aggregate = await service.readConversationHandoffStatus(
          conversationId,
          'second-return',
          INTERNAL_SESSION_READ_SCOPE,
        );
        expect(aggregate).toMatchObject({
          nativeAcceptedTextThrough: [
            expect.objectContaining({
              sessionId: handoffReceipt.data.sessionId,
              afterSequence: 0,
            }),
            expect.objectContaining({
              sessionId: extraHandoffs[0],
              afterSequence: 0,
            }),
          ],
        });
        const nativeId = `${source.provider}:native:${conversationId}`;
        const originalIdentity = nativeSessionIdentityKey(
          source.provider,
          'a'.repeat(64),
          nativeId,
        );
        store.claimNativeSessionIdentity(
          nativeSessionIdentityKey(source.provider, 'b'.repeat(64), nativeId),
          returnedSessionId!,
          true,
        );
        try {
          const rebound = await service.readConversationHandoffStatus(
            conversationId,
            'second-return',
            INTERNAL_SESSION_READ_SCOPE,
          );
          expect(rebound?.nativeAcceptedTextThrough).toBeUndefined();
          expect(rebound?.contextDelivery?.status).toBe('indeterminate');
          await expect(
            execute(source, {
              conversationId,
              message: 'Continue after the native binding changed.',
            }),
          ).rejects.toThrow(/native.return.*context|context.*native.return/i);
        } finally {
          store.claimNativeSessionIdentity(
            originalIdentity,
            returnedSessionId!,
            true,
          );
        }
      }

      await service.shutdown();
      store.close();
      store = new EventStore(databasePath);
      eventBus = new EventBus();
      sourceAdapter = new TerminalHandoffAdapter(source.provider);
      targetAdapter = new TerminalHandoffAdapter(target.provider);
      service = createService();
      const restored = await service.readConversationEventWindow(
        conversationId,
        { authority: INTERNAL_SESSION_READ_SCOPE, turnLimit: 10 },
      );
      expect(restored?.currentSessionId).toBe(
        returnedSessionId ?? lineage[1]?.sessionId,
      );
      if (nativeReturn) {
        const persistedDelivery = await service.readConversationHandoffStatus(
          conversationId,
          'return-to-earlier-engine',
          INTERNAL_SESSION_READ_SCOPE,
        );
        expect(persistedDelivery?.contextDelivery?.seedDigest).toBe(
          firstReturnSeedDigest,
        );
        expect(persistedDelivery?.contextDelivery?.status).toBe('completed');
        if (oversizedCatchup)
          expect(
            persistedDelivery?.contextDelivery?.acceptedTextThrough,
          ).toBeUndefined();
      }
      expect(restored?.handoffs).toEqual([
        expect.objectContaining({
          predecessorSessionId: conversationId,
          sessionId: handoffReceipt.data.sessionId,
          idempotencyKey,
          targetAgentId: targetProfileId,
          targetProvider: target.provider,
          ...(preserveProfile
            ? {
                targetExecutionAgentId: target.agent,
                expectedDefinitionFingerprint:
                  'sha256:0792be2242775718be74c87d7c99dac4af95a3c3863862c9aae70629321d5bbe',
              }
            : {}),
          targetConnectionId: target.connectionId,
          carried: [...CONVERSATION_HANDOFF_CARRIED_FIELDS],
          reset: [...CONVERSATION_HANDOFF_RESET_FIELDS],
        }),
        ...(nativeReturn
          ? [
              expect.objectContaining({
                sessionId: firstReturnedSessionId,
                targetAgentId: source.agent,
                carried: expect.arrayContaining(['nativeSession']),
                reset: expect.not.arrayContaining(['providerNativeCursor']),
              }),
            ]
          : []),
        ...extraHandoffs.map((sessionId) =>
          expect.objectContaining({ sessionId }),
        ),
      ]);
      expect(
        restored?.events.filter(
          (entry) => entry.event.method === 'turn.completed',
        ),
      ).toHaveLength(
        (repeatNativeReturn ? 6 : nativeReturn ? 4 : 3) +
          (rebindBeforeDispatch ? 1 : 0) +
          (restartBeforeReturnStart ? 1 : 0),
      );
      expect(
        restored?.events.filter(
          (entry) =>
            entry.event.method === 'turn.completed' &&
            typeof entry.event.outputText === 'string' &&
            entry.event.outputText.includes(CONTEXT_TOKEN),
        ),
      ).toHaveLength(
        (repeatNativeReturn ? 6 : nativeReturn ? 4 : 3) +
          (rebindBeforeDispatch ? 1 : 0),
      );

      if (preserveProfile) {
        const returned = await execute(source, {
          message: 'Return to my Agent default engine.',
          conversationId,
          idempotencyKey: 'return-to-agent-default',
        });
        expect(returned.resolution).toMatchObject({
          agentId: source.agent,
          provider: source.provider,
        });
        expect(returned.resolution.executionAgentId).toBeUndefined();
        expect(sourceAdapter.starts[0]?.agent?.slug).toBe(source.agent);
        expect(
          sourceAdapter.starts[0]?.metadata?.executionAgentId,
        ).toBeUndefined();
        expect(sourceAdapter.starts[0]?.credentialProfileRef).toBe(
          `${source.agent}-account`,
        );
        expect(store.conversationSessions(conversationId)).toHaveLength(
          nativeReturn ? 4 : 3,
        );
      }

      await service.shutdown();
      store.close();
    },
  );
});
