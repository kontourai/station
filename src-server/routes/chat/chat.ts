import { randomUUID } from 'node:crypto';
import { AGENTS_REFRESHING_CODE } from '@kontourai/station-contracts/execution-target';
import { AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE } from '@kontourai/station-contracts/managed-model-binding';
import {
  AGENT_CONFIGURATION_CHANGED_CODE,
  AGENT_START_CANCELLED_CODE,
  MODEL_PROVIDER_AMBIGUOUS_CODE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import type { MemoryBrief } from '../../knowledge-store/memory-brief-provider.js';
import {
  AgentReloadTimeoutError,
  waitForAgentConfiguration,
} from '../../runtime/plugins/agent-configuration-ready.js';
import { ModelNotOfferedError } from '../../services/connections/model-not-offered-error.js';
import { ModelProviderAmbiguousError } from '../../services/connections/model-provider-ambiguous-error.js';
import {
  remainingStartMs,
  startDeadline,
} from '../../services/execution-target/start-deadline.js';
import { NativeMemoryContinuityUnavailableError } from '../../services/orchestration/native-memory-continuity.js';
import { projectToolContext } from './project-tool-context.js';
/**
 * Chat Routes - POST /:slug/chat SSE streaming endpoint
 * Extracted from station-runtime.ts lines 1940-2800
 */

import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  engineConnectionId,
  isStationAgentIdentity,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { STATION_PLUGIN_HEADER } from '@kontourai/station-contracts/http';
import { WORKSPACE_PANE_HOST_ACTION_METADATA_KEY } from '@kontourai/station-contracts/provider';
import { Hono } from 'hono';
import { FileMemoryAdapter } from '../../adapters/file/memory-adapter.js';
import { resolveStationRunMaxSteps } from '../../constants.js';
import {
  isCredentialShapedMessage,
  outwardModelProviderError,
} from '../../providers/model-provider-failure.js';
import {
  INTERNAL_TURN_CORRELATION_HEADER,
  readAuthorizedTurnCorrelationHandoff,
  readMcpPromptOriginRelay,
  readNativeForegroundRelayCompanion,
  readNativeMemoryRelayCompanion,
  readNativeOutputRelayCompanion,
  readRelayAdmission,
  readSkillExperienceRelayContext,
} from '../../runtime/conversation/authorized-turn-correlation.js';
import {
  INTERNAL_NATIVE_WORKSPACE_HEADER,
  type NativeExecutionWorkspace,
  NativeExecutionWorkspaceUnavailableError,
  runWithNativeExecutionWorkspace,
} from '../../runtime/conversation/native-execution-workspace.js';
import { INTERNAL_NATIVE_FOREGROUND_HEADER } from '../../runtime/conversation/native-foreground-invocation.js';
import {
  captureRuntimeConfigurationLease,
  RuntimeConfigurationConflictError,
  type RuntimeConfigurationLease,
  requireCurrentRuntimeConfiguration,
  runtimeConfigurationLeaseIsCurrent,
} from '../../runtime/plugins/runtime-configuration-lease.js';
import {
  createStationEngineAvailabilityDiagnosisReader,
  ManagedModelUnavailableError,
  type StationEngineAvailabilitySource,
} from '../../runtime/plugins/runtime-provider-resolution.js';
import { INTERNAL_STATION_RELAY_TURN_HEADER } from '../../runtime/streaming/station-relay-invocation.js';
import type { RuntimeContext } from '../../runtime/types.js';
import {
  isManagedEngineRefusal,
  managedEngineAllowListActive,
  managedEngineRefusalBody,
  managedEngineRefusalFor,
} from '../../security/managed-engine-limits.js';
import { runtimeAgentKey } from '../../services/agents/runtime-agent-identity.js';
import type { ConnectionService } from '../../services/connections/connection-service.js';
import {
  type ChatOfNumberAnswer,
  chatOwnerUnreadable,
} from '../../services/identity/chat-of-number.js';
import { ForegroundInvocationUnavailableError } from '../../services/orchestration/foreground-invocation-admission.js';
import { chatTurnSubmissionDigest } from '../../services/orchestration/turn-submission-digest.js';
import { chatErrors } from '../../telemetry/metrics.js';
import {
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_ORCHESTRATION_THREAD_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
  isTrustedInternalApiToken,
} from '../../utils/internal-api-token.js';
import {
  isHonestlyAvailableConnectedAgent,
  type RuntimeConnectionSummary,
} from '../agents/enriched-agents.js';
import { resolveRuntimeAgent } from '../agents/runtime-agent-resolver.js';
import {
  chatSchema,
  errorMessage,
  getBody,
  param,
  validate,
} from '../schemas/schemas.js';
import { resolveChatAgentModelOverride } from './chat-model-override.js';
import {
  logDebugChatImages,
  streamPrimaryAgentChat,
} from './chat-primary-stream.js';
import {
  type ChatMessage,
  memoryBriefSessionFor,
  prepareChatRequest,
} from './chat-request-preparation.js';
import { ChatTurnDedupStore } from './chat-turn-dedup.js';

/**
 * archive#977: `RuntimeContext` has no `connectionService` (agent/runtime
 * connections — Claude Code/Codex/ACP) — only `providerService` (model/LLM
 * connections, used by the pre-existing Station-engine availability lens
 * below). Adding it here (rather than widening the shared `RuntimeContext`
 * used by every route module) keeps the blast radius to this route: the
 * field is optional, so any caller/test that omits it just gets the
 * pre-existing behavior (no honesty check, same as before this fix).
 */
type ChatRuntimeContext = RuntimeContext & {
  fileConversationOwnerId?: (request: Request) => string | undefined;
  /**
   * Whether the caller may write under a conversation id it names: the
   * change rule for a chat Station knows, its owner for an agent's stored
   * conversation, and a new id claimed for the caller. Refused answers the
   * same not-found as a chat that does not exist; `unclear` is told to the
   * Station's owner alone. Absent: not asked.
   */
  mayWriteChatConversation?: (input: {
    request: Request;
    slug: string;
    conversationId: string;
  }) => Promise<boolean | Exclude<ChatOfNumberAnswer, string>>;
  connectionService?: Pick<ConnectionService, 'listRuntimeConnections'>;
  listAgents?: () => Promise<
    Array<{
      slug: string;
      name: string;
      execution?: { agentConnectionId?: string };
    }>
  >;
  getDefaultAgentIds?: () => Promise<ReadonlySet<string>>;
  /**
   * #1536 D8 delta review DM1: the LIVE inputs the shared availability reader
   * needs. `RuntimeContext.appConfig` is the snapshot the process booted with,
   * so this route answered 409 "Multiple enabled LLM provider connections
   * require an explicit default" until restart, while the New Chat picker and
   * the inbox — reading live config through the same reader — had already
   * cleared. Threaded in here rather than widening the shared context, exactly
   * as `connectionService` above; optional so a caller that omits them falls
   * back to the boot snapshot it used before.
   */
  getLiveAppConfig?: () => AppConfig;
  checkGatedModelConnectionIds?: () => ReadonlyMap<
    string,
    'failed' | 'unreachable'
  >;
};

/**
 * Honest response for an Agent whose spec is bound to a
 * ready external engine connection (Claude Code, Codex, or a plugin ACP
 * connection). Before this fix such an agent was reported "not currently
 * launchable" — a false negative: the reload lifecycle (archive#954/#977)
 * deliberately never builds a Station-engine agent for it, but it is
 * launchable through orchestration via its bound engine. archive#3027: the
 * signposted orchestration path itself now refuses a spec-less engine
 * default, so the message states the authored-Agent requirement rather than
 * promising a route that would answer 400 for the same alias. Exported so
 * tests assert the exact wording, mirroring `ACP_CHAT_REDIRECT_MESSAGE`.
 */
export function externalEngineChatRedirectMessage(agentSlug: string): string {
  if (isStationAgentIdentity(agentSlug))
    return "The Assistant uses an external engine. Send the message through POST /api/orchestration/chat with the current Environment and Agent 'station'. See docs/reference/session-api.md.";
  return (
    `Agent '${agentSlug}' is bound to an external engine connection and is driven ` +
    'through POST /api/orchestration/chat with an Environment + Agent target, not the per-Agent /chat route; ' +
    'starting a session there requires an authored Agent definition — enable this engine by creating an Agent for it; ' +
    'see docs/reference/session-api.md'
  );
}

function providerAmbiguityBody(error: string, preEffectRelay: boolean) {
  return {
    success: false as const,
    error,
    code: MODEL_PROVIDER_AMBIGUOUS_CODE,
    ...(preEffectRelay ? { failurePhase: 'refused' as const } : {}),
  };
}

export function createChatRoutes(ctx: ChatRuntimeContext) {
  const app = new Hono();

  app.post('/:slug/chat', validate(chatSchema), async (c) => {
    const slug = param(c, 'slug');
    const directDeadline = startDeadline();
    const plugin = c.req.header(STATION_PLUGIN_HEADER) || '';
    // Only Station's authenticated loopback relay may carry an orchestration
    // coordinate into the model-facing request. A direct caller's header is
    // ignored even when it has a syntactically valid payload, so an external
    // request cannot manufacture a fleet-operation join.
    const trustedRelay = isTrustedInternalApiToken(
      c.req.header(INTERNAL_API_TOKEN_HEADER),
    );
    const relayHandoff = c.req.header(INTERNAL_TURN_CORRELATION_HEADER);
    // #2589: the orchestration thread this turn is a Station-agent relay
    // for. Only a direct internal caller may name one (the UI proxy carries
    // the token too, but always marks its caller `remote`).
    const relayThread =
      trustedRelay && c.req.header(INTERNAL_PROXY_CALLER_HEADER) === 'local'
        ? c.req.header(INTERNAL_ORCHESTRATION_THREAD_HEADER)
        : undefined;
    const turnCorrelation = trustedRelay
      ? readAuthorizedTurnCorrelationHandoff(relayHandoff)
      : undefined;
    const skillExperienceContext = trustedRelay
      ? readSkillExperienceRelayContext(relayHandoff)
      : undefined;
    const mcpPromptOrigin = trustedRelay
      ? readMcpPromptOriginRelay(relayHandoff)
      : undefined;
    const nativeMemory = trustedRelay
      ? readNativeMemoryRelayCompanion(relayHandoff)
      : undefined;
    const nativeOutputRelay = trustedRelay
      ? readNativeOutputRelayCompanion(relayHandoff)
      : undefined;
    const workspaceHeader = c.req.header(INTERNAL_NATIVE_WORKSPACE_HEADER);
    if (
      (workspaceHeader || nativeOutputRelay?.workspaceRequired) &&
      (!nativeOutputRelay ||
        !turnCorrelation ||
        workspaceHeader !== relayHandoff)
    )
      return c.json(
        {
          success: false,
          error: 'The native execution workspace is unavailable.',
        },
        409,
      );
    let nativeWorkspace: NativeExecutionWorkspace | undefined;
    const nativeForegroundHeader = c.req.header(
      INTERNAL_NATIVE_FOREGROUND_HEADER,
    );
    const nativeForeground = trustedRelay
      ? readNativeForegroundRelayCompanion(relayHandoff)
      : undefined;
    if (
      (nativeForegroundHeader || nativeForeground) &&
      (!nativeForeground ||
        !turnCorrelation ||
        nativeForegroundHeader !== relayHandoff)
    ) {
      nativeForeground?.refuse();
      return c.json(
        { success: false, error: 'The captured native action is unavailable.' },
        409,
      );
    }

    // The memory brief reserved for this turn, if any: it is settled by the stream
    // (delivered when the agent is invoked) or, if the turn never reaches the stream,
    // abandoned below so the conversation can be briefed on a retry.
    let memoryBriefDelivery: MemoryBrief | undefined;
    let briefHandedToStream = false;
    try {
      if (trustedRelay && relayHandoff && !turnCorrelation)
        throw new NativeMemoryContinuityUnavailableError();
      const {
        input,
        ambientContext,
        options: rawOptions = {},
        projectSlug,
      } = getBody(c);
      // Who a chat belongs to is never the caller's to say: only Station's
      // own relay names the owner (the Session's). Anyone else's `userId` is
      // dropped, so a new chat is the caller's own.
      if (!trustedRelay && rawOptions && 'userId' in rawOptions)
        delete (rawOptions as { userId?: unknown }).userId;
      const { clientTurnId: _key, ...digestOptions } = rawOptions;
      const matchedRelay =
        relayThread !== undefined &&
        relayThread === rawOptions.conversationId &&
        (!turnCorrelation || turnCorrelation.sessionId === relayThread);
      if (
        _key !== undefined &&
        (typeof _key !== 'string' || !_key.trim() || _key.length > 200)
      )
        return c.json(
          {
            success: false,
            error:
              'clientTurnId must be a non-empty string of at most 200 characters.',
          },
          400,
        );
      // A chat named by the caller is written to only if the caller may
      // change it, decided before anything is stored or started. Station's
      // own verified relay for that very thread is not asked again.
      const checkWriteAccess = async () => {
        const mayWrite =
          matchedRelay ||
          !ctx.mayWriteChatConversation ||
          typeof rawOptions.conversationId !== 'string' ||
          !rawOptions.conversationId ||
          (await ctx.mayWriteChatConversation({
            request: c.req.raw,
            slug,
            conversationId: rawOptions.conversationId,
          }));
        if (mayWrite === true) return;
        nativeForeground?.refuse();
        return mayWrite
          ? c.json(
              { success: false, ...chatOwnerUnreadable(mayWrite.unclear) },
              409,
            )
          : c.json({ success: false, error: 'Conversation not found' }, 404);
      };
      const refusal = await checkWriteAccess();
      if (refusal) return refusal;
      const clientTurnId = _key ?? randomUUID();
      c.header('X-Station-Client-Turn-Id', clientTurnId);
      const submissionDigest = chatTurnSubmissionDigest({
        slug,
        plugin,
        input,
        ambientContext: ambientContext ?? null,
        projectSlug: projectSlug ?? null,
        options: digestOptions,
      });
      nativeForeground?.assertRequest({
        agentId: slug,
        projectSlug,
        input,
        options: rawOptions,
        ambientContext,
      });
      // A local relay can settle a definite refusal only up to this point.
      // Request preparation below can already call a provider for retrieval.
      const admission =
        matchedRelay && turnCorrelation
          ? readRelayAdmission(relayHandoff)
          : undefined;
      const startSignal = admission
        ? AbortSignal.any([c.req.raw.signal, admission.signal])
        : c.req.raw.signal;
      const deadline = admission?.deadline ?? directDeadline;
      let configurationLease: RuntimeConfigurationLease | null;
      try {
        const key = runtimeAgentKey(slug);
        const waited = await waitForAgentConfiguration(
          ctx,
          key,
          startSignal,
          deadline,
          { waitForTools: true },
        );
        configurationLease = captureRuntimeConfigurationLease(ctx);
        if (waited) {
          const denied = await checkWriteAccess();
          if (denied) return denied;
          requireCurrentRuntimeConfiguration(ctx, configurationLease);
        }
        startSignal.throwIfAborted();
        // #4515: the engine this turn would run on, refused before any path
        // (an active Station agent, a model-override agent, the unavailable
        // reasons) can start it.
        const managedRefusal = await managedChatEngineRefusal(
          ctx,
          slug,
          deadline,
        );
        if (managedRefusal) {
          nativeForeground?.refuse();
          return c.json(managedEngineRefusalBody(managedRefusal), 403);
        }
        startSignal.throwIfAborted();
        requireCurrentRuntimeConfiguration(ctx, configurationLease);
        if (
          (waited || matchedRelay) &&
          isStationAgentIdentity(slug) &&
          ctx.assistantEngineState?.().bound
        ) {
          // The new engine has no Station-agent instance. Never prepare the
          // old turn or silently move an already reserved relay to it.
          if (matchedRelay) throw new RuntimeConfigurationConflictError();
          nativeForeground?.refuse();
          return c.json(
            { success: false, error: externalEngineChatRedirectMessage(slug) },
            409,
          );
        }
      } catch (error) {
        if (admission?.signal.aborted) {
          nativeForeground?.refuse();
          return c.json(
            {
              success: false,
              error: 'You stopped this message before it was sent.',
              code: AGENT_START_CANCELLED_CODE,
              failurePhase: 'refused' as const,
            },
            409,
          );
        }
        if (!(error instanceof RuntimeConfigurationConflictError)) throw error;
        const refreshing =
          !matchedRelay && error instanceof AgentReloadTimeoutError;
        nativeForeground?.refuse();
        return c.json(
          {
            success: false,
            error: refreshing
              ? "Your agents aren't ready yet. This message wasn't sent. Try again shortly."
              : "Your agents changed just now, so this wasn't sent. Send it again.",
            code: refreshing
              ? AGENTS_REFRESHING_CODE
              : AGENT_CONFIGURATION_CHANGED_CODE,
            ...(matchedRelay ? { failurePhase: 'refused' as const } : {}),
          },
          409,
        );
      } finally {
        if (admission) admission.closed = true;
      }
      let optionsForPreparation = { ...rawOptions, clientTurnId };
      delete optionsForPreparation[WORKSPACE_PANE_HOST_ACTION_METADATA_KEY];
      let agentModelConnectionId: string | undefined;
      if (optionsForPreparation.providerManagedFallback) {
        agentModelConnectionId = await agentBoundModelConnectionId(
          ctx,
          slug,
          nativeForeground?.agentSpec,
        );
      } else if (namesModelOnly(optionsForPreparation)) {
        // A direct turn through the SDK's `model` argument names a model and no
        // connection, the same shape the relay sends. An Agent on Station's own
        // engine that is bound to a model connection takes it through the same
        // saved-binding rule the relay uses; any other Agent keeps the contract
        // it has today (the model override is refused for want of a provider).
        const bound = await agentBoundModelConnectionId(ctx, slug, undefined, {
          stationEngineOnly: true,
        });
        if (bound) {
          agentModelConnectionId = bound;
          optionsForPreparation = {
            ...optionsForPreparation,
            providerManagedFallback: true,
            providerModel: optionsForPreparation.model,
          };
        }
      }
      nativeWorkspace = nativeOutputRelay?.readExecutionWorkspace?.(
        rawOptions.conversationId,
      );
      if (nativeOutputRelay?.workspaceRequired && !nativeWorkspace)
        throw new NativeExecutionWorkspaceUnavailableError();
      const nativeOutputGrant = nativeOutputRelay?.issueForRuntimeConfiguration(
        configurationLease,
        () => runtimeConfigurationLeaseIsCurrent(ctx, configurationLease),
      );

      // This availability read precedes preparation, which can invoke retrieval,
      // and it never attempts to launch an agent with an override.
      if (
        matchedRelay &&
        !nativeForeground &&
        !optionsForPreparation.model &&
        !optionsForPreparation.providerManagedFallback &&
        !ctx.activeAgents.get(runtimeAgentKey(slug))
      ) {
        const spec = await chatAgentSpec(ctx, slug);
        if (spec && !spec.execution?.agentConnectionId) {
          const diagnosis = createStationEngineAvailabilityDiagnosisReader(
            chatStationEngineAvailabilitySource(ctx),
          )(spec);
          requireCurrentRuntimeConfiguration(ctx, configurationLease);
          if (diagnosis?.code === MODEL_PROVIDER_AMBIGUOUS_CODE) {
            nativeWorkspace?.close();
            return c.json(providerAmbiguityBody(diagnosis.reason, true), 409);
          }
        }
      }

      let selectionRefusal: ModelProviderAmbiguousError | undefined;
      const prepared = await prepareChatRequest({
        ctx,
        slug,
        request: c.req.raw,
        // Who the session belongs to, as Station's own relay recorded it. A direct
        // caller names no owner: the memory brief then follows the request's own
        // person. A relayed turn with no recorded owner gets no brief.
        memoryBriefSession: memoryBriefSessionFor({
          trustedToken: trustedRelay,
          proxyCaller: c.req.header(INTERNAL_PROXY_CALLER_HEADER),
          thread: relayThread,
          userId: rawOptions.userId,
          conversationId: rawOptions.conversationId,
        }),
        // Only Station's own relay names a session; nobody else's body can.
        readByOthers:
          relayThread !== undefined && ctx.readByOthers?.(relayThread),
        input,
        options: optionsForPreparation,
        projectSlug,
        capturedProject: nativeForeground?.project,
        capturedWorkspaceRoot: nativeWorkspace?.workspaceRoot,
        agentModelConnectionId,
        onAmbiguousSelection: (error) => {
          selectionRefusal = error;
        },
      }).catch((error: unknown) => {
        // Both are found before the turn reaches a model. Station's own relay
        // is told so, or it could only say the message may have been sent.
        const notOffered =
          matchedRelay && error instanceof ModelNotOfferedError;
        if (!notOffered && (!selectionRefusal || error !== selectionRefusal))
          throw error;
        requireCurrentRuntimeConfiguration(ctx, configurationLease);
        nativeWorkspace?.close();
        nativeForeground?.refuse();
        return c.json(
          notOffered
            ? {
                success: false as const,
                error: error.message,
                code: error.code,
                failurePhase: 'refused' as const,
              }
            : providerAmbiguityBody(
                AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
                matchedRelay,
              ),
          409,
        );
      });
      if (prepared instanceof Response) return prepared;
      const {
        options,
        resolvedProviderConn,
        injectContext,
        ragContext: preparedRagContext,
        contextInjection,
        memoryBriefDelivery: preparedBriefDelivery,
      } = prepared;
      // Adopt the brief before any guard below can refuse the turn, so the `finally`
      // gives it back whatever refuses.
      memoryBriefDelivery = preparedBriefDelivery;
      requireCurrentRuntimeConfiguration(ctx, configurationLease);
      if (
        nativeMemory &&
        (!nativeMemory.ownsRuntimeAgentKey(slug) ||
          nativeMemory.currentSessionId !== options.conversationId ||
          nativeMemory.currentSessionId !== turnCorrelation?.sessionId)
      )
        throw new NativeMemoryContinuityUnavailableError();
      const ragContext = preparedRagContext;

      logDebugChatImages(ctx.logger, input as string | ChatMessage[]);

      const { model: requestedModel, ...restOptions } = options;
      let modelOverride = requestedModel;

      const runtimeAgent = await resolveRuntimeChatAgent({
        ctx,
        slug,
      });
      let agent = runtimeAgent.agent;
      if (nativeForeground && !agent)
        throw new ForegroundInvocationUnavailableError();
      let overrideAlreadyHandled = false;
      if (!agent) {
        if (modelOverride) {
          const launched = await launchPersistedAgentWithOverride({
            ctx,
            slug,
            modelOverride,
            providerConnection: resolvedProviderConn,
            configurationLease,
          });
          if (launched) {
            agent = launched.agent;
            modelOverride = launched.resolvedModelId;
            overrideAlreadyHandled = true;
          }
        }
        if (!agent) {
          // A persisted agent that exists on disk but isn't active was almost
          // certainly dropped at registration because its model wouldn't
          // resolve. Return a specific 409 with that reason instead of a bare
          // 404 "Agent not found", so the CLI can print something actionable
          // rather than implying the agent doesn't exist (#chat).
          const unavailableReason = await resolveUnavailablePersistedAgent(
            ctx,
            slug,
            deadline,
          );
          if (unavailableReason) {
            if (unavailableReason.kind === 'managed') {
              return c.json(
                managedEngineRefusalBody(unavailableReason.error),
                403,
              );
            }
            if (unavailableReason.kind === 'redirect') {
              return c.json(
                {
                  success: false,
                  error: externalEngineChatRedirectMessage(slug),
                },
                409,
              );
            }
            return c.json(
              unavailableReason.code === MODEL_PROVIDER_AMBIGUOUS_CODE
                ? providerAmbiguityBody(unavailableReason.reason, false)
                : { success: false, error: unavailableReason.reason },
              409,
            );
          }
          return c.json({ success: false, error: 'Agent not found' }, 404);
        }
      }

      if (!overrideAlreadyHandled && !runtimeAgent.handledModelOverride) {
        const modelOverrideResult = await resolveChatAgentModelOverride({
          ctx,
          slug,
          modelOverride,
          agent,
          providerConnection: resolvedProviderConn,
          configurationLease,
        });
        if (modelOverrideResult.error) {
          const status = (modelOverrideResult.status || 500) as 400 | 409 | 500;
          return c.json(
            {
              success: false,
              error: modelOverrideResult.error,
            },
            status,
          );
        }
        agent = modelOverrideResult.agent;
        modelOverride = modelOverrideResult.resolvedModelId ?? modelOverride;
      }

      const loadProjectToolView = () =>
        projectToolContext(ctx, slug, projectSlug, agent);
      const agentWithProjectTools = await (nativeWorkspace
        ? runWithNativeExecutionWorkspace(nativeWorkspace, loadProjectToolView)
        : loadProjectToolView());

      const relayTurnId = matchedRelay
        ? c.req.header(INTERNAL_STATION_RELAY_TURN_HEADER)
        : undefined;
      const streamed = streamPrimaryAgentChat({
        c,
        ctx,
        slug,
        plugin,
        input: input as string | ChatMessage[],
        ambientContext,
        skillExperienceContext,
        restOptions,
        fileConversationOwnerId: relayThread
          ? undefined
          : ctx.fileConversationOwnerId?.(c.req.raw),
        forSession: matchedRelay,
        injectContext,
        ragContext,
        contextInjection,
        modelOverride,
        agent: agentWithProjectTools,
        configurationLease,
        ...(memoryBriefDelivery ? { memoryBrief: memoryBriefDelivery } : {}),
        projectSlug,
        ...(relayThread &&
        turnCorrelation?.sessionId === relayThread &&
        ctx.memoryPitfall
          ? {
              memoryPitfall: {
                sessionId: relayThread,
                check: (
                  action: import('../../knowledge-store/memory-pitfall.js').MemoryToolAction,
                ) => ctx.memoryPitfall!(c.req.raw, relayThread, action),
              },
            }
          : {}),
        // archive#1224 (offline): claims live in the runtime's orchestration
        // store, so a replay of the same clientTurnId (retry, or a flushed
        // offline-queue turn) is recognized even after a server restart. The
        // facade holds no state of its own — see chat-turn-dedup.ts.
        dedupStore: new ChatTurnDedupStore(ctx.orchestrationEventStore),
        submissionDigest,
        turnCorrelation,
        relayAdmission:
          relayTurnId && relayTurnId === turnCorrelation?.turnId
            ? admission
            : undefined,
        relayTurnId:
          !turnCorrelation || relayTurnId === turnCorrelation.turnId
            ? relayTurnId
            : undefined,
        ...(mcpPromptOrigin ? { mcpPromptOrigin } : {}),
        // A relay thread that is not this request's own conversation is
        // ignored, never trusted for another conversation's approvals.
        ...(relayThread && relayThread === options.conversationId
          ? { orchestrationThreadId: relayThread }
          : {}),
        ...(nativeMemory ? { nativeMemory } : {}),
        ...(nativeOutputGrant ? { nativeOutputGrant } : {}),
        ...(nativeWorkspace ? { nativeWorkspace } : {}),
        ...(nativeForeground
          ? { nativeForeground, nativeRuntimeAgent: runtimeAgent.agent }
          : {}),
      });
      // The stream owns the brief from here: it reports delivered or abandoned.
      briefHandedToStream = true;
      return streamed;
    } catch (error: unknown) {
      nativeWorkspace?.close();
      nativeForeground?.refuse();
      if (nativeForeground)
        return c.json(
          {
            success: false,
            error: 'The captured native action is unavailable.',
          },
          409,
        );
      ctx.logger.error('Chat error', { error });
      chatErrors.add(1, { agent: slug, plugin });
      // A model provider's error (a launch or model resolution that called
      // the provider), found through RetryError/cause wrappers, is returned
      // as its outward sentence: its own text can carry the request URL and
      // response body, and the station-agent relay republishes this reason
      // as a durable runtime.error. Station-authored errors keep their text.
      const providerFailure = outwardModelProviderError(error);
      const errMsg = providerFailure?.text ?? errorMessage(error);
      // A credential 401 is inferred from wording only when no provider
      // status exists (statusInferred); a provider status is not overridden.
      const isCredentialError = providerFailure
        ? providerFailure.credentialsInferred
        : isCredentialShapedMessage(errMsg);
      // #4515: the framework's own gate on a Station agent run.
      if (isManagedEngineRefusal(error))
        return c.json(managedEngineRefusalBody(error), 403);
      const status =
        error instanceof RuntimeConfigurationConflictError
          ? 409
          : isCredentialError
            ? 401
            : 500;
      return c.json(
        (error instanceof ModelProviderAmbiguousError ||
          error instanceof ManagedModelUnavailableError) &&
          error.code === MODEL_PROVIDER_AMBIGUOUS_CODE
          ? providerAmbiguityBody(errMsg, false)
          : { success: false, error: errMsg },
        status,
      );
    } finally {
      if (!briefHandedToStream) memoryBriefDelivery?.abandoned();
    }
  });

  return app;
}

/**
 * Returns a concrete "not launchable" reason when `slug` names a persisted
 * agent that exists on disk but isn't currently active (registered) — the
 * signal for a 409 instead of a 404. Returns `null` when the slug names no
 * persisted agent (a genuine 404) or when the store can't be read. Reuses the
 * shared, network-free model-resolution probe so the reason matches what the
 * registration path swallowed; falls back to a generic message when the spec
 * resolves yet the agent still isn't active (#chat).
 */
/**
 * This route's inputs to the shared availability reader (#1536 D8 delta review
 * DM1). Exported because the MAPPING is what was wrong: the reader was correct
 * everywhere and this route fed it `RuntimeContext.appConfig`, the snapshot the
 * process booted with, so `/chat` answered 409 "Multiple enabled LLM provider
 * connections require an explicit default" until restart while the picker and
 * the inbox had already cleared. A test can now assert this adapter agrees with
 * the others rather than reaching through the HTTP surface for it.
 *
 * The `??` fallbacks preserve the pre-DM1 behaviour for a caller that threads
 * neither field — an older wiring, or a test — rather than making them
 * required and breaking it.
 */
export function chatStationEngineAvailabilitySource(
  ctx: ChatRuntimeContext,
): StationEngineAvailabilitySource {
  return {
    getLiveAppConfig: () => ctx.getLiveAppConfig?.() ?? ctx.appConfig,
    providerService: {
      listProviderConnections: () =>
        ctx.providerService.listProviderConnections(),
    },
    connectionService: {
      checkGatedModelConnectionIds: () =>
        ctx.checkGatedModelConnectionIds?.() ?? new Map(),
    },
  };
}

type ChatAgentSpec = NonNullable<
  Awaited<ReturnType<ChatRuntimeContext['configLoader']['loadAgent']>>
>;

/**
 * The record `slug` names, with a registry default's (and the reserved
 * Station identity's) runtime engine binding applied; undefined when there
 * is none or it cannot be read.
 */
async function chatAgentSpec(
  ctx: ChatRuntimeContext,
  slug: string,
): Promise<ChatAgentSpec | undefined> {
  let spec: ChatAgentSpec | undefined;
  try {
    spec = await ctx.configLoader.loadAgent(slug);
  } catch {
    spec = undefined;
  }

  // Registry defaults are real Agents but intentionally have no authored
  // Agent file. Resolve their explicit runtime binding from the same
  // registry-aware catalog used by GET /api/agents.
  //
  // The reserved Station identity goes through the same door even when its
  // file DOES load (archive#3662 delta H3): its engine binding lives on the
  // per-boot runtime projection and never on the record, and `ctx.listAgents`
  // is `AgentService.listAgents` — where that projection is applied. Reading
  // the file alone made this path answer "not currently launchable" for a
  // home whose Station identity is running on Codex, instead of the
  // external-engine redirect the honesty check below exists to give.
  if (
    (!spec || isStationAgentIdentity(slug)) &&
    ctx.listAgents &&
    ctx.getDefaultAgentIds
  ) {
    const defaults = await ctx.getDefaultAgentIds();
    const registryDefault = defaults.has(slug)
      ? await resolveRuntimeAgent(slug, {
          listAgents: ctx.listAgents,
          getDefaultAgentIds: ctx.getDefaultAgentIds,
        })
      : undefined;
    if (registryDefault) {
      const execution = registryDefault.execution?.agentConnectionId
        ? {
            ...registryDefault.execution,
            agentConnectionId: engineConnectionId(
              registryDefault.execution.agentConnectionId,
            ),
          }
        : undefined;
      spec = spec
        ? { ...spec, execution }
        : {
            name: registryDefault.name,
            prompt: '',
            execution,
          };
    }
  }

  return spec ?? undefined;
}

/**
 * The model connection `slug`'s own record binds it to, or undefined when it
 * names none.
 *
 * The model-only relay carrier names a model and no connection, so this is how
 * the turn learns which connection the Agent means. It reads the spec the
 * runtime agent was built with (the pinned one for a captured native action),
 * and for an Agent that failed to register, the saved record: that Agent is
 * exactly the one whose binding may be the reason it did not register, and
 * leaving it unread would run the turn on a default connection instead. It
 * never reads the request, so a caller cannot name a connection the Agent is
 * not bound to. A waiting message asks the same question before it is sent, so
 * both name the same connection.
 */
export async function agentBoundModelConnectionId(
  ctx: ChatRuntimeContext,
  slug: string,
  captured: AgentSpec | undefined,
  scope: { stationEngineOnly?: boolean } = {},
): Promise<string | undefined> {
  const spec =
    captured ??
    ctx.agentSpecs.get(runtimeAgentKey(slug)) ??
    (await chatAgentSpec(ctx, slug));
  // An Agent bound to an engine connection runs on that engine, which keeps its
  // own model selector: the Station model binding has no role there.
  if (scope.stationEngineOnly && spec?.execution?.agentConnectionId)
    return undefined;
  return spec?.execution?.modelConnectionId?.trim() || undefined;
}

/**
 * Whether the request names a model and no provider connection: what the SDK's
 * `model` argument produces. An explicit conversation provider/model pair
 * (`providerId`, `providerModel`) keeps its own contract and is not this.
 */
function namesModelOnly(options: Record<string, unknown>): boolean {
  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim() : '';
  return (
    text(options.model) !== '' &&
    text(options.providerId) === '' &&
    text(options.providerModel) === ''
  );
}

/** Whether this one engine can run; no other one is asked. */
const onlyFor = (only: string, deadline: number) => ({
  only,
  signal: AbortSignal.timeout(remainingStartMs(deadline)),
  includeModelCatalog: false,
  includeCommands: false,
});

/**
 * #4515: the managed refusal for the engine a direct chat on `slug` would
 * run on, or null. An Agent bound to an engine connection runs on that
 * engine: refused when the policy does not allow it, and left to the
 * redirect below when it is allowed and on. Anything else on this route
 * runs on Station's own agent runtime (`station-agent`), the active agent
 * and a model-override agent alike. Nothing is read without an allow list.
 */
async function managedChatEngineRefusal(
  ctx: ChatRuntimeContext,
  slug: string,
  deadline: number,
): Promise<ReturnType<typeof managedEngineRefusalFor>> {
  if (!managedEngineAllowListActive()) return null;
  const connectionId = (await chatAgentSpec(ctx, slug))?.execution
    ?.agentConnectionId;
  if (connectionId && ctx.connectionService) {
    let bound: { type: string; enabled: boolean } | undefined;
    try {
      bound = (
        await ctx.connectionService.listRuntimeConnections(
          onlyFor(connectionId, deadline),
        )
      ).find((connection) => connection.id === connectionId);
    } catch {
      bound = undefined;
    }
    if (bound) {
      const refusal = managedEngineRefusalFor(bound.type);
      if (refusal) return refusal;
      if (bound.enabled) return null;
    }
  }
  return managedEngineRefusalFor('station');
}

async function resolveUnavailablePersistedAgent(
  ctx: ChatRuntimeContext,
  slug: string,
  deadline: number,
): Promise<
  | { kind: 'redirect' }
  | {
      kind: 'unavailable';
      reason: string;
      code?: typeof MODEL_PROVIDER_AMBIGUOUS_CODE;
    }
  | { kind: 'managed'; error: Error }
  | null
> {
  const spec = await chatAgentSpec(ctx, slug);

  if (!spec) {
    return null;
  }

  // archive#977: reuse the exact same honesty check `GET /api/agents`
  // applies (`enriched-agents.ts`'s `isHonestlyAvailableConnectedAgent`)
  // rather than re-deriving (and potentially diverging from) the same
  // rule here. Fails open on any lookup error or a missing
  // `connectionService` (older wiring/tests) — falls through to the
  // pre-existing Station-engine-only lens below, never fabricates a
  // redirect for an agent that might genuinely be Station-engine
  // unavailable.
  if (ctx.connectionService) {
    try {
      const engineId = spec.execution?.agentConnectionId;
      const connections = engineId
        ? await ctx.connectionService.listRuntimeConnections(
            onlyFor(engineId, deadline),
          )
        : [];
      const runtimeConnectionsById = new Map<string, RuntimeConnectionSummary>(
        connections.map((connection) => [
          connection.id,
          {
            id: connection.id,
            type: connection.type,
            name: connection.name,
            status: connection.status,
            enabled: connection.enabled,
            engineId: parseEngineId(connection.config.engineId),
          },
        ]),
      );
      if (isHonestlyAvailableConnectedAgent(spec, runtimeConnectionsById)) {
        return { kind: 'redirect' };
      }
      // #4515: an engine the managed policy does not allow reads as off;
      // answer with the managed refusal rather than a Station-engine reason.
      const bound = spec.execution?.agentConnectionId
        ? runtimeConnectionsById.get(spec.execution.agentConnectionId)
        : undefined;
      const managed =
        bound && !bound.enabled ? managedEngineRefusalFor(bound.type) : null;
      if (managed) return { kind: 'managed', error: managed };
    } catch {
      // Fall through to the Station-engine lens below.
    }
  }

  // What kept it from loading, before a guess about its engine and model.
  const failure = ctx.getAgentActivationFailure?.(slug);
  if (failure) return { kind: 'unavailable', reason: failure.reason };

  // Delta review DM1: the one reader every availability surface goes through,
  // on live inputs. This site was the sixth caller and the last one still
  // building the call itself.
  const diagnosis = createStationEngineAvailabilityDiagnosisReader(
    chatStationEngineAvailabilitySource(ctx),
  )(spec);
  return {
    kind: 'unavailable',
    ...(diagnosis ?? {
      reason: `Agent '${slug}' is not currently launchable.`,
    }),
  };
}

/**
 * When a persisted agent failed to register because its default model
 * couldn't resolve against the live provider catalog, but the user has
 * selected a model override in the chat picker, launch a temp agent with
 * that override. This makes the picker the actual resolution path instead
 * of dead code for an unregistered agent.
 *
 * Returns `{ agent, resolvedModelId }` on success, or `null` when the
 * override also fails to validate (the caller falls through to the
 * specific `unavailableReason`).
 */
async function launchPersistedAgentWithOverride({
  ctx,
  slug,
  modelOverride,
  providerConnection,
  configurationLease,
}: {
  ctx: ChatRuntimeContext;
  slug: string;
  modelOverride: string;
  providerConnection:
    | import('@kontourai/station-contracts/tool').ProviderConnectionConfig
    | null
    | undefined;
  configurationLease: RuntimeConfigurationLease;
}): Promise<{ agent: unknown; resolvedModelId: string } | null> {
  let spec: Awaited<ReturnType<typeof ctx.configLoader.loadAgent>> | undefined;
  try {
    spec = await ctx.configLoader.loadAgent(slug);
  } catch {
    return null;
  }
  if (!spec) return null;

  const appConfig = ctx.appConfig;
  try {
    const model = await ctx.framework.createModel(
      {
        ...spec,
        execution: {
          ...spec.execution,
          modelId: modelOverride,
          ...(providerConnection?.id
            ? { modelConnectionId: providerConnection.id }
            : {}),
        },
      } as AgentSpec,
      {
        appConfig,
        projectHomeDir: ctx.configLoader.getProjectHomeDir(),
        modelCatalog: ctx.modelCatalog,
        listProviderConnections: () =>
          ctx.providerService.listProviderConnections(),
        dispatchEvidenceSource: ctx.dispatchEvidenceSource,
        logger: ctx.logger,
      },
    );
    requireCurrentRuntimeConfiguration(ctx, configurationLease);

    const memoryAdapter = new FileMemoryAdapter({
      projectHomeDir: ctx.configLoader.getProjectHomeDir(),
      usageAggregator: ctx.usageAggregator,
    });
    const agent = await ctx.framework.createTempAgent({
      purpose: 'agent-run',
      agentId: slug,
      name: slug,
      instructions: () => {
        const parts = [
          appConfig.systemPrompt
            ? ctx.replaceTemplateVariables(appConfig.systemPrompt)
            : '',
          spec.prompt ? ctx.replaceTemplateVariables(spec.prompt) : '',
        ].filter(Boolean);
        return parts.join('\n\n');
      },
      model,
      tools: [],
      maxSteps: resolveStationRunMaxSteps(appConfig, {
        specMaxSteps: spec.maxSteps,
      }),
      memoryAdapter,
    });
    requireCurrentRuntimeConfiguration(ctx, configurationLease);
    ctx.memoryAdapters.set(slug, memoryAdapter);

    return { agent, resolvedModelId: modelOverride };
  } catch (error) {
    if (error instanceof ManagedModelUnavailableError) return null;
    if (error instanceof RuntimeConfigurationConflictError) throw error;
    ctx.logger.debug('Override launch failed for persisted agent', {
      slug,
      modelOverride,
      error,
    });
    return null;
  }
}

async function resolveRuntimeChatAgent({
  ctx,
  slug,
}: {
  ctx: RuntimeContext;
  slug: string;
}) {
  return {
    agent:
      slug === 'station'
        ? ctx.activeAgents.get('default')
        : ctx.activeAgents.get(slug),
    handledModelOverride: false,
  };
}
