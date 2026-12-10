import { expect, test } from 'vitest';
import {
  type CoordinatorClientObservation,
  coordinatorObservationFits,
} from '../coordinator.js';

test('the Coordinator observation cap counts serialized UTF-8 bytes, including escaping', () => {
  const observation: CoordinatorClientObservation = {
    capturedAt: '2026-12-08T00:00:00Z',
    omittedCount: 0,
    visibleTasks: [],
    openApprovals: { count: 0, ids: [] },
    activeRuns: [],
    visibleBoards: [],
    route: { path: '/' },
  };
  const room = 16_384 - JSON.stringify(observation).length;
  const exactLimit = {
    ...observation,
    route: {
      path: `/${'é'.repeat(Math.floor(room / 2))}${'x'.repeat(room % 2)}`,
    },
  };
  expect(coordinatorObservationFits(exactLimit)).toBe(true);
  expect(
    coordinatorObservationFits({
      ...exactLimit,
      route: { path: `${exactLimit.route.path}"` },
    }),
  ).toBe(false);
});
