import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { describe, expect, test } from 'vitest';
import type { HomeLaneItem } from '../../../views/home/home-lane-model';
import type { WorkFactsById } from '../../../views/home/work-facts';
import {
  attentionNeeds,
  collectNeeds,
  needRows,
  taskNeedRows,
} from '../needs-model';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const minutes = (count: number) => NOW - count * 60_000;

const work = (id: string, extra: Partial<HomeLaneItem> = {}): HomeLaneItem =>
  ({
    id,
    stableId: id,
    kind: 'orchestration',
    kindLabel: 'Session',
    title: id,
    projectLabel: 'Web',
    projectSlug: 'web',
    agentLabel: 'Claude Code',
    modelLabel: '',
    updatedAt: minutes(10),
    lifecycleLabel: 'Recent',
    orchestrationThreadId: id,
    ...extra,
  }) as HomeLaneItem;
const waiting = (id: string, extra: Partial<HomeLaneItem> = {}) =>
  work(id, { lifecycleLabel: 'Needs attention', ...extra });
const facts = (entries: Record<string, 'approval' | 'answer'>) =>
  new Map(
    Object.entries(entries).map(([id, attention]) => [id, { attention }]),
  ) as unknown as WorkFactsById;
const job = (name: string, extra: Partial<SchedulerJob>): SchedulerJob =>
  ({
    name,
    displayName: name,
    provider: 'built-in',
    prompt: '',
    enabled: true,
    ...extra,
  }) as SchedulerJob;
const attention = (extra: Partial<AttentionItem>): AttentionItem =>
  ({
    id: 'a1',
    kind: 'device-pairing',
    title: 'Kitchen iPad asks to connect',
    body: '',
    createdAt: new Date(minutes(4)).toISOString(),
    updatedAt: new Date(minutes(4)).toISOString(),
    source: { requestId: 'r1' },
    ...extra,
  }) as AttentionItem;
const lanes = (
  needsYou: HomeLaneItem[] = [],
  snoozed: HomeLaneItem[] = [],
) => ({ needsYou, snoozed, now: NOW });
const names = new Map([['web', 'Web']]);

describe('what needs the person', () => {
  test('is one list, with what stops an agent first', () => {
    const needs = collectNeeds({
      lanes: lanes([
        waiting('blocked', {
          kind: 'task',
          kindLabel: 'Task · Marked blocked',
        }),
        waiting('question'),
        waiting('approval'),
      ]),
      workFacts: facts({ question: 'answer', approval: 'approval' }),
      jobs: [
        job('Morning triage', {
          consecutiveFailures: 3,
          lastRun: new Date(minutes(180)).toISOString(),
        }),
      ],
      attention: [attention({})],
      projectNames: names,
    });
    expect(needs.map(({ title, action }) => [title, action])).toEqual([
      ['approval', 'Review'],
      ['Kitchen iPad asks to connect', 'Review'],
      ['question', 'Answer'],
      ['Morning triage failed 3 times in a row', 'See why'],
      ['blocked', 'Open'],
    ]);
    // Whatever asks for a decision is only ever opened from here.
    expect(needs.some(({ action }) => /allow|approve/i.test(action))).toBe(
      false,
    );
  });

  test('says one waiting chat once, however many places know of it', () => {
    const same = attention({
      id: 'a2',
      kind: 'needs_input',
      title: 'Which regions?',
      source: { threadId: 'question' },
    } as Partial<AttentionItem>);
    const needs = collectNeeds({
      lanes: lanes([waiting('question')]),
      attention: [same],
      projectNames: names,
    });
    expect(needs.map(({ title }) => title)).toEqual(['question']);
    // Put off by the person, it is not brought back by the other record.
    expect(
      collectNeeds({
        lanes: lanes([], [waiting('question')]),
        attention: [same],
        projectNames: names,
      }),
    ).toEqual([]);
  });

  test('leaves out what this person cannot decide, or has dealt with', () => {
    expect(
      collectNeeds({
        lanes: lanes(),
        attention: [
          attention({ viewerCanDecide: false } as Partial<AttentionItem>),
          attention({
            id: 'a3',
            acknowledgedAt: 'x',
          } as Partial<AttentionItem>),
        ],
        projectNames: names,
      }),
    ).toEqual([]);
  });

  test('an automation counts while it fails or paused itself, not when a person turned it off', () => {
    const titles = collectNeeds({
      lanes: lanes(),
      jobs: [
        job('Once', { consecutiveFailures: 1 }),
        job('Paused', {
          enabled: false,
          pausedItself: { failures: 5, at: new Date(NOW).toISOString() },
        }),
        job('Off', { enabled: false, consecutiveFailures: 2 }),
        job('Fine', { consecutiveFailures: 0 }),
      ],
      projectNames: names,
    }).map(({ title }) => title);
    expect(titles).toEqual(['Once failed', 'Paused paused itself']);
  });
});

describe('the rows', () => {
  const task = (id: string, extra: Partial<HomeLaneItem> = {}) =>
    waiting(id, {
      kind: 'task',
      kindLabel: 'Task · In review',
      title: 'Retry failed invoices nightly',
      ...extra,
    });
  const created = new Map(
    [
      ['t1', '2026-12-22T09:14:00Z'],
      ['t2', '2026-12-22T11:02:00Z'],
      ['t3', '2026-12-22T13:47:00Z'],
    ].map(([id, taskCreatedAt]) => [id, { taskCreatedAt }]),
  ) as unknown as WorkFactsById;
  const rowsOf = (
    needsYou: HomeLaneItem[],
    childrenById = new Map<string, HomeLaneItem[]>(),
  ) =>
    needRows({
      needs: collectNeeds({
        lanes: lanes(needsYou),
        workFacts: created,
        projectNames: names,
      }),
      lanes: { childrenById, now: NOW },
      workFacts: created,
    });

  test('hold Tasks nobody could tell apart in one, told apart once unfolded', () => {
    const [group, other, ...rest] = rowsOf([
      task('t1'),
      task('t2'),
      task('t3'),
      task('else', { projectSlug: 'app', projectLabel: 'App' }),
    ]);
    expect(rest).toEqual([]);
    expect(other.place).toBe('App');
    expect(group).toMatchObject({
      title: 'Retry failed invoices nightly',
      count: '3 Tasks',
      place: 'Web',
      what: 'In review',
      action: 'Show',
    });
    const members = 'group' in group.target ? group.target.group : [];
    expect(members.map(({ key }) => key)).toEqual(['t3', 't2', 't1']);
    expect(new Set(members.map(({ title }) => title)).size).toBe(3);
    for (const member of members) {
      expect(member.title).toMatch(/^Created \S/);
      expect(member.action).toBe('Review');
    }
  });

  test('never hold a Task whose own chat asks something', () => {
    const rows = rowsOf(
      [task('t1'), task('t2'), task('t3')],
      new Map([['t3', [waiting('asks')]]]),
    );
    expect(rows.map(({ key, count }) => [key, count])).toEqual([
      [expect.any(String), '2 Tasks'],
      ['t3', undefined],
    ]);
  });

  test('a Task without a recorded time keeps its name', () => {
    const [group] = rowsOf([task('a'), task('b')]);
    expect(
      'group' in group.target && group.target.group.map(({ title }) => title),
    ).toEqual(Array(2).fill('Retry failed invoices nightly'));
  });
});

describe('Tasks the Station lists', () => {
  const waitingTask = (id: string, extra: Record<string, unknown> = {}) =>
    attention({
      id: `task-waiting:${id}`,
      kind: 'task-waiting',
      title: 'Retry failed invoices nightly',
      projectSlug: 'web',
      source: { taskId: id },
      waitsFor: 'review',
      state: 'Marked for review',
      openHref: `/tasks/${id}`,
      ...extra,
    } as Partial<AttentionItem>);

  test('are one row when they read the same, which counts each', () => {
    const rows = taskNeedRows(
      attentionNeeds(
        [
          waitingTask('t1', { createdAt: '2026-12-22T09:14:00Z' }),
          waitingTask('t2', { createdAt: '2026-12-22T11:02:00Z' }),
          waitingTask('t3', { waitsFor: 'blocked', state: 'Marked blocked' }),
        ],
        new Set(),
        names,
        NOW,
      ),
      NOW,
    );
    expect(rows).toMatchObject([
      { count: '2 Tasks', place: 'Web', action: 'Show', kind: 'review' },
      { by: 'Task', what: 'Marked blocked', action: 'Open', kind: 'blocked' },
    ]);
    const members = 'group' in rows[0].target ? rows[0].target.group : [];
    expect(members.map(({ key }) => key)).toEqual([
      'attention:task-waiting:t2',
      'attention:task-waiting:t1',
    ]);
  });

  test('are not said twice on Home, which lists the Task itself', () => {
    const needs = collectNeeds({
      lanes: lanes([
        waiting('t1', { kind: 'task', kindLabel: 'Task · Marked blocked' }),
      ]),
      attention: [waitingTask('t1'), waitingTask('t2')],
      projectNames: names,
    });
    expect(needs.map(({ key }) => key).sort()).toEqual([
      'attention:task-waiting:t2',
      't1',
    ]);
  });

  test('leave Home once their broken chat was opened, unless they still wait', () => {
    const broken = waiting('t1', {
      kind: 'task',
      kindLabel: 'Task · Failed',
      lifecycleLabel: 'Failed',
      taskSessionId: 'chat',
    });
    const failure = (extra: Partial<AttentionItem> = {}) =>
      attention({
        id: 'session-failed:chat',
        kind: 'session-failed',
        source: { threadId: 'chat' },
        ...extra,
      } as Partial<AttentionItem>);
    const keys = (items: AttentionItem[]) =>
      collectNeeds({
        lanes: lanes([broken]),
        attention: items,
        projectNames: names,
      }).map(({ key }) => key);
    expect(keys([])).toEqual(['t1']);
    expect(keys([failure()])).toEqual(['t1']);
    expect(keys([failure({ acknowledgedAt: 'x' })])).toEqual([]);
    expect(keys([failure({ acknowledgedAt: 'x' }), waitingTask('t1')])).toEqual(
      ['attention:task-waiting:t1'],
    );
  });
});

test('a failed chat says when its limit resets and how often it failed, before why', () => {
  const [need] = attentionNeeds(
    [
      attention({
        id: 'session-failed:chat',
        kind: 'session-failed',
        body: 'The usage limit was reached.',
        source: { threadId: 'chat' },
        earlierFailureCount: 2,
        failure: {
          kind: 'quota_exhausted',
          retryAfter: new Date(NOW + 3_600_000).toISOString(),
        },
      } as Partial<AttentionItem>),
    ],
    new Set(),
    names,
    NOW,
  );
  expect(need?.place).toMatch(/^Resets .+ · Failed 3 times in this chat · .+/);
});

test('an entry of an unknown kind says what it can on Home', () => {
  const notice = (extra: Record<string, unknown>) =>
    attention({
      id: 'later:1',
      kind: 'notice',
      title: 'Something new',
      source: { kind: 'later' },
      ...extra,
    } as Partial<AttentionItem>);
  expect(
    attentionNeeds(
      [
        notice({ body: 'It waits for you.', projectSlug: 'web' }),
        notice({ id: 'later:2', body: undefined }),
      ],
      new Set(),
      names,
      NOW,
    ),
  ).toMatchObject([
    { place: 'Web', what: 'It waits for you.', action: 'Open' },
    { place: 'Waiting for you', action: 'Open' },
  ]);
});
