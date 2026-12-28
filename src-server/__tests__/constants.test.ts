import { describe, expect, test } from 'vitest';
import {
  DEFAULT_MAX_STEPS,
  resolveMaxSteps,
  resolveStationRunMaxSteps,
} from '../constants.js';

describe('resolveMaxSteps', () => {
  test('uses the finite VoltAgent fallback when no cap is configured', () => {
    expect(resolveMaxSteps({})).toBe(DEFAULT_MAX_STEPS);
    expect(DEFAULT_MAX_STEPS).toBe(200);
  });

  test('uses an agent’s own cap and ignores retired Station limits', () => {
    const previous = { runtime: 'voltagent', defaultMaxTurns: 7 } as const;
    expect(resolveStationRunMaxSteps(previous, { specMaxSteps: 5 })).toBe(5);
    expect(resolveStationRunMaxSteps(previous)).toBe(DEFAULT_MAX_STEPS);
    expect(
      resolveStationRunMaxSteps(previous, { builtin: true }),
    ).toBeUndefined();
    expect(resolveStationRunMaxSteps({ runtime: 'strands' })).toBeUndefined();
    expect(resolveMaxSteps({ specMaxSteps: null })).toBe(DEFAULT_MAX_STEPS);
    expect(resolveMaxSteps({ specMaxSteps: 0 })).toBe(DEFAULT_MAX_STEPS);
  });
});
