import type { AgentDelegationContext } from '@kontourai/station-contracts/agent';
import { FOREGROUND_MESSAGE_INDETERMINATE_CODE } from '@kontourai/station-contracts/orchestration';
import { CLIENT_TURN_INPUT_CONFLICT_CODE } from '@kontourai/station-contracts/provider';
import type { TurnProvenanceContextInjection } from '@kontourai/station-contracts/turn-provenance-context';
import { SpanStatusCode } from '@opentelemetry/api';
import type { Context } from 'hono';
import { stream } from 'hono/streaming';
import { STATION_ENGINE_PROVIDER } from '../../../src-shared/monitoring-keys.js';
import { ConversationNumberInUseError } from '../../adapters/file/memory-adapter-conversations.js';
import type { MemoryBrief } from '../../knowledge-store/memory-brief-provider.js';
import { withMemoryPitfallCheck } from '../../knowledge-store/memory-pitfall.js';
import {
  prepareDurableForegroundHandoff,
  releaseDurableForeground,
} from '../../runtime/agents/durable-agent-lifecycle.js';
import {
  type AuthorizedTurnCorrelation,
  type RelayAdmission,
  runWithAuthorizedTurnCorrelation,
} from '../../runtime/conversation/authorized-turn-correlation.js';
import { STREAM_ABORTED_BY_CLIENT } from '../../runtime/conversation/chat-error-marker.js';
import {
  type NativeExecutionWorkspace,
  runWithNativeExecutionWorkspace,
} from '../../runtime/conversation/native-execution-workspace.js';
import {
  type NativeForegroundRelayCompanion,
  runWithNativeForegroundRelay,
} from '../../runtime/conversation/native-foreground-invocation.js';
import type { NativeMemoryHistoryCompanion } from '../../runtime/conversation/native-memory-history.js';
import * as StreamOrchestrator from '../../runtime/conversation/stream-orchestrator.js';
import { stripOutputDeclarationHandles } from '../../runtime/native-output-declaration.js';
import {
  closeNativeOutputTurnContext,
  type NativeOutputTurnContext,
  runWithNativeOutputTurnContext,
} from '../../runtime/native-output-turn-grant.js';
import {
  type RuntimeConfigurationLease,
  requireCurrentRuntimeConfiguration,
  requireStableRuntimeConfigurationAcross,
  runtimeConfigurationLeaseIsCurrent,
} from '../../runtime/plugins/runtime-configuration-lease.js';
import { InjectableStream } from '../../runtime/streaming/InjectableStream.js';
import { stationRelayInvocationComment } from '../../runtime/streaming/station-relay-invocation.js';
import type { IStreamResult, RuntimeContext } from '../../runtime/types.js';
import {
  assertInheritedDelegationToolBinding,
  assertInheritedDelegationToolPolicy,
  captureInheritedDelegationToolContext,
} from '../../services/orchestration/delegation-tool-policy.js';
import { builtinStationAgentSpec } from '../../services/orchestration/session-agent-resolution.js';
import { chatTurnSubmissionDigest } from '../../services/orchestration/turn-submission-digest.js';
import {
  chatContextInjectionBlocks,
  chatContextInjectionTokens,
  chatTurnDedup,
  tracer,
} from '../../telemetry/metrics.js';
import { errorMessage } from '../schemas/schemas.js';
import { getCachedUser } from '../system/auth.js';
import {
  applyAmbientContextToInput,
  applyCombinedContextToInput,
  injectConversationFeedbackContext,
} from './chat-context.js';
import {
  approxAppliedTokenDelta,
  approxInjectedTokens,
  CHAT_CONTEXT_INJECTION_EVENT,
  totalApproxInjectedTokens,
} from './chat-context-injection.js';
import {
  emitChatAgentStart,
  ensureChatAgentStatsInitialized,
  finalizeChatRequest,
} from './chat-lifecycle.js';
import {
  createChatConversationId,
  createChatTraceId,
  ensureChatConversation,
} from './chat-persistence.js';
import type { ChatMessage } from './chat-request-preparation.js';
import type {
  ChatTurnDedupClaim,
  ChatTurnDedupStore,
} from './chat-turn-dedup.js';

/**
 * #3581: why a keyed `/chat` retry is refused before any stream starts. Both
 * use the foreground "may have started" shape (409, `code`
 * `foreground_message_indeterminate`, `outcome: 'indeterminate'`), which
 * clients already treat as "do not resend".
 */
const CHAT_TURN_REFUSAL_TEXT = {
  indeterminate:
    'This message may already have reached the agent before Station stopped. It was not sent again; open the conversation before retrying.',
  expired:
    'This message was already sent, and its result is no longer kept for replay. It was not sent again; open the conversation before retrying.',
} as const;

type ChatOperationContext = Record<string, unknown> & {
  userId?: string;
  conversationId?: string;
  title?: string;
  traceId?: string;
  abortSignal?: AbortSignal;
  delegation?: AgentDelegationContext;
  /**
   * archive#1207 minted this per-turn idempotency key; archive#1224 (offline
   * slice 2) is the first server code to read it. Rides in via `restOptions`
   * (the chat schema's `.passthrough()`'d `options` bag) — see
   * `chat-turn-dedup.ts` for the dedup this drives.
   */
  clientTurnId?: string;
};

interface StreamPrimaryAgentChatArgs {
  /**
   * The private-memory brief reserved for this turn. The stream reports
   * `delivered` when the agent is invoked with it and `abandoned` whenever the
   * turn ends without reaching the agent (a refusal, a replayed turn, an error).
   */
  memoryBrief?: MemoryBrief;
  c: Context;
  ctx: RuntimeContext;
  slug: string;
  plugin: string;
  input: string | ChatMessage[];
  /**
   * Ambient, model-facing context (timezone, attached files, …) sent
   * out-of-band by the UI (archive#685). Composed into the model input only; the
   * persistence seams below keep receiving the typed `input`.
   */
  ambientContext?: string;
  /** Private, source-admitted instructions from the authenticated native relay only. */
  skillExperienceContext?: string;
  restOptions: Record<string, unknown>;
  fileConversationOwnerId?: string;
  /** Station's own relay for this very Session (`ensureChatConversation`). */
  forSession?: boolean;
  injectContext: string | null;
  ragContext: string | null;
  /**
   * archive#2649: the dispatch-time record `prepareChatRequest` built of the
   * blocks behind `injectContext`/`ragContext`. Optional so callers/tests
   * that predate the receipt stay valid — when ABSENT, no `context-injection`
   * frame is emitted at all (an honest non-claim), never an empty record
   * fabricated for strings this layer cannot itemize.
   */
  contextInjection?: TurnProvenanceContextInjection;
  modelOverride?: string;
  agent: any;
  configurationLease: RuntimeConfigurationLease;
  /** S1 of archive#1302: stamped onto a newly-created file-backed conversation's metadata — see `ensureChatConversation`. */
  projectSlug?: string;
  /** archive#1224 (offline): absent in callers/tests that predate this — dedup is then simply inert (byte-identical to before). */
  dedupStore?: ChatTurnDedupStore;
  submissionDigest?: string;
  /** Exact authorized orchestration coordinate from Station's internal relay only. */
  turnCorrelation?: AuthorizedTurnCorrelation;
  relayTurnId?: string;
  relayAdmission?: RelayAdmission;
  mcpPromptOrigin?: import('@kontourai/station-contracts/mcp-prompts').VerifiedMcpPromptOrigin;
  /**
   * #2589: the orchestration thread this turn relays for (the Station-agent
   * adapter's, validated in chat.ts). Stamped on this turn's tool approvals
   * so their registry notification is known to be on the agent-activity card.
   */
  orchestrationThreadId?: string;
  memoryPitfall?: {
    sessionId: string;
    check: import('../../knowledge-store/memory-pitfall.js').MemoryPitfallCheck;
  };
  /** Private native-output capability from the authenticated internal relay. */
  nativeOutputGrant?: NativeOutputTurnContext;
  nativeForeground?: NativeForegroundRelayCompanion;
  nativeWorkspace?: NativeExecutionWorkspace;
  nativeRuntimeAgent?: unknown;
  nativeMemory?: NativeMemoryHistoryCompanion;
}

export function logDebugChatImages(
  logger: RuntimeContext['logger'],
  input: string | ChatMessage[],
): void {
  if (!Array.isArray(input)) {
    return;
  }
  for (const msg of input) {
    if (!msg.parts) {
      continue;
    }
    for (const part of msg.parts) {
      if (part.type !== 'file') {
        continue;
      }
      const filePart = part as Record<string, unknown>;
      const dataUrl =
        typeof filePart.url === 'string' ? filePart.url : undefined;
      if (!dataUrl) {
        continue;
      }
      logger.info('[DEBUG Image] Received file part', {
        mediaType:
          typeof filePart.mediaType === 'string'
            ? filePart.mediaType
            : undefined,
        urlLength: dataUrl.length,
        urlStart: dataUrl.substring(0, 50),
        urlEnd: dataUrl.substring(dataUrl.length - 50),
      });
    }
  }
}

export function streamPrimaryAgentChat({
  memoryBrief,
  c,
  ctx,
  slug,
  plugin,
  input,
  ambientContext,
  skillExperienceContext,
  restOptions,
  fileConversationOwnerId,
  forSession,
  injectContext,
  ragContext,
  contextInjection,
  modelOverride,
  agent,
  configurationLease,
  dedupStore,
  submissionDigest,
  projectSlug,
  turnCorrelation,
  relayTurnId,
  relayAdmission,
  mcpPromptOrigin,
  orchestrationThreadId,
  memoryPitfall,
  nativeOutputGrant,
  nativeForeground,
  nativeWorkspace,
  nativeRuntimeAgent,
  nativeMemory,
}: StreamPrimaryAgentChatArgs): Response {
  // archive#1224 (offline) — see chat-turn-dedup.ts. #3581: claimed before
  // the response starts, so a turn that may already have reached the agent
  // is refused with a typed status instead of an in-stream error frame.
  const requestedClientTurnId =
    typeof restOptions.clientTurnId === 'string' &&
    restOptions.clientTurnId.length > 0
      ? restOptions.clientTurnId
      : undefined;
  const inputDigest = requestedClientTurnId
    ? (submissionDigest ??
      chatTurnSubmissionDigest({
        slug,
        plugin,
        input,
        ambientContext: ambientContext ?? null,
        modelOverride: modelOverride ?? null,
        projectSlug: projectSlug ?? null,
      }))
    : undefined;
  let initialClaim: ChatTurnDedupClaim | undefined;
  try {
    initialClaim = requestedClientTurnId
      ? dedupStore?.claim(requestedClientTurnId, inputDigest)
      : undefined;
  } catch (error) {
    memoryBrief?.abandoned();
    releaseRelayScopes({
      nativeForeground,
      nativeWorkspace,
      nativeOutputGrant,
    });
    throw error;
  }
  if (initialClaim && !initialClaim.claimed && 'outcome' in initialClaim) {
    if (initialClaim.outcome === 'conflict') {
      memoryBrief?.abandoned();
      releaseRelayScopes({
        nativeForeground,
        nativeWorkspace,
        nativeOutputGrant,
      });
      return c.json(
        {
          success: false,
          code: CLIENT_TURN_INPUT_CONFLICT_CODE,
          error: 'This turn key was already used for different input.',
        },
        409,
      );
    }
    chatTurnDedup.add(1, { outcome: initialClaim.outcome });
    memoryBrief?.abandoned();
    releaseRelayScopes({
      nativeForeground,
      nativeWorkspace,
      nativeOutputGrant,
    });
    return c.json(
      {
        success: false,
        error: CHAT_TURN_REFUSAL_TEXT[initialClaim.outcome],
        code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
        outcome: 'indeterminate',
      },
      409,
    );
  }

  c.header('Content-Type', 'text/event-stream');
  c.header('Cache-Control', 'no-cache');
  c.header('Connection', 'keep-alive');
  c.header('X-Accel-Buffering', 'no');

  const writeStream = async (
    streamWriter: Parameters<Parameters<typeof stream>[1]>[0],
  ) => {
    // archive#1207: started immediately — before any of the pre-stream
    // setup below (conversation creation, `agent.streamText` invocation) —
    // so a slow setup step can't itself be mistaken for a stalled
    // connection by the client's own watchdog, which starts counting the
    // moment the response headers (sent by `stream()` starting this
    // callback) arrive.
    const stopKeepalive = StreamOrchestrator.startSSEKeepalive(streamWriter);
    let conversationId: string | undefined;
    let operationContext: ChatOperationContext = {};
    let completionReason = 'completed';
    let hasOutput = false;
    let accumulatedText = '';
    let reasoningText = '';
    // Undefined until a trace is minted: a turn that fails before then (the
    // dedup claim, conversation setup) genuinely has no trace id, and the
    // emitter omits the key rather than writing one that is not an id.
    let requestTraceId: string | undefined;
    let isNewConversation = false;
    let releaseApprovalRequester = () => {};
    // archive#1224 (offline) — see chat-turn-dedup.ts.
    const clientTurnId = requestedClientTurnId;
    let ownsClientTurnClaim = initialClaim?.claimed === true;
    let agentInvoked = false;
    let streamDrained = false;
    let spanError: Error | undefined;
    const abortController = new AbortController();
    // Explicit Stop reaches the approved tool without waiting for HTTP
    // disconnect. A durable foreground detach keeps its own lifetime.
    const stopRelay = () => abortController.abort('interrupted');
    let dedupShortCircuited = false;
    // Populated only when the outer catch below fires — used to persist a
    // reload-safe failure marker when the turn produced zero output (archive#191
    // R2's persistence-gap fix). Left undefined on every non-error path, so
    // a successful turn never persists a marker.
    let turnFailureText: string | undefined;
    let result: IStreamResult | undefined;
    let memory = null;
    let memoryAdapter: Parameters<
      typeof finalizeChatRequest
    >[0]['memoryAdapter'];
    // archive#1566: hoisted so the `finally` block (where
    // `finalizeChatRequest` runs) can pass the same handle through for the
    // auto-title write. Declared here rather than as a `const` inside the
    // `try` block below because `finally` needs it too.
    let conversationStorage: {
      getConversation(id: string): Promise<any>;
      createConversation(payload: {
        id: string;
        resourceId: string;
        userId: string;
        title?: string;
        metadata?: any;
      }): Promise<any>;
      updateConversation(id: string, updates: any): Promise<any>;
    } | null = null;
    const chatStartMs = Date.now();
    const chatSpan = tracer.startSpan('station.chat', {
      attributes: { 'station.agent': slug },
    });
    const artifacts: Array<{
      type: string;
      name?: string;
      content?: unknown;
    }> = [];

    try {
      const requestedDelegation = captureInheritedDelegationToolContext(
        restOptions.delegation && typeof restOptions.delegation === 'object'
          ? (restOptions.delegation as AgentDelegationContext)
          : undefined,
      );
      // Flush the response headers carrying the key before creating a
      // conversation or invoking an Agent.
      if (clientTurnId) await streamWriter.write(': turn-key\n\n');
      const injectableStream = new InjectableStream();
      // The built-in Station Agent is addressed as `station`, but its runtime
      // entries are keyed `default` (`runtimeAgentKey`), as
      // `resolveRuntimeChatAgent` reads its instance. Its hooks and spec must
      // be looked up the same way: under `station` this turn registered no
      // approval requester, so every Station-engine turn of that Agent (each
      // delegate the Station-agent adapter relays here included) was refused
      // "no approval channel" instead of asking the person.
      const runtimeSlug = slug === 'station' ? 'default' : slug;
      const agentSpec =
        ctx.agentSpecs.get(runtimeSlug) ??
        builtinStationAgentSpec(slug) ??
        undefined;
      const elicitation = StreamOrchestrator.createElicitationCallback(
        agentSpec!,
        ctx.toolNameMapping,
        ctx.approvalRegistry,
        injectableStream,
        ctx.logger,
        () => operationContext.conversationId,
        orchestrationThreadId,
      );

      operationContext = {
        ...restOptions,
        delegation: requestedDelegation,
        elicitation,
      };

      if (!operationContext.userId) {
        operationContext.userId = getCachedUser().alias;
      }

      // archive#1224 (offline): the crux of server-side turn
      // idempotency for the direct /chat path. Must run BEFORE the
      // isNewConversation/createChatConversationId step below — a replayed
      // turn (retry, or a flushed offline-queue turn after a disconnect)
      // may never have learned the conversationId its original attempt was
      // assigned (its `fetch` could have failed locally before that SSE
      // frame arrived), so a duplicate request would otherwise mint a
      // SECOND, unrelated conversation instead of recognizing the original.
      if (clientTurnId) {
        const claim = initialClaim;
        if (claim && !('outcome' in claim)) {
          if (claim.claimed) {
            ownsClientTurnClaim = true;
          } else {
            chatTurnDedup.add(1, {
              outcome: claim.conversationId ? 'hit' : 'hit_inflight',
            });
            const resolvedConversationId =
              claim.conversationId ??
              (await dedupStore!.awaitResolution(
                clientTurnId,
                undefined,
                undefined,
                inputDigest,
              ));
            if (!resolvedConversationId) {
              throw new Error(
                `Turn ${clientTurnId} is already being processed.`,
              );
            }
            dedupShortCircuited = true;
            // Tell the client the conversation its original attempt already
            // landed in, so its normal post-send flow (assign conversationId,
            // fetch messages) reconciles against the real, already-persisted
            // response instead of the agent running a second time.
            const conversationStartedFrame = {
              type: 'conversation-started',
              conversationId: resolvedConversationId,
            };
            const finishFrame = {
              type: 'finish',
              finishReason: 'completed',
            };
            await streamWriter.write(
              `data: ${JSON.stringify(conversationStartedFrame)}\n\n`,
            );
            await streamWriter.write(
              `data: ${JSON.stringify(finishFrame)}\n\n`,
            );
            await streamWriter.write('data: [DONE]\n\n');
            return;
          }
        }
      }

      isNewConversation = !operationContext.conversationId;
      if (isNewConversation && operationContext.userId) {
        operationContext.conversationId = createChatConversationId(
          operationContext.userId,
        );
      }

      const agentHooks = ctx.agentHooksMap.get(runtimeSlug);
      if (agentHooks && operationContext.conversationId) {
        releaseApprovalRequester = agentHooks.registerApprovalRequester(
          operationContext.conversationId,
          async (tool, guardianReason) => {
            const result = await elicitation(
              {
                type: 'tool-approval',
                toolName: tool.toolName,
                toolDescription: tool.toolDescription || '',
                toolArgs: tool.toolArgs,
              },
              guardianReason,
            );
            return !!result;
          },
        );
      }

      conversationId = operationContext.conversationId;

      const abortFromClient = prepareDurableForegroundHandoff({
        agent,
        conversationId: () => conversationId,
        invocationId: () =>
          turnCorrelation?.turnId ?? clientTurnId ?? requestTraceId,
        writer: streamWriter,
        signal: c.req.raw.signal,
        abort: () => {
          ctx.logger.debug('Client disconnected, aborting operation', {
            conversationId,
          });
          abortController.abort('Client disconnected');
        },
      });
      if (c.req.raw.signal.aborted) abortFromClient();
      else
        c.req.raw.signal.addEventListener('abort', abortFromClient, {
          once: true,
        });

      operationContext.abortSignal = abortController.signal;
      streamWriter.onAbort(abortFromClient);
      ctx.logger.debug('Abort signal configured', { conversationId });

      memory = agent.getMemory();
      const newFileOwnerId = isNewConversation
        ? fileConversationOwnerId
        : undefined;
      const storageSlug =
        newFileOwnerId && slug === 'station' ? 'default' : slug;
      memoryAdapter = ctx.memoryAdapters.get(storageSlug);
      // archive#914: one conversation store, not a choice between two. This used to
      // pick the agent's own memory for file-backed agents and Station's
      // adapter for runtime ones — which were different objects, so the title
      // written here was invisible to the frame below that read the other one.
      conversationStorage = memoryAdapter ?? memory;
      assertInheritedDelegationToolPolicy(requestedDelegation);
      await ensureChatConversation({
        conversationStorage,
        conversationId: operationContext.conversationId,
        // Also under a number the caller chose: a new chat is the caller's own.
        userId:
          (memoryAdapter && fileConversationOwnerId) || operationContext.userId,
        forSession,
        slug: memoryAdapter ? storageSlug : slug,
        input,
        title: operationContext.title,
        projectSlug,
        metadata: requestedDelegation
          ? { delegation: requestedDelegation }
          : undefined,
      }).catch((error: unknown) => {
        // Somebody else's chat keeps nothing of this turn, its failure included.
        if (error instanceof ConversationNumberInUseError) {
          memoryAdapter = undefined;
          conversationStorage = null;
        }
        throw error;
      });
      const persistedConversation =
        conversationStorage && operationContext.conversationId
          ? await conversationStorage.getConversation(
              operationContext.conversationId,
            )
          : null;
      const persistedDelegation = persistedConversation?.metadata?.delegation;
      assertInheritedDelegationToolPolicy(persistedDelegation);
      if (persistedConversation)
        assertInheritedDelegationToolBinding(
          requestedDelegation,
          persistedDelegation,
        );
      if (persistedDelegation && typeof persistedDelegation === 'object') {
        operationContext.delegation =
          persistedDelegation as AgentDelegationContext;
      }

      const traceId = createChatTraceId(operationContext.conversationId!);
      operationContext.traceId = traceId;
      // Bind the finally-block's copy HERE, not after the stream is built
      // (archive#3115). Everything between this line and the stream can
      // throw — a model auth failure, a client disconnect — and the catch
      // below swallows it, so `finalizeChatRequest` still emits the
      // agent-complete span. Assigned late, that span carried the initial
      // `''`, which insights counts as no trace at all: the failed turns of
      // a named agent were recorded as zero conversations.
      requestTraceId = traceId;

      const feedbackInjection = injectConversationFeedbackContext(
        ctx.feedbackService.getRatings(),
        operationContext.conversationId,
        ragContext,
      );
      // Re-read outside the synchronous invocation guard. The final owner and
      // preview check runs inside it, before composing any private text.
      const approvedBrief =
        memoryBrief && (await memoryBrief.recheck()) ? memoryBrief : undefined;
      let contextInjectionRecord: TurnProvenanceContextInjection | undefined;
      const prepareModelInput = () => {
        const currentBrief = approvedBrief?.isCurrent() ? approvedBrief : null;
        const privateText = currentBrief?.text;
        const effectiveRagContext =
          [feedbackInjection.ragContext, privateText]
            .filter(Boolean)
            .join('\n\n') || null;
        // archive#2649: the blocks this dispatch COMPOSED. Composition is not
        // yet a claim — the receipt below is built only from what the
        // composers report actually reaching the model input.
        const composedContext: TurnProvenanceContextInjection | undefined =
          contextInjection
            ? {
                ...contextInjection,
                ...(currentBrief && privateText
                  ? {
                      memoryBrief: {
                        entries: currentBrief.entries,
                        approxTokens: approxInjectedTokens(privateText),
                      },
                    }
                  : {}),
                ...(feedbackInjection.feedback
                  ? { conversationFeedback: feedbackInjection.feedback }
                  : {}),
              }
            : undefined;

        // Model-facing choke point (archive#685): ambient, skill, project and
        // retrieval context join the model input only. #3112: the agent is
        // handed the authored `input` — the framework persists and titles from
        // what it is handed — and applies this composition where the model
        // reads the turn.
        const composeModelInput = (authored: string | ChatMessage[]) => {
          const ambientApplication = applyAmbientContextToInput(
            authored,
            ambientContext,
          );
          const skillInput = skillExperienceContext
            ? typeof ambientApplication.input === 'string'
              ? `${skillExperienceContext}\n\n${ambientApplication.input}`
              : [
                  {
                    role: 'user' as const,
                    parts: [
                      { type: 'text' as const, text: skillExperienceContext },
                    ],
                  },
                  ...ambientApplication.input,
                ]
            : ambientApplication.input;
          const combinedApplication = applyCombinedContextToInput(
            skillInput,
            injectContext,
            effectiveRagContext,
          );
          return { ambientApplication, combinedApplication };
        };
        const { ambientApplication, combinedApplication } =
          composeModelInput(input);
        const streamOptions = {
          ...operationContext,
          composeModelInput: (authored: string | ChatMessage[]) =>
            composeModelInput(authored).combinedApplication.input,
        };

        // archive#2649 (review fix): the composers are the AUTHORITY for this
        // receipt, not the composition above. Both drop their whole block when
        // the user message is array-shaped with no text part — an uncaptioned
        // attachment — and recording intent there would state that the model
        // read project rules and guidelines it never received. When the
        // combined block did not land, its blocks are omitted; what remains is
        // an honest empty record ("no Station-composed context reached the
        // model"), which is exactly what the card renders.
        contextInjectionRecord = composedContext
          ? {
              ...(combinedApplication.applied ? composedContext : {}),
              ...(ambientApplication.applied
                ? {
                    ambient: {
                      approxTokens: approxAppliedTokenDelta(
                        input,
                        ambientApplication.input,
                      ),
                    },
                  }
                : {}),
            }
          : undefined;
        if (composedContext && !combinedApplication.applied) {
          // The drop itself is a product defect (archive#2743), not a
          // provenance one: the receipt now tells the truth about it, and this
          // line is what makes the silent discard observable.
          ctx.logger.debug(
            'Composed chat context was not applied to the input',
            {
              conversationId: operationContext.conversationId,
              blocks: Object.keys(composedContext),
            },
          );
        }

        return {
          streamOptions,
          briefApplied: Boolean(privateText && combinedApplication.applied),
        };
      };
      requireCurrentRuntimeConfiguration(ctx, configurationLease);
      const invokeAgent = () => {
        if (abortController.signal.aborted) {
          completionReason = 'aborted';
          throw new Error('Stream aborted by client');
        }
        const { streamOptions, briefApplied } = prepareModelInput();
        // The durable marker precedes the physical call inside the final
        // foreground guard; a guard refusal has invoked nothing.
        if (clientTurnId && ownsClientTurnClaim)
          dedupStore?.beginInvocation(clientTurnId);
        agentInvoked = true;
        if (briefApplied) memoryBrief?.delivered();
        else memoryBrief?.abandoned();
        const pending = agent.streamText(input as string, streamOptions);
        if (relayAdmission) {
          relayAdmission.invoked = true;
          relayAdmission.signal.addEventListener('abort', stopRelay, {
            once: true,
          });
        }
        return pending;
      };
      const invokedResult: IStreamResult = nativeForeground
        ? await nativeForeground.invoke(
            {
              get spec() {
                return ctx.agentSpecs.get(slug);
              },
              isCurrent: () =>
                runtimeConfigurationLeaseIsCurrent(ctx, configurationLease) &&
                (ctx.isRuntimeAgentCurrent?.(slug, nativeRuntimeAgent) ??
                  ctx.activeAgents.get(slug) === nativeRuntimeAgent),
            },
            invokeAgent,
          )
        : await invokeAgent();
      // archive#3179: these three handles exist only so a rejection on them
      // is not left unhandled — nothing awaits what `.catch()` returns. The
      // old body re-rejected (`abortController.signal.aborted ? undefined :
      // Promise.reject(err)`) whenever the abort was not STATION's own,
      // which put the rejection straight back into the void it was being
      // rescued from. A policy denial aborts `@voltagent/core`'s internal
      // controller and never Station's, so every denial produced three
      // unhandled rejections (observed: `text`, `usage`, and `finishReason`
      // all reject with the denial), logged by `crash-handlers.ts` at error
      // with no conversation to attribute them to.
      //
      // Nothing is swallowed that is not already reported: a transport or
      // model failure throws out of the `for await` below into the outer
      // catch, which logs at error and writes an SSE error frame; a denial
      // now arrives as a real tool-result plus a `tool-denied` finish. This
      // records the duplicate WITH the turn's identity instead, once —
      // all three reject together on the same underlying failure.
      let auxiliaryRejectionRecorded = false;
      const recordAuxiliaryRejection = (err: unknown) => {
        if (abortController.signal.aborted) return;
        if (auxiliaryRejectionRecorded) return;
        auxiliaryRejectionRecorded = true;
        ctx.logger.warn('Agent result promise rejected outside the stream', {
          agentId: slug,
          conversationId: operationContext.conversationId,
          error: err,
        });
      };
      invokedResult.text?.catch(recordAuxiliaryRejection);
      invokedResult.usage?.catch(recordAuxiliaryRejection);
      invokedResult.finishReason?.catch(recordAuxiliaryRejection);

      const saveCancellationMessage = async () => {
        await StreamOrchestrator.saveCancellationMessage(
          agent,
          operationContext,
        );
      };

      // A resolved invocation counts even if Stop won the race to adopt its
      // stream. The relay requires this evidence before any terminal frame.
      const writeRelayInvocation = (turnId: string) =>
        streamWriter.write(`${stationRelayInvocationComment(turnId)}\n\n`);
      const writeAbortedFinish = () =>
        streamWriter.write(
          `data: ${JSON.stringify({ type: 'finish', finishReason: 'aborted' })}\n\n`,
        );
      if (abortController.signal.aborted) {
        // A model can resolve after Stop. Close without pulling output or
        // handing its usage to finalization. The invocation claim stays held.
        completionReason = 'aborted';
        try {
          await invokedResult.fullStream[Symbol.asyncIterator]().return?.();
        } catch (error) {
          // Cleanup failure cannot change the outcome of a stopped turn.
          ctx.logger.warn('Could not close stopped agent stream', {
            agentId: slug,
            conversationId,
            error,
          });
        }
        if (relayTurnId) await writeRelayInvocation(relayTurnId);
        await writeAbortedFinish();
        await StreamOrchestrator.writeSSEDone(streamWriter);
        await saveCancellationMessage();
        return;
      }
      result = invokedResult;
      if (relayTurnId) await writeRelayInvocation(relayTurnId);
      requireCurrentRuntimeConfiguration(ctx, configurationLease);
      ctx.agentStatus.set(slug, 'running');

      emitChatAgentStart({
        ctx,
        slug,
        conversationId: operationContext.conversationId || '',
        userId: operationContext.userId || '',
        traceId,
        input,
        model: (agent.model as { modelId?: string } | undefined)?.modelId,
      });
      await ensureChatAgentStatsInitialized({ ctx, slug });

      ctx.logger.info('Agent stream started', {
        conversationId: operationContext.conversationId,
        isNewConversation,
      });

      if (isNewConversation && operationContext.conversationId) {
        const conversation = conversationStorage
          ? await conversationStorage.getConversation(
              operationContext.conversationId,
            )
          : null;
        await streamWriter.write(
          `data: ${JSON.stringify({
            type: 'conversation-started',
            conversationId: operationContext.conversationId,
            title: conversation?.title || 'New Conversation',
          })}\n\n`,
        );
      }

      // archive#2649: the per-turn context receipt, emitted AFTER
      // `agent.streamText` accepted the composed input (so it records a
      // dispatch that actually happened — the dedup short-circuit above
      // returns before ever reaching here) and before any model output.
      // The station-agent adapter relays this frame onto the turn's
      // terminal event metadata for the provenance envelope.
      if (contextInjectionRecord) {
        await streamWriter.write(
          `data: ${JSON.stringify({
            type: CHAT_CONTEXT_INJECTION_EVENT,
            contextInjection: contextInjectionRecord,
          })}\n\n`,
        );
        for (const block of Object.keys(contextInjectionRecord)) {
          chatContextInjectionBlocks.add(1, { agent: slug, block });
        }
        chatContextInjectionTokens.record(
          totalApproxInjectedTokens(contextInjectionRecord),
          { agent: slug },
        );
      }

      completionReason = 'completed';
      hasOutput = false;
      accumulatedText = '';
      reasoningText = '';

      // Read the model BEFORE the pipeline is built: the tool events emitted
      // inside it carry the engine and model (archive#3074), and this is the only
      // construction path, so a value resolved afterwards never reaches them.
      const configuredModelId = (
        agent.model as { modelId?: string } | undefined
      )?.modelId;
      const pipeline = StreamOrchestrator.createStreamingPipeline(
        abortController.signal,
        ctx.monitoringEvents,
        {
          slug,
          conversationId: operationContext.conversationId,
          userId: operationContext.userId,
          traceId,
          plugin,
          // This IS the Station engine; the external engines report their own
          // provider through the orchestration bridge.
          provider: STATION_ENGINE_PROVIDER,
          model: configuredModelId,
        },
        ctx.monitoringEmitter,
      );

      const agentTools = ctx.agentTools.get(slug) || [];
      const agentModel = agent.model as
        | {
            modelId?: string;
            settings?: { maxTokens?: number; temperature?: number };
          }
        | undefined;
      ctx.logger.debug('Stream starting', {
        conversationId,
        model: agentModel?.modelId,
        toolCount: agentTools.length,
        toolNames: agentTools.map((tool) => tool.name).slice(0, 5),
        maxTokens: agentModel?.settings?.maxTokens,
        temperature: agentModel?.settings?.temperature,
      });

      const wrappedStream = stripOutputDeclarationHandles(
        injectableStream.wrap(invokedResult.fullStream),
      );
      try {
        for await (const chunk of pipeline.run(wrappedStream)) {
          requireCurrentRuntimeConfiguration(ctx, configurationLease);
          // A model error after output has started arrives as an error PART,
          // not a throw. Fail the turn through the same catch as a thrown
          // error: the outward frame, the reload-safe marker, and a turn the
          // dedup store never records as a success.
          const errorPartCause = StreamOrchestrator.streamErrorPartCause(chunk);
          if (errorPartCause !== undefined) throw errorPartCause;
          await StreamOrchestrator.writeSSEChunk(streamWriter, chunk);
        }
      } catch (error) {
        // A model can end quietly, throw on abort, or yield one more chunk
        // that the pipeline rejects. Finalize the partial output in each case.
        if (
          !abortController.signal.aborted ||
          !(error instanceof Error) ||
          (error.name !== 'AbortError' &&
            error.message !== STREAM_ABORTED_BY_CLIENT)
        )
          throw error;
      }

      const results = await pipeline.finalize();
      // #6294: a stream this route aborted (its caller went away, or a
      // Station drain or restart cut the model off) still ends with [DONE],
      // so say how it ended first. A relaying engine otherwise reads the
      // partial reply as a completed turn.
      if (abortController.signal.aborted) await writeAbortedFinish();
      await requireStableRuntimeConfigurationAcross(
        ctx,
        configurationLease,
        () => StreamOrchestrator.writeSSEDone(streamWriter),
      );

      if (results.completion) {
        hasOutput = results.completion.hasOutput;
        completionReason = results.completion.completionReason;
        accumulatedText = results.completion.accumulatedText;
      }

      if (abortController.signal.aborted) {
        completionReason = 'aborted';
        if (!hasOutput) {
          await saveCancellationMessage();
        }
      } else {
        streamDrained = true;
      }
    } catch (error: unknown) {
      const canceled =
        completionReason === 'aborted' ||
        (abortController.signal.aborted &&
          error instanceof Error &&
          error.name === 'AbortError');
      if (!canceled) {
        spanError =
          error instanceof Error ? error : new Error(errorMessage(error));
      }
      const agentModelForError = agent.model as
        | { modelId?: string }
        | undefined;
      ctx.logger.error('Stream error occurred', {
        agentId: slug,
        modelName: agentModelForError?.modelId,
        conversationId,
        agentName: slug,
        error,
      });
      // Persisted and served as the reload-safe failure marker
      // (`chat-lifecycle.ts`), so never the provider's own text.
      turnFailureText = StreamOrchestrator.outwardTurnFailureText(error);
      await StreamOrchestrator.writeSSEError(streamWriter, error);
      await StreamOrchestrator.writeSSEDone(streamWriter);
    } finally {
      relayAdmission?.signal.removeEventListener('abort', stopRelay);
      const settle = async () => {
        stopKeepalive();
        // A turn that ended without invoking the agent (a replayed turn, a refusal, an
        // error) did not deliver its brief; a delivered one is unaffected.
        if (!agentInvoked) memoryBrief?.abandoned();
        releaseDurableForeground(streamWriter, releaseApprovalRequester);
        // archive#1224 (offline): the dedup short-circuit above
        // already wrote its own terminal SSE frames and `return`ed — none of
        // this turn's own bookkeeping (stats, cost, and critically
        // `persistUserTurnIfMissing`, which would otherwise see the empty
        // `accumulatedText` this short-circuit leaves behind and persist a
        // SECOND copy of the user's message) applies to it, since nothing
        // here executed a turn at all.
        if (!dedupShortCircuited) {
          if (clientTurnId && ownsClientTurnClaim) {
            if (agentInvoked && streamDrained && conversationId) {
              try {
                dedupStore?.resolve(clientTurnId, conversationId);
              } catch (error) {
                dedupStore?.retain(clientTurnId);
                ctx.logger.error(
                  'Chat turn resolution failed after invocation',
                  {
                    clientTurnId,
                    error,
                  },
                );
              }
            } else if (agentInvoked) {
              dedupStore?.retain(clientTurnId);
            } else {
              dedupStore?.release(clientTurnId);
            }
          }
          await finalizeChatRequest({
            ctx,
            slug,
            plugin,
            input,
            operationContext: {
              userId: operationContext.userId,
              conversationId: operationContext.conversationId,
              traceId: requestTraceId,
            },
            completionReason,
            accumulatedText,
            reasoningText,
            artifacts,
            result,
            modelOverride,
            memoryAdapter,
            conversationStorage,
            conversationId,
            isNewConversation,
            chatStartMs,
            chatSpan,
            turnFailureText,
          });
        }
      };
      await settle()
        .catch((error: unknown) => {
          spanError ??=
            error instanceof Error ? error : new Error(errorMessage(error));
          throw error;
        })
        .finally(() => {
          if (spanError) {
            chatSpan.setStatus({
              code: SpanStatusCode.ERROR,
              message: spanError.message,
            });
            chatSpan.recordException(spanError);
          } else if (completionReason === 'error') {
            chatSpan.setStatus({ code: SpanStatusCode.ERROR });
          } else if (
            agentInvoked &&
            streamDrained &&
            completionReason !== 'aborted'
          ) {
            chatSpan.setStatus({ code: SpanStatusCode.OK });
          }
          chatSpan.end();
        });
    }
  };

  return stream(c, (streamWriter) => {
    const write = async () => {
      try {
        const run = () => writeStream(streamWriter);
        return await (memoryPitfall
          ? withMemoryPitfallCheck(
              memoryPitfall.sessionId,
              memoryPitfall.check,
              run,
            )
          : run());
      } finally {
        releaseDurableForeground(streamWriter, () =>
          releaseForegroundScopes(nativeForeground, nativeWorkspace),
        );
      }
    };
    const withForeground = () =>
      nativeForeground
        ? runWithNativeForegroundRelay(nativeForeground, write)
        : write();
    const withWorkspace = () =>
      nativeWorkspace
        ? runWithNativeExecutionWorkspace(nativeWorkspace, withForeground)
        : withForeground();
    const correlated = () =>
      turnCorrelation
        ? runWithAuthorizedTurnCorrelation(
            turnCorrelation,
            withWorkspace,
            nativeMemory,
            undefined,
            mcpPromptOrigin,
          )
        : withWorkspace();
    return nativeOutputGrant
      ? runWithNativeOutputTurnContext(nativeOutputGrant, async () => {
          try {
            return await correlated();
          } finally {
            // Completion ends issuance only. A bound native scope drains until
            // the orchestration event-store commits its terminal event.
            releaseDurableForeground(streamWriter, () =>
              closeNativeOutputTurnContext(nativeOutputGrant),
            );
          }
        })
      : correlated();
  });
}

function releaseForegroundScopes(
  nativeForeground: NativeForegroundRelayCompanion | undefined,
  nativeWorkspace: NativeExecutionWorkspace | undefined,
): void {
  nativeForeground?.refuse();
  try {
    nativeForeground?.close();
  } finally {
    nativeWorkspace?.close();
  }
}

/** The release a streamed turn performs when it ends, for a refused one. */
function releaseRelayScopes(scopes: {
  nativeForeground?: NativeForegroundRelayCompanion;
  nativeWorkspace?: NativeExecutionWorkspace;
  nativeOutputGrant?: NativeOutputTurnContext;
}): void {
  try {
    releaseForegroundScopes(scopes.nativeForeground, scopes.nativeWorkspace);
  } finally {
    if (scopes.nativeOutputGrant)
      closeNativeOutputTurnContext(scopes.nativeOutputGrant);
  }
}
