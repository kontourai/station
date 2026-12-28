import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import type {
  AgentConnectionView,
  ModelConnectionConfig,
} from '@kontourai/station-contracts/tool';

/**
 * The shape `/api/connections/agents` actually returns, built once
 * (archive#3390).
 *
 * Fifteen of seventeen e2e fixtures for that endpoint omitted `setup`, which
 * `AgentConnectionView` requires. The SDK's model-picker projection reads
 * `connection.setup.state`, so those fixtures put the app into a state a real
 * Station never serves: the projection threw, BOTH connection lists came back
 * empty, the composer fell back to raw model ids and the picker rendered
 * disabled — specs then quietly assert against a broken app
 * (archive#3345 records one such triage).
 *
 * The mechanism that stops it recurring is the return type, not this comment:
 * these are annotated with the contract types, and `tsconfig.e2e.json`
 * typechecks `tests/`, so a fixture missing a required field fails
 * `npm run typecheck` rather than passing a test against a degraded app. Use
 * these instead of an inline literal whenever a spec mocks a connections
 * endpoint.
 */
export function agentConnectionFixture(
  overrides: Omit<Partial<AgentConnectionView>, 'id'> & { id: string },
): AgentConnectionView {
  const { id, ...rest } = overrides;
  const matrix = resolveEngineCapabilityMatrix(id, {
    type: rest.type ?? 'claude',
    config: rest.config,
  });
  return {
    id: engineConnectionId(id),
    kind: 'agent',
    type: 'claude',
    name: id,
    enabled: true,
    capabilities: ['agent-runtime'],
    status: 'ready',
    prerequisites: [],
    // The field the whole class of drift was about. A connection the server
    // returns always carries it; `ready` + detected + configured is what an
    // enabled, usable connection reports.
    setup: { state: 'ready', detected: true, configured: true },
    ...rest,
    // The UI reads this canonical field; executionClass/type alone do not bind an engine.
    config: { ...rest.config, engineId: matrix.engineId },
  };
}

export function modelConnectionFixture(
  overrides: Partial<ModelConnectionConfig> & { id: string },
): ModelConnectionConfig {
  return {
    kind: 'model',
    type: 'ollama',
    name: overrides.id,
    enabled: true,
    capabilities: ['llm'],
    config: {},
    status: 'ready',
    prerequisites: [],
    ...overrides,
  };
}

/** Engines on a Station with Git installed and GitHub set up but signed out. */
export const stationToolReads: Readonly<Record<string, unknown>> = {
  '/api/coding/git/ready': { success: true, data: { ready: true } },
  '/api/github-tool': {
    success: true,
    data: { found: 'station', version: '2.108.0', number: 'fixture.1' },
  },
  '/api/projects/repository-providers/github/account': {
    success: true,
    data: { login: null },
  },
};
