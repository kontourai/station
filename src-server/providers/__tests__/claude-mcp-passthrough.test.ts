import { resolve } from 'node:path';
import type { ResolvedAgentToolServer } from '@kontourai/station-contracts/provider';
import { describe, expect, test } from 'vitest';
import {
  builtinStationControlServerPath,
  builtinStationKnowledgeServerPath,
} from '../../runtime/bootstrap/station-control-runtime-env.js';
import { resolveHomeDir } from '../../utils/paths.js';
import { resolveClaudeMcpServers } from '../adapters/claude-mcp-passthrough.js';

function toolServer(
  overrides: Partial<ResolvedAgentToolServer> = {},
): ResolvedAgentToolServer {
  return {
    id: 'weather',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'weather-mcp'],
    ...overrides,
  };
}

describe('resolveClaudeMcpServers', () => {
  test('delivers Knowledge in-process with exact empty selection and no credentials in config', () => {
    const instance = {
      connect: async () => undefined,
      close: async () => undefined,
    };
    let selection: readonly string[] | undefined;
    const result = resolveClaudeMcpServers(
      [
        toolServer({
          id: 'station-knowledge',
          command: 'node',
          args: [builtinStationKnowledgeServerPath()],
          allowedTools: [],
        }),
      ],
      { INTERNAL_API_TOKEN: 'secret' },
      {
        knowledgeInProcess: (allowed) => {
          selection = allowed;
          return instance;
        },
      },
    );
    expect(selection).toEqual([]);
    expect(result.servers['station-knowledge']).toEqual({
      type: 'sdk',
      name: 'station-knowledge',
      instance,
    });
    expect(JSON.stringify(result.servers)).not.toContain('secret');
  });

  test('the default orchestration set is served in-process or not at all, never as a stdio child', () => {
    const control = toolServer({
      id: 'station-control',
      command: 'node',
      args: [builtinStationControlServerPath()],
      stationDefault: true,
      allowedTools: ['delegate_task'],
    });
    const instance = {
      connect: async () => undefined,
      close: async () => undefined,
    };
    // Wired: the session-bound server, with nothing in the CLI's config.
    const bound = resolveClaudeMcpServers(
      [control],
      { INTERNAL_API_TOKEN: 'secret' },
      { inProcess: () => instance },
    );
    expect(bound.servers['station-control']).toEqual({
      type: 'sdk',
      name: 'station-control',
      instance,
    });
    // Unwired: a stdio child would register every tool and carry Station's
    // internal credential, so nothing is delivered.
    const unbound = resolveClaudeMcpServers([control], {
      INTERNAL_API_TOKEN: 'secret',
    });
    expect(unbound.servers).toEqual({});
    expect(unbound.skipped).toEqual([
      expect.objectContaining({
        id: 'station-control',
        reason: 'delivery-failed',
      }),
    ]);
    expect(JSON.stringify(unbound)).not.toContain('secret');
    // The same server without the default mark keeps its stdio fallback.
    const { stationDefault: _mark, ...authored } = control;
    expect(
      resolveClaudeMcpServers([authored], { INTERNAL_API_TOKEN: 'secret' })
        .servers['station-control'],
    ).toMatchObject({ type: 'stdio' });
  });

  test('maps a stdio tool server to an SDK stdio McpServerConfig with no env by default', () => {
    const result = resolveClaudeMcpServers([toolServer()]);
    expect(result.skipped).toEqual([]);
    expect(result.servers).toEqual({
      weather: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'weather-mcp'],
      },
    });
  });

  test('maps sse and streamable-http transports to their SDK equivalents', () => {
    const result = resolveClaudeMcpServers([
      toolServer({
        id: 'sse-server',
        transport: 'sse',
        command: undefined,
        args: undefined,
        endpoint: 'https://example.com/sse',
      }),
      toolServer({
        id: 'http-server',
        transport: 'streamable-http',
        command: undefined,
        args: undefined,
        endpoint: 'https://example.com/mcp',
      }),
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.servers).toEqual({
      'sse-server': { type: 'sse', url: 'https://example.com/sse' },
      'http-server': { type: 'http', url: 'https://example.com/mcp' },
    });
  });

  test('skips a stdio server with no command as binary-not-found', () => {
    const result = resolveClaudeMcpServers([
      toolServer({ command: undefined, args: undefined }),
    ]);
    expect(result.servers).toEqual({});
    expect(result.skipped).toEqual([
      { id: 'weather', reason: 'binary-not-found' },
    ]);
  });

  test('skips an sse/http server with no endpoint as delivery-failed', () => {
    const result = resolveClaudeMcpServers([
      toolServer({
        id: 'sse-server',
        transport: 'sse',
        command: undefined,
        args: undefined,
        endpoint: undefined,
      }),
    ]);
    expect(result.servers).toEqual({});
    expect(result.skipped).toEqual([
      {
        id: 'sse-server',
        reason: 'delivery-failed',
        detail: 'no endpoint configured',
      },
    ]);
  });

  // Station#1157 security boundary: this is the one behavioral difference
  // from ACP's equivalent (acp-mcp-passthrough.ts), and it is safe ONLY
  // because the Claude Agent SDK spawns this server in Station's own
  // subprocess — see claude-mcp-passthrough.ts's header comment.
  describe('station-control runtime env (no token since #2377 slice D)', () => {
    test('gives the built-in station-control stdio fallback its compile cache and no internal API token', () => {
      const result = resolveClaudeMcpServers([
        toolServer({
          id: 'station-control',
          command: 'node',
          args: [builtinStationControlServerPath()],
        }),
      ]);
      expect(result.servers['station-control']).toEqual({
        type: 'stdio',
        command: 'node',
        args: [builtinStationControlServerPath()],
        env: {
          // The home's compile cache rides the exact-binary gate.
          NODE_COMPILE_CACHE: resolve(
            resolveHomeDir(),
            'cache',
            'node-compile',
          ),
        },
      });
    });

    test('never injects the token into a third-party server, even one sharing the id "station-control" with a different command/args (spoof resistance)', () => {
      const result = resolveClaudeMcpServers([
        toolServer({
          id: 'station-control',
          command: 'node',
          args: ['/tmp/not-the-real-station-control.js'],
        }),
      ]);
      expect(result.servers['station-control']).toEqual({
        type: 'stdio',
        command: 'node',
        args: ['/tmp/not-the-real-station-control.js'],
      });
      expect('env' in result.servers['station-control']).toBe(false);
    });

    test('never injects the token into an env-less third-party server', () => {
      const result = resolveClaudeMcpServers([toolServer({ id: 'weather' })]);
      expect('env' in result.servers.weather).toBe(false);
    });
  });
});
