import { expect, test } from 'vitest';
import {
  projectWorkLanes,
  WORK_LANE_LABELS,
  type WorkLaneThread,
} from '../work-lanes';

test('groups host-classified work in the five canonical lanes and preserves scoped observations', () => {
  const waiting: WorkLaneThread = {
    id: 'decision',
    lane: 'needsYou',
    title: 'Review patch',
    status: 'Last known: Needs approval',
    repository: 'kontourai/station',
    station: { id: 'west', label: 'Station West' },
    diffStat: {
      insertions: 0,
      deletions: 12,
      observedAt: '2026-12-10T12:00:00Z',
    },
    engine: { id: 'codex', label: 'Codex' },
  };
  const observedAt = Date.parse('2026-12-10T12:01:00Z');
  const work = projectWorkLanes({
    state: 'last-known',
    observedAt,
    settlementAvailable: true,
    threads: [
      waiting,
      {
        id: 'build',
        lane: 'running',
        title: 'Build',
        status: 'Last known: Running',
      },
      {
        id: 'available',
        lane: 'idle',
        title: 'Write docs',
        status: 'Last known: Idle',
      },
      {
        id: 'later',
        lane: 'snoozed',
        title: 'Triage',
        status: 'Last known: Running',
      },
      {
        id: 'done',
        lane: 'settled',
        title: 'Update tools',
        status: 'Last known: Done',
      },
    ],
  });
  expect(Object.values(WORK_LANE_LABELS)).toEqual([
    'Needs you',
    'Running',
    'Idle',
    'Snoozed',
    'Settled',
  ]);
  expect(work).toMatchObject({
    state: 'last-known',
    observedAt,
    settlementAvailable: true,
    lanes: {
      needsYou: [waiting],
      running: [{ id: 'build' }],
      idle: [{ id: 'available' }],
      snoozed: [{ id: 'later' }],
      settled: [{ id: 'done' }],
    },
  });
  expect('lanes' in work && work.lanes.idle[0]).not.toHaveProperty('station');
  expect(projectWorkLanes({ state: 'unavailable' })).toEqual({
    state: 'unavailable',
  });
});
