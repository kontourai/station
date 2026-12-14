import { randomUUID } from 'node:crypto';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { ProviderSessionStartInput } from '@kontourai/station-contracts/provider';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import {
  mcpToolApprovalKey,
  mcpToolDisabled,
  selectedMcpTools,
} from '@kontourai/station-shared/mcp-tool-selection';
import { externalPreToolPolicyIdentity } from '../../providers/adapters/external-pre-tool-policy-identity.js';
import type { StagedPreToolPolicyEvaluator } from '../../runtime/agents/pre-tool-policy.js';
import { sameMCPConnectionDefinition } from '../../runtime/mcp/mcp-definition-currentness.js';
import {
  DEFAULT_TTL_MS,
  mintStationControlMcpToken,
  verifyStationControlMcpToken,
} from '../../runtime/mcp/station-control-mcp-token.js';
import type { MCPService } from './mcp-service.js';
import { sharedUntrustedContentLedger } from './untrusted-content-policy.js';

export const PLUGIN_GATEWAY_PATH = '/mcp/plugin-tools';
export type PluginGatewayAuth = ReadonlyMap<
  string,
  { url: string; token: string }
>;
export type ResolvePluginGateways = (
  input: ProviderSessionStartInput,
) => Promise<PluginGatewayAuth>;

// Only exact, operator-owned grants. A wildcard or the plugin author's
// attended auto-approval list cannot publish a capability to another process.
export function pluginGatewayTools(spec: AgentSpec, def: ToolDef): string[] {
  const id = def.id;
  const tools = spec.tools;
  if (
    !/^agent-plugin-[a-f0-9]{24}$/.test(id) ||
    def.kind !== 'mcp' ||
    def.enabled === false ||
    def.transport !== 'stdio' ||
    def.credentialOwnership ||
    !tools?.mcpServers?.includes(id) ||
    tools.askBeforeUse?.length
  )
    return [];
  const prefixes = [id + '_', mcpToolApprovalKey(id, ''), `mcp__${id}__`];
  const names = [
    ...new Set(
      (tools.unattendedAutoApprove ?? []).flatMap((rule) => {
        const prefix = prefixes.find((p) => rule.startsWith(p));
        return prefix ? [rule.slice(prefix.length)] : [];
      }),
    ),
  ].filter(
    (name) =>
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name) &&
      !name.includes('__') &&
      !mcpToolDisabled(id, name, def.disabledTools),
  );
  const selected =
    tools.available === undefined
      ? undefined
      : selectedMcpTools(id, names, tools.available, tools.mcpServers);
  return names.filter((name) => !selected || selected.includes(name));
}

export function hasExactPluginGrant(
  spec: AgentSpec,
  toolName: string,
): boolean {
  const match =
    /^mcp__(agent-plugin-[a-f0-9]{24})__([a-zA-Z0-9][a-zA-Z0-9_.-]{0,127})$/.exec(
      toolName,
    );
  if (!match || match[2].includes('__')) return false;
  const [, id, name] = match;
  return [id + '_' + name, mcpToolApprovalKey(id, name), toolName].some((key) =>
    spec.tools?.unattendedAutoApprove?.includes(key),
  );
}

export interface PluginGatewaySource {
  definition: ToolDef;
  generation: string;
  names: string[];
}

type Binding = {
  list(): Promise<unknown>;
  call(name: string, args: Record<string, unknown>): Promise<unknown>;
};
const bindings = new Map<string, Binding>();
const key = (threadId: string, server: string) =>
  JSON.stringify([threadId, server]);

export function pluginGatewayBinding(token: string, server: string) {
  const grant = verifyStationControlMcpToken(token, {
    channels: ['http-header-token'],
    serverId: `plugin-tools:${server}`,
  });
  return grant && bindings.get(key(grant.sessionId, server));
}

export interface PluginGatewayDeps {
  port: number;
  source(slug: string, id: string): Promise<PluginGatewaySource | undefined>;
  policy(
    input: ProviderSessionStartInput,
  ): Promise<StagedPreToolPolicyEvaluator | undefined>;
  active(threadId: string): boolean;
  mcp: Pick<MCPService, 'withPluginTools'>;
  audit(server: string, name: string, outcome: 'called' | 'refused'): void;
}

/** Credentials are delivered only to a private adapter channel. The
 * orchestration record holds the server id and the grant ceiling alone. */
export async function resolvePluginGateways(
  input: ProviderSessionStartInput,
  deps: PluginGatewayDeps,
): Promise<PluginGatewayAuth> {
  const result = new Map<string, { url: string; token: string }>();
  const { agent, threadId } = input;
  const servers = agent?.toolServers?.filter((server) => server.pluginGateway);
  if (
    !agent ||
    !servers?.length ||
    input.tenantExecutionContext ||
    input.confinementPlan?.network ||
    input.metadata?.delegation
  )
    return result;
  const evaluate = await deps.policy(input);
  if (!evaluate) return result;
  for (const server of servers) {
    const { id } = server;
    const initial = await deps.source(agent.slug, id);
    if (!initial || initial.definition.id !== id) continue;
    const names = initial.names.filter((n) => server.allowedTools?.includes(n));
    if (!names.length) continue;
    const bindingKey = key(threadId, id);
    const lifetime = new AbortController();
    const { token, expiresAt } = mintStationControlMcpToken(
      threadId,
      'http-header-token',
      DEFAULT_TTL_MS,
      undefined,
      names,
      `plugin-tools:${id}`,
      () => {
        lifetime.abort();
        bindings.delete(bindingKey);
      },
    );
    const current = async (name?: string) => {
      const source = await deps.source(agent.slug, id);
      if (
        !source ||
        source.generation !== initial.generation ||
        !sameMCPConnectionDefinition(source.definition, initial.definition) ||
        lifetime.signal.aborted ||
        Date.now() >= expiresAt ||
        (name !== undefined &&
          (!names.includes(name) ||
            !source.names.includes(name) ||
            !deps.active(threadId)))
      )
        throw new Error('Plugin tool unavailable');
      return source;
    };
    bindings.set(bindingKey, {
      async list() {
        await current();
        return deps.mcp.withPluginTools(
          initial.definition,
          lifetime.signal,
          async (tools) => {
            const source = await current();
            return {
              tools: tools
                .filter(
                  (tool) =>
                    names.includes(tool.originalName) &&
                    source.names.includes(tool.originalName),
                )
                .map((tool) => ({
                  name: tool.originalName,
                  description: tool.description,
                  inputSchema: tool.inputSchema ?? { type: 'object' },
                })),
            };
          },
        );
      },
      async call(name, args) {
        if (!names.includes(name)) throw new Error('Unknown tool');
        let invoked = false;
        try {
          await current(name);
          const toolName = `mcp__${id}__${name}`;
          const decision = await evaluate(
            { toolName, toolArgs: args, toolCallId: randomUUID() },
            {
              agentSlug: agent.slug,
              conversationId: threadId,
              sessionId: threadId,
            },
            {
              interaction: 'managed',
              identity: externalPreToolPolicyIdentity(toolName),
            },
          );
          if (decision.behavior !== 'allow') throw new Error('Tool refused');
          await current(name);
          return await deps.mcp.withPluginTools(
            initial.definition,
            lifetime.signal,
            async (tools, invoke) => {
              if (!tools.some((t) => t.originalName === name))
                throw new Error('Tool unavailable');
              const source = await current(name);
              invoked = true;
              const result = await invoke(name, args);
              sharedUntrustedContentLedger.markConversation(
                threadId,
                Promise.resolve(source.definition.contentTrust === 'untrusted'),
              );
              await current(name);
              return result;
            },
          );
        } finally {
          deps.audit(id, name, invoked ? 'called' : 'refused');
        }
      },
    });
    result.set(id, {
      url: `http://127.0.0.1:${deps.port}${PLUGIN_GATEWAY_PATH}/${id}`,
      token,
    });
  }
  return result;
}
