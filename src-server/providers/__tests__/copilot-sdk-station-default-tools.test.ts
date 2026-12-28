/**
 * #6067: a chat's default Station tools on the GitHub Copilot SDK engine. The
 * real `CopilotSdkAdapter` runs on the SDK fake (`copilot-sdk-fakes.ts`),
 * whose `session.mcp.listConfigured` answers as a runtime that took the
 * session's `mcpServers` does, or as one that did not. Orchestration, the
 * Agent resolver and the credential mint are the real ones. Nothing here
 * spawns a process.
 */
import type { SessionConfig } from '@github/copilot-sdk';
import type { ProviderSessionStartInput } from '@kontourai/station-contracts/provider';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { testUsesOwnerIds } from '../../__test-utils__/station-owner.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { builtinStationControlServerPath } from '../../runtime/bootstrap/station-control-runtime-env.js';
import { __resetStationControlMcpTokensForTests } from '../../runtime/mcp/station-control-mcp-token.js';
import { CopilotSdkAdapter } from '../adapters/copilot-sdk-adapter.js';
import type { StationDefaultToolsMcpOptions } from '../adapters/station-default-tools-mcp.js';
import {
  FakeCopilotClient,
  type FakeCopilotSession,
} from './copilot-sdk-fakes.js';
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

const makeTempDir = trackTempDirs();
// The chats these tests start are the Station owner's own.
testUsesOwnerIds(PERSON_CHAT_OWNER);

interface Rig {
  adapter: CopilotSdkAdapter;
  client: FakeCopilotClient;
  world: StationDefaultToolsWorld;
  mint: ReturnType<
    typeof vi.fn<
      NonNullable<StationDefaultToolsMcpOptions['mintStationControlMcpAuth']>
    >
  >;
  revoke: ReturnType<typeof vi.fn<(threadId: string) => void>>;
  cwd: string;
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
    /** Shapes the runtime's session before the adapter sees it. */
    prepare?: (session: FakeCopilotSession) => void;
    mint?: StationDefaultToolsMcpOptions['mintStationControlMcpAuth'];
    stationToolsConfirmMs?: number;
    spec?: Parameters<typeof stationDefaultToolsWorld>[2];
    composition?: Parameters<typeof stationDefaultToolsWorld>[3];
  } = {},
): Rig {
  const cwd = makeTempDir('copilot-station-default-tools-');
  const client = new FakeCopilotClient();
  if (options.prepare) client.prepare = options.prepare;
  const mint = vi.fn(
    options.mint ?? realStationToolsMint.mintStationControlMcpAuth,
  );
  const revoke = vi.fn(realStationToolsMint.revokeStationControlMcpAuth);
  const adapter = new CopilotSdkAdapter({
    preview: { select: (branches) => branches.enabled() },
    clientFactory: async () => client,
    resolveCliPath: () => '/opt/copilot/bin/copilot',
    env: { COPILOT_HOME: `${cwd}/.copilot-home`, PATH: '/usr/bin' },
    mintStationControlMcpAuth: mint,
    revokeStationControlMcpAuth: revoke,
    ...(options.stationToolsConfirmMs !== undefined
      ? { stationToolsConfirmMs: options.stationToolsConfirmMs }
      : {}),
  });
  const world = stationDefaultToolsWorld(
    adapter,
    cwd,
    options.spec,
    options.composition,
  );
  const created = { adapter, client, world, mint, revoke, cwd };
  rigs.push(created);
  return created;
}

const session = (r: Rig) => r.client.created.at(-1)!;
const mcpServersOf = (r: Rig) =>
  (session(r).config as SessionConfig).mcpServers as
    | Record<string, any>
    | undefined;
const mcpNotes = (r: Rig, threadId: string) =>
  r.world
    .events(threadId)
    .filter((event) => event.method === 'engine-mcp.status')
    .flatMap((event) => event.servers)
    .filter((server) => server.name === 'station-control');

describe('a Copilot runtime that takes the session MCP server', () => {
  test('gets the eleven tools as one HTTP server whose credential serves exactly that list, and the first turn says so', async () => {
    const r = rig();
    await r.world.startPersonChat('copilot-capable');
    const servers = mcpServersOf(r);
    expect(Object.keys(servers ?? {})).toEqual(['station-control']);
    const server = servers!['station-control'];
    expect(server).toMatchObject({ type: 'http', url: STATION_CONTROL_URL });
    expect(Object.keys(server.headers)).toEqual(['Authorization']);
    // Bounded where it is enforced: the credential itself serves the set.
    expect(r.mint).toHaveBeenCalledWith('copilot-capable', DEFAULT_TOOLS);
    expect(toolsServedBy(server.headers.Authorization)).toEqual(DEFAULT_TOOLS);
    expect(r.revoke).not.toHaveBeenCalled();
    expect(r.world.toolServersReceipt('copilot-capable')).toMatchObject({
      requested: ['station-control'],
      delivered: ['station-control'],
      undelivered: [],
    });
    expect(mcpNotes(r, 'copilot-capable')).toEqual([]);

    await r.world.sendTurn('copilot-capable', 'Hello');
    const prompt = session(r).sends[0]?.prompt ?? '';
    expect(prompt).toContain(STATION_INSTRUCTIONS_OPEN);
    expect(prompt).toContain('`delegate_task`');
    expect(prompt.endsWith('Hello')).toBe(true);
  });

  test('a stopped session, and one whose runtime died, leave no live credential', async () => {
    const stopped = rig();
    await stopped.world.startPersonChat('copilot-stop');
    const first =
      mcpServersOf(stopped)!['station-control'].headers.Authorization;
    expect(toolsServedBy(first)).toEqual(DEFAULT_TOOLS);
    await stopped.adapter.stopSession('copilot-stop');
    expect(toolsServedBy(first)).toBeUndefined();

    const lost = rig();
    await lost.world.startPersonChat('copilot-lost');
    const second = mcpServersOf(lost)!['station-control'].headers.Authorization;
    lost.client.loseConnection();
    expect(toolsServedBy(second)).toBeUndefined();
  });
});

describe('a Copilot runtime that cannot be shown to hold the server gets no tools and no instructions', () => {
  test.each([
    [
      'does not serve the configured-server listing (an older Copilot CLI)',
      (s: FakeCopilotSession) => {
        s.configuredMcpServers = new Error('Method not found');
      },
    ],
    [
      'lists no such server',
      (s: FakeCopilotSession) => {
        s.configuredMcpServers = [{ name: 'github', enabled: true }];
      },
    ],
    [
      'lists the server as disabled by policy',
      (s: FakeCopilotSession) => {
        s.configuredMcpServers = [{ name: 'station-control', enabled: false }];
      },
    ],
  ])('a runtime that %s', async (_label, prepare) => {
    const r = rig({ prepare });
    await r.world.startPersonChat('copilot-old');
    // The credential that went out with the session no longer serves anything.
    const authorization =
      mcpServersOf(r)!['station-control'].headers.Authorization;
    expect(toolsServedBy(authorization)).toBeUndefined();
    expect(r.revoke).toHaveBeenCalledWith('copilot-old');
    expect(r.world.toolServersReceipt('copilot-old')?.delivered).toEqual([]);
    expect(r.world.undelivered('copilot-old')).toEqual([
      expect.objectContaining({
        capability: 'toolServers',
        id: 'station-control',
        reason: 'engine-capability-absent',
      }),
    ]);
    expect(mcpNotes(r, 'copilot-old')).toEqual([
      {
        name: 'station-control',
        state: 'failed',
        scope: 'session',
        error: expect.stringContaining('Update the GitHub Copilot CLI'),
      },
    ]);

    await r.world.sendTurn('copilot-old', 'Hello');
    expect(session(r).sends[0]?.prompt).toBe('Hello');
  });

  test('a runtime that never answers the listing is not a yes', async () => {
    const r = rig({
      stationToolsConfirmMs: 20,
      prepare: (s) => {
        s.listConfiguredMcpServers = () => new Promise(() => {});
      },
    });
    await r.world.startPersonChat('copilot-hung');
    expect(r.revoke).toHaveBeenCalledWith('copilot-hung');
    expect(r.world.undelivered('copilot-hung')).toEqual([
      expect.objectContaining({ reason: 'engine-capability-absent' }),
    ]);
  });

  test("the note survives the runtime's own complete MCP report, which does not know the server", async () => {
    const r = rig({
      prepare: (s) => {
        s.configuredMcpServers = new Error('Method not found');
      },
    });
    await r.world.startPersonChat('copilot-note');
    session(r).emit({
      type: 'session.mcp_servers_loaded',
      id: session(r).nextEventId(),
      parentId: null,
      timestamp: '2026-12-18T12:00:00.000Z',
      ephemeral: true,
      data: { servers: [{ name: 'github', status: 'connected' }] },
    } as never);
    await vi.waitFor(() =>
      expect(
        r.world
          .events('copilot-note')
          .filter((event) => event.method === 'engine-mcp.status'),
      ).toHaveLength(2),
    );
    const report = r.world
      .events('copilot-note')
      .filter((event) => event.method === 'engine-mcp.status')
      .at(-1)!;
    expect(report.complete).toBe(true);
    expect(report.servers.map((server) => server.name)).toEqual([
      'station-control',
      'github',
    ]);
    expect(report.servers[0]).toMatchObject({ state: 'failed' });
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
      await r.world.startPersonChat('copilot-mismatch');
      expect(mcpServersOf(r)).toBeUndefined();
      expect(JSON.stringify(session(r).config)).not.toContain(
        'tok-whole-server',
      );
      expect(r.revoke).toHaveBeenCalledWith('copilot-mismatch');
      expect(r.world.undelivered('copilot-mismatch')).toEqual([
        expect.objectContaining({
          id: 'station-control',
          reason: 'delivery-failed',
        }),
      ]);
      await r.world.sendTurn('copilot-mismatch', 'Hello');
      expect(session(r).sends[0]?.prompt).toBe('Hello');
    },
  );
});

describe('sessions that never get the default tools get none on the Copilot SDK either', () => {
  const control = (extra: Record<string, unknown> = {}) => ({
    id: 'station-control',
    transport: 'stdio' as const,
    command: 'node',
    args: [builtinStationControlServerPath()],
    ...extra,
  });
  const defaults = control({
    stationDefault: true as const,
    allowedTools: DEFAULT_TOOLS,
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
    await r.adapter.startSession({
      provider: 'copilot-sdk',
      threadId,
      cwd: r.cwd,
      ...input,
    });
    await vi.waitFor(() =>
      expect(events.some((e) => e.method === 'session.configured')).toBe(true),
    );
    const configured = events.find((e) => e.method === 'session.configured');
    return {
      r,
      receipt: configured.metadata.capabilityDelivery?.toolServers,
    };
  };

  test('a delegated child that reached the adapter carrying the set is refused there', async () => {
    const { r, receipt } = await direct('copilot-child', {
      agent: { slug: 'a', toolServers: [defaults] },
      metadata: { delegation: { parentSessionId: 'p', depth: 1 } },
    });
    expect(mcpServersOf(r)).toBeUndefined();
    expect(r.mint).not.toHaveBeenCalled();
    expect(receipt.undelivered).toEqual([
      expect.objectContaining({ id: 'station-control' }),
    ]);
  });

  test("a hosted tenant's session that reached the adapter carrying the set is refused there", async () => {
    const { r } = await direct('copilot-tenant', {
      agent: { slug: 'a', toolServers: [defaults] },
      tenantExecutionContext: { tenantId: 't', source: 'request' } as never,
    });
    expect(mcpServersOf(r)).toBeUndefined();
    expect(r.mint).not.toHaveBeenCalled();
  });

  test("a coordinator's or the Station Agent's whole server, and an Agent's own, are never delivered", async () => {
    const { r, receipt } = await direct('copilot-whole', {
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
    expect(mcpServersOf(r)).toBeUndefined();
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

  // Second review, finding 7: as on Muse. The Copilot SDK takes none of an
  // Agent's own servers, so one whose review is stale is left undelivered
  // and the chat starts, as it did before this engine had a tool server cell.
  test.each([
    ['off', false],
    ['on', true],
  ] as const)(
    'with the switch %s, an Agent whose own tool server changed since its review still starts on the Copilot SDK, without that server',
    async (_label, enabled) => {
      const r = rig({
        spec: STALE_REVIEWED_AGENT.spec,
        composition: {
          enabled,
          toolServerInstanceId: STALE_REVIEWED_AGENT.staleReview,
        },
      });
      // The start itself is the assertion: a refused start throws here.
      await r.world.startPersonChat('copilot-stale-review');
      if (enabled) {
        expect(Object.keys(mcpServersOf(r) ?? {})).toEqual(['station-control']);
        expect(
          toolsServedBy(
            mcpServersOf(r)!['station-control'].headers.Authorization,
          ),
        ).toEqual(DEFAULT_TOOLS);
        // The Agent's own server is receipted as one this engine cannot take.
        expect(r.world.undelivered('copilot-stale-review')).toEqual([
          {
            capability: 'toolServers',
            id: 'reports',
            reason: 'engine-unsupported',
          },
        ]);
      } else {
        // Exactly what it was: no server, nothing minted, and the adapter's
        // start carries no tool server receipt (it named no server).
        expect(mcpServersOf(r)).toBeUndefined();
        expect(r.mint).not.toHaveBeenCalled();
        expect(
          r.world.toolServersReceipt('copilot-stale-review'),
        ).toBeUndefined();
      }
    },
  );

  test('an execution override that names a tool server is refused before a runtime is launched', async () => {
    const r = rig();
    await expect(
      r.adapter.startSession({
        provider: 'copilot-sdk',
        threadId: 'copilot-override',
        cwd: r.cwd,
        agent: {
          slug: 'a',
          toolServers: [{ id: 'reports', transport: 'stdio', command: 'x' }],
        },
        metadata: { executionAgentId: 'other' },
      }),
    ).rejects.toThrow(/Execution override cannot deliver/);
    expect(r.client.created).toEqual([]);
  });

  test('a start with no tool server is exactly what it was: no server, no receipt', async () => {
    const { r, receipt } = await direct('copilot-plain', {});
    expect(mcpServersOf(r)).toBeUndefined();
    expect(receipt).toBeUndefined();
    expect(r.mint).not.toHaveBeenCalled();
  });
});
