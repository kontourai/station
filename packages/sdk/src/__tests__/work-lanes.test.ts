// @vitest-environment jsdom

import { cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, expect, test } from 'vitest';
import { type SDKContextValue, SDKProvider } from '../providers';
import {
  projectWorkLanes,
  useWorkLanes,
  WORK_LANE_LABELS,
  type WorkLaneThread,
} from '../work-lanes';

afterEach(cleanup);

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

test('reads updated host snapshots through the same mounted plugin hook', () => {
  const older: SDKContextValue = {
    apiBase: 'https://station.test',
    contexts: {},
    hooks: {},
  };
  const rows: WorkLaneThread[] = [
    { id: 'all', lane: 'idle', title: 'One chat', status: 'Idle' },
  ];
  const updated: SDKContextValue = {
    ...older,
    workLanes: (projectSlug) =>
      projectWorkLanes({
        state: 'current',
        observedAt: 100,
        settlementAvailable: false,
        threads: rows.filter((row) => !projectSlug || row.id === projectSlug),
      }),
  };
  let value = older;
  const { result, rerender } = renderHook(({ slug }) => useWorkLanes(slug), {
    initialProps: { slug: 'all' },
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(SDKProvider, { value, children }),
  });
  expect(result.current).toEqual({ state: 'unavailable' });
  value = updated;
  rerender({ slug: 'all' });
  expect(result.current).toMatchObject({
    state: 'current',
    lanes: { idle: [{ id: 'all' }] },
  });
  rerender({ slug: 'different-project' });
  expect(result.current).toMatchObject({ lanes: { idle: [] } });
  value = older;
  rerender({ slug: 'all' });
  expect(result.current).toEqual({ state: 'unavailable' });
});
