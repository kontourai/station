/**
 * An Agent's `delegation` setting, from the Agent write to its delegates'
 * contexts. Real pieces: `createAgentRoutes` over a real `AgentService` and
 * `ConfigLoader` writing a real Station home (so the schema check is the one
 * every Agent write and read applies), and the production
 * `createRequestDelegationResolver` reading that stored Agent through the
 * same `AgentService.getAgent` the runtime wires (`runtime-routes.ts`).
 */
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { createChildDelegationContext } from '../../../runtime/agents/delegation.js';
import { createRequestDelegationResolver } from '../../../runtime/agents/request-delegation.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { createAgentRoutes } from '../agents.js';

const makeTempDir = trackTempDirs();

function fixture() {
  const home = makeTempDir('station-agent-delegation-');
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  const agentService = new AgentService(
    configLoader,
    { findLayoutsUsingAgent: () => [] } as never,
    new Map(),
    new Map(),
    new Map(),
    { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  );
  const app = new Hono();
  app.route(
    '/api/agents',
    createAgentRoutes(
      agentService,
      { listSkills: () => [] } as never,
      (async (operation: (begin: () => void) => Promise<unknown>) =>
        operation(() => undefined)) as never,
      () => undefined,
    ),
  );
  const write = async (
    method: 'POST' | 'PUT',
    path: string,
    body: Record<string, unknown>,
  ) => {
    const res = await app.request(`/api/agents${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  // A root session of `lead` delegating; its records name only its Agent.
  const delegateFrom = (agentSlug: string) =>
    createRequestDelegationResolver({
      isInternalRequest: () => true,
      resolveCaller: () => ({
        sessionId: 'session-lead',
        assurance: 'bound',
        conversationId: 'conversation-lead',
      }),
      startedMetadata: () => ({ agentSlug }),
      sessionEngine: () => 'station-agent',
      loadAgentSpec: (slug) => agentService.getAgent(slug),
      isRegistryDefaultAgent: async () => false,
    })(new Request('http://station.test/delegations', { method: 'POST' }), {
      tool: 'delegate_task',
    });
  return { configLoader, write, delegateFrom };
}

describe("An Agent's delegation setting reaches its delegates", () => {
  test('denyApprovals is stored, denies approvals to its delegates, and is inherited below them', async () => {
    const { configLoader, write, delegateFrom } = fixture();
    const created = await write('POST', '', {
      slug: 'lead',
      name: 'Lead',
      prompt: 'Coordinate.',
      delegation: { denyApprovals: true },
    });
    expect(created.status).toBe(201);
    expect((await configLoader.loadAgent('lead')).delegation).toEqual({
      denyApprovals: true,
    });

    const child = await delegateFrom('lead');
    expect(child).toMatchObject({
      provenance: 'caller-derived',
      context: { depth: 1, parentAgentSlug: 'lead', denyApprovals: true },
    });
    // The delegate's own delegate keeps it, whatever its own Agent says.
    expect(
      createChildDelegationContext({
        agentSlug: 'worker',
        conversationId: 'conversation-worker',
        spec: { name: 'Worker', prompt: 'Work.' },
        current: child!.context,
      }),
    ).toMatchObject({ depth: 2, denyApprovals: true });
  });

  test('turning it off again lets the delegates ask', async () => {
    const { configLoader, write, delegateFrom } = fixture();
    await write('POST', '', {
      slug: 'lead',
      name: 'Lead',
      prompt: 'Coordinate.',
      delegation: { denyApprovals: true },
    });
    const cleared = await write('PUT', '/lead', { delegation: {} });
    expect(cleared.status).toBe(200);
    expect((await configLoader.loadAgent('lead')).delegation).toEqual({});
    expect((await delegateFrom('lead'))?.context).not.toHaveProperty(
      'denyApprovals',
    );
  });

  test('maxDepth and blockedTools only restrict the delegates', async () => {
    const { write, delegateFrom } = fixture();
    expect(
      (
        await write('POST', '', {
          slug: 'lead',
          name: 'Lead',
          prompt: 'Coordinate.',
          delegation: { maxDepth: 1, blockedTools: ['shell_*'] },
        })
      ).status,
    ).toBe(201);
    const child = await delegateFrom('lead');
    expect(child?.context).toMatchObject({
      maxDepth: 1,
      blockedTools: expect.arrayContaining([
        'shell_*',
        'station-control_send_message',
      ]),
    });
    // At depth 1 of a maximum of 1, the delegate may not delegate again.
    expect(() =>
      createChildDelegationContext({
        agentSlug: 'worker',
        spec: { name: 'Worker', prompt: 'Work.' },
        current: child!.context,
      }),
    ).toThrow(/Delegation depth limit reached \(1\)/);
  });

  test.each([
    ['a depth above the default', { maxDepth: 3 }],
    ['an allowlist, which is not storable yet', { allowedTools: ['fs_read'] }],
    ['an unknown key', { denyApprovals: true, approvals: 'none' }],
    ['a non-boolean denyApprovals', { denyApprovals: 'yes' }],
  ])('refuses %s and writes nothing', async (_label, delegation) => {
    const { configLoader, write } = fixture();
    const refused = await write('POST', '', {
      slug: 'lead',
      name: 'Lead',
      prompt: 'Coordinate.',
      delegation,
    });
    expect(refused.status).toBe(400);
    await expect(configLoader.loadAgent('lead')).rejects.toThrow();
  });
});
