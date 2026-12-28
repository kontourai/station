import { describe, expect, test } from 'vitest';
import { engineConnectionId } from '../agent-identity';
import { agentEngineValidationFindings } from '../agent-validation';
import {
  acpApprovalControl,
  acpStationApprovalEngine,
  controlPlaneCapableEngineNames,
  deliversAuthoredToolServers,
  ENGINE_CAPABILITY_MATRICES,
  engineControlPlaneCapability,
  externalSessionContinuationSupport,
  resolveBuiltinAgentEngineBinding,
  resolveComposerImageSupport,
  resolveEngineCapabilityMatrix,
  sessionDeliveryChannels,
  UNKNOWN_EXTERNAL_ENGINE_MATRIX,
} from '../engine-capability-matrix';
import { engineDisplayLabel } from '../engine-display';

/**
 * The ACP adapter's declared capabilities, restated here rather than imported:
 * `packages/contracts` is the leaf package every other one imports and must
 * not depend on the station server tree. The station-side test
 * `connection-inspector.test.ts` is what pins the real adapter and the real
 * connection view together; this fixture only has to be a realistic
 * image-capable view for the resolver's own branches.
 */
const ACP_ADAPTER_CAPABILITIES_FIXTURE = [
  'agent-runtime',
  'image-input',
  'session-lifecycle',
  'tool-calls',
  'interrupt',
  'approvals',
  'acp',
] as const;

describe('engine capability matrix', () => {
  test('external continuation declares native support separately from observation and unknown engines', () => {
    expect(externalSessionContinuationSupport('claude')).toEqual({
      state: 'native',
      basis: 'declared',
      requiresSourceAffinity: true,
    });
    expect(externalSessionContinuationSupport('codex')).toEqual({
      state: 'native',
      basis: 'declared',
      requiresSourceAffinity: true,
      boundary: 'completed-turn',
    });
    expect(externalSessionContinuationSupport('future-engine')).toMatchObject({
      state: 'unknown',
      reason: expect.any(String),
    });
    expect(externalSessionContinuationSupport('station')).toMatchObject({
      state: 'unknown',
    });
    // No source lists Muse sessions Station did not start.
    expect(externalSessionContinuationSupport('muse')).toMatchObject({
      state: 'unsupported',
      reason: expect.stringMatching(/Muse sessions it did not start/),
    });
    // ACP sessions are listed read-only; resume is not evidenced to keep history.
    expect(externalSessionContinuationSupport('acp')).toMatchObject({
      state: 'unsupported',
      reason: expect.stringMatching(/no evidence that resuming one keeps/),
    });
  });

  test('sessionDeliveryChannels reproduces the shipped per-engine delivery truth (acp/claude/codex; bedrock/ollama undefined)', () => {
    expect(sessionDeliveryChannels('acp')).toEqual({
      toolServers: true,
      skills: false,
      systemPrompt: false,
    });
    expect(sessionDeliveryChannels('claude')).toEqual({
      toolServers: true,
      skills: true,
      systemPrompt: true,
    });
    expect(sessionDeliveryChannels('codex')).toEqual({
      toolServers: true,
      skills: false,
      systemPrompt: false,
    });
    expect(sessionDeliveryChannels('bedrock')).toBeUndefined();
    expect(sessionDeliveryChannels('ollama')).toBeUndefined();
  });

  describe('station#895 wave C: instructionsInFirstTurn (the systemPrompt fallback, never itself labeled systemPrompt)', () => {
    test('shipped only where systemPrompt has no native channel this wave — muse, codex, acp', () => {
      expect(ENGINE_CAPABILITY_MATRICES.muse.instructionsInFirstTurn).toEqual({
        state: 'session',
        channel: 'first-turn',
      });
      expect(ENGINE_CAPABILITY_MATRICES.codex.instructionsInFirstTurn).toEqual({
        state: 'session',
        channel: 'first-turn',
      });
      expect(ENGINE_CAPABILITY_MATRICES.acp.instructionsInFirstTurn).toEqual({
        state: 'session',
        channel: 'first-turn',
      });
    });

    test('unsupported for every engine with its own native systemPrompt channel, and for the unknown-external fallback', () => {
      expect(
        ENGINE_CAPABILITY_MATRICES.station.instructionsInFirstTurn,
      ).toEqual({ state: 'unsupported' });
      expect(ENGINE_CAPABILITY_MATRICES.claude.instructionsInFirstTurn).toEqual(
        { state: 'unsupported' },
      );
      expect(UNKNOWN_EXTERNAL_ENGINE_MATRIX.instructionsInFirstTurn).toEqual({
        state: 'unsupported',
      });
    });

    test('keys every capability matrix by its canonical EngineId', () => {
      for (const [engineId, matrix] of Object.entries(
        ENGINE_CAPABILITY_MATRICES,
      )) {
        expect(matrix.engineId).toBe(engineId);
      }
    });

    test('cross-check: no shipped matrix entry claims both a native systemPrompt AND the first-turn fallback — the fallback is a genuine fallback, never a second channel', () => {
      for (const [provider, matrix] of Object.entries(
        ENGINE_CAPABILITY_MATRICES,
      )) {
        if (matrix.systemPrompt.state === 'session') {
          expect(
            matrix.instructionsInFirstTurn.state,
            `${provider}: systemPrompt is session but instructionsInFirstTurn is also ${matrix.instructionsInFirstTurn.state}`,
          ).not.toBe('session');
        }
      }
      // And every engine has at least ONE of the two channels, or neither —
      // never a matrix entry claiming a first-turn channel while ALSO
      // claiming systemPrompt native (native already covers it).
      for (const matrix of Object.values(ENGINE_CAPABILITY_MATRICES)) {
        if (matrix.systemPrompt.state === 'native') {
          expect(matrix.instructionsInFirstTurn.state).toBe('unsupported');
        }
      }
    });
  });

  test('resolves default, unknown, and ACP connections', () => {
    expect(resolveEngineCapabilityMatrix()).toBe(
      ENGINE_CAPABILITY_MATRICES.station,
    );
    expect(resolveEngineCapabilityMatrix('bedrock-runtime')).toBe(
      UNKNOWN_EXTERNAL_ENGINE_MATRIX,
    );
    expect(resolveEngineCapabilityMatrix('acp')).toBe(
      ENGINE_CAPABILITY_MATRICES.acp,
    );
    expect(
      resolveEngineCapabilityMatrix('kiro-connection', { type: 'acp' }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.acp);
  });

  test('resolveEngineCapabilityMatrix accepts an engineId-carrying connection (top-level and config-nested), station#1003 Phase B', () => {
    // Top-level engineId (RuntimeConnectionSummary shape).
    expect(
      resolveEngineCapabilityMatrix('bedrock-runtime', {
        engineId: 'station',
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.station);
    expect(
      resolveEngineCapabilityMatrix('codex', {
        type: 'codex',
        engineId: 'codex',
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.codex);
    // A known canonical EngineId is authoritative; connection type is not a
    // second engine identity to reconcile.
    expect(
      resolveEngineCapabilityMatrix('untrusted', {
        type: 'untrusted-runtime',
        config: { engineId: 'codex' },
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.codex);
    expect(
      resolveEngineCapabilityMatrix('contradictory-codex', {
        type: 'codex',
        config: { engineId: 'claude' },
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.claude);
    expect(
      resolveEngineCapabilityMatrix('contradictory-claude', {
        type: 'claude',
        config: { engineId: 'codex' },
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.codex);
    expect(
      resolveEngineCapabilityMatrix('claude', {
        type: 'claude',
        config: { engineId: 'claude' },
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.claude);
    expect(
      resolveEngineCapabilityMatrix('strands-runtime', {
        config: { engineId: 'station' },
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.station);
    // acp is still checked before engineId, so a stale engineId can't
    // override the acp identity.
    expect(
      resolveEngineCapabilityMatrix('kiro-connection', {
        type: 'acp',
        engineId: 'station',
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.acp);
    // A missing engine identity is no longer upgraded from legacy metadata.
    expect(
      resolveEngineCapabilityMatrix('strands-runtime', {
        config: {},
      }),
    ).toBe(UNKNOWN_EXTERNAL_ENGINE_MATRIX);
    expect(
      resolveEngineCapabilityMatrix('codex', {
        type: 'codex',
        config: { engineId: 'codex' },
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.codex);
  });

  test('an acp connection resolves acp regardless of other config (acp is checked first)', () => {
    const staleConnection = {
      type: 'acp',
      config: {},
    };
    expect(
      resolveEngineCapabilityMatrix('kiro-connection', staleConnection),
    ).toBe(ENGINE_CAPABILITY_MATRICES.acp);
  });

  test('an OpenCode connection reads the opencode row only while it projects the opencode engine', () => {
    // Preview on: the inspector projects `engineId: 'opencode'`.
    expect(
      resolveEngineCapabilityMatrix('opencode', {
        type: 'acp',
        config: { engineId: 'opencode' },
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.opencode);
    expect(
      resolveEngineCapabilityMatrix('my-opencode', {
        type: 'acp',
        engineId: 'opencode',
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.opencode);
    // Preview off: the same record projects `acp`, exactly as on the base.
    expect(
      resolveEngineCapabilityMatrix('opencode', {
        type: 'acp',
        config: { engineId: 'acp' },
      }),
    ).toBe(ENGINE_CAPABILITY_MATRICES.acp);
  });

  test('the opencode row states what both of its transports deliver', () => {
    const row = ENGINE_CAPABILITY_MATRICES.opencode!;
    expect(row.engineId).toBe('opencode');
    expect(row).toMatchObject({
      systemPrompt: { state: 'unsupported' },
      instructionsInFirstTurn: { state: 'session', channel: 'first-turn' },
      toolServers: {
        state: 'session',
        channel: 'wire',
        builtinStationControlDelivery: {
          mechanism: 'http-header-token',
          basis: 'runtime_observation',
          observation: 'acp-mcp-http',
        },
      },
      skills: { state: 'unsupported' },
      commands: { state: 'session', channel: 'message-text' },
      modelSelection: { state: 'session', channel: 'wire' },
      // An Agent's session (the only one with a staged policy) runs over ACP.
      toolPolicy: {
        state: 'partial',
        permissionHook: 'requestPermission',
        adapterModule: 'acp-adapter',
      },
      imageInput: {
        state: 'session',
        channel: 'native-content',
        basis: 'runtime_observation',
      },
      midTurnSteer: true,
      subagentObservability: { state: 'declared', signals: ['lifecycle'] },
      subagentControl: { state: 'none' },
    });
    // It is never the unknown-engine matrix the UI hides everything behind.
    expect(row).not.toBe(UNKNOWN_EXTERNAL_ENGINE_MATRIX);
    expect(sessionDeliveryChannels('opencode')).toEqual({
      toolServers: true,
      skills: false,
      systemPrompt: false,
    });
  });

  test("every engine that takes chat text gets the person's commands as finished text; a remote task and an unknown engine do not", () => {
    const commands = Object.fromEntries(
      Object.entries(ENGINE_CAPABILITY_MATRICES).map(([id, matrix]) => [
        id,
        matrix.commands,
      ]),
    );
    const text = { state: 'session', channel: 'message-text' };
    expect(commands).toEqual({
      station: { state: 'native' },
      claude: text,
      codex: text,
      muse: text,
      'copilot-sdk': text,
      acp: text,
      opencode: text,
      'remote-task': { state: 'unsupported' },
    });
    expect(UNKNOWN_EXTERNAL_ENGINE_MATRIX.commands.state).toBe('unsupported');
  });

  test('an unknown external engine resolves to the all-unsupported conservative matrix, never silently editable surfaces', () => {
    const result = resolveEngineCapabilityMatrix('goose-connection', {
      type: 'goose',
      config: {},
    });
    expect(result).toBe(UNKNOWN_EXTERNAL_ENGINE_MATRIX);
    expect(result.systemPrompt).toEqual({ state: 'unsupported' });
    expect(result.toolServers).toEqual({ state: 'unsupported' });
    expect(result.skills).toEqual({ state: 'unsupported' });
    expect(result.commands).toEqual({ state: 'unsupported' });
    expect(result.modelSelection).toEqual({ state: 'unsupported' });
  });

  test('agentEngineValidationFindings names the engine and capability verbatim and returns [] when nothing authored or everything deliverable', () => {
    const codex = ENGINE_CAPABILITY_MATRICES.codex;
    expect(
      agentEngineValidationFindings(
        codex,
        { prompt: true, skills: true, tools: true, commands: true },
        'Codex',
      ),
    ).toEqual([
      {
        capability: 'skills',
        engineId: 'codex',
        message:
          "Codex can't look up your skills by itself. You can still call one with /.",
      },
    ]);
    expect(
      agentEngineValidationFindings(
        codex,
        { prompt: false, skills: false, tools: false, commands: false },
        'Codex',
      ),
    ).toEqual([]);
    expect(
      agentEngineValidationFindings(
        ENGINE_CAPABILITY_MATRICES.station,
        { prompt: true, skills: true, tools: true, commands: true },
        'Station',
      ),
    ).toEqual([]);
  });
});

describe('station#1194: engineControlPlaneCapability (can the engine host station-control?)', () => {
  test('keys on the builtinStationControlDelivery cell the resolver reads — station, claude-code AND codex (#1195) are full; acp (station#1684) is observation-required until its connection is observed', () => {
    // Station: native.
    expect(
      engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.station),
    ).toBe('full');
    // Claude Code: session/subprocess with delivery 'env' (#1157).
    expect(
      engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.claude),
    ).toBe('full');
    // Codex: session/wire with private header delivery (#1195) — capable even
    // though its CHANNEL is the same 'wire' as ACP's; the delivery field is
    // what distinguishes them, exactly as in session-agent-resolution.ts.
    expect(engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.codex)).toBe(
      'full',
    );
    // ACP: session/wire WITH a delivery mechanism (station#1684), but one
    // whose basis is 'runtime_observation' — so with no observation passed
    // the answer is neither 'full' nor 'chat-only'. It is NOT chat-only:
    // saying no here would be a claim about a connection nobody has met.
    expect(engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.acp)).toBe(
      'observation-required',
    );
    // Unknown external engine: unsupported.
    expect(engineControlPlaneCapability(UNKNOWN_EXTERNAL_ENGINE_MATRIX)).toBe(
      'chat-only',
    );
  });

  test('controlPlaneCapableEngineNames() is derived from the same predicate, never a parallel list', () => {
    expect(controlPlaneCapableEngineNames()).toEqual([
      'Station',
      'Claude Code',
      'Codex',
    ]);
    // The derivation, not just today's answer: every name in the list must
    // belong to a matrix entry the predicate calls capable, and every
    // capable entry that can name itself must be in the list. A hardcoded
    // copy string would pass the first assertion above and fail these the
    // moment a cell changed.
    const capable = Object.values(ENGINE_CAPABILITY_MATRICES).filter(
      (matrix) => engineControlPlaneCapability(matrix) === 'full',
    );
    expect(controlPlaneCapableEngineNames().sort()).toEqual(
      capable
        .map((matrix) => engineDisplayLabel(matrix.engineId))
        .filter((name): name is string => name !== null)
        .sort(),
    );
    // No capable engine may be nameless: an engine that can run the built-in
    // assistant but cannot say so would silently vanish from the sentence
    // that tells the user what to connect.
    for (const matrix of capable) {
      expect(engineDisplayLabel(matrix.engineId)).not.toBeNull();
    }
  });

  test('engineDisplayLabel preserves the canonical engine vocabulary', () => {
    // A command-backed connection is shown by its own name ("Kiro"), never
    // by the protocol it speaks; the unknown-engine fallback has nothing
    // honest to call itself. Neither derives 'full' from the matrix ALONE
    // (acp is observation-required since station#1684; the unknown fallback
    // is chat-only), so neither can reach controlPlaneCapableEngineNames() —
    // which deliberately passes no observation because it is a statement
    // about engines, not connections.
    expect(engineDisplayLabel(ENGINE_CAPABILITY_MATRICES.acp.engineId)).toBe(
      'Custom engine',
    );
    expect(
      engineDisplayLabel(UNKNOWN_EXTERNAL_ENGINE_MATRIX.engineId),
    ).toBeNull();
    expect(
      engineDisplayLabel(ENGINE_CAPABILITY_MATRICES.station.engineId),
    ).toBe('Station');
    expect(engineDisplayLabel(ENGINE_CAPABILITY_MATRICES.claude.engineId)).toBe(
      'Claude Code',
    );
    expect(engineDisplayLabel(ENGINE_CAPABILITY_MATRICES.codex.engineId)).toBe(
      'Codex',
    );
    // Attached OpenCode sessions carry the provider id 'opencode' with no
    // capability matrix; they are still named for the engine.
    expect(engineDisplayLabel('opencode')).toBe('OpenCode');
  });

  test('a session channel WITHOUT a delivery mechanism is chat-only regardless of channel name — proves this keys on the delivery field, not a channel or engine list', () => {
    expect(
      engineControlPlaneCapability({
        toolServers: { state: 'session', channel: 'app-home' },
      }),
    ).toBe('chat-only');
    // Even 'subprocess' without a declared delivery mechanism is chat-only:
    // the field the resolver exempts on is the truth, the channel is not.
    expect(
      engineControlPlaneCapability({
        toolServers: { state: 'session', channel: 'subprocess' },
      }),
    ).toBe('chat-only');
    // And ANY channel WITH one is full.
    expect(
      engineControlPlaneCapability({
        toolServers: {
          state: 'session',
          channel: 'app-home',
          builtinStationControlDelivery: {
            mechanism: 'http-header-token',
            basis: 'declared',
          },
        },
      }),
    ).toBe('full');
  });
});

describe('station#1684: the SHIPPED acp cell derives all three states', () => {
  const observedAt = '2026-08-03T00:00:00.000Z';

  test('the cell itself names the mechanism, the basis, and the evidence it requires', () => {
    const cell = ENGINE_CAPABILITY_MATRICES.acp.toolServers;
    expect(cell.state).toBe('session');
    expect(
      cell.state === 'session' ? cell.builtinStationControlDelivery : null,
    ).toEqual({
      mechanism: 'http-header-token',
      basis: 'runtime_observation',
      observation: 'acp-mcp-http',
    });
  });

  test('no observation ⇒ observation-required (never met this connection)', () => {
    expect(engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.acp)).toBe(
      'observation-required',
    );
  });

  test('observed mcpHttp: true ⇒ full', () => {
    expect(
      engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.acp, {
        mcpHttp: true,
        observedAt,
      }),
    ).toBe('full');
  });

  test('observed mcpHttp: false ⇒ chat-only (this CLI said no, which is a different fact from never asking)', () => {
    expect(
      engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.acp, {
        mcpHttp: false,
        observedAt,
      }),
    ).toBe('chat-only');
    // ...and the three answers are genuinely three, not two plus an alias.
    expect(
      new Set([
        engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.acp),
        engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.acp, {
          mcpHttp: true,
          observedAt,
        }),
        engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.acp, {
          mcpHttp: false,
          observedAt,
        }),
      ]).size,
    ).toBe(3);
  });

  test('an observation does NOT move a declared cell — codex ignores it entirely', () => {
    // Guards the inverse mistake: a per-connection observation must not be
    // able to downgrade an engine whose mechanism is statically true.
    expect(
      engineControlPlaneCapability(ENGINE_CAPABILITY_MATRICES.codex, {
        mcpHttp: false,
        observedAt,
      }),
    ).toBe('full');
  });
});

describe('station#1549: the observation-based basis (policy in the cell, evidence on the connection)', () => {
  const observationCell = {
    toolServers: {
      state: 'session',
      channel: 'wire',
      builtinStationControlDelivery: {
        mechanism: 'http-header-token',
        basis: 'runtime_observation',
        observation: 'acp-mcp-http',
      },
    },
  } as const;

  test('a runtime_observation cell derives all THREE states from the same static cell — the third state lives in the codomain, not the matrix', () => {
    // Never observed: not a no (Station has never met this subject) and not
    // a yes (Station cannot know). Its own state.
    expect(engineControlPlaneCapability(observationCell)).toBe(
      'observation-required',
    );
    // Observed yes.
    expect(
      engineControlPlaneCapability(observationCell, {
        mcpHttp: true,
        observedAt: '2026-08-02T00:00:00.000Z',
      }),
    ).toBe('full');
    // Observed no — plain chat-only, the same answer (and therefore the same
    // shipped #1283 copy) as an engine with no mechanism at all.
    expect(
      engineControlPlaneCapability(observationCell, {
        mcpHttp: false,
        observedAt: '2026-08-02T00:00:00.000Z',
      }),
    ).toBe('chat-only');
  });

  test('a declared basis IGNORES the observation entirely — Claude and Codex are byte-identical with or without one', () => {
    for (const matrix of [
      ENGINE_CAPABILITY_MATRICES.claude,
      ENGINE_CAPABILITY_MATRICES.codex,
      ENGINE_CAPABILITY_MATRICES.station,
    ]) {
      const withoutObservation = engineControlPlaneCapability(matrix);
      expect(withoutObservation).toBe('full');
      // Even an observation that says NO cannot demote a declared cell: the
      // mechanism's correctness is a reviewed property of the engine class,
      // not something an ACP handshake has any authority over.
      expect(
        engineControlPlaneCapability(matrix, {
          mcpHttp: false,
          observedAt: '2026-08-02T00:00:00.000Z',
        }),
      ).toBe(withoutObservation);
    }
    // And the converse: an observation cannot PROMOTE a cell with no
    // mechanism at all. Evidence is the second half of a derivation whose
    // first half is a reviewed mechanism; on its own it decides nothing.
    // (station#1684 moved this assertion off ENGINE_CAPABILITY_MATRICES.acp,
    // which now names a mechanism, and onto a synthetic mechanism-less cell —
    // the property under test was never about ACP specifically.)
    expect(
      engineControlPlaneCapability(
        { toolServers: { state: 'session', channel: 'wire' } },
        { mcpHttp: true, observedAt: '2026-08-02T00:00:00.000Z' },
      ),
    ).toBe('chat-only');
  });

  test('station#1684: only reviewed rows carry an observation basis: acp and opencode (whose fallback is ACP), and the two engines that take only the default orchestration tools (#6067)', () => {
    // Slice 1's version of this test asserted that EVERY shipped cell was
    // `declared` — its way of pinning "this slice adds a type and changes no
    // behavior". Slice 2 is the change it was holding the door for, so the
    // successor pins the new fact rather than deleting the guard: an
    // observation basis makes a production surface start consulting
    // evidence, so a cell acquiring one must be a deliberate, reviewed act,
    // not a copy-paste from the entry above it.
    const observationBased: string[] = [];
    for (const [provider, matrix] of Object.entries(
      ENGINE_CAPABILITY_MATRICES,
    )) {
      const cell = matrix.toolServers;
      if (cell.state !== 'session') continue;
      const delivery = cell.builtinStationControlDelivery;
      if (delivery === undefined) continue;
      if (delivery.basis === 'runtime_observation') {
        observationBased.push(provider);
      } else {
        expect(delivery.basis).toBe('declared');
      }
    }
    // `opencode` (round 4): its ACP fallback reads the same live
    // `mcpCapabilities.http` observation as `acp`; its native transport has
    // HTTP MCP by its verified API. `muse` and `copilot-sdk` (#6067): each
    // adapter reads its own engine's observation, for the default
    // orchestration tools only.
    expect(observationBased).toEqual([
      'muse',
      'copilot-sdk',
      'acp',
      'opencode',
    ]);
  });

  describe('#6067: an engine that takes only the default orchestration tools', () => {
    const scoped = ['muse', 'copilot-sdk'] as const;

    test('names the delivery the resolver reads, and the observation its adapter makes', () => {
      expect(ENGINE_CAPABILITY_MATRICES.muse.toolServers).toEqual({
        state: 'session',
        channel: 'wire',
        builtinStationControlDelivery: {
          mechanism: 'http-header-token',
          basis: 'runtime_observation',
          observation: 'muse-session-mcp',
          scope: 'default-tools',
        },
      });
      expect(ENGINE_CAPABILITY_MATRICES['copilot-sdk'].toolServers).toEqual({
        state: 'session',
        channel: 'wire',
        builtinStationControlDelivery: {
          mechanism: 'http-header-token',
          basis: 'runtime_observation',
          observation: 'copilot-session-mcp',
          scope: 'default-tools',
        },
      });
      // The resolver's own question is asked of the same cell.
      for (const engine of scoped)
        expect(sessionDeliveryChannels(engine)?.toolServers).toBe(true);
    });

    test('cannot host the whole server, whatever is observed: never offered for the built-in assistant, never "not checked yet"', () => {
      for (const engine of scoped) {
        const matrix = ENGINE_CAPABILITY_MATRICES[engine];
        expect(engineControlPlaneCapability(matrix)).toBe('chat-only');
        expect(
          engineControlPlaneCapability(matrix, {
            mcpHttp: true,
            observedAt: '2026-12-18T00:00:00.000Z',
          }),
        ).toBe('chat-only');
        expect(
          resolveBuiltinAgentEngineBinding({
            explicitConnectionId: engineConnectionId(engine),
            stationChatReady: false,
            readyExternalEngines: [
              {
                connectionId: engineConnectionId(engine),
                matrix,
                controlPlaneObservation: {
                  mcpHttp: true,
                  observedAt: '2026-12-18T00:00:00.000Z',
                },
              },
            ],
          }),
        ).toBeNull();
      }
      expect(controlPlaneCapableEngineNames()).not.toContain('Muse Code');
    });

    test("does not deliver an Agent's own tool servers, and the editor still says so", () => {
      for (const engine of scoped) {
        const matrix = ENGINE_CAPABILITY_MATRICES[engine];
        expect(deliversAuthoredToolServers(matrix)).toBe(false);
        expect(
          agentEngineValidationFindings(
            matrix,
            { prompt: false, skills: false, tools: true, commands: false },
            'Engine',
          ),
        ).toEqual([
          {
            capability: 'tools',
            engineId: matrix.engineId,
            message: "Engine can't receive tool servers from Station",
          },
        ]);
      }
    });

    test('every other row answers as its state did', () => {
      expect(
        Object.entries(ENGINE_CAPABILITY_MATRICES)
          .filter(([, matrix]) => deliversAuthoredToolServers(matrix))
          .map(([engine]) => engine),
      ).toEqual(['station', 'claude', 'codex', 'acp', 'opencode']);
      expect(deliversAuthoredToolServers(UNKNOWN_EXTERNAL_ENGINE_MATRIX)).toBe(
        false,
      );
    });
  });

  test('resolveBuiltinAgentEngineBinding never optimistically binds an unobserved connection, and binds it the moment evidence says yes', () => {
    const unobserved = {
      connectionId: engineConnectionId('acp-kiro'),
      matrix: {
        ...ENGINE_CAPABILITY_MATRICES.acp,
        ...observationCell,
      },
    };
    // Explicit saved choice + no evidence ⇒ fails safe to Station for THIS
    // resolution; the persisted choice itself is untouched (the caller's
    // input is not mutated).
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: engineConnectionId('acp-kiro'),
        stationChatReady: false,
        readyExternalEngines: [unobserved],
      }),
    ).toBeNull();
    // The unchosen sensible-default branch must not pick it either — a
    // machine whose only ready engine is unobserved resolves to Station.
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: undefined,
        stationChatReady: false,
        readyExternalEngines: [unobserved],
      }),
    ).toBeNull();

    // Evidence arrives on the SAME connection record: the identical
    // persisted choice now resolves, with no user action and no code change.
    const observed = {
      ...unobserved,
      controlPlaneObservation: {
        mcpHttp: true,
        observedAt: '2026-08-02T00:00:00.000Z',
      },
    };
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: engineConnectionId('acp-kiro'),
        stationChatReady: false,
        readyExternalEngines: [observed],
      }),
    ).toEqual(observed);

    // Evidence that says no is a real answer and stays unbound.
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: engineConnectionId('acp-kiro'),
        stationChatReady: false,
        readyExternalEngines: [
          {
            ...unobserved,
            controlPlaneObservation: {
              mcpHttp: false,
              observedAt: '2026-08-02T00:00:00.000Z',
            },
          },
        ],
      }),
    ).toBeNull();
  });

  test('controlPlaneCapableEngineNames() omits an observation-based engine class — the sentence is about engines, and this answer is per-connection', () => {
    // Guards the real surface: the sentence today must not change, and if
    // slice 2's cell flip ever silently added a name to it, this fails.
    expect(controlPlaneCapableEngineNames()).toEqual([
      'Station',
      'Claude Code',
      'Codex',
    ]);
    expect(engineControlPlaneCapability(observationCell)).not.toBe('full');
  });
});

describe('station#1194: resolveBuiltinAgentEngineBinding (rebind + default-selection logic)', () => {
  const claudeEngine = {
    connectionId: engineConnectionId('claude'),
    matrix: ENGINE_CAPABILITY_MATRICES.claude,
  };
  const codexEngine = {
    connectionId: engineConnectionId('codex'),
    matrix: ENGINE_CAPABILITY_MATRICES.codex,
  };
  // The chat-only engine of record since #1195 made codex capable: ACP's
  // bare wire channel has no builtinStationControlDelivery mechanism.
  const acpEngine = {
    connectionId: engineConnectionId('acp-kiro'),
    matrix: ENGINE_CAPABILITY_MATRICES.acp,
  };

  test('AC3 default: Station wins when its own model is chat-ready, regardless of ready external engines', () => {
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: undefined,
        stationChatReady: true,
        readyExternalEngines: [claudeEngine, codexEngine],
      }),
    ).toBeNull();
  });

  test('AC3 default: the single ready CAPABLE external engine wins when Station has no chat-ready model', () => {
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: undefined,
        stationChatReady: false,
        readyExternalEngines: [claudeEngine],
      }),
    ).toEqual(claudeEngine);
  });

  test('owner directive (offer only capable engines): a single ready chat-only engine is NEVER auto-bound — an ACP-only machine resolves to null, not a decorative assistant', () => {
    // ACP's matrix has no builtinStationControlDelivery, so the helper's
    // station-control server cannot be delivered to it. Auto-binding it
    // would register an assistant that responds and cannot do the one thing
    // it exists for.
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: undefined,
        stationChatReady: false,
        readyExternalEngines: [acpEngine],
      }),
    ).toBeNull();
  });

  test('owner directive: a single ready CODEX engine auto-binds — #1195 made it capable, and this is derived from its cell, not a list', () => {
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: undefined,
        stationChatReady: false,
        readyExternalEngines: [codexEngine],
      }),
    ).toEqual(codexEngine);
  });

  test('owner directive: capability also disambiguates — one capable among several ready engines auto-binds the capable one', () => {
    // Pre-filter this is the "2+ ready engines is ambiguous" case; keyed off
    // capability it is not ambiguous at all, because only one of them can
    // actually power the helper.
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: undefined,
        stationChatReady: false,
        readyExternalEngines: [claudeEngine, acpEngine],
      }),
    ).toEqual(claudeEngine);
  });

  test('AC3 default: ambiguous (0 or 2+ ready CAPABLE external engines, no Station model) safely defaults to Station', () => {
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: undefined,
        stationChatReady: false,
        readyExternalEngines: [],
      }),
    ).toBeNull();
    // Two capable engines (e.g. two Claude Code connections) IS genuinely
    // ambiguous — guessing between them would choose for the user.
    const secondClaudeEngine = {
      connectionId: engineConnectionId('claude-2'),
      matrix: ENGINE_CAPABILITY_MATRICES.claude,
    };
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: undefined,
        stationChatReady: false,
        readyExternalEngines: [claudeEngine, secondClaudeEngine],
      }),
    ).toBeNull();
  });

  test('AC2 idempotent/no-clobber: an explicit external choice is sticky even once Station becomes chat-ready', () => {
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: engineConnectionId('claude'),
        stationChatReady: true,
        readyExternalEngines: [claudeEngine],
      }),
    ).toEqual(claudeEngine);
  });

  test('owner directive: an explicit choice of a chat-only engine fails safe to Station for THIS resolution — and starts resolving the moment the cell gains a delivery mechanism', () => {
    // The persisted choice is input, never mutated here — same contract as
    // the dangling-id case. A config naming an ACP connection resolves to
    // Station rather than a decorative assistant…
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: engineConnectionId('acp-kiro'),
        stationChatReady: false,
        readyExternalEngines: [acpEngine],
      }),
    ).toBeNull();
    // …and this is keyed off the capability CELL, not the engine name: the
    // same connection whose cell gains a builtinStationControlDelivery
    // mechanism (exactly how codex went from excluded to offered when
    // #1195 shipped 'url-token') resolves immediately, with no user action
    // and no code change here.
    const capableAcpEngine = {
      connectionId: engineConnectionId('acp-kiro'),
      matrix: {
        ...ENGINE_CAPABILITY_MATRICES.acp,
        toolServers: {
          state: 'session',
          channel: 'wire',
          builtinStationControlDelivery: {
            mechanism: 'http-header-token',
            basis: 'declared',
          },
        } as const,
      },
    };
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: engineConnectionId('acp-kiro'),
        stationChatReady: false,
        readyExternalEngines: [capableAcpEngine],
      }),
    ).toEqual(capableAcpEngine);
  });

  test('AC2 idempotent/no-clobber: an explicit Station choice (null) is sticky even when an external engine is ready', () => {
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: null,
        stationChatReady: false,
        readyExternalEngines: [claudeEngine],
      }),
    ).toBeNull();
  });

  test('re-running with the same explicit input is deterministic (idempotent) — repeated calls never drift', () => {
    const input = {
      explicitConnectionId: engineConnectionId('claude'),
      stationChatReady: true,
      readyExternalEngines: [claudeEngine],
    };
    const first = resolveBuiltinAgentEngineBinding(input);
    const second = resolveBuiltinAgentEngineBinding(input);
    expect(first).toEqual(claudeEngine);
    expect(second).toEqual(first);
  });

  test('a chosen engine that is only not ready keeps the binding, also beside a ready one and a chat-ready Station', () => {
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: engineConnectionId('claude'),
        stationChatReady: true,
        readyExternalEngines: [codexEngine],
        unreadyExternalEngines: [claudeEngine],
      }),
    ).toEqual(claudeEngine);
  });

  test('a chosen engine whose capability only a handshake shows keeps the binding until Station has met it', () => {
    const unmet = {
      connectionId: engineConnectionId('acp-kiro'),
      matrix: ENGINE_CAPABILITY_MATRICES.acp,
    };
    const answeredNo = {
      ...unmet,
      controlPlaneObservation: {
        mcpHttp: false,
        observedAt: '2026-08-01T12:00:00.000Z',
      },
    };
    const resolve = (engine: typeof unmet) =>
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: engine.connectionId,
        stationChatReady: false,
        readyExternalEngines: [],
        unreadyExternalEngines: [engine],
      });
    expect(resolve(unmet)).toEqual(unmet);
    expect(resolve(answeredNo)).toBeNull();
  });

  test('an engine that is not ready is never the unchosen default', () => {
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: undefined,
        stationChatReady: false,
        readyExternalEngines: [],
        unreadyExternalEngines: [claudeEngine],
      }),
    ).toBeNull();
  });

  test('an explicit choice that is turned off or removed fails safe to Station (never binds to a dangling id)', () => {
    expect(
      resolveBuiltinAgentEngineBinding({
        explicitConnectionId: engineConnectionId('claude'),
        stationChatReady: false,
        readyExternalEngines: [],
      }),
    ).toBeNull();
  });
});

describe('built-in engines resolve to their own matrix (#2301)', () => {
  const projected = (engineId: string) => ({
    type: engineId,
    config: { engineId },
  });

  test.each(['claude', 'codex', 'muse'])(
    '%s resolves to its own matrix, not the unknown fallback',
    (engineId) => {
      const result = resolveEngineCapabilityMatrix(
        engineId,
        projected(engineId),
      );
      expect(result).toBe(ENGINE_CAPABILITY_MATRICES[engineId]);
      expect(result).not.toBe(UNKNOWN_EXTERNAL_ENGINE_MATRIX);
    },
  );

  test('a genuinely unknown engineId still falls back, rather than inventing a matrix', () => {
    const result = resolveEngineCapabilityMatrix('mystery', {
      type: 'mystery-runtime',
      config: { engineId: 'mystery' },
    });
    expect(result).toBe(UNKNOWN_EXTERNAL_ENGINE_MATRIX);
  });
});

describe('resolveComposerImageSupport (station#3344)', () => {
  test('Muse declares its delivered image path while unknown engines refuse', () => {
    expect(
      resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.muse),
    ).toEqual({
      attachable: true,
    });
    expect(
      resolveComposerImageSupport(UNKNOWN_EXTERNAL_ENGINE_MATRIX).attachable,
    ).toBe(false);
  });

  test('the Station engine attaches with no connection record at all', () => {
    expect(
      resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.station),
    ).toEqual({ attachable: true });
  });

  // Review HIGH-1: `connection-inspector.ts` hand-builds the ACP connection
  // view, and its capability literal had lost `image-input` while the adapter
  // declared it. Because a present `connectionCapabilities` outranks the cell,
  // that one omission refused every ACP image. This is the resolver-level
  // statement of that defect, so re-introducing it upstream reds here too.
  test('a connection view missing image-input refuses even when the cell declares one', () => {
    expect(
      resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.acp, {
        connectionCapabilities: [
          'agent-runtime',
          'session-lifecycle',
          'tool-calls',
          'interrupt',
          'approvals',
          'acp',
        ],
      }),
    ).toEqual({
      attachable: false,
      refusal: 'This engine cannot see images.',
    });
    expect(
      resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.acp, {
        connectionCapabilities: [...ACP_ADAPTER_CAPABILITIES_FIXTURE],
      }).attachable,
    ).toBe(true);
  });

  describe('a runtime_observation cell reads the live handshake', () => {
    const acpConnection = {
      connectionCapabilities: [...ACP_ADAPTER_CAPABILITIES_FIXTURE],
      connectionLabel: 'Kiro',
    };

    test('observed true attaches, with a caveat until the model is known', () => {
      // OpenCode advertises images engine-wide and then swaps the image for
      // an error text when the selected model cannot read it — so an engine
      // "yes" is not the model's answer.
      expect(
        resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.acp, {
          ...acpConnection,
          observedImagePrompt: true,
          modelLabel: 'big-pickle',
          modelSupportVaries: true,
        }),
      ).toEqual({
        attachable: true,
        caveat:
          "Kiro accepts images, but Station can't confirm big-pickle can read them.",
      });
      expect(
        resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.acp, {
          ...acpConnection,
          observedImagePrompt: true,
          modelSupport: 'yes',
          modelSupportVaries: true,
        }),
      ).toEqual({ attachable: true });
      // An engine serving one provider's models: its "yes" is not noise-worthy.
      expect(
        resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.acp, {
          ...acpConnection,
          observedImagePrompt: true,
          modelLabel: 'kiro-model',
        }),
      ).toEqual({ attachable: true });
    });

    test('observed false refuses, naming the connected engine', () => {
      expect(
        resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.acp, {
          ...acpConnection,
          observedImagePrompt: false,
        }),
      ).toEqual({
        attachable: false,
        refusal: 'Kiro reported that it cannot accept images.',
      });
    });

    test('unobserved attaches — a handshake nobody has run is not a refusal, and says so', () => {
      expect(
        resolveComposerImageSupport(
          ENGINE_CAPABILITY_MATRICES.acp,
          acpConnection,
        ),
      ).toEqual({
        attachable: true,
        caveat:
          'Kiro has not reported whether it accepts images yet. Station checks when you send.',
      });
    });

    test('an observation is ignored by an engine whose cell is `declared`', () => {
      // Claude's image path is a permanent property of the engine class; no
      // handshake speaks for it, so a stray field must not refuse it.
      expect(
        resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.claude, {
          observedImagePrompt: false,
        }),
      ).toEqual({ attachable: true });
    });
  });

  test('a model the catalog reports image-blind outranks a capable engine', () => {
    expect(
      resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.station, {
        modelSupport: 'no',
        modelLabel: 'text-only-model',
      }),
    ).toEqual({
      attachable: false,
      refusal:
        'text-only-model cannot see images. Pick a model that accepts image input.',
    });
    for (const modelSupport of ['yes', 'unknown'] as const) {
      expect(
        resolveComposerImageSupport(ENGINE_CAPABILITY_MATRICES.station, {
          modelSupport,
        }),
      ).toEqual({ attachable: true });
    }
  });

  // The collapse removed the branches that read the deprecated executionClass.
  // These pin what stored connections resolve to now, so the removal is an
  // asserted decision rather than an uncovered one: main asserted this field 12
  // times and the collapse left it asserted nowhere.
  test('legacy executionClass connections resolve without borrowing Station', () => {
    // 'managed' is Station running the agent, which is the default anyway.
    expect(
      resolveEngineCapabilityMatrix(undefined, {
        config: { executionClass: 'managed' },
      } as never),
    ).toBe(ENGINE_CAPABILITY_MATRICES.station);

    // 'connected' names an external engine. Without the read-compat below it
    // reached the final `station` return and reported Station's capabilities
    // for an engine Station does not run.
    expect(
      resolveEngineCapabilityMatrix(undefined, {
        type: 'claude-code',
        config: { executionClass: 'connected' },
      } as never),
    ).not.toBe(ENGINE_CAPABILITY_MATRICES.station);

    // An unrecognised type stays unknown-external rather than falling back.
    expect(
      resolveEngineCapabilityMatrix(undefined, {
        type: 'not-a-known-engine',
        config: { executionClass: 'connected' },
      } as never),
    ).toBe(UNKNOWN_EXTERNAL_ENGINE_MATRIX);
  });
});

describe('subagent capability cells', () => {
  test('every engine declares both subagent cells', () => {
    for (const [key, matrix] of Object.entries(ENGINE_CAPABILITY_MATRICES)) {
      expect(
        matrix.subagentObservability,
        `${key} observability`,
      ).toBeDefined();
      expect(matrix.subagentControl, `${key} control`).toBeDefined();
    }
  });

  test('a `none` cell always says why, so a refusal explains itself', () => {
    for (const [key, matrix] of Object.entries(ENGINE_CAPABILITY_MATRICES)) {
      if (matrix.subagentObservability.state === 'none') {
        expect(
          matrix.subagentObservability.reason.length,
          `${key} observability reason`,
        ).toBeGreaterThan(0);
      }
      if (matrix.subagentControl.state === 'none') {
        expect(
          matrix.subagentControl.reason.length,
          `${key} control reason`,
        ).toBeGreaterThan(0);
      }
    }
  });

  test('a declared observability cell names its evidence and adapter', () => {
    for (const [key, matrix] of Object.entries(ENGINE_CAPABILITY_MATRICES)) {
      const cell = matrix.subagentObservability;
      if (cell.state !== 'declared') continue;
      expect(cell.signals.length, `${key} signals`).toBeGreaterThan(0);
      expect(cell.evidence.length, `${key} evidence`).toBeGreaterThan(0);
      expect(cell.adapterModule, `${key} adapterModule`).toMatch(/\.ts$/);
    }
  });

  /**
   * The module's standing rule, applied to subagents: a control cell is what a
   * client may render a control FROM, so it may only leave `none` when a real
   * path exists. #2486 flipped Codex's cell to `wired` (a real
   * `stopProviderTask` seam, `codex-adapter.ts`) — this test is what made
   * that flip a deliberate act with evidence attached, rather than an
   * aspirational edit, and keeps every OTHER engine's `none` honest.
   */
  test('a wired control cell must carry evidence for each action it claims', () => {
    for (const [key, matrix] of Object.entries(ENGINE_CAPABILITY_MATRICES)) {
      const cell = matrix.subagentControl;
      if (cell.state !== 'wired') continue;
      for (const [action, value] of [
        ['stop', cell.stop],
        ['resume', cell.resume],
      ] as const) {
        if (value.state !== 'available') {
          expect(
            value.reason.length,
            `${key} ${action} reason`,
          ).toBeGreaterThan(0);
          continue;
        }
        expect(
          value.evidence.length,
          `${key} ${action} evidence`,
        ).toBeGreaterThan(0);
        // `model-tool` means only the engine's model can invoke it, so it can
        // never back a per-task control a user presses.
        if (value.invocation === 'model-tool') {
          expect(value.scope, `${key} ${action} scope`).not.toBe('per-task');
        }
      }
    }
  });

  test('an engine that reports nothing cannot claim wired control over it', () => {
    for (const [key, matrix] of Object.entries(ENGINE_CAPABILITY_MATRICES)) {
      if (matrix.subagentObservability.state !== 'none') continue;
      expect(matrix.subagentControl.state, `${key} control`).toBe('none');
    }
  });
});

describe('acpApprovalControl (#3290)', () => {
  test('a command that launches OpenCode is Station-governed', () => {
    for (const command of [
      'opencode',
      '  opencode ',
      '/run/current-system/sw/bin/opencode',
      'C:\\Program Files\\OpenCode\\opencode.exe',
      'opencode.cmd',
    ]) {
      expect(acpStationApprovalEngine(command)).toBe('opencode');
      expect(acpApprovalControl(command)).toBe('station');
    }
  });

  test('external ACP commands use the shared permission-request path', () => {
    for (const command of [
      'agy',
      'kiro-cli',
      'npx',
      'opencode-ai',
      '/usr/bin/opencode/agent',
    ]) {
      expect(acpApprovalControl(command)).toBe('requests');
    }
    for (const command of ['', undefined, null])
      expect(acpApprovalControl(command)).toBe('engine');
  });
});
