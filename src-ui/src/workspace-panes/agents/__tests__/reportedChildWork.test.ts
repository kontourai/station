/**
 * The one merge every subagent list reads: the window's live registry,
 * completed by what each session's own record reports. Observed wins, except
 * that a child never reads as running after either source saw it end.
 */

import {
  type ChildWorkItem,
  type ChildWorkRegistryState,
  childWorkKey,
} from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { expect, test } from 'vitest';
import { withReportedChildWork } from '../reportedChildWork';

type Session = Pick<OrchestrationSessionSummary, 'childWork'>;

function child(overrides: Partial<ChildWorkItem> = {}): ChildWorkItem {
  return {
    producer: 'engine-subagent',
    reporterThreadId: 'exec-1',
    childId: 'sub-1',
    status: 'running',
    title: 'Survey the repo',
    ...overrides,
  };
}

function registry(...items: ChildWorkItem[]): ChildWorkRegistryState {
  return {
    items: Object.fromEntries(items.map((item) => [childWorkKey(item), item])),
    notReported: { 'exec-other': 'Not mapped yet.' },
  };
}

function reported(
  running: ChildWorkItem[],
  settled: ChildWorkItem[] = [],
): Session {
  return {
    childWork: {
      children: {
        observability: 'reported',
        observedAt: '2026-09-24T00:00:00.000Z',
        running,
        settled,
      },
    },
  };
}

const KEY = childWorkKey(child());

test('a child only the session reports is added beside what the window saw', () => {
  const seen = child({ childId: 'sub-seen', title: 'Seen live' });
  const base = registry(seen);
  const merged = withReportedChildWork(base, [
    reported([child()], [child({ childId: 'sub-done', status: 'completed' })]),
  ]);
  expect(Object.keys(merged.items)).toEqual([
    childWorkKey(seen),
    KEY,
    childWorkKey(child({ childId: 'sub-done' })),
  ]);
  expect(merged.items[KEY]?.title).toBe('Survey the repo');
  // The rest of the registry is carried over, and the input is not mutated.
  expect(merged.notReported).toEqual(base.notReported);
  expect(Object.keys(base.items)).toEqual([childWorkKey(seen)]);
});

test('observed running and reported settled: the settle wins', () => {
  const merged = withReportedChildWork(registry(child()), [
    reported([], [child({ status: 'completed', title: 'Survey done' })]),
  ]);
  expect(merged.items[KEY]?.status).toBe('completed');
  expect(merged.items[KEY]?.title).toBe('Survey done');
});

test('observed settled and reported running: the observed settle is kept', () => {
  const observed = child({ status: 'failed', title: 'Observed failure' });
  const merged = withReportedChildWork(registry(observed), [
    reported([child({ title: 'Stale report' })]),
  ]);
  expect(merged.items[KEY]).toBe(observed);
});

test('both running: the observed item is kept', () => {
  const observed = child({ progress: 'Live progress' });
  const merged = withReportedChildWork(registry(observed), [
    reported([child({ progress: 'Reported progress' })]),
  ]);
  expect(merged.items[KEY]).toBe(observed);
  expect(merged.items[KEY]?.progress).toBe('Live progress');
});

test('with nothing new reported the registry itself is returned', () => {
  const base = registry(child());
  // No sessions, a session without a report, a refusal, and a report of
  // only what the window already holds: none of them changes anything.
  expect(withReportedChildWork(base, [])).toBe(base);
  expect(
    withReportedChildWork(base, [
      {},
      {
        childWork: {
          children: { observability: 'not-reported', reason: 'Not mapped.' },
        },
      },
      reported([child()]),
    ]),
  ).toBe(base);
});
