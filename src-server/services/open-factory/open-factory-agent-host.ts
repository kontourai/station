import {
  agentId,
  isStationAgentIdentity,
} from '@kontourai/station-contracts/agent-identity';
import {
  OPEN_FACTORY_LOCAL_ENGINE,
  type OpenFactoryAgentReceipt,
  type OpenFactoryLocalMapping,
  type OpenFactoryStageHostView,
  type OpenFactoryStageOutput,
} from '@kontourai/station-contracts/open-factory-run';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { installedLocalOllamaInventory } from '../../runtime/frameworks/shared-ollama.js';
import type { AgentService } from '../agents/agent-service.js';
import { sendFactoryTurn } from '../orchestration/open-factory-session.js';
import type { SharedComputeGenerations } from '../orchestration/shared-compute-generations.js';
import { localOllama } from '../projects/task-room-shared-agent.js';
import { digestOfValue } from './open-factory-review-host.js';
import type { RunRecord } from './open-factory-run-view.js';

export const LOCAL_HOST: OpenFactoryStageHostView = {
  id: OPEN_FACTORY_LOCAL_ENGINE,
  version: '1',
  label: 'Project agent on local Ollama',
  runsModel: true,
  guarantees: {
    network: 'local-ollama',
    filesystem: 'git-objects-read-only',
    executesRepositoryCode: false,
    tools: 'none',
  },
  limitations: [
    'Only the local agent instructions, worker and stage text, selected Task brief, change facts, previous results and human answers enter the model context.',
    'No tools, skills, execution of repository code or external model connections. Trust the local Ollama server and its installed model.',
    'Model output is advisory. Only the operator can answer a human gate.',
  ],
};
export interface LocalAgentBinding {
  receipt: OpenFactoryAgentReceipt;
  instructions: string;
  current(): boolean;
}
export type LocalAgentResolver = (
  project: string,
  choice: OpenFactoryLocalMapping,
) => Promise<LocalAgentBinding | undefined>;
export function factoryAgentResolver(sources: {
  agents: Pick<AgentService, 'findAgent' | 'isPluginOwnedAgent'>;
  providers: Pick<IStorageAdapter, 'listProviderConnections'>;
  generations: Pick<SharedComputeGenerations, 'capture' | 'current'>;
}): LocalAgentResolver {
  return async (project, choice) => {
    const slug = agentId(choice.agentId);
    if (isStationAgentIdentity(slug) || sources.agents.isPluginOwnedAgent(slug))
      return;
    const spec = await sources.agents.findAgent(slug);
    const execution = spec?.execution;
    const connectionId = execution?.modelConnectionId;
    if (
      !spec?.prompt?.trim() ||
      Buffer.byteLength(spec.prompt) > 32768 ||
      spec.project !== project ||
      !connectionId ||
      (execution.modelId != null && execution.modelId !== choice.modelId) ||
      execution.agentConnectionId != null ||
      execution.credentialProfileRef != null ||
      execution.modelOptions ||
      execution.runtimeOptions
    )
      return;
    const matches = sources.providers
      .listProviderConnections()
      .filter((x) => x.id === connectionId);
    const provider = localOllama.safeParse(matches[0]);
    if (
      matches.length !== 1 ||
      !provider.success ||
      (provider.data.config.defaultModel !== undefined &&
        provider.data.config.defaultModel !== choice.modelId)
    )
      return;
    const agent = sources.generations.capture('agent', slug, spec);
    const compute = sources.generations.capture(
      'provider',
      connectionId,
      provider.data,
    );
    if (!agent || !compute || agent.epoch !== compute.epoch) return;
    const current = () =>
      !sources.agents.isPluginOwnedAgent(slug) &&
      sources.generations.current(agent) &&
      sources.generations.current(compute);
    const modelDigest = (
      await installedLocalOllamaInventory(AbortSignal.timeout(5000))
    ).get(choice.modelId);
    if (
      !modelDigest ||
      !/^(?:sha256:)?[0-9a-f]{64}$/.test(modelDigest) ||
      !current()
    )
      return;
    return {
      receipt: {
        ...choice,
        connectionId,
        configurationDigest: digestOfValue({ agent, compute }),
        modelDigest,
      },
      instructions: spec.prompt,
      current,
    };
  };
}

export async function executeFactoryStage(
  run: RunRecord,
  binding: LocalAgentBinding,
  files: ReadonlyMap<string, Uint8Array>,
  facts: OpenFactoryStageOutput,
  subject: { title: string; description: string } | undefined,
  signal: AbortSignal,
  current: () => boolean,
) {
  const stage = run.plan.stages.find((x) => x.name === facts.stage);
  const worker = run.plan.workers.find((x) => x.name === facts.worker);
  if (!stage || !worker) throw new Error('Unknown stage.');
  const read = (name: string) => {
    const bytes = files.get(name);
    if (!bytes) throw new Error('Missing bound file.');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  };
  const prompt = JSON.stringify({
    worker: read(worker.file),
    stage: stage.name,
    instructions:
      stage.prompt.source === 'inline'
        ? stage.prompt.text
        : read(stage.prompt.file),
    inputs: stage.inputs,
    outputs: stage.outputs,
    reviewDigest: run.reviewDigest,
    subject,
    change: run.change,
    history: facts.received.priorOutputs.map((x) => ({
      stage: x.stage,
      text: run.outputs[`${x.stage}#${x.attempt}`]?.inference?.text,
    })),
    responses: facts.received.humanResponses,
  });
  const result = await sendFactoryTurn({
    sessionId: `factory-${run.id}`,
    instructions: binding.instructions,
    modelId: binding.receipt.modelId,
    prompt,
    signal,
    current: () => current() && binding.current(),
  });
  const output: OpenFactoryStageOutput = {
    ...facts,
    host: { id: LOCAL_HOST.id, version: LOCAL_HOST.version },
    runsModel: true,
    // Delivery is observable. Compliance with the instructions is not.
    promptFollowed: false,
    promptSent: true,
    inference: {
      ...result,
      text: redactSecrets(result.text),
      agentId: binding.receipt.agentId,
      modelId: binding.receipt.modelId,
      inputDigest: digestOfValue(prompt),
    },
  };
  return output;
}
