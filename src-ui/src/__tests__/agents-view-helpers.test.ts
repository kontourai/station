import { describe, expect, test } from 'vitest';
import { agentFixRoute } from '../components/AgentReadinessCell';

describe('agent readiness repairs', () => {
  test('routes each server fix kind to its one repair destination', () => {
    expect(
      agentFixRoute({
        unavailableFix: { kind: 'model-connection' },
      }),
    ).toBe('models');
    expect(
      agentFixRoute({
        unavailableFix: { kind: 'engine-disabled' },
      }),
    ).toBe('enable');
    expect(
      agentFixRoute({
        unavailableFix: { kind: 'cli-missing' },
      }),
    ).toBe('engines');
    // Nothing bound, nothing named: no route, so no guessed "Set up".
    expect(
      agentFixRoute({
        unavailableFix: { kind: 'policy' },
      }),
    ).toBeUndefined();
  });

  test('a prose change never changes the repair route', () => {
    const agent = { unavailableFix: { kind: 'connection-broken' as const } };
    expect(
      agentFixRoute({ ...agent, unavailableReason: 'A model is disabled.' }),
    ).toBe('engines');
    expect(
      agentFixRoute({ ...agent, unavailableReason: 'Anything else.' }),
    ).toBe('engines');
    expect(agentFixRoute({ unavailableFix: { kind: 'none' } })).toBeUndefined();
  });
});
