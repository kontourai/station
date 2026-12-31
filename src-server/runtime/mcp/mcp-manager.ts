/**
 * MCP (Model Context Protocol) management functions
 * Handles MCP server lifecycle, tool loading, and tool name normalization
 */

import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import {
  type MCPConnection,
  type MCPElicitationRoute,
  type MCPLocalClaim,
  type MCPLocalConnectionCustody,
  MCPLocalCustodyError,
  type MCPToolInfo,
  withMCPChildEnvironment,
} from '@kontourai/station-shared/mcp';
import {
  mcpToolDisabled,
  originalMcpToolName,
} from '@kontourai/station-shared/mcp-tool-selection';
import { DEFAULT_SERVER_PORT } from '@kontourai/station-shared/ports';
import type { FetchLike } from '@modelcontextprotocol/client';
import type { Tool } from '@voltagent/core';
import type { ConfigLoader } from '../../domain/config-loader.js';
import { readIntegrationInstanceId } from '../../domain/config-loader-storage.js';
import { wrapPlatformMutationGatedTools } from '../../services/evidence/platform-mutation-gate.js';
import { connectedAccountOwnerIdForTurnAccount } from '../../services/identity/connected-account-owner.js';
import type { MCPToolProvenanceGeneration } from '../../services/orchestration/mcp-tool-provenance.js';
import { toolServerOAuthRedirectUrl } from '../../services/plugins/mcp-service.js';
import {
  type AttestedProposalSubject,
  attestProposalSourceContext,
} from '../../services/plugins/plugin-proposal-provenance.js';
import {
  principalCatalogToolInfos,
  readPrincipalToolCatalog,
  writePrincipalToolCatalog,
} from '../../services/plugins/principal-tool-catalog.js';
import { ToolServerCredentialStore } from '../../services/plugins/tool-server-credential-store.js';
import {
  ConnectAccountRequiredError,
  captureToolServerOperationFailure,
  requireToolServerResult,
  StationOwnedToolServerError,
  StationToolServerOAuthProvider,
  toolServerCredentialCandidates,
  toolServerCredentialStoreFor,
  toolServerOAuthClientConfig,
  toolServerOAuthResourceIdentity,
} from '../../services/plugins/tool-server-oauth.js';
import { establishMcpSecretChild } from '../../services/secrets/mcp-secret-child-env.js';
import type { IntegrationSecretResolver } from '../../services/secrets/secret-binding-administration.js';
import {
  mcpLifecycle,
  mcpNegotiationDuration,
  mcpNegotiations,
} from '../../telemetry/metrics.js';
import { STATION_BROWSER_MCP_SERVER_ID } from '../../tools/station-browser-policy.js';
import {
  builtinStationApiServerId,
  isBuiltinStationControl,
  withStationControlRuntimeEnv,
} from '../bootstrap/station-control-runtime-env.js';
import { currentAuthorizedTurnCorrelation } from '../conversation/authorized-turn-correlation.js';
import { currentNativeForegroundRelay } from '../conversation/native-foreground-invocation.js';
import {
  type MCPToolNameMappingEntry,
  matchesToolPattern as matchMCPToolPattern,
  normalizeLoadedMCPTools,
  getNormalizedToolName as resolveNormalizedToolName,
  getOriginalToolName as resolveOriginalToolName,
} from '../tools/mcp-tool-names.js';
import { markTrustedNativeStationControlTool } from '../tools/tool-provenance.js';
import { createBuiltinVendedTool } from '../tools/vended-tool-compat.js';
import { isMCPAppsToolVisibleTo } from './mcp-apps-metadata.js';
import { sameMCPConnectionDefinition } from './mcp-definition-currentness.js';
import {
  callNativeStationControlTool,
  nativeStationControlToolCatalog,
} from './station-control-native-tools.js';
import { createNativeStationKnowledgeTools } from './station-knowledge-native-tools.js';
import { callAgentTool, callAgentToolWithForm } from './tool-call-deadline.js';
import { trackToolCall } from './tool-calls-under-way.js';
import {
  describeLoaderFailure,
  isLoaderProgrammingFailure,
  loaderErrorClass,
  loaderStackFrames,
} from './tool-load-failure.js';
import {
  reopenToolServer,
  ToolServerConnectingError,
  type ToolServerConnectionSources,
  type ToolServerConnectionStatus,
  type ToolServerOpener,
  toolServerConnectionsFor,
} from './tool-server-connections.js';
import {
  classifyMCPError,
  failedToolServerStatus,
  publicMCPConnectionError,
} from './tool-server-failure.js';

/**
 * Create MCP server configuration from tool definition
 * @param resolvedEnv - If provided, used instead of toolDef.env (env resolution chain)
 */
function withResolvedMCPEnvironment(
  toolId: string,
  toolDef: ToolDef,
  resolvedEnv?: Record<string, string>,
): ToolDef {
  const env = withStationControlRuntimeEnv(
    toolId,
    toolDef,
    resolvedEnv ?? toolDef.env,
  );

  return withMCPChildEnvironment(
    {
      ...toolDef,
      args: (toolDef.args || []).map((arg) =>
        arg === './' ? process.cwd() : arg,
      ),
    },
    env,
  );
}

/**
 * The built-in station-control tools for Station's own engine, served
 * in-process per session (`station-control-native-tools.ts`). They carry the
 * same provenance, replay declarations, delegation stamps and mutation gate
 * the pooled child's tools did.
 */
async function createNativeStationControlTools(
  agentSlug: string,
  spec: AgentSpec,
  toolId: string,
  toolDef: ToolDef,
  toolNameMapping: Map<string, MCPToolNameMappingEntry>,
  toolNameReverseMapping: Map<string, string>,
  provenanceGeneration: MCPToolProvenanceGeneration,
  logger: any,
): Promise<Tool<any>[]> {
  const catalog = (await nativeStationControlToolCatalog()).filter((tool) =>
    isMCPAppsToolVisibleTo(tool, 'model'),
  );
  const loaded = catalog.map((tool) =>
    toStationMCPTool(undefined, tool, logger, true, (args, _route, signal) =>
      callNativeStationControlTool(tool.originalName, args ?? {}, signal),
    ),
  );
  const identities = new Map(
    loaded.map(
      (tool, index) =>
        [
          tool,
          {
            serverId: catalog[index]!.serverId,
            originalToolName: catalog[index]!.originalName,
          },
        ] as const,
    ),
  );
  const normalized = normalizeLoadedMCPTools(
    agentSlug,
    loaded,
    toolNameMapping,
    toolNameReverseMapping,
    provenanceGeneration,
    toolId,
    (tool) => {
      const identity = identities.get(tool);
      if (!identity) throw new Error('Missing reviewed MCP loader identity.');
      return identity;
    },
    logger,
    true,
  );
  return wrapPlatformMutationGatedTools(
    wrapDelegationAwareTools(
      normalized.filter(
        (tool) =>
          !mcpToolDisabled(
            toolId,
            originalMcpToolName(
              toolId,
              toolNameMapping.get(tool.name)?.original ?? tool.name,
            ),
            toolDef.disabledTools,
          ),
      ),
      { agentSlug, spec, toolId },
    ),
    { agentSlug, toolId },
  );
}

/** How this loader connects `toolDef`, for the connection its Agents share. */
function toolServerOpener(
  toolId: string,
  toolDef: ToolDef,
  sources: ToolServerConnectionSources,
  reconnecting = false,
): ToolServerOpener<MCPConnection> {
  const { configLoader, serverPort, integrationSecretResolver, logger } =
    sources;
  return {
    open: async (claim) => {
      const startedAt = performance.now();
      try {
        const connection = await establishMcpSecretChild(
          {
            integrationId: toolId,
            def: toolDef,
            resolver: integrationSecretResolver,
            isBuiltinStationControl: isBuiltinStationControl(toolId, toolDef),
          },
          async (resolvedSecrets) =>
            claim.connect(
              withResolvedMCPEnvironment(
                toolId,
                toolDef,
                resolvedSecrets
                  ? { ...toolDef.env, ...resolvedSecrets }
                  : toolDef.env,
              ),
              await runtimeOAuthConnectOptions(
                createRuntimeOAuthProvider(
                  configLoader,
                  toolDef,
                  serverPort,
                  integrationSecretResolver,
                ),
              ),
            ),
        );
        const currentDefinition = await configLoader.loadIntegration(toolId);
        if (
          !claim.isCurrent() ||
          !sameMCPConnectionDefinition(toolDef, currentDefinition)
        )
          throw new MCPLocalCustodyError('stale');
        const { negotiation } = connection;
        const attributes = {
          era: negotiation.era,
          protocol_version: boundedProtocolVersion(negotiation.protocolVersion),
          fallback: String(negotiation.fellBackToLegacy),
          extensions: boundedExtensionCount(negotiation.extensionIds.length),
          outcome: 'success',
        };
        mcpNegotiations.add(1, attributes);
        mcpNegotiationDuration.record(
          performance.now() - startedAt,
          attributes,
        );
        mcpLifecycle.add(1, {
          event: reconnecting ? 'reconnect' : 'connect',
          server: toolId,
        });
        logger.debug('MCP client connected', {
          tool: toolId,
          era: negotiation.era,
          protocolVersion: negotiation.protocolVersion,
          extensionCount: negotiation.extensionIds.length,
        });
        return connection;
      } catch (error) {
        const attributes = {
          era: 'unknown',
          protocol_version: 'unknown',
          fallback: 'unknown',
          extensions: '0',
          outcome: 'failure',
          error_class: classifyMCPError(error),
        };
        mcpNegotiations.add(1, attributes);
        mcpNegotiationDuration.record(
          performance.now() - startedAt,
          attributes,
        );
        mcpLifecycle.add(1, { event: 'error', server: toolId });
        throw error;
      }
    },
    check: async (connection, timeoutMs, whileBusy) => {
      const tools = await connection.readTools?.(timeoutMs, { whileBusy });
      if (tools) connection.tools = tools;
      return connection.isUsable?.() !== false;
    },
    // A refusal needs somebody to change something; silence may just end.
    retryable: (error) => classifyMCPError(error) === 'timeout',
    reopen: () =>
      reopenToolServer(toolId, toolDef, sources, (id, current, from) =>
        toolServerOpener(id, current, from, true),
      ),
  };
}

/** Whether loading `spec` opens a shared connection to this server. */
function opensSharedConnection(toolId: string, toolDef: ToolDef): boolean {
  return (
    toolDef.enabled !== false &&
    toolDef.kind === 'mcp' &&
    !toolDef.credentialOwnership &&
    builtinStationApiServerId(toolId, toolDef) === undefined
  );
}

/**
 * Begin connecting every tool server these Agents use, all together, so the
 * loads that follow share one wait instead of taking one each. Whatever goes
 * wrong here is reported by the load that needs the server.
 */
export async function beginToolServerConnections(
  agents: readonly { slug: string; tools: AgentSpec['tools'] }[],
  sources: ToolServerConnectionSources,
  opener: (
    toolId: string,
    toolDef: ToolDef,
    sources: ToolServerConnectionSources,
  ) => ToolServerOpener<unknown> = toolServerOpener,
): Promise<void> {
  const home = sources.configLoader.getProjectHomeDir();
  const wanted = new Set<string>();
  for (const { slug, tools } of agents)
    for (const toolId of tools?.mcpServers ?? []) {
      if (toolId === 'station-control' && slug !== 'station') continue;
      // An Agent reviewed for one installation never connects another one.
      const reviewed = tools?.mcpServerInstances?.[toolId];
      if (!reviewed || readIntegrationInstanceId(home, toolId) === reviewed)
        wanted.add(toolId);
    }
  await Promise.all(
    [...wanted].map(async (toolId) => {
      const toolDef = await sources.configLoader
        .loadIntegration(toolId)
        .catch(() => undefined);
      if (!toolDef || !opensSharedConnection(toolId, toolDef)) return;
      // Asking an established connection whether it still answers takes time;
      // the load that needs it joins the question already asked.
      void toolServerConnectionsFor(sources.custody)
        .begin(toolId, toolDef, opener(toolId, toolDef, sources))
        .catch(() => undefined);
    }),
  );
}

/**
 * Create MCP tools for a tool definition
 */
async function createMCPTools(
  agentSlug: string,
  toolId: string,
  toolDef: ToolDef,
  mcpConfigs: Map<string, MCPConnection>,
  mcpConnectionStatus: Map<string, ToolServerConnectionStatus>,
  integrationMetadata: Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  >,
  toolNameMapping: Map<string, MCPToolNameMappingEntry>,
  toolNameReverseMapping: Map<string, string>,
  provenanceGeneration: MCPToolProvenanceGeneration,
  logger: any,
  configLoader: ConfigLoader,
  serverPort: number,
  integrationSecretResolver: IntegrationSecretResolver | undefined,
  custody: MCPLocalConnectionCustody,
  /** Fences this load against a change made since it read `toolDef`. */
  claim: MCPLocalClaim,
  retain: () => void,
  /**
   * A one-way signal back to the per-tool loop, so the loop learns what THIS
   * call did rather than inferring it from a runtime-wide map a concurrent
   * agent load also writes (#1486).
   */
  onFailureRecorded: () => void,
): Promise<Tool<any>[]> {
  const mcpKey = toolId;

  let mcpConfig: MCPConnection;
  let isNewConfig = false;

  // Check if MCP config already exists
  if (mcpConfigs.has(mcpKey)) {
    mcpConfig = mcpConfigs.get(mcpKey)!;
    if (mcpConfig.isUsable?.() === false)
      throw new MCPLocalCustodyError('stale');
  } else {
    try {
      if (!claim.isCurrent()) throw new MCPLocalCustodyError('stale');
      mcpConfig = await toolServerConnectionsFor(custody).connect(
        toolId,
        toolDef,
        toolServerOpener(
          toolId,
          toolDef,
          {
            configLoader,
            serverPort,
            integrationSecretResolver,
            custody,
            logger,
          },
          mcpConnectionStatus.has(mcpKey),
        ),
        { claim, taken: retain },
      );
      if (mcpConfig.isUsable?.() === false)
        throw new MCPLocalCustodyError('stale');
      const concurrent = mcpConfigs.get(mcpKey);
      if (concurrent && concurrent !== mcpConfig) {
        if (concurrent.isUsable?.() === false)
          throw new MCPLocalCustodyError('stale');
        mcpConfig = concurrent;
      } else {
        mcpConfigs.set(mcpKey, mcpConfig);
      }
      isNewConfig = true;
    } catch (error) {
      if (error instanceof ToolServerConnectingError) throw error;
      const publicError = captureToolServerOperationFailure(
        error,
        'connect',
        toolId,
        logger,
      );
      mcpConnectionStatus.set(mcpKey, failedToolServerStatus(toolId, error));
      // Tell the caller's catch that THIS iteration already classified the
      // failure at the seam that still held the original error — it can say
      // "did not respond in time" where the catch, which only sees the wrapped
      // ToolServerOperationError, would recompose the generic reachability
      // line (#1486).
      onFailureRecorded();
      throw publicError;
    }
  }

  // MCP Apps tools may be app-only. They remain in the raw connection catalog
  // for the host bridge, but never enter an agent/model tool catalog. The
  // built-in station-control never reaches here (`loadAgentTools` serves it
  // in-process), so no tool on this path is Station's own.
  const loadedTools = mcpConfig.tools
    .filter((tool) => isMCPAppsToolVisibleTo(tool, 'model'))
    .map((tool) => toStationMCPTool(mcpConfig, tool, logger, false));
  const loaderIdentities = new Map(
    loadedTools.map((loaded, index) => {
      const source = mcpConfig.tools.filter((tool) =>
        isMCPAppsToolVisibleTo(tool, 'model'),
      )[index]!;
      return [
        loaded,
        { serverId: source.serverId, originalToolName: source.originalName },
      ] as const;
    }),
  );

  // Normalize tool names for Nova compatibility and store mapping with parsed data
  const normalizedTools = normalizeLoadedMCPTools(
    agentSlug,
    loadedTools,
    toolNameMapping,
    toolNameReverseMapping,
    provenanceGeneration,
    toolId,
    (tool) => {
      const identity = loaderIdentities.get(tool);
      if (!identity) throw new Error('Missing reviewed MCP loader identity.');
      return identity;
    },
    logger,
  );

  // Mark as connected after successful getTools
  mcpConnectionStatus.set(mcpKey, { connected: true });

  // Store integration metadata
  integrationMetadata.set(mcpKey, {
    type: 'mcp',
    transport: toolDef.transport,
    toolCount: normalizedTools.length,
  });

  if (isNewConfig) {
    logger.info('MCP tools loaded', {
      agent: agentSlug,
      tool: toolId,
      count: normalizedTools.length,
      sampleNames: normalizedTools.slice(0, 3).map((t) => t.name),
    });
  }

  return normalizedTools;
}

/**
 * Check if tool name matches any pattern in the list
 */
function matchesToolPattern(
  toolName: string,
  patterns: string[],
  toolNameMapping: Map<string, MCPToolNameMappingEntry>,
): boolean {
  return matchMCPToolPattern(toolName, patterns, toolNameMapping);
}

/**
 * How far a per-tool load got before it threw.
 *
 * `connect` is the phase that may have spoken to a tool server, so only
 * `connect` can be carrying remote text. The flip is deliberately EARLY — it
 * happens before `createMCPTools`, which still does Station-owned work (secret
 * binding resolution, child environment assembly, client construction) before
 * it reaches the wire, and it stays set through the post-`listTools` wrapping —
 * so Station-owned failures in those stretches still report as connection
 * failures. This distinction narrows the mislabelled population to the paths
 * that never reach a server at all (built-in vended tools, custody acquisition,
 * config loading, the kind dispatch); it does not close the class. Tightening
 * it needs a phase the callee can advance, not a moved assignment.
 */
type AgentToolLoadPhase = 'preconnect' | 'connect';

/**
 * Write a failure status for an integration whose load threw (#1486).
 *
 * Before this, the per-tool catch wrote nothing, so `GET /agents/:slug/health`
 * kept serving whatever the previous load left behind — a success from an
 * earlier reload, or nothing at all. Every failed iteration now leaves a
 * `{ connected: false }` entry.
 *
 * The one status this does NOT overwrite is a failure THIS CALL already
 * recorded: `createMCPTools` classifies at the connect seam, where it still has
 * the original error and can say "did not respond in time" rather than the
 * generic reachability line the catch would recompose from the wrapped
 * `ToolServerOperationError`.
 *
 * `alreadyRecorded` comes from `createMCPTools`'s `onFailureRecorded` callback,
 * NOT from inspecting the map. An earlier revision compared the entry's
 * identity against the one observed at the top of the iteration, which is
 * wrong: `mcpConnectionStatus` is runtime-wide and shared across agents, so a
 * CONCURRENT agent load failing on the same integration mid-iteration would
 * change that identity and make this branch preserve a record this call never
 * made. A callback can only fire for this call.
 */
function recordFailedToolLoadStatus(
  mcpConnectionStatus: Map<string, ToolServerConnectionStatus>,
  toolId: string,
  alreadyRecorded: boolean,
  status: ToolServerConnectionStatus,
): void {
  if (alreadyRecorded) return;
  mcpConnectionStatus.set(toolId, status);
}

/**
 * #5997: an Agent's `tools.mcpServers` entry, read from the tool catalog.
 * `undefined` means the entry names the built-in `station-browser` server
 * and the catalog holds no integration under that id: the built-in is
 * delivered in-process to the engines that get it, never loaded from here.
 * A catalog integration that reuses the id still loads (and fails) as itself,
 * so the browser's own squatting checks keep seeing it; a program defect
 * still surfaces.
 */
async function loadListedIntegration(
  configLoader: ConfigLoader,
  id: string,
): Promise<ToolDef | undefined> {
  try {
    return await configLoader.loadIntegration(id);
  } catch (error) {
    if (
      id !== STATION_BROWSER_MCP_SERVER_ID ||
      isLoaderProgrammingFailure(error) ||
      (await configLoader.hasIntegration(id))
    )
      throw error;
    return undefined;
  }
}

/**
 * Load tools for an agent (regular tools + MCP tools)
 */
export async function loadAgentTools(
  agentSlug: string,
  spec: AgentSpec,
  configLoader: ConfigLoader,
  mcpConfigs: Map<string, MCPConnection>,
  mcpConnectionStatus: Map<string, ToolServerConnectionStatus>,
  integrationMetadata: Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  >,
  toolNameMapping: Map<string, MCPToolNameMappingEntry>,
  toolNameReverseMapping: Map<string, string>,
  logger: any,
  serverPort: number = DEFAULT_SERVER_PORT,
  provenanceGeneration: MCPToolProvenanceGeneration,
  integrationSecretResolver: IntegrationSecretResolver | undefined,
  custody: MCPLocalConnectionCustody,
  runtimeOwnedStation = false,
): Promise<Tool<any>[]> {
  const tools: Tool<any>[] = [];

  if (!spec.tools?.mcpServers || spec.tools.mcpServers.length === 0) {
    return tools;
  }

  // Load each MCP server from catalog
  for (const entry of spec.tools.mcpServers) {
    if (
      entry === 'station-control' &&
      !runtimeOwnedStation &&
      agentSlug !== 'station'
    ) {
      continue;
    }
    const reviewed = spec.tools.mcpServerInstances?.[entry];
    let claim: MCPLocalClaim | undefined;
    let retained = false;
    // #1486: everything up to the `createMCPTools` call is Station's own code
    // and configuration. The built-in vended-tool branch never leaves this
    // phase, so a throw from it cannot be a connection outcome.
    let phase: AgentToolLoadPhase = 'preconnect';
    // Set only by `createMCPTools`'s own connect-seam failure record, through a
    // callback rather than by inspecting the runtime-wide status map (see
    // `recordFailedToolLoadStatus`).
    let failureRecordedByConnectSeam = false;
    try {
      const toolId = entry;
      claim = custody.acquire(toolId, 'managed');
      const toolDef = await loadListedIntegration(configLoader, entry);
      if (
        reviewed &&
        readIntegrationInstanceId(configLoader.getProjectHomeDir(), entry) !==
          reviewed
      )
        continue;
      if (!claim.isCurrent()) throw new MCPLocalCustodyError('stale');
      if (toolDef === undefined) {
        // No status at all, not a stale failure from an earlier load: health
        // reads its absence as the built-in (`isUnloadedBuiltinBrowserEntry`).
        mcpConnectionStatus.delete(toolId);
        integrationMetadata.delete(toolId);
        // #5997: the built-in browser server, listed by name. It is not a
        // catalog integration and Station's own engine never receives it, so
        // there is nothing to load and nothing failed.
        logger.debug('Agent lists a built-in server that is not loaded here', {
          agent: agentSlug,
          toolId,
        });
        continue;
      }
      if (toolId === STATION_BROWSER_MCP_SERVER_ID)
        // #6087: the id is reserved now; one stored before that still loads
        // as itself, and its owner is told to move it.
        logger.warn(
          'A stored integration uses the reserved built-in id; it loads as itself but can no longer be created or edited. Delete it, or re-create it under another id.',
          { agent: agentSlug, toolId },
        );

      if (toolDef.enabled === false) {
        mcpConnectionStatus.set(toolId, { connected: false });
        continue;
      }

      if (builtinStationApiServerId(toolId, toolDef) === 'station-knowledge') {
        const native = createNativeStationKnowledgeTools(
          toolDef,
          serverPort,
          claim,
          custody,
        );
        const registered = native.tools;
        const normalized = normalizeLoadedMCPTools(
          agentSlug,
          // Plain Station tools typed as `Tool`, as `toStationMCPTool` does
          // for every other MCP tool: `toVoltAgentTool` wraps them at the
          // model seam, which is what marks their JSON Schema for the AI SDK.
          registered.map(
            (tool) =>
              ({
                ...tool,
                name: `${toolId}_${tool.name}`,
              }) as Tool<any>,
          ),
          toolNameMapping,
          toolNameReverseMapping,
          provenanceGeneration,
          toolId,
          (tool) => ({
            serverId: toolId,
            originalToolName: originalMcpToolName(toolId, tool.name),
          }),
          logger,
        );
        tools.push(
          ...wrapPlatformMutationGatedTools(
            normalized.filter(
              (tool) =>
                !mcpToolDisabled(
                  toolId,
                  originalMcpToolName(
                    toolId,
                    toolNameMapping.get(tool.name)?.original ?? tool.name,
                  ),
                  toolDef.disabledTools,
                ),
            ),
            { agentSlug, toolId },
          ),
        );
        retained = native.retained;
        integrationMetadata.set(toolId, {
          type: 'mcp',
          transport: 'streamable-http',
          toolCount: registered.length,
        });
        mcpConnectionStatus.set(toolId, { connected: false });
        continue;
      }

      if (builtinStationApiServerId(toolId, toolDef) === 'station-control') {
        // #2377 slice D (decision 4): Station's own engine reaches
        // station-control in-process as the calling session's verified,
        // `bound` caller. Nothing connects at load and no child process
        // holds a credential; each call finds its session from the turn.
        const native = await createNativeStationControlTools(
          agentSlug,
          spec,
          toolId,
          toolDef,
          toolNameMapping,
          toolNameReverseMapping,
          provenanceGeneration,
          logger,
        );
        tools.push(...native);
        mcpConnectionStatus.set(toolId, { connected: true });
        integrationMetadata.set(toolId, {
          type: 'mcp',
          transport: toolDef.transport,
          toolCount: native.length,
        });
        continue;
      }

      if (toolDef.kind === 'mcp' && toolDef.credentialOwnership) {
        // #3279: person-owned credentials. Nothing connects at load (load
        // acts for no one); each call connects as its turn's principal.
        const principalTools = createPrincipalScopedMCPTools(
          agentSlug,
          toolId,
          toolDef,
          spec,
          mcpConnectionStatus,
          integrationMetadata,
          toolNameMapping,
          toolNameReverseMapping,
          provenanceGeneration,
          logger,
          configLoader,
          serverPort,
          custody,
          integrationSecretResolver,
        );
        tools.push(
          ...wrapPlatformMutationGatedTools(
            principalTools.filter(
              (tool) =>
                !mcpToolDisabled(
                  toolId,
                  originalMcpToolName(
                    toolId,
                    toolNameMapping.get(tool.name)?.original ?? tool.name,
                  ),
                  toolDef.disabledTools,
                ),
            ),
            { agentSlug, toolId },
          ),
        );
      } else if (toolDef.kind === 'mcp') {
        // From here on this iteration may talk to a tool server, and every
        // value it handles may be derived from that server's response.
        // Whatever throws below keeps the redacted connection vocabulary.
        phase = 'connect';
        const mcpTools = await createMCPTools(
          agentSlug,
          toolId,
          toolDef,
          mcpConfigs,
          mcpConnectionStatus,
          integrationMetadata,
          toolNameMapping,
          toolNameReverseMapping,
          provenanceGeneration,
          logger,
          configLoader,
          serverPort,
          integrationSecretResolver,
          custody,
          claim,
          () => {
            retained = true;
          },
          () => {
            failureRecordedByConnectSeam = true;
          },
        );
        const enabledTools = mcpTools.filter(
          (tool) =>
            !mcpToolDisabled(
              toolId,
              originalMcpToolName(
                toolId,
                toolNameMapping.get(tool.name)?.original ?? tool.name,
              ),
              toolDef.disabledTools,
            ),
        );
        tools.push(
          ...wrapPlatformMutationGatedTools(
            wrapDelegationAwareTools(enabledTools, {
              agentSlug,
              spec,
              toolId,
            }),
            { agentSlug, toolId },
          ),
        );
      } else if (toolDef.kind === 'builtin') {
        const builtinTool = createBuiltinTool(agentSlug, toolDef, logger);
        if (builtinTool) {
          tools.push(builtinTool);
          mcpConnectionStatus.set(toolId, { connected: true });
          integrationMetadata.set(toolId, {
            type: 'builtin',
            toolCount: 1,
          });
        }
      }
    } catch (error) {
      if (error instanceof ToolServerConnectingError) {
        mcpConnectionStatus.set(entry, { connected: false, connecting: true });
        logger.info('Agent loaded without a tool server still connecting', {
          agent: agentSlug,
          toolId: entry,
        });
      } else if (phase === 'preconnect' && isLoaderProgrammingFailure(error)) {
        // Never connected, and the shape is one only Station's own code or
        // configuration produces: report the real class, do not assert a
        // connection outcome that was never observed (#1486).
        const { detail, messageWithheld } = describeLoaderFailure(error);
        logger.error('Failed to load agent tool before any connection', {
          agent: agentSlug,
          toolId: entry,
          failure: 'loader',
          errorClass: loaderErrorClass(error),
          messageWithheld,
          // Withheld means withheld: `error.stack` opens with the message, so
          // the object itself cannot ride into the log store either. The call
          // FRAMES are program text and are what locate the corrupt file.
          ...(messageWithheld
            ? { stackFrames: loaderStackFrames(error) }
            : { error }),
        });
        recordFailedToolLoadStatus(
          mcpConnectionStatus,
          entry,
          failureRecordedByConnectSeam,
          { connected: false, error: detail },
        );
      } else {
        const errorClass = classifyMCPError(error);
        const publicError = publicMCPConnectionError(entry, errorClass);
        logger.error('Failed to load tool', {
          agent: agentSlug,
          toolId: entry,
          errorClass,
          error: publicError,
        });
        recordFailedToolLoadStatus(
          mcpConnectionStatus,
          entry,
          failureRecordedByConnectSeam,
          { connected: false, error: publicError },
        );
      }
    } finally {
      if (claim && !retained) await custody.release(claim);
    }
  }

  // Apply available filter (defaults to all tools)
  const available = spec.tools.available || ['*'];

  logger.debug('Tool filtering', {
    agent: agentSlug,
    totalTools: tools.length,
    availablePatterns: available,
    toolNames: tools.slice(0, 5).map((t) => t.name),
  });

  if (!available.includes('*')) {
    const filtered = tools.filter((tool) =>
      matchesToolPattern(tool.name, available, toolNameMapping),
    );
    logger.info('Tools filtered', {
      agent: agentSlug,
      before: tools.length,
      after: filtered.length,
      removed: tools.length - filtered.length,
    });
    return filtered;
  }

  return tools;
}

type PrincipalConnectionEntry = {
  claim: MCPLocalClaim;
  connection?: MCPConnection;
  creation: Promise<MCPConnection>;
};
/**
 * #3279: live connections of person-owned integrations, one per credential
 * bucket (server × owner), qualified by the runtime custody owner like the
 * native station-control pools. A bucket is never shared between owners, so
 * a connection authenticated as one person cannot carry another's call.
 */
const principalConnectionPools = new Map<
  MCPLocalConnectionCustody,
  Map<string, PrincipalConnectionEntry>
>();

async function principalScopedConnection(
  custody: MCPLocalConnectionCustody,
  toolId: string,
  toolDef: ToolDef,
  provider: StationToolServerOAuthProvider,
  onConnected: (connection: MCPConnection) => void,
): Promise<MCPConnection> {
  // The provider's fetch guard goes with it: if the account's tokens vanish
  // before this connect, `forTransport` hands the SDK the full provider.
  const connectOptions = await runtimeOAuthConnectOptions(provider);
  let pool = principalConnectionPools.get(custody);
  if (!pool) {
    pool = new Map();
    principalConnectionPools.set(custody, pool);
  }
  const existing = pool.get(provider.bucket);
  if (
    existing?.claim.isCurrent() &&
    existing.connection?.isUsable?.() !== false
  )
    return existing.connection ?? existing.creation;
  if (existing) {
    pool.delete(provider.bucket);
    void custody.release(existing.claim).catch(() => undefined);
  }
  const claim = custody.acquire(toolId, 'managed');
  const entry = { claim } as PrincipalConnectionEntry;
  entry.creation = claim
    .connect(withResolvedMCPEnvironment(toolId, toolDef), connectOptions)
    .then(
      (connection) => {
        if (!claim.isCurrent()) throw new MCPLocalCustodyError('stale');
        entry.connection = connection;
        onConnected(connection);
        return connection;
      },
      async (error) => {
        if (pool.get(provider.bucket) === entry) pool.delete(provider.bucket);
        await custody.release(claim).catch(() => undefined);
        throw error;
      },
    );
  pool.set(provider.bucket, entry);
  return entry.creation;
}

/**
 * #3279: tools of an integration whose credentials belong to people. The
 * catalog comes from a person's own earlier connection (see
 * `principal-tool-catalog.ts`); each call selects the credential of the
 * principal the authorized turn runs as, in `toolServerCredentialCandidates`
 * order, and refuses with "connect your account" when that principal has
 * none. It never uses another principal's credential, and uses the shared
 * instance credential only when the integration explicitly allows it.
 *
 * The turn's principal is the session owner's `PrincipalRef.id` carried by
 * the `AuthorizedTurnCorrelation` the authorized orchestration seam mints,
 * never model input; `connected-account-owner.ts` decides whether it may own
 * an account. A call outside an authorized turn, by a device-only or
 * non-human principal, or in a hosted Station has no personal owner and can
 * use only an explicitly allowed instance credential.
 */
function createPrincipalScopedMCPTools(
  agentSlug: string,
  toolId: string,
  toolDef: ToolDef,
  spec: AgentSpec,
  mcpConnectionStatus: Map<string, ToolServerConnectionStatus>,
  integrationMetadata: Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  >,
  toolNameMapping: Map<string, MCPToolNameMappingEntry>,
  toolNameReverseMapping: Map<string, string>,
  provenanceGeneration: MCPToolProvenanceGeneration,
  logger: any,
  configLoader: ConfigLoader,
  serverPort: number,
  custody: MCPLocalConnectionCustody,
  integrationSecretResolver: IntegrationSecretResolver | undefined,
): Tool<any>[] {
  const resourceIdentity = toolServerOAuthResourceIdentity(toolDef);
  if (!resourceIdentity)
    throw new StationOwnedToolServerError(
      'Connected-account integrations require an SSE or streamable HTTP endpoint',
    );
  const homeDir = configLoader.getProjectHomeDir();
  const catalog = readPrincipalToolCatalog(homeDir, toolId, resourceIdentity);
  if (!catalog) {
    mcpConnectionStatus.set(toolId, {
      connected: false,
      error: `No account is connected for integration '${toolId}' yet. Each person connects their own account.`,
    });
    integrationMetadata.set(toolId, {
      type: 'mcp',
      transport: toolDef.transport,
      toolCount: 0,
    });
    return [];
  }
  const redirectUrl = toolServerOAuthRedirectUrl(serverPort, toolId);
  const oauthClient = toolServerOAuthClientConfig(
    toolDef,
    integrationSecretResolver,
    { homeDir },
  );
  const selectProvider = async (): Promise<StationToolServerOAuthProvider> => {
    // The session owner's `PrincipalRef.id`, only when it can own an account.
    const principalId = connectedAccountOwnerIdForTurnAccount(
      currentAuthorizedTurnCorrelation()?.accountId,
    );
    for (const owner of toolServerCredentialCandidates(
      toolDef,
      principalId,
      currentNativeForegroundRelay()?.project.slug ?? spec.project,
    )) {
      const provider = new StationToolServerOAuthProvider(
        toolServerCredentialStoreFor(homeDir, owner),
        toolId,
        resourceIdentity,
        redirectUrl,
        undefined,
        owner,
        oauthClient,
      );
      if (await provider.tokens()) return provider;
    }
    throw new ConnectAccountRequiredError(toolId);
  };
  const tools = principalCatalogToolInfos(toolId, catalog).filter((tool) =>
    isMCPAppsToolVisibleTo(tool, 'model'),
  );
  const loaded = tools.map((tool) =>
    toStationMCPTool(
      // No load-time connection: every call connects as its own turn.
      undefined,
      tool,
      logger,
      false,
      async (args, route, signal) => {
        const provider = await selectProvider();
        const connection = await principalScopedConnection(
          custody,
          toolId,
          toolDef,
          provider,
          (connected) => {
            void writePrincipalToolCatalog(
              homeDir,
              toolId,
              resourceIdentity,
              connected.tools,
            ).catch(() => undefined);
          },
        );
        return callToolWithRoute(
          connection,
          tool.originalName,
          args,
          route,
          signal,
        );
      },
    ),
  );
  const identities = new Map(
    loaded.map(
      (station, index) =>
        [
          station,
          {
            serverId: toolId,
            originalToolName: tools[index]!.originalName,
          },
        ] as const,
    ),
  );
  const normalized = normalizeLoadedMCPTools(
    agentSlug,
    loaded,
    toolNameMapping,
    toolNameReverseMapping,
    provenanceGeneration,
    toolId,
    (tool) => {
      const identity = identities.get(tool);
      if (!identity) throw new Error('Missing reviewed MCP loader identity.');
      return identity;
    },
    logger,
  );
  // Tools are available; whether a given person can use them is decided per
  // call. No shared "connected" claim is made for one person's account.
  mcpConnectionStatus.set(toolId, { connected: false });
  integrationMetadata.set(toolId, {
    type: 'mcp',
    transport: toolDef.transport,
    toolCount: normalized.length,
  });
  return normalized;
}

/** A remote integration's provider and the fetch guard its OAuth requests use. */
async function runtimeOAuthConnectOptions(
  provider: StationToolServerOAuthProvider | undefined,
) {
  if (!provider) return {};
  return {
    authProvider: await provider.forTransport(),
    authorizationFetch: (fetch: FetchLike) =>
      provider.authorizationFetch(fetch),
  };
}

function createRuntimeOAuthProvider(
  configLoader: Pick<ConfigLoader, 'getProjectHomeDir'>,
  def: ToolDef,
  serverPort: number,
  integrationSecretResolver: IntegrationSecretResolver | undefined,
): StationToolServerOAuthProvider | undefined {
  if (
    (def.transport !== 'sse' && def.transport !== 'streamable-http') ||
    !def.endpoint
  ) {
    return undefined;
  }
  const resourceIdentity = toolServerOAuthResourceIdentity(def);
  if (!resourceIdentity) return undefined;
  return new StationToolServerOAuthProvider(
    new ToolServerCredentialStore(configLoader.getProjectHomeDir()),
    def.id,
    resourceIdentity,
    toolServerOAuthRedirectUrl(serverPort, def.id),
    undefined,
    undefined,
    toolServerOAuthClientConfig(def, integrationSecretResolver, {
      homeDir: configLoader.getProjectHomeDir(),
    }),
  );
}

/**
 * #3284: one tool call on `connection`, with `route` answering a form the
 * server sends during it. Without a route the connection refuses the form.
 */
function callToolWithRoute(
  connection: MCPConnection,
  name: string,
  args: Record<string, unknown> | undefined,
  route: MCPElicitationRoute | undefined,
  signal?: AbortSignal,
): Promise<unknown> {
  return trackToolCall(connection, () => {
    const withElicitationRoute =
      connection.withElicitationRoute?.bind(connection);
    if (!route || !withElicitationRoute)
      return callAgentTool(connection.client, name, args ?? {}, signal);
    const run = (answer: MCPElicitationRoute, wire?: AbortSignal) =>
      callAgentTool(connection.client, name, args ?? {}, wire, {
        route: answer,
        withElicitationRoute,
      });
    return signal ? callAgentToolWithForm(route, signal, run) : run(route);
  });
}

interface ToolTurnOptions {
  elicitation?: unknown;
  abortController?: { signal?: AbortSignal };
  abortSignal?: AbortSignal;
  toolContext?: { abortSignal?: AbortSignal };
}

function toStationMCPTool(
  connection: MCPConnection | undefined,
  tool: MCPToolInfo,
  logger: any,
  isNativeStationControl: boolean,
  execute?: (
    args: Record<string, unknown>,
    route: MCPElicitationRoute | undefined,
    signal?: AbortSignal,
  ) => Promise<unknown>,
): Tool<any> {
  const call =
    execute ??
    (connection
      ? (
          args: Record<string, unknown>,
          route?: MCPElicitationRoute,
          signal?: AbortSignal,
        ) =>
          callToolWithRoute(connection, tool.originalName, args, route, signal)
      : undefined);
  if (!call) throw new Error('An MCP tool needs a connection or an executor.');
  const declaredReplay = isNativeStationControl
    ? tool._meta?.['ai.kontour/durable-replay']
    : undefined;
  const stationTool = {
    ...(declaredReplay === 'safe' || declaredReplay === 'unsafe'
      ? { replay: declaredReplay }
      : {}),
    id: tool.name,
    name: tool.name,
    description: tool.description ?? '',
    parameters: tool.inputSchema ?? {
      type: 'object',
      properties: {},
    },
    _meta: tool._meta,
    ui: tool.ui,
    execute: async (args: Record<string, unknown>, execOptions?: unknown) => {
      const options = execOptions as ToolTurnOptions | undefined;
      // A live framework controller must not mask a stopped native call.
      const signals = [
        options?.abortController?.signal,
        options?.abortSignal,
        options?.toolContext?.abortSignal,
      ].filter((signal): signal is AbortSignal => signal !== undefined);
      const signal =
        isNativeStationControl && signals.length > 1
          ? AbortSignal.any(signals)
          : signals[0];
      try {
        // #3284: the executor runs the call with the turn's route on the
        // connection it actually uses (a per-person connection is chosen per
        // call), so a form the server sends reaches this turn.
        const route = isNativeStationControl
          ? undefined
          : turnElicitationRoute(options?.elicitation, signal);
        const result = await call(args, route, signal);
        return isNativeStationControl
          ? result
          : requireToolServerResult(result, 'tool-call', tool.serverId, logger);
      } catch (error) {
        if (
          signal?.aborted &&
          (!isNativeStationControl ||
            (error instanceof DOMException && error.name === 'AbortError'))
        )
          throw new DOMException('Stream aborted by client', 'AbortError');
        throw captureToolServerOperationFailure(
          error,
          'tool-call',
          tool.serverId,
          logger,
        );
      }
    },
  } as unknown as Tool<any>;
  return isNativeStationControl
    ? markTrustedNativeStationControlTool(stationTool)
    : stationTool;
}

/**
 * #3284: while this tool call runs, a form the server sends is shown to the
 * person the turn runs for, through the turn's own elicitation bridge (the
 * `elicitation` operation-context callback `createElicitationCallback`
 * builds). A call with no bridge — an unattended or REST dispatch — opens no
 * route, so the connection refuses the elicitation instead of guessing who
 * should answer it. The turn's abort cancels a form still open.
 */
function turnElicitationRoute(
  elicit: unknown,
  turnSignal?: AbortSignal,
): MCPElicitationRoute | undefined {
  if (typeof elicit !== 'function') return undefined;
  return async ({ serverId, params, signal }) => {
    const answer = await elicit({
      type: 'mcp-elicitation',
      serverId,
      params,
      signal: turnSignal ? AbortSignal.any([signal, turnSignal]) : signal,
    });
    if (
      !answer ||
      typeof answer !== 'object' ||
      !['accept', 'decline', 'cancel'].includes(
        (answer as { action?: unknown }).action as string,
      )
    )
      throw new Error('This turn cannot answer a tool server form.');
    return answer as Awaited<ReturnType<MCPElicitationRoute>>;
  };
}

function boundedProtocolVersion(version: string | undefined): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(version ?? '')
    ? (version as string)
    : 'unknown';
}

function boundedExtensionCount(count: number): string {
  if (count === 0) return '0';
  if (count === 1) return '1';
  if (count <= 4) return '2-4';
  return '5+';
}

/**
 * Create a built-in tool from definition
 */
export function createBuiltinTool(
  agentSlug: string,
  toolDef: ToolDef,
  _logger: any,
): Tool<any> | null {
  return createBuiltinVendedTool(agentSlug, toolDef) as Tool<any> | null;
}

/**
 * Get original tool name from normalized name
 */
export function getOriginalToolName(
  normalizedName: string,
  toolNameMapping: Map<string, MCPToolNameMappingEntry>,
): string {
  return resolveOriginalToolName(normalizedName, toolNameMapping);
}

/**
 * Get normalized tool name from original name
 */
export function getNormalizedToolName(
  originalName: string,
  toolNameReverseMapping: Map<string, string>,
): string {
  return resolveNormalizedToolName(originalName, toolNameReverseMapping);
}

/**
 * #2323 S5: station-control tools that record a plugin lifecycle proposal
 * for a person. They carry `_sourceContext` so the review can say which
 * agent in which conversation asked.
 */
const PLUGIN_PROPOSAL_TOOL_NAMES: ReadonlySet<string> = new Set([
  'propose_plugin_install',
  'update_plugin',
  'remove_plugin',
]);

/**
 * The kind and target a proposal tool call asks for, from the tool's own
 * arguments: `source` for `propose_plugin_install`, `name` for the other
 * two. The same values the tool sends the route as `source` / `pluginName`.
 */
function proposalSubjectOf(
  controlName: string,
  args: Record<string, unknown>,
): AttestedProposalSubject | null {
  if (controlName === 'propose_plugin_install') {
    return typeof args.source === 'string'
      ? { kind: 'install', target: args.source }
      : null;
  }
  const kind = controlName === 'update_plugin' ? 'update' : 'remove';
  return typeof args.name === 'string' ? { kind, target: args.name } : null;
}

export function wrapDelegationAwareTools(
  tools: Tool<any>[],
  options: {
    agentSlug: string;
    spec: AgentSpec;
    toolId: string;
  },
): Tool<any>[] {
  if (options.toolId !== 'station-control') {
    return tools;
  }

  const bareName = (name: string): string =>
    name.replace(/^station-control_/, '');

  return tools.map((tool) => {
    const controlName = bareName(tool.name);
    if (
      controlName !== 'send_message' &&
      controlName !== 'delegate_task' &&
      controlName !== 'list_delegated_tasks' &&
      controlName !== 'get_task' &&
      controlName !== 'get_task_events' &&
      controlName !== 'continue_task' &&
      controlName !== 'respond_to_task_request' &&
      controlName !== 'interrupt_task' &&
      controlName !== 'update_skill' &&
      !PLUGIN_PROPOSAL_TOOL_NAMES.has(controlName)
    ) {
      return tool;
    }

    return {
      ...tool,
      execute: async (args: Record<string, unknown>, execOptions?: any) => {
        const nextArgs = { ...args };
        const parentConversationId =
          typeof execOptions?.conversationId === 'string'
            ? execOptions.conversationId
            : undefined;
        if (
          controlName === 'send_message' ||
          controlName === 'delegate_task' ||
          controlName === 'list_delegated_tasks' ||
          controlName === 'get_task' ||
          controlName === 'get_task_events' ||
          controlName === 'continue_task' ||
          controlName === 'respond_to_task_request' ||
          controlName === 'interrupt_task'
        ) {
          const hasConversationId =
            typeof nextArgs.conversationId === 'string' &&
            nextArgs.conversationId.length > 0;
          if (!hasConversationId && execOptions?.userId) {
            nextArgs._userId = execOptions.userId;
          }
        }
        if (controlName === 'send_message' || controlName === 'delegate_task') {
          // #2601, #2377 slice D: the route derives the child's delegation
          // context from the verified calling session's own records
          // (`request-delegation.ts`, `caller-derived`), so this runtime no
          // longer stamps or attests one, and a model-written context or
          // attestation never survives to the route.
          delete nextArgs._delegation;
          delete nextArgs._delegationAttestation;
          if (parentConversationId && controlName === 'delegate_task') {
            nextArgs.parentTaskId = parentConversationId;
          }
        }
        if (controlName === 'update_skill' && !nextArgs._sourceContext) {
          nextArgs._sourceContext = {
            kind: 'agent',
            agentSlug: options.agentSlug,
            ...(parentConversationId
              ? { conversationId: parentConversationId }
              : {}),
          };
        }
        if (PLUGIN_PROPOSAL_TOOL_NAMES.has(controlName)) {
          // #2323 S5: who proposed, for the person reviewing it. Always
          // overwritten, never `??=`: this runtime knows the agent and
          // conversation, and a model-written value is not that fact.
          // The attestation lets the route tell this stamp from a
          // model-written `_sourceContext` (#2323 S5 review M3), and it is
          // bound to this call's kind and target, so it vouches for this
          // proposal and no other (delta review). A call without a string
          // target gets no attestation: the route refuses it anyway.
          const subject = proposalSubjectOf(controlName, nextArgs);
          nextArgs._sourceContext = {
            agentSlug: options.agentSlug,
            ...(parentConversationId
              ? { conversationId: parentConversationId }
              : {}),
            ...(subject
              ? {
                  attestation: attestProposalSourceContext(
                    options.agentSlug,
                    parentConversationId,
                    subject,
                  ),
                }
              : {}),
          };
        }
        if (!tool.execute) {
          throw new Error(`Tool ${tool.name} does not have an execute method`);
        }
        return tool.execute(nextArgs, execOptions);
      },
    };
  });
}
