import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import { describe, expect, test, vi } from 'vitest';
import { createSampleWorkspaceSeed } from './index.js';

const june = new Date('2026-06-15T12:00:00Z');
const january = new Date('2027-01-10T09:30:00Z');

function normalizeTimestamps(value: unknown, anchor: Date): unknown {
  if (typeof value === 'string' && /^[\d-]+T[\d:.]+Z$/.test(value)) {
    return Date.parse(value) - anchor.getTime();
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeTimestamps(item, anchor));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        normalizeTimestamps(item, anchor),
      ]),
    );
  }
  return value;
}

describe('sample workspace seed', () => {
  test('all dates follow the injected clock, including nested history', () => {
    const first = createSampleWorkspaceSeed(june);
    const second = createSampleWorkspaceSeed(january);

    expect(first).toEqual(createSampleWorkspaceSeed(june));
    expect(second).toEqual(createSampleWorkspaceSeed(january));
    expect(normalizeTimestamps(first, june)).toEqual(
      normalizeTimestamps(second, january),
    );
    for (const [seed, now] of [
      [first, june],
      [second, january],
    ] as const) {
      expect(Date.parse(seed.projects[0].createdAt)).toBe(
        now.getTime() - 14 * MS_PER_DAY,
      );
      expect(Date.parse(seed.firstRun.approval.createdAt)).toBeLessThan(
        now.getTime(),
      );
    }
  });

  test.each([june, january])(
    'uses the viewer clock when no date is supplied (%s)',
    (now) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(now);
        expect(createSampleWorkspaceSeed()).toEqual(
          createSampleWorkspaceSeed(now),
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test('every entity and receipt carries a visible sample marker', () => {
    const seed = createSampleWorkspaceSeed(june);
    const messages = seed.sessions.flatMap((session) => session.transcript);
    const entities = [
      seed,
      ...Object.values(seed).filter(Array.isArray).flat(),
      ...seed.sessions.map((session) => session.agent),
      ...messages,
      ...messages.flatMap((message) => message.parts),
      ...seed.reviewReceipts.flatMap((receipt) => receipt.executions),
      ...seed.plans.flatMap((plan) => plan.entries),
      ...Object.values(seed.firstRun.surfaces),
    ];
    for (const entity of entities) {
      expect(entity).toMatchObject({ isSample: true, sampleLabel: 'Sample' });
    }
  });

  test('projects have connected Tasks and transcripts that span Sessions', () => {
    const seed = createSampleWorkspaceSeed(june);
    expect(seed.projects).toHaveLength(3);
    expect(new Set(seed.projects.map((project) => project.id))).toEqual(
      new Set(seed.tasks.map((task) => task.projectId)),
    );
    for (const project of seed.projects) {
      const activityDates = [...seed.tasks, ...seed.sessions]
        .filter((record) => record.projectId === project.id)
        .map((record) => Date.parse(record.updatedAt));
      expect(Date.parse(project.updatedAt)).toBe(Math.max(...activityDates));
    }
    const digest = seed.tasks.find(
      (task) => task.id === seed.firstRun.session.taskId,
    );
    expect(digest?.sessionId).toBe(seed.firstRun.session.threadId);
    expect(
      seed.sessions.filter((session) => session.taskId === digest?.id).length,
    ).toBeGreaterThan(1);
    for (const session of seed.sessions) {
      expect(
        seed.tasks.find((task) => task.id === session.taskId)?.projectId,
      ).toBe(session.projectId);
      expect(session.transcript.map((message) => message.role)).toEqual([
        'user',
        'assistant',
      ]);
      expect(
        session.transcript.every((message) =>
          message.parts.some(
            (part) => part.type === 'text' && part.text?.trim(),
          ),
        ),
      ).toBe(true);
    }
  });

  test('the passing gate and the incomplete review leave the failed requirement blocked', () => {
    const seed = createSampleWorkspaceSeed(june);
    const [pass, failure] = seed.gateReceipts;
    expect(pass).toMatchObject({
      verdict: 'pass',
      gateId: expect.any(String),
      summary: expect.any(String),
    });
    expect(failure).toMatchObject({
      verdict: 'route-back',
      runId: pass.runId,
      nextAction: expect.stringMatching(/restore.+rerun/i),
      routeBackTo: expect.any(String),
    });
    expect(failure.gateId).not.toBe(pass.gateId);
    const session = seed.sessions.find(
      (item) => item.threadId === failure.threadId,
    );
    const task = seed.tasks.find((item) => item.id === session?.taskId);
    expect(task?.status).toBe('blocked');
    expect(session).toMatchObject({
      lifecycleState: 'blocked',
      status: 'ready',
    });

    const [review] = seed.reviewReceipts;
    expect(
      seed.projects.find(
        (project) => project.slug === review.target.projectSlug,
      )?.id,
    ).toBe(task?.projectId);
    expect(review.executions.map((execution) => execution.status)).toEqual([
      'completed',
      'timed-out',
    ]);
    expect(review.findings).toEqual([]);
    expect(review.interpretation).toEqual({
      kind: 'review-findings',
      decision: 'input-only',
      gateVerdict: null,
    });
  });

  test('a pending approval, running plan, and completed delegation are visible in recent history', () => {
    const seed = createSampleWorkspaceSeed(january);
    expect(seed.approvals).toContain(seed.firstRun.approval);
    expect(seed.firstRun.approval).toMatchObject({
      threadId: seed.firstRun.session.threadId,
      requestType: 'approval',
      outcome: 'pending',
    });
    expect(seed.firstRun.session).toMatchObject({
      lifecycleState: 'needs_input',
      status: 'ready',
    });

    const [plan] = seed.plans;
    const [delegation] = seed.delegations;
    const parent = seed.sessions.find(
      (session) => session.threadId === delegation.parent.threadId,
    );
    const child = seed.sessions.find(
      (session) => session.threadId === delegation.childId,
    );
    expect(parent).toMatchObject({
      threadId: plan.threadId,
      lifecycleState: 'running',
      status: 'running',
    });
    expect(child).toMatchObject({
      taskId: parent?.taskId,
      lifecycleState: 'completed',
    });
    expect(child?.agent.slug).not.toBe(parent?.agent.slug);
    expect(delegation.status).toBe('completed');
    expect(plan.method).toBe('plan.updated');
    expect(plan.entries.map((entry) => entry.status)).toEqual([
      'completed',
      'in_progress',
      'pending',
    ]);

    const activityIds = seed.activity.map((entry) => entry.id);
    expect(activityIds).toEqual(
      expect.arrayContaining([
        plan.eventId,
        seed.firstRun.approval.eventId,
        ...seed.gateReceipts.map((receipt) => receipt.eventId),
      ]),
    );
    const dates = seed.activity.map((row) => row.createdAt);
    expect(dates).toEqual([...dates].sort().reverse());
  });
});
