import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { jsonSchema } from 'ai';
import { DEFAULT_MAX_STEPS } from '../../constants.js';
import { DEFAULT_SYSTEM_PROMPT } from '../../domain/config-loader.js';
import { createAgentHooks } from '../../runtime/agents/agent-hooks.js';
import { assistantTemplate } from '../../runtime/agents/runtime-template-variables.js';
import { waitForAgentConfiguration } from '../../runtime/plugins/agent-configuration-ready.js';
import {
  captureRuntimeConfigurationLease,
  requireCurrentRuntimeConfiguration,
  requireStableRuntimeConfigurationAcross,
  runtimeConfigurationLeaseIsCurrent,
} from '../../runtime/plugins/runtime-configuration-lease.js';
import { createRuntimeModelSelection } from '../../runtime/plugins/runtime-provider-resolution.js';
import { guardRuntimeGenerationTools } from '../../runtime/tools/runtime-generation-tools.js';
import type { ITool, RuntimeContext } from '../../runtime/types.js';
import { getAgentPolicyService } from '../../services/agents/agent-policy-service.js';
import { startDeadline } from '../../services/execution-target/start-deadline.js';
import { INVOKE_GLOBAL_SERVICE_PRINCIPAL } from '../../services/identity/service-principals.js';
import {
  executeNativeInvocation,
  NativeInvocationIndeterminateError,
  NativeInvocationPartialError,
} from './native-invocation.js';

export async function invokeGlobalPrompt(
  ctx: RuntimeContext,
  payload: {
    signal?: AbortSignal;
    prompt: string;
    schema: unknown;
    tools?: string[];
    maxSteps?: number;
    model?: string;
    structureModel?: string;
    system?: string;
    visual?: { frames: string[]; check: () => void; signal: AbortSignal };
  },
) {
  await waitForAgentConfiguration(
    ctx,
    undefined,
    payload.signal ?? payload.visual?.signal,
    startDeadline(),
  );
  const configurationLease = captureRuntimeConfigurationLease(ctx);
  requireCurrentRuntimeConfiguration(ctx, configurationLease);
  const appConfig = ctx.appConfig;
  const {
    prompt,
    schema,
    tools: toolIds = [],
    maxSteps = DEFAULT_MAX_STEPS,
    model,
    structureModel,
    system,
  } = payload;

  const selectedTools =
    toolIds.length > 0
      ? (toolIds
          .map((id) => ctx.globalToolRegistry.get(id))
          .filter(Boolean) as ITool[])
      : [];
  const filteredTools = guardRuntimeGenerationTools(
    selectedTools,
    () =>
      configurationLease
        ? runtimeConfigurationLeaseIsCurrent(ctx, configurationLease)
        : false,
    (operation) =>
      requireStableRuntimeConfigurationAcross(
        ctx,
        configurationLease,
        operation,
      ),
  );

  const invokeModelId =
    model || appConfig.invokeModel || appConfig.defaultModel;
  const structureModelId =
    structureModel ||
    appConfig.structureModel ||
    invokeModelId ||
    appConfig.defaultModel;

  if (!invokeModelId) {
    throw new Error(
      'No invoke model configured. Set a default model or pass model explicitly.',
    );
  }
  const modelOptions = {
    framework: ctx.framework,
    appConfig,
    projectHomeDir: ctx.configLoader.getProjectHomeDir(),
    modelCatalog: ctx.modelCatalog,
    listProviderConnections: () =>
      ctx.providerService.listProviderConnections(),
  };
  const mainModel = (
    await createRuntimeModelSelection(
      {} as AgentSpec,
      invokeModelId,
      modelOptions,
    )
  ).model;
  requireCurrentRuntimeConfiguration(ctx, configurationLease);
  const fastModel = payload.visual
    ? undefined
    : (
        await createRuntimeModelSelection(
          {} as AgentSpec,
          structureModelId,
          modelOptions,
        )
      ).model;
  requireCurrentRuntimeConfiguration(ctx, configurationLease);

  const instructions = [
    appConfig.systemPrompt &&
      ctx.replaceTemplateVariables(appConfig.systemPrompt),
    system ||
      ctx.replaceTemplateVariables(
        assistantTemplate(DEFAULT_SYSTEM_PROMPT, appConfig),
      ),
  ]
    .filter(Boolean)
    .join('\n\n');

  // archive#1834: an unattended invocation has no approval channel, so the
  // gate would deny every non-autoApproved tool. The authenticated caller
  // NAMING the tools in the request body is the consent artifact for this
  // invocation — treat that explicit list as the autoApprove grant. Policy
  // (config-protection) and the other gate checks still apply upstream of
  // the autoApprove match.
  const invokeHooks = createAgentHooks({
    spec: {
      name: 'invoke',
      prompt: '',
      tools: { autoApprove: filteredTools.map((tool) => tool.name) },
    } as AgentSpec,
    appConfig,
    configLoader: ctx.configLoader,
    agentFixedTokens: new Map(),
    memoryAdapters: new Map(),
    agentPolicyService: getAgentPolicyService(ctx.logger),
    toolNameMapping: ctx.toolNameMapping,
    logger: ctx.logger,
  });

  const tempAgent = await ctx.framework.createTempAgent({
    purpose: 'agent-run',
    name: `invoke-${Date.now()}`,
    instructions,
    model: mainModel,
    tools: filteredTools,
    maxSteps,
    hooks: invokeHooks,
  });
  requireCurrentRuntimeConfiguration(ctx, configurationLease);

  const { visual } = payload;
  if (visual) {
    visual.check();
    visual.signal.throwIfAborted();
  }
  const generate = visual
    ? tempAgent.generateVisualAnswer?.bind(tempAgent)
    : undefined;
  if (visual && !generate)
    throw new Error('This framework does not support visual questions.');
  const tempConversationId = `invoke-${Date.now()}`;
  const { value: textResult, runId } = await executeNativeInvocation(
    ctx.orchestrationEventStore.nativeInvocationStarter(),
    { kind: 'global-invoke', sourceId: 'global' },
    async () => {
      const options = {
        conversationId: tempConversationId,
        userId: INVOKE_GLOBAL_SERVICE_PRINCIPAL.id,
      };
      const generated =
        visual && generate
          ? await generate(prompt, visual.frames, {
              ...options,
              signal: visual.signal,
            })
          : await tempAgent.generateText(prompt, options);
      requireCurrentRuntimeConfiguration(ctx, configurationLease);
      return generated;
    },
  );

  visual?.check();
  if (!schema) {
    return {
      success: true,
      response: textResult.text,
      usage: textResult.usage,
      steps: textResult.steps?.length || 0,
      runId,
    };
  }

  let objectResult: {
    object: unknown;
    usage?: {
      promptTokens?: number;
      completionTokens?: number;
      totalTokens?: number;
    };
  };
  let structureRunId: string;
  try {
    const structureAgent = await ctx.framework.createTempAgent({
      purpose: 'agent-run',
      name: `invoke-structure-${Date.now()}`,
      instructions: 'Format the provided information as structured JSON.',
      model: fastModel || mainModel,
      tools: [],
      maxSteps: 1,
    });
    requireCurrentRuntimeConfiguration(ctx, configurationLease);

    const structured = await executeNativeInvocation(
      ctx.orchestrationEventStore.nativeInvocationStarter(),
      { kind: 'global-structure', sourceId: 'global' },
      async () => {
        if (!structureAgent.generateObject)
          throw new Error('The runtime does not support structured output.');
        const generated = await structureAgent.generateObject(
          `${textResult.text}\n\nFormat the above information as structured JSON.`,
          {
            structuredOutputSchema: jsonSchema(schema),
            conversationId: tempConversationId,
            userId: INVOKE_GLOBAL_SERVICE_PRINCIPAL.id,
          },
        );
        requireCurrentRuntimeConfiguration(ctx, configurationLease);
        return generated;
      },
    );
    objectResult = {
      object: structured.value.object,
      usage: structured.value.usage,
    };
    structureRunId = structured.runId;
  } catch (error) {
    if (error instanceof NativeInvocationPartialError) throw error;
    if (error instanceof NativeInvocationIndeterminateError) {
      throw new NativeInvocationPartialError(
        runId,
        [error.runId],
        'indeterminate',
      );
    }
    throw new NativeInvocationPartialError(runId, [], 'not_started');
  }

  return {
    success: true,
    response: objectResult.object,
    usage: {
      promptTokens:
        (textResult.usage?.promptTokens || 0) +
        (objectResult.usage?.promptTokens || 0),
      completionTokens:
        (textResult.usage?.completionTokens || 0) +
        (objectResult.usage?.completionTokens || 0),
      totalTokens:
        (textResult.usage?.totalTokens || 0) +
        (objectResult.usage?.totalTokens || 0),
    },
    steps: textResult.steps?.length || 0,
    runId,
    relatedRunIds: [structureRunId],
  };
}
