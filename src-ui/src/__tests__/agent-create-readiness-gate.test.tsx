import { describe, expect, test } from 'vitest';
import { createEngineIsReady } from '../views/agent-editor/agentsViewUtils';

describe('the Create readiness gate (§4)', () => {
  test('a Station-engine create waits on a selectable managed connection', () => {
    expect(
      createEngineIsReady({
        engineKind: 'model',
        stationEngineSelectable: false,
        // A CLI being ready is irrelevant to the engine this agent chose.
        namedCliEngineSelectable: true,
      }),
    ).toBe(false);
    expect(
      createEngineIsReady({
        engineKind: 'model',
        stationEngineSelectable: true,
        namedCliEngineSelectable: false,
      }),
    ).toBe(true);
  });

  test('a CLI create waits on the CLI it named, not on Station', () => {
    expect(
      createEngineIsReady({
        engineKind: 'cli',
        stationEngineSelectable: true,
        namedCliEngineSelectable: false,
      }),
    ).toBe(false);
    expect(
      createEngineIsReady({
        engineKind: 'cli',
        stationEngineSelectable: false,
        namedCliEngineSelectable: true,
      }),
    ).toBe(true);
  });
});
