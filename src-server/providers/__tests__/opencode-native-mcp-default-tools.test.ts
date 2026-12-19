/**
 * #6067: OpenCode's own server cannot filter one MCP server's tools, so the
 * default orchestration set reaches it only as a credential that is held to
 * that list. A mint that does not confirm the list delivers nothing.
 */
import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import { expect, test, vi } from 'vitest';
import { builtinStationControlServerPath } from '../../runtime/bootstrap/station-control-runtime-env.js';
import type { ProviderSessionStartInput } from '../adapter-shape.js';
import { resolveOpenCodeNativeMcp } from '../adapters/opencode-native-mcp.js';

const TOOLS = ['read_conversation', 'delegate_task'];
const URL = 'http://127.0.0.1:47999/mcp/station-control';
const CONFIG = { id: 'opencode', name: 'OpenCode' } as ACPConnectionConfig;

const input = (): ProviderSessionStartInput => ({
  threadId: 'thread-default',
  provider: 'opencode',
  agent: {
    slug: 'opencode',
    toolServerMode: 'add',
    toolServers: [
      {
        id: 'station-control',
        transport: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        stationDefault: true,
        allowedTools: TOOLS,
        toolNames: [...TOOLS, 'create_agent'],
      },
    ],
  },
});

test('the default set is delivered with a credential the mint confirms is held to its list', async () => {
  const mint = vi.fn(
    (_thread, _tenant, _generation, allowedTools?: readonly string[]) => ({
      url: URL,
      token: 'tok-bounded',
      ...(allowedTools ? { allowedTools: [...allowedTools] } : {}),
    }),
  );
  const revoke = vi.fn();
  const resolved = await resolveOpenCodeNativeMcp(input(), CONFIG, {
    mintStationControlMcpAuth: mint,
    revokeStationControlMcpAuth: revoke,
  });
  expect(mint).toHaveBeenCalledWith(
    'thread-default',
    undefined,
    undefined,
    TOOLS,
  );
  expect(JSON.stringify(resolved.servers)).toContain('Bearer tok-bounded');
  expect(resolved.servers.map((server) => server.name)).toEqual([
    'station-control',
  ]);
  expect(resolved.undelivered).toEqual([]);
  expect(revoke).not.toHaveBeenCalled();
});

test.each([
  ['says nothing about the list', {}],
  ['held it to a wider list', { allowedTools: [...TOOLS, 'create_agent'] }],
])('a mint that %s delivers nothing and is revoked', async (_label, extra) => {
  const revoke = vi.fn();
  const resolved = await resolveOpenCodeNativeMcp(input(), CONFIG, {
    mintStationControlMcpAuth: () => ({
      url: URL,
      token: 'tok-whole-server',
      ...extra,
    }),
    revokeStationControlMcpAuth: revoke,
  });
  expect(resolved.servers).toEqual([]);
  expect(JSON.stringify(resolved)).not.toContain('tok-whole-server');
  expect(revoke).toHaveBeenCalledWith('thread-default');
  expect(resolved.undelivered).toEqual([
    expect.objectContaining({
      capability: 'toolServers',
      id: 'station-control',
      reason: 'delivery-failed',
    }),
  ]);
});
