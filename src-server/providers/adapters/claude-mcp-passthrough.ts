/**
 * Station#1157: maps a resolved agent's authored `toolServers`
 * (`ResolvedAgentToolServer[]`, already secret-boundary-filtered at
 * resolution — see session-agent-resolution.ts) into the Claude Agent
 * SDK's `Options.mcpServers` shape (`@anthropic-ai/claude-agent-sdk`), the
 * Claude analog of ACP's `acp-mcp-passthrough.ts`.
 *
 * Security posture, and why it differs from ACP (read this before touching
 * the station-control branch below): ACP's `session/new`/`session/load`
 * `mcpServers` payload is sent over the wire to an EXTERNAL, less-trusted
 * agent app (e.g. Kiro), which spawns the MCP child itself — so
 * acp-mcp-passthrough.ts must never let an env-bearing tool server cross
 * that boundary, full stop (see its header comment). The Claude Agent SDK
 * is different: `query({ options: { mcpServers } })` spawns each MCP
 * server itself, IN STATION'S OWN SERVER PROCESS, exactly like
 * `mcp-manager.ts` already does for Station's own engine. There is no
 * external protocol boundary the env crosses. That is what makes it safe
 * for this module — and only this module, not acp-mcp-passthrough.ts — to
 * hand the built-in `station-control` stdio fallback its operational env
 * through `withStationControlRuntimeEnv`, which gates on an exact
 * command/args match against the built-in server path. Since #2377 slice D
 * no child receives Station's internal API token: the built-in is served
 * in-process (`inProcess` below), and a stdio fallback has no credential
 * and is refused by the authority guard.
 *
 * Review fix (archive#1157 round 2, HIGH companion): `ResolvedAgentToolServer`
 * structurally cannot carry `env` (secret boundary at resolution — see
 * session-agent-resolution.ts's own doc comment), so the real
 * `STATION_API_BASE`/`STATION_PORT` operational values station-control
 * needs are gone by the time a server reaches this module. They are
 * reconstructed HERE, fresh, from `stationControlEnv` — the caller's own
 * knowledge of the port THIS running instance is actually bound to (see
 * `stationControlSpawnEnv`) — never read from a resolved toolDef and never
 * persisted. Passed only into `withStationControlRuntimeEnv`, which still
 * gates on the exact built-in match before attaching anything.
 *
 * Pure and side-effect free (no I/O, no binary-existence check): unlike
 * ACP, the Claude SDK spawns in Station's own process with Station's own
 * PATH, so there is no cross-environment resolution problem to guard
 * against here — matching `mcp-manager.ts`'s `createMCPServerConfig`,
 * which passes `toolDef.command` straight through with no absolute-path
 * resolution either. An unmappable entry is recorded in `skipped` (never
 * silently dropped), mirroring `resolveAcpPassthroughMcpServers`'s
 * never-throws contract.
 */
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import type {
  CapabilityUndeliveredReason,
  ResolvedAgentToolServer,
} from '@kontourai/station-contracts/provider';
import {
  type CallToolResult,
  Server,
  type Tool,
} from '@modelcontextprotocol/server';
import {
  builtinStationApiServerId,
  withStationControlRuntimeEnv,
} from '../../runtime/bootstrap/station-control-runtime-env.js';
import { pluginGatewayBinding } from '../../services/plugins/plugin-tool-gateway.js';
import { toPassthroughToolDef } from './agent-tool-server-mapping.js';

export interface ClaudeToolServerSkip {
  id: string;
  reason: CapabilityUndeliveredReason;
  detail?: string;
}

interface ResolveClaudeMcpServersResult {
  servers: Record<string, McpServerConfig>;
  skipped: ClaudeToolServerSkip[];
}

/**
 * Station #90 lane D (station #122): how the built-in station-control server
 * reaches this session. Each factory runs only when an authored server IS
 * the canonical built-in (`isBuiltinStationControl`), so nothing is minted
 * for a session that will never use it.
 */
export interface ClaudeStationControlDelivery {
  /**
   * In-process `type: 'sdk'` server (`station-control-in-process.ts`),
   * preferred: its caller credential is `bound` and never leaves Station.
   */
  inProcess?: () => unknown;
  knowledgeInProcess?: (allowedTools?: readonly string[]) => unknown;
}

/**
 * Resolve one session's authored tool servers into the SDK's `mcpServers`
 * map, keyed by tool-server id (matching `mcp-manager.ts`'s
 * `serverConfig[toolId]` convention and ACP's `McpServer.name`).
 *
 * @param stationControlEnv the running instance's own
 * `{STATION_API_BASE, STATION_PORT}` (`stationControlSpawnEnv(port)`) —
 * forwarded alongside the token ONLY for the canonical built-in
 * station-control server; ignored (and never attached) for every other
 * server, including a third-party one that happens to share its id.
 */
export function resolveClaudeMcpServers(
  toolServers: ResolvedAgentToolServer[],
  stationControlEnv?: Record<string, string>,
  stationControl: ClaudeStationControlDelivery = {},
  oauthProxyUrls: ReadonlyMap<string, string> = new Map(),
  gateways?: import('../../services/plugins/plugin-tool-gateway.js').PluginGatewayAuth,
): ResolveClaudeMcpServersResult {
  const servers: Record<string, McpServerConfig> = {};
  const skipped: ClaudeToolServerSkip[] = [];

  for (const server of toolServers) {
    if (server.pluginGateway) {
      const auth = gateways?.get(server.id);
      if (!auth) {
        skipped.push({ id: server.id, reason: 'delivery-failed' });
        continue;
      }
      // Claude serializes external MCP config to argv. Keep both the
      // credential and the connection inside Station's SDK transport.
      const instance = new Server(
        { name: server.id, version: '1.0.0' },
        { capabilities: { tools: {} } },
      );
      const current = () => {
        const binding = pluginGatewayBinding(auth.token, server.id);
        if (!binding) throw new Error('Plugin tool unavailable');
        return binding;
      };
      instance.setRequestHandler('tools/list', async () => {
        try {
          return (await current().list()) as { tools: Tool[] };
        } catch {
          return { tools: [] };
        }
      });
      instance.setRequestHandler('tools/call', async ({ params }) => {
        try {
          return (await current().call(
            params.name,
            params.arguments ?? {},
          )) as CallToolResult;
        } catch {
          return {
            isError: true,
            content: [
              { type: 'text' as const, text: 'Plugin tool unavailable' },
            ],
          };
        }
      });
      servers[server.id] = {
        type: 'sdk',
        name: server.id,
        instance: instance as never,
      };
      continue;
    }
    const toolDef = toPassthroughToolDef(server);
    if (toolDef.transport === 'stdio') {
      if (!toolDef.command) {
        skipped.push({ id: server.id, reason: 'binary-not-found' });
        continue;
      }
      // station-control-only token + STATION_API_BASE/STATION_PORT
      // injection (the security boundary this module's header comment
      // explains) — the SAME reviewed mechanism mcp-manager.ts uses for
      // Station's own engine, not a second one. Gated HERE (not just
      // inside withStationControlRuntimeEnv, which passes non-token env
      // keys through verbatim for any toolId): `stationControlEnv` is only
      // ever handed to a server that IS the canonical built-in match, so a
      // third-party server never sees STATION_API_BASE/STATION_PORT
      // either, not only the token.
      const builtin = builtinStationApiServerId(server.id, toolDef);
      if (builtin === 'station-knowledge') {
        if (!stationControl.knowledgeInProcess) {
          skipped.push({
            id: server.id,
            reason: 'delivery-failed',
            detail: 'session-bound Knowledge delivery is unavailable',
          });
          continue;
        }
        const selected = server.disabledTools?.length
          ? (server.allowedTools ?? server.toolNames ?? []).filter(
              (name) => !server.disabledTools!.includes(name),
            )
          : server.allowedTools;
        servers[server.id] = {
          type: 'sdk',
          name: server.id,
          instance: stationControl.knowledgeInProcess(selected) as never,
        };
        continue;
      }
      // Station #90 lane D: the built-in is served in-process when the
      // runtime wires it, so no credential reaches the CLI's argv.
      if (builtin && stationControl.inProcess) {
        servers[server.id] = {
          type: 'sdk',
          name: server.id,
          instance: stationControl.inProcess() as never,
        };
        continue;
      }
      // #6067: the default orchestration set is served only by the
      // session-bound in-process server, which registers just its list. A
      // stdio child would register the whole server and carry Station's
      // internal credential in its environment, so it is never the fallback.
      if (server.stationDefault) {
        skipped.push({
          id: server.id,
          reason: 'delivery-failed',
          detail: 'session-bound Station Control delivery is unavailable',
        });
        continue;
      }
      const env = withStationControlRuntimeEnv(
        server.id,
        toolDef,
        builtin ? stationControlEnv : undefined,
      );
      servers[server.id] = {
        type: 'stdio',
        command: toolDef.command,
        args: toolDef.args ?? [],
        ...(env ? { env } : {}),
      };
      continue;
    }

    if (toolDef.transport === 'sse') {
      if (!toolDef.endpoint) {
        skipped.push({
          id: server.id,
          reason: 'delivery-failed',
          detail: 'no endpoint configured',
        });
        continue;
      }
      servers[server.id] = {
        type: 'sse',
        url: oauthProxyUrls.get(server.id) ?? toolDef.endpoint,
      };
      continue;
    }

    if (toolDef.transport === 'streamable-http') {
      if (!toolDef.endpoint) {
        skipped.push({
          id: server.id,
          reason: 'delivery-failed',
          detail: 'no endpoint configured',
        });
        continue;
      }
      servers[server.id] = {
        type: 'http',
        url: oauthProxyUrls.get(server.id) ?? toolDef.endpoint,
      };
      continue;
    }

    // Missing or externally supplied non-canonical values fail closed.
    skipped.push({
      id: server.id,
      reason: 'unsupported-transport',
      detail: toolDef.transport,
    });
  }

  return { servers, skipped };
}
