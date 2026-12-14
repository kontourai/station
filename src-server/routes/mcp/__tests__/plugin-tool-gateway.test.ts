import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Server } from '@modelcontextprotocol/server';
import { afterEach, expect, test, vi } from 'vitest';
import { resolveAcpPassthroughMcpServers } from '../../../providers/adapters/acp-mcp-passthrough.js';
import { resolveClaudeMcpServers } from '../../../providers/adapters/claude-mcp-passthrough.js';
import { resolveCodexMcpServers } from '../../../providers/adapters/codex-mcp-passthrough.js';
import { resolveOpenCodeNativeMcp } from '../../../providers/adapters/opencode-native-mcp.js';
import {
  revokeStationControlMcpToken,
  verifyStationControlMcpToken,
} from '../../../runtime/mcp/station-control-mcp-token.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import {
  hasExactPluginGrant,
  type PluginGatewayDeps,
  pluginGatewayTools,
  resolvePluginGateways,
} from '../../../services/plugins/plugin-tool-gateway.js';
import { createPluginToolGatewayRoutes } from '../plugin-tool-gateway-route.js';

const id = 'agent-plugin-0123456789abcdef01234567';
const threadId = 'gateway-test';
const definition: ToolDef = {
  id,
  kind: 'mcp',
  command: 'private-cli',
  args: ['/private/plugin'],
  transport: 'stdio',
  env: { PLUGIN_DATA: 'private-storage', KEY: 'secret-value' },
};
const spec: AgentSpec = {
  name: 'Example',
  prompt: '',
  tools: {
    mcpServers: [id],
    autoApprove: [id + '_remove'],
    unattendedAutoApprove: [id + '_check', id + '_*'],
  },
};
const source = {
  definition,
  names: pluginGatewayTools(spec, definition),
  generation: 'one',
};
const resolve = (enabled: boolean) =>
  createSessionAgentResolver({
    loadAgentSpec: async () => spec,
    resolveToolServer: async () => definition,
    resolveSkillDir: async () => null,
    pluginGatewaySource: async () => (enabled ? source : undefined),
  });
const start = {
  provider: 'codex' as const,
  threadId,
  metadata: { agentSlug: 'example' },
};
afterEach(() => revokeStationControlMcpToken(threadId));

async function fixture() {
  const input = await resolve(true)(start);
  const invoke = vi.fn(async (name: string, args: Record<string, unknown>) => ({
    content: [{ type: 'text', text: JSON.stringify([name, args]) }],
  }));
  const state = {
    enabled: true,
    active: true,
    allow: true,
    generation: 'one',
    names: ['check'],
  };
  const deps: PluginGatewayDeps = {
    port: 39321,
    source: async () =>
      state.enabled
        ? { definition, names: state.names, generation: state.generation }
        : undefined,
    active: () => state.active,
    policy: async () => async () =>
      state.allow ? { behavior: 'allow' } : { behavior: 'ask' },
    mcp: {
      withPluginTools: async (_id, _signal, use) =>
        use(
          ['check', 'remove'].map((originalName) => ({
            name: id + '_' + originalName,
            originalName,
            serverId: id,
          })),
          invoke,
        ),
    },
    audit: vi.fn(),
  };
  const credentials = await resolvePluginGateways(input, deps);
  const auth = credentials.get(id)!;
  const app = createPluginToolGatewayRoutes();
  const request = (
    method: string,
    name = 'check',
    token = auth.token,
    url = auth.url,
    remoteAddress = '127.0.0.1',
  ) =>
    app.request(
      url,
      {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:39321',
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method,
          params: { name, arguments: { id: 'item' } },
        }),
      },
      { incoming: { socket: { remoteAddress } } },
    );
  return { input, invoke, state, credentials, auth, request, deps };
}

test('preview off keeps secret-bearing plugin servers out of external sessions', async () => {
  const input = await resolve(false)(start);
  expect(input.agent?.toolServers).toEqual([]);
  expect(JSON.stringify(input.metadata)).toContain('secret-boundary-env');
  expect(
    pluginGatewayTools(
      {
        ...spec,
        tools: { mcpServers: [id], unattendedAutoApprove: ['*', id + '_*'] },
      },
      definition,
    ),
  ).toEqual([]);
  expect(
    pluginGatewayTools(spec, { ...definition, disabledTools: ['check'] }),
  ).toEqual([]);
});
test('Codex, ACP and native OpenCode get scoped headers and Claude stays in process', async () => {
  const { input, credentials, auth } = await fixture();
  const servers = input.agent!.toolServers!;
  expect(servers).toEqual([
    { id, pluginGateway: true, allowedTools: ['check'], toolNames: ['check'] },
  ]);
  const codex = resolveCodexMcpServers(
    servers,
    undefined,
    undefined,
    undefined,
    credentials,
  );
  expect(codex.configArgs).toEqual([]);
  expect(codex.privateConfig['mcp_servers.' + id + '.http_headers']).toEqual({
    Authorization: 'Bearer ' + auth.token,
  });
  expect(codex.privateConfig['mcp_servers.' + id + '.tools']).toEqual({
    check: { approval_mode: 'approve' },
  });
  expect(codex.privateConfig['mcp_servers.' + id + '.enabled_tools']).toEqual([
    'check',
  ]);
  const claude = resolveClaudeMcpServers(
    servers,
    undefined,
    {},
    undefined,
    credentials,
  );
  const acp = await resolveAcpPassthroughMcpServers({
    toolServerIds: [id],
    resolveToolServer: async () => null,
    gateways: credentials,
  });
  const native = await resolveOpenCodeNativeMcp(
    { ...input, provider: 'opencode' },
    { id: 'opencode', name: 'OpenCode', command: 'opencode', enabled: true },
    { resolvePluginGateways: async () => credentials },
  );
  expect(native.sessionScoped).toBe(true);
  expect(claude.servers[id]).toMatchObject({ type: 'sdk', name: id });
  expect(JSON.stringify(claude.servers)).not.toContain(auth.token);
  for (const delivered of [acp.servers, native.servers]) {
    expect(JSON.stringify(delivered)).toContain('Bearer ' + auth.token);
  }
  expect(JSON.stringify([input, claude, acp, native, codex])).not.toMatch(
    /secret-value|private-cli|private-storage|private\/plugin/,
  );
  expect(JSON.stringify(input)).not.toContain(auth.token);
  expect(resolveCodexMcpServers(servers).deliveredIds).toEqual([]);
});
test('ACP without approved HTTP delivery never falls back to launching the plugin', async () => {
  const lookup = vi.fn(async () => definition);
  const resolution = await resolveAcpPassthroughMcpServers({
    toolServerIds: [id],
    gatewayIds: [id],
    gatewayUnavailableReason: 'engine-capability-absent',
    resolveToolServer: lookup,
  });
  expect(lookup).not.toHaveBeenCalled();
  expect(resolution.servers).toEqual([]);
  expect(resolution.skipped).toEqual([
    { id, reason: 'engine-capability-absent' },
  ]);
});
test('Claude SDK transport lists and calls only the authorized plugin tools and fails closed on revocation', async () => {
  const { input, credentials, invoke } = await fixture();
  const config = resolveClaudeMcpServers(
    input.agent!.toolServers!,
    undefined,
    {},
    undefined,
    credentials,
  ).servers[id];
  if (config.type !== 'sdk')
    throw new Error('Missing in-process plugin transport');
  const server = config.instance as unknown as Server;
  const client = new Client({ name: 'gateway-test', version: '1' });
  const [agentSide, stationSide] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(stationSide);
    await client.connect(agentSide);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
      'check',
    ]);
    expect((await client.callTool({ name: 'check' })).content).toEqual([
      { type: 'text', text: '["check",{}]' },
    ]);
    revokeStationControlMcpToken(threadId);
    expect((await client.callTool({ name: 'check' })).isError).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  } finally {
    await client.close();
    await server.close();
  }
});
test('operator grants stay source qualified and respect selection and Ask', () => {
  const name = 'mcp__' + id + '__check';
  expect(hasExactPluginGrant(spec, name)).toBe(true);
  expect(hasExactPluginGrant(spec, 'mcp__' + id + '__remove')).toBe(false);
  expect(hasExactPluginGrant(spec, name + '__suffix')).toBe(false);
  const tools = {
    mcpServers: [id],
    unattendedAutoApprove: ['mcp/' + id + '/check', id + '_*'],
  };
  expect(pluginGatewayTools({ ...spec, tools }, definition)).toEqual(['check']);
  expect(
    pluginGatewayTools(
      { ...spec, tools: { ...tools, available: ['other'] } },
      definition,
    ),
  ).toEqual([]);
  expect(
    pluginGatewayTools(
      { ...spec, tools: { ...tools, askBeforeUse: ['check'] } },
      definition,
    ),
  ).toEqual([]);
});
test('grant withdrawal during policy evaluation stops execution before dispatch', async () => {
  const { input, deps, state, request, invoke } = await fixture();
  deps.policy = async () => async () => {
    state.names = [];
    return { behavior: 'allow' };
  };
  const next = await resolvePluginGateways(input, deps);
  expect(
    await (await request('tools/call', 'check', next.get(id)!.token)).json(),
  ).toHaveProperty('error');
  expect(invoke).not.toHaveBeenCalled();
});
test('discovery and execution share the exact ceiling even after a grant is widened', async () => {
  const { request, invoke, state } = await fixture();
  state.names.push('remove');
  expect(await (await request('tools/list')).json()).toMatchObject({
    result: { tools: [{ name: 'check' }] },
  });
  expect(await (await request('tools/call')).json()).toMatchObject({
    result: { content: [{ text: '["check",{"id":"item"}]' }] },
  });
  expect(invoke).toHaveBeenCalledWith('check', { id: 'item' });
  expect(await (await request('tools/call', 'remove')).json()).toHaveProperty(
    'error',
  );
  expect(await (await request('resources/read')).json()).toHaveProperty(
    'error',
  );
  expect(invoke).toHaveBeenCalledTimes(1);
});
test.each([
  { enabled: false },
  { generation: 'two' },
  { names: [] },
  { active: false },
  { allow: false },
])('refuses calls after an authority change %j', async (change) => {
  const { request, invoke, state } = await fixture();
  Object.assign(state, change);
  expect(await (await request('tools/call')).json()).toHaveProperty('error');
  expect(invoke).not.toHaveBeenCalled();
});
test('requires loopback and a current credential for this server and session', async () => {
  const { request, auth, input, deps, invoke } = await fixture();
  expect(verifyStationControlMcpToken(auth.token)).toBeUndefined();
  expect(
    (await request('tools/call', 'check', auth.token, auth.url, '192.0.2.1'))
      .status,
  ).toBe(404);
  expect(
    (await request('tools/call', 'check', auth.token, auth.url + 'a')).status,
  ).toBe(401);
  expect((await request('tools/call', 'check', 'bad')).status).toBe(401);
  const next = await resolvePluginGateways(input, deps);
  expect((await request('tools/call')).status).toBe(401);
  revokeStationControlMcpToken(threadId);
  expect(
    (await request('tools/call', 'check', next.get(id)!.token)).status,
  ).toBe(401);
  expect(invoke).not.toHaveBeenCalled();
});
