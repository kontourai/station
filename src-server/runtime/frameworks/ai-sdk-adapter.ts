/**
 * The AI SDK engine (#6820, slice 4 of #6634): Station's agent loop driven by
 * the AI SDK directly, behind the same `IAgentFramework` seam as the
 * VoltAgent and Strands adapters. Design: `docs/design/ai-sdk-engine.md`.
 *
 * One Station-owned loop (`runStationLoop`) calls `streamText` for every
 * turn. It never uses `ToolLoopAgent`, whose step preparation is fixed when
 * the agent is built, while Station's (inbox steering, prompt inspection) is
 * built per call. The engine owns, in order:
 *
 * - the messages: the authored input is written before the model is called,
 *   and the response at each step, through the `durableAgentMemory` staging
 *   proxy, so a durable turn stages them under journaled ids;
 * - the tools: every `ITool` is wrapped in an AI SDK `tool()` whose `execute`
 *   runs the shared `beforeToolCall` gate (projected through Conduit) before
 *   the tool body, and Station's approval waits inside that gate;
 * - the stream: every AI SDK part is mapped onto Station's `IStreamChunk`
 *   union here, including the redaction of tool failures and denials.
 *
 * A tool denial ends the turn (decided 2026-12-18, matching VoltAgent): a
 * stop condition ends the loop after the step that saw one, and the turn's
 * `finish` reports `TOOL_DENIED_FINISH_REASON`.
 */

import { randomUUID } from 'node:crypto';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { currentAgentTurn } from '@kontourai/agent-runtime';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { ConversationPromptTokenBreakdown } from '@kontourai/station-contracts/conversation-context-boundary';
import {
  type Exception,
  type Span,
  type SpanStatus,
  type Tracer,
  trace,
} from '@opentelemetry/api';
import {
  asSchema,
  convertToModelMessages,
  type FlexibleSchema,
  generateText,
  isToolUIPart,
  jsonSchema,
  type LanguageModelUsage,
  type ModelMessage,
  Output,
  type PrepareStepFunction,
  readUIMessageStream,
  type StepResult,
  type StopCondition,
  stepCountIs,
  streamText,
  type TextStreamPart,
  type ToolSet,
  tool as toAiSdkTool,
  type UIMessage,
  type UIMessageChunk,
  wrapLanguageModel,
} from 'ai';
import { createPromptOnlyMemoryView } from '../../adapters/file/memory-adapter-prompt-view.js';
import { resolveMaxSteps } from '../../constants.js';
import type { ConversationMemoryStorage } from '../../domain/conversation-memory-storage.js';
import { telemetryAllowedByManagedPolicy } from '../../security/managed-capability-limits.js';
import { gateStationAgentRuns } from '../../security/managed-engine-limits.js';
import {
  publicAgentIdFromRuntimeKey,
  runtimeAgentKey,
} from '../../services/agents/runtime-agent-identity.js';
import { stationDenial } from '../agents/denial-message.js';
import {
  bindDurableAgent,
  durableAgentDefinition,
} from '../agents/durable-agent-invocation.js';
import {
  durableAgentMemory,
  durableAuthoredMessageId,
  noteDurableModelInput,
} from '../agents/durable-agent-memory.js';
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
import { getLoadedMCPToolProvenance } from '../tools/mcp-tool-names.js';
import { getBuiltinVendedToolIdentity } from '../tools/vended-tool-compat.js';
import type {
  AgentBundle,
  AgentCreationConfig,
  AgentCreationOptions,
  AgentToolLoadOptions,
  EngineModel,
  IAgent,
  IAgentFramework,
  IAgentHooks,
  IGenerateResult,
  IMemory,
  InvocationContext,
  IStreamChunk,
  IStreamResult,
  ITool,
  ModelInputComposer,
  ModelInputMessage,
  TokenUsage,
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

// ── Settings ───────────────────────────────────────────

interface StationAgentPromptPolicy {
  foldTools(): boolean;
  inspect(): boolean;
}

/** Sampling settings fixed when the agent is built; a call may override each. */
interface AiSdkSampling {
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
}

/** What one AI SDK agent is built from. Nothing here changes per call. */
interface AiSdkAgentSettings {
  readonly name: string;
  /** `InvocationContext.agentSlug`: the runtime agent key. */
  readonly agentKey: string;
  /** The conversation `resourceId` this agent creates conversations under. */
  readonly resourceId: string;
  readonly model: LanguageModelV3;
  readonly instructions: string | (() => string);
  readonly templatePrompt?: StationTemplatePrompt;
  readonly tools: readonly ITool[];
  /** Station's hooks, already projected through Conduit and the durable gate. */
  readonly hooks?: IAgentHooks;
  /** The staged, prompt-only view of the conversation store. */
  readonly memory?: ConversationMemoryStorage;
  readonly maxSteps: number;
  readonly sampling: AiSdkSampling;
  readonly promptPolicy?: StationAgentPromptPolicy;
  readonly toolView?: (tools: ITool[]) => IAgent;
}

/** The per-call options Station's callers pass to `streamText`. */
interface AiSdkCallOptions {
  userId?: string;
  conversationId?: string;
  traceId?: string;
  delegation?: InvocationContext['delegation'];
  composeModelInput?: ModelInputComposer;
  prepareStep?: PrepareStepFunction<ToolSet>;
  abortSignal?: AbortSignal;
  signal?: AbortSignal;
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  [key: string]: unknown;
}

function callOptionsOf(value: unknown): AiSdkCallOptions {
  return typeof value === 'object' && value !== null
    ? (value as AiSdkCallOptions)
    : {};
}

/**
 * #323: temperature wins when both are set, as on the VoltAgent engine
 * (`@ai-sdk/anthropic` applies the same rule, and newer Claude models reject
 * a request that carries both). A call's own value overrides the agent's.
 */
function samplingFor(
  fixed: AiSdkSampling,
  call: AiSdkCallOptions,
): AiSdkSampling {
  const temperature = call.temperature ?? fixed.temperature;
  const topP = call.topP ?? fixed.topP;
  const maxOutputTokens = call.maxOutputTokens ?? fixed.maxOutputTokens;
  return {
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined && temperature === undefined ? { topP } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
  };
}

function resolveInstructions(
  instructions: string | (() => string),
  templatePrompt?: StationTemplatePrompt,
): string {
  if (templatePrompt) return templatePrompt.instructions;
  return typeof instructions === 'function' ? instructions() : instructions;
}

// ── Telemetry ──────────────────────────────────────────

/**
 * A span the AI SDK records, kept free of content. `recordInputs` and
 * `recordOutputs` keep prompts, responses and tool arguments and results off
 * its attributes, but the SDK still records a failure's message on the span
 * (`recordErrorOnSpan`: an exception event and the status message), and a
 * tool's error text may be remote-controlled (archive#3113). Only the
 * exception's name and the status code are kept.
 */
function contentFreeSpan(span: Span): Span {
  return new Proxy(span, {
    get(target, property, receiver) {
      if (property === 'recordException')
        return (
          exception: Exception,
          time?: Parameters<Span['recordException']>[1],
        ) => {
          const name =
            typeof exception === 'object' && exception && 'name' in exception
              ? String(exception.name)
              : 'Error';
          target.recordException({ name }, time);
        };
      if (property === 'setStatus')
        return (status: SpanStatus) => {
          target.setStatus({ code: status.code });
          return receiver;
        };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function contentFreeTracer(tracer: Tracer): Tracer {
  return {
    startSpan: (name, options, parent) =>
      contentFreeSpan(tracer.startSpan(name, options, parent)),
    // The callback is always the last argument, after an optional options
    // object and an optional context.
    startActiveSpan: ((name: string, ...rest: unknown[]) => {
      const fn = rest.pop();
      if (typeof fn !== 'function')
        throw new Error('startActiveSpan requires a callback.');
      return Reflect.apply(tracer.startActiveSpan, tracer, [
        name,
        ...rest,
        (span: Span) => fn(contentFreeSpan(span)),
      ]);
    }) as Tracer['startActiveSpan'],
  };
}

/**
 * The AI SDK's OpenTelemetry spans, recorded only while managed policy
 * allows telemetry, into Station's own pipeline (the global tracer
 * provider), with no prompt, response or tool content.
 */
function stationTelemetry() {
  return {
    isEnabled: telemetryAllowedByManagedPolicy(),
    recordInputs: false,
    recordOutputs: false,
    tracer: contentFreeTracer(trace.getTracer('station.ai-sdk')),
  };
}

// ── Invocation identity ────────────────────────────────

/** The same identity VoltAgent's hooks derive, built per call. */
function invocationContextFor(
  agentKey: string,
  call: AiSdkCallOptions,
): InvocationContext {
  const correlation = currentAuthorizedTurnCorrelation();
  const exactSession =
    correlation && correlation.sessionId === call.conversationId
      ? correlation
      : undefined;
  return {
    agentSlug: agentKey,
    conversationId: call.conversationId,
    ...(exactSession
      ? {
          sessionId: exactSession.sessionId,
          turnId: exactSession.turnId,
          principalId: exactSession.accountId,
        }
      : {}),
    userId: call.userId,
    traceId: currentUnattendedRunId() ?? call.traceId,
    delegation: call.delegation,
    unattendedPrincipal: currentUnattendedPrincipal(),
  };
}

// ── Tools and denials ──────────────────────────────────

/**
 * The error a wrapped tool throws when Station's gate denies it. The AI SDK
 * reports it as a `tool-error`, which the stream mapper below turns into the
 * seam's `tool-result`. Its message is already the safe text: the composed
 * reason only when `denial-message.ts` composed it (archive#3210), else the
 * shared generic message. The model, the stored transcript and the stream
 * all read that one string, so no raw reason crosses the SDK.
 */
class StationToolDeniedError extends Error {
  readonly policyDenied: boolean;
  constructor(denial: ToolCallDenial) {
    super(
      denial.stationComposedReason === true
        ? denial.reason
        : GENERIC_TOOL_FAILURE_MESSAGE,
    );
    this.name = 'StationToolDeniedError';
    this.policyDenied = denial.policyDenied === true;
  }
}

/** One call's own state: what its tools and stream mapper share. */
interface StationTurn {
  readonly invocation: InvocationContext;
  readonly call: AiSdkCallOptions;
  readonly hooks?: IAgentHooks;
  /** Denials this call's gate produced, by tool call id. */
  readonly denials: Map<string, StationToolDeniedError>;
  readonly purposeEnabledTools: Set<string>;
  toolCallCount: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A tool's input schema as the AI SDK accepts it. Station's hand-written
 * tools carry a raw JSON schema, which also gains the purpose field
 * (`tool-purpose.ts`); a Zod, Standard or AI SDK schema passes through.
 */
function toolInputSchema(tool: ITool): {
  schema: FlexibleSchema<unknown>;
  purposeEnabled: boolean;
} {
  const parameters: unknown = tool.parameters;
  if (parameters == null)
    return {
      schema: jsonSchema({ type: 'object', properties: {} }),
      purposeEnabled: false,
    };
  // Only a real schema object is handed to the SDK as one: an AI SDK schema,
  // or a Zod schema (`_zod` in Zod 4, `_def` in Zod 3). A `~standard`
  // property alone does not make one: Zod 4's `z.toJSONSchema` returns a
  // plain JSON schema that still carries it (the station-knowledge tools),
  // and the SDK would then try to convert it as Zod. Everything else is a
  // JSON schema, as the VoltAgent engine treats it.
  const raw =
    isRecord(parameters) &&
    !(Symbol.for('vercel.ai.schema') in parameters) &&
    !('_zod' in parameters) &&
    !('_def' in parameters);
  if (!raw)
    return {
      schema: asSchema(parameters as FlexibleSchema<unknown>),
      purposeEnabled: false,
    };
  const withPurpose =
    getLoadedMCPToolProvenance(tool) ||
    tool.name === NATIVE_OUTPUT_DECLARATION_TOOL
      ? parameters
      : toolSchemaWithPurpose(parameters);
  return {
    schema: jsonSchema(withPurpose as Parameters<typeof jsonSchema>[0]),
    purposeEnabled: withPurpose !== parameters,
  };
}

/** The call options passed through to a tool body, as VoltAgent passes them. */
function toolExecutionOptions(
  turn: StationTurn,
  toolCallId: string,
  name: string,
  abortSignal: AbortSignal | undefined,
) {
  const {
    composeModelInput: _compose,
    prepareStep: _prepare,
    ...passthrough
  } = turn.call;
  return {
    ...passthrough,
    toolCallId,
    abortSignal,
    toolContext: { callId: toolCallId, name },
  };
}

async function runToolBody(
  tool: ITool,
  input: unknown,
  options: ReturnType<typeof toolExecutionOptions>,
): Promise<unknown> {
  if (tool.name === NATIVE_OUTPUT_DECLARATION_TOOL) {
    const declarationInput = parseNativeOutputDeclarationInput(input);
    if (!declarationInput) return invalidNativeOutputDeclarationInput();
    const result = await runWithCurrentNativeOutputCall(
      options.toolCallId,
      () => tool.execute(declarationInput, options),
    );
    return publicNativeOutputDeclarationResult(declarationInput, result);
  }
  return runWithCurrentNativeOutputCall(options.toolCallId, () =>
    tool.execute(input, options),
  );
}

/**
 * Wrap each `ITool` for one call. Station's gate runs inside `execute`,
 * before the body, as on the other engines; a denial is recorded on the turn
 * (which the stop condition and the stream mapper read) and thrown.
 */
function stationToolSet(tools: readonly ITool[], turn: StationTurn): ToolSet {
  const set: ToolSet = {};
  for (const station of tools) {
    rememberDurableToolReplay(station, station.replay ?? 'unsafe');
    const { schema, purposeEnabled } = toolInputSchema(station);
    if (purposeEnabled) turn.purposeEnabledTools.add(station.name);
    set[station.name] = toAiSdkTool({
      description: station.description ?? '',
      inputSchema: schema,
      execute: async (input: unknown, { toolCallId, abortSignal }) =>
        executeGatedTool(station, input, toolCallId, abortSignal, turn),
    });
  }
  return set;
}

async function executeGatedTool(
  station: ITool,
  input: unknown,
  toolCallId: string,
  abortSignal: AbortSignal | undefined,
  turn: StationTurn,
): Promise<unknown> {
  const hooks = turn.hooks;
  const purposeful = turn.purposeEnabledTools.has(station.name)
    ? extractToolPurpose(input)
    : { input, purpose: undefined };
  rememberToolPurpose(toolCallId, purposeful.purpose);
  turn.toolCallCount++;
  const builtin = getBuiltinVendedToolIdentity(station);
  const provenance = getLoadedMCPToolProvenance(station);
  const toolCall: ToolCallContext = {
    toolName: station.name,
    ...(currentAgentTurn() ? { replay: durableToolReplay(station) } : {}),
    toolCallId,
    toolArgs: purposeful.input,
    purpose: purposeful.purpose,
    ...(station.description ? { toolDescription: station.description } : {}),
    ...(builtin ? { builtin: Object.freeze({ integrationId: builtin }) } : {}),
    ...(provenance
      ? {
          mcp: Object.freeze({ provenance, trustedArguments: input }),
        }
      : {}),
  };
  // archive#1834: with no gate wired at all the tool runs; an invoked gate
  // allows only on literal `true`, and any other value denies.
  if (hooks?.beforeToolCall) {
    const decision = await hooks.beforeToolCall(toolCall, turn.invocation);
    if (decision !== true) {
      const denial: ToolCallDenial =
        typeof decision === 'object' && decision !== null && decision.reason
          ? decision
          : stationDenial({
              toolName: station.name,
              predicate: "was denied by Station's tool gate.",
            });
      const denied = new StationToolDeniedError(denial);
      turn.denials.set(toolCallId, denied);
      hooks.afterToolCall?.(toolCall, { error: denied }, turn.invocation);
      throw denied;
    }
  }
  const options = toolExecutionOptions(
    turn,
    toolCallId,
    station.name,
    abortSignal,
  );
  try {
    const output = await executeDurableTool(
      {
        name: station.name,
        id: toolCallId,
        args: purposeful.input,
        replay: station.replay,
      },
      () => runToolBody(station, purposeful.input, options),
    );
    hooks?.afterToolCall?.(
      toolCall,
      {
        output,
        ...(provenance
          ? { mcp: Object.freeze({ trustedContent: output }) }
          : {}),
      },
      turn.invocation,
    );
    return output;
  } catch (error) {
    hooks?.afterToolCall?.(
      toolCall,
      { error: error instanceof Error ? error : new Error(String(error)) },
      turn.invocation,
    );
    throw error;
  }
}

/** True after any step in which this call's gate denied a tool. */
function deniedToolStop(turn: StationTurn): StopCondition<ToolSet> {
  return () => turn.denials.size > 0;
}

// ── Stream mapping ─────────────────────────────────────

/**
 * Map one AI SDK part onto Station's union. Each typed variant is built
 * fresh with only its declared fields; listed pass-through parts are
 * forwarded unchanged; anything else (the SDK's own approval part, which
 * Station tools never trigger) is dropped.
 */
export function mapAiSdkStreamPart(
  part: TextStreamPart<ToolSet>,
  turn: Pick<StationTurn, 'denials' | 'purposeEnabledTools'>,
): IStreamChunk | undefined {
  switch (part.type) {
    case 'text-start':
    case 'text-end':
    case 'reasoning-start':
    case 'reasoning-end':
      return { type: part.type, id: part.id };
    case 'text-delta':
    case 'reasoning-delta':
      return { type: part.type, id: part.id, text: part.text };
    case 'tool-call': {
      const input = turn.purposeEnabledTools.has(part.toolName)
        ? extractToolPurpose(part.input).input
        : part.input;
      return {
        type: 'tool-call',
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        input,
      };
    }
    case 'tool-result':
      return {
        type: 'tool-result',
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        output: part.output,
      };
    case 'tool-error': {
      // archive#3113: an ordinary failure's text may be remote-controlled,
      // so only a Station denial's own (already safe) message crosses.
      const denied = turn.denials.get(part.toolCallId);
      const error =
        denied && part.error === denied
          ? denied.message
          : GENERIC_TOOL_FAILURE_MESSAGE;
      return {
        type: 'tool-result',
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        error,
        ...(denied && part.error === denied && denied.policyDenied
          ? { policyDenied: true as const }
          : {}),
      };
    }
    case 'start-step':
      return { type: 'start-step' };
    case 'finish-step':
      return { type: 'finish-step' };
    case 'finish':
      return {
        type: 'finish',
        finishReason:
          turn.denials.size > 0 ? TOOL_DENIED_FINISH_REASON : part.finishReason,
      };
    case 'error':
      return { type: 'error', error: part.error };
    case 'start':
    case 'abort':
    case 'tool-input-start':
    case 'tool-input-delta':
    case 'tool-input-end':
    case 'tool-output-denied':
    case 'source':
    case 'file':
    case 'raw':
      return { ...part };
    default:
      return undefined;
  }
}

// ── Usage ──────────────────────────────────────────────

function tokenUsage(
  usage: LanguageModelUsage | undefined,
): TokenUsage | undefined {
  if (!usage) return undefined;
  return {
    promptTokens: usage.inputTokens,
    completionTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
  };
}

const countable = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

async function observeStep(
  settings: AiSdkAgentSettings,
  turn: StationTurn,
  step: StepResult<ToolSet>,
  promptTokens: ConversationPromptTokenBreakdown | undefined,
): Promise<void> {
  const observe = settings.hooks?.afterModelGeneration;
  const { inputTokens, outputTokens } = step.usage;
  const modelId = step.response.modelId;
  if (
    !observe ||
    typeof modelId !== 'string' ||
    !modelId ||
    !countable(inputTokens) ||
    !countable(outputTokens)
  )
    return;
  await observe({
    ...modelGenerationIdentity(settings.model, turn.invocation, step.response),
    invocation: turn.invocation,
    modelId,
    source: 'ai-sdk-step',
    inputTokenAccounting: 'total',
    inputTokens,
    outputTokens,
    ...reportedStationAgentCacheUsage(step.usage),
    promptTokenBreakdown: promptTokens,
  });
}

// ── Messages ───────────────────────────────────────────

/** A caller's authored message as a stored `UIMessage`. */
function authoredUIMessage(message: ModelInputMessage): UIMessage {
  const role = message.role;
  if (role !== 'user' && role !== 'assistant' && role !== 'system')
    throw new Error(`An authored message has an unknown role: ${role}`);
  return {
    id: message.id || randomUUID(),
    role,
    parts: (message.parts ?? []) as UIMessage['parts'],
  };
}

function inputMessages(input: string | ModelInputMessage[]): UIMessage[] {
  return typeof input === 'string'
    ? [
        {
          id: randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text: input }],
        },
      ]
    : input.map(authoredUIMessage);
}

function inputLength(value: string | ModelInputMessage[]): number {
  return typeof value === 'string'
    ? value.length
    : value.reduce(
        (sum, message) => sum + getMessageTextContent(message).length,
        0,
      );
}

/**
 * #3112: the model-facing form of the authored input. The caller's
 * composition, then the template's turn context, applied only to the copy
 * the model reads; the stored turn stays the authored one.
 */
function composeForModel(
  authored: UIMessage[],
  input: string | ModelInputMessage[],
  call: AiSdkCallOptions,
  templatePrompt: StationTemplatePrompt | undefined,
): { messages: UIMessage[]; composedText?: string; addedLength: number } {
  const composeModelInput = call.composeModelInput;
  const turnContext = templatePrompt?.turnContext?.();
  if (!composeModelInput && !turnContext)
    return { messages: authored, addedLength: 0 };
  // An array input is composed with the ids it is stored under, so a
  // composer that keeps a message keeps its identity.
  const source: string | ModelInputMessage[] =
    typeof input === 'string' ? input : authored;
  const composed = composeModelInput?.(source) ?? source;
  const modelInput: string | ModelInputMessage[] = !turnContext
    ? composed
    : typeof composed === 'string'
      ? `${turnContext}\n\n${composed}`
      : [
          { role: 'user', parts: [{ type: 'text', text: turnContext }] },
          ...composed,
        ];
  const addedLength = Math.max(
    0,
    inputLength(modelInput) - inputLength(source),
  );
  if (typeof modelInput === 'string')
    return {
      messages: [
        {
          id: authored[0]?.id ?? randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text: modelInput }],
        },
      ],
      composedText: modelInput,
      addedLength,
    };
  return { messages: modelInput.map(authoredUIMessage), addedLength };
}

/** The conversation this call writes to, or none for a throwaway call. */
interface ConversationTarget {
  readonly memory: ConversationMemoryStorage;
  readonly userId: string;
  readonly conversationId: string;
  readonly context: { abortController: AbortController };
}

function conversationTarget(
  settings: AiSdkAgentSettings,
  call: AiSdkCallOptions,
  abortController: AbortController,
): ConversationTarget | undefined {
  const { memory } = settings;
  if (!memory || !call.userId || !call.conversationId) return undefined;
  return {
    memory,
    userId: call.userId,
    conversationId: call.conversationId,
    context: { abortController },
  };
}

/** VoltAgent's `ensureConversationExists`, with its default title. */
async function ensureConversation(
  target: ConversationTarget,
  resourceId: string,
): Promise<void> {
  const existing = await target.memory.getConversation(target.conversationId);
  if (existing) {
    await target.memory.updateConversation(target.conversationId, {});
    return;
  }
  await target.memory.createConversation({
    id: target.conversationId,
    resourceId,
    userId: target.userId,
    title: `New Chat ${new Date().toISOString()}`,
    metadata: {},
  });
}

/**
 * How many stored messages the model reads ahead of the input. VoltAgent's
 * memory reads its default `contextLimit` (10) because Station sets none;
 * this engine reads the same window, so a conversation carries the same
 * history whichever engine runs it.
 */
const HISTORY_WINDOW = 10;

/**
 * The history this turn follows. Inside a durable turn the owner has already
 * stored the authored message, so it is left out here: the model reads it
 * once, as this turn's input.
 */
async function readHistory(
  target: ConversationTarget,
  policy: StationAgentPromptPolicy | undefined,
): Promise<UIMessage[]> {
  const stored = await target.memory.getMessages(
    target.userId,
    target.conversationId,
    { limit: HISTORY_WINDOW },
  );
  const lease = currentAgentTurn();
  const authoredId = lease ? durableAuthoredMessageId(lease) : undefined;
  const history = (
    authoredId ? stored.filter((message) => message.id !== authoredId) : stored
  ).map(withReadableToolOutputs);
  return policy?.foldTools() === true ? foldFinishedToolWork(history) : history;
}

/**
 * The stored form of a tool's output. The VoltAgent engine stores the
 * response from the model messages it sent, so a tool part's output is the
 * model-message form (`{ type: 'text' | 'json', value }`, as the AI SDK's
 * own tool-result conversion builds it). This engine stores the same form,
 * so a conversation reads the same whichever engine wrote it.
 */
function storedToolOutput(output: unknown): unknown {
  return typeof output === 'string'
    ? { type: 'text', value: output }
    : { type: 'json', value: output ?? null };
}

/**
 * The reverse, applied as the VoltAgent engine applies it before its model
 * call (`normalizeToolOutputPayload` in `@voltagent/core`): a JSON-typed
 * `{ type, value }` wrapper is unwrapped, recursively, so a stored output is
 * not wrapped a second time on its way back to the model.
 */
function readableToolOutput(output: unknown): unknown {
  if (Array.isArray(output)) return output.map(readableToolOutput);
  if (!isRecord(output) || !('value' in output)) return output;
  return typeof output.type === 'string' &&
    output.type.toLowerCase().includes('json')
    ? readableToolOutput(output.value)
    : output;
}

function mapToolOutputs(
  message: UIMessage,
  map: (output: unknown) => unknown,
): UIMessage {
  if (message.role !== 'assistant') return message;
  let changed = false;
  const parts = message.parts.map((part) => {
    if (
      !isToolUIPart(part) ||
      part.state !== 'output-available' ||
      part.providerExecuted
    )
      return part;
    changed = true;
    return { ...part, output: map(part.output) };
  });
  return changed ? { ...message, parts } : message;
}

const withStoredToolOutputs = (message: UIMessage) =>
  mapToolOutputs(message, storedToolOutput);
const withReadableToolOutputs = (message: UIMessage) =>
  mapToolOutputs(message, readableToolOutput);

/**
 * Persist the response as the stream produces it. The AI SDK accumulates the
 * stored `UIMessage` itself (`readUIMessageStream`); this writes the snapshot
 * at the end of each step, and once more when the stream ends, under one
 * message id for the whole turn.
 */
function persistResponse(
  target: ConversationTarget,
  stream: ReadableStream<UIMessageChunk>,
): Promise<void> {
  return (async () => {
    let snapshot: UIMessage | undefined;
    let written: string | undefined;
    let pending: UIMessageChunk[] = [];
    const write = async () => {
      if (pending.length > 0) {
        const chunks = pending;
        pending = [];
        for await (const next of readUIMessageStream({
          message: snapshot,
          stream: new ReadableStream<UIMessageChunk>({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(chunk);
              controller.close();
            },
          }),
        }))
          snapshot = next;
      }
      if (!snapshot) return;
      const serialized = JSON.stringify(snapshot);
      if (serialized === written) return;
      written = serialized;
      await target.memory.addMessage(
        withStoredToolOutputs(structuredClone(snapshot)),
        target.userId,
        target.conversationId,
        target.context,
      );
    };
    const reader = stream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending.push(value);
        if (value.type === 'finish-step') await write();
      }
    } finally {
      reader.releaseLock();
      await write();
    }
  })();
}

// ── The loop ───────────────────────────────────────────

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  // Settled for callers that read only the stream.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

/** Station's model wrapper: durable journaling and canonical tool order. */
function stationAiSdkModel(model: LanguageModelV3): LanguageModelV3 {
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

/**
 * One turn: write the authored input, then run `streamText` with Station's
 * tools, step preparation, stop conditions and callbacks, mapping its parts
 * onto the seam and writing the response as it goes.
 */
async function runStationLoop(
  settings: AiSdkAgentSettings,
  input: string | ModelInputMessage[],
  rawOptions: unknown,
): Promise<IStreamResult> {
  const call = callOptionsOf(rawOptions);
  const invocation = invocationContextFor(settings.agentKey, call);
  const turn: StationTurn = {
    invocation,
    call,
    hooks: settings.hooks,
    denials: new Map(),
    purposeEnabledTools: new Set(),
    toolCallCount: 0,
  };
  const hooks = settings.hooks;
  const abortSignal = call.abortSignal ?? call.signal;
  const turnAbort = new AbortController();
  const forwardAbort = () => turnAbort.abort(abortSignal?.reason);
  if (abortSignal?.aborted) forwardAbort();
  else abortSignal?.addEventListener('abort', forwardAbort, { once: true });

  let ended = false;
  const endInvocation = () => {
    if (ended) return;
    ended = true;
    abortSignal?.removeEventListener('abort', forwardAbort);
    try {
      hooks?.endInvocation?.(invocation);
    } catch {
      /* Releasing turn state never fails the invocation. */
    }
  };

  try {
    const target = conversationTarget(settings, call, turnAbort);
    const authored = inputMessages(input);
    let history: UIMessage[] = [];
    if (target) {
      // The input is stored before the model is called, by construction.
      await ensureConversation(target, settings.resourceId);
      history = await readHistory(target, settings.promptPolicy);
      for (const message of authored)
        await target.memory.addMessage(
          message,
          target.userId,
          target.conversationId,
        );
    }
    const composed = composeForModel(
      authored,
      input,
      call,
      settings.templatePrompt,
    );
    const tools = stationToolSet(settings.tools, turn);
    let messages: ModelMessage[] = await convertToModelMessages(
      [...history, ...composed.messages],
      { tools, ignoreIncompleteToolCalls: true },
    );
    const lease = currentAgentTurn();
    if (lease) {
      const recorded = await lease.entry('native-entry:ai-sdk', messages);
      if (!Array.isArray(recorded))
        throw new Error('Durable AI SDK history is damaged');
      messages = recorded;
      if (composed.composedText !== undefined)
        noteDurableModelInput(lease, composed.composedText);
    }

    const inspect = Boolean(
      currentAuthorizedTurnCorrelation() && settings.promptPolicy?.inspect(),
    );
    const turnContextTokens = inspect ? Math.ceil(composed.addedLength / 4) : 0;
    let promptTokens: ConversationPromptTokenBreakdown | undefined;
    // A dispatched steer is stored through this turn's staged store, so the
    // next turn's history carries it (in a durable turn, it is staged with
    // the response and flushed after the terminal summary).
    const prepare = createInboxStepPreparation(call.prepareStep, {
      memory: target?.memory,
      userId: call.userId,
      conversationId: call.conversationId,
    });
    // Station owns the order: inbox steering, then prompt inspection.
    const prepareStep: PrepareStepFunction<ToolSet> = async (step) => {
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

    const responseMessageId = randomUUID();
    const result = streamText({
      model: settings.model,
      system: resolveInstructions(
        settings.instructions,
        settings.templatePrompt,
      ),
      messages,
      tools,
      ...samplingFor(settings.sampling, call),
      abortSignal: turnAbort.signal,
      stopWhen: [stepCountIs(settings.maxSteps), deniedToolStop(turn)],
      prepareStep,
      experimental_telemetry: stationTelemetry(),
      onStepFinish: async (step) => {
        await observeStep(settings, turn, step, promptTokens);
      },
    });
    const persisted = target
      ? persistResponse(
          target,
          result.toUIMessageStream({
            generateMessageId: () => responseMessageId,
            sendReasoning: true,
            sendSources: true,
            onError: (error) => {
              const denied = [...turn.denials.values()].find(
                (denial) => denial === error,
              );
              return denied ? denied.message : GENERIC_TOOL_FAILURE_MESSAGE;
            },
          }),
        )
      : Promise.resolve();
    // Observed by the stream below; a failure surfaces there.
    persisted.catch(() => {});

    const text = deferred<string>();
    // An empty usage means none was reported (the type allows no `undefined`).
    const usage = deferred<TokenUsage>();
    const finishReason = deferred<string>();

    async function* stream(): AsyncGenerator<IStreamChunk> {
      let fullText = '';
      let finished: { reason: string; usage?: LanguageModelUsage } | undefined;
      let failure: unknown;
      let lastStepUsage: LanguageModelUsage | undefined;
      try {
        for await (const part of result.fullStream) {
          if (part.type === 'text-delta') fullText += part.text;
          if (part.type === 'finish-step') lastStepUsage = part.usage;
          if (part.type === 'error') failure ??= part.error;
          if (part.type === 'finish')
            finished = {
              reason:
                turn.denials.size > 0
                  ? TOOL_DENIED_FINISH_REASON
                  : part.finishReason,
              usage: part.totalUsage,
            };
          const chunk = mapAiSdkStreamPart(part, turn);
          if (chunk) yield chunk;
        }
        await persisted;
        const totalUsage = finished?.usage ?? lastStepUsage;
        if (failure !== undefined) {
          text.reject(failure);
          finishReason.resolve('error');
          usage.resolve(tokenUsage(totalUsage) ?? {});
          return;
        }
        text.resolve(fullText);
        usage.resolve(tokenUsage(totalUsage) ?? {});
        finishReason.resolve(
          finished?.reason ?? (turnAbort.signal.aborted ? 'aborted' : 'other'),
        );
        // A stopped or aborted turn reports no output, as on VoltAgent.
        if (finished && invocation.conversationId && !turnAbort.signal.aborted)
          await hooks?.afterInvocation?.({
            invocation,
            usage: tokenUsage(totalUsage),
            toolCallCount: turn.toolCallCount,
            ...(finished.reason === 'error'
              ? { error: new Error('The model stream ended with an error.') }
              : {}),
          });
      } catch (error) {
        text.reject(error);
        finishReason.resolve('error');
        usage.resolve(tokenUsage(finished?.usage ?? lastStepUsage) ?? {});
        throw error;
      } finally {
        text.resolve(fullText);
        usage.resolve({});
        finishReason.resolve(turnAbort.signal.aborted ? 'aborted' : 'other');
        endInvocation();
      }
    }

    return {
      fullStream: stream(),
      text: text.promise,
      usage: usage.promise,
      finishReason: finishReason.promise,
    };
  } catch (error) {
    endInvocation();
    throw error;
  }
}

// ── IAgent ─────────────────────────────────────────────

class AiSdkAgent implements IAgent {
  constructor(private readonly settings: AiSdkAgentSettings) {}

  get id() {
    return this.settings.name;
  }
  get name() {
    return this.settings.name;
  }
  get model() {
    return this.settings.model;
  }
  get instructions() {
    return this.settings.instructions;
  }

  withAdditionalTools(tools: ITool[]): IAgent {
    if (!this.settings.toolView)
      throw new Error('Agent tool views are unavailable.');
    return this.settings.toolView(tools);
  }

  getTools(): readonly ITool[] {
    return this.settings.tools;
  }

  streamText(input: string, options?: unknown): Promise<IStreamResult> {
    // Callers pass a message array where the type still says string (#3112).
    const authored: string | ModelInputMessage[] = input;
    return runStationLoop(this.settings, authored, options);
  }

  /**
   * The same loop, collected. Inside a durable turn the journal refuses
   * `doGenerate`, so one streaming path serves every caller and writes the
   * conversation the same way.
   */
  async generateText(
    prompt: string,
    options?: unknown,
  ): Promise<IGenerateResult> {
    const result = await this.streamText(prompt, options);
    const toolCalls: unknown[] = [];
    const toolResults: unknown[] = [];
    let reasoning = '';
    for await (const chunk of result.fullStream) {
      if (chunk.type === 'tool-call') toolCalls.push(chunk);
      if (chunk.type === 'tool-result') toolResults.push(chunk);
      if (chunk.type === 'reasoning-delta') reasoning += chunk.text;
    }
    return {
      text: await result.text,
      usage: await result.usage,
      toolCalls,
      toolResults,
      ...(reasoning ? { reasoning } : {}),
    };
  }

  /**
   * Structured output, without tools, as on the VoltAgent engine. Callers
   * that need tools run a tool pass first (`invoke-global.ts`).
   */
  async generateObject(
    prompt: string,
    options?: unknown,
  ): Promise<IGenerateResult> {
    const call = callOptionsOf(options);
    const schema = call.structuredOutputSchema;
    if (!schema)
      throw new Error(
        'Structured object generation requires structuredOutputSchema.',
      );
    const result = await generateText({
      model: this.settings.model,
      system: resolveInstructions(
        this.settings.instructions,
        this.settings.templatePrompt,
      ),
      prompt,
      ...samplingFor(this.settings.sampling, call),
      abortSignal: call.abortSignal ?? call.signal,
      output: Output.object({ schema: schema as FlexibleSchema<unknown> }),
      experimental_telemetry: stationTelemetry(),
    });
    return {
      object: result.output,
      text: result.text,
      usage: tokenUsage(result.totalUsage),
    };
  }

  getMemory(): IMemory | null {
    const memory = this.settings.memory;
    if (!memory) return null;
    return {
      getConversation: (id) => memory.getConversation(id),
      createConversation: (conversation) =>
        memory.createConversation({
          ...conversation,
          title: conversation.title ?? 'New Conversation',
          metadata: conversation.metadata ?? {},
        }),
      getConversations: (resourceId) => memory.getConversations(resourceId),
      getMessages: (userId, conversationId) =>
        memory.getMessages(userId, conversationId),
      addMessage: (message, userId, conversationId, context) =>
        memory.addMessage(message, userId, conversationId, context),
      updateConversation: async (id, updates) => {
        await memory.updateConversation(id, updates);
      },
      clearMessages: (userId, conversationId) =>
        memory.clearMessages(userId, conversationId),
    };
  }
}

// ── IAgentFramework ────────────────────────────────────

function isLanguageModelV3(model: unknown): model is LanguageModelV3 {
  return (
    typeof model === 'object' &&
    model !== null &&
    (model as { specificationVersion?: unknown }).specificationVersion === 'v3'
  );
}

function requireLanguageModel(model: EngineModel): LanguageModelV3 {
  if (!isLanguageModelV3(model))
    throw new Error('The AI SDK engine runs only on an AI SDK language model.');
  return model;
}

/**
 * The engine `runtime: "ai-sdk"` selects at startup (`runtime-initialize.ts`).
 * `runtime` is an internal setting, so this engine is a maintainer's opt-in.
 */
export class AiSdkFramework implements IAgentFramework {
  constructor(private readonly promptPolicy?: StationAgentPromptPolicy) {}

  async createAgent(
    slug: string,
    spec: AgentSpec,
    config: AgentCreationConfig,
    opts: AgentCreationOptions,
  ): Promise<AgentBundle> {
    const model = stationAiSdkModel(
      requireLanguageModel(await this.createModel(spec, config)),
    );
    const memory = durableAgentMemory(
      createPromptOnlyMemoryView(opts.memoryAdapter, slug),
    );
    let tools = await this.loadTools(slug, spec, opts);
    tools = opts.guardTools?.(tools) ?? tools;

    const systemPromptTokens = Math.ceil((spec.prompt?.length || 0) / 4);
    const toolsJson = JSON.stringify(
      tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    );
    const fixedTokens = {
      systemPromptTokens,
      mcpServerTokens: Math.ceil(toolsJson.length / 4),
    };
    const hooks = conformAgentHooks('ai-sdk', durableAgentHooks(config.hooks));
    const guardrails = spec.guardrails;
    if (guardrails?.topP !== undefined && guardrails.temperature !== undefined)
      opts.logger?.warn?.(
        'guardrails.topP is ignored because guardrails.temperature is also set',
        { agent: slug },
      );
    const definition = durableAgentDefinition({
      framework: 'ai-sdk',
      spec,
      model: model.modelId,
      provider: model.provider,
      binding: durableModelBinding(model),
    });

    const createToolView = (viewTools: ITool[]): IAgent => {
      const agent = new AiSdkAgent({
        name: slug,
        agentKey: slug,
        resourceId: slug,
        model,
        instructions: opts.processedPrompt,
        templatePrompt: opts.templatePrompt,
        tools: viewTools,
        hooks,
        memory,
        maxSteps: resolveMaxSteps({
          specMaxSteps: spec.maxSteps,
          defaultMaxTurns: config.appConfig.defaultMaxTurns,
        }),
        sampling: {
          temperature: guardrails?.temperature,
          topP: guardrails?.topP,
          maxOutputTokens:
            guardrails?.maxTokens ?? config.appConfig.defaultMaxOutputTokens,
        },
        promptPolicy: this.promptPolicy,
        toolView: (additions) => {
          if (!config.hooks?.beforeToolCall)
            throw new Error('Agent tool approvals are unavailable.');
          return createToolView(addAgentTools(tools, additions));
        },
      });
      // #4515: a registered Agent is Station's agent.
      gateStationAgentRuns(agent);
      return bindDurableAgent(agent, {
        home: config.projectHomeDir,
        memory: opts.memoryAdapter,
        slug,
        definition,
      });
    };

    return {
      agent: createToolView(tools),
      tools,
      memoryAdapter: opts.memoryAdapter,
      fixedTokens,
    };
  }

  /** The VoltAgent engine's loader: both run the same Station tools. */
  async loadTools(
    slug: string,
    spec: AgentSpec,
    opts: AgentToolLoadOptions,
  ): Promise<ITool[]> {
    // VoltAgent `Tool`s, which Station runs as `ITool`s on every engine.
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
    return [...loaded, createNativeOutputDeclarationTool()];
  }

  async destroyAgent(_slug: string): Promise<void> {
    // The runtime owns MCP connections and the agent maps.
  }

  async createModel(
    spec: AgentSpec,
    config: AgentCreationConfig,
  ): Promise<LanguageModelV3> {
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
    return observeDirectModelIdentity(
      model,
      modelConnectionBinding(binding.providerConnection, binding.modelId),
    );
  }

  async createTempAgent(
    opts: Parameters<IAgentFramework['createTempAgent']>[0],
  ): Promise<IAgent> {
    const model = stationAiSdkModel(requireLanguageModel(opts.model));
    const agentKey = opts.agentId
      ? runtimeAgentKey(publicAgentIdFromRuntimeKey(opts.agentId))
      : opts.name;
    // archive#1834: a temp agent given tools is gated exactly as a
    // registered one; archive#914: its memory is the prompt-only view.
    const hooks = opts.hooks
      ? conformAgentHooks('ai-sdk', durableAgentHooks(opts.hooks))
      : undefined;
    const memory = opts.memoryAdapter
      ? durableAgentMemory(
          createPromptOnlyMemoryView(opts.memoryAdapter, opts.agentId),
        )
      : undefined;
    const createToolView = (viewTools: ITool[]): IAgent => {
      const agent = new AiSdkAgent({
        name: opts.name,
        agentKey,
        resourceId: opts.name,
        model,
        instructions: opts.instructions,
        templatePrompt: opts.templatePrompt,
        tools: viewTools,
        hooks,
        memory,
        maxSteps: resolveMaxSteps({ specMaxSteps: opts.maxSteps }),
        sampling: {},
        promptPolicy:
          opts.purpose === 'agent-run' ? this.promptPolicy : undefined,
        toolView: (additions) => {
          if (!opts.hooks?.beforeToolCall)
            throw new Error('Agent tool approvals are unavailable.');
          return createToolView(addAgentTools(opts.tools ?? [], additions));
        },
      });
      if (opts.purpose === 'agent-run') gateStationAgentRuns(agent);
      return opts.durable
        ? bindDurableAgent(agent, {
            ...opts.durable,
            memory: opts.memoryAdapter,
          })
        : agent;
    };
    return createToolView(opts.tools ?? []);
  }

  async shutdown(): Promise<void> {
    // The runtime owns MCP disconnection and agent map cleanup.
  }
}
