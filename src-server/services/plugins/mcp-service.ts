import { parseMcpToolRef } from '@kontourai/station-contracts/layout';
import { stationControlAppCatalog } from '../../tools/station-control-mcp-server.js';
import {
  type AppResourceRequest,
  appResourceJson,
  matchesAppResource,
} from './connected-app-resource.js';

/**
 * MCP Service - handles MCP tool management and connection status
 */

type Tool<_T = any> = any;

import { type SpawnOptions, spawn } from 'node:child_process';
import type { CredentialOwner } from '@kontourai/station-contracts/secret-binding';
import type {
  IntegrationEngineCoverage,
  IntegrationTrustReviewDecision,
  ToolAccountStatus,
  ToolDef,
  ToolMetadata,
  ToolServerEventCatalog,
  ToolServerEventDescriptor,
  ToolServerEventPollInput,
  ToolServerEventPollPage,
  ToolServerEventStreamFrame,
  ToolServerEventStreamInput,
} from '@kontourai/station-contracts/tool';
import { TOOL_SERVER_CHANGED_MESSAGE } from '@kontourai/station-contracts/tool';
import type { MoveToolServerArgument } from '@kontourai/station-contracts/tool-server-arguments';
import {
  buildEventArgumentHeaders,
  describeEventArgumentHeaders,
  type MCPConnection,
  type MCPLocalClaim,
  type MCPLocalCleanup,
  MCPLocalConnectionCustody,
  MCPLocalCustodyError,
  withMCPChildEnvironment,
} from '@kontourai/station-shared/mcp';
import { mcpToolDisabled } from '@kontourai/station-shared/mcp-tool-selection';
import { DEFAULT_SERVER_PORT } from '@kontourai/station-shared/ports';
import type {
  FetchLike,
  GetPromptResult,
  Prompt,
  Transport,
} from '@modelcontextprotocol/client';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { ConfigLoader } from '../../domain/config-loader.js';
import {
  markIntegrationEnabledExplicit,
  readIntegrationInstanceId,
  saveIntegrationConfig,
} from '../../domain/config-loader-storage.js';
import {
  isBuiltinStationControl,
  isRuntimeManagedIntegrationId,
} from '../../runtime/bootstrap/station-control-runtime-env.js';
import {
  extractMCPAppsResourceMetadata,
  extractMCPAppsToolMetadata,
  isMCPAppsToolVisibleTo,
  MCPAppsToolAccessError,
  type MCPAppsUiMetadata,
} from '../../runtime/mcp/mcp-apps-metadata.js';
import { sameMCPConnectionDefinition } from '../../runtime/mcp/mcp-definition-currentness.js';
import { toolServerConnectionsFor } from '../../runtime/mcp/tool-server-connections.js';
import {
  OAUTH_CLIENT_CHANGED_REASON,
  OAUTH_CLIENT_ID_REQUIRED_REASON,
} from '../../security/tool-server-reason.js';
import {
  toolServerExecutionReview,
  toolServerRevision,
} from '../../security/tool-server-review.js';
import {
  toolServerLifecycle,
  toolServerOAuth,
  toolServerProbes,
} from '../../telemetry/metrics.js';
import { establishMcpSecretChild } from '../secrets/mcp-secret-child-env.js';
import type {
  IntegrationSecretBindingGranter,
  IntegrationSecretResolver,
} from '../secrets/secret-binding-administration.js';
import {
  isCatalogSuppliedIntegration,
  recordIntegrationOrigin,
} from './integration-origin.js';
import { externalEngineCoverage } from './mediated-untrusted-content-gate.js';
import {
  principalToolCatalogExists,
  writePrincipalToolCatalog,
} from './principal-tool-catalog.js';
import {
  removePrincipalToolServerCredentials,
  ToolServerCredentialStore,
} from './tool-server-credential-store.js';
import {
  captureToolServerOperationFailure,
  classifyOAuthFailure,
  classifyToolServerProbeFailure,
  formatToolServerFailure,
  INSTANCE_CREDENTIAL_OWNER,
  OAuthClientRequiredError,
  parseRequestedOAuthScopes,
  principalCredentialOwner,
  removeToolServerOAuthCredentials,
  requireHttpAuthorizationUrl,
  requireToolServerResult,
  StationOwnedToolServerError,
  StationToolServerOAuthProvider,
  type ToolServerOAuthClientConfig,
  toolServerCredentialStoreFor,
  toolServerOAuthClientConfig,
  toolServerOAuthResourceIdentity,
  validateOAuthCallbackUrl,
} from './tool-server-oauth.js';

/**
 * #3279: who is connecting or inspecting an account. `principalId` comes from
 * the request's resolved principal (tenant-qualified in hosted Stations),
 * never from a request body. `owner: 'instance'` asks for the shared
 * credential of an integration that allows it; `projectSlug` narrows the
 * caller's own credential to one Project.
 */
export interface ToolServerAccountActor {
  principalId: string;
  owner?: 'self' | 'instance';
  projectSlug?: string;
}

class ConnectedAccountActorRequiredError extends StationOwnedToolServerError {
  constructor() {
    super(
      "This integration uses each person's own account. Connect your account as a signed-in person; a paired device without a person, a non-person principal, or a hosted request cannot own one.",
    );
  }
}

/** Bound on the names a probe records, so one chatty server cannot bloat its
 *  persisted config file (CI-R15). */
const PROBE_TOOL_NAME_LIMIT = 200;

function probeToolMetadata(connection: MCPConnection) {
  return connection.tools.slice(0, PROBE_TOOL_NAME_LIMIT).map((tool) => ({
    name: tool.originalName,
    description: tool.description?.slice(0, 2000),
    readOnly: tool.readOnly,
    group:
      typeof tool._meta?.['ai.kontour/tool-group'] === 'string'
        ? tool._meta['ai.kontour/tool-group'].slice(0, 100)
        : undefined,
  }));
}
const CONTRIBUTED_INTEGRATION_DEFINITION = Symbol(
  'station.contributed-integration-definition',
);

type OwnershipTaggedToolDef = ToolDef & {
  [CONTRIBUTED_INTEGRATION_DEFINITION]?: true;
};

function retainIntegrationDefinitionOwnership(
  definition: ToolDef,
  contributed: boolean,
): ToolDef {
  if (!contributed) return definition;
  // Enumerable symbols survive object spread (the generic PUT merge) while
  // remaining absent from JSON/HTTP and persisted configuration.
  return Object.defineProperty(
    { ...definition },
    CONTRIBUTED_INTEGRATION_DEFINITION,
    { value: true, enumerable: true },
  );
}

export interface MCPConnectionStatus {
  connected: boolean;
  error?: string;
}

export interface IntegrationMetadata {
  type: string;
  transport?: string;
  toolCount?: number;
}

export interface ToolInfo {
  id: string;
  name: string;
  originalName: string;
  server: string | null;
  serverId?: string;
  toolName: string;
  description?: string;
  parameters?: any;
  _meta?: Record<string, unknown>;
  ui?: { resourceUri: string };
  resource?: { uri: string };
}

const eventCursor = z
  .string()
  .min(1)
  .max(4096)
  .nullish()
  .transform((cursor) => cursor ?? null);

const mcpEventListResult = z.object({
  events: z
    .array(
      z.object({
        name: z.string().min(1).max(256),
        title: z.string().max(256).optional(),
        description: z.string().max(2048).optional(),
        delivery: z
          .array(z.enum(['poll', 'push', 'webhook']))
          .min(1)
          .max(3)
          .optional(),
        inputSchema: z.record(z.string(), z.json()).optional(),
        payloadSchema: z.record(z.string(), z.json()).optional(),
      }),
    )
    .max(512),
  nextCursor: z.string().min(1).max(4096).optional(),
});

const mcpEventPollResult = z.object({
  cursor: eventCursor,
  truncated: z.boolean(),
  hasMore: z.boolean(),
  nextPollMs: z.number().int().nonnegative().optional(),
  events: z
    .array(
      z.object({
        name: z.string().optional(),
        eventId: z.string().min(1).max(256),
        timestamp: z.iso.datetime({ offset: true }),
        data: z.record(z.string(), z.json()),
      }),
    )
    .max(100),
});

function supportsMcpEvents(conn: MCPConnection): boolean {
  return (
    conn.negotiation.era === 'modern' &&
    conn.negotiation.extensionIds.includes('io.modelcontextprotocol/events')
  );
}

export class MCPServerDisabledError extends StationOwnedToolServerError {}
export class MCPToolDisabledError extends StationOwnedToolServerError {}

/** The raw legacy credential remains authoritative until a fresh bound child
 * has connected; callers can render this outcome without exposing a cause. */
export class StoredEnvMigrationError extends StationOwnedToolServerError {
  constructor() {
    super(
      'Stored environment migration did not complete; retry the migration before removing its bindings.',
    );
  }
}

export type MCPUIToolCatalogResult =
  | { available: true; tools: unknown[] }
  | { available: false };

/** Someone else saved the tool server after this save's author opened it. */
export class ToolServerChangedError extends Error {
  readonly name = 'ToolServerChangedError';

  constructor() {
    super(TOOL_SERVER_CHANGED_MESSAGE);
  }
}

/** Rejected while checking the saved definition, before saving or connecting. */
export class ToolServerWriteRefused extends Error {}

export class MCPService {
  /**
   * Pending consent flows keyed by `oauthFlowKey`. An instance-owned
   * integration keeps one flow per server, as before. A person-owned
   * integration keys the flow by the principal who started it, so a callback
   * can only complete (and write tokens for) the caller's own flow.
   */
  private readonly oauthFlows = new Map<
    string,
    {
      provider: StationToolServerOAuthProvider;
      resourceIdentity: string;
      claim: MCPLocalClaim;
    }
  >();
  constructor(
    private configLoader: ConfigLoader,
    private mcpConfigs: Map<string, MCPConnection>,
    private mcpConnectionStatus: Map<string, MCPConnectionStatus>,
    private integrationMetadata: Map<string, IntegrationMetadata>,
    private agentTools: Map<string, Tool<any>[]>,
    private toolNameMapping: Map<
      string,
      {
        original: string;
        normalized: string;
        server: string | null;
        tool: string;
      }
    >,
    private logger: any,
    private resetAllRuntimeProjections?: (reset: () => void) => Promise<void>,
    private readonly serverPort: number = DEFAULT_SERVER_PORT,
    private readonly integrationSecretResolver?: IntegrationSecretResolver,
    private readonly integrationSecretBindingGranter?: IntegrationSecretBindingGranter,
    private readonly mcpCustody = new MCPLocalConnectionCustody(),
  ) {}

  private async establishChild<T>(
    def: ToolDef,
    establish: (child: ToolDef) => Promise<T>,
  ): Promise<T> {
    return establishMcpSecretChild(
      {
        integrationId: def.id,
        def,
        resolver: this.integrationSecretResolver,
        isBuiltinStationControl: isBuiltinStationControl(def.id, def),
      },
      (secrets) =>
        establish(withMCPChildEnvironment(def, { ...def.env, ...secrets })),
    );
  }

  private async requireCurrentDefinition(
    claim: MCPLocalClaim,
    expected: ToolDef,
  ): Promise<void> {
    const current = await this.getIntegration(expected.id);
    if (!claim.isCurrent() || !sameMCPConnectionDefinition(expected, current))
      throw new MCPLocalCustodyError('stale');
  }

  inspectLocalConnections() {
    return this.mcpCustody.inspect();
  }

  private async releaseAfterOperation(
    claim: MCPLocalClaim,
    operationFailed: boolean,
  ): Promise<void> {
    const cleanup = await this.mcpCustody.release(claim);
    if (!operationFailed && cleanup.state !== 'settled')
      throw new MCPLocalCustodyError(cleanup.state);
  }

  private async writeMigrationProjection(
    id: string,
    def: ToolDef,
    expectedReview: string,
  ): Promise<void> {
    await this.mcpCustody.mutate(id, async () => {
      if (
        this.executionReview(await this.getIntegration(id)) !== expectedReview
      )
        throw new StoredEnvMigrationError();
      await this.configLoader.saveIntegration(id, def);
    });
    this.mcpConfigs.delete(id);
  }

  /**
   * Migrate named legacy credential-store entries only after their already
   * created Datum bindings are granted and a fresh probe has used them. The
   * irreversible step (removing legacy material) is last; any earlier failure
   * leaves the old credential references intact.
   */
  async migrateStoredEnv(input: {
    integrationId: string;
    executionReview: string;
    bindings: Record<string, { bindingId: string; expectedRevision: number }>;
  }): Promise<{ outcome: 'migrated'; migratedEnvNames: string[] }> {
    this.assertMutableIntegration(input.integrationId);
    let current = await this.getIntegration(input.integrationId);
    if (this.executionReview(current) !== input.executionReview)
      throw new StoredEnvMigrationError();
    const names = Object.keys(input.bindings).sort();
    if (
      current.kind !== 'mcp' ||
      (current.transport ?? (current.command ? 'stdio' : undefined)) !==
        'stdio' ||
      !names.length ||
      !this.integrationSecretBindingGranter
    ) {
      throw new StoredEnvMigrationError();
    }
    const legacy = new Set(current.storedEnvNames ?? []);
    if (names.some((name) => !legacy.has(name))) {
      // A failed cleanup can publish the binding-backed projection before its
      // credential-store batch fails. If the compensating publish also fails,
      // the exact binding map is the durable repair authority: restore only
      // those original markers, then re-run the normal all-or-nothing path.
      // Never infer a binding id or accept a mismatched map as recovery.
      if (
        names.every(
          (name) =>
            current.secretEnvRefs?.[name] === input.bindings[name]?.bindingId,
        )
      ) {
        await this.writeMigrationProjection(
          input.integrationId,
          {
            ...current,
            storedEnvNames: [
              ...new Set([...(current.storedEnvNames ?? []), ...names]),
            ].sort(),
          },
          input.executionReview,
        );
        current = await this.getIntegration(input.integrationId);
      } else {
        throw new StoredEnvMigrationError();
      }
    }

    const currentReview = this.executionReview(current);
    const refs = { ...current.secretEnvRefs };
    try {
      for (const envName of names) {
        const binding = input.bindings[envName]!;
        if (
          current.secretEnvRefs?.[envName] !== undefined &&
          current.secretEnvRefs[envName] !== binding.bindingId
        ) {
          throw new StoredEnvMigrationError();
        }
        const existing = await this.integrationSecretBindingGranter.get(
          binding.bindingId,
        );
        if (
          !existing ||
          existing.revokedAt ||
          !existing.grants.some(
            (grant) =>
              grant.integrationId === input.integrationId &&
              grant.envName === envName,
          )
        ) {
          await this.integrationSecretBindingGranter.grant({
            id: binding.bindingId,
            expectedRevision: binding.expectedRevision,
            grant: {
              kind: 'mcp-integration-env',
              integrationId: input.integrationId,
              envName,
            },
          });
        }
        refs[envName] = binding.bindingId;
      }

      // First durable switch: preserve legacy material while the freshly
      // established child proves the new binding is usable.
      const reviewedChild: ToolDef = {
        ...current,
        enabled: false,
        executionReviewRequired: true,
        secretEnvRefs: refs,
      };
      const childReview = this.executionReview(reviewedChild);
      const recoveryDefinition = (definition: ToolDef) => ({
        ...definition,
        env: Object.fromEntries(
          Object.entries(definition.env ?? {}).filter(
            ([name]) => !names.includes(name),
          ),
        ),
      });
      const recoveryReview = this.executionReview(
        recoveryDefinition(reviewedChild),
      );
      await this.writeMigrationProjection(
        input.integrationId,
        reviewedChild,
        currentReview,
      );
      const probe = await this.probeIntegration(
        input.integrationId,
        undefined,
        childReview,
      );
      // `probeIntegration` records failures as a ToolDef instead of throwing.
      // Migration cleanup is irreversible, so a returned failed probe is just
      // as terminal here as a thrown connection error.
      if (probe.probe?.ok !== true) throw new StoredEnvMigrationError();

      // Only a successful fresh child permits deleting legacy credentials.
      const afterProbe = await this.getIntegration(input.integrationId);
      try {
        await this.writeMigrationProjection(
          input.integrationId,
          {
            ...afterProbe,
            secretEnvRefs: refs,
            removeSecretEnvKeys: names,
          },
          childReview,
        );
      } catch (error) {
        if (error instanceof StoredEnvMigrationError) throw error;
        // `saveIntegration` publishes the reference projection before it
        // removes legacy credential entries. Re-create the complete original
        // set if any removal fails so a multi-name cleanup is never partially
        // migrated: the old values remain readable and a retry can start from
        // the same storedEnvNames marker. This is deliberately a local
        // compensation rather than silently claiming migration succeeded.
        const legacyValues = Object.fromEntries(
          names
            .map((name) => [name, afterProbe.env?.[name]])
            .filter(
              (entry): entry is [string, string] =>
                typeof entry[1] === 'string',
            ),
        );
        const interrupted = await this.getIntegration(input.integrationId);
        if (
          this.executionReview(recoveryDefinition(interrupted)) ===
          recoveryReview
        )
          await this.writeMigrationProjection(
            input.integrationId,
            {
              ...afterProbe,
              secretEnvRefs: refs,
              secretEnv: legacyValues,
            },
            this.executionReview(interrupted),
          );
        throw new StoredEnvMigrationError();
      }
      return { outcome: 'migrated', migratedEnvNames: names };
    } catch (error) {
      if (error instanceof StoredEnvMigrationError) throw error;
      throw new StoredEnvMigrationError();
    }
  }

  async listIntegrations(): Promise<ToolMetadata[]> {
    return this.configLoader.listIntegrations();
  }

  executionReview(def: ToolDef): string {
    return toolServerExecutionReview(def, this.installedInstanceId(def.id));
  }

  installedInstanceId(id: string): string | undefined {
    return readIntegrationInstanceId(this.configLoader.getProjectHomeDir(), id);
  }

  /**
   * #3483: where each external engine's calls to this server go (see
   * `externalEngineCoverage`).
   */
  engineCoverage(
    def: Pick<
      ToolMetadata,
      'id' | 'kind' | 'transport' | 'credentialOwnership' | 'probe'
    >,
    secrets: boolean,
  ): IntegrationEngineCoverage[] | undefined {
    return externalEngineCoverage(def, {
      builtin: isRuntimeManagedIntegrationId(def.id),
      catalogSupplied: isCatalogSuppliedIntegration(
        this.configLoader.getProjectHomeDir(),
        def.id,
      ),
      secrets,
    });
  }

  /** #3483: legacy trust settings waiting for a person, if any. */
  async integrationTrustReview(id: string) {
    return this.configLoader.integrationTrustReview(id);
  }

  /** #3483: a person keeps or resets legacy trust settings, with a receipt. */
  async decideIntegrationTrustReview(
    id: string,
    decision: IntegrationTrustReviewDecision,
    by: string,
  ): Promise<void> {
    this.assertMutableIntegration(id);
    await this.configLoader.decideIntegrationTrustReview(id, decision, by);
  }

  async getToolAgentMap(): Promise<Record<string, string[]>> {
    return this.configLoader.getToolAgentMap();
  }

  private isLiveContributedIntegration(id: string): boolean {
    return this.configLoader.isLiveContributedIntegration?.(id) === true;
  }

  private async loadIntegrationWithOwnership(id: string) {
    const loader = this.configLoader as ConfigLoader & {
      loadIntegrationWithOwnership?: ConfigLoader['loadIntegrationWithOwnership'];
    };
    if (typeof loader.loadIntegrationWithOwnership === 'function') {
      return loader.loadIntegrationWithOwnership(id);
    }
    // Test/adapter compatibility only. Production ConfigLoader always exposes
    // the atomic method above; legacy narrow adapters retain their old shape.
    return {
      definition: await loader.loadIntegration(id),
      contributed: this.isLiveContributedIntegration(id),
    };
  }

  private assertMutableIntegration(id: string): void {
    if (this.isLiveContributedIntegration(id)) {
      throw new ToolServerWriteRefused(
        'Package-supplied integration definitions are read-only; uninstall or update the owning package instead',
      );
    }
  }

  async moveIntegrationArguments(
    def: ToolDef,
    executionReview: string,
    moveArguments: readonly MoveToolServerArgument[],
  ): Promise<{ def: ToolDef; executionReview: string }> {
    this.assertMutableIntegration(def.id);
    const instanceId = this.installedInstanceId(def.id);
    const saved = await this.mcpCustody.mutate(def.id, () =>
      saveIntegrationConfig(
        this.configLoader.getProjectHomeDir(),
        def.id,
        def,
        {
          expectedReview: executionReview,
          moveArguments,
        },
      ),
    );
    return {
      def: saved,
      executionReview: toolServerExecutionReview(saved, instanceId),
    };
  }

  async saveIntegration(
    def: ToolDef,
    options?: {
      createOnly?: boolean;
      expectedReview?: string;
      /** {@link toolServerRevision} of the definition this write began from. */
      expectedRevision?: string;
      changedBy?: string;
      personChange?: boolean;
      explicitFields?: readonly (
        | 'contentTrust'
        | 'permissions'
        | 'trustReadOnlyHints'
      )[];
    },
  ): Promise<void> {
    if (
      (def as OwnershipTaggedToolDef)[CONTRIBUTED_INTEGRATION_DEFINITION] ===
        true ||
      this.isLiveContributedIntegration(def.id)
    ) {
      if (options?.createOnly)
        throw new Error('A tool server with this name already exists.');
      if (!options?.personChange && !options?.changedBy)
        throw new ToolServerWriteRefused(
          'Package-supplied integration definitions are read-only',
        );
      const { expectedRevision, ...writeOptions } = options ?? {};
      await this.mcpCustody.mutate(def.id, async () => {
        if (
          expectedRevision !== undefined &&
          toolServerRevision(await this.getIntegration(def.id)) !==
            expectedRevision
        )
          throw new ToolServerChangedError();
        return this.configLoader.saveIntegration(def.id, def, {
          ...writeOptions,
          requireContributed: true,
        });
      });
      return;
    }
    this.assertMutableIntegration(def.id);

    const write = async () => {
      let existing: ToolDef | undefined;
      try {
        existing = await this.configLoader.loadIntegration(def.id);
      } catch (error) {
        if (!isMissingIntegrationError(error)) throw error;
      }
      // A second save can pass the route check while this write waits.
      if (
        options?.expectedRevision !== undefined &&
        (!existing || toolServerRevision(existing) !== options.expectedRevision)
      )
        throw new ToolServerChangedError();
      if (
        options?.expectedReview &&
        (!existing || this.executionReview(existing) !== options.expectedReview)
      )
        throw new ToolServerWriteRefused(
          'The tool server changed. Review its saved settings again.',
        );
      if (
        Object.hasOwn(def, 'secretEnvRefs') &&
        !sameSecretEnvRefs(def.secretEnvRefs, existing?.secretEnvRefs)
      ) {
        throw new ToolServerWriteRefused(
          'Secret bindings can be changed only through the operator binding API.',
        );
      }
      if (
        existing?.secretEnvRefs &&
        Object.keys(existing.secretEnvRefs).length > 0 &&
        changesBoundChildExecutionIdentity(existing, def)
      ) {
        throw new ToolServerWriteRefused(
          'Unbind secret bindings before changing an integration execution configuration.',
        );
      }
      const existingSecretRef = existing?.oauthClient?.clientSecretRef;
      if (
        def.oauthClient &&
        Object.hasOwn(def.oauthClient, 'clientSecretRef') &&
        def.oauthClient.clientSecretRef !== existingSecretRef
      ) {
        throw new ToolServerWriteRefused(
          'Secret bindings can be changed only through the operator binding API.',
        );
      }
      const identityChanged =
        existing !== undefined &&
        toolServerOAuthResourceIdentity(existing) !==
          toolServerOAuthResourceIdentity(def);
      // A bound secret pins the issuer and endpoint; the storage writer every
      // path shares enforces that (assertToolOAuthClientWritable).
      // Tokens and a registered client belong to the client that obtained them.
      const clientChanged =
        existing !== undefined &&
        !identityChanged &&
        (existing.oauthClient?.clientId !== def.oauthClient?.clientId ||
          existing.oauthClient?.issuer !== def.oauthClient?.issuer ||
          existing.oauthClient?.clientMetadataUrl !==
            def.oauthClient?.clientMetadataUrl);
      const withPreservedBindings = withPreservedOAuthClientSecret(
        existing?.secretEnvRefs
          ? { ...def, secretEnvRefs: { ...existing.secretEnvRefs } }
          : def,
        existingSecretRef,
      );
      const persisted = identityChanged
        ? withAuthorizationRequired(
            withPreservedBindings,
            'Tool server endpoint changed',
          )
        : clientChanged && toolServerOAuthResourceIdentity(def)
          ? withAuthorizationRequired(
              withPreservedBindings,
              OAUTH_CLIENT_CHANGED_REASON,
            )
          : withPreservedBindings;
      await this.configLoader.saveIntegration(
        def.id,
        persisted,
        ...(options ? [options] : []),
      );
      if (!existing)
        recordIntegrationOrigin(
          this.configLoader.getProjectHomeDir(),
          persisted,
          { kind: 'manual' },
        );
      if (identityChanged || clientChanged || def.enabled === false) {
        await removeToolServerOAuthCredentials(this.credentialStore(), def.id);
        await removePrincipalToolServerCredentials(
          this.configLoader.getProjectHomeDir(),
          def.id,
        );
        this.dropOAuthFlows(def.id);
      }
    };
    // Every explicit write to this integration is fenced, even if its first
    // read looked unchanged: another local writer may have committed meanwhile.
    // Other integration identities remain usable; probe health uses its own
    // compare-and-update projection and does not retire the connection.
    await this.mcpCustody.mutate(def.id, write);
    this.mcpConfigs.delete(def.id);
  }

  async getIntegration(id: string): Promise<ToolDef> {
    const loaded = await this.loadIntegrationWithOwnership(id);
    let definition = loaded.definition;
    if (
      !definition.credentialOwnership &&
      definition.probe?.authorization?.state === 'authorized' &&
      toolServerOAuthResourceIdentity(definition) &&
      !(await this.createOAuthProvider(definition).tokens())
    ) {
      definition = {
        ...definition,
        probe: {
          ...definition.probe,
          ok: false,
          authorization: {
            state: 'token-expired-refresh-failed',
            reason: 'Sign in to this integration in Customize → Tools.',
          },
        },
      };
    }
    return retainIntegrationDefinitionOwnership(definition, loaded.contributed);
  }

  async deleteIntegration(id: string): Promise<void> {
    this.assertMutableIntegration(id);
    await this.mcpCustody.mutate(id, async () => {
      await this.configLoader.deleteIntegration(id);
      this.dropOAuthFlows(id);
      this.mcpConfigs.delete(id);
    });
  }

  async setEnabled(
    id: string,
    enabled: boolean,
    expectedReview?: string,
  ): Promise<ToolDef> {
    this.assertMutableIntegration(id);
    const loaded = await this.loadIntegrationWithOwnership(id);
    if (loaded.contributed) {
      throw new ToolServerWriteRefused(
        'Package-supplied integration definitions are read-only; uninstall or update the owning package instead',
      );
    }
    const existing = loaded.definition;
    if (enabled && existing.executionReviewRequired && !expectedReview)
      throw new ToolServerWriteRefused('Review the saved tool server again.');
    const updated =
      !enabled && toolServerOAuthResourceIdentity(existing)
        ? withAuthorizationRequired(
            { ...existing, enabled },
            'OAuth credentials were cleared when the integration was disabled',
          )
        : { ...existing, enabled };
    markIntegrationEnabledExplicit(updated);
    await this.saveIntegration(updated, { expectedReview });
    toolServerLifecycle.add(1, { action: enabled ? 'enable' : 'disable' });
    return updated;
  }

  /**
   * `requested.scopes` is the signing-in person's choice for this sign-in;
   * without it the integration's default scopes apply, then the server's.
   */
  async startOAuth(
    id: string,
    mode: 'local' | 'remote',
    actor?: ToolServerAccountActor,
    requested: { scopes?: readonly string[] } = {},
  ): Promise<{
    authorizationUrl: string;
    mode: 'local-browser-opened' | 'remote-manual-open';
    completionInstructions: string;
  }> {
    this.assertMutableIntegration(id);
    const claim = this.mcpCustody.acquire(id, 'oauth');
    let retained = false;
    try {
      const def = await this.getIntegration(id);
      if (def.transport !== 'sse' && def.transport !== 'streamable-http')
        throw new Error(
          'OAuth is available only for SSE and streamable HTTP tool servers',
        );
      const owner = this.accountOwner(def, actor);
      const flowKey = this.oauthFlowKey(def, actor);
      const provider = this.createOAuthProvider(
        def,
        owner,
        requested.scopes === undefined
          ? undefined
          : parseRequestedOAuthScopes(requested.scopes),
      );
      let transport: Transport | undefined;
      try {
        const connection = await this.establishChild(def, async (child) =>
          claim.connect(child, {
            authProvider: provider.forAuthorization(),
            authorizationFetch: (fetch) => provider.authorizationFetch(fetch),
            onTransport: (value) => {
              transport = value;
            },
          }),
        );
        void connection; // Retired in the outer finally, including partial failure.
        throw new StationOwnedToolServerError(
          'Tool server is already authorized',
        );
      } catch (error) {
        const publicError = captureToolServerOperationFailure(
          error,
          'authorize',
          id,
          this.logger,
        );
        const authorizationUrl = provider.takeAuthorizationUrl();
        await this.requireCurrentDefinition(claim, def);
        // A server without client registration is a configuration state the
        // operator can act on, not a failed authorization.
        if (
          publicError instanceof OAuthClientRequiredError &&
          !def.credentialOwnership
        ) {
          const resourceIdentity = toolServerOAuthResourceIdentity(def);
          if (resourceIdentity)
            await this.saveAuthorizationHealth(
              id,
              resourceIdentity,
              'client-id-required',
              OAUTH_CLIENT_ID_REQUIRED_REASON,
              claim,
            );
        }
        if (!authorizationUrl || !transport || !('finishAuth' in transport))
          throw publicError;
        try {
          requireHttpAuthorizationUrl(authorizationUrl);
        } catch (unsafeUrlError) {
          await claim.run(() => provider.clearCredentials());
          throw unsafeUrlError;
        }
        const resourceIdentity = toolServerOAuthResourceIdentity(def);
        if (!resourceIdentity)
          throw new Error('OAuth tool server endpoint is missing or invalid');
        claim.retainForOAuth();
        const previous = this.oauthFlows.get(flowKey);
        if (previous) {
          const cleanup = await this.mcpCustody.release(previous.claim);
          if (cleanup.state !== 'settled')
            throw new MCPLocalCustodyError(cleanup.state);
        }
        this.oauthFlows.set(flowKey, {
          provider,
          resourceIdentity,
          claim,
        });
        // A person's consent is not the integration's shared health.
        if (!def.credentialOwnership)
          await this.saveAuthorizationHealth(
            id,
            resourceIdentity,
            'awaiting-operator-consent',
            undefined,
            claim,
          );
        if (!claim.isCurrent()) throw new MCPLocalCustodyError('stale');
        retained = true;
        toolServerOAuth.add(1, { outcome: 'authorize-started' });
        if (mode === 'local') openSystemBrowser(authorizationUrl.toString());
        return {
          authorizationUrl: authorizationUrl.toString(),
          mode:
            mode === 'local' ? 'local-browser-opened' : 'remote-manual-open',
          completionInstructions:
            'Complete consent in the browser, copy the full redirected loopback URL from the address bar, and paste it into Station. Station completes OAuth only through the authenticated paste-back action.',
        };
      }
    } finally {
      if (!retained) {
        for (const [key, flow] of this.oauthFlows)
          if (flow.claim === claim) this.oauthFlows.delete(key);
        await this.mcpCustody.release(claim);
      }
    }
  }

  async finishOAuth(
    id: string,
    callbackUrl: string,
    actor?: ToolServerAccountActor,
  ): Promise<ToolDef> {
    this.assertMutableIntegration(id);
    // A person-owned flow is keyed by its starter, so only that principal
    // finds it; an instance flow keeps its bare server key. Looked up before
    // any read so a callback without a flow refuses without touching config.
    const personalKey = actor ? `${id}\u0000${actor.principalId}` : undefined;
    const flowKey =
      personalKey && this.oauthFlows.has(personalKey) ? personalKey : id;
    const flow = this.oauthFlows.get(flowKey);
    if (!flow) {
      throw new Error('No OAuth consent flow is awaiting completion');
    }
    let claimed = false;
    let failed = false;
    try {
      return await flow.claim.run(async () => {
        const expectedState = await flow.provider.expectedState();
        if (!expectedState) {
          throw new Error('OAuth flow state is missing or expired');
        }
        const validated = validateOAuthCallbackUrl(
          callbackUrl,
          expectedState,
          String(flow.provider.redirectUrl),
        );
        if (!validated.ok) {
          throw new Error(validated.reason);
        }

        // Validation above proves the state matches. Claim the exact map entry
        // synchronously, before any await, so no second callback can capture this
        // flow and race a health write against the winner.
        if (
          this.oauthFlows.get(flowKey) !== flow ||
          !this.oauthFlows.delete(flowKey)
        ) {
          throw new Error('No OAuth consent flow is awaiting completion');
        }
        claimed = true;
        if (!flow.claim.isCurrent()) throw new MCPLocalCustodyError('stale');
        await flow.provider.consumeState();
        if (!flow.claim.isCurrent()) throw new MCPLocalCustodyError('stale');

        const beforeExchange = await this.getIntegration(id);
        if (
          toolServerOAuthResourceIdentity(beforeExchange) !==
          flow.resourceIdentity
        ) {
          throw new Error('OAuth tool server endpoint changed during consent');
        }

        let exchangeFailed = false;
        let exchangeFailure: unknown;
        try {
          await flow.claim.finishAuth(validated.params);
        } catch (error) {
          exchangeFailed = true;
          exchangeFailure = error;
          captureToolServerOperationFailure(
            error,
            'oauth-exchange',
            id,
            this.logger,
          );
        }

        if (exchangeFailed && beforeExchange.credentialOwnership) {
          throw new Error('OAuth authorization failed');
        }
        if (exchangeFailed) {
          const reason = formatToolServerFailure(
            classifyOAuthFailure(exchangeFailure),
          );
          await this.saveAuthorizationHealth(
            id,
            flow.resourceIdentity,
            'authorization-failed',
            reason,
            flow.claim,
          );
          throw new Error('OAuth authorization failed');
        }

        toolServerOAuth.add(1, { outcome: 'consent-completed' });
        if (beforeExchange.credentialOwnership) {
          // #3279: the shared health projection stays untouched; record the
          // tool catalog this person's own credential can list instead.
          await this.recordPrincipalCatalog(
            beforeExchange,
            flow.provider,
            flow.resourceIdentity,
          );
          if (!flow.claim.isCurrent()) throw new MCPLocalCustodyError('stale');
          return beforeExchange;
        }
        const health = await this.saveAuthorizationHealth(
          id,
          flow.resourceIdentity,
          'authorized',
          undefined,
          flow.claim,
        );
        if (!flow.claim.isCurrent()) throw new MCPLocalCustodyError('stale');
        return health;
      });
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (claimed) await this.releaseAfterOperation(flow.claim, failed);
    }
  }

  /**
   * #3279: list tools with one person's freshly authorized credential and
   * record the catalog Agent load builds that integration's tools from. The
   * connection is transient and closed here.
   */
  private async recordPrincipalCatalog(
    def: ToolDef,
    provider: StationToolServerOAuthProvider,
    resourceIdentity: string,
  ): Promise<boolean> {
    const claim = this.mcpCustody.acquire(def.id, 'probe');
    let failed = false;
    try {
      const connection = await this.establishChild(def, async (child) =>
        claim.connect(child, {
          authProvider: await provider.forTransport(),
          authorizationFetch: (fetch) => provider.authorizationFetch(fetch),
        }),
      );
      await this.requireCurrentDefinition(claim, def);
      return await writePrincipalToolCatalog(
        this.configLoader.getProjectHomeDir(),
        def.id,
        resourceIdentity,
        connection.tools,
      );
    } catch (error) {
      failed = true;
      throw captureToolServerOperationFailure(
        error,
        'connect',
        def.id,
        this.logger,
      );
    } finally {
      await this.releaseAfterOperation(claim, failed);
    }
  }

  /**
   * Status and renewal metadata for the account selected for this caller.
   */
  async getAccountStatus(
    id: string,
    actor: ToolServerAccountActor | undefined,
  ): Promise<ToolAccountStatus> {
    const def = await this.getIntegration(id);
    const resourceIdentity = toolServerOAuthResourceIdentity(def);
    const facts = (owner: CredentialOwner) =>
      resourceIdentity
        ? this.createOAuthProvider(def, owner).accountRenewalFacts()
        : undefined;
    const shared = await facts(INSTANCE_CREDENTIAL_OWNER);
    // The choice remembered for the account this caller would sign in as.
    const remembered = async (owner: CredentialOwner) => {
      const scopes = resourceIdentity
        ? await this.createOAuthProvider(def, owner).rememberedScopes()
        : undefined;
      return scopes ? { rememberedScopes: scopes } : {};
    };
    if (!def.credentialOwnership)
      return {
        ownership: 'instance',
        connectedAs: shared ? 'shared' : null,
        shared: { usable: true, connected: Boolean(shared) },
        ...shared,
        ...(await remembered(INSTANCE_CREDENTIAL_OWNER)),
      };
    if (!actor) throw new ConnectedAccountActorRequiredError();
    const fallback = def.credentialOwnership.allowInstanceFallback === true;
    const personal = await facts(principalCredentialOwner(actor.principalId));
    const projectAccount = actor.projectSlug
      ? await facts(
          principalCredentialOwner(actor.principalId, actor.projectSlug),
        )
      : undefined;
    const project = actor.projectSlug
      ? {
          slug: actor.projectSlug,
          connected: Boolean(projectAccount),
        }
      : undefined;
    return {
      ownership: 'principal',
      connectedAs: project?.connected
        ? 'you-in-project'
        : personal
          ? 'you'
          : fallback && shared
            ? 'shared'
            : null,
      ...(projectAccount ?? personal ?? (fallback ? shared : undefined)),
      personal: { connected: Boolean(personal) },
      ...(project ? { project } : {}),
      shared: { usable: fallback, connected: Boolean(shared) },
      catalogAvailable: resourceIdentity
        ? principalToolCatalogExists(
            this.configLoader.getProjectHomeDir(),
            def.id,
            resourceIdentity,
          )
        : false,
      ...(await remembered(
        principalCredentialOwner(actor.principalId, actor.projectSlug),
      )),
    };
  }

  /**
   * #3279: remove the caller's own credential for a person-owned
   * integration. Live connections read tokens per request, so the next call
   * that needs this credential refuses with "connect your account".
   */
  async disconnectAccount(
    id: string,
    actor: ToolServerAccountActor | undefined,
  ): Promise<ToolAccountStatus> {
    this.assertMutableIntegration(id);
    const def = await this.getIntegration(id);
    if (!def.credentialOwnership)
      throw new StationOwnedToolServerError(
        'This integration uses the shared account; disconnect it from its settings.',
      );
    const owner = this.accountOwner(def, actor);
    if (owner.kind === 'instance')
      throw new StationOwnedToolServerError(
        'Disconnect the shared account from its settings.',
      );
    await this.createOAuthProvider(def, owner).clearCredentials();
    return this.getAccountStatus(id, actor);
  }

  async markOAuthNeedsSignIn(id: string, resource: string): Promise<void> {
    await this.saveAuthorizationHealth(
      id,
      resource,
      'token-expired-refresh-failed',
      'Sign in to this integration in Customize → Tools.',
    );
  }

  private async saveAuthorizationHealth(
    id: string,
    expectedResourceIdentity: string,
    state:
      | 'awaiting-operator-consent'
      | 'authorized'
      | 'authorization-failed'
      | 'token-expired-refresh-failed'
      | 'client-id-required',
    reason?: string,
    claim?: MCPLocalClaim,
  ): Promise<ToolDef> {
    const authorization = reason ? { state, reason } : { state };
    return this.configLoader.updateIntegration(id, (current) => {
      if (claim && !claim.isCurrent()) throw new MCPLocalCustodyError('stale');
      if (
        toolServerOAuthResourceIdentity(current) !== expectedResourceIdentity
      ) {
        throw new Error(
          'OAuth tool server endpoint changed during authorization exchange',
        );
      }
      return {
        ...current,
        probe: {
          ok: state === 'authorized',
          toolCount:
            state === 'authorized' ? (current.probe?.toolCount ?? 0) : 0,
          checkedAt: new Date().toISOString(),
          ...(reason ? { error: reason } : {}),
          authorization: authorization as NonNullable<
            ToolDef['probe']
          >['authorization'],
        },
      };
    });
  }

  private oauthFlowKey(def: ToolDef, actor?: ToolServerAccountActor): string {
    if (!def.credentialOwnership) return def.id;
    if (!actor) throw new ConnectedAccountActorRequiredError();
    return `${def.id}\u0000${actor.principalId}`;
  }

  private dropOAuthFlows(id: string): void {
    for (const key of [...this.oauthFlows.keys()])
      if (key === id || key.startsWith(`${id}\u0000`))
        this.oauthFlows.delete(key);
  }

  /** #3279: the credential owner an account action writes or reads. */
  private accountOwner(
    def: ToolDef,
    actor?: ToolServerAccountActor,
  ): CredentialOwner {
    if (!def.credentialOwnership) return INSTANCE_CREDENTIAL_OWNER;
    if (!actor) throw new ConnectedAccountActorRequiredError();
    if (actor.owner === 'instance') {
      if (def.credentialOwnership.allowInstanceFallback !== true)
        throw new StationOwnedToolServerError(
          'This integration does not use a shared account.',
        );
      return INSTANCE_CREDENTIAL_OWNER;
    }
    return principalCredentialOwner(actor.principalId, actor.projectSlug);
  }

  /** Personal resource reads never join an agent or shared, long-lived MCP connection. */
  async readAppResource(
    id: string,
    principalId: string,
    input: AppResourceRequest,
    signal: AbortSignal,
    enabled: () => boolean,
  ) {
    const claim = this.mcpCustody.acquire(id, 'app');
    let failed = false;
    let account: StationToolServerOAuthProvider | undefined;
    try {
      if (!this.configLoader.readIntegrationAppDefinition(id))
        return { state: 'unconfigured' };
      const { definition: def, contributed } =
        await this.loadIntegrationWithOwnership(id);
      if (contributed || !matchesAppResource(def, input))
        return { state: 'mismatch' };
      if (def.enabled === false) return { state: 'disabled' };
      const provider = this.createOAuthProvider(
        def,
        principalCredentialOwner(principalId),
      );
      account = provider;
      if (!(await provider.tokens())) return { state: 'sign-in' };
      if (input.action === 'status') return { state: 'connected' };
      const check = async () => {
        await this.requireCurrentDefinition(claim, def);
        signal.throwIfAborted();
        if (!enabled()) throw new Error('Connected app data disabled');
      };
      await check();
      let presented: string | undefined;
      const conn = await this.establishChild(def, async (child) =>
        claim.connect(child, {
          authProvider: {
            token: async () => {
              await check();
              presented = await provider.accessToken();
              return presented;
            },
            onUnauthorized: async () => {
              await check();
              await provider.accessToken(presented);
            },
          },
          authorizationFetch: (fetch) => provider.authorizationFetch(fetch),
        }),
      );
      await check();
      const uri = input.uri;
      const raw = await conn.client.readResource(
        { uri },
        { signal, timeout: 20_000 },
      );
      await check();
      if (!presented || (await provider.tokens())?.access_token !== presented)
        return { state: 'sign-in' };
      return { state: 'ready', text: appResourceJson(raw, uri) };
    } catch (error) {
      failed = true;
      // The OAuth coordinator retires rejected grants. Distinguish that
      // case from an outage so the pane can remove previously read data.
      if (account && !(await account.tokens())) return { state: 'sign-in' };
      throw error;
    } finally {
      await this.releaseAfterOperation(claim, failed);
    }
  }

  /** Connect options for a remote integration: its provider and fetch guard. */
  private async oauthConnectOptions(def: ToolDef) {
    if (def.transport !== 'sse' && def.transport !== 'streamable-http')
      return {};
    const provider = this.createOAuthProvider(def);
    return {
      authProvider: await provider.forTransport(),
      authorizationFetch: (fetch: FetchLike) =>
        provider.authorizationFetch(fetch),
    };
  }

  private createOAuthProvider(
    def: ToolDef,
    owner: CredentialOwner = INSTANCE_CREDENTIAL_OWNER,
    scopes?: readonly string[],
  ): StationToolServerOAuthProvider {
    const client = toolServerOAuthClientConfig(
      def,
      this.integrationSecretResolver,
      { homeDir: this.configLoader.getProjectHomeDir() },
    );
    const resourceIdentity = toolServerOAuthResourceIdentity(def);
    if (!resourceIdentity)
      throw new Error('OAuth tool server endpoint is missing or invalid');
    return new StationToolServerOAuthProvider(
      toolServerCredentialStoreFor(
        this.configLoader.getProjectHomeDir(),
        owner,
      ),
      def.id,
      resourceIdentity,
      toolServerOAuthRedirectUrl(this.serverPort, def.id),
      {
        tokensSaved: (refresh) => {
          if (refresh) toolServerOAuth.add(1, { outcome: 'refresh-succeeded' });
        },
        authorizationRedirect: (afterRefresh) => {
          if (afterRefresh)
            toolServerOAuth.add(1, { outcome: 'refresh-failed' });
        },
      },
      owner,
      withRequestedScopes(client, scopes),
    );
  }

  private credentialStore(): ToolServerCredentialStore {
    return new ToolServerCredentialStore(this.configLoader.getProjectHomeDir());
  }

  async applyDisabledTools(
    id: string,
    disabledTools: string[],
  ): Promise<ToolDef> {
    this.assertMutableIntegration(id);
    const loaded = await this.loadIntegrationWithOwnership(id);
    if (loaded.contributed) {
      throw new Error(
        'Package-supplied integration definitions are read-only; uninstall or update the owning package instead',
      );
    }
    const existing = loaded.definition;
    const updated = { ...existing, disabledTools: [...new Set(disabledTools)] };
    await this.saveIntegration(updated);
    return updated;
  }

  async resetRuntimeState(): Promise<{
    rebuilt: boolean;
    scope: 'integration' | 'runtime';
    localCleanup: MCPLocalCleanup;
  }> {
    const resetIntegrationState = () => {
      this.mcpConfigs.clear();
      this.mcpConnectionStatus.clear();
      this.integrationMetadata.clear();
      this.agentTools.clear();
      this.toolNameMapping.clear();
      this.oauthFlows.clear();
    };
    const localCleanup = await this.mcpCustody.reset(resetIntegrationState);
    if (localCleanup.state !== 'settled')
      return { rebuilt: false, scope: 'runtime', localCleanup };
    if (!this.resetAllRuntimeProjections) {
      return { rebuilt: false, scope: 'integration', localCleanup };
    }
    try {
      await this.resetAllRuntimeProjections(() => {});
      return { rebuilt: true, scope: 'integration', localCleanup };
    } catch {
      return { rebuilt: false, scope: 'runtime', localCleanup };
    }
  }

  async probeIntegration(
    id: string,
    actor?: ToolServerAccountActor,
    expectedReview?: string,
  ): Promise<ToolDef> {
    const claim = this.mcpCustody.acquire(id, 'probe');
    let retained = false;
    let failed = false;
    try {
      const loaded = await this.loadIntegrationWithOwnership(id);
      const existing = loaded.definition;
      if (existing.executionReviewRequired && !expectedReview)
        throw new ToolServerWriteRefused('Review the saved tool server again.');
      if (expectedReview && this.executionReview(existing) !== expectedReview)
        throw new ToolServerWriteRefused(
          'The tool server changed. Review its saved settings again.',
        );
      if (existing.credentialOwnership) {
        return await this.probeAccount(existing, claim, actor, () => {
          retained = true;
        });
      }
      const liveContributed = loaded.contributed;
      const oauthProvider =
        existing.transport === 'sse' || existing.transport === 'streamable-http'
          ? this.createOAuthProvider(existing)
          : undefined;
      let oauthTransport: Transport | undefined;
      try {
        const connection = await this.establishChild(existing, async (child) =>
          claim.connect(child, {
            singleStdioProcess: Boolean(expectedReview),
            authProvider: await oauthProvider?.forTransport(),
            ...(oauthProvider
              ? {
                  authorizationFetch: (fetch) =>
                    oauthProvider.authorizationFetch(fetch),
                }
              : {}),
            onTransport: (value) => {
              oauthTransport = value;
            },
          }),
        );
        const checkedAt = new Date().toISOString();
        const probe = {
          ok: true,
          toolCount: connection.tools.length,
          // CI-R15: keep the names this probe observed, bounded. The live tool
          // catalogue only fills once a session opens a client, so without this
          // the detail page can count tools it can never name.
          toolNames: connection.tools
            .slice(0, PROBE_TOOL_NAME_LIMIT)
            .map((tool) => tool.name),
          tools: probeToolMetadata(connection),
          checkedAt,
        };
        await this.requireCurrentDefinition(claim, existing);
        const updated = { ...existing, probe };
        // Probe state is an internal projection write. It must retain an
        // operator-authored binding reference without reopening the public
        // integration authoring boundary.
        if (!liveContributed)
          await this.configLoader.updateIntegration(id, (current) => {
            if (
              !claim.isCurrent() ||
              !sameMCPConnectionDefinition(existing, current)
            )
              throw new MCPLocalCustodyError('stale');
            return { ...current, probe };
          });
        toolServerProbes.add(1, { outcome: 'success' });
        if (!claim.isCurrent()) throw new MCPLocalCustodyError('stale');
        // Reconnect means a new connection, not the one that still answers.
        toolServerConnectionsFor(this.mcpCustody).renew(id);
        return updated;
      } catch (error) {
        captureToolServerOperationFailure(error, 'probe', id, this.logger);
        await this.requireCurrentDefinition(claim, existing);
        if (liveContributed) {
          const checkedAt = new Date().toISOString();
          const message = formatToolServerFailure(
            classifyToolServerProbeFailure(error, existing.transport),
          );
          toolServerProbes.add(1, { outcome: 'failure' });
          return {
            ...existing,
            probe: { ok: false, error: message, toolCount: 0, checkedAt },
          };
        }
        const authorizationUrl = oauthProvider?.takeAuthorizationUrl();
        if (
          oauthProvider &&
          authorizationUrl &&
          oauthTransport &&
          'finishAuth' in oauthTransport
        ) {
          requireHttpAuthorizationUrl(authorizationUrl);
          claim.retainForOAuth();
          const previous = this.oauthFlows.get(id);
          if (previous) {
            const cleanup = await this.mcpCustody.release(previous.claim);
            if (cleanup.state !== 'settled')
              throw new MCPLocalCustodyError(cleanup.state);
          }
          this.oauthFlows.set(id, {
            provider: oauthProvider,
            resourceIdentity:
              toolServerOAuthResourceIdentity(existing) ??
              (() => {
                throw new Error(
                  'OAuth tool server endpoint is missing or invalid',
                );
              })(),
            claim,
          });
          const tokens = await claim.run(() => oauthProvider.tokens());
          const health = await this.saveAuthorizationHealth(
            id,
            toolServerOAuthResourceIdentity(existing) as string,
            tokens?.refresh_token
              ? 'token-expired-refresh-failed'
              : 'awaiting-operator-consent',
            tokens?.refresh_token
              ? 'Stored refresh token was rejected; operator consent is required'
              : undefined,
            claim,
          );
          if (!claim.isCurrent()) throw new MCPLocalCustodyError('stale');
          retained = true;
          return health;
        }
        const checkedAt = new Date().toISOString();
        const message = formatToolServerFailure(
          classifyToolServerProbeFailure(error, existing.transport),
        );
        const probe = { ok: false, error: message, toolCount: 0, checkedAt };
        const updated = { ...existing, probe };
        if (!liveContributed)
          await this.configLoader.updateIntegration(id, (current) => {
            if (
              !claim.isCurrent() ||
              !sameMCPConnectionDefinition(existing, current)
            )
              throw new MCPLocalCustodyError('stale');
            return { ...current, probe };
          });
        toolServerProbes.add(1, { outcome: 'failure' });
        if (!claim.isCurrent()) throw new MCPLocalCustodyError('stale');
        this.logger.warn('Tool server probe failed', {
          toolId: id,
          error: message,
        });
        return updated;
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (!retained) {
        for (const [key, flow] of this.oauthFlows)
          if (flow.claim === claim) this.oauthFlows.delete(key);
        await this.releaseAfterOperation(claim, failed);
      }
    }
  }

  /**
   * #3279: probe a person-owned integration as the caller. Success records
   * the tool catalog; nothing about one person's account is written to the
   * integration's shared probe/health record. The returned probe is the
   * caller's own view.
   */
  private async probeAccount(
    existing: ToolDef,
    claim: MCPLocalClaim,
    actor: ToolServerAccountActor | undefined,
    retain: () => void,
  ): Promise<ToolDef> {
    const owner = this.accountOwner(existing, actor);
    const resourceIdentity = toolServerOAuthResourceIdentity(existing);
    if (!resourceIdentity)
      throw new StationOwnedToolServerError(
        'Connected-account integrations require an SSE or streamable HTTP endpoint',
      );
    const provider = this.createOAuthProvider(existing, owner);
    let transport: Transport | undefined;
    const checkedAt = new Date().toISOString();
    try {
      const connection = await this.establishChild(existing, async (child) =>
        claim.connect(child, {
          authProvider: await provider.forTransport(),
          authorizationFetch: (fetch) => provider.authorizationFetch(fetch),
          onTransport: (value) => {
            transport = value;
          },
        }),
      );
      await this.requireCurrentDefinition(claim, existing);
      await writePrincipalToolCatalog(
        this.configLoader.getProjectHomeDir(),
        existing.id,
        resourceIdentity,
        connection.tools,
      );
      toolServerProbes.add(1, { outcome: 'success' });
      return {
        ...existing,
        probe: {
          ok: true,
          toolCount: connection.tools.length,
          toolNames: connection.tools
            .slice(0, PROBE_TOOL_NAME_LIMIT)
            .map((tool) => tool.name),
          checkedAt,
          tools: probeToolMetadata(connection),
          authorization: { state: 'authorized' },
        },
      };
    } catch (error) {
      captureToolServerOperationFailure(
        error,
        'probe',
        existing.id,
        this.logger,
      );
      await this.requireCurrentDefinition(claim, existing);
      const authorizationUrl = provider.takeAuthorizationUrl();
      if (authorizationUrl && transport && 'finishAuth' in transport) {
        requireHttpAuthorizationUrl(authorizationUrl);
        claim.retainForOAuth();
        const flowKey = this.oauthFlowKey(existing, actor);
        const previous = this.oauthFlows.get(flowKey);
        if (previous) {
          const cleanup = await this.mcpCustody.release(previous.claim);
          if (cleanup.state !== 'settled')
            throw new MCPLocalCustodyError(cleanup.state);
        }
        this.oauthFlows.set(flowKey, { provider, resourceIdentity, claim });
        retain();
        return {
          ...existing,
          probe: {
            ok: false,
            toolCount: 0,
            checkedAt,
            authorization: { state: 'awaiting-operator-consent' },
          },
        };
      }
      toolServerProbes.add(1, { outcome: 'failure' });
      return {
        ...existing,
        probe: {
          ok: false,
          toolCount: 0,
          checkedAt,
          error: formatToolServerFailure(
            classifyToolServerProbeFailure(error, existing.transport),
          ),
        },
      };
    }
  }

  getAgentTools(slug: string): ToolInfo[] {
    const tools = this.agentTools.get(slug) || [];
    return tools.map((tool: Tool<any> & { description?: string }) =>
      this.toToolInfo(tool),
    );
  }

  getMCPToolCatalog(): ToolInfo[] {
    const catalog = new Map<string, ToolInfo>();

    for (const tools of this.agentTools.values()) {
      for (const tool of tools) {
        const info = this.toToolInfo(
          tool as Tool<any> & { description?: string },
        );
        catalog.set(`${info.server ?? 'local'}:${info.toolName}`, info);
      }
    }

    return Array.from(catalog.values());
  }

  /**
   * Reuse the protocol-owning connection or acquire a short-lived connection
   * under the same integration custody fence.
   */
  private readonly eventStreams = new Set<string>();

  private async withMcpConnection<T>(
    serverId: string,
    operation:
      | 'connect'
      | 'resource-read'
      | 'tool-call'
      | 'prompt-read'
      | 'event-read',
    fn: (conn: MCPConnection, assertCurrent: () => void) => Promise<T>,
    {
      openOnly = false,
      signal,
      expectedPlugin,
    }: {
      openOnly?: boolean;
      signal?: AbortSignal;
      expectedPlugin?: ToolDef;
    } = {},
  ): Promise<T> {
    signal?.throwIfAborted();
    const claim = this.mcpCustody.acquire(serverId, 'app');
    const run = async (conn: MCPConnection) => {
      const assertCurrent = () => {
        signal?.throwIfAborted();
        if (!claim.isCurrent() || conn.isUsable?.() === false)
          throw new MCPLocalCustodyError('stale');
      };
      assertCurrent();
      const result = await fn(conn, assertCurrent);
      assertCurrent();
      return result;
    };
    let failed = false;
    try {
      const loaded = expectedPlugin
        ? await this.configLoader.loadIntegrationWithOwnership(serverId)
        : undefined;
      if (
        expectedPlugin &&
        (!loaded?.contributed ||
          !sameMCPConnectionDefinition(expectedPlugin, loaded.definition))
      )
        throw new MCPLocalCustodyError('stale');
      const def =
        loaded?.definition ??
        (await this.configLoader.loadIntegration(serverId));
      signal?.throwIfAborted();
      if (!claim.isCurrent()) throw new MCPLocalCustodyError('stale');
      if (def.enabled === false) {
        throw new MCPServerDisabledError(
          `MCP server '${serverId}' is disabled`,
        );
      }
      // These requests have no turn principal to select a connected account.
      // They may not borrow an instance credential.
      if (def.credentialOwnership)
        throw new StationOwnedToolServerError(
          operation === 'event-read'
            ? 'Event discovery requires a shared account.'
            : "MCP Apps are not available yet for integrations that use each person's own account.",
        );

      if (operation === 'event-read' && def.transport !== 'streamable-http')
        throw new StationOwnedToolServerError(
          'Event discovery requires a Streamable HTTP connection.',
        );

      const active = this.mcpConfigs.get(serverId);
      if (active) {
        try {
          return await run(active);
        } catch (error) {
          if (error instanceof MCPAppsToolAccessError) throw error;
          throw captureToolServerOperationFailure(
            error,
            operation,
            serverId,
            this.logger,
          );
        }
      }

      if (openOnly)
        throw new StationOwnedToolServerError('MCP server is not connected');
      let conn: MCPConnection;
      try {
        conn = await this.establishChild(def, async (child) => {
          const options = await this.oauthConnectOptions(def);
          signal?.throwIfAborted();
          return claim.connect(child, options);
        });
        await this.requireCurrentDefinition(claim, def);
      } catch (error) {
        throw captureToolServerOperationFailure(
          error,
          'connect',
          serverId,
          this.logger,
        );
      }
      try {
        return await run(conn);
      } catch (error) {
        if (error instanceof MCPAppsToolAccessError) throw error;
        throw captureToolServerOperationFailure(
          error,
          operation,
          serverId,
          this.logger,
        );
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await this.releaseAfterOperation(claim, failed);
    }
  }

  /** Snapshot only: history discovery must never start an installed server. */
  async getOpenMCPUIToolCatalog(
    serverId: string,
  ): Promise<MCPUIToolCatalogResult> {
    const def = this.configLoader.readIntegrationAppDefinition(serverId);
    if (!def || def.enabled === false || def.credentialOwnership)
      return { available: false };
    const tools = this.openAppTools(serverId, def);
    return tools ? { available: true, tools } : { available: false };
  }

  private openAppTools(serverId: string, def: ToolDef) {
    const conn = this.mcpConfigs.get(serverId);
    const tools = isBuiltinStationControl(serverId, def)
      ? stationControlAppCatalog().tools
      : conn && conn.isUsable?.() !== false
        ? conn.tools
        : undefined;
    return tools?.filter(
      (tool) =>
        !mcpToolDisabled(serverId, tool.originalName, def.disabledTools),
    );
  }

  getOpenMCPAppResourceUri(ref: string): string | undefined {
    const parsed = parseMcpToolRef(ref);
    if (!parsed) return undefined;
    const def = this.configLoader.readIntegrationAppDefinition(parsed.serverId);
    if (!def || def.enabled === false || def.credentialOwnership)
      return undefined;
    const tool = this.openAppTools(parsed.serverId, def)?.find(
      (tool) => tool.originalName === parsed.toolName,
    );
    const uri = extractMCPAppsToolMetadata(tool).resourceUri;
    return uri && /^ui:\/\/[^\s]+$/.test(uri) && uri.length <= 2048
      ? uri
      : undefined;
  }

  /**
   * The MCP-UI tool catalog for one server. Each tool carries its raw name
   * (`originalName`), raw `_meta`, and `ui.resourceUri` — the fields the
   * resolver needs that the engine-facing catalog drops. An available result
   * is authoritative even when every tool is disabled and `tools` is empty;
   * only an unavailable result permits compatibility-catalog fallback.
   */
  async getMCPUIToolCatalog(
    serverId: string,
    openOnly = false,
  ): Promise<MCPUIToolCatalogResult> {
    if (openOnly) return this.getOpenMCPUIToolCatalog(serverId);
    try {
      const tools = await this.withMcpConnection(
        serverId,
        'connect',
        async (conn) => {
          const def = await this.configLoader.loadIntegration(serverId);
          return conn.tools.filter(
            (tool) =>
              !mcpToolDisabled(serverId, tool.originalName, def.disabledTools),
          );
        },
      );
      return { available: true, tools };
    } catch (error) {
      if (error instanceof MCPServerDisabledError) {
        return { available: true, tools: [] };
      }
      return { available: false };
    }
  }

  /**
   * Read the content of a declared UI resource (SEP-1865) over Station's MCP
   * connection. Caller MUST pass a `uri` already
   * pinned to the resolved tool's declared `_meta.ui.resourceUri` — this method
   * does not accept arbitrary client URIs. Text content is byte-capped to guard
   * against oversized/hostile resources.
   */
  async readMCPUIResource(
    serverId: string,
    uri: string,
    openOnly = false,
  ): Promise<{
    uri: string;
    mimeType?: string;
    text?: string;
    blob?: string;
    truncated?: boolean;
    _meta?: Record<string, unknown>;
    ui?: MCPAppsUiMetadata;
  }> {
    const def =
      serverId === 'station-control'
        ? this.configLoader.readIntegrationAppDefinition(serverId)
        : undefined;
    if (def && isBuiltinStationControl(serverId, def)) {
      if (def.enabled === false || def.credentialOwnership)
        throw new MCPServerDisabledError('MCP App unavailable');
      const catalog = await this.getOpenMCPUIToolCatalog(serverId);
      if (
        !catalog.available ||
        !catalog.tools.some(
          (tool) => extractMCPAppsToolMetadata(tool).resourceUri === uri,
        )
      )
        throw new StationOwnedToolServerError(
          'MCP App resource is not declared by an enabled tool',
        );
      const resource = stationControlAppCatalog().resources.find(
        (resource) => resource.uri === uri,
      );
      if (!resource)
        throw new StationOwnedToolServerError('MCP App resource unavailable');
      return { ...resource, ui: extractMCPAppsResourceMetadata(resource) };
    }
    return this.withMcpConnection(
      serverId,
      'resource-read',
      async (conn) => {
        const raw = await conn.client.readResource({ uri });
        const content = firstResourceContent(raw);
        if (!content) {
          throw new StationOwnedToolServerError(
            'MCP resource returned no content',
          );
        }

        let text = stringField(content, 'text');
        let truncated = false;
        if (
          typeof text === 'string' &&
          text.length > MCP_UI_RESOURCE_TEXT_CAP
        ) {
          text = text.slice(0, MCP_UI_RESOURCE_TEXT_CAP);
          truncated = true;
        }
        const meta = recordField(content, '_meta');
        const ui = extractMCPAppsResourceMetadata(content);
        const hasUiPolicy = Boolean(ui.csp || ui.permissions);

        return {
          uri,
          mimeType: stringField(content, 'mimeType'),
          text,
          blob: stringField(content, 'blob'),
          truncated: truncated || undefined,
          ...(meta ? { _meta: meta } : {}),
          ...(hasUiPolicy ? { ui } : {}),
        };
      },
      { openOnly },
    );
  }

  /**
   * Read a UI resource the **mcp-ui.dev** way: call the tool over Station's MCP
   * connection and extract the `ui://…` resource embedded in its result
   * content. Unlike SEP-1865 (`readMCPUIResource`), the mcp-ui.dev convention
   * only returns the UI as part of a tool result — so this CALLS the tool. (The
   * voltagent client strips `resource` blocks from tool results, which is why
   * all MCP-UI reads use the raw Station client.) The host gates this to
   * read-only-pinned components; args are fixed to `{}` (no client input); text
   * is byte-capped like the declared read.
   */
  async readMCPUIResourceFromTool(
    serverId: string,
    toolName: string,
  ): Promise<{
    uri: string;
    mimeType?: string;
    text?: string;
    blob?: string;
    truncated?: boolean;
  }> {
    await this.assertMcpUiToolEnabled(serverId, toolName);
    return this.withMcpConnection(serverId, 'tool-call', async (conn) => {
      const result = await conn.client.callTool({
        name: toolName,
        arguments: {},
      });
      const content = firstEmbeddedUiResource(
        (result as { content?: unknown })?.content,
      );
      if (!content) {
        throw new StationOwnedToolServerError(
          'MCP tool returned no embedded UI resource',
        );
      }

      let text = stringField(content, 'text');
      let truncated = false;
      if (typeof text === 'string' && text.length > MCP_UI_RESOURCE_TEXT_CAP) {
        text = text.slice(0, MCP_UI_RESOURCE_TEXT_CAP);
        truncated = true;
      }

      return {
        uri: stringField(content, 'uri') ?? `ui://${serverId}/${toolName}`,
        mimeType: stringField(content, 'mimeType'),
        text,
        blob: stringField(content, 'blob'),
        truncated: truncated || undefined,
      };
    });
  }

  /** The model audience is independent of the App audience. Revalidate
   * the connection lease after the gateway checks the live grant. */
  async withPluginTools<T>(
    expectedPlugin: ToolDef,
    signal: AbortSignal,
    use: (
      tools: MCPConnection['tools'],
      call: (name: string, args: Record<string, unknown>) => Promise<unknown>,
    ) => Promise<T>,
  ): Promise<T> {
    const serverId = expectedPlugin.id;
    return this.withMcpConnection(
      serverId,
      'tool-call',
      async (connection, assertCurrent) => {
        const tools = connection.tools.filter((tool) =>
          isMCPAppsToolVisibleTo(tool, 'model'),
        );
        return use(tools, async (name, args) => {
          assertCurrent();
          const result = await connection.client.callTool({
            name,
            arguments: args,
          });
          return requireToolServerResult(
            result,
            'tool-call',
            serverId,
            this.logger,
          );
        });
      },
      { signal, expectedPlugin },
    );
  }

  /**
   * Proxy a View-initiated MCP tool call (the host bridge `tools/call`) over
   * Station's raw client. The full `CallToolResult` is preserved, including
   * resource blocks and structured content. The connection is pinned to
   * `serverId`, and approval policy is enforced host-side before invocation.
   */
  async callMCPUITool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown> = {},
  ): Promise<unknown> {
    await this.assertMcpUiToolEnabled(serverId, toolName);
    return this.withMcpConnection(serverId, 'tool-call', async (conn) => {
      const tool = conn.tools.find(
        (candidate) => candidate.originalName === toolName,
      );
      if (!tool || !isMCPAppsToolVisibleTo(tool, 'app')) {
        throw new MCPAppsToolAccessError(serverId, toolName);
      }
      const result = await conn.client.callTool({
        name: tool.originalName,
        arguments: args ?? {},
      });
      return requireToolServerResult(
        result,
        'tool-call',
        serverId,
        this.logger,
      );
    });
  }

  /**
   * #3284: the prompts a server offers, over the same Station-owned
   * connection its tools use. A server that does not declare the `prompts`
   * capability offers none (an empty list, not an error).
   */
  async listMCPPrompts(serverId: string): Promise<Prompt[]> {
    return this.withMcpConnection(serverId, 'prompt-read', async (conn) => {
      if (!conn.negotiation.serverCapabilities?.prompts) return [];
      const prompts: Prompt[] = [];
      let cursor: string | undefined;
      // Bounded: a server that pages forever is refused, not truncated.
      for (let page = 0; page < MCP_PROMPT_LIST_MAX_PAGES; page++) {
        const result = await conn.client.listPrompts(
          cursor ? { cursor } : undefined,
        );
        prompts.push(...result.prompts);
        cursor = result.nextCursor;
        if (!cursor) return prompts;
      }
      throw new StationOwnedToolServerError(
        `MCP server '${serverId}' lists more prompt pages than Station reads (${MCP_PROMPT_LIST_MAX_PAGES}).`,
      );
    });
  }

  /** #3284: read one prompt with string arguments (`prompts/get`). */
  async getMCPPrompt(
    serverId: string,
    name: string,
    args: Record<string, string>,
  ): Promise<GetPromptResult> {
    return this.withMcpConnection(serverId, 'prompt-read', (conn) =>
      conn.client.getPrompt({ name, arguments: args }),
    );
  }

  private async readEventCatalog(
    conn: MCPConnection,
    signal: AbortSignal,
  ): Promise<Extract<ToolServerEventCatalog, { supported: true }>> {
    const events: ToolServerEventDescriptor[] = [];
    const names = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let bytes = 0;
    for (let page = 0; page < 8; page += 1) {
      const result = await conn.client.request(
        { method: 'events/list', params: cursor ? { cursor } : {} },
        mcpEventListResult,
        { signal, timeout: 10_000 },
      );
      for (const event of result.events) {
        if (names.has(event.name))
          throw new StationOwnedToolServerError(
            'The event catalog has duplicate names.',
          );
        names.add(event.name);
        if (!describeEventArgumentHeaders(event.inputSchema)) {
          this.logger.warn('Ignored event with invalid routing headers', {
            serverId: conn.serverId,
          });
          continue;
        }
        bytes += Buffer.byteLength(JSON.stringify(event)) + 1;
        if (events.length >= 512 || bytes > 256 * 1024)
          return { supported: true, events, truncated: true };
        events.push(event);
      }
      cursor = result.nextCursor;
      if (!cursor) return { supported: true, events };
      if (cursors.has(cursor))
        throw new StationOwnedToolServerError(
          'The event catalog has a repeated cursor.',
        );
      cursors.add(cursor);
    }
    return { supported: true, events, truncated: true };
  }

  async discoverMCPEvents(serverId: string): Promise<ToolServerEventCatalog> {
    const signal = AbortSignal.timeout(10_000);
    return this.withMcpConnection<ToolServerEventCatalog>(
      serverId,
      'event-read',
      (conn) =>
        supportsMcpEvents(conn)
          ? this.readEventCatalog(conn, signal)
          : Promise.resolve({ supported: false }),
      { signal },
    );
  }

  private async eventArgumentHeaders(
    conn: MCPConnection,
    input: ToolServerEventPollInput | ToolServerEventStreamInput,
    signal: AbortSignal,
  ): Promise<Record<string, string> | undefined> {
    const args = input.arguments;
    if (!args || Object.keys(args).length === 0) return undefined;
    const catalog = await this.readEventCatalog(conn, signal);
    const event = catalog.events.find(({ name }) => name === input.name);
    if (!event)
      throw new StationOwnedToolServerError('The Event type is unavailable.');
    const declarations = describeEventArgumentHeaders(event.inputSchema);
    if (!declarations)
      throw new StationOwnedToolServerError(
        'The Event routing headers are invalid.',
      );
    return buildEventArgumentHeaders(declarations, args);
  }

  async pollMCPEvents(
    serverId: string,
    input: ToolServerEventPollInput,
    signal: AbortSignal,
  ): Promise<ToolServerEventPollPage> {
    return this.withMcpConnection(
      serverId,
      'event-read',
      async (conn, assertCurrent) => {
        signal.throwIfAborted();
        if (!supportsMcpEvents(conn)) return { supported: false };
        const maxEvents = input.maxEvents ?? 25;
        const headers = await this.eventArgumentHeaders(conn, input, signal);
        assertCurrent();
        const page = await conn.client.request(
          { method: 'events/poll', params: { ...input, maxEvents } },
          mcpEventPollResult,
          { signal, timeout: 10_000, headers },
        );
        if (
          page.events.length > maxEvents ||
          Buffer.byteLength(JSON.stringify(page)) > 256 * 1024
        )
          throw new StationOwnedToolServerError(
            'The event page exceeds the read limit.',
          );
        if (
          page.events.some(
            (event) => event.name !== undefined && event.name !== input.name,
          )
        )
          throw new StationOwnedToolServerError(
            'The event page contains a different event type.',
          );
        return {
          supported: true,
          ...page,
          truncated: page.cursor !== null && page.truncated,
        };
      },
      { signal },
    );
  }

  async readMCPEventStream(
    serverId: string,
    input: ToolServerEventStreamInput,
    receive: (
      frame: ToolServerEventStreamFrame,
      assertCurrent: () => void,
    ) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.eventStreams.has(serverId) || this.eventStreams.size >= 4)
      throw new StationOwnedToolServerError(
        'There are too many open event streams.',
      );
    this.eventStreams.add(serverId);
    try {
      await this.withMcpConnection(
        serverId,
        'event-read',
        async (conn, assertCurrent) => {
          if (!supportsMcpEvents(conn) || !conn.readEventStream)
            throw new StationOwnedToolServerError(
              'This tool server does not offer Events streams.',
            );
          const headers = await this.eventArgumentHeaders(conn, input, signal);
          assertCurrent();
          await conn.readEventStream(
            input,
            async (frame) => {
              assertCurrent();
              await receive(frame, assertCurrent);
            },
            signal,
            headers,
          );
        },
        { signal },
      );
    } finally {
      this.eventStreams.delete(serverId);
    }
  }

  private async assertMcpUiToolEnabled(
    serverId: string,
    toolName: string,
  ): Promise<void> {
    const def = await this.configLoader.loadIntegration(serverId);
    if (mcpToolDisabled(serverId, toolName, def.disabledTools)) {
      throw new MCPToolDisabledError(
        `MCP tool '${toolName}' is disabled for server '${serverId}'`,
      );
    }
  }

  getConnectionStatus(
    _agentSlug: string,
    toolId: string,
  ): MCPConnectionStatus | undefined {
    return this.mcpConnectionStatus.get(toolId);
  }

  private toToolInfo(tool: Tool<any> & { description?: string }): ToolInfo {
    const mapping = this.toolNameMapping.get(tool.name);

    // Convert Zod schema to JSON schema if parameters is a Zod object
    let parameters = tool.parameters;
    if (parameters && typeof parameters === 'object' && '_def' in parameters) {
      try {
        parameters = zodToJsonSchema(parameters);
      } catch (error) {
        this.logger.warn('Failed to convert Zod schema to JSON schema', {
          tool: tool.name,
          error,
        });
      }
    }

    const server = mapping?.server || null;
    const metadata = extractMCPAppsToolMetadata(tool);
    const ui = metadata.resourceUri
      ? { resourceUri: metadata.resourceUri }
      : undefined;

    return {
      id: tool.id || tool.name,
      name: tool.name,
      originalName: mapping?.original || tool.name,
      server,
      serverId: server ?? undefined,
      toolName: mapping?.tool || tool.name,
      description: tool.description,
      parameters,
      _meta: recordField(tool, '_meta'),
      ui,
      resource: ui ? { uri: ui.resourceUri } : undefined,
    };
  }
}

function sameSecretEnvRefs(
  received: Record<string, string> | undefined,
  existing: Record<string, string> | undefined,
): boolean {
  const receivedEntries = Object.entries(received ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const existingEntries = Object.entries(existing ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return (
    receivedEntries.length === existingEntries.length &&
    receivedEntries.every(
      ([key, value], index) =>
        existingEntries[index]?.[0] === key &&
        existingEntries[index]?.[1] === value,
    )
  );
}

function changesBoundChildExecutionIdentity(
  existing: ToolDef,
  incoming: ToolDef,
): boolean {
  const executionFields: Array<keyof ToolDef> = [
    'kind',
    'transport',
    'command',
    'args',
    'endpoint',
    'env',
    'permissions',
    'timeouts',
    'healthCheck',
    'exposedTools',
    'builtinPolicy',
  ];
  return executionFields.some(
    (field) =>
      JSON.stringify(existing[field]) !== JSON.stringify(incoming[field]),
  );
}

export function openSystemBrowser(
  url: string,
  platform: NodeJS.Platform = process.platform,
  spawnProcess: typeof spawn = spawn,
): void {
  const [command, args] =
    platform === 'darwin'
      ? ['open', [url]]
      : platform === 'win32'
        ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  const options: SpawnOptions = {
    detached: true,
    shell: false,
    stdio: 'ignore',
    windowsHide: true,
  };
  const child = spawnProcess(command, args, options);
  child.unref();
}

export function toolServerOAuthRedirectUrl(port: number, id: string): string {
  return `http://127.0.0.1:${port}/integrations/${encodeURIComponent(id)}/oauth/callback`;
}

/**
 * A person's scope choice for one sign-in replaces the integration default;
 * an empty choice drops it so the server's advertised scopes apply.
 */
function withRequestedScopes(
  client: ToolServerOAuthClientConfig | undefined,
  scopes: readonly string[] | undefined,
): ToolServerOAuthClientConfig | undefined {
  if (scopes === undefined) return client;
  if (scopes.length > 0) return { ...client, scopes, rememberScopes: scopes };
  const { scopes: _default, ...rest } = client ?? {};
  return { ...rest, rememberScopes: [] };
}

/**
 * Raw integration JSON never carries the client-secret binding id; the
 * binding routes own it. A save keeps the existing one, even when the client
 * fields are cleared, so the binding can still be unbound.
 */
function withPreservedOAuthClientSecret(
  def: ToolDef,
  clientSecretRef: string | undefined,
): ToolDef {
  if (!clientSecretRef) return def;
  return {
    ...def,
    oauthClient: { ...(def.oauthClient ?? {}), clientSecretRef },
  };
}

function withAuthorizationRequired(def: ToolDef, reason: string): ToolDef {
  return {
    ...def,
    probe: {
      ok: false,
      error: reason,
      toolCount: 0,
      checkedAt: new Date().toISOString(),
      authorization: { state: 'never-authorized' },
    },
  };
}

function isMissingIntegrationError(error: unknown): boolean {
  return (
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ENOENT') ||
    (error instanceof Error && /^Tool '.+' not found at /.test(error.message))
  );
}

// Cap UI resource text to guard against oversized/hostile resources rendering
// in the host. ~512KB of HTML is far beyond any reasonable panel.
const MCP_UI_RESOURCE_TEXT_CAP = 512 * 1024;
const MCP_PROMPT_LIST_MAX_PAGES = 20;

// MCP `resources/read` returns `{ contents: [{ uri, mimeType?, text?, blob? }] }`.
// Pick the first usable content entry; tolerate a single bare content object.
function firstResourceContent(
  raw: unknown,
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const contents = (raw as { contents?: unknown }).contents;
  if (Array.isArray(contents)) {
    return contents.find(
      (entry) => entry && typeof entry === 'object' && !Array.isArray(entry),
    ) as Record<string, unknown> | undefined;
  }
  return raw as Record<string, unknown>;
}

// mcp-ui.dev tools embed the UI as `{ type: 'resource', resource: { uri,
// mimeType, text } }` in the tool-call result `content[]`. Pick the first entry
// that looks like a renderable UI resource (a `ui://` uri or an HTML/mcp-app
// mimeType) carrying inline text.
function firstEmbeddedUiResource(
  content: unknown,
): Record<string, unknown> | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const entry of content) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if ((entry as Record<string, unknown>).type !== 'resource') continue;
    const resource = recordField(entry as Record<string, unknown>, 'resource');
    if (!resource || typeof resource.text !== 'string') continue;
    const uri = stringField(resource, 'uri') ?? '';
    const mimeType = stringField(resource, 'mimeType') ?? '';
    if (
      uri.startsWith('ui://') ||
      /text\/html/i.test(mimeType) ||
      /mcp-app/i.test(mimeType)
    ) {
      return resource;
    }
  }
  return undefined;
}

function recordField(
  record: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown> | undefined {
  const value = record?.[key];
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringField(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = record?.[key];
  return typeof value === 'string' ? value : undefined;
}
