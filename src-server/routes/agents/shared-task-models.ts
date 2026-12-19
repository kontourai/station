import { isDeepStrictEqual } from 'node:util';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { isStationAgentIdentity } from '@kontourai/station-contracts/agent-identity';
import type { Context } from 'hono';
import { z } from 'zod/v3';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { installedSharedOllamaModels } from '../../runtime/frameworks/shared-ollama.js';
import { agentDefinitionFingerprint } from '../../services/agents/agent-definition-fingerprint.js';
import type { AgentService } from '../../services/agents/agent-service.js';
import type { SharedComputeGenerations } from '../../services/orchestration/shared-compute-generations.js';
import { ToolLibraryRefusal } from '../../services/plugins/tool-library-service.js';
import { sharedModelProvider } from '../../services/projects/task-room-shared-agent.js';
import type { ToolLibraryRouteDeps } from '../tool-library.js';

export const sharedModelChange = z
  .object({
    projectId: z.string().min(1),
    project: z.string().min(1),
    principalId: z.string().min(1),
    definitionFingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    expectedExecution: z.record(z.unknown()),
    allowedModelIds: z
      .array(z.string().min(1).max(256))
      .min(1)
      .max(160)
      .refine((ids) => new Set(ids).size === ids.length)
      .nullable(),
  })
  .strict();

export interface SharedModelEditPorts {
  actor: ToolLibraryRouteDeps['actor'];
  /** Undefined unless this personal host currently offers shared requests. */
  generation(): number | undefined;
  providers: Pick<IStorageAdapter, 'listProviderConnections'>;
  generations():
    | Pick<SharedComputeGenerations, 'capture' | 'current'>
    | undefined;
}

function changed(): never {
  throw new ToolLibraryRefusal(
    'conflict',
    'Shared models or agent settings changed. Reopen the agent and try again.',
  );
}

// Replacing a list never changes the personal binding. Removing it must
// also work with an offline model, missing connection or unsupported engine.
export async function prepareSharedModelChange(
  ports: SharedModelEditPorts | undefined,
  agents: AgentService,
  c: Context,
  slug: string,
  input: z.infer<typeof sharedModelChange>,
) {
  const epoch = ports?.generation();
  if (!ports || epoch === undefined || isStationAgentIdentity(slug))
    throw new ToolLibraryRefusal(
      'forbidden',
      'Shared Task agents are unavailable.',
    );
  const { allowedModelIds: selected, project, projectId } = input;
  const authorize = async () => {
    const actor = await ports.actor(c, project);
    if (
      c.req.raw.signal.aborted ||
      epoch !== ports.generation() ||
      !actor.access.station.operator ||
      actor.access.principalId !== input.principalId ||
      !actor.canManageAgents ||
      actor.project?.id !== projectId ||
      actor.project.slug !== project ||
      agents.isPluginOwnedAgent(slug)
    )
      throw new ToolLibraryRefusal(
        'forbidden',
        'Operator access to this Project is required.',
      );
  };
  function reviewed(spec: AgentSpec) {
    if (
      spec.project !== project ||
      !spec.execution?.sharedTurns ||
      !isDeepStrictEqual(spec.execution, input.expectedExecution) ||
      agentDefinitionFingerprint(spec, slug) !== input.definitionFingerprint
    )
      changed();
    return spec.execution;
  }

  await authorize();
  const current = await agents.findAgent(slug);
  if (!current) changed();
  reviewed(current);
  // No network request while holding the Agent file lock.
  let ready: (() => boolean) | undefined;
  if (selected) {
    const provider = sharedModelProvider(ports.providers, current, selected);
    const generations = ports.generations();
    const saved =
      provider && generations?.capture('provider', provider.id, provider);
    const agent = generations?.capture('agent', slug, current);
    if (!saved || !agent || !generations || agent.epoch !== saved.epoch)
      changed();
    const installed = await installedSharedOllamaModels(c.req.raw.signal);
    if (!selected.every((tag) => installed.has(tag)))
      throw new ToolLibraryRefusal(
        'conflict',
        'A selected model is unavailable. Refresh models and try again.',
      );
    ready = () => generations.current(agent) && generations.current(saved);
  }
  return async (stored: AgentSpec) => {
    await authorize();
    const execution = reviewed(stored);
    const { sharedTurns, ...personal } = execution;
    if (!selected) return personal;
    if (
      !ready?.() ||
      !sharedTurns ||
      isDeepStrictEqual(sharedTurns.allowedModelIds, selected)
    )
      changed();
    return {
      ...personal,
      sharedTurns: { ...sharedTurns, allowedModelIds: selected },
    };
  };
}
