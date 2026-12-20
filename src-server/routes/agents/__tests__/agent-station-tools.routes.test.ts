/**
 * #6067: the Station tools server through the Agent routes. Adding and
 * removing it, choosing its tools and reading it use the routes any tool
 * server uses, and none of them can widen it beyond its set or turn it into
 * the whole Station Control server.
 */
import {
  type AgentSpec,
  STATION_DEFAULT_ORCHESTRATION_TOOLS,
  STATION_ORCHESTRATION_SERVER_ID,
} from '@kontourai/station-contracts/agent';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { builtinStationControlServerPath } from '../../../runtime/bootstrap/station-control-runtime-env.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { agentStationToolsRouteDeps } from '../agent-station-tools.js';
import { createAgentToolRoutes } from '../agent-tools.js';
import { createAgentRoutes } from '../agents.js';

const ID = STATION_ORCHESTRATION_SERVER_ID;
const SET = [...STATION_DEFAULT_ORCHESTRATION_TOOLS];

function world(stored: AgentSpec['tools'], options: { on?: boolean } = {}) {
  const state = { tools: stored as AgentSpec['tools'] | undefined };
  const begin = vi.fn();
  const review = vi.fn(async (_c, _previous, candidate) => candidate.tools);
  const ctx = {
    activeAgents: new Map(),
    configLoader: {
      getProjectHomeDir: () => '/tmp/station-home',
      loadAgent: vi.fn(async () => ({
        name: 'Engine Agent',
        prompt: '',
        ...(state.tools ? { tools: structuredClone(state.tools) } : {}),
      })),
      updateAgent: vi.fn(async (_slug: string, updates: Partial<AgentSpec>) => {
        state.tools = updates.tools;
      }),
      listAgents: vi.fn().mockResolvedValue([]),
    },
    applyAgentConfigurationMutation: vi.fn(
      async <T>(operation: (beginMutation: () => void) => Promise<T>) =>
        operation(begin),
    ),
  };
  const app = createAgentToolRoutes(
    ctx as never,
    review as never,
    agentStationToolsRouteDeps({
      enabled: () => options.on !== false,
      hosted: () => false,
      loadAgent: async () =>
        ({
          name: 'Engine Agent',
          prompt: '',
          execution: { agentConnectionId: 'claude' },
          ...(state.tools ? { tools: structuredClone(state.tools) } : {}),
        }) as AgentSpec,
      engineIdentities: async () => [
        { id: 'claude', engineId: 'claude', type: 'claude' },
      ],
      resolveToolServer: async (id) =>
        id === 'station-control'
          ? ({
              id,
              kind: 'mcp',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationControlServerPath()],
            } as ToolDef)
          : null,
    }),
  );
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    });
  return { app, ctx, state, begin, review, send };
}

describe('adding and removing the Station tools server', () => {
  test('POST records the attachment on the Agent, reviews no installed source and writes no server list', async () => {
    const { send, state, review, begin } = world({
      stationDefaults: false,
    } as never);
    const response = await send('POST', '/claude/tools', { toolId: ID });
    expect(response.status).toBe(200);
    // The answer lists the server beside the Agent's others.
    expect((await json(response)).data).toEqual([ID]);
    // Stored as the Agent's own setting: still no authored server list.
    expect(state.tools).toEqual({ stationDefaults: true });
    expect(review).not.toHaveBeenCalled();
    expect(begin).toHaveBeenCalledTimes(1);
  });

  test('POST on an Agent that authored no tools leaves its server list unauthored', async () => {
    const { send, state } = world(undefined);
    expect((await send('POST', '/claude/tools', { toolId: ID })).status).toBe(
      200,
    );
    expect(state.tools).toEqual({ stationDefaults: true });
    expect(state.tools).not.toHaveProperty('mcpServers');
  });

  test('POST again changes nothing', async () => {
    const { send, ctx, begin } = world({ stationDefaults: true } as never);
    expect((await send('POST', '/claude/tools', { toolId: ID })).status).toBe(
      200,
    );
    expect(begin).not.toHaveBeenCalled();
    expect(ctx.configLoader.updateAgent).not.toHaveBeenCalled();
  });

  test('DELETE records the removal and drops only this server’s selection', async () => {
    const { send, state } = world({
      mcpServers: ['reports'],
      available: [`${ID}_get_task`, 'reports_*'],
    });
    expect((await send('DELETE', `/claude/tools/${ID}`)).status).toBe(200);
    expect(state.tools).toEqual({
      mcpServers: ['reports'],
      available: ['reports_*'],
      stationDefaults: false,
    });
    // Removed stays removed: Station's default does not add it back.
    const view = (await json(await send('GET', '/claude/station-tools'))).data;
    expect(view.attachment).toBe('removed');
    expect(view.applies).toBe(false);
  });

  test('DELETE again changes nothing', async () => {
    const { send, begin } = world({ stationDefaults: false } as never);
    expect((await send('DELETE', `/claude/tools/${ID}`)).status).toBe(200);
    expect(begin).not.toHaveBeenCalled();
  });

  test('the whole Station Control server is still refused', async () => {
    const { send, ctx } = world(undefined);
    const response = await send('POST', '/claude/tools', {
      toolId: 'station-control',
    });
    expect(response.status).toBe(403);
    expect((await json(response)).error).toBe(
      'Station Control is provided by Station.',
    );
    expect(ctx.configLoader.updateAgent).not.toHaveBeenCalled();
  });
});

describe('choosing its tools', () => {
  test('the tool selection route narrows it, and the read follows', async () => {
    const { send, state } = world(undefined);
    const allowed = [`${ID}_read_conversation`, `${ID}_delegate_task`];
    expect(
      (await send('PUT', '/claude/tools/allowed', { allowed })).status,
    ).toBe(200);
    expect(state.tools?.available).toEqual(allowed);
    const view = (await json(await send('GET', '/claude/station-tools'))).data;
    expect(view.tools).toEqual(['read_conversation', 'delegate_task']);
    expect(view.everyTool).toBe(false);
  });

  test('a tool outside the set is refused and nothing is written', async () => {
    const { send, ctx } = world(undefined);
    const response = await send('PUT', '/claude/tools/allowed', {
      allowed: [`${ID}_create_agent`],
    });
    expect(response.status).toBe(409);
    expect((await json(response)).error).toBe(
      'Station tools has no tool named create_agent.',
    );
    expect(ctx.configLoader.updateAgent).not.toHaveBeenCalled();
  });
});

describe('reading it', () => {
  test('an Agent nobody configured shows the default, the tools and the guidance', async () => {
    const { send } = world(undefined);
    const response = await send('GET', '/claude/station-tools');
    expect(response.status).toBe(200);
    const view = (await json(response)).data;
    expect(view).toMatchObject({
      serverId: ID,
      label: 'Station tools',
      attachment: 'default',
      applies: true,
      tools: SET,
      everyTool: true,
    });
    expect(view.catalog).toHaveLength(SET.length);
    expect(view.delivery).toContain('Claude Code');
    expect(view.guidance.text).toContain('`delegate_task`');
    expect(view.guidance.bytes).toBe(Buffer.byteLength(view.guidance.text));
  });

  test('with the Station-wide switch off it is shown with the reason and the next step', async () => {
    const { send } = world(undefined, { on: false });
    const view = (await json(await send('GET', '/claude/station-tools'))).data;
    expect(view.attachment).toBe('default');
    expect(view.applies).toBe(false);
    expect(view.unavailable).toEqual({
      reason: 'switch-off',
      message: 'Station tools in chats is off for this Station.',
      action: { kind: 'feature-previews', label: 'Open Feature previews' },
    });
    expect(view.catalog).toHaveLength(SET.length);
  });

  test('a draft that asks for more than the set is refused, and a broken one is not read', async () => {
    const { send } = world(undefined);
    const outside = await send(
      'GET',
      `/claude/station-tools?draft=${encodeURIComponent(
        JSON.stringify({ available: [`${ID}_create_agent`] }),
      )}`,
    );
    expect(outside.status).toBe(409);
    expect(
      (await send('GET', '/claude/station-tools?draft=%7Bnot-json')).status,
    ).toBe(409);
  });

  test('a composition that did not wire the read answers 404', async () => {
    const { ctx } = world(undefined);
    const app = createAgentToolRoutes(ctx as never);
    expect((await app.request('/claude/station-tools')).status).toBe(404);
  });
});

describe('saving an Agent with it', () => {
  function agentRoutes(previous: AgentSpec) {
    const updates: Array<Record<string, unknown>> = [];
    const review = vi.fn(async (_c, _previous, candidate) => candidate.tools);
    const agentService = {
      getAgent: vi.fn(async () => structuredClone(previous)),
      updateAgent: vi.fn(async (_slug: string, update: never) => {
        updates.push(update);
        return { ...previous, ...(update as object) };
      }),
      createAgent: vi.fn(async (body: never) => {
        updates.push(body);
        return { slug: 'new', spec: body };
      }),
      isPluginOwnedAgent: () => false,
    };
    const routes = createAgentRoutes(
      agentService as never,
      { listSkills: () => [] } as never,
      (async <T>(operation: (begin: () => void) => Promise<T>) =>
        operation(() => undefined)) as never,
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      review as never,
    );
    // These are a person's saves: the fixture binds the operator's own
    // credential, as the auth boundary would. What anything else may do to
    // the Station tools is `agent-station-tools-update.routes.test.ts`.
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: 'operator',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    app.route('/', routes);
    const put = (tools: unknown) =>
      app.request('/claude', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tools }),
      });
    return { app, put, updates, review };
  }

  test('the reserved id in the list attaches it and is never stored or reviewed as an installed source', async () => {
    const { put, updates, review } = agentRoutes({
      name: 'Claude',
      prompt: '',
      tools: { mcpServers: ['reports'], stationDefaults: false },
    } as AgentSpec);
    const response = await put({ mcpServers: ['reports', ID] });
    expect(response.status).toBe(200);
    expect(updates[0]?.tools).toMatchObject({
      mcpServers: ['reports'],
      stationDefaults: true,
    });
    // The review is handed the Agent's real servers only.
    expect(review.mock.calls[0]?.[2].tools.mcpServers).toEqual(['reports']);
  });

  test('a selection outside the set is refused before anything is saved', async () => {
    const { put, updates } = agentRoutes({
      name: 'Claude',
      prompt: '',
    } as AgentSpec);
    const response = await put({
      mcpServers: [],
      available: [`${ID}_delete_agent`],
    });
    expect(response.status).toBe(409);
    expect(await json(response)).toMatchObject({
      persisted: false,
      code: 'AGENT_TOOL_SETTINGS_REFUSED',
      error: 'Station tools has no tool named delete_agent.',
    });
    expect(updates).toEqual([]);
  });

  test('attaching the whole Station Control server is still refused', async () => {
    const { put, updates } = agentRoutes({
      name: 'Claude',
      prompt: '',
    } as AgentSpec);
    const response = await put({ mcpServers: ['station-control', ID] });
    expect(response.status).toBe(403);
    expect(updates).toEqual([]);
  });

  test('a new Agent can be created with it named, and stores no list entry for it', async () => {
    const { app, updates } = agentRoutes({
      name: 'x',
      prompt: '',
    } as AgentSpec);
    const response = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'new',
        name: 'New',
        prompt: 'p',
        tools: { mcpServers: [ID] },
      }),
    });
    expect(response.status).toBe(201);
    expect(updates[0]?.tools).toMatchObject({
      mcpServers: [],
      stationDefaults: true,
    });
  });
});
