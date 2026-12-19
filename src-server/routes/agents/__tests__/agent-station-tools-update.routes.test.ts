/**
 * #6067 second review, finding 6: `PUT /agents/:slug` when the body names
 * only the Agent's Station flags (`update_agent({stationTools})` sends
 * `tools: { stationDefaults }` alone, `update_agent({stationInstructions})`
 * sends `tools: { stationInstructions }` alone), and who may turn the Station
 * tools on.
 *
 * Real pieces: `createAgentRoutes` over a real `AgentService` and
 * `ConfigLoader` writing a real Station home, so the merge is the stored
 * one. The fixture substitutes HTTP authentication only: it binds the
 * principal the auth boundary would.
 */
import {
  type AgentSpec,
  STATION_DEFAULT_ORCHESTRATION_TOOLS,
  STATION_ORCHESTRATION_SERVER_ID,
} from '@kontourai/station-contracts/agent';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import {
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { buildAgentPayload } from '../../../tools/station-control-agent-tools.js';
import { type AgentToolReview, createAgentRoutes } from '../agents.js';

const ID = STATION_ORCHESTRATION_SERVER_ID;
const makeTempDir = trackTempDirs();

/** Who the auth boundary says is asking. */
const PRINCIPALS = {
  // The operator's own credential: the web or desktop app, and the CLI.
  person: {
    kind: 'credential',
    credential: 'operator',
    authority: 'operator-credential',
    source: 'bearer',
  },
  // A person's paired phone.
  phone: {
    kind: 'credential',
    credential: 'phone',
    authority: 'device-credential',
    deviceId: 'device-1',
    deviceKind: 'device',
    source: 'bearer',
  },
  // Every Station Control tool call: the Station Agent, a coordinator.
  agent: {
    kind: 'internal',
    credential: 'internal',
    authority: undefined,
    source: 'bearer',
  },
  // Another Station's delegation grant.
  peer: {
    kind: 'credential',
    credential: 'peer',
    authority: 'device-credential',
    deviceId: 'device-2',
    deviceKind: 'delegation',
    source: 'bearer',
  },
} as const satisfies Record<string, RuntimeAuthenticatedRequestPrincipal>;
type Who = keyof typeof PRINCIPALS;

/** Tools a person set up: a server, a selection, and both kinds of rule. */
const AUTHORED = {
  mcpServers: ['reports'],
  available: ['reports_*'],
  autoApprove: ['reports_read'],
  askBeforeUse: ['reports_send'],
} satisfies AgentSpec['tools'];

async function fixture(
  stored: AgentSpec['tools'],
  options: { review?: boolean } = {},
) {
  const home = makeTempDir('station-agent-station-tools-update-');
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  const agentService = new AgentService(
    configLoader,
    { findLayoutsUsingAgent: () => [] } as never,
    new Map(),
    new Map(),
    new Map(),
    { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  );
  // As the runtime's review answers a list it has nothing to object to.
  const review = vi.fn<AgentToolReview>(
    async (_c, _previous, candidate) => candidate.tools,
  );
  const app = new Hono();
  app.use('*', async (c, next) => {
    const who = c.req.header('x-test-principal') as Who | undefined;
    if (who)
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, PRINCIPALS[who]);
    await next();
  });
  app.route(
    '/agents',
    createAgentRoutes(
      agentService,
      { listSkills: () => [] } as never,
      (async (operation: (begin: () => void) => Promise<unknown>) =>
        operation(() => undefined)) as never,
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      options.review === false ? undefined : review,
    ),
  );
  await configLoader.createAgent({
    slug: 'writer',
    name: 'Writer',
    prompt: 'Write.',
    ...(stored ? { tools: stored } : {}),
  } as never);
  const put = async (who: Who | undefined, body: Record<string, unknown>) => {
    const response = await app.request('/agents/writer', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(who ? { 'x-test-principal': who } : {}),
      },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      body: (await response.json()) as { error?: string; code?: string },
    };
  };
  const tools = async () => (await configLoader.loadAgent('writer')).tools;
  return { put, tools, review };
}

describe('a Station-flags-only update keeps everything else the Agent stored (finding 6)', () => {
  test.each([
    ['with the runtime tool review', true],
    ['without a tool review', false],
  ])(
    'update_agent({stationTools:false}) %s: the servers, the selection and both rule lists survive',
    async (_label, review) => {
      const world = await fixture(AUTHORED, { review });
      // Exactly what the tool sends.
      const body = buildAgentPayload({ stationTools: false });
      expect(body).toEqual({ tools: { stationDefaults: false } });
      expect((await world.put('agent', body)).status).toBe(200);
      expect(await world.tools()).toEqual({
        ...AUTHORED,
        stationDefaults: false,
      });
      // Nothing about the Agent's sources changed, so nothing is reviewed.
      expect(world.review).not.toHaveBeenCalled();
    },
  );

  test('update_agent({stationInstructions:false}) merges the same way, through the route', async () => {
    const world = await fixture(AUTHORED);
    const body = buildAgentPayload({ stationInstructions: false });
    expect(body).toEqual({ tools: { stationInstructions: false } });
    expect((await world.put('agent', body)).status).toBe(200);
    expect(await world.tools()).toEqual({
      ...AUTHORED,
      stationInstructions: false,
    });
  });

  test('both flags together merge, and an Agent that authored no tools gains no server list', async () => {
    const world = await fixture(AUTHORED);
    expect(
      (
        await world.put('person', {
          tools: { stationDefaults: false, stationInstructions: false },
        })
      ).status,
    ).toBe(200);
    expect(await world.tools()).toEqual({
      ...AUTHORED,
      stationDefaults: false,
      stationInstructions: false,
    });
    const bare = await fixture(undefined);
    expect(
      (await bare.put('agent', { tools: { stationDefaults: false } })).status,
    ).toBe(200);
    // Still no authored server list: delivery for its other sessions is as
    // it was.
    expect(await bare.tools()).toEqual({ stationDefaults: false });
  });

  test('a full tools object still replaces the stored one, and keeps a removal it does not mention', async () => {
    const world = await fixture({ ...AUTHORED, stationDefaults: false });
    expect(
      (await world.put('person', { tools: { mcpServers: ['docs'] } })).status,
    ).toBe(200);
    expect(await world.tools()).toEqual({
      mcpServers: ['docs'],
      stationDefaults: false,
    });
  });
});

describe('only a person turns the Station tools on or widens them (finding 6)', () => {
  const REFUSED = {
    status: 403,
    body: {
      success: false,
      persisted: false,
      code: 'AGENT_STATION_TOOLS_PERSON_REQUIRED',
      error:
        'Only a person can add Station tools to an agent or give it more of them. Ask the person to do it in Station.',
    },
  };

  test.each(['agent', 'peer'] as const)(
    '%s: turning them back on after a person removed them is refused and nothing is written',
    async (who) => {
      const world = await fixture({ ...AUTHORED, stationDefaults: false });
      expect(
        await world.put(who, buildAgentPayload({ stationTools: true })),
      ).toEqual(REFUSED);
      // The reserved id in the server list means "attach" as well.
      expect(
        await world.put(who, { tools: { mcpServers: ['reports', ID] } }),
      ).toEqual(REFUSED);
      expect(await world.tools()).toEqual({
        ...AUTHORED,
        stationDefaults: false,
      });
    },
  );

  // No bound principal is how a person's local or account session can
  // arrive: it is not an agent's, so it is served.
  test.each(['person', 'phone', undefined] as const)(
    '%s: a person adds them back',
    async (who) => {
      const world = await fixture({ ...AUTHORED, stationDefaults: false });
      expect(
        (await world.put(who, buildAgentPayload({ stationTools: true })))
          .status,
      ).toBe(200);
      expect(await world.tools()).toEqual({
        ...AUTHORED,
        stationDefaults: true,
      });
    },
  );

  test('an agent may turn them off, and may leave them as they are', async () => {
    const on = await fixture({ ...AUTHORED, stationDefaults: true });
    // Already on: saying so again changes nothing and is not refused.
    expect(
      (await on.put('agent', buildAgentPayload({ stationTools: true }))).status,
    ).toBe(200);
    expect(
      (await on.put('agent', buildAgentPayload({ stationTools: false })))
        .status,
    ).toBe(200);
    expect(await on.tools()).toEqual({ ...AUTHORED, stationDefaults: false });
  });

  test('an agent may not pin Station’s default as the person’s own choice', async () => {
    const world = await fixture(AUTHORED);
    expect(
      await world.put('agent', buildAgentPayload({ stationTools: true })),
    ).toEqual(REFUSED);
    expect(await world.tools()).toEqual(AUTHORED);
  });

  test('an agent may narrow the selection and may not widen it; a person may', async () => {
    const narrowed = {
      mcpServers: ['reports'],
      available: ['reports_*', `${ID}_get_task`, `${ID}_delegate_task`],
    };
    const world = await fixture(narrowed);
    const naming = (...names: string[]) => ({
      tools: {
        mcpServers: ['reports'],
        available: ['reports_*', ...names.map((name) => `${ID}_${name}`)],
      },
    });
    // Narrower: allowed.
    expect((await world.put('agent', naming('get_task'))).status).toBe(200);
    expect((await world.tools())?.available).toEqual([
      'reports_*',
      `${ID}_get_task`,
    ]);
    // Wider, by naming a tool the Agent did not have: refused.
    expect(
      await world.put('agent', naming('get_task', 'delegate_task')),
    ).toEqual(REFUSED);
    // Wider, by naming every tool of the server: refused.
    expect(
      await world.put('agent', {
        tools: { mcpServers: ['reports'], available: ['reports_*', `${ID}_*`] },
      }),
    ).toEqual(REFUSED);
    expect((await world.tools())?.available).toEqual([
      'reports_*',
      `${ID}_get_task`,
    ]);
    expect(
      (await world.put('person', naming('get_task', 'delegate_task'))).status,
    ).toBe(200);
    expect((await world.tools())?.available).toEqual([
      'reports_*',
      `${ID}_get_task`,
      `${ID}_delegate_task`,
    ]);
  });

  test('an agent that replaces the tools without a selection does not hand the Agent the Station tools its list left out', async () => {
    // The list a person wrote names no Station tool, so the Agent has none.
    const world = await fixture(AUTHORED);
    // `update_agent({mcpServers})` replaces the tools object, as before.
    expect(
      (await world.put('agent', buildAgentPayload({ mcpServers: ['docs'] })))
        .status,
    ).toBe(200);
    // Still none: the removal is recorded in place of the dropped list.
    expect(await world.tools()).toEqual({
      mcpServers: ['docs'],
      stationDefaults: false,
    });
    // A person's same save is theirs to make, and is stored as sent.
    const person = await fixture(AUTHORED);
    expect(
      (await person.put('person', { tools: { mcpServers: ['docs'] } })).status,
    ).toBe(200);
    expect(await person.tools()).toEqual({ mcpServers: ['docs'] });
  });

  test('an agent that replaces the tools of an Agent whose person chose some Station tools is refused', async () => {
    const chosen = {
      mcpServers: ['reports'],
      available: ['reports_*', `${ID}_get_task`],
    };
    const world = await fixture(chosen);
    expect(
      await world.put('agent', buildAgentPayload({ mcpServers: ['docs'] })),
    ).toEqual(REFUSED);
    expect(await world.tools()).toEqual(chosen);
  });

  test('an Agent with every Station tool keeps them through an agent’s server change', async () => {
    const world = await fixture({ mcpServers: ['reports'] });
    expect(
      (await world.put('agent', buildAgentPayload({ mcpServers: ['docs'] })))
        .status,
    ).toBe(200);
    expect(await world.tools()).toEqual({ mcpServers: ['docs'] });
    expect(STATION_DEFAULT_ORCHESTRATION_TOOLS.length).toBeGreaterThan(0);
  });
});
