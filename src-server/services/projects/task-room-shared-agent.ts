import { createHash } from 'node:crypto';
import {
  AGENT_SHARED_TURNS_VERSION,
  type AgentSpec,
} from '@kontourai/station-contracts/agent';
import {
  agentId,
  isStationAgentIdentity,
} from '@kontourai/station-contracts/agent-identity';
import type {
  ProjectMembershipScope,
  ProjectMemberView,
} from '@kontourai/station-contracts/project-membership';
import { isWellFormedUnicode } from '@kontourai/station-contracts/task-graph';
import { z } from 'zod/v3';
import { DEFAULT_OLLAMA_BASE_URL } from '../../constants.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { agentAudienceAdmits } from '../agents/agent-audience.js';
import { agentDefinitionFingerprint } from '../agents/agent-definition-fingerprint.js';
import type { AgentService } from '../agents/agent-service.js';
import { isDeploymentAccountPrincipalId } from '../identity/deployment-authentication-service.js';

import type { SharedComputeGenerations } from '../orchestration/shared-compute-generations.js';

export interface SharedAgentSelection {
  readonly expectedActorId: string;
  readonly scope: ProjectMembershipScope;
  readonly taskId: string;
  readonly taskCreatedAt: string;
  readonly shareId: string;
  readonly agentId: string;
  readonly modelId: string;
}

// FileStorageAdapter validates the list, not the provider-specific configuration.
const localOllama = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    type: z.literal('ollama'),
    enabled: z.literal(true),
    capabilities: z
      .array(z.enum(['llm', 'embedding', 'vectordb']))
      .refine((entries) => entries.includes('llm')),
    config: z
      .object({
        baseUrl: z.literal(DEFAULT_OLLAMA_BASE_URL).optional(),
        // Connections saves this preference even for a single installed model.
        // It can corroborate an explicit selection, never fill one in.
        defaultModel: z.string().optional(),
      })
      .strict(),
  })
  .strict();

/** Setup and execution must agree on the exact local connection. */
export function sharedModelProvider(
  providers: Pick<IStorageAdapter, 'listProviderConnections'>,
  spec: AgentSpec,
  models: readonly string[],
) {
  const execution = spec.execution;
  const id = execution?.modelConnectionId;
  if (
    !spec.prompt?.trim() ||
    !isWellFormedUnicode(spec.prompt) ||
    Buffer.byteLength(spec.prompt) > 32 * 1024 ||
    !execution ||
    !id ||
    id.trim() !== id ||
    execution.agentConnectionId !== undefined ||
    execution.credentialProfileRef != null ||
    execution.modelOptions ||
    execution.runtimeOptions ||
    !models.length
  )
    return;
  const matches = providers
    .listProviderConnections()
    .filter((row) => row.id === id);
  if (matches.length !== 1) return;
  const provider = localOllama.safeParse(matches[0]);
  if (!provider.success) return;
  const preferred = provider.data.config.defaultModel;
  if (
    models.every(
      (model) =>
        /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/.test(model) &&
        !/[:-]cloud$/i.test(model) &&
        (preferred === undefined || preferred === model),
    )
  )
    return provider.data;
}

/**
 * Compare the exact files approved by the Station before retaining a request.
 * No model inventory, provider effect or permission to run follows from this.
 */
export async function inspectSharedAgentConfiguration(
  ...args: Parameters<typeof resolveSharedAgentConfiguration>
) {
  return (await resolveSharedAgentConfiguration(...args))?.approval;
}

// The instructions are for one private invocation only. Never include them in
// a reservation, readiness response, or a member-visible capability.
export async function resolveSharedAgentConfiguration(
  sources: {
    agents: Pick<
      AgentService,
      'findAgent' | 'isPluginOwnedAgent' | 'assertMayWork'
    >;
    providers: Pick<IStorageAdapter, 'listProviderConnections'>;
    generations: Pick<SharedComputeGenerations, 'capture' | 'current'>;
  },
  selection: SharedAgentSelection,
  currentMember: () => ProjectMemberView | undefined,
) {
  try {
    const initial = currentMember();
    if (!initial || !isDeploymentAccountPrincipalId(initial.principal.id))
      return;
    const slug = agentId(selection.agentId);
    if (isStationAgentIdentity(slug) || sources.agents.isPluginOwnedAgent(slug))
      return;
    // A held Agent offers no shared answers. The throw reads as unavailable.
    sources.agents.assertMayWork(slug);
    const spec = await sources.agents.findAgent(slug);
    const member = currentMember();
    if (
      !spec ||
      !member ||
      member.revision !== initial.revision ||
      sources.agents.isPluginOwnedAgent(slug) ||
      spec.project !== selection.scope.localProjectSlug ||
      !agentAudienceAdmits(spec, {
        kind: 'member',
        admissions: () => [
          { ...member, projectSlug: selection.scope.localProjectSlug },
        ],
      })
    )
      return;

    const execution = spec.execution;
    const policy = execution?.sharedTurns;
    const model = selection.modelId;
    if (
      policy?.version !== AGENT_SHARED_TURNS_VERSION ||
      policy.mode !== 'model-only' ||
      !policy.allowedModelIds.includes(model)
    )
      return;
    const provider = sharedModelProvider(sources.providers, spec, [model]);
    if (!provider) return;
    const connectionId = provider.id;
    const agent = sources.generations.capture('agent', slug, spec);
    const compute = sources.generations.capture(
      'provider',
      connectionId,
      provider,
    );
    if (
      !agent ||
      !compute ||
      agent.epoch !== compute.epoch ||
      !sources.generations.current(agent) ||
      !sources.generations.current(compute)
    )
      return;

    // The authored definition intentionally excludes execution. Bind the
    // approved selection independently, without retaining provider secrets.
    const computeDigest = createHash('sha256')
      .update(
        JSON.stringify([
          policy.version,
          policy.mode,
          policy.allowedModelIds,
          model,
          connectionId,
          execution?.modelId,
          provider,
        ]),
      )
      .digest('hex');
    return {
      instructions: spec.prompt,
      approval: {
        memberRevision: member.revision,
        agent,
        compute,
        definitionFingerprint: agentDefinitionFingerprint(spec, slug),
        computeDigest,
      },
    };
  } catch {
    // No fallback to personal settings when authoritative reads fail.
    return undefined;
  }
}
