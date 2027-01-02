import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { describe, expect, test } from 'vitest';
import {
  deriveConnectionHealth,
  engineHealthInput,
} from '../connection-health';
import { connectionProblem } from '../connection-problems';

/** An engine Station checked, in the shape `/api/connections/agents` returns. */
function checkedEngine(probe: 'slow' | 'unavailable') {
  return {
    id: 'opencode',
    kind: 'agent',
    type: 'opencode',
    name: 'OpenCode',
    enabled: true,
    status: probe,
    capabilities: ['agent-runtime'],
    config: { acpProbeStatus: probe },
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
  } as unknown as AgentConnectionView;
}

function problemFor(probe: 'slow' | 'unavailable') {
  const health = deriveConnectionHealth(
    engineHealthInput(checkedEngine(probe)),
  );
  return {
    health,
    problem: connectionProblem(health, {
      kind: 'engine',
      id: 'opencode',
      name: 'OpenCode',
      route: '/customize/engines/opencode',
    }),
  };
}

describe('the words a problem gets for the labels the slow-check change added', () => {
  test('a slow engine is named as slow to answer, and still raises a problem with its retry', () => {
    const { health, problem } = problemFor('slow');
    expect(health.label).toBe('Slow to answer');
    expect(health.needsAttention).toBe(true);
    expect(problem?.words).toBe('OpenCode is slow to answer');
    expect(problem?.fix).toMatchObject({ label: 'Connect again' });
  });

  test('an engine whose check failed says it failed its last check', () => {
    const { health, problem } = problemFor('unavailable');
    expect(health.label).toBe('Unavailable');
    expect(health.needsAttention).toBe(true);
    expect(problem?.words).toBe('OpenCode failed its last check');
    expect(problem?.fix).toMatchObject({ label: 'Connect again' });
  });
});
