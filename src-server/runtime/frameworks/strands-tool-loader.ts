import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { toolServerSecureEnvironmentNames } from '@kontourai/station-contracts/tool-server-arguments';
import {
  type MCPLocalClaim,
  MCPLocalCustodyError,
} from '@kontourai/station-shared/mcp';
import {
  mcpToolDisabled,
  originalMcpToolName,
} from '@kontourai/station-shared/mcp-tool-selection';
import { FunctionTool, McpClient } from '@strands-agents/sdk';
import { z } from 'zod';
import { readIntegrationInstanceId } from '../../domain/config-loader-storage.js';
import { wrapPlatformMutationGatedTools } from '../../services/evidence/platform-mutation-gate.js';
import { createMCPToolProvenanceGeneration } from '../../services/orchestration/mcp-tool-provenance.js';
import {
  captureToolServerOperationFailure,
  requireToolServerResult,
} from '../../services/plugins/tool-server-oauth.js';
import { establishMcpSecretChild } from '../../services/secrets/mcp-secret-child-env.js';
import { executeDurableTool } from '../agents/durable-agent-tools.js';
import {
  builtinStationApiServerId,
  isBuiltinStationControl,
  withStationControlRuntimeEnv,
} from '../bootstrap/station-control-runtime-env.js';
import { sameMCPConnectionDefinition } from '../mcp/mcp-definition-currentness.js';
import {
  callNativeStationControlTool,
  nativeStationControlToolCatalog,
} from '../mcp/station-control-native-tools.js';
import { createNativeStationKnowledgeTools } from '../mcp/station-knowledge-native-tools.js';
import {
  describeLoaderFailure,
  isLoaderProgrammingFailure,
  loaderErrorClass,
  loaderStackFrames,
} from '../mcp/tool-load-failure.js';
import {
  reopenToolServer,
  ToolServerConnectingError,
  type ToolServerConnectionSources,
  type ToolServerOpener,
  toolServerConnectionsFor,
} from '../mcp/tool-server-connections.js';
import { classifyMCPError } from '../mcp/tool-server-failure.js';
import { NATIVE_OUTPUT_DECLARATION_TOOL } from '../native-output-declaration.js';
import { runWithCurrentNativeOutputCall } from '../native-output-turn-grant.js';
import {
  copyLoadedMCPToolProvenance,
  getLoadedMCPToolProvenance,
  normalizeLoadedMCPTools,
} from '../tools/mcp-tool-names.js';
import { markTrustedNativeStationControlTool } from '../tools/tool-provenance.js';
import { createBuiltinVendedTool } from '../tools/vended-tool-compat.js';
import type { AgentCreationOptions, ITool, ToolCallDenial } from '../types.js';
import {
  createCustodiedStrandsClient,
  isStrandsClientCurrent,
} from './strands-mcp-custody.js';
import { extractToolPurpose, toolSchemaWithPurpose } from './tool-purpose.js';

interface StrandsToolLoaderState {
  mcpClients: Map<string, McpClient>;
  agentMcpClients: Map<string, string[]>;
}

/**
 * How far a per-tool load got before it threw.
 *
 * `connect` is the phase that has spoken to a tool server, so only `connect`
 * can be carrying remote text. The flip is deliberately EARLY — it happens
 * before `establishMcpSecretChild` / `withStationControlRuntimeEnv` /
 * `createCustodiedStrandsClient`, and it stays set through the post-`listTools`
 * normalization — so Station-owned failures in those stretches still report as
 * connection failures. This distinction narrows the mislabelled population to
 * the paths that never reach a server at all (built-in vended tools, disabled
 * and non-stdio integrations, custody acquisition, config loading); it does not
 * close the class. Tightening it needs a third phase, not a moved assignment.
 */
type StrandsToolLoadPhase = 'preconnect' | 'connect';

// Exported so callers — tests included — bind to this contract by type
// rather than by an `as any` fixture. A required option added here must
// break their compilation, not silently take the loader's failure path.
export type StrandsToolLoadOptions = Pick<
  AgentCreationOptions,
  | 'configLoader'
  | 'mcpCustody'
  | 'mcpConnectionStatus'
  | 'integrationMetadata'
  | 'toolNameMapping'
  | 'toolNameReverseMapping'
  | 'mcpToolProvenanceGeneration'
  | 'integrationSecretResolver'
  | 'logger'
  | 'serverPort'
  | 'runtimeOwnedStation'
>;

export function createStrandsFunctionTools(
  tools: ITool[],
  deniedToolCalls: Map<string, ToolCallDenial>,
  purposeEnabledToolNames: Set<string> = new Set(),
): FunctionTool[] {
  return tools.map((tool) => {
    const inputSchema =
      getLoadedMCPToolProvenance(tool) ||
      tool.name === NATIVE_OUTPUT_DECLARATION_TOOL
        ? tool.parameters
        : toolSchemaWithPurpose(tool.parameters);
    const purposeEnabled = inputSchema !== tool.parameters;
    if (purposeEnabled) purposeEnabledToolNames.add(tool.name);
    return new FunctionTool({
      name: tool.name,
      description: tool.description || '',
      inputSchema: inputSchema as any,
      callback: async (input: unknown, toolContext: any) => {
        const toolUseId = toolContext?.toolUse?.toolUseId;
        const denial = toolUseId ? deniedToolCalls.get(toolUseId) : undefined;
        if (toolUseId && denial !== undefined) {
          deniedToolCalls.delete(toolUseId);
          // archive#1834: surface the gate's REAL reason as a tool ERROR.
          // Throwing here is how every other tool failure surfaces —
          // FunctionTool.stream() catches and wraps it in a
          // `status: 'error'` ToolResultBlock. The old behavior returned a
          // fabricated "denied by the user" SUCCESS string, so unattended
          // runs completed as if the blocked tool had simply agreed.
          //
          // archive#3091: `denial.policyDenied` rides along on the thrown
          // Error as a custom own-property. Strands' own error handling
          // (`createErrorResult` in the installed SDK) holds the SAME
          // Error object reference on the resulting ToolResultBlock's
          // `.error` field rather than cloning it, so the marker survives
          // into `mapStrandsStreamEvent` unchanged — that's the carrying
          // seam this archive#3091 fix depends on.
          //
          // archive#3210: the authorship marker `stationComposedReason`
          // rides the same own-property channel, and is what
          // `mapStrandsStreamEvent` reads to decide verbatim vs. redacted.
          const error = new Error(denial.reason) as Error & {
            policyDenied?: true;
            stationComposedReason?: true;
          };
          if (denial.policyDenied) error.policyDenied = true;
          if (denial.stationComposedReason) {
            error.stationComposedReason = true;
          }
          throw error;
        }
        // Only the real Strands callback supplies this id. In particular,
        // never fall back to tool arguments, a generic MCP id, or stream
        // event timing: those are model-/transport-controlled values.
        const purposeful = purposeEnabled
          ? extractToolPurpose(input)
          : { input };
        return runWithCurrentNativeOutputCall(
          toolContext?.toolUse?.toolUseId,
          () =>
            executeDurableTool(
              {
                name: tool.name,
                id: toolContext?.toolUse?.toolUseId,
                args: purposeful.input,
                replay: tool.replay,
              },
              () => tool.execute(purposeful.input, toolContext),
              (value) => z.json().parse(value),
            ),
        );
      },
    });
  });
}

export function applyStrandsAvailableToolFilter(
  tools: ITool[],
  available: string[] = ['*'],
  originalNames?: Map<string, { original: string }>,
): ITool[] {
  if (available.includes('*')) {
    return tools;
  }

  return tools.filter((tool) =>
    available.some((pattern) => {
      const original = originalNames?.get(tool.name)?.original;
      if (pattern === tool.name || pattern === original) {
        return true;
      }
      if (pattern.endsWith('*')) {
        return (
          tool.name.startsWith(pattern.slice(0, -1)) ||
          !!original?.startsWith(pattern.slice(0, -1))
        );
      }
      return false;
    }),
  );
}

/** The Strands counterpart of the managed loader's connection. */
export function strandsToolServerOpener(
  toolId: string,
  toolDef: ToolDef,
  sources: ToolServerConnectionSources,
): ToolServerOpener<{
  client: McpClient;
  tools: Awaited<ReturnType<McpClient['listTools']>>;
}> {
  return {
    open: async (claim) => {
      const connected = await establishMcpSecretChild(
        {
          integrationId: toolId,
          def: toolDef,
          resolver: sources.integrationSecretResolver,
          isBuiltinStationControl: isBuiltinStationControl(toolId, toolDef),
        },
        async (resolvedSecrets) => {
          const args = (toolDef.args || []).map((arg: string) =>
            arg === './' ? process.cwd() : arg,
          );
          const client = createCustodiedStrandsClient(
            claim,
            {
              command: toolDef.command!,
              args,
              env: withStationControlRuntimeEnv(toolId, toolDef, {
                ...(process.env as Record<string, string>),
                ...toolDef.env,
                ...resolvedSecrets,
              }) as Record<string, string>,
            },
            toolDef,
            // #6081: the managed launcher's secure-argument handling. A
            // `${NAME}` argument resolves from the child's own fields, never
            // the inherited process environment, exactly as it does there.
            {
              names: toolServerSecureEnvironmentNames(toolDef),
              required: toolDef.requiredEnvNames,
              values:
                withStationControlRuntimeEnv(toolId, toolDef, {
                  ...toolDef.env,
                  ...resolvedSecrets,
                }) ?? {},
            },
          );
          return { client, tools: await client.listTools() };
        },
      );
      const current = await sources.configLoader.loadIntegration(toolId);
      if (!claim.isCurrent() || !sameMCPConnectionDefinition(toolDef, current))
        throw new MCPLocalCustodyError('stale');
      return connected;
    },
    retryable: (error) => classifyMCPError(error) === 'timeout',
    reopen: () =>
      reopenToolServer(toolId, toolDef, sources, strandsToolServerOpener),
  };
}

export async function loadStrandsTools(options: {
  slug: string;
  spec: AgentSpec;
  opts: StrandsToolLoadOptions;
  state: StrandsToolLoaderState;
}): Promise<ITool[]> {
  const { slug, spec, opts, state } = options;
  if (!spec.tools?.mcpServers?.length) {
    return [];
  }

  const allTools: ITool[] = [];
  const agentClientIds: string[] = [];
  const provenanceGeneration =
    opts.mcpToolProvenanceGeneration ?? createMCPToolProvenanceGeneration();

  for (const toolId of spec.tools.mcpServers) {
    if (
      toolId === 'station-control' &&
      !opts.runtimeOwnedStation &&
      slug !== 'station'
    ) {
      continue;
    }
    const reviewed = spec.tools.mcpServerInstances?.[toolId];
    let claim: MCPLocalClaim | undefined;
    let retained = false;
    // #1485: everything up to the connection attempt is Station's own code and
    // configuration. The built-in vended-tool branch never leaves this phase.
    let phase: StrandsToolLoadPhase = 'preconnect';
    try {
      claim = opts.mcpCustody.acquire(toolId, 'managed');
      const toolDef = await opts.configLoader.loadIntegration(toolId);
      if (
        reviewed &&
        readIntegrationInstanceId(
          opts.configLoader.getProjectHomeDir(),
          toolId,
        ) !== reviewed
      )
        continue;
      if (!claim.isCurrent()) throw new MCPLocalCustodyError('stale');

      if (toolDef.enabled === false) {
        opts.mcpConnectionStatus.set(toolId, { connected: false });
        continue;
      }

      if (builtinStationApiServerId(toolId, toolDef) === 'station-knowledge') {
        const native = createNativeStationKnowledgeTools(
          toolDef,
          opts.serverPort,
          claim,
          opts.mcpCustody,
        );
        const registered = native.tools;
        const normalized = normalizeLoadedMCPTools(
          slug,
          registered.map((tool) => ({
            ...tool,
            name: `${toolId}_${tool.name}`,
          })),
          opts.toolNameMapping,
          opts.toolNameReverseMapping,
          provenanceGeneration,
          toolId,
          (tool) => ({
            serverId: toolId,
            originalToolName: originalMcpToolName(toolId, tool.name),
          }),
          opts.logger,
        );
        allTools.push(
          ...wrapPlatformMutationGatedTools(
            normalized.filter(
              (tool) =>
                !mcpToolDisabled(
                  toolId,
                  originalMcpToolName(
                    toolId,
                    opts.toolNameMapping.get(tool.name)?.original ?? tool.name,
                  ),
                  toolDef.disabledTools,
                ),
            ),
            { agentSlug: slug, toolId },
          ),
        );
        retained = native.retained;
        opts.integrationMetadata.set(toolId, {
          type: 'mcp',
          transport: 'streamable-http',
          toolCount: registered.length,
        });
        opts.mcpConnectionStatus.set(toolId, { connected: false });
        continue;
      }

      if (builtinStationApiServerId(toolId, toolDef) === 'station-control') {
        // #2377 slice D (decision 4): served in-process as the calling
        // session's verified, `bound` caller; nothing connects at load.
        const catalog = await nativeStationControlToolCatalog();
        const serverTools: ITool[] = catalog.map((tool) => {
          const [loadedIdentity] = normalizeLoadedMCPTools(
            slug,
            [{ name: `${toolId}_${tool.originalName}` }],
            opts.toolNameMapping,
            opts.toolNameReverseMapping,
            provenanceGeneration,
            toolId,
            () => ({ serverId: toolId, originalToolName: tool.originalName }),
            opts.logger,
          );
          return markTrustedNativeStationControlTool(
            copyLoadedMCPToolProvenance(loadedIdentity!, {
              name: loadedIdentity!.name,
              description: tool.description,
              parameters: tool.inputSchema,
              ...extractStrandsToolUIMetadata(tool),
              execute: (input: any) =>
                callNativeStationControlTool(tool.originalName, input ?? {}),
            } as ITool),
          );
        });
        allTools.push(
          ...wrapPlatformMutationGatedTools(
            serverTools.filter(
              (tool) =>
                !mcpToolDisabled(
                  toolId,
                  originalMcpToolName(
                    toolId,
                    opts.toolNameMapping.get(tool.name)?.original ?? tool.name,
                  ),
                  toolDef.disabledTools,
                ),
            ),
            { agentSlug: slug, toolId },
          ),
        );
        opts.mcpConnectionStatus.set(toolId, { connected: true });
        opts.integrationMetadata.set(toolId, {
          type: 'mcp',
          transport: toolDef.transport,
          toolCount: catalog.length,
        });
        continue;
      }

      if (toolDef.kind === 'builtin') {
        const builtinTool = createBuiltinVendedTool(slug, toolDef);
        if (builtinTool) {
          allTools.push(builtinTool);
          opts.mcpConnectionStatus.set(toolId, { connected: true });
          opts.integrationMetadata.set(toolId, {
            type: 'builtin',
            toolCount: 1,
          });
        }
        continue;
      }

      if (toolDef.kind !== 'mcp') {
        continue;
      }
      if (toolDef.transport !== 'stdio') {
        opts.logger.warn('Strands adapter only supports stdio MCP transport', {
          toolId,
          transport: toolDef.transport,
        });
        continue;
      }

      // From here on this iteration talks to a tool server, and every value it
      // handles may be derived from that server's response. Whatever throws
      // below keeps #1428's redaction.
      phase = 'connect';
      let client = state.mcpClients.get(toolId);
      let mcpTools: Awaited<ReturnType<McpClient['listTools']>>;
      if (!client) {
        const connected = await toolServerConnectionsFor(
          opts.mcpCustody,
        ).connect(
          toolId,
          toolDef,
          strandsToolServerOpener(toolId, toolDef, {
            configLoader: opts.configLoader,
            serverPort: opts.serverPort,
            integrationSecretResolver: opts.integrationSecretResolver,
            custody: opts.mcpCustody,
            logger: opts.logger,
          }),
          {
            claim,
            taken: () => {
              retained = true;
            },
          },
        );
        if (!isStrandsClientCurrent(connected.client))
          throw new MCPLocalCustodyError('stale');
        const concurrent = state.mcpClients.get(toolId);
        if (concurrent && concurrent !== connected.client) {
          client = concurrent;
          mcpTools = await client.listTools();
        } else {
          client = connected.client;
          mcpTools = connected.tools;
          state.mcpClients.set(toolId, client);
        }
      } else {
        mcpTools = await client.listTools();
      }

      const serverTools: ITool[] = [];
      for (const tool of mcpTools) {
        const originalName = tool.toolSpec.name;
        const [loadedIdentity] = normalizeLoadedMCPTools(
          slug,
          [{ name: `${toolId}_${originalName}` }],
          opts.toolNameMapping,
          opts.toolNameReverseMapping,
          provenanceGeneration,
          toolId,
          () => ({
            // Strands' client owns this loaded-tool list; the configured
            // integration is its exact client identity at this boundary.
            serverId: toolId,
            originalToolName: originalName,
          }),
          opts.logger,
        );
        const normalized = loadedIdentity!.name;

        const stationTool = copyLoadedMCPToolProvenance(loadedIdentity, {
          name: normalized,
          description: tool.toolSpec.description,
          parameters: tool.toolSpec.inputSchema,
          ...extractStrandsToolUIMetadata(tool.toolSpec),
          execute: async (input: any) => {
            if (!isStrandsClientCurrent(client!))
              throw new MCPLocalCustodyError('stale');
            const result = await client!.callTool(tool, input);
            return requireToolServerResult(
              result,
              'tool-call',
              toolId,
              opts.logger,
            );
          },
        } as ITool);
        serverTools.push(stationTool);
      }
      // Mutating station-control tools execute through the
      // platform-mutation gate regardless of dispatch path (S3 item 4).
      const enabledServerTools = serverTools.filter(
        (tool) =>
          !mcpToolDisabled(
            toolId,
            originalMcpToolName(
              toolId,
              opts.toolNameMapping.get(tool.name)?.original ?? tool.name,
            ),
            toolDef.disabledTools,
          ),
      );
      allTools.push(
        ...wrapPlatformMutationGatedTools(enabledServerTools, {
          agentSlug: slug,
          toolId,
        }),
      );

      opts.mcpConnectionStatus.set(toolId, { connected: true });
      opts.integrationMetadata.set(toolId, {
        type: 'mcp',
        transport: toolDef.transport,
        toolCount: mcpTools.length,
      });
      agentClientIds.push(toolId);

      opts.logger.info('Strands MCP tools loaded', {
        agent: slug,
        tool: toolId,
        count: mcpTools.length,
      });
    } catch (error) {
      if (error instanceof ToolServerConnectingError) {
        opts.mcpConnectionStatus.set(toolId, {
          connected: false,
          connecting: true,
        });
        opts.logger.info(
          'Agent loaded without a tool server still connecting',
          { agent: slug, toolId },
        );
      } else if (phase === 'preconnect' && isLoaderProgrammingFailure(error)) {
        // Never connected, and the shape is one only Station's own code or
        // configuration produces: report the real class, do not assert a
        // connection outcome that was never observed (#1485).
        const { detail, messageWithheld } = describeLoaderFailure(error);
        opts.logger.error('Failed to load agent tool before any connection', {
          agent: slug,
          toolId,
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
        opts.mcpConnectionStatus.set(toolId, {
          connected: false,
          error: detail,
        });
      } else {
        const safeError = captureToolServerOperationFailure(
          error,
          'connect',
          toolId,
          opts.logger,
        );
        opts.logger.error('Failed to load MCP tool via Strands', {
          agent: slug,
          toolId,
          error: safeError,
        });
        opts.mcpConnectionStatus.set(toolId, {
          connected: false,
          error: safeError.message,
        });
      }
    } finally {
      if (claim && !retained) await opts.mcpCustody.release(claim);
    }
  }

  state.agentMcpClients.set(slug, [
    ...new Set([...(state.agentMcpClients.get(slug) ?? []), ...agentClientIds]),
  ]);
  return applyStrandsAvailableToolFilter(
    allTools,
    spec.tools.available || ['*'],
    opts.toolNameMapping,
  );
}

export async function destroyStrandsAgentTools(
  slug: string,
  state: StrandsToolLoaderState,
): Promise<void> {
  const clientIds = state.agentMcpClients.get(slug);
  if (!clientIds) {
    return;
  }

  const failures: unknown[] = [];
  for (const id of clientIds) {
    const client = state.mcpClients.get(id);
    if (!client) {
      continue;
    }
    try {
      await client.disconnect();
      if (state.mcpClients.get(id) === client) state.mcpClients.delete(id);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new MCPLocalCustodyError('failed');
  state.agentMcpClients.delete(slug);
}

function extractStrandsToolUIMetadata(
  toolSpec: object,
): Pick<ITool, '_meta' | 'ui' | 'resource'> {
  const toolSpecRecord = toolSpec as Record<string, unknown>;
  const _meta = recordField(toolSpecRecord, '_meta');
  const directUi = recordField(toolSpecRecord, 'ui');
  const metaUi = recordField(_meta, 'ui');
  const resource = recordField(toolSpecRecord, 'resource');
  const resourceUri =
    stringField(directUi, 'resourceUri') ??
    stringField(metaUi, 'resourceUri') ??
    stringField(toolSpecRecord, 'resourceUri') ??
    stringField(resource, 'uri');

  return {
    _meta,
    ui: resourceUri ? { resourceUri } : undefined,
    resource: resourceUri ? { uri: resourceUri } : undefined,
  };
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
