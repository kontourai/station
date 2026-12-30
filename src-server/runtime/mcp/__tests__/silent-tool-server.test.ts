/**
 * A tool server may answer at once, late, or never. Whichever it is, building
 * Agents waits once and briefly, tools that arrive late are added, and a
 * server that already answered keeps its connection. The servers here are real
 * ones, reached through the real loader, SDK and connection custody.
 */
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import {
  type MCPConnection,
  MCPLocalConnectionCustody,
} from '@kontourai/station-shared/mcp';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { toolServerFixtures } from '../../../__test-utils__/tool-server-fixture.js';
import { createMCPToolProvenanceGeneration } from '../../../services/orchestration/mcp-tool-provenance.js';
import {
  extendGeneration,
  isSameGeneration,
  LateToolServers,
} from '../late-tool-servers.js';
import { beginToolServerConnections, loadAgentTools } from '../mcp-manager.js';
import { closeWhenIdle } from '../tool-calls-under-way.js';
import {
  type ToolServerConnectionStatus,
  type ToolServerLimits,
  toolServerConnectionsFor,
} from '../tool-server-connections.js';

const WAIT = 300;
const EVENTUALLY = { timeout: 10_000, interval: 20 };
const makeTempDir = trackTempDirs();
const toolServer = toolServerFixtures();
const stations: Array<{ stop(): Promise<unknown> }> = [];

afterEach(async () => {
  for (const station of stations.splice(0)) await station.stop();
});

const at = (id: string, endpoint: string): ToolDef =>
  ({ id, kind: 'mcp', transport: 'streamable-http', endpoint }) as ToolDef;

/** The part of a runtime that builds Agents from their tool servers. */
function station(
  definitions: ToolDef[],
  agents: Record<string, string[]>,
  limits: Partial<ToolServerLimits> = {},
) {
  const saved = new Map(definitions.map((def) => [def.id, def]));
  const home = makeTempDir('station-silent-tools-');
  const configLoader = {
    getProjectHomeDir: () => home,
    loadIntegration: async (id: string) => {
      const def = saved.get(id);
      if (!def) throw new Error(`No integration '${id}'`);
      return { ...def };
    },
    hasIntegration: async (id: string) => saved.has(id),
  } as any;
  const custody = new MCPLocalConnectionCustody();
  const connections = toolServerConnectionsFor(custody, {
    waitMs: WAIT,
    attemptMs: 5_000,
    checkMs: 200,
    busyMs: 10_000,
    firstAnswerMs: 5_000,
    retryDelaysMs: [50],
    ...limits,
  });
  const logger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
  };
  const statuses = new Map<string, ToolServerConnectionStatus>();
  const published = new Map<string, MCPConnection>();
  const names = new Map();
  const tools = new Map<string, any[]>();
  const rebuilt: string[] = [];
  const spec = (slug: string) =>
    ({ name: slug, prompt: '', tools: { mcpServers: agents[slug] } }) as
      | AgentSpec
      | any;
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = turn.then(work, work);
    turn = next.catch(() => undefined);
    return next;
  };
  const build = async (slug: string, connected: Map<string, MCPConnection>) =>
    (await loadAgentTools(
      slug,
      spec(slug),
      configLoader,
      connected,
      statuses,
      new Map(),
      names,
      new Map(),
      logger,
      3141,
      generation,
      undefined,
      custody,
    )) as any[];
  let generation = createMCPToolProvenanceGeneration();
  const late = new LateToolServers({
    custody,
    agentServers: () =>
      [...tools.keys()].map((slug) => [slug, agents[slug]!] as const),
    agentTools: (slug) => tools.get(slug) ?? [],
    statuses: () => statuses,
    isPublished: (connection) =>
      [...published.values()].includes(connection as MCPConnection),
    ready: () => true,
    serialize: (operation) => inTurn(operation),
    rebuild: async (slug) => {
      rebuilt.push(slug);
      const next = await build(slug, published);
      extendGeneration(tools.get(slug), next);
      tools.set(slug, next);
    },
    changed: vi.fn(),
    logger: () => logger,
  });
  const subject = {
    agents,
    connections,
    custody,
    late,
    logger,
    published,
    rebuilt,
    saved,
    statuses,
    tools,
    toolsOf: (slug: string) =>
      (tools.get(slug) ?? []).map(({ name }) => String(name)).sort(),
    /** What starting Station and saving a setting both do. */
    load: () =>
      inTurn(async () => {
        const startedAt = performance.now();
        await beginToolServerConnections(
          Object.keys(agents).map((slug) => ({
            slug,
            tools: spec(slug).tools,
          })),
          {
            configLoader,
            serverPort: 3141,
            integrationSecretResolver: undefined,
            custody,
            logger,
          },
        );
        generation = createMCPToolProvenanceGeneration();
        names.clear();
        const connected = new Map<string, MCPConnection>();
        const next = new Map<string, any[]>();
        for (const slug of Object.keys(agents))
          next.set(slug, await build(slug, connected));
        const retired = [...published].filter(
          ([id, connection]) => connected.get(id) !== connection,
        );
        published.clear();
        for (const [id, connection] of connected) published.set(id, connection);
        tools.clear();
        for (const [slug, built] of next) tools.set(slug, built);
        for (const [, connection] of retired)
          await closeWhenIdle(connection, () => undefined);
        connections.retain(new Set(Object.values(agents).flat()));
        return performance.now() - startedAt;
      }),
    stop: () => {
      connections.stop();
      return custody.shutdown();
    },
  };
  stations.push(subject);
  return subject;
}

describe('a tool server that has not answered', () => {
  test('two silent servers used by different Agents hold a start up once, not once each', async () => {
    const one = await toolServer({ silent: true });
    const two = await toolServer({ silent: true });
    const healthy = await toolServer();
    const subject = station(
      [
        at('one', one.endpoint),
        at('two', two.endpoint),
        at('healthy', healthy.endpoint),
      ],
      { a: ['one', 'healthy'], b: ['two', 'healthy'], c: ['one', 'two'] },
    );

    expect(await subject.load()).toBeLessThan(WAIT * 2);

    expect(subject.toolsOf('a')).toEqual(['healthy_echo']);
    expect(subject.toolsOf('b')).toEqual(['healthy_echo']);
    expect(subject.toolsOf('c')).toEqual([]);
    // One connection for each server, whichever Agents use it.
    expect([one.starts(), two.starts()]).toEqual([1, 1]);
    expect(subject.statuses.get('one')).toEqual({
      connected: false,
      connecting: true,
    });
    expect(subject.statuses.get('healthy')).toEqual({ connected: true });
  });

  test('a slow but healthy server gives its tools to the Agents that went without, and to no other', async () => {
    const slow = await toolServer({ silent: true, tools: ['late'] });
    const healthy = await toolServer();
    const subject = station(
      [at('slow', slow.endpoint), at('healthy', healthy.endpoint)],
      { a: ['slow', 'healthy'], b: ['healthy'] },
    );
    await subject.load();
    const running = subject.tools.get('a')!;
    const healthyConnection = subject.published.get('healthy');

    slow.answer();
    await vi.waitFor(
      () => expect(subject.toolsOf('a')).toEqual(['healthy_echo', 'slow_late']),
      EVENTUALLY,
    );

    expect(subject.rebuilt).toEqual(['a']);
    expect(subject.statuses.get('slow')).toEqual({ connected: true });
    // A turn already running keeps the tools it started with.
    expect(isSameGeneration(subject.tools.get('a'), running)).toBe(true);
    expect(subject.published.get('healthy')).toBe(healthyConnection);
    await expect(running[0].execute({})).resolves.toBeDefined();
    await expect(
      subject.tools
        .get('a')!
        .find(({ name }) => name === 'slow_late')
        .execute({}),
    ).resolves.toBeDefined();
    expect([healthy.calls(), slow.calls()]).toEqual([1, 1]);
    // Any other rebuild does refuse that turn, as it always has.
    await subject.load();
    expect(isSameGeneration(subject.tools.get('a'), running)).toBe(false);
  });

  test('a message waits for tools on their way, and not for a server taken to be silent', async () => {
    const slow = await toolServer({ silent: true, tools: ['late'] });
    const subject = station(
      [at('slow', slow.endpoint)],
      { a: ['slow'] },
      { firstAnswerMs: 1_500 },
    );
    await subject.load();
    let sent = false;
    const message = subject.late.waitFor('a').then(() => {
      sent = true;
      return subject.toolsOf('a');
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sent).toBe(false);
    slow.answer();
    expect(await message).toEqual(['slow_late']);

    const silent = await toolServer({ silent: true });
    const other = station(
      [at('silent', silent.endpoint)],
      { a: ['silent'] },
      { firstAnswerMs: 1 },
    );
    await other.load();
    const startedAt = performance.now();
    await other.late.waitFor('a');
    expect(performance.now() - startedAt).toBeLessThan(WAIT);
  });

  test('a server that gives no answer in time is reported, tried again, and used when it recovers', async () => {
    const server = await toolServer({ silent: true });
    const subject = station(
      [at('server', server.endpoint)],
      { a: ['server'] },
      { attemptMs: 600 },
    );
    await subject.load();
    await vi.waitFor(
      () =>
        expect(subject.statuses.get('server')).toEqual({
          connected: false,
          error: expect.stringContaining('did not respond in time'),
        }),
      EVENTUALLY,
    );
    server.answer();
    await vi.waitFor(
      () => expect(subject.toolsOf('a')).toEqual(['server_echo']),
      EVENTUALLY,
    );
    expect(subject.statuses.get('server')).toEqual({ connected: true });
  });

  test('a server that refuses is reported at once and not tried again', async () => {
    const subject = station([at('refused', 'http://127.0.0.1:1/mcp')], {
      a: ['refused'],
    });
    expect(await subject.load()).toBeLessThan(WAIT);
    expect(subject.statuses.get('refused')).toEqual({
      connected: false,
      error: expect.stringContaining('could not be reached'),
    });
    const open = vi.spyOn(subject.custody, 'acquire');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(open).not.toHaveBeenCalled();
  });

  test('turning a silent server off ends the attempt for good', async () => {
    const server = await toolServer({ silent: true });
    const subject = station([at('server', server.endpoint)], { a: ['server'] });
    await subject.load();
    const startedAt = performance.now();
    await subject.custody.mutate('server', async () => {
      subject.saved.set('server', {
        ...subject.saved.get('server')!,
        enabled: false,
      });
    });
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    await subject.load();
    server.answer();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(subject.toolsOf('a')).toEqual([]);
    expect(subject.statuses.get('server')).toEqual({ connected: false });
    expect(server.starts()).toBe(1);
  });

  test('a command that ignores being told to stop holds up neither a start nor turning it off', async () => {
    const subject = station(
      [
        {
          id: 'stuck',
          kind: 'mcp',
          transport: 'stdio',
          command: process.execPath,
          args: [
            '-e',
            "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);",
          ],
        } as ToolDef,
      ],
      { a: ['stuck'] },
    );
    expect(await subject.load()).toBeLessThan(WAIT * 3);
    expect(subject.statuses.get('stuck')?.connecting).toBe(true);
    const startedAt = performance.now();
    await subject.custody.shutdown();
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  }, 20_000);

  test('Station stops while a server is still connecting', async () => {
    const server = await toolServer({ silent: true });
    const subject = station([at('server', server.endpoint)], { a: ['server'] });
    await subject.load();
    const startedAt = performance.now();
    await expect(subject.stop()).resolves.toMatchObject({ state: 'settled' });
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    server.answer();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(subject.rebuilt).toEqual([]);
  });

  test('nothing is reported or tried again once Station has begun to stop', async () => {
    const server = await toolServer({ silent: true });
    const subject = station(
      [at('server', server.endpoint)],
      { a: ['server'] },
      { attemptMs: 500 },
    );
    await subject.load();
    // Closing the connections comes much later in a real shutdown.
    subject.connections.stop();
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(subject.statuses.get('server')?.connecting).toBe(true);
    expect(server.starts()).toBe(1);
    await expect(subject.load()).resolves.toBeDefined();
    expect(server.starts()).toBe(1);
  });
});

describe('a tool server that has answered', () => {
  test('keeps its connection when a setting is saved, and offers the tools it has now', async () => {
    const server = await toolServer();
    const subject = station(
      [at('server', server.endpoint)],
      { a: ['server'] },
      { waitMs: 1_000 },
    );
    await subject.load();
    const connection = subject.published.get('server');
    const call = subject.tools.get('a')![0];
    server.setTools(['echo', 'added']);
    await new Promise((resolve) => setTimeout(resolve, 1_050));

    await subject.load();

    expect(server.starts()).toBe(1);
    expect(subject.published.get('server')).toBe(connection);
    expect(subject.toolsOf('a')).toEqual(['server_added', 'server_echo']);
    await expect(call.execute({})).resolves.toBeDefined();
  });

  test('is connected again when asked to, and used until then', async () => {
    const server = await toolServer();
    const subject = station([at('server', server.endpoint)], { a: ['server'] });
    await subject.load();
    const connection = subject.published.get('server');

    subject.connections.renew('server');
    await expect(subject.tools.get('a')![0].execute({})).resolves.toBeDefined();
    await subject.load();

    expect(server.starts()).toBe(2);
    expect(subject.published.get('server')).not.toBe(connection);
    expect(connection!.isUsable!()).toBe(false);
    expect(subject.toolsOf('a')).toEqual(['server_echo']);
  });

  test('is connected again once it stops answering', async () => {
    const server = await toolServer();
    const subject = station([at('server', server.endpoint)], { a: ['server'] });
    await subject.load();
    const connection = subject.published.get('server');
    server.silence();
    await new Promise((resolve) => setTimeout(resolve, WAIT + 20));

    expect(await subject.load()).toBeLessThan(WAIT * 4);
    expect(subject.statuses.get('server')?.connecting).toBe(true);
    expect(connection!.isUsable!()).toBe(false);

    server.answer();
    await vi.waitFor(
      () => expect(subject.toolsOf('a')).toEqual(['server_echo']),
      EVENTUALLY,
    );
    expect(subject.published.get('server')).not.toBe(connection);
  });
});

describe('a tool server that is running a tool', () => {
  /** One that does one thing at a time: during a call it answers nothing. */
  async function running(limits: Partial<ToolServerLimits> = {}) {
    const server = await toolServer();
    const subject = station(
      [at('server', server.endpoint)],
      { a: ['server'] },
      limits,
    );
    await subject.load();
    const connection = subject.published.get('server')!;
    server.silence();
    const call: Promise<unknown> = subject.tools.get('a')![0].execute({});
    let ended = false;
    void call.then(
      () => (ended = true),
      () => (ended = true),
    );
    // Long enough that saving a setting would check the server.
    await new Promise((resolve) => setTimeout(resolve, WAIT + 50));
    return { server, subject, connection, call, ended: () => ended };
  }

  test('is left alone when a setting is saved, and the tool ends as it would have', async () => {
    const { server, subject, connection, call, ended } = await running();

    expect(await subject.load()).toBeLessThan(WAIT);
    expect(subject.published.get('server')).toBe(connection);
    expect(subject.toolsOf('a')).toEqual(['server_echo']);
    expect(ended()).toBe(false);

    server.answer();
    await expect(call).resolves.toBeDefined();
    expect(server.starts()).toBe(1);
    expect(connection.isUsable!()).toBe(true);
  });

  test('is checked as soon as the tool has ended', async () => {
    const { server, subject, connection, call } = await running();
    await subject.load();
    server.setTools(['echo', 'added']);
    server.answer();
    await call;
    await vi.waitFor(
      () =>
        expect(
          connection.tools.map(({ originalName }) => originalName),
        ).toEqual(['echo', 'added']),
      EVENTUALLY,
    );

    // This time it answers its tool and nothing after it.
    const second = await running();
    await second.subject.load();
    second.server.answerCalls();
    await second.call;
    await new Promise((resolve) => setTimeout(resolve, WAIT + 50));
    second.server.answer();
    await second.subject.load();
    expect(second.server.starts()).toBe(2);
    expect(second.subject.published.get('server')).not.toBe(second.connection);
  });

  test('after a long time new calls get a new connection, and the running tool keeps its own', async () => {
    const { server, subject, connection, call, ended } = await running({
      busyMs: 100,
    });

    await subject.load();
    expect(subject.published.get('server')).toBeUndefined();
    expect(ended()).toBe(false);
    expect(connection.isUsable!()).toBe(true);

    server.answer();
    await expect(call).resolves.toBeDefined();
    await vi.waitFor(
      () => expect(subject.toolsOf('a')).toEqual(['server_echo']),
      EVENTUALLY,
    );
    expect(subject.published.get('server')).not.toBe(connection);
    await vi.waitFor(
      () => expect(connection.isUsable!()).toBe(false),
      EVENTUALLY,
    );
  });

  test('is replaced at once when a person changes it', async () => {
    const { subject, call, ended } = await running();
    const failed = expect(call).rejects.toThrow("Station can't tell whether");
    await subject.custody.mutate('server', async () => {
      subject.saved.set('server', {
        ...subject.saved.get('server')!,
        enabled: false,
      });
    });
    await failed;
    expect(ended()).toBe(true);
    await subject.load();
    expect(subject.toolsOf('a')).toEqual([]);
  });

  test('that dies ends the tool at once', async () => {
    const { server, call } = await running();
    const failed = expect(call).rejects.toThrow("Station can't tell whether");
    server.drop();
    await failed;
  });

  test('an Agent that no longer has the server does not end the tool', async () => {
    const { server, subject, connection, call } = await running();
    subject.agents.a = [];
    await subject.load();
    expect(subject.toolsOf('a')).toEqual([]);
    server.answer();
    await expect(call).resolves.toBeDefined();
    await vi.waitFor(
      () => expect(connection.isUsable!()).toBe(false),
      EVENTUALLY,
    );
  });
});
