/**
 * VoltAgent adapter — confines all @voltagent/* and @ai-sdk/* imports to this file.
 *
 * Implements IAgentFramework so the runtime and routes only depend on the
 * framework-agnostic interfaces in runtime/types.ts.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { currentAgentTurn } from '@kontourai/agent-runtime';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { ConversationPromptTokenBreakdown } from '@kontourai/station-contracts/conversation-context-boundary';
import type {
  MCPConnection,
  MCPLocalConnectionCustody,
} from '@kontourai/station-shared/mcp';
import {
  Agent,
  type AgentHooks,
  createHooks,
  createTool,
  Memory,
  type Tool,
  ToolDeniedError,
} from '@voltagent/core';
import {
  jsonSchema,
  type LanguageModelUsage,
  type PrepareStepFunction,
  type UIMessage,
  wrapLanguageModel,
} from 'ai';
import type { FileMemoryAdapter } from '../../adapters/file/memory-adapter.js';
import { createPromptOnlyMemoryView } from '../../adapters/file/memory-adapter-prompt-view.js';
import { resolveMaxSteps } from '../../constants.js';
import type { ConfigLoader } from '../../domain/config-loader.js';
import type { ConversationMemoryStorage } from '../../domain/conversation-memory-storage.js';
import { gateStationAgentRuns } from '../../security/managed-engine-limits.js';
import {
  publicAgentIdFromRuntimeKey,
  runtimeAgentKey,
} from '../../services/agents/runtime-agent-identity.js';
import type { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import type { MCPToolProvenanceGeneration } from '../../services/orchestration/mcp-tool-provenance.js';
import type { IntegrationSecretResolver } from '../../services/secrets/secret-binding-administration.js';
import { stationDenial } from '../agents/denial-message.js';
import {
  bindDurableAgent,
  durableAgentDefinition,
} from '../agents/durable-agent-invocation.js';
import { durableAgentMemory } from '../agents/durable-agent-memory.js';
import {
  durableAgentHooks,
  durableToolReplay,
  executeDurableTool,
  rememberDurableToolReplay,
} from '../agents/durable-agent-tools.js';
import type { StationTemplatePrompt } from '../agents/runtime-template-variables.js';
import {
  currentUnattendedPrincipal,
  currentUnattendedRunId,
} from '../agents/unattended-principal-context.js';
import { currentAuthorizedTurnCorrelation } from '../conversation/authorized-turn-correlation.js';
import { createConfiguredDispatchModel } from '../conversation/dispatch-model-policy.js';
import { createInboxStepPreparation } from '../conversation/inbox-model-step.js';
import { getMessageTextContent } from '../conversation/usage-stats.js';
import * as MCPManager from '../mcp/mcp-manager.js';
import {
  createNativeOutputDeclarationTool,
  invalidNativeOutputDeclarationInput,
  NATIVE_OUTPUT_DECLARATION_TOOL,
  parseNativeOutputDeclarationInput,
  publicNativeOutputDeclarationResult,
} from '../native-output-declaration.js';
import { runWithCurrentNativeOutputCall } from '../native-output-turn-grant.js';
import { resolveManagedModelBinding } from '../plugins/runtime-provider-resolution.js';
import { addAgentTools } from '../tools/agent-tool-view.js';
import {
  copyLoadedMCPToolProvenance,
  getLoadedMCPToolProvenance,
} from '../tools/mcp-tool-names.js';
import {
  copyBuiltinVendedToolIdentity,
  getBuiltinVendedToolIdentity,
} from '../tools/vended-tool-compat.js';
import type {
  AgentCreationConfig,
  IAgent,
  IAgentHooks,
  IGenerateResult,
  IMemory,
  InvocationContext,
  IStreamChunk,
  IStreamResult,
  ITool,
  ModelInputComposer,
  ModelInputMessage,
  ToolCallContext,
  ToolCallDenial,
} from '../types.js';
import {
  GENERIC_TOOL_FAILURE_MESSAGE,
  TOOL_DENIED_FINISH_REASON,
} from '../types.js';
import { conformAgentHooks } from './conduit-framework-adapter.js';
import {
  createVoltAgentManagedModel,
  durableModelBinding,
  durableStationLanguageModel,
} from './framework-model-factory.js';
import {
  inheritDirectModelIdentity,
  modelConnectionBinding,
  modelGenerationIdentity,
  observeDirectModelIdentity,
} from './model-generation-identity.js';
import {
  canonicalStationAgentTools,
  estimateStationAgentPrompt,
  foldFinishedToolWork,
  reportedStationAgentCacheUsage,
} from './station-agent-prompt.js';
import {
  extractToolPurpose,
  rememberToolPurpose,
  toolSchemaWithPurpose,
} from './tool-purpose.js';
import { toVoltAgentStorage } from './voltagent-storage.js';

// ── Result bundle from agent creation ──────────────────

export interface AgentBundle {
  agent: IAgent;
  tools: ITool[];
  memoryAdapter: FileMemoryAdapter;
  fixedTokens: { systemPromptTokens: number; mcpServerTokens: number };
}

// ── Extended creation options (runtime passes these in) ─

export interface CreateAgentOptions {
  processedPrompt: string | (() => string);
  templatePrompt?: StationTemplatePrompt;
  memoryAdapter: FileMemoryAdapter;
  configLoader: ConfigLoader;
  mcpConfigs: Map<string, MCPConnection>;
  mcpCustody: MCPLocalConnectionCustody;
  mcpConnectionStatus: Map<string, { connected: boolean; error?: string }>;
  integrationMetadata: Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  >;
  toolNameMapping: Map<
    string,
    {
      original: string;
      normalized: string;
      server: string | null;
      tool: string;
    }
  >;
  toolNameReverseMapping: Map<string, string>;
  mcpToolProvenanceGeneration?: MCPToolProvenanceGeneration;
  approvalRegistry: ApprovalRegistry;
  agentFixedTokens: Map<
    string,
    { systemPromptTokens: number; mcpServerTokens: number }
  >;
  memoryAdapters: Map<string, FileMemoryAdapter>;
  logger: any;
  /** Actually-bound Station listener port used in OAuth redirect registration. */
  serverPort: number;
  guardTools?: (tools: ITool[]) => ITool[];
  runtimeOwnedStation?: boolean;
  /** Runtime-composed only; never exposed through ToolDef/configuration. */
  integrationSecretResolver?: IntegrationSecretResolver;
}

// ── IAgent wrapper around VoltAgent Agent ──────────────

/**
 * VoltAgent resolves ordinary thrown tool errors as tool-result output containing
 * error details and own properties of the thrown value. Lift the
 * failure onto the stream chunk and omit that raw output before SSE or projection.
 * Station-composed denials retain their safe reason; other failures use fixed text.
 *
 * Genuine SDK denials abort before yielding a result. appendObservedToolDenials
 * handles that separate path (archive#3179). The installed-package tripwire and
 * chat-primary-stream.denial tests cover the SDK shape and whole outward frame.
 */
export function normalizeVoltAgentToolErrors(
  source: AsyncIterable<IStreamChunk>,
): AsyncIterable<IStreamChunk> {
  return (async function* () {
    for await (const chunk of source) {
      const output = (chunk as { output?: unknown })?.output as
        | {
            error?: unknown;
            policyDenied?: unknown;
            stationComposedReason?: unknown;
            message?: unknown;
          }
        | undefined;
      if (chunk?.type === 'tool-result' && output?.error === true) {
        // Reviewed suggestion to also require `output.name === 'ToolDeniedError'`
        // as forgery-proofing was tried and REVERTED: it would never match.
        // `__name(this, 'ToolDeniedError')` in the class's `static {}` block is
        // esbuild preserving the CONSTRUCTOR's name; instances get `.name` from
        // `ClientHTTPError`'s constructor, which assigns `this.name = name` from
        // its FIRST argument — and `ToolDeniedError` passes `toolName` there.
        // An instance therefore reports the tool's name. Verified empirically:
        // `new ToolDeniedError({toolName:'t',...}).name === 't'`. Adding that
        // clause would have routed every policy denial to the generic message.
        //
        // archive#3171: by the time `output` reaches this function,
        // `.policyDenied` is no longer a bare convention — the `onToolError`
        // hook above already strips it from anything that was not a genuine
        // `ToolDeniedError` instance, before `buildToolErrorResult` ever
        // copies it onto `output`. So this check trusts CONSTRUCTED
        // evidence, not a self-reported flag; it does not need to re-verify
        // authenticity itself.
        //
        // archive#3210: the two markers decide two DIFFERENT things and are
        // read independently. `stationComposedReason` says the text was
        // composed by `denial-message.ts` (Station prose, sanitized tool
        // name, any foreign fragment bounded/quoted/attributed) and is the
        // only thing that licenses carrying it verbatim; `policyDenied` says
        // the policy evaluator produced the denial and drives archive#3091's badge.
        // A denial marked policy-denied but NOT composed here is still
        // badged and still redacted — fail-closed on authorship.
        const badge =
          output.policyDenied === true ? { policyDenied: true } : {};
        const { output: _rawOutput, ...outward } = chunk;
        if (
          output.stationComposedReason === true &&
          typeof output.message === 'string'
        ) {
          yield { ...outward, error: output.message, ...badge };
          continue;
        }
        yield { ...outward, error: GENERIC_TOOL_FAILURE_MESSAGE, ...badge };
        continue;
      }
      yield chunk;
    }
  })();
}

/**
 * archive#3179: the per-operation channel a REAL observed tool denial
 * travels on, from the lifecycle hook that saw it to the stream that
 * caused it.
 *
 * `normalizeVoltAgentToolErrors` above translates a tool-result chunk that
 * `@voltagent/core` actually emitted. For a DENIAL it never gets one:
 * `handleToolError` awaits `hooks.onToolEnd` and then calls
 * `oc.abortController.abort(errorValue)` for a `ToolDeniedError`, which
 * tears the operation down before `buildToolErrorResult`'s return value can
 * reach `fullStream`. Reproduced end to end through the real package: the
 * `/chat` SSE response for a denied tool carried `conversation-started`,
 * `start`, `[DONE]` — no `tool-call`, no `tool-result`, no `finish`, no
 * `error` — while the turn was reported as `completed`.
 *
 * The hook call that precedes the abort is therefore the only place a
 * denial is observable, and it observes the genuine error object, not a
 * reconstruction. A symbol key keeps this off `Object.keys(oc.context)`,
 * which `@voltagent/core` serializes onto its root span.
 */
const TOOL_DENIAL_OBSERVATIONS = Symbol.for(
  'station.voltagent.tool-denial-observations',
);

/** One denial, exactly as the lifecycle hook observed it. */
export interface ObservedToolDenial {
  toolName: string;
  toolCallId: string;
  /**
   * The real `ToolDeniedError`'s own message.
   *
   * archive#3210: whether this reaches the user verbatim is decided by
   * `stationComposedReason`, NOT by `policyDenied`. `policyDenied` derives
   * from one thing only — the denial was produced by the pre-tool policy
   * evaluator — which answers "which code produced this?", not "who wrote
   * this text?". Two evaluator sites embed genuinely foreign prose (the
   * approval guardian's LLM-authored verdict, and the config-protection
   * policy's external hook output), so the two questions came apart:
   * `denial-message.ts` is what bounds and attributes that prose, and its
   * marker is what licenses carrying the result.
   */
  reason: string;
  /** True only when the thrown error carried archive#3091's own-property marker. */
  policyDenied: boolean;
  /**
   * True only when the thrown error carried archive#3210's authorship
   * marker — i.e. `denial-message.ts` composed `reason`.
   */
  stationComposedReason: boolean;
}

/**
 * Recognize a genuine denial in what `onToolEnd` was handed.
 *
 * The hook receives `@voltagent/core`'s `VoltAgentError` wrapper, whose
 * `originalError` is the exact object `onToolStart` threw. Both positions
 * are accepted, but an `instanceof ToolDeniedError` check is required:
 * a duck-typed shape test would let an ORDINARY tool failure — whose
 * message may be remote-controlled (archive#3113) — mint a denial and carry
 * its text. Same single-copy assumption `@voltagent/core`'s own
 * `isToolDeniedError` makes.
 */
function observedToolDenial(
  error: unknown,
  toolName: string,
  toolCallId: string,
): ObservedToolDenial | undefined {
  const original = (error as { originalError?: unknown } | undefined)
    ?.originalError;
  const denied = [error, original].find(
    (
      candidate,
    ): candidate is ToolDeniedError & {
      policyDenied?: true;
      stationComposedReason?: true;
    } => candidate instanceof ToolDeniedError,
  );
  if (!denied) return undefined;
  return {
    toolName,
    toolCallId,
    reason: denied.message,
    policyDenied: denied.policyDenied === true,
    stationComposedReason: denied.stationComposedReason === true,
  };
}

/**
 * The operation `context` map handed to `Agent.streamText` for one call,
 * carrying this call's denial sink. `@voltagent/core` uses a supplied `Map`
 * by identity and merges the agent's own context into it, so a copy (rather
 * than the caller's own map) keeps that merge out of the caller's object.
 *
 * Exported for the archive#3211 gap-3 test: the caller's own entries must
 * survive the copy. `operationContext` is `{ ...restOptions, elicitation }`
 * and `restOptions` comes from the chat schema's `.passthrough()`'d
 * client-supplied `options`, so a client CAN put `options.context` on the
 * wire — dropping the copy would silently discard it, and nothing else in
 * the tree reads it back to notice.
 */
export function contextWithToolDenialObservations(
  callerContext: unknown,
  sink: ObservedToolDenial[],
): Map<string | symbol, unknown> {
  const context = new Map<string | symbol, unknown>();
  if (callerContext instanceof Map) {
    for (const [key, value] of callerContext) context.set(key, value);
  } else if (callerContext && typeof callerContext === 'object') {
    for (const [key, value] of Object.entries(callerContext)) {
      context.set(key, value);
    }
  }
  context.set(TOOL_DENIAL_OBSERVATIONS, sink);
  return context;
}

/**
 * archive#3179: after the engine's own stream has ended, emit what the
 * engine could not — one tool-result per denial it observed but aborted
 * before reporting, and a `finish` naming the denial as the reason the turn
 * stopped.
 *
 * Nothing here is synthesized from a gap in the stream: `observed` is
 * appended to only by `onToolEnd`, only from a real `ToolDeniedError`
 * instance. A denial whose tool-call the engine DID resolve is skipped, so
 * a future `@voltagent/core` that stops aborting cannot produce two
 * results for one call. The redaction rule matches
 * `normalizeVoltAgentToolErrors` and the Strands adapter exactly — the real
 * reason rides only with archive#3210's `stationComposedReason` authorship
 * marker, everything else gets the one shared generic message, and the
 * `policyDenied` badge marker is carried independently of both.
 *
 * What is identical across engines is that REDACTION RULE, and the denial
 * text it selects. The frame is not: this adapter spreads `...chunk` (see
 * `normalizeVoltAgentToolErrors`) while `mapStrandsStreamEvent` builds a
 * fresh chunk, so on the `/chat` SSE path VoltAgent additionally ships the
 * raw `output` and Strands does not — the Strands suite asserts the canary is
 * absent from the whole stringified chunk, and no VoltAgent test makes that
 * assertion because it would fail. Tracked as archive#3263.
 */
export function appendObservedToolDenials(
  source: AsyncIterable<IStreamChunk>,
  observed: ObservedToolDenial[],
): AsyncIterable<IStreamChunk> {
  return (async function* () {
    const resolvedToolCallIds = new Set<string>();
    let engineReportedFinish = false;
    for await (const chunk of source) {
      if (chunk?.type === 'tool-result' && chunk.toolCallId) {
        resolvedToolCallIds.add(String(chunk.toolCallId));
      }
      if (chunk?.type === 'finish') engineReportedFinish = true;
      yield chunk;
    }
    let emittedDenial = false;
    for (const denial of observed) {
      if (resolvedToolCallIds.has(denial.toolCallId)) continue;
      emittedDenial = true;
      yield {
        type: 'tool-result',
        toolCallId: denial.toolCallId,
        toolName: denial.toolName,
        error: denial.stationComposedReason
          ? denial.reason
          : GENERIC_TOOL_FAILURE_MESSAGE,
        ...(denial.policyDenied ? { policyDenied: true } : {}),
      };
    }
    if (emittedDenial && !engineReportedFinish) {
      yield { type: 'finish', finishReason: TOOL_DENIED_FINISH_REASON };
    }
  })();
}

async function* bindVoltAgentToolPurposes(
  source: AsyncIterable<IStreamChunk>,
  purposeEnabledToolNames: ReadonlySet<string>,
): AsyncGenerator<IStreamChunk> {
  for await (const chunk of source) {
    if (
      chunk.type === 'tool-call' &&
      typeof chunk.toolCallId === 'string' &&
      typeof chunk.toolName === 'string' &&
      purposeEnabledToolNames.has(chunk.toolName)
    ) {
      const purposeful = extractToolPurpose(chunk.input);
      rememberToolPurpose(chunk.toolCallId, purposeful.purpose);
      yield { ...chunk, input: purposeful.input };
      continue;
    }
    yield chunk;
  }
}

/**
 * #3112: VoltAgent's model-only seam for one turn's context. `prepareMessages`
 * appends the authored input after memory history as the newest message(s)
 * — a string as one user text message, an array as its own messages, ids
 * kept — and passes the result here before the model call. Only that tail
 * is composed; the copy VoltAgent saved to memory stays the authored turn.
 *
 * The tail is matched exactly: the string's one user text part, or every
 * input message by its (required) id and role. Anything else fails the turn
 * rather than sending it to the model without its context.
 */
export function composeInputAtModelSeam(
  input: string | ModelInputMessage[],
  compose: ModelInputComposer,
): (args: { messages: UIMessage[] }) => Promise<{ messages: UIMessage[] }> {
  const unexpected = () =>
    new Error('The prepared model input does not end with the authored turn.');
  return async ({ messages }) => {
    if (typeof input === 'string') {
      const last = messages.at(-1);
      const part = last?.parts[0];
      if (
        last?.role !== 'user' ||
        last.parts.length !== 1 ||
        part?.type !== 'text' ||
        part.text !== input
      )
        throw unexpected();
      const composed = compose(input);
      if (typeof composed !== 'string') throw unexpected();
      return {
        messages: [
          ...messages.slice(0, -1),
          { ...last, parts: [{ ...part, text: composed }] },
        ],
      };
    }
    const ids = input.map((message) => message.id);
    if (
      input.length === 0 ||
      ids.some((id) => typeof id !== 'string' || id === '') ||
      new Set(ids).size !== ids.length
    )
      throw unexpected();
    const tail = messages.slice(-input.length);
    if (
      tail.length !== input.length ||
      tail.some(
        (message, index) =>
          message.id !== ids[index] || message.role !== input[index]!.role,
      )
    )
      throw unexpected();
    const composed = compose(tail as ModelInputMessage[]);
    if (!Array.isArray(composed)) throw unexpected();
    return {
      messages: [
        ...messages.slice(0, -input.length),
        // A composed context message is new; the model input still needs ids.
        ...composed.map(
          (message) =>
            ({ ...message, id: message.id ?? randomUUID() }) as UIMessage,
        ),
      ],
    };
  };
}

type PrepareMessagesHook = NonNullable<AgentHooks['onPrepareMessages']>;

/**
 * #3112: VoltAgent runs one `onPrepareMessages` per call — a per-call hook
 * replaces the caller's and the agent's own. The composition runs first, on
 * the tail VoltAgent itself appended (the only place it can be matched
 * exactly); the hook it would otherwise have replaced then runs on the
 * composed messages, which is what that hook saw before #3112, when the
 * composed input was the input.
 */
function chainAfterComposition(
  composition: (args: { messages: UIMessage[] }) => Promise<{
    messages: UIMessage[];
  }>,
  replaced: PrepareMessagesHook | undefined,
): PrepareMessagesHook {
  return async (args) => {
    const composed = await composition(args);
    if (!replaced) return composed;
    const result = await replaced({ ...args, messages: composed.messages });
    return { messages: result?.messages ?? composed.messages };
  };
}

/**
 * #323: VoltAgent (2.10) keeps constructor `temperature`/`maxOutputTokens`
 * as per-call defaults but discards constructor `topP`; `topP` reaches the
 * model only as a per-call option. Station registers the bare Agent (the
 * wrapper's `raw`) as the live chat agent, so the default is bound onto the
 * Agent instance itself rather than onto `VoltAgentWrapper`. A caller's own
 * per-call `topP` still wins.
 */
function bindDefaultTopP(agent: Agent, topP: number | undefined): void {
  if (topP === undefined) return;
  const withTopP = (options: unknown) => {
    const callOptions =
      typeof options === 'object' && options !== null ? options : {};
    return 'topP' in callOptions && callOptions.topP !== undefined
      ? callOptions
      : { ...callOptions, topP };
  };
  for (const method of [
    'generateText',
    'streamText',
    'generateObject',
    'streamObject',
  ] as const) {
    const original = agent[method];
    Object.defineProperty(agent, method, {
      configurable: true,
      writable: true,
      value: (input: unknown, options?: unknown, ...rest: unknown[]) =>
        Reflect.apply(original, agent, [input, withTopP(options), ...rest]),
    });
  }
}

interface StationAgentPromptPolicy {
  foldTools(): boolean;
  inspect(): boolean;
}

const streamingTemplate = new AsyncLocalStorage<StationTemplatePrompt>();

const stepPromptTokens = new WeakMap<
  object,
  ConversationPromptTokenBreakdown
>();

/** Live chat registers the raw Agent; model-only composition must survive that boundary. */
function bindModelInputComposition(
  agent: Agent,
  policy?: StationAgentPromptPolicy,
  templatePrompt?: StationTemplatePrompt,
): void {
  const streamText = agent.streamText;
  Object.defineProperty(agent, 'streamText', {
    configurable: true,
    writable: true,
    value(
      input: string | ModelInputMessage[],
      options?: {
        composeModelInput?: ModelInputComposer;
        userId?: string;
        conversationId?: string;
        prepareStep?: PrepareStepFunction;
        hooks?: AgentHooks;
        [key: string]: unknown;
      },
    ) {
      const { composeModelInput, ...invokeOptions } = options ?? {};
      const inspect = Boolean(
        currentAuthorizedTurnCorrelation() && policy?.inspect(),
      );
      const fold = policy?.foldTools() === true;
      let turnContextTokens = 0;
      let promptTokens: ConversationPromptTokenBreakdown | undefined;
      const inputLength = (value: string | ModelInputMessage[]) =>
        typeof value === 'string'
          ? value.length
          : value.reduce(
              (sum, message) => sum + getMessageTextContent(message).length,
              0,
            );
      const compose: ModelInputComposer | undefined =
        composeModelInput || templatePrompt?.turnContext
          ? (original) => {
              const composed = composeModelInput?.(original) ?? original;
              const context = templatePrompt?.turnContext?.();
              const modelInput = !context
                ? composed
                : typeof composed === 'string'
                  ? `${context}\n\n${composed}`
                  : [
                      {
                        role: 'user' as const,
                        parts: [{ type: 'text' as const, text: context }],
                      },
                      ...composed,
                    ];
              if (inspect) {
                turnContextTokens = Math.ceil(
                  Math.max(0, inputLength(modelInput) - inputLength(original)) /
                    4,
                );
              }
              return modelInput;
            }
          : undefined;
      const prepare = createInboxStepPreparation(
        invokeOptions.prepareStep ?? agent.prepareStep,
        {
          memory: agent.getMemory(),
          userId: invokeOptions.userId,
          conversationId: invokeOptions.conversationId,
        },
      );
      const prepareStep: PrepareStepFunction = async (step) => {
        const prepared = await prepare(step);
        const model = prepared?.model ?? step.model;
        if (
          !inspect ||
          typeof model === 'string' ||
          model.specificationVersion !== 'v3'
        )
          return prepared;
        promptTokens = undefined;
        return {
          ...prepared,
          model: wrapLanguageModel({
            model,
            middleware: {
              specificationVersion: 'v3',
              transformParams: async ({ params }) => {
                promptTokens = estimateStationAgentPrompt(
                  params,
                  turnContextTokens,
                );
                return params;
              },
            },
          }),
        };
      };
      // The tail is matched by id, so an authored message gets one
      // before VoltAgent sees (and stores) it.
      const authored: string | ModelInputMessage[] =
        compose && Array.isArray(input)
          ? input.map((message) =>
              message.id ? message : { ...message, id: randomUUID() },
            )
          : input;
      const invoke = () =>
        Reflect.apply(streamText, agent, [
          authored,
          {
            ...invokeOptions,
            prepareStep,
            hooks: {
              ...invokeOptions.hooks,
              ...(inspect &&
                ({
                  onStepFinish: async (args) => {
                    if (promptTokens)
                      stepPromptTokens.set(args.context, promptTokens);
                    await invokeOptions.hooks?.onStepFinish?.(args);
                  },
                } satisfies AgentHooks)),
              ...((compose || fold) && {
                onPrepareMessages: chainAfterComposition(
                  async ({ messages }) => {
                    const history = fold
                      ? foldFinishedToolWork(messages)
                      : messages;
                    return compose
                      ? composeInputAtModelSeam(
                          authored,
                          compose,
                        )({ messages: history })
                      : { messages: history };
                  },
                  invokeOptions.hooks?.onPrepareMessages ??
                    agent.hooks?.onPrepareMessages,
                ),
              }),
            } satisfies AgentHooks,
          },
        ]);
      return templatePrompt
        ? streamingTemplate.run(templatePrompt, invoke)
        : invoke();
    },
  });
}

class VoltAgentWrapper implements IAgent {
  constructor(
    private inner: Agent,
    private purposeEnabledToolNames: ReadonlySet<string> = new Set(),
    readonly instructions?: string | (() => string),
    private readonly toolView?: (tools: ITool[]) => IAgent,
    promptPolicy?: StationAgentPromptPolicy,
    templatePrompt?: StationTemplatePrompt,
  ) {
    bindModelInputComposition(inner, promptPolicy, templatePrompt);
  }

  withAdditionalTools(tools: ITool[]): IAgent {
    if (!this.toolView) throw new Error('Agent tool views are unavailable.');
    return this.toolView(tools);
  }

  get id() {
    return this.inner.name;
  }
  get name() {
    return this.inner.name;
  }
  get model() {
    return this.inner.model;
  }

  /** VoltAgent compat — server-core routes call these on registered agents */
  getFullState() {
    return (this.inner as any).getFullState();
  }
  getTools() {
    return (this.inner as any).getTools?.() ?? [];
  }
  isTelemetryConfigured() {
    return (this.inner as any).isTelemetryConfigured?.() ?? false;
  }
  getToolsForApi() {
    return (this.inner as any).getToolsForApi?.() ?? this.getTools();
  }

  async generateVisualAnswer(
    prompt: string,
    frames: string[],
    {
      signal,
      ...options
    }: { conversationId: string; userId: string; signal: AbortSignal },
  ): Promise<IGenerateResult> {
    const message: UIMessage = {
      id: randomUUID(),
      role: 'user',
      parts: [
        ...frames.map((url) => ({
          type: 'file' as const,
          mediaType: 'image/jpeg',
          url,
        })),
        { type: 'text', text: prompt },
      ],
    };
    const result = await this.inner.generateText([message], {
      ...options,
      abortSignal: signal,
    });
    return {
      text: result.text,
      steps: result.steps,
      usage: result.usage && {
        promptTokens: result.usage.inputTokens,
        completionTokens: result.usage.outputTokens,
        totalTokens: result.usage.totalTokens,
      },
    };
  }

  async generateText(prompt: string, options?: any): Promise<IGenerateResult> {
    const { signal, ...invokeOptions } = options ?? {};
    const result = await this.inner.generateText(prompt, {
      ...invokeOptions,
      ...(signal ? { abortSignal: signal } : {}),
    });
    return result as unknown as IGenerateResult;
  }

  async streamText(input: string, options?: any): Promise<IStreamResult> {
    if (currentAgentTurn())
      for (const tool of this.inner.getTools()) assertDurableVoltExecutor(tool);
    // archive#3179: one sink per call, reachable from the lifecycle hooks
    // (which are per-AGENT and shared by concurrent turns) only through
    // this call's own operation context.
    const observedDenials: ObservedToolDenial[] = [];
    const result = await this.inner.streamText(input, {
      ...options,
      context: contextWithToolDenialObservations(
        options?.context,
        observedDenials,
      ),
    });
    return {
      fullStream: appendObservedToolDenials(
        normalizeVoltAgentToolErrors(
          bindVoltAgentToolPurposes(
            result.fullStream as AsyncIterable<IStreamChunk>,
            this.purposeEnabledToolNames,
          ),
        ),
        observedDenials,
      ),
      text: Promise.resolve(result.text),
      usage: Promise.resolve(result.usage as any),
      finishReason: Promise.resolve(result.finishReason as any),
    };
  }

  async generateObject(
    prompt: string,
    options?: any,
  ): Promise<IGenerateResult> {
    const { structuredOutputSchema, signal, ...invokeOptions } = options ?? {};
    if (!structuredOutputSchema)
      throw new Error(
        'Structured object generation requires structuredOutputSchema.',
      );
    return this.inner.generateObject(prompt, structuredOutputSchema, {
      ...invokeOptions,
      ...(signal ? { abortSignal: signal } : {}),
    });
  }

  getMemory(): IMemory | null {
    const mem = this.inner.getMemory();
    return mem as unknown as IMemory | null;
  }

  /** Access the underlying VoltAgent Agent (for framework-specific operations) */
  get raw(): Agent {
    return Object.assign(this.inner, {
      withAdditionalTools: (tools: ITool[]) => this.withAdditionalTools(tools),
    });
  }
}

// ── IAgentFramework implementation ─────────────────────

const nativeVoltExecuteWrappers = new WeakMap<
  object,
  { original: unknown; wrapped: unknown }
>();
const purposeEnabledVoltTools = new WeakSet<object>();
const durableVoltExecutors = new WeakSet<object>();
function assertDurableVoltExecutor(tool: {
  name: string;
  execute?: unknown;
}): void {
  if (
    currentAgentTurn() &&
    typeof tool.execute === 'function' &&
    !durableVoltExecutors.has(tool.execute)
  )
    throw new ToolDeniedError({
      toolName: tool.name,
      message:
        'Crash-durable Station Agent cannot safely run this tool. Disable the preview to use it.',
      code: 'TOOL_FORBIDDEN',
      httpStatus: 403,
    });
}

/**
 * VoltAgent-specific framework adapter.
 *
 * Does NOT formally implement IAgentFramework because VoltAgent needs
 * extra options (MCP maps, etc.) that are framework-specific. The runtime
 * wraps calls to this class and satisfies the interface contract.
 */
/**
 * Normalize a loaded tool into a real VoltAgent `Tool` before it reaches the
 * `Agent`. VoltAgent only forwards tools to the model when they register as
 * base tools — and `ToolManager` requires `tool.type === 'user-defined'`
 * (set only on `Tool` instances) AND calls `Tool` methods like `isClientSide()`
 * during request prep. Tools that already are VoltAgent/MCP tools (they carry a
 * `type`) pass through untouched; Station's hand-rolled builtin tools are plain
 * objects with a raw JSON-schema `parameters`, so they get wrapped via
 * `createTool` with the schema marked through AI SDK's `jsonSchema()` (VoltAgent
 * hands `parameters` straight to the model as `inputSchema`, which must be a
 * zod/`jsonSchema()` schema, not a bare object). Without this, builtin tools
 * (e.g. `render_component`) were silently dropped from the model request.
 */
export function toVoltAgentTool(tool: ITool): Tool<any> {
  rememberDurableToolReplay(tool, tool.replay ?? 'unsafe');
  const t = tool as ITool & { type?: string };
  if (t.type === 'user-defined' || t.type === 'provider') {
    // Provider/MCP tools are already real VoltAgent Tools and must retain
    // their instance identity and metadata. Their actual execute seam still
    // crosses Station, however, so decorate that seam in place rather than
    // returning an unobserved native callback.
    const original = t.execute;
    if (typeof original === 'function') {
      const existing = nativeVoltExecuteWrappers.get(t);
      if (!existing || existing.wrapped !== original) {
        const wrapped = async (
          input: unknown,
          options: { toolContext?: { callId?: unknown } },
        ) => {
          return executeDurableTool(
            {
              name: t.name,
              id: options?.toolContext?.callId,
              args: input,
              replay: t.replay,
            },
            async () => {
              if (t.name === NATIVE_OUTPUT_DECLARATION_TOOL) {
                const declarationInput =
                  parseNativeOutputDeclarationInput(input);
                if (!declarationInput)
                  return invalidNativeOutputDeclarationInput();
                const result = await runWithCurrentNativeOutputCall(
                  options?.toolContext?.callId,
                  () => Reflect.apply(original, t, [declarationInput, options]),
                );
                return publicNativeOutputDeclarationResult(
                  declarationInput,
                  result,
                );
              }
              const result = await runWithCurrentNativeOutputCall(
                options?.toolContext?.callId,
                () => Reflect.apply(original, t, [input, options]),
              );
              return result;
            },
          );
        };
        try {
          Object.defineProperty(t, 'execute', {
            ...Object.getOwnPropertyDescriptor(t, 'execute'),
            value: wrapped,
          });
          nativeVoltExecuteWrappers.set(t, { original, wrapped });
          durableVoltExecutors.add(wrapped);
        } catch {
          // Ordinary calls retain immutable tools. Durable entry rejects an
          // executor that cannot be wrapped; no alternate id grants a port.
        }
      }
    }
    return tool as unknown as Tool<any>;
  }
  // `createTool`'s *type* requires a zod schema, but the runtime `Tool`
  // constructor stores `parameters` verbatim and AI SDK accepts a `jsonSchema()`
  // schema as `inputSchema` — so cast past the zod-only signature.
  const sourceParameters = (tool.parameters as Record<string, unknown>) ?? {
    type: 'object',
    properties: {},
  };
  const purposeParameters =
    tool.name === NATIVE_OUTPUT_DECLARATION_TOOL
      ? sourceParameters
      : toolSchemaWithPurpose(sourceParameters);
  const purposeEnabled = purposeParameters !== sourceParameters;
  const parameters = jsonSchema(purposeParameters as any) as never;
  const execute =
    typeof tool.execute === 'function'
      ? async (
          input: unknown,
          options: { toolContext?: { callId?: unknown } },
        ) => {
          return executeDurableTool(
            {
              name: tool.name,
              id: options?.toolContext?.callId,
              args: purposeEnabled ? extractToolPurpose(input).input : input,
              replay: tool.replay,
            },
            async () => {
              // VoltAgent's execute options are the sole trusted source here.
              // No argument, MCP, or SSE fallback may mint native provenance.
              if (tool.name === NATIVE_OUTPUT_DECLARATION_TOOL) {
                const declarationInput =
                  parseNativeOutputDeclarationInput(input);
                if (!declarationInput)
                  return invalidNativeOutputDeclarationInput();
                const result = await runWithCurrentNativeOutputCall(
                  options?.toolContext?.callId,
                  () => tool.execute!(declarationInput, options),
                );
                return publicNativeOutputDeclarationResult(
                  declarationInput,
                  result,
                );
              }
              const purposeful = purposeEnabled
                ? extractToolPurpose(input)
                : { input };
              const result = await runWithCurrentNativeOutputCall(
                options?.toolContext?.callId,
                () => tool.execute!(purposeful.input, options),
              );
              return result;
            },
          );
        }
      : undefined;
  const adapted = copyLoadedMCPToolProvenance(
    tool,
    createTool({
      id: tool.id,
      name: tool.name,
      description: tool.description ?? '',
      parameters,
      ...(execute ? { execute: execute as never } : {}),
    }) as unknown as Tool<any>,
  );
  if (typeof adapted.execute === 'function' && execute)
    durableVoltExecutors.add(adapted.execute);
  rememberDurableToolReplay(adapted, tool.replay ?? 'unsafe');
  copyBuiltinVendedToolIdentity(tool, adapted);
  if (purposeEnabled) purposeEnabledVoltTools.add(adapted);
  return adapted;
}

type PendingVoltAgentToolCall = {
  tool: ToolCallContext;
  invocation: InvocationContext;
};

function voltAgentInvocationContext(
  slug: string,
  context: {
    conversationId?: string;
    userId?: string;
    traceId?: string;
    delegation?: InvocationContext['delegation'];
  },
  options?: Record<string, unknown>,
): InvocationContext {
  const correlation = currentAuthorizedTurnCorrelation();
  const exactSession =
    correlation && correlation.sessionId === context.conversationId
      ? correlation
      : undefined;
  return {
    agentSlug: slug,
    conversationId: context.conversationId,
    ...(exactSession
      ? {
          sessionId: exactSession.sessionId,
          turnId: exactSession.turnId,
          principalId: exactSession.accountId,
        }
      : {}),
    userId: context.userId,
    traceId: currentUnattendedRunId() ?? context.traceId,
    delegation: (options?.delegation ??
      context.delegation) as InvocationContext['delegation'],
    unattendedPrincipal: currentUnattendedPrincipal(),
  };
}

/**
 * Adapt Station's framework-neutral hooks to VoltAgent's real lifecycle.
 * Tool arguments are available only at start, while the result/error is
 * available only at end, so retain the start record by VoltAgent call id until
 * the matching completion arrives.
 */
export function createVoltAgentLifecycleHooks(
  slug: string,
  sharedHooks?: IAgentHooks,
): AgentHooks {
  const pendingToolCalls = new WeakMap<
    object,
    Map<string, PendingVoltAgentToolCall>
  >();

  return createHooks({
    onStepFinish: async ({ context, step, agent }) => {
      const actualModel = agent.model;
      const usage:
        | (LanguageModelUsage & {
            promptTokens?: number;
            completionTokens?: number;
          })
        | undefined = step?.usage;
      const inputTokens = usage?.inputTokens ?? usage?.promptTokens;
      const outputTokens = usage?.outputTokens ?? usage?.completionTokens;
      const modelId = step?.response?.modelId;
      if (
        typeof modelId !== 'string' ||
        !modelId ||
        typeof inputTokens !== 'number' ||
        !Number.isSafeInteger(inputTokens) ||
        inputTokens < 0 ||
        typeof outputTokens !== 'number' ||
        !Number.isSafeInteger(outputTokens) ||
        outputTokens < 0
      )
        return;
      const invocation = voltAgentInvocationContext(
        slug,
        context as typeof context & { traceId?: string },
      );
      await sharedHooks?.afterModelGeneration?.({
        ...modelGenerationIdentity(actualModel, invocation, step?.response),
        invocation,
        modelId,
        source: 'voltagent-step',
        inputTokenAccounting: 'total',
        inputTokens,
        outputTokens,
        ...reportedStationAgentCacheUsage(usage),
        promptTokenBreakdown: stepPromptTokens.get(context),
      });
    },
    onToolStart: async ({ tool, context, args, options }) => {
      assertDurableVoltExecutor(tool);
      const currentCount =
        (context.context.get('toolCallCount') as number) || 0;
      context.context.set('toolCallCount', currentCount + 1);
      const toolCallId = options?.toolContext?.callId || '';
      const purposeful = purposeEnabledVoltTools.has(tool)
        ? extractToolPurpose(args)
        : { input: args, purpose: undefined };
      const toolCall: ToolCallContext = {
        toolName: tool.name,
        ...(currentAgentTurn() ? { replay: durableToolReplay(tool) } : {}),
        toolCallId,
        toolArgs: purposeful.input,
        purpose: purposeful.purpose,
        ...(getBuiltinVendedToolIdentity(tool)
          ? {
              builtin: Object.freeze({
                integrationId: getBuiltinVendedToolIdentity(tool)!,
              }),
            }
          : {}),
        ...(getLoadedMCPToolProvenance(tool)
          ? {
              mcp: Object.freeze({
                provenance: getLoadedMCPToolProvenance(tool)!,
                trustedArguments: args,
              }),
            }
          : {}),
      };
      rememberToolPurpose(toolCallId, purposeful.purpose);
      const invocation = voltAgentInvocationContext(
        slug,
        context as typeof context & { traceId?: string },
        options,
      );
      // archive#1834: hook-absent (no beforeToolCall wired at all) keeps the
      // legacy allow path; an INVOKED hook allows only on literal `true` —
      // `undefined`, `false`, or any other value denies. A `ToolCallDenial`
      // carries the real reason — surface it instead of the old hardcoded
      // delegated-child wording, which mislabelled every other denial.
      if (sharedHooks?.beforeToolCall) {
        const approved = await sharedHooks.beforeToolCall(toolCall, invocation);
        if (approved !== true) {
          const denial: ToolCallDenial =
            typeof approved === 'object' && approved !== null && approved.reason
              ? (approved as ToolCallDenial)
              : stationDenial({
                  toolName: tool.name,
                  predicate: "was denied by Station's tool gate.",
                });
          const deniedError: ToolDeniedError & {
            policyDenied?: true;
            stationComposedReason?: true;
          } = new ToolDeniedError({
            toolName: tool.name,
            message: denial.reason,
            code: 'TOOL_FORBIDDEN',
            httpStatus: 403,
          });
          // archive#3091: own-property set BEFORE throwing — VoltAgent's
          // internal error handling copies every own-enumerable property of
          // a thrown error into the tool's resolved output (see
          // `normalizeVoltAgentToolErrors` above), which is how this
          // marker survives to become the UI's policy-denied badge.
          if (denial.policyDenied) deniedError.policyDenied = true;
          // archive#3210: the authorship marker rides the same own-property
          // channel, and is what decides verbatim vs. redacted downstream.
          if (denial.stationComposedReason) {
            deniedError.stationComposedReason = true;
          }
          throw deniedError;
        }
      }
      if (sharedHooks?.afterToolCall) {
        const invocationToolCalls =
          pendingToolCalls.get(context) ??
          new Map<string, PendingVoltAgentToolCall>();
        invocationToolCalls.set(toolCallId, {
          tool: toolCall,
          invocation,
        });
        pendingToolCalls.set(context, invocationToolCalls);
      }
    },
    // archive#3171: `output.policyDenied` on the flattened tool-result (see
    // `normalizeVoltAgentToolErrors` above) was a bare own-enumerable
    // property copied verbatim by the installed package's own
    // `buildToolErrorResult` — indistinguishable, at that point, from any
    // thrown value that merely sets the same property. `onToolError` runs
    // BEFORE that flattening, with the real thrown value's prototype chain
    // still intact (`originalError`), so `instanceof ToolDeniedError` is a
    // check the throwing party cannot satisfy by setting a property; it
    // requires actually constructing the real class (only done above, in
    // `onToolStart`, gated by pre-tool-policy.ts's `deny()`). For anything
    // that ISN'T a genuine `ToolDeniedError`, strip `.policyDenied` off the
    // error object in place — `originalError` is the exact object
    // `buildToolErrorResult` copies properties from immediately after this
    // hook returns, so this guarantees a forged marker never reaches the
    // flattened output. Verified empirically (voltagent-adapter.test.ts): a
    // hand-forged plain `Error` with `.policyDenied = true` set directly by
    // a tool's own `execute()` arrives here with `instanceof
    // ToolDeniedError === false` and gets scrubbed before flattening; a
    // genuine denial (constructed above) reports `true` and is left alone.
    //
    // Reviewed alternative — requiring `output.code === 'TOOL_FORBIDDEN'` on
    // the ALREADY-FLATTENED output instead — was considered and rejected:
    // `code` is set on `ToolDeniedError` the exact same way `policyDenied`
    // is (a plain instance property), so `buildToolErrorResult` copies it
    // just as unconditionally. A forged `{code:'TOOL_FORBIDDEN'}` on a plain
    // thrown object would pass that check exactly as trivially as a forged
    // `{policyDenied:true}` — it is not a stronger discriminator, just a
    // differently-named convention. Only a check against the ORIGINAL
    // error's prototype, before it is flattened into a plain object, is
    // actually unforgeable by property assignment.
    onToolError: async ({ originalError }) => {
      if (!(originalError instanceof ToolDeniedError)) {
        try {
          delete (originalError as { policyDenied?: unknown }).policyDenied;
        } catch {
          // `delete` throws in strict mode on a non-configurable property, and
          // a deliberately hostile tool can freeze its own error. Swallowing
          // is safe on the axis that matters: this branch has already
          // established the error is NOT a genuine ToolDeniedError, so the
          // marker is untrusted either way. Letting the TypeError escape would
          // reject the hook and convert a tool error into a turn-level
          // failure — a worse outcome than a marker we already distrust.
        }
      }
      return undefined;
    },
    onToolEnd: async ({ tool, context, output, error, options }) => {
      const toolCallId = options?.toolContext?.callId || '';
      // archive#3179: recorded BEFORE the `afterToolCall` short-circuit
      // below — a denial must stay observable whether or not the caller
      // wired that hook, and this is the last moment it is observable at
      // all: `@voltagent/core` aborts the operation immediately after this
      // call returns. `toolArgs` is genuinely lost on this path (the
      // `pendingToolCalls` record below is stored only AFTER `onToolStart`
      // returns, and a denial throws out of it), so the derived chunk
      // carries identity and outcome only — the arguments the user sees
      // come from the engine's own `tool-call` chunk, never from here.
      const denial = observedToolDenial(error, tool.name, toolCallId);
      if (denial) {
        const sink = context.context.get(TOOL_DENIAL_OBSERVATIONS);
        if (Array.isArray(sink)) sink.push(denial);
      }
      if (!sharedHooks?.afterToolCall) return;
      const invocationToolCalls = pendingToolCalls.get(context);
      const pending = invocationToolCalls?.get(toolCallId);
      invocationToolCalls?.delete(toolCallId);
      if (invocationToolCalls?.size === 0) {
        pendingToolCalls.delete(context);
      }
      sharedHooks.afterToolCall(
        pending?.tool ?? {
          toolName: tool.name,
          toolCallId,
          toolArgs: undefined,
        },
        {
          output,
          error,
          ...(pending?.tool.mcp
            ? { mcp: Object.freeze({ trustedContent: output }) }
            : {}),
        },
        pending?.invocation ??
          voltAgentInvocationContext(
            slug,
            context as typeof context & { traceId?: string },
            options,
          ),
      );
    },
    onEnd: async ({ context, output }) => {
      try {
        // Abort and error arrive here with no output; the turn still ends.
        try {
          sharedHooks?.endInvocation?.(
            voltAgentInvocationContext(
              slug,
              context as typeof context & { traceId?: string },
            ),
          );
        } catch {
          /* Releasing turn state never fails the invocation. */
        }
        // What VoltAgent hands this hook (#5390): a stream that fails before
        // any content, a person's Stop and a denied tool arrive with `error`
        // and no output, and are not recorded. VoltAgent's abort listener can
        // also call this again with no output after a turn completed, so an
        // abort must never count. A stream whose provider sent an error part
        // arrives WITH output and `finishReason: 'error'` but no `error`; that
        // failure is passed on, so it counts only if usage was reported.
        if (!context.conversationId || !output) return;
        const failed = output.finishReason === 'error';
        // `usage` is the final model step's; `totalUsage` sums every step of
        // a turn that called tools (VoltAgent's own finish usage prefers it).
        const usage = output.totalUsage ?? output.usage;
        const toolCallCount =
          (context.context.get('toolCallCount') as number) || 0;
        await sharedHooks?.afterInvocation?.({
          invocation: voltAgentInvocationContext(
            slug,
            context as typeof context & { traceId?: string },
          ),
          // @voltagent/core's UsageInfo names these promptTokens /
          // completionTokens (verified against the installed package's own
          // type, not the raw AI SDK's differently-shaped LanguageModelUsage)
          // matching Station's TokenUsage contract - map explicitly anyway
          // rather than passing `usage` through as-is: reading the wrong
          // field here typechecks as `undefined` and silently zeroes token
          // accounting and cost estimates rather than failing.
          usage: usage
            ? {
                // Read both shapes. @voltagent/core's declared UsageInfo and
                // the AI SDK's LanguageModelUsage disagree on these names, and
                // which one arrives depends on whether VoltAgent normalized
                // before the hook. This mapping has been flipped between the
                // two names three times; reading the wrong one typechecks as
                // `undefined` and silently zeroes token accounting and cost
                // estimates rather than failing, so accept either.
                promptTokens:
                  usage.inputTokens ??
                  (usage as { promptTokens?: number }).promptTokens,
                completionTokens:
                  usage.outputTokens ??
                  (usage as { completionTokens?: number }).completionTokens,
                totalTokens: usage.totalTokens,
              }
            : undefined,
          toolCallCount,
          ...(failed
            ? { error: new Error('The model stream ended with an error.') }
            : {}),
        });
      } finally {
        pendingToolCalls.delete(context);
      }
    },
  });
}

function withDurableVoltEntry(hooks: AgentHooks): AgentHooks {
  const prepareMessages = hooks.onPrepareMessages;
  return {
    ...hooks,
    onPrepareMessages: async (input) => {
      const prepared = await prepareMessages?.(input);
      const lease = currentAgentTurn();
      if (!lease) return prepared ?? { messages: input.messages };
      const messages = await lease.entry(
        'native-entry:voltagent',
        prepared?.messages ?? input.messages,
      );
      if (!Array.isArray(messages))
        throw new Error('Durable VoltAgent history is damaged');
      return { messages };
    },
  };
}

function stationAgentInstructions(
  original: string | (() => string),
  templatePrompt?: StationTemplatePrompt,
) {
  if (!templatePrompt) return original;
  return () => {
    if (streamingTemplate.getStore() === templatePrompt)
      return templatePrompt.instructions;
    return typeof original === 'function' ? original() : original;
  };
}

function stationVoltModel(model: LanguageModelV3): LanguageModelV3 {
  return inheritDirectModelIdentity(
    model,
    wrapLanguageModel({
      model: durableStationLanguageModel(model),
      middleware: {
        specificationVersion: 'v3',
        transformParams: async ({ params }) =>
          params.tools
            ? { ...params, tools: canonicalStationAgentTools(params.tools) }
            : params,
      },
    }),
  );
}

export class VoltAgentFramework {
  constructor(private readonly promptPolicy?: StationAgentPromptPolicy) {}
  async createAgent(
    slug: string,
    spec: AgentSpec,
    config: AgentCreationConfig,
    opts: CreateAgentOptions,
  ): Promise<AgentBundle> {
    const selectedModel = await this.createModel(spec, config);
    const model =
      selectedModel?.specificationVersion === 'v3'
        ? stationVoltModel(selectedModel)
        : selectedModel;

    // Create memory. `createPromptOnlyMemoryView` filters the
    // `[CHAT_ERROR]` failed-turn marker out of this Memory instance's
    // own reads only (archive#191 code-review HIGH-1) — every other caller of
    // `opts.memoryAdapter` (UI history, stats, monitoring) keeps using
    // the raw, unwrapped adapter, so the marker still renders on
    // reload. See `memory-adapter-prompt-view.ts` for the full trace.
    const memory = new Memory({
      storage: toVoltAgentStorage(
        durableAgentMemory(
          createPromptOnlyMemoryView(opts.memoryAdapter, slug),
        ),
      ),
    });

    // Load tools
    let tools = await this.loadTools(slug, spec, opts);
    tools = opts.guardTools?.(tools) ?? tools;

    // Calculate fixed token counts
    const systemPromptTokens = Math.ceil((spec.prompt?.length || 0) / 4);
    const toolsJson = JSON.stringify(
      tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    );
    const mcpServerTokens = Math.ceil(toolsJson.length / 4);
    const fixedTokens = { systemPromptTokens, mcpServerTokens };

    // Create VoltAgent-native hooks that delegate to shared agent-hooks logic.
    // VoltAgent needs createHooks() for its internal lifecycle, but the
    // afterInvocation business logic (stats, cost, enrichment) comes from
    // the shared hooks passed via config.hooks.
    const sharedHooks = conformAgentHooks(
      'voltagent',
      durableAgentHooks(config.hooks),
    );
    const _autoApprove = spec.tools?.autoApprove || [];
    const hooks = withDurableVoltEntry(
      createVoltAgentLifecycleHooks(slug, sharedHooks),
    );

    // Build agent
    const createToolView = (viewTools: ITool[]): IAgent => {
      const normalizedTools = viewTools.map(toVoltAgentTool);
      const purposeEnabledToolNames = new Set(
        normalizedTools
          .filter((tool) => purposeEnabledVoltTools.has(tool))
          .map((tool) => tool.name),
      );
      const agent = new Agent({
        name: slug,
        instructions: stationAgentInstructions(
          opts.processedPrompt,
          opts.templatePrompt,
        ),
        model,
        memory,
        // Normalize to real VoltAgent Tools so builtin/hand-rolled tools (plain
        // objects) actually forward to the model; MCP/VoltAgent tools pass through.
        tools: normalizedTools,
        hooks,
        ...(spec.guardrails && {
          temperature: spec.guardrails.temperature,
          maxOutputTokens:
            spec.guardrails.maxTokens ??
            config.appConfig.defaultMaxOutputTokens,
        }),
        maxSteps: resolveMaxSteps({
          specMaxSteps: spec.maxSteps,
          defaultMaxTurns: config.appConfig.defaultMaxTurns,
        }),
        ...(!spec.guardrails && config.appConfig.defaultMaxOutputTokens
          ? { maxOutputTokens: config.appConfig.defaultMaxOutputTokens }
          : {}),
      });
      bindDurableAgent(agent, {
        home: config.projectHomeDir,
        memory: opts.memoryAdapter,
        slug,
        definition: durableAgentDefinition({
          framework: 'voltagent',
          spec,
          model: model.modelId,
          provider: model.provider,
          binding: durableModelBinding(model),
        }),
      });
      // #323 review: when both guardrails are set, temperature wins, which is
      // what @ai-sdk/anthropic already does for Claude. Some providers forward
      // both (Bedrock), and newer Claude models reject a request that carries
      // both, so binding topP there would turn a silently ignored setting
      // into a failing agent.
      const topP = spec.guardrails?.topP;
      if (topP !== undefined && spec.guardrails?.temperature !== undefined) {
        opts.logger?.warn?.(
          'guardrails.topP is ignored because guardrails.temperature is also set',
          { agent: slug },
        );
      } else {
        bindDefaultTopP(agent, topP);
      }

      const wrapper = new VoltAgentWrapper(
        agent,
        purposeEnabledToolNames,
        opts.processedPrompt,
        (additions) => {
          if (!config.hooks?.beforeToolCall)
            throw new Error('Agent tool approvals are unavailable.');
          return createToolView(addAgentTools(tools, additions));
        },
        this.promptPolicy,
        opts.templatePrompt,
      );
      // #4515: a registered Agent is Station's agent. Gated on the inner
      // Agent, which Station registers as the live chat agent (`raw`) and
      // which the wrapper and its durable binding call into.
      gateStationAgentRuns(agent);
      return bindDurableAgent(wrapper, {
        home: config.projectHomeDir,
        memory: opts.memoryAdapter,
        slug,
        definition: durableAgentDefinition({
          framework: 'voltagent',
          spec,
          model: model.modelId,
          provider: model.provider,
          binding: durableModelBinding(model),
        }),
      });
    };
    const wrapper = createToolView(tools);

    return {
      agent: wrapper,
      tools: tools as ITool[],
      memoryAdapter: opts.memoryAdapter,
      fixedTokens,
    };
  }

  async loadTools(
    slug: string,
    spec: AgentSpec,
    opts: Pick<
      CreateAgentOptions,
      | 'configLoader'
      | 'mcpConfigs'
      | 'mcpCustody'
      | 'mcpConnectionStatus'
      | 'integrationMetadata'
      | 'toolNameMapping'
      | 'toolNameReverseMapping'
      | 'mcpToolProvenanceGeneration'
      | 'integrationSecretResolver'
      | 'logger'
      | 'serverPort'
      | 'runtimeOwnedStation'
    >,
  ): Promise<ITool[]> {
    const loaded = (await MCPManager.loadAgentTools(
      slug,
      spec,
      opts.configLoader,
      opts.mcpConfigs,
      opts.mcpConnectionStatus,
      opts.integrationMetadata,
      opts.toolNameMapping,
      opts.toolNameReverseMapping,
      opts.logger,
      opts.serverPort,
      opts.mcpToolProvenanceGeneration!,
      opts.integrationSecretResolver,
      opts.mcpCustody,
      opts.runtimeOwnedStation,
    )) as ITool[];
    return [...loaded, createNativeOutputDeclarationTool() as ITool];
  }

  async destroyAgent(_slug: string): Promise<void> {
    // MCP cleanup handled by runtime (it owns the maps)
  }

  async createModel(
    spec: AgentSpec,
    config: AgentCreationConfig,
  ): Promise<any> {
    const binding = await resolveManagedModelBinding(spec, {
      appConfig: config.appConfig,
      listProviderConnections: config.listProviderConnections,
      modelCatalog: config.modelCatalog,
    });
    const dispatchModel = await createConfiguredDispatchModel(
      spec,
      config,
      binding,
    );
    if (dispatchModel) return dispatchModel;
    const model = await createVoltAgentManagedModel({
      providerConnection: binding.providerConnection,
      modelConnectionFailover:
        config.dispatchEvidenceSource?.modelConnectionFailover,
      modelId: binding.modelId,
      spec,
      appConfig: config.appConfig,
    });
    if (typeof model === 'object' && model !== null)
      return observeDirectModelIdentity(
        model,
        modelConnectionBinding(binding.providerConnection, binding.modelId),
      );
    return model;
  }

  async createTempAgent(opts: {
    purpose: 'agent-run' | 'utility';
    agentId?: string;
    name: string;
    instructions: string | (() => string);
    templatePrompt?: StationTemplatePrompt;
    model: any;
    tools?: ITool[];
    maxSteps?: number;
    memoryAdapter?: ConversationMemoryStorage;
    hooks?: IAgentHooks;
    durable?: { home: string; slug: string; definition: string };
  }): Promise<IAgent> {
    // archive#914: without a memory the framework falls back to its own in-process
    // `InMemoryStorageAdapter`, so the agent reads a conversation history that
    // is neither durable nor the one Station persists — every turn arrived at
    // the model with no prior context while the UI showed a full transcript.
    // Wired exactly as `createAgent` does, prompt-only view included, so the
    // `[CHAT_ERROR]` marker stays out of the model's reads but still renders.
    const createToolView = (viewTools: ITool[]): IAgent => {
      const normalizedTools = viewTools.map(toVoltAgentTool);
      const purposeEnabledToolNames = new Set(
        normalizedTools
          .filter((tool) => purposeEnabledVoltTools.has(tool))
          .map((tool) => tool.name),
      );
      const agent = new Agent({
        name: opts.name,
        instructions: stationAgentInstructions(
          opts.instructions,
          opts.templatePrompt,
        ),
        model:
          opts.model?.specificationVersion === 'v3'
            ? stationVoltModel(opts.model)
            : opts.model,
        // Temp/default agents bypass persisted-agent loading, but must still
        // register hand-rolled Station tools as real Volt tools.
        tools: normalizedTools,
        maxSteps: opts.maxSteps,
        // archive#1834: temp agents used to get NO lifecycle hooks, so the
        // default agent (and every scheduler//invoke/CLI call riding it)
        // executed tools without ever evaluating beforeToolCall. Wired exactly
        // as `createAgent` does when the caller supplies hooks.
        hooks: withDurableVoltEntry(
          opts.hooks
            ? createVoltAgentLifecycleHooks(
                opts.agentId
                  ? runtimeAgentKey(publicAgentIdFromRuntimeKey(opts.agentId))
                  : opts.name,
                conformAgentHooks('voltagent', durableAgentHooks(opts.hooks)),
              )
            : {},
        ),
        ...(opts.memoryAdapter
          ? {
              memory: new Memory({
                storage: toVoltAgentStorage(
                  durableAgentMemory(
                    createPromptOnlyMemoryView(
                      opts.memoryAdapter,
                      opts.agentId,
                    ),
                  ),
                ),
              }),
            }
          : {}),
      });
      if (opts.durable)
        bindDurableAgent(agent, {
          ...opts.durable,
          memory: opts.memoryAdapter,
        });
      const wrapper = new VoltAgentWrapper(
        agent,
        purposeEnabledToolNames,
        opts.instructions,
        (additions) => {
          if (!opts.hooks?.beforeToolCall)
            throw new Error('Agent tool approvals are unavailable.');
          return createToolView(addAgentTools(opts.tools ?? [], additions));
        },
        opts.purpose === 'agent-run' ? this.promptPolicy : undefined,
        opts.templatePrompt,
      );
      // #4515: on the inner Agent, as for a registered one (`raw`).
      if (opts.purpose === 'agent-run') gateStationAgentRuns(agent);
      return opts.durable
        ? bindDurableAgent(wrapper, {
            ...opts.durable,
            memory: opts.memoryAdapter,
          })
        : wrapper;
    };
    return createToolView(opts.tools ?? []);
  }

  async shutdown(): Promise<void> {
    // No-op — runtime handles MCP disconnection and agent map cleanup
  }
}
