import { createHash } from 'node:crypto';
import {
  AGENT_SHARED_TURNS_VERSION,
  type AgentSpec,
} from '@kontourai/station-contracts/agent';
import {
  agentId,
  isStationAgentIdentity,
} from '@kontourai/station-contracts/agent-identity';
import type { AgentSharedRequestsIssue } from '@kontourai/station-contracts/enriched-agent';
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
import { principalKind } from '../identity/principal-kinds.js';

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

type SavedConnection = ReturnType<
  IStorageAdapter['listProviderConnections']
>[number];

type SharedModelDecision =
  | { provider: z.infer<typeof localOllama>; refusal?: undefined }
  | { provider?: undefined; refusal: AgentSharedRequestsIssue };

/**
 * The one decision on whether an Agent may serve these models to a shared
 * Task. The strict connection schema decides; a refusal only explains it.
 */
function decideSharedModels(
  providers: Pick<IStorageAdapter, 'listProviderConnections'>,
  spec: AgentSpec,
  models: readonly string[],
): SharedModelDecision {
  const execution = spec.execution;
  if (execution?.agentConnectionId !== undefined) return { refusal: 'engine' };
  if (
    execution?.credentialProfileRef != null ||
    execution?.modelOptions ||
    execution?.runtimeOptions
  )
    return { refusal: 'agent-options' };
  if (
    !spec.prompt?.trim() ||
    !isWellFormedUnicode(spec.prompt) ||
    Buffer.byteLength(spec.prompt) > 32 * 1024
  )
    return { refusal: 'instructions' };
  const id = execution?.modelConnectionId;
  if (!id || id.trim() !== id) return { refusal: 'provider-missing' };
  if (!models.length) return { refusal: 'model-name' };
  const matches = providers
    .listProviderConnections()
    .filter((row) => row.id === id);
  const [row] = matches;
  if (!row) return { refusal: 'provider-missing' };
  if (matches.length !== 1) return { refusal: 'provider-duplicate' };
  const provider = localOllama.safeParse(row);
  if (!provider.success) return { refusal: explainProvider(row) };
  const preferred = provider.data.config.defaultModel;
  if (
    !models.every(
      (model) =>
        /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/.test(model) &&
        !/[:-]cloud$/i.test(model),
    )
  )
    return { refusal: 'model-name' };
  if (preferred !== undefined && models.some((model) => model !== preferred))
    return { refusal: 'default-model' };
  return { provider: provider.data };
}

/** Only for a connection the schema refused, most basic cause first. */
function explainProvider(row: SavedConnection): AgentSharedRequestsIssue {
  if (row.type !== 'ollama') return 'provider-type';
  if (row.enabled !== true) return 'provider-off';
  if (!row.capabilities?.includes('llm')) return 'provider-capability';
  const address = row.config?.baseUrl;
  if (address !== undefined && address !== DEFAULT_OLLAMA_BASE_URL)
    return 'provider-address';
  return 'provider-settings';
}

/** Setup and execution must agree on the exact local connection. */
export function sharedModelProvider(
  ...args: Parameters<typeof decideSharedModels>
) {
  return decideSharedModels(...args).provider;
}

/**
 * Why no model on the saved list can be served. A list that works for even one
 * model has no issue. Absence is not readiness: installed models, audience,
 * plugin ownership and approvals are checked when a request is made.
 * `connections` is one snapshot for a whole request, or null when the saved
 * connections could not be read.
 */
export function sharedRequestsIssue(
  connections: readonly SavedConnection[] | null,
  spec: AgentSpec,
): AgentSharedRequestsIssue | undefined {
  const models = spec.execution?.sharedTurns?.allowedModelIds;
  if (!models) return;
  if (!connections) return 'provider-unreadable';
  const providers = { listProviderConnections: () => [...connections] };
  const refusals: AgentSharedRequestsIssue[] = [];
  // Each request names one model, so each is decided on its own.
  for (const one of models.length ? models.map((model) => [model]) : [[]]) {
    const { refusal } = decideSharedModels(providers, spec, one);
    if (!refusal) return;
    refusals.push(refusal);
  }
  // Changing the default makes a listed model work. Prefer the reason with
  // that fix, whatever order the list was saved in.
  return refusals.includes('default-model') ? 'default-model' : refusals[0];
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
    // v2 (RD-7): any person member, however they signed in, is held to the
    // same Project role; the operator and other Stations never come here.
    if (!initial || principalKind(initial.principal.id) !== 'person') return;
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
