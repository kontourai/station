import { createHash } from 'node:crypto';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { isConnectionUsable } from '@kontourai/station-contracts/connection-usability';
import { classifyManagedModelBinding } from '@kontourai/station-contracts/managed-model-binding';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { DEFAULT_OLLAMA_BASE_URL } from '../../constants.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { createLLMProvider } from '../../providers/connection-factories.js';
import {
  resolveExactModelSelector,
  type SafeModelCatalog,
  safeListModelCatalog,
} from '../../providers/llm/model-catalog.js';
import type { ILLMProvider } from '../../providers/llm/model-provider-types.js';
import { providerOps } from '../../telemetry/metrics.js';
import { createLogger } from '../../utils/logger.js';
import { boundConnectionUnusableMessage } from './bound-connection-usability.js';
import { LaunchabilityRevision } from './launchability-revision.js';
import { ModelNotOfferedError } from './model-not-offered-error.js';
import { ModelProviderAmbiguousError } from './model-provider-ambiguous-error.js';
import { settleCredentialRevision } from './provider-format-evidence.js';

const logger = createLogger({ name: 'provider-service' });

const INVALID_PROVIDER_FINGERPRINT = 'station:invalid-provider-config';

function providerFingerprint(serialized: string): string {
  return createHash('sha256').update(serialized).digest('hex');
}

export interface ProviderLaunchabilitySnapshot {
  revision: number;
  connections: ProviderConnectionConfig[];
}

/**
 * Types whose "identity" is meaningfully a host:port endpoint rather than an
 * opaque credential blob. Ollama is the only one wired up today (archive#191 R5) —
 * Bedrock is a plausible future candidate (region + profile identity) but is
 * deliberately not implemented here; the issue scoped this to Ollama only.
 */
const HOST_IDENTIFIED_PROVIDER_TYPES: Record<string, string> = {
  ollama: DEFAULT_OLLAMA_BASE_URL,
};

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').toLowerCase();
}

/**
 * Human-readable label derived generically from a provider `type` string
 * (e.g. `'ollama'` -> `'Ollama'`), used in dedup-conflict messaging (archive#191
 * code-review M2). Must not hardcode any single provider name: this is what
 * `HOST_IDENTIFIED_PROVIDER_TYPES` above is explicitly designed to grow
 * beyond Ollama, and a hardcoded message would go stale for the next type
 * added there.
 */
export function providerTypeLabel(type: string): string {
  return type
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ');
}

export class ProviderService {
  private readonly launchabilityRevision = new LaunchabilityRevision();
  private providerConnectionsFingerprint: string | undefined;

  constructor(
    private storageAdapter: IStorageAdapter,
    private getAppConfig: () => Promise<AppConfig>,
  ) {}

  listProviderConnections(): ProviderConnectionConfig[] {
    return this.storageAdapter.listProviderConnections();
  }

  async resolveModelFailovers(primaryId: string) {
    const configured = (await this.getAppConfig()).modelConnectionFallbacks;
    const ids =
      configured && Object.hasOwn(configured, primaryId)
        ? configured[primaryId]
        : undefined;
    if (!Array.isArray(ids)) return [];
    const connections = new Map(
      this.listProviderConnections().map((entry) => [entry.id, entry]),
    );
    return [...new Set(ids.slice(0, 8))].flatMap((id) => {
      const connection = id !== primaryId ? connections.get(id) : undefined;
      const modelId = connection?.config.defaultModel;
      return connection?.enabled &&
        connection.capabilities.includes('llm') &&
        isConnectionUsable(connection) &&
        typeof modelId === 'string' &&
        modelId.trim()
        ? [{ connection, modelId: modelId.trim() }]
        : [];
    });
  }

  async saveProviderConnection(
    config: ProviderConnectionConfig,
  ): Promise<void> {
    this.synchronizeProviderConnectionsFingerprint();
    // The credential revision moves with the key whichever writer saves it, so
    // answers taken under the old key can never describe the new one.
    const previous = this.storageAdapter
      .listProviderConnections()
      .find((candidate) => candidate.id === config.id);
    await this.storageAdapter.saveProviderConnection(
      config.type === 'openai-compat'
        ? {
            ...config,
            config: settleCredentialRevision(previous?.config, config.config),
          }
        : config,
    );
    this.providerConnectionsFingerprint = this.currentProviderFingerprint();
    this.launchabilityRevision.commit();
    providerOps.add(1, { op: 'register', type: config.type });
  }

  /**
   * Change one stored provider as it is stored once the provider file's lock is
   * held. `update` sees that fresh record, never one read before the wait, and
   * returns what to store or `undefined` to store nothing. Resolves to whether
   * a record was written.
   */
  async updateProviderConnection(
    id: string,
    update: (
      current: ProviderConnectionConfig | undefined,
    ) => ProviderConnectionConfig | undefined,
  ): Promise<boolean> {
    this.synchronizeProviderConnectionsFingerprint();
    let type = 'unknown';
    const written = await this.storageAdapter.updateProviderConnection(
      id,
      (current) => {
        const next = update(current);
        if (!next) return undefined;
        type = next.type;
        return next.type === 'openai-compat'
          ? {
              ...next,
              config: settleCredentialRevision(current?.config, next.config),
            }
          : next;
      },
    );
    if (!written) return false;
    this.providerConnectionsFingerprint = this.currentProviderFingerprint();
    this.launchabilityRevision.commit();
    providerOps.add(1, { op: 'register', type });
    return true;
  }

  getLaunchabilityRevision(): number {
    this.synchronizeProviderConnectionsFingerprint();
    return this.launchabilityRevision.getLaunchabilityRevision();
  }

  captureLaunchabilitySnapshot(): ProviderLaunchabilitySnapshot {
    let serialized: string;
    try {
      serialized = JSON.stringify(
        this.storageAdapter.listProviderConnections(),
      );
    } catch (error) {
      this.recordInvalidProviderFingerprint();
      throw error;
    }
    this.synchronizeProviderFingerprint(providerFingerprint(serialized));
    return {
      revision: this.launchabilityRevision.getLaunchabilityRevision(),
      connections: JSON.parse(serialized) as ProviderConnectionConfig[],
    };
  }

  private currentProviderFingerprint(): string {
    return providerFingerprint(
      JSON.stringify(this.storageAdapter.listProviderConnections()),
    );
  }

  private synchronizeProviderConnectionsFingerprint(): void {
    let fingerprint: string;
    try {
      fingerprint = this.currentProviderFingerprint();
    } catch (error) {
      this.recordInvalidProviderFingerprint();
      throw error;
    }
    this.synchronizeProviderFingerprint(fingerprint);
  }

  private recordInvalidProviderFingerprint(): void {
    if (this.providerConnectionsFingerprint !== INVALID_PROVIDER_FINGERPRINT) {
      this.providerConnectionsFingerprint = INVALID_PROVIDER_FINGERPRINT;
      this.launchabilityRevision.commit();
    }
  }

  private synchronizeProviderFingerprint(fingerprint: string): void {
    if (this.providerConnectionsFingerprint === undefined) {
      this.providerConnectionsFingerprint = fingerprint;
      return;
    }
    if (this.providerConnectionsFingerprint === fingerprint) return;
    this.providerConnectionsFingerprint = fingerprint;
    this.launchabilityRevision.commit();
  }

  onLaunchabilityChange(listener: (revision: number) => void): () => void {
    return this.launchabilityRevision.onLaunchabilityChange(listener);
  }

  /**
   * Identity-based duplicate check used only on create: for host-identified
   * provider types (Ollama today), a second enabled connection pointing at
   * the same normalized `baseUrl` is considered the same connection. Returns
   * the existing conflicting connection, or `undefined` when there is no
   * conflict. PUT/update is never checked — a connection is allowed to keep
   * its own identity when edited.
   */
  findDuplicateConnection(
    type: string,
    config: Record<string, unknown>,
  ): ProviderConnectionConfig | undefined {
    const defaultBaseUrl = HOST_IDENTIFIED_PROVIDER_TYPES[type];
    if (defaultBaseUrl === undefined) {
      return undefined;
    }

    const rawBaseUrl =
      typeof config.baseUrl === 'string' && config.baseUrl.trim()
        ? config.baseUrl
        : defaultBaseUrl;
    const candidateBaseUrl = normalizeBaseUrl(rawBaseUrl);

    return this.storageAdapter.listProviderConnections().find((connection) => {
      if (connection.type !== type || !connection.enabled) {
        return false;
      }
      const existingRawBaseUrl =
        typeof connection.config?.baseUrl === 'string' &&
        connection.config.baseUrl.trim()
          ? connection.config.baseUrl
          : defaultBaseUrl;
      return normalizeBaseUrl(existingRawBaseUrl) === candidateBaseUrl;
    });
  }

  async deleteProviderConnection(id: string): Promise<void> {
    this.synchronizeProviderConnectionsFingerprint();
    const existing = this.storageAdapter
      .listProviderConnections()
      .find((c) => c.id === id);
    await this.storageAdapter.deleteProviderConnection(id);
    this.providerConnectionsFingerprint = this.currentProviderFingerprint();
    this.launchabilityRevision.commit();
    providerOps.add(1, { op: 'remove', type: existing?.type ?? 'unknown' });
  }

  async checkHealth(
    provider: ILLMProvider,
    _providerType: string,
  ): Promise<boolean> {
    const healthy = (await provider.healthCheck?.()) ?? false;
    providerOps.add(1, {
      op: 'health',
      status: healthy ? 'healthy' : 'unhealthy',
    });
    return healthy;
  }

  async resolveProvider(opts: {
    conversationProviderId?: string;
    conversationModel?: string;
    projectSlug?: string;
    /**
     * archive#1288: a lone `conversationModel` (no `conversationProviderId`)
     * is normally a rejected partial override (see the pairing guard just
     * below) — that guard exists for the EXPLICIT-override caller, where a
     * model with no named connection is ambiguous. The managed-chat relay
     * (`chat-request-preparation.ts`'s `providerManagedFallback` branch,
     * itself forwarded by `station-agent-adapter.ts`'s `sendTurn`) has a
     * different shape: it always has a model override (the agent's
     * configured model) but frequently no explicit provider connection to
     * name, because neither `ProviderSessionStartInput` nor
     * `ProviderSendTurnInput` (packages/contracts/src/provider.ts) carries
     * one. Setting this flag lets that ONE caller apply its model override
     * against the same default connection the no-override path below would
     * pick (project default -> app default -> sole enabled LLM connection)
     * instead of hard-failing. Every other caller omits this and keeps the
     * strict pairing contract pinned by `resolveProvider rejects partial
     * conversation overrides`.
     */
    allowModelOnlyFallback?: boolean;
    /**
     * The Agent's own `execution.modelConnectionId`, read by the caller from
     * the Agent's saved record (never from a request). Applies to the
     * model-only relay turn above, where nothing else names a connection:
     * the Agent's binding is used, ahead of the Project's and Station's
     * defaults, as `docs/guides/connections.md` says and as readiness
     * (`classifyManagedModelBinding`) already assumes. A binding that cannot
     * be used is refused, never replaced by a default: that would run the
     * turn on a different paid connection than the one the Agent was bound to.
     */
    agentModelConnectionId?: string;
    onAmbiguousSelection?: (error: ModelProviderAmbiguousError) => void;
  }): Promise<{ providerId: string; model: string }> {
    const conversationProviderId = opts.conversationProviderId?.trim() ?? '';
    const conversationModel = opts.conversationModel?.trim() ?? '';
    const modelOnlyFallback =
      Boolean(opts.allowModelOnlyFallback) &&
      !conversationProviderId &&
      Boolean(conversationModel);

    if (
      !modelOnlyFallback &&
      Boolean(conversationProviderId) !== Boolean(conversationModel)
    ) {
      throw new Error(
        'Conversation provider and model overrides must be supplied together.',
      );
    }

    if (modelOnlyFallback) {
      const providerId =
        this.resolveAgentBoundProviderId(opts.agentModelConnectionId) ??
        (await this.resolveDefaultProviderId(
          opts.projectSlug,
          opts.onAmbiguousSelection,
        ));
      if (!providerId) {
        throw new Error(
          `An application default LLM provider must be configured to apply the model override '${conversationModel}'.`,
        );
      }
      try {
        const model = await this.resolveModelForProvider(
          providerId,
          conversationModel,
        );
        return { providerId, model };
      } catch {
        const connection = this.storageAdapter
          .listProviderConnections()
          .find((c) => c.id === providerId);
        const label = connection?.name?.trim() || providerId;
        throw new ModelNotOfferedError(conversationModel, label);
      }
    }

    if (conversationProviderId && conversationModel) {
      return {
        providerId: conversationProviderId,
        model: await this.resolveModelForProvider(
          conversationProviderId,
          conversationModel,
        ),
      };
    }

    if (opts.projectSlug) {
      let project: Awaited<ReturnType<IStorageAdapter['getProject']>> | null =
        null;
      try {
        project = await this.storageAdapter.getProject(opts.projectSlug);
      } catch (e) {
        logger.debug('Failed to get project provider config', {
          projectSlug: opts.projectSlug,
          error: e,
        });
      }
      if (project?.defaultProviderId && project.defaultModel) {
        const providerId = project.defaultProviderId.trim();
        return {
          providerId,
          model: await this.resolveModelForProvider(
            providerId,
            project.defaultModel,
          ),
        };
      }
    }

    const appConfig = await this.getAppConfig();
    let fallbackProviderId = appConfig.defaultLLMProvider?.trim() ?? '';
    if (!fallbackProviderId) {
      const enabledProviders = this.storageAdapter
        .listProviderConnections()
        .filter(
          (connection) =>
            connection.enabled && connection.capabilities.includes('llm'),
        );
      if (enabledProviders.length === 1) {
        fallbackProviderId = enabledProviders[0]!.id;
      } else if (enabledProviders.length > 1) {
        const error = new ModelProviderAmbiguousError();
        opts.onAmbiguousSelection?.(error);
        throw error;
      }
    }
    const fallbackConnection = this.storageAdapter
      .listProviderConnections()
      .find((connection) => connection.id === fallbackProviderId);
    const connectionDefaultModel =
      typeof fallbackConnection?.config?.defaultModel === 'string'
        ? fallbackConnection.config.defaultModel.trim()
        : '';
    const fallbackModel =
      appConfig.defaultModel?.trim() || connectionDefaultModel;
    if (!fallbackProviderId || !fallbackModel) {
      throw new Error(
        'An application default LLM provider and model must be configured.',
      );
    }
    return {
      providerId: fallbackProviderId,
      model: await this.resolveModelForProvider(
        fallbackProviderId,
        fallbackModel,
      ),
    };
  }

  /**
   * The connection an Agent is bound to, or `undefined` when it names none (the
   * caller then applies the default chain). The decision is
   * `classifyManagedModelBinding`'s, the same one readiness reads, so the two
   * cannot disagree about which connection the Agent means.
   *
   * A binding that does not resolve is refused in words that name it. It never
   * falls through to a default: the Agent was bound to one paid connection on
   * purpose, and the turn must not quietly run on another.
   */
  private resolveAgentBoundProviderId(
    declaredConnectionId: string | undefined,
  ): string | undefined {
    const declared = declaredConnectionId?.trim();
    if (!declared) return undefined;
    const connections = this.storageAdapter.listProviderConnections();
    const binding = classifyManagedModelBinding({
      declaredConnectionId: declared,
      connections,
    });
    const connection = connections.find(
      (candidate) => candidate.id === declared,
    );
    const label = connection?.name?.trim() || declared;
    if (binding.kind !== 'resolved' || !connection) {
      throw new Error(
        `This Agent is set to use the provider '${label}', but that provider isn't available. Turn it on, or choose another provider for the Agent.`,
      );
    }
    const unusable = boundConnectionUnusableMessage(connection);
    if (unusable) throw new Error(unusable);
    return binding.connectionId;
  }

  /**
   * archive#1288: the connection-selection half of the no-override cascade
   * in `resolveProvider` above (project default -> app default -> sole
   * enabled LLM connection). The APP-DEFAULT and SOLE-CONNECTION legs are
   * deliberately decoupled from that cascade's requirement that a default
   * MODEL also be configured there — the `modelOnlyFallback` caller always
   * supplies its own model override and only needs a connection to apply it
   * against. Mirrors the "multiple enabled providers require an
   * application default" ambiguity guard so a model-only fallback fails
   * with the same actionable message as the no-override path would.
   *
   * The PROJECT leg is the one exception: it requires BOTH
   * `project.defaultProviderId` AND `project.defaultModel`, exactly
   * matching the sibling cascade's `if (project?.defaultProviderId &&
   * project.defaultModel)` check above. A project with a provider id but no
   * default model is what today's UI never produces, but is reachable via a
   * hand-edited config — without this parity, that project would resolve a
   * DIFFERENT connection depending on whether a model override happened to
   * be present, which is the exact kind of divergence this helper exists to
   * avoid (round-2 review finding).
   */
  private async resolveDefaultProviderId(
    projectSlug?: string,
    onAmbiguousSelection?: (error: ModelProviderAmbiguousError) => void,
  ): Promise<string | undefined> {
    if (projectSlug) {
      let project: Awaited<ReturnType<IStorageAdapter['getProject']>> | null =
        null;
      try {
        project = await this.storageAdapter.getProject(projectSlug);
      } catch (e) {
        logger.debug('Failed to get project provider config', {
          projectSlug,
          error: e,
        });
      }
      if (project?.defaultProviderId && project.defaultModel) {
        return project.defaultProviderId.trim();
      }
    }

    const appConfig = await this.getAppConfig();
    const configuredProviderId = appConfig.defaultLLMProvider?.trim() ?? '';
    if (configuredProviderId) {
      return configuredProviderId;
    }

    const enabledProviders = this.storageAdapter
      .listProviderConnections()
      .filter(
        (connection) =>
          connection.enabled && connection.capabilities.includes('llm'),
      );
    if (enabledProviders.length === 1) {
      return enabledProviders[0]!.id;
    }
    if (enabledProviders.length > 1) {
      const error = new ModelProviderAmbiguousError();
      onAmbiguousSelection?.(error);
      throw error;
    }
    return undefined;
  }

  /**
   * The connection that a model chosen for Station's own agent runs on: the
   * Agent's own one, else the default, as `resolveProvider` picks it.
   */
  async connectionForModelOverride(opts: {
    projectSlug?: string;
    agentModelConnectionId?: string;
  }): Promise<string | undefined> {
    return (
      this.resolveAgentBoundProviderId(opts.agentModelConnectionId) ??
      (await this.resolveDefaultProviderId(opts.projectSlug))
    );
  }

  /**
   * One connection's own list of models; `unavailable` when it gave none.
   * `emptyIsAnswer`: an empty list means that it serves no model. Only a
   * server that may not list what it serves says otherwise about itself.
   * `unreachable` names a connection where nobody answers, at once or within
   * `timeoutMs`.
   */
  async readModelCatalog(
    providerId: string,
    timeoutMs?: number,
  ): Promise<
    SafeModelCatalog & { emptyIsAnswer: boolean; unreachable?: string }
  > {
    const connection = this.storageAdapter
      .listProviderConnections()
      .find(({ id, enabled }) => id === providerId && enabled);
    const provider = connection ? createLLMProvider(connection) : null;
    const catalog = await safeListModelCatalog(provider, [], timeoutMs);
    return {
      ...catalog,
      emptyIsAnswer: provider?.emptyCatalogMeaning !== 'no-catalog',
      ...(connection &&
      catalog.source === 'unavailable' &&
      (catalog.noConnection || catalog.silent)
        ? { unreachable: connection.name?.trim() || connection.id }
        : {}),
    };
  }

  async resolveModelForProvider(
    providerId: string,
    requestedModel: string,
  ): Promise<string> {
    const resolved = await this.resolveModelConnection(
      providerId,
      requestedModel,
    );
    return resolved.model;
  }

  async resolveModelConnection(
    providerId: string,
    requestedModel: string,
    signal?: AbortSignal,
  ): Promise<{ provider: ILLMProvider; model: string }> {
    const providerConnection = this.storageAdapter
      .listProviderConnections()
      .find(
        (connection) =>
          connection.id === providerId &&
          connection.enabled &&
          connection.capabilities.includes('llm'),
      );

    if (!providerConnection) {
      throw new Error(
        `LLM provider connection '${providerId}' is unavailable.`,
      );
    }

    const configuredModel =
      typeof providerConnection.config?.defaultModel === 'string'
        ? providerConnection.config.defaultModel.trim()
        : '';

    const provider = createLLMProvider(providerConnection);
    if (!provider) {
      throw new Error(
        `No LLM implementation is registered for provider '${providerConnection.type}'.`,
      );
    }
    const model = await resolveExactModelSelector(
      provider,
      requestedModel,
      configuredModel ? [{ id: configuredModel, name: configuredModel }] : [],
      { signal },
    );
    return { provider, model };
  }
}
