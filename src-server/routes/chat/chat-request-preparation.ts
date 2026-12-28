import { resolve } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import type { TurnProvenanceContextInjection } from '@kontourai/station-contracts/turn-provenance-context';
import type { MemoryBrief } from '../../knowledge-store/memory-brief-provider.js';
import { currentNativeMemoryHistory } from '../../runtime/conversation/authorized-turn-correlation.js';
import type { RuntimeContext } from '../../runtime/types.js';
import {
  type AgentPolicyService,
  getAgentPolicyService,
} from '../../services/agents/agent-policy-service.js';
import type { ModelProviderAmbiguousError } from '../../services/connections/model-provider-ambiguous-error.js';
import { stationWorkflowActorKey } from '../../services/evidence/orchestration-workflow-sidecar.js';
import { chatOwnerMayReadProjectMemory } from '../../services/projects/project-memory-audience.js';
import { expandTilde } from '../../utils/paths.js';
import { errorMessage } from '../schemas/schemas.js';
import { injectUserProfileContext } from './chat-context.js';
import {
  approxInjectedTokens,
  boundContextSources,
} from './chat-context-injection.js';

export interface ChatMessage {
  role: string;
  parts?: Array<{
    type: string;
    text?: string;
    url?: string;
    mediaType?: string;
  }>;
}

interface PrepareChatRequestContext {
  ctx: Pick<
    RuntimeContext,
    | 'providerService'
    | 'knowledgeService'
    | 'feedbackService'
    | 'storageAdapter'
    | 'logger'
    | 'activeAgents'
    // archive#2652: read-only, for the first-run `[USER PROFILE]` block.
    // `chat.ts` already passes the full context, and `RuntimeContext.appConfig`
    // is re-assigned on every config reload, so this stays fresh without a
    // per-turn file read.
    | 'appConfig'
  > & {
    /** Set when the Private memory preview is on; see `memoryBriefForNewSession`. */
    memoryBrief?: RuntimeContext['memoryBrief'];
  };
  slug: string;
  /** The incoming request, used only to derive who is asking for the memory brief. */
  request?: Request;
  /** What the memory brief needs to know about the session; see `RuntimeContext.memoryBrief`. */
  memoryBriefSession?: Parameters<
    NonNullable<RuntimeContext['memoryBrief']>
  >[1];
  /** See `RuntimeContext.readByOthers`. */
  readByOthers?: boolean;
  input: string | ChatMessage[];
  options: Record<string, any>;
  projectSlug?: string;
  /** Internal captured invocation only; never populated from public JSON. */
  capturedProject?: ProjectConfig;
  /** Private server-resolved Session location, never request options. */
  capturedWorkspaceRoot?: string;
  /** Test seam; defaults to the shared service. */
  agentPolicyService?: AgentPolicyService;
  /**
   * The Agent's own `execution.modelConnectionId`, read by the route from the
   * spec the runtime agent was built with — never from the request body, so a
   * caller cannot name a connection the Agent is not bound to.
   */
  agentModelConnectionId?: string;
  onAmbiguousSelection?: (error: ModelProviderAmbiguousError) => void;
}

export async function prepareChatRequest(
  context: PrepareChatRequestContext,
): Promise<{
  options: Record<string, any>;
  resolvedProviderConn: ProviderConnectionConfig | null;
  injectContext: string | null;
  ragContext: string | null;
  /**
   * archive#2649: what this preparation actually composed, recorded block by
   * block AS each string is built (one derivation per block — the receipt
   * cannot name context this function did not inject). The stream layer adds
   * its own conversation-feedback block and emits the finished record.
   */
  contextInjection: TurnProvenanceContextInjection;
  /**
   * Reserved until the stream can recheck the brief before delivery. The caller must report how the turn ended:
   * `delivered` once the agent is invoked with it, `abandoned` otherwise.
   */
  memoryBriefDelivery?: MemoryBrief;
}> {
  const options = { ...context.options };
  let resolvedProviderConn: ProviderConnectionConfig | null = null;
  const contextInjection: TurnProvenanceContextInjection = {};
  let memoryBriefDelivery: MemoryBrief | undefined;

  // Resolve provider-managed bindings even for an already-active Station
  // agent. The route passes the resolved connection and model into
  // resolveChatAgentModelOverride(), which rebuilds a temporary agent through
  // the common model factory while retaining the original tools. Skipping this
  // for active agents makes a session override visible in the UI but inert at
  // execution time.
  if (options.providerManagedFallback) {
    try {
      const resolved = await context.ctx.providerService.resolveProvider({
        conversationProviderId:
          typeof options.providerId === 'string'
            ? options.providerId
            : undefined,
        conversationModel:
          typeof options.providerModel === 'string'
            ? options.providerModel
            : typeof options.model === 'string'
              ? options.model
              : undefined,
        projectSlug: context.projectSlug,
        // archive#1288: the station-agent relay (station-agent-adapter.ts's
        // sendTurn) has a model override but no providerId to pair with it —
        // neither ProviderSessionStartInput nor ProviderSendTurnInput carries
        // one. Let a lone model apply against the same default connection
        // the no-override path below would pick, instead of the pairing
        // guard's "must be supplied together" rejection.
        allowModelOnlyFallback: true,
        agentModelConnectionId: context.agentModelConnectionId,
        ...(context.onAmbiguousSelection
          ? { onAmbiguousSelection: context.onAmbiguousSelection }
          : {}),
      });
      if (resolved.model) {
        options.model = resolved.model;
      }
      if (resolved.providerId) {
        options.providerId = resolved.providerId;
      }
      if (resolved.providerId) {
        const connections =
          context.ctx.providerService.listProviderConnections();
        resolvedProviderConn =
          connections.find(
            (connection) => connection.id === resolved.providerId,
          ) ?? null;
      }
    } catch (err: unknown) {
      if (options.providerManagedFallback) {
        throw err;
      }
      context.ctx.logger.warn('Failed to resolve chat provider', {
        projectSlug: context.projectSlug,
        error: errorMessage(err),
      });
    }
  }

  // A Project's rules and documents are its owner's Knowledge: a member has no
  // page for them, so neither has a member's chat. What a member's chat may
  // follow is the brief. A direct caller is the request's own person, whom the
  // route already let in.
  const relayOwner = context.memoryBriefSession?.relayOwner;
  // Others read this turn's answer, so what is private to its owner stays out:
  // their Knowledge here, and below their memory, what their feedback taught,
  // and what they said about themselves.
  const readByOthers = context.readByOthers === true;
  const mayUseKnowledge =
    !!context.projectSlug &&
    !readByOthers &&
    (relayOwner === undefined ||
      chatOwnerMayReadProjectMemory({
        chatOwnerId: relayOwner ?? undefined,
        projectSlug: context.projectSlug,
        readByOthers,
      }));

  let injectContext: string | null = null;
  const retained = currentNativeMemoryHistory();
  const boundedRetainedContext =
    retained?.currentSessionId === context.options.conversationId &&
    retained?.retainedContextKind !== undefined;
  if (context.projectSlug && mayUseKnowledge && !boundedRetainedContext) {
    try {
      injectContext = await context.ctx.knowledgeService.getInjectContext(
        context.projectSlug,
      );
      if (injectContext) {
        contextInjection.projectRules = {
          approxTokens: approxInjectedTokens(injectContext),
        };
      }
    } catch (err: unknown) {
      context.ctx.logger.debug('Inject context retrieval failed', {
        projectSlug: context.projectSlug,
        error: errorMessage(err),
      });
    }
  }

  let ragContext: string | null = null;
  if (context.projectSlug && mayUseKnowledge && !boundedRetainedContext) {
    try {
      const userMessage = extractChatUserText(context.input);
      if (userMessage) {
        const ragDetailed =
          await context.ctx.knowledgeService.getRAGContextDetailed(
            context.projectSlug,
            userMessage,
          );
        if (ragDetailed) {
          ragContext = ragDetailed.context;
          contextInjection.knowledge = {
            chunkCount: ragDetailed.chunkCount,
            ...boundContextSources(ragDetailed.sources),
            approxTokens: approxInjectedTokens(ragDetailed.context),
          };
        }
      }
    } catch (err: unknown) {
      context.ctx.logger.debug('RAG context retrieval failed', {
        projectSlug: context.projectSlug,
        error: errorMessage(err),
      });
    }
  }

  const feedbackGuidelines = readByOthers
    ? null
    : context.ctx.feedbackService.getBehaviorGuidelinesDetailed();
  if (feedbackGuidelines) {
    ragContext = ragContext
      ? `${ragContext}\n\n${feedbackGuidelines.text}`
      : feedbackGuidelines.text;
    contextInjection.guidelines = {
      reinforce: feedbackGuidelines.reinforce,
      avoid: feedbackGuidelines.avoid,
      approxTokens: approxInjectedTokens(feedbackGuidelines.text),
    };
  }

  // Flow Agents workflow-steering (S3): managed agents get the canonical
  // ambient steering for the project workspace's `.flow-agents` state,
  // composed exactly like the feedback guidelines above. Fail-open.
  if (context.projectSlug) {
    try {
      const project =
        context.capturedProject ??
        context.ctx.storageAdapter.getProject(context.projectSlug);
      // EXPAND: this reaches flowAgentsRoot(cwd) -> statSync, and the opt-in
      // check is FAIL-OPEN — a `~/…` path threw, was read as "not opted in", and
      // Flow-Agents steering was silently never injected into any chat context
      // for a tilde-configured project (archive#3155). Nothing surfaced.
      const workspaceCwd =
        context.capturedWorkspaceRoot ??
        (project?.workingDirectory
          ? resolve(expandTilde(project.workingDirectory))
          : undefined);
      if (workspaceCwd) {
        const policyService =
          context.agentPolicyService ??
          getAgentPolicyService(context.ctx.logger);
        const conversationId =
          typeof options.conversationId === 'string' && options.conversationId
            ? options.conversationId
            : undefined;
        const steering = policyService.steeringContext(
          {
            cwd: workspaceCwd,
            ...(conversationId
              ? { actorKey: stationWorkflowActorKey(conversationId) }
              : {}),
          },
          { runtimeKind: 'managed' },
        );
        if (steering) {
          ragContext = ragContext ? `${ragContext}\n\n${steering}` : steering;
          contextInjection.workflowSteering = {
            approxTokens: approxInjectedTokens(steering),
          };
        }
      }
    } catch (err: unknown) {
      context.ctx.logger.debug('Workflow steering context skipped', {
        projectSlug: context.projectSlug,
        error: errorMessage(err),
      });
    }
  }

  // The briefing from the person's private memory goes in once, on a new
  // session's first turn. Fail-open: no memory, no preview or any error means
  // no block, and the turn proceeds as it did before.
  if (
    context.ctx.memoryBrief &&
    !readByOthers &&
    context.request &&
    isFirstTurn(context.input)
  ) {
    try {
      const brief = await context.ctx.memoryBrief(
        context.request,
        context.capturedWorkspaceRoot && context.capturedProject
          ? {
              ...context.memoryBriefSession,
              workspace: {
                projectSlug: context.capturedProject.slug,
                cwd: context.capturedWorkspaceRoot,
              },
            }
          : context.memoryBriefSession,
      );
      if (brief?.text) memoryBriefDelivery = brief;
    } catch (err: unknown) {
      context.ctx.logger.debug('Memory brief skipped', {
        error: errorMessage(err),
      });
    }
  }

  // archive#2652 chapter 2: the first-run "About you" answers, composed like
  // every block above. Returns `ragContext` unchanged when the user skipped
  // the questions — see `injectUserProfileContext` for why no default User Profile
  // is ever substituted, and why this reaches Station's engine only.
  if (!readByOthers)
    ragContext = injectUserProfileContext(
      context.ctx.appConfig?.userProfile,
      ragContext,
    );

  return {
    options,
    resolvedProviderConn,
    injectContext,
    ragContext,
    contextInjection,
    ...(memoryBriefDelivery ? { memoryBriefDelivery } : {}),
  };
}

/**
 * Who a turn's memory brief belongs to, and which conversation it is for.
 * Station's own orchestration relay is trusted to name the session's owner (it
 * records it when the session starts) and its thread. A relayed turn with no
 * recorded owner gets no brief.
 */
export function memoryBriefSessionFor(input: {
  /** The request carried Station's internal token. */
  trustedToken: boolean;
  /** The internal caller marker: `local` for Station's own relay, `remote` for the browser's proxy hop. */
  proxyCaller: string | undefined;
  /** The orchestration thread the relay says it is relaying for. */
  thread: string | undefined;
  userId: unknown;
  conversationId: unknown;
}): { relayOwner: string | null | undefined; conversationId?: string } {
  // Only Station's own orchestration relay names its session: the internal token,
  // a local caller, and the thread it relays for. The UI proxy carries the token
  // too, but marks its caller `remote` and names no thread, so its body is just
  // a body and the brief follows the request's own person.
  const verifiedRelay =
    input.trustedToken && input.proxyCaller === 'local' && !!input.thread;
  const conversationId = verifiedRelay ? input.thread : input.conversationId;
  return {
    relayOwner: verifiedRelay
      ? typeof input.userId === 'string' && input.userId
        ? input.userId
        : null
      : undefined,
    ...(typeof conversationId === 'string' ? { conversationId } : {}),
  };
}

/** A new session's first turn: the input carries no earlier assistant reply. */
function isFirstTurn(input: string | ChatMessage[]): boolean {
  return (
    typeof input === 'string' ||
    !input.some((message) => message.role === 'assistant')
  );
}

export function extractChatUserText(input: string | ChatMessage[]): string {
  if (typeof input === 'string') {
    return input;
  }

  if (!Array.isArray(input)) {
    return '';
  }

  return (
    input
      .find((message) => message.role === 'user')
      ?.parts?.find((part) => part.type === 'text')?.text || ''
  );
}
