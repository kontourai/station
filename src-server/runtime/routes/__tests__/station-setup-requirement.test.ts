/**
 * #1536 D8. The attention projection is handed this function's answer; if it
 * asks the wrong question, the inbox goes back to reading "Nothing needs you
 * right now" while Station's own Agent cannot run. So this drives the real
 * derivation — `resolveManagedAvailabilityReason` over real connection
 * records — rather than a stub of it.
 */

import { describe, expect, test, vi } from 'vitest';
import { AgentConfigNotFoundError } from '../../../domain/config-loader-agents.js';
import { chatStationEngineAvailabilitySource } from '../../../routes/chat/chat.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { stationSetupRequirementProbeOutcomes } from '../../../telemetry/metrics.js';
import { createStationEngineAvailabilityReader } from '../../plugins/runtime-provider-resolution.js';
import {
  checkStarterAgentReadiness,
  createStationSetupRequirementProbe,
  memoizeStationSetupRequirement,
  readExecutionTargetAgent,
  readStationSetupRequirement,
} from '../runtime-route-support.js';
import type { ConfigureRuntimeRoutesContext } from '../runtime-routes.js';

const warnings: unknown[] = [];
const infos: unknown[] = [];

function contextWith(input: {
  agents: Array<{ slug: string; name?: string }>;
  specs: Record<string, unknown>;
  connections?: unknown[];
  defaultLLMProvider?: string;
  listAgents?: () => Promise<never>;
  /** Read on every call, so a test can change it mid-run. */
  liveDefaultLLMProvider?: () => string | undefined;
}): ConfigureRuntimeRoutesContext {
  return {
    agentService: {
      listAgents:
        input.listAgents ?? (async () => input.agents as unknown as never),
      // Absence is the loader's own error, as `loadAgentConfig` throws it for
      // a listed registry default that has no `agent.json` (#4995).
      getAgent: async (slug: string) => {
        const spec = input.specs[slug];
        if (!spec)
          throw new AgentConfigNotFoundError(
            slug,
            `/home/agents/${slug}/agent.json`,
          );
        return spec;
      },
      // The service's real absence classification, over the stub above.
      findAgent(this: Pick<AgentService, 'getAgent'>, slug: string) {
        return AgentService.prototype.findAgent.call(this, slug);
      },
    },
    getLiveAppConfig: () => ({
      defaultLLMProvider: input.liveDefaultLLMProvider
        ? input.liveDefaultLLMProvider()
        : input.defaultLLMProvider,
    }),
    providerService: {
      listProviderConnections: () => input.connections ?? [],
    },
    connectionService: {
      checkGatedModelConnectionIds: () => new Map(),
    },
    logger: {
      warn: (...args: unknown[]) => warnings.push(args),
      info: (...args: unknown[]) => infos.push(args),
    },
  } as unknown as ConfigureRuntimeRoutesContext;
}

describe('readStationSetupRequirement (#1536 D8)', () => {
  test('reports the real resolver sentence when no provider is configured', async () => {
    const requirement = await readStationSetupRequirement(
      contextWith({
        agents: [{ slug: 'researcher', name: 'Researcher' }],
        specs: { researcher: { name: 'Researcher', model: 'anthropic/opus' } },
        connections: [],
      }),
    );

    // The sentence is the resolver's, which is what makes it the same one the
    // New Chat picker's row renders.
    expect(requirement).toEqual({
      agentSlug: 'researcher',
      agentName: 'Researcher',
      reason: 'No enabled LLM provider connection is configured.',
    });
  });

  test('#4388: the optional built-in Station Agent without a provider is not attention', async () => {
    // A fresh home: the built-in Agent has no model connection, and the
    // person chats through Codex. Nothing here needs them.
    const requirement = await readStationSetupRequirement(
      contextWith({
        agents: [{ slug: 'station', name: 'Station' }],
        specs: { station: { name: 'Station', model: 'anthropic/opus' } },
        connections: [],
      }),
    );

    expect(requirement).toBeNull();
  });

  test('reports nothing once an enabled LLM connection resolves', async () => {
    const requirement = await readStationSetupRequirement(
      contextWith({
        agents: [{ slug: 'station', name: 'Station' }],
        specs: { station: { name: 'Station', model: 'anthropic/opus' } },
        connections: [
          {
            id: 'anthropic-main',
            type: 'anthropic',
            enabled: true,
            capabilities: ['llm'],
            config: {},
          },
        ],
      }),
    );

    expect(requirement).toBeNull();
  });

  test('an external-engine Agent is not asked a managed-model question', async () => {
    // The `deriveAgentCatalog` lesson: a model-resolution probe run against a
    // Claude Code binding reports a working Agent as broken.
    const requirement = await readStationSetupRequirement(
      contextWith({
        agents: [{ slug: 'station', name: 'Station' }],
        specs: {
          station: {
            name: 'Station',
            // The classifier reads the engine CONNECTION binding, which is
            // what makes a record external.
            execution: { agentConnectionId: 'claude-code' },
          },
        },
        connections: [],
      }),
    );

    expect(requirement).toBeNull();
  });

  test('a read that could not answer claims nothing', async () => {
    warnings.length = 0;
    const requirement = await readStationSetupRequirement(
      contextWith({
        agents: [],
        specs: {},
        listAgents: async () => {
          throw new Error('agent store unavailable');
        },
      }),
    );

    expect(requirement).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  /**
   * Review L4: the subject was `agents.find(slug === 'station') ?? agents[0]`,
   * so it varied with store order — and the item's id and its first-observed
   * timestamp are both keyed by that slug — and an external-engine agent
   * sorting first silenced the notice for a blocked Station-engine agent
   * behind it.
   */
  describe('choosing whose requirement to report', () => {
    const managed = { name: 'Managed', model: 'anthropic/opus' };
    const external = { execution: { agentConnectionId: 'claude-code' } };

    test('passes over the built-in Station Agent to an authored one, whatever order the store listed', async () => {
      for (const agents of [
        [
          { slug: 'zeta', name: 'Zeta' },
          { slug: 'station', name: 'Station' },
        ],
        [
          { slug: 'station', name: 'Station' },
          { slug: 'zeta', name: 'Zeta' },
        ],
      ]) {
        expect(
          await readStationSetupRequirement(
            contextWith({
              agents,
              specs: { station: managed, zeta: managed },
              connections: [],
            }),
          ),
        ).toMatchObject({ agentSlug: 'zeta' });
      }
    });

    test('the same candidate every time', async () => {
      const shuffles = [
        [
          { slug: 'zeta', name: 'Zeta' },
          { slug: 'alpha', name: 'Alpha' },
        ],
        [
          { slug: 'alpha', name: 'Alpha' },
          { slug: 'zeta', name: 'Zeta' },
        ],
      ];
      for (const agents of shuffles) {
        expect(
          await readStationSetupRequirement(
            contextWith({
              agents,
              specs: { alpha: managed, zeta: managed },
              connections: [],
            }),
          ),
        ).toMatchObject({ agentSlug: 'alpha' });
      }
    });

    test('an external-engine Agent sorting first does not silence a blocked one behind it', async () => {
      expect(
        await readStationSetupRequirement(
          contextWith({
            agents: [
              { slug: 'aaa-external', name: 'Claude Code' },
              { slug: 'zeta', name: 'Zeta' },
            ],
            specs: { 'aaa-external': external, zeta: managed },
            connections: [],
          }),
        ),
      ).toMatchObject({ agentSlug: 'zeta' });
    });

    test('every Agent external-engine bound is no managed-model claim at all', async () => {
      expect(
        await readStationSetupRequirement(
          contextWith({
            agents: [{ slug: 'aaa-external', name: 'Claude Code' }],
            specs: { 'aaa-external': external },
            connections: [],
          }),
        ),
      ).toBeNull();
    });
  });

  /**
   * #4995: on a live home this warned every poll with "Agent 'muse' not found
   * at …/agents/muse/agent.json". `listAgents` lists registry defaults that
   * never have a file; reading one failed the whole probe.
   */
  describe('a listed Agent with no agent.json (#4995)', () => {
    test('is passed over without failing, and the blocked Agent behind it is still reported', async () => {
      warnings.length = 0;
      expect(
        await readStationSetupRequirement(
          contextWith({
            agents: [
              { slug: 'muse', name: 'Muse Code' },
              { slug: 'zeta', name: 'Zeta' },
            ],
            specs: { zeta: { name: 'Zeta', model: 'anthropic/opus' } },
            connections: [],
          }),
        ),
      ).toMatchObject({ agentSlug: 'zeta' });
      expect(warnings).toEqual([]);
    });

    test('only absence is passed over: an unreadable spec still fails the read', async () => {
      warnings.length = 0;
      const context = contextWith({
        agents: [{ slug: 'zeta', name: 'Zeta' }],
        specs: {},
      });
      (
        context.agentService as unknown as { getAgent: () => Promise<never> }
      ).getAgent = async () => {
        throw new Error('EACCES: permission denied');
      };
      expect(await readStationSetupRequirement(context)).toBeNull();
      expect(warnings).toHaveLength(1);
    });
  });

  describe('repeated failures (#4995)', () => {
    test('warns once per failure identity, logs recovery once, and counts every outcome', async () => {
      warnings.length = 0;
      infos.length = 0;
      const add = vi.spyOn(stationSetupRequirementProbeOutcomes, 'add');
      let failure: string | undefined = 'agent store unavailable';
      let blocked = false;
      const probe = createStationSetupRequirementProbe(
        contextWith({
          agents: [{ slug: 'zeta', name: 'Zeta' }],
          specs: { zeta: { name: 'Zeta', model: 'anthropic/opus' } },
          connections: [],
          listAgents: async () => {
            if (failure) throw new Error(failure);
            return (blocked
              ? [{ slug: 'zeta', name: 'Zeta' }]
              : []) as unknown as never;
          },
        }),
      );
      try {
        for (let poll = 0; poll < 5; poll++) expect(await probe()).toBeNull();
        expect(warnings).toEqual([
          [
            'Station setup requirement probe failed',
            { error: 'agent store unavailable' },
          ],
        ]);

        // A different failure is a different identity: reported once.
        failure = 'agent registry is corrupt';
        await probe();
        await probe();
        expect(warnings).toHaveLength(2);
        expect(warnings[1]).toEqual([
          'Station setup requirement probe failed',
          { error: 'agent registry is corrupt' },
        ]);

        // Recovery is logged once, then quiet.
        failure = undefined;
        expect(await probe()).toBeNull();
        blocked = true;
        expect(await probe()).toMatchObject({ agentSlug: 'zeta' });
        expect(infos).toEqual([
          [
            'Station setup requirement probe recovered',
            { previousError: 'agent registry is corrupt' },
          ],
        ]);

        // The same failure after a recovery is news again.
        failure = 'agent registry is corrupt';
        await probe();
        expect(warnings).toHaveLength(3);

        expect(add.mock.calls.map(([, attributes]) => attributes)).toEqual([
          ...Array(7).fill({ outcome: 'failed' }),
          { outcome: 'ready' },
          { outcome: 'blocked' },
          { outcome: 'failed' },
        ]);
      } finally {
        add.mockRestore();
      }
    });

    test('each probe owns its own memory: a second owner still reports', async () => {
      warnings.length = 0;
      const context = contextWith({
        agents: [],
        specs: {},
        listAgents: async () => {
          throw new Error('agent store unavailable');
        },
      });
      await createStationSetupRequirementProbe(context)();
      await createStationSetupRequirementProbe(context)();
      expect(warnings).toHaveLength(2);
    });
  });

  test('no Agents at all is not a setup claim about one', async () => {
    const requirement = await readStationSetupRequirement(
      contextWith({ agents: [], specs: {} }),
    );

    expect(requirement).toBeNull();
  });
});

/**
 * `/api/attention` polls every 10s and each read of this fact costs an
 * agent-directory listing, a spec read and the provider-connection list. The
 * projection bounds `readSessionFlowRun` the same way for the same reason.
 */
describe('memoizeStationSetupRequirement', () => {
  test('reuses one observation within the window and re-reads after it', async () => {
    let calls = 0;
    let clock = 1_000;
    const read = memoizeStationSetupRequirement(
      async () => ++calls,
      5_000,
      () => clock,
    );

    expect(await read()).toBe(1);
    clock += 4_999;
    expect(await read()).toBe(1);
    expect(calls).toBe(1);

    clock += 1;
    expect(await read()).toBe(2);
    expect(calls).toBe(2);
  });

  test('shares one in-flight read rather than starting two', async () => {
    let calls = 0;
    const read = memoizeStationSetupRequirement(async () => {
      calls += 1;
      await Promise.resolve();
      return calls;
    });

    const [a, b] = await Promise.all([read(), read()]);
    expect([a, b]).toEqual([1, 1]);
    expect(calls).toBe(1);
  });

  test('does not cache a rejection as an answer', async () => {
    let calls = 0;
    const read = memoizeStationSetupRequirement(async () => {
      calls += 1;
      if (calls === 1) throw new Error('store unavailable');
      return calls;
    });

    await expect(read()).rejects.toThrow('store unavailable');
    // Same window, but there is no observation to reuse.
    await expect(read()).resolves.toBe(2);
  });
});

/**
 * #1536 D8 review H2. Four surfaces asked `resolveManagedAvailabilityReason`
 * separately and had already drifted: three passed the BOOT snapshot
 * (`context.appConfig`) and one of those also omitted `gatedConnectionIds`.
 * With two enabled LLM connections, setting a default at runtime cleared the
 * attention item while the New Chat picker went on refusing until restart —
 * the disagreement D8 exists to close, inverted.
 */
describe('createStationEngineAvailabilityReader (#1536 D8 review H2)', () => {
  const twoConnections = [
    {
      id: 'anthropic-main',
      type: 'anthropic',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    },
    {
      id: 'openai-main',
      type: 'openai',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    },
  ];

  test('the picker reason and the attention requirement follow a runtime default change together', async () => {
    let liveDefault: string | undefined;
    const context = contextWith({
      agents: [{ slug: 'researcher', name: 'Researcher' }],
      specs: { researcher: { name: 'Researcher', model: 'anthropic/opus' } },
      connections: twoConnections,
      liveDefaultLLMProvider: () => liveDefault,
    });
    // Both read the same reader, so `spec` is the picker's question and
    // `readStationSetupRequirement` is the inbox's.
    const pickerReason = createStationEngineAvailabilityReader(context);
    const spec = { name: 'Station', model: 'anthropic/opus' } as never;

    // Ambiguous: two candidates, no default. Both refuse.
    expect(pickerReason(spec)).toBe(
      'Multiple enabled LLM provider connections require an explicit default.',
    );
    expect(await readStationSetupRequirement(context)).toMatchObject({
      reason:
        'Multiple enabled LLM provider connections require an explicit default.',
    });

    // And `/chat`'s own 409 decision, which delta review DM1 found reading the
    // boot snapshot: a sixth caller, agreeing with nobody after a runtime fix.
    const chatReason = () =>
      createStationEngineAvailabilityReader(
        chatStationEngineAvailabilitySource({
          appConfig: { defaultLLMProvider: undefined },
          getLiveAppConfig: () => ({ defaultLLMProvider: liveDefault }),
          providerService: {
            listProviderConnections: () => twoConnections,
          },
          checkGatedModelConnectionIds: () => new Map(),
        } as never),
      )(spec);
    expect(chatReason()).toBe(
      'Multiple enabled LLM provider connections require an explicit default.',
    );

    // The operator sets a default while Station runs.
    liveDefault = 'anthropic-main';

    // All three clear together. Reading the boot snapshot left the picker
    // refusing (H2) and then left chat refusing (DM1).
    expect(pickerReason(spec)).toBeNull();
    expect(await readStationSetupRequirement(context)).toBeNull();
    expect(chatReason()).toBeNull();
  });

  test('the chat adapter carries the check-gated receipts too', () => {
    // DM1 was TWO omissions at that site: the boot snapshot and the dropped
    // receipts. The flip test above passes an empty gated map, so it cannot
    // observe the second one — an injection emptying it stayed green until this
    // existed.
    expect(
      createStationEngineAvailabilityReader(
        chatStationEngineAvailabilitySource({
          appConfig: { defaultLLMProvider: 'anthropic-main' },
          getLiveAppConfig: () => ({
            defaultLLMProvider: 'anthropic-main',
          }),
          providerService: {
            listProviderConnections: () => twoConnections,
          },
          checkGatedModelConnectionIds: () =>
            new Map([['anthropic-main', 'failed' as const]]),
        } as never),
      )({ name: 'Station', model: 'anthropic/opus' } as never),
    ).toBe(
      "Provider 'anthropic-main' was refused by its service at its " +
        'last check. Fix its settings and test it again in Customize › Providers.',
    );
  });

  test('a chat context that threads neither live field keeps its old boot-snapshot behaviour', () => {
    // The `??` fallbacks exist for an older wiring or a test that omits them;
    // making them required would have broken those instead of fixing this.
    expect(
      createStationEngineAvailabilityReader(
        chatStationEngineAvailabilitySource({
          appConfig: { defaultLLMProvider: 'anthropic-main' },
          providerService: {
            listProviderConnections: () => twoConnections,
          },
        } as never),
      )({ name: 'Station', model: 'anthropic/opus' } as never),
    ).toBeNull();
  });

  test('carries the check-gated connection receipts, so a faulted binding is not reported runnable', () => {
    const gated = new Map([['anthropic-main', 'failed' as const]]);
    const context = contextWith({
      agents: [],
      specs: {},
      connections: [twoConnections[0]],
    }) as ConfigureRuntimeRoutesContext & {
      connectionService: { checkGatedModelConnectionIds: () => unknown };
    };
    context.connectionService.checkGatedModelConnectionIds = () => gated;

    // `/api/boot`'s catalog omitted this argument entirely, so it reported an
    // agent bound to a faulted connection as runnable. DL9: the SENTENCE, not
    // merely "some reason" — a reader that refused for an unrelated cause would
    // have satisfied `not.toBeNull()`.
    expect(
      createStationEngineAvailabilityReader(context)({
        name: 'Station',
        model: 'anthropic/opus',
      } as never),
    ).toBe(
      "Provider 'anthropic-main' was refused by its service at its " +
        'last check. Fix its settings and test it again in Customize › Providers.',
    );
  });
});

/**
 * An Agent bound to a model connection saved with no server URL cannot run: the
 * relay refuses its turn. Readiness has to say the same, in the same words,
 * wherever it is asked — otherwise Starter Work starts, the execution target is
 * admitted, and the first turn is the first the person hears of it.
 */
describe('an Agent bound to a connection with no address is not ready', () => {
  const noAddress = {
    id: 'proxy',
    name: 'Office proxy',
    type: 'openai-compat',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl: '', models: ['m'] },
  };
  const addressed = {
    ...noAddress,
    config: { baseUrl: 'http://models.example/v1', models: ['m'] },
  };
  const bound = {
    name: 'Bound',
    model: 'm',
    execution: { modelConnectionId: 'proxy' },
  };
  const unbound = { name: 'Unbound', model: 'm' };
  const REASON =
    "This Agent is set to use the provider 'Office proxy'. This connection has no server URL. Add one, turn the connection off, or delete it.";

  function contextFor(connection: unknown, specs: Record<string, unknown>) {
    return contextWith({
      agents: Object.keys(specs).map((slug) => ({ slug })),
      specs,
      connections: [connection],
      defaultLLMProvider: 'proxy',
    });
  }

  test('the availability reader names the bound connection', () => {
    const read = createStationEngineAvailabilityReader(
      contextFor(noAddress, { bound }),
    );
    expect(read(bound as never)).toBe(REASON);
  });

  test('the same Agent is ready once the connection has an address', () => {
    const read = createStationEngineAvailabilityReader(
      contextFor(addressed, { bound }),
    );
    expect(read(bound as never)).toBeNull();
  });

  test('an unbound Agent is judged where its default is chosen, not here', () => {
    const read = createStationEngineAvailabilityReader(
      contextFor(noAddress, { unbound }),
    );
    expect(read(unbound as never)).toBeNull();
  });

  test('Starter Work readiness refuses it with that reason', async () => {
    await expect(
      checkStarterAgentReadiness(contextFor(noAddress, { bound }), 'bound'),
    ).resolves.toEqual({ state: 'unavailable', reason: REASON });
    await expect(
      checkStarterAgentReadiness(contextFor(addressed, { bound }), 'bound'),
    ).resolves.toEqual({ state: 'ready', agentId: 'bound' });
  });

  test('execution-target admission marks it unavailable with that reason', async () => {
    const agent = await readExecutionTargetAgent(
      contextFor(noAddress, { bound }),
      'bound',
    );
    expect(agent).toMatchObject({
      available: false,
      unavailableReason: REASON,
    });
    expect(
      await readExecutionTargetAgent(contextFor(addressed, { bound }), 'bound'),
    ).not.toHaveProperty('available');
  });

  test('a binding with no model selector still names the connection, as the relay does', async () => {
    // Saved with a binding and no model: the model selector is missing too,
    // but the relay names the connection first, so readiness must as well.
    const bare = { ...noAddress, config: { baseUrl: '' } };
    const boundNoModel = {
      name: 'Bound, no model',
      execution: { modelConnectionId: 'proxy' },
    };
    const context = contextFor(bare, { 'bound-no-model': boundNoModel });
    expect(
      createStationEngineAvailabilityReader(context)(boundNoModel as never),
    ).toBe(REASON);
    await expect(
      checkStarterAgentReadiness(context, 'bound-no-model'),
    ).resolves.toEqual({ state: 'unavailable', reason: REASON });
    expect(
      await readExecutionTargetAgent(context, 'bound-no-model'),
    ).toMatchObject({ available: false, unavailableReason: REASON });
  });
});
