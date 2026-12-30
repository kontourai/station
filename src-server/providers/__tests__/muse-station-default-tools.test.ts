/**
 * #6067: a chat's default Station tools on Muse Code. The real `MuseAdapter`
 * and `MuseServeSession` run against a `muse serve` host double that answers
 * as a live host does: it grants `sessionMcp` only to a client that asked
 * for it (live 1.5.1), or never (a Muse without session MCP servers).
 * Orchestration, the Agent resolver and the credential mint are the real
 * ones, so each test reads what the engine was actually handed. Nothing here
 * spawns a process.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProviderSessionStartInput } from '@kontourai/station-contracts/provider';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { testUsesOwnerIds } from '../../__test-utils__/station-owner.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { builtinStationControlServerPath } from '../../runtime/bootstrap/station-control-runtime-env.js';
import { __resetStationControlMcpTokensForTests } from '../../runtime/mcp/station-control-mcp-token.js';
import { MuseAdapter } from '../adapters/muse-adapter.js';
import {
  MUSE_SERVE_SESSION_MCP_SURFACE,
  type MuseSchemaCommandRunner,
  museServeSchemaSessionMcpGaps,
} from '../adapters/muse-serve-schema.js';
import type { StationDefaultToolsMcpOptions } from '../adapters/station-default-tools-mcp.js';
import museStableSchema from './fixtures/muse-msp-1.4.20-stable.schema.json' with {
  type: 'json',
};
import {
  FakeMuseServeHost,
  loadMuseServeCapture,
  type SentFrame,
} from './muse-serve-replay.js';
import {
  DEFAULT_TOOLS,
  PERSON_CHAT_OWNER,
  realStationToolsMint,
  STALE_REVIEWED_AGENT,
  STATION_CONTROL_URL,
  STATION_INSTRUCTIONS_OPEN,
  type StationDefaultToolsWorld,
  stationDefaultToolsWorld,
  toolsServedBy,
} from './station-default-tools-world.js';

const MUSE_SESSION = '00000000-0000-7000-8000-0000000000a1';
const makeTempDir = trackTempDirs();
// The chats these tests start are the Station owner's own.
testUsesOwnerIds(PERSON_CHAT_OWNER);

/** Muse Code 1.4.20's own stable schema export, as checked into the repo.
 * Each call returns a fresh copy, since tests edit what they get. */
const stableSchema = (): any => structuredClone(museStableSchema);
/** A host on a schema fingerprint nobody verified, of this version. */
const UNVERIFIED = {
  schema: { version: 1, fingerprint: 'sha256:not-a-verified-one' },
  serverInfo: { name: 'muse', version: '1.4.99' },
};
/** `muse` for the schema check: it exports `schema` and reports 1.4.99. */
const schemaMuse =
  (schema: unknown): MuseSchemaCommandRunner =>
  async ({ args }) => {
    if (args[0] === '--version')
      return {
        stdout: 'Muse Code 1.4.99 (1.4.99-R1.1)\n',
        stderr: '',
        code: 0,
      };
    await writeFile(
      join(args[3]!, 'manifest.json'),
      JSON.stringify({ experimental: false, schemaVersion: 1 }),
    );
    await writeFile(join(args[3]!, 'msp.schema.json'), JSON.stringify(schema));
    return { stdout: '', stderr: '', code: 0 };
  };

/** The live 1.4.18 `initialize` result (a verified schema fingerprint). */
function liveInitializeResult(): Record<string, unknown> {
  const frame = loadMuseServeCapture('steer').find(
    (entry) =>
      entry.dir === 's2c' &&
      (entry.msg.result as { schema?: unknown } | undefined)?.schema,
  );
  return structuredClone(frame?.msg.result as Record<string, unknown>);
}

/**
 * A host that answers every request the adapter sends. `sessionMcp: true` is
 * a Muse that takes session MCP servers; `false` is one that never grants
 * them, whatever is asked.
 */
function scriptedHost(options: {
  sessionMcp: boolean;
  pid: number;
  initialize?: Record<string, unknown>;
}): FakeMuseServeHost {
  const host = new FakeMuseServeHost(['serve'], options.pid);
  const answer = (frame: SentFrame): unknown => {
    const params = frame.params ?? {};
    switch (frame.method) {
      case 'initialize': {
        const asked = (
          params.capabilities as { requestedCapabilities?: string[] }
        )?.requestedCapabilities;
        return {
          ...liveInitializeResult(),
          grantedCapabilities:
            options.sessionMcp && asked?.includes('sessionMcp')
              ? ['sessionMcp']
              : [],
          ...options.initialize,
        };
      }
      case 'session/start':
        return {
          session: {
            sessionId: MUSE_SESSION,
            modelId: 'muse-test-model',
            approvalMode: { mode: params.approvalMode },
          },
        };
      case 'session/resume':
        return {
          session: {
            sessionId: params.sessionId,
            modelId: 'muse-test-model',
            approvalMode: { mode: 'onRequest' },
          },
        };
      case 'approval/listPending':
        return { approvals: [], userInputs: [] };
      case 'turn/start':
        return {
          commandId: params.commandId,
          status: 'accepted',
          turnId: params.commandId,
          startedNewTurn: true,
          disposition: 'started',
        };
      default:
        return undefined;
    }
  };
  const write = host.stdin.write;
  host.stdin.write = (chunk: string) => {
    const before = host.sent.length;
    const written = write(chunk);
    for (const frame of host.sent.slice(before)) {
      if (frame.id === undefined || !frame.method) continue;
      const result = answer(frame);
      if (result !== undefined)
        setImmediate(() =>
          host.writeFrame({ jsonrpc: '2.0', id: frame.id, result }),
        );
    }
    return written;
  };
  return host;
}

const sent = (host: FakeMuseServeHost, method: string) =>
  host.sent.filter((frame) => frame.method === method);
const mcpServersOf = (frame: SentFrame | undefined) =>
  (frame?.params?.config as { mcpServers?: Record<string, any> } | undefined)
    ?.mcpServers;
const firstTurnText = (host: FakeMuseServeHost) =>
  (sent(host, 'turn/start')[0]?.params?.input as Array<{ text?: string }>)?.[0]
    ?.text;

interface Rig {
  adapter: MuseAdapter;
  hosts: FakeMuseServeHost[];
  world: StationDefaultToolsWorld;
  mint: ReturnType<
    typeof vi.fn<
      NonNullable<StationDefaultToolsMcpOptions['mintStationControlMcpAuth']>
    >
  >;
  revoke: ReturnType<typeof vi.fn<(threadId: string) => void>>;
}

const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) {
    await rig.world.close();
    await rig.adapter.stopAll();
  }
  __resetStationControlMcpTokensForTests();
});

function rig(
  options: {
    /** Per host, in spawn order; the last entry repeats. */
    sessionMcp?: boolean[];
    serve?: boolean;
    initialize?: Record<string, unknown>;
    schemaCommandRunner?: MuseSchemaCommandRunner;
    mint?: StationDefaultToolsMcpOptions['mintStationControlMcpAuth'];
    spec?: Parameters<typeof stationDefaultToolsWorld>[2];
    composition?: Parameters<typeof stationDefaultToolsWorld>[3];
  } = {},
): Rig {
  const hosts: FakeMuseServeHost[] = [];
  const grants = options.sessionMcp ?? [true];
  const mint = vi.fn(
    options.mint ?? realStationToolsMint.mintStationControlMcpAuth,
  );
  const revoke = vi.fn(realStationToolsMint.revokeStationControlMcpAuth);
  const adapter = new MuseAdapter({
    ...(options.serve === false
      ? {}
      : {
          serve: {
            spawnHost: () => {
              const host = scriptedHost({
                sessionMcp: grants[Math.min(hosts.length, grants.length - 1)]!,
                pid: 6200 + hosts.length,
                ...(options.initialize
                  ? { initialize: options.initialize }
                  : {}),
              });
              hosts.push(host);
              return { process: host };
            },
            terminateHost: async (spawned) =>
              (spawned.process as FakeMuseServeHost).exit(0),
            handshakeTimeoutMs: 2_000,
            requestTimeoutMs: 2_000,
            interruptSettleMs: 300,
            ...(options.schemaCommandRunner
              ? { schemaCommandRunner: options.schemaCommandRunner }
              : {}),
          },
        }),
    findBinary: () => '/fake/bin/muse',
    processFactory: () => {
      throw new Error('no test here runs a muse exec turn');
    },
    mintStationControlMcpAuth: mint,
    revokeStationControlMcpAuth: revoke,
    logger: { warn: () => {}, info: () => {} },
  });
  const world = stationDefaultToolsWorld(
    adapter,
    makeTempDir('muse-station-default-tools-'),
    options.spec,
    options.composition,
  );
  const created = { adapter, hosts, world, mint, revoke };
  rigs.push(created);
  return created;
}

const mcpStatus = (r: Rig, threadId: string) =>
  r.world
    .events(threadId)
    .filter((event) => event.method === 'engine-mcp.status')
    .flatMap((event) => event.servers)
    .filter((server) => server.name === 'station-control');

describe('a Muse host that grants session MCP servers', () => {
  test('gets the eleven tools as one HTTP server whose credential serves exactly that list, and the first turn says so', async () => {
    const r = rig();
    await r.world.startPersonChat('muse-capable');
    const [host] = r.hosts;
    // Asked for at the handshake, then attached at session creation.
    expect(sent(host!, 'initialize')[0]?.params?.capabilities).toMatchObject({
      requestedCapabilities: ['sessionMcp'],
    });
    const servers = mcpServersOf(sent(host!, 'session/start')[0]);
    expect(Object.keys(servers ?? {})).toEqual(['station-control']);
    const server = servers!['station-control'];
    expect(server).toMatchObject({
      transport: 'streamableHttp',
      mode: 'optional',
      url: STATION_CONTROL_URL,
    });
    expect(Object.keys(server.headers)).toEqual(['Authorization']);
    // Bounded where it is enforced: the credential itself serves the set.
    expect(r.mint).toHaveBeenCalledWith('muse-capable', DEFAULT_TOOLS);
    expect(toolsServedBy(server.headers.Authorization)).toEqual(DEFAULT_TOOLS);
    expect(r.revoke).not.toHaveBeenCalled();
    expect(r.world.toolServersReceipt('muse-capable')).toMatchObject({
      requested: ['station-control'],
      delivered: ['station-control'],
      undelivered: [],
    });
    expect(mcpStatus(r, 'muse-capable')).toEqual([
      { name: 'station-control', state: 'configured', scope: 'session' },
    ]);

    await r.world.sendTurn('muse-capable', 'Hello');
    await vi.waitFor(() => expect(firstTurnText(host!)).toBeDefined());
    const text = firstTurnText(host!)!;
    expect(text).toContain(STATION_INSTRUCTIONS_OPEN);
    expect(text).toContain('`delegate_task`');
    expect(text.endsWith('Hello')).toBe(true);
  });

  test('a stopped session leaves no live credential', async () => {
    const r = rig();
    await r.world.startPersonChat('muse-stop');
    const authorization = mcpServersOf(sent(r.hosts[0]!, 'session/start')[0])![
      'station-control'
    ].headers.Authorization;
    expect(toolsServedBy(authorization)).toEqual(DEFAULT_TOOLS);
    await r.adapter.stopSession('muse-stop');
    expect(toolsServedBy(authorization)).toBeUndefined();
  });

  test('a restarted host that still grants it is handed the same server again', async () => {
    const r = rig();
    await r.world.startPersonChat('muse-rehost');
    const first = mcpServersOf(sent(r.hosts[0]!, 'session/start')[0]);
    r.hosts[0]!.exit(1);
    await r.world.sendTurn('muse-rehost', 'Hello');
    await vi.waitFor(() => expect(r.hosts).toHaveLength(2));
    await vi.waitFor(() =>
      expect(sent(r.hosts[1]!, 'session/resume')).toHaveLength(1),
    );
    expect(mcpServersOf(sent(r.hosts[1]!, 'session/resume')[0])).toEqual(first);
    expect(r.mint).toHaveBeenCalledTimes(1);
    expect(r.revoke).not.toHaveBeenCalled();
  });

  test('a restarted host that no longer grants it gets no server, and the credential is revoked', async () => {
    const r = rig({ sessionMcp: [true, false] });
    await r.world.startPersonChat('muse-lost');
    const authorization = mcpServersOf(sent(r.hosts[0]!, 'session/start')[0])![
      'station-control'
    ].headers.Authorization;
    r.hosts[0]!.exit(1);
    await r.world.sendTurn('muse-lost', 'Hello');
    await vi.waitFor(() =>
      expect(sent(r.hosts[1]!, 'session/resume')).toHaveLength(1),
    );
    expect(
      sent(r.hosts[1]!, 'session/resume')[0]?.params?.config,
    ).toBeUndefined();
    expect(toolsServedBy(authorization)).toBeUndefined();
    expect(mcpStatus(r, 'muse-lost').at(-1)).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('Update Muse Code'),
    });
  });
});

describe('a Muse that cannot take the server gets no tools and no instructions', () => {
  test('a host that does not grant sessionMcp: nothing is minted or sent, and the status asks for a newer Muse', async () => {
    const r = rig({ sessionMcp: [false] });
    await r.world.startPersonChat('muse-old');
    const [host] = r.hosts;
    // The session still runs on serve; it just carries no server.
    expect(sent(host!, 'session/start')).toHaveLength(1);
    expect(sent(host!, 'session/start')[0]?.params?.config).toBeUndefined();
    expect(r.mint).not.toHaveBeenCalled();
    expect(r.world.toolServersReceipt('muse-old')?.delivered).toEqual([]);
    expect(r.world.undelivered('muse-old')).toEqual([
      expect.objectContaining({
        capability: 'toolServers',
        id: 'station-control',
        reason: 'engine-capability-absent',
      }),
    ]);
    expect(mcpStatus(r, 'muse-old')).toEqual([
      {
        name: 'station-control',
        state: 'failed',
        scope: 'session',
        error: expect.stringContaining('Update Muse Code'),
      },
    ]);

    await r.world.sendTurn('muse-old', 'Hello');
    await vi.waitFor(() => expect(firstTurnText(host!)).toBeDefined());
    expect(firstTurnText(host!)).not.toContain(STATION_INSTRUCTIONS_OPEN);
    expect(firstTurnText(host!)).not.toContain('delegate_task');
  });

  test("the members Station sends are the ones Muse's stable schema export declares, and a schema missing one is named", () => {
    const schema = stableSchema();
    expect(museServeSchemaSessionMcpGaps(schema)).toEqual([]);
    expect(
      Object.keys(MUSE_SERVE_SESSION_MCP_SURFACE.defs).every(
        (name) => name in schema.$defs,
      ),
    ).toBe(true);
    const without = stableSchema();
    delete without.$defs.SessionConfig.properties.mcpServers;
    expect(museServeSchemaSessionMcpGaps(without)).toEqual([
      'SessionConfig.mcpServers',
    ]);
    const noHeaders = stableSchema();
    for (const arm of noHeaders.$defs.SessionMcpServerConfig.oneOf)
      delete arm.properties.headers;
    expect(museServeSchemaSessionMcpGaps(noHeaders)).toEqual([
      'SessionMcpServerConfig.headers',
    ]);
    const noGrant = stableSchema();
    noGrant.$defs.CapabilityName.enum = ['userShell'];
    expect(museServeSchemaSessionMcpGaps(noGrant)).toEqual([
      'CapabilityName member sessionMcp',
    ]);
  });

  test('a host on an unverified schema is sent the server only when its own schema export declares the members', async () => {
    const declared = rig({
      initialize: UNVERIFIED,
      schemaCommandRunner: schemaMuse(stableSchema()),
    });
    await declared.world.startPersonChat('muse-compatible');
    expect(
      Object.keys(
        mcpServersOf(sent(declared.hosts[0]!, 'session/start')[0]) ?? {},
      ),
    ).toEqual(['station-control']);

    const lacking = stableSchema();
    delete lacking.$defs.SessionConfig.properties.mcpServers;
    const r = rig({
      initialize: UNVERIFIED,
      schemaCommandRunner: schemaMuse(lacking),
    });
    await r.world.startPersonChat('muse-undeclared');
    // The host granted the capability and the session runs on serve.
    expect(sent(r.hosts[0]!, 'session/start')).toHaveLength(1);
    expect(
      sent(r.hosts[0]!, 'session/start')[0]?.params?.config,
    ).toBeUndefined();
    expect(r.mint).not.toHaveBeenCalled();
    expect(r.world.undelivered('muse-undeclared')).toEqual([
      expect.objectContaining({ reason: 'engine-capability-absent' }),
    ]);
  });

  test('a muse exec session: nothing is minted, and the receipt says the engine could not take it', async () => {
    const r = rig({ serve: false });
    await r.world.startPersonChat('muse-exec');
    expect(r.hosts).toEqual([]);
    expect(r.mint).not.toHaveBeenCalled();
    expect(r.world.toolServersReceipt('muse-exec')?.delivered).toEqual([]);
    expect(r.world.undelivered('muse-exec')).toEqual([
      expect.objectContaining({
        id: 'station-control',
        reason: 'engine-capability-absent',
        detail: expect.stringContaining('muse exec'),
      }),
    ]);
    expect(mcpStatus(r, 'muse-exec')).toEqual([
      expect.objectContaining({ state: 'failed', scope: 'session' }),
    ]);
  });

  test('a serve host that cannot be used falls back to exec with nothing minted', async () => {
    // No schema export runner: an unverified fingerprint is refused.
    const r = rig({ initialize: UNVERIFIED });
    await r.world.startPersonChat('muse-fallback');
    expect(sent(r.hosts[0]!, 'session/start')).toEqual([]);
    expect(r.mint).not.toHaveBeenCalled();
    expect(r.world.undelivered('muse-fallback')).toEqual([
      expect.objectContaining({ reason: 'engine-capability-absent' }),
    ]);
  });
});

describe('a credential that is not held to the list is never delivered', () => {
  test.each([
    ['says nothing about the list', {}],
    [
      'is held to a wider list',
      { allowedTools: [...DEFAULT_TOOLS, 'create_agent'] },
    ],
    ['is held to a narrower list', { allowedTools: DEFAULT_TOOLS.slice(1) }],
  ])(
    'a mint that %s: no server, revoked, no instructions',
    async (_label, extra) => {
      const r = rig({
        mint: () => ({
          url: STATION_CONTROL_URL,
          token: 'tok-whole-server',
          ...extra,
        }),
      });
      await r.world.startPersonChat('muse-mismatch');
      const [host] = r.hosts;
      expect(sent(host!, 'session/start')[0]?.params?.config).toBeUndefined();
      expect(JSON.stringify(host!.sent)).not.toContain('tok-whole-server');
      expect(r.revoke).toHaveBeenCalledWith('muse-mismatch');
      expect(r.world.undelivered('muse-mismatch')).toEqual([
        expect.objectContaining({
          id: 'station-control',
          reason: 'delivery-failed',
        }),
      ]);
      await r.world.sendTurn('muse-mismatch', 'Hello');
      await vi.waitFor(() => expect(firstTurnText(host!)).toBeDefined());
      expect(firstTurnText(host!)).not.toContain(STATION_INSTRUCTIONS_OPEN);
    },
  );
});

describe('sessions that never get the default tools get none on Muse either', () => {
  const control = (extra: Record<string, unknown> = {}) => ({
    id: 'station-control',
    transport: 'stdio' as const,
    command: 'node',
    args: [builtinStationControlServerPath()],
    ...extra,
  });
  const direct = async (
    threadId: string,
    input: Partial<ProviderSessionStartInput>,
  ) => {
    const r = rig();
    const events: any[] = [];
    void (async () => {
      for await (const event of r.adapter.streamEvents()) events.push(event);
    })();
    await r.adapter.startSession({ provider: 'muse', threadId, ...input });
    await vi.waitFor(() =>
      expect(events.some((e) => e.method === 'session.configured')).toBe(true),
    );
    const configured = events.find((e) => e.method === 'session.configured');
    return {
      r,
      start: sent(r.hosts[0]!, 'session/start')[0],
      receipt: configured.metadata.capabilityDelivery?.toolServers,
    };
  };
  const defaults = control({
    stationDefault: true as const,
    allowedTools: DEFAULT_TOOLS,
  });

  test('a delegated child that reached the adapter carrying the set is refused there', async () => {
    const { r, start, receipt } = await direct('muse-child', {
      agent: { slug: 'a', toolServers: [defaults] },
      metadata: { delegation: { parentSessionId: 'p', depth: 1 } },
    });
    expect(start?.params?.config).toBeUndefined();
    expect(r.mint).not.toHaveBeenCalled();
    expect(receipt.undelivered).toEqual([
      expect.objectContaining({ id: 'station-control' }),
    ]);
  });

  test("a hosted tenant's session that reached the adapter carrying the set is refused there", async () => {
    const { r, start } = await direct('muse-tenant', {
      agent: { slug: 'a', toolServers: [defaults] },
      tenantExecutionContext: { tenantId: 't', source: 'request' } as never,
    });
    expect(start?.params?.config).toBeUndefined();
    expect(r.mint).not.toHaveBeenCalled();
  });

  test("a coordinator's or the Station Agent's whole server, and an Agent's own, are never delivered", async () => {
    const { r, start, receipt } = await direct('muse-whole', {
      agent: {
        slug: 'a',
        toolServers: [
          control({
            coordinatorDerived: true as const,
            coordinatorGeneration: 1,
          }),
          { id: 'reports', transport: 'stdio', command: 'reports-mcp' },
        ],
      },
    });
    expect(start?.params?.config).toBeUndefined();
    // No host is even asked for the capability.
    expect(sent(r.hosts[0]!, 'initialize')[0]?.params?.capabilities).toEqual({
      experimentalApi: false,
    });
    expect(r.mint).not.toHaveBeenCalled();
    expect(receipt).toMatchObject({
      requested: ['station-control', 'reports'],
      delivered: [],
    });
    expect(receipt.undelivered.map((entry: any) => entry.reason)).toEqual([
      'engine-unsupported',
      'engine-unsupported',
    ]);
  });

  // Second review, finding 7: once Muse had a tool server cell, the resolver
  // resolved each of an Agent's servers for it, and one whose review was
  // stale refused the whole start. Muse takes none of an Agent's servers, so
  // such a server is left undelivered and the chat starts, as it did before.
  test.each([
    ['off', false],
    ['on', true],
  ] as const)(
    'with the switch %s, an Agent whose own tool server changed since its review still starts on Muse, without that server',
    async (_label, enabled) => {
      const r = rig({
        spec: STALE_REVIEWED_AGENT.spec,
        composition: {
          enabled,
          toolServerInstanceId: STALE_REVIEWED_AGENT.staleReview,
        },
      });
      // The start itself is the assertion: a refused start throws here.
      await r.world.startPersonChat('muse-stale-review');
      const [host] = r.hosts;
      const servers = mcpServersOf(sent(host!, 'session/start')[0]);
      expect(r.world.undelivered('muse-stale-review')).toEqual([
        {
          capability: 'toolServers',
          id: 'reports',
          reason: 'engine-unsupported',
        },
      ]);
      if (enabled) {
        // The bounded default set is still delivered, alone.
        expect(Object.keys(servers ?? {})).toEqual(['station-control']);
        expect(
          toolsServedBy(servers!['station-control'].headers.Authorization),
        ).toEqual(DEFAULT_TOOLS);
      } else {
        // Exactly what it was: no server sent, nothing minted, no capability
        // asked of the host.
        expect(servers).toBeUndefined();
        expect(r.mint).not.toHaveBeenCalled();
        expect(sent(host!, 'initialize')[0]?.params?.capabilities).toEqual({
          experimentalApi: false,
        });
      }
    },
  );

  test('an execution override that names a tool server is refused before anything starts', async () => {
    const r = rig();
    await expect(
      r.adapter.startSession({
        provider: 'muse',
        threadId: 'muse-override',
        agent: {
          slug: 'a',
          toolServers: [{ id: 'reports', transport: 'stdio', command: 'x' }],
        },
        metadata: { executionAgentId: 'other' },
      }),
    ).rejects.toThrow(/Execution override cannot deliver/);
    expect(r.hosts).toEqual([]);
  });

  test('a start with no tool server is exactly what it was: no capability asked for, no receipt', async () => {
    const { r, start, receipt } = await direct('muse-plain', {});
    expect(sent(r.hosts[0]!, 'initialize')[0]?.params?.capabilities).toEqual({
      experimentalApi: false,
    });
    expect(start?.params?.config).toBeUndefined();
    expect(receipt).toBeUndefined();
  });
});
