/**
 * #5869: the one stepped-engine check production composes, shared by the
 * automation runtime (when a run starts and before each later step), the
 * rule routes (when a rule is written) and the proposal routes (when an
 * agent proposes one and when a person confirms it), so all give the same
 * answer.
 *
 * Nothing here accepts an address or a credential. The Agent's model
 * provider is found by the resolver Station's own engine uses for it
 * (`resolveManagedModelBinding`), among the providers a person saved
 * (`ProviderService.listProviderConnections`), and its client is built by
 * the provider factory every other reader uses (`createLLMProvider`).
 */
import { createHash } from 'node:crypto';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { createLLMProvider } from '../../providers/connection-factories.js';
import { runAsStationServer } from '../../security/station-server-scope.js';
import {
  createSteppedEngine,
  type SteppedEngine,
} from '../../services/automation/stepped-engine.js';
import { AgentCatalogRefreshingError } from '../../services/execution-target/execution-target-resolver.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { resolveTaskDispatchAgentStart } from '../../tools/station-control-delegation.js';
import { resolveManagedModelBinding } from '../plugins/runtime-provider-resolution.js';

/** The parts of the route context the check reads. */
export interface SteppedEngineSource {
  orchestrationService: OrchestrationService;
  projectService: {
    listProjects(): ReadonlyArray<{
      readonly id: string;
      readonly slug: string;
    }>;
  };
  configLoader: { loadAgent(slug: string): Promise<AgentSpec> };
  /** The current app config: a default provider is changed while running. */
  getLiveAppConfig(): Pick<
    AppConfig,
    'defaultLLMProvider' | 'defaultModel' | 'region'
  >;
  providerService: { listProviderConnections(): ProviderConnectionConfig[] };
  modelCatalog?: Parameters<
    typeof resolveManagedModelBinding
  >[1]['modelCatalog'];
}

/** Keys sorted at every level, so one saved provider has one digest. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  return value;
}

/**
 * A digest of what a saved provider answers from: its type and its saved
 * settings (address, region, credentials). Kept only to tell that the
 * provider a run started on was edited; the settings cannot be read back
 * from it and it is never logged.
 */
function savedProviderDigest(connection: ProviderConnectionConfig): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        canonical({ type: connection.type, config: connection.config ?? {} }),
      ),
    )
    .digest('hex');
}

const composed = new WeakMap<OrchestrationService, SteppedEngine>();

export function composeSteppedEngine(
  source: SteppedEngineSource,
): SteppedEngine {
  const existing = composed.get(source.orchestrationService);
  if (existing) return existing;
  const saved = (id: string) =>
    source.providerService
      .listProviderConnections()
      .find((connection) => connection.id === id);
  const engine = createSteppedEngine({
    // The dispatch's own start resolution, in this Station's Environment:
    // the engine judged is the one a run would start on, and never one
    // chosen later or elsewhere. An Agent bound to no engine connection
    // runs on Station's own engine.
    resolveEngine: async (input) => {
      const start = await runAsStationServer(() =>
        resolveTaskDispatchAgentStart(input, source.orchestrationService),
      );
      return {
        provider: start.provider,
        stationEngine: typeof start.metadata.connectionId !== 'string',
      };
    },
    refreshing: (error) => error instanceof AgentCatalogRefreshingError,
    projectSlug: (projectId) => {
      try {
        return source.projectService
          .listProjects()
          .find(({ id, slug }) => id === projectId || slug === projectId)?.slug;
      } catch {
        return undefined;
      }
    },
    engines: () => source.orchestrationService.steppedAutomationEngines(),
    engineName: (provider) =>
      source.orchestrationService.engineDisplayName(provider),
    agentModelProvider: async (agentId) => {
      const binding = await resolveManagedModelBinding(
        await source.configLoader.loadAgent(agentId),
        {
          appConfig: source.getLiveAppConfig(),
          listProviderConnections: () =>
            source.providerService.listProviderConnections(),
          modelCatalog: source.modelCatalog,
        },
      );
      const connection = binding.providerConnection;
      return {
        id: connection.id,
        type: connection.type,
        name: connection.name || connection.id,
        digest: savedProviderDigest(connection),
        modelId: binding.modelId,
      };
    },
    savedModelProvider: (id) => {
      const connection = saved(id);
      return connection
        ? {
            type: connection.type,
            enabled: connection.enabled !== false,
            digest: savedProviderDigest(connection),
            client: () => createLLMProvider(connection) ?? undefined,
          }
        : undefined;
    },
    agentInstructions: async (agentId) => {
      const prompt = (await source.configLoader.loadAgent(agentId)).prompt;
      return typeof prompt === 'string' && prompt.trim()
        ? prompt.trim()
        : undefined;
    },
  });
  composed.set(source.orchestrationService, engine);
  return engine;
}
