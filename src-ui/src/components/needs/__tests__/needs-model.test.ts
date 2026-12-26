import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { describe, expect, test } from 'vitest';
import type { HomeLaneItem } from '../../../views/home/home-lane-model';
import type { WorkFactsById } from '../../../views/home/work-facts';
import { collectNeeds, needRows } from '../needs-model';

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

  test('says what a chat asks for, never only that it needs the person', () => {
    const what = collectNeeds({
      lanes: lanes([waiting('approval'), waiting('question')]),
      workFacts: facts({ approval: 'approval', question: 'answer' }),
      jobs: [],
      projectNames: names,
    }).map((need) => need.what);
    expect(what).toEqual(['Needs approval', 'Needs an answer']);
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
          attention({
            id: 'a4',
            kind: 'session-failed',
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

test('an automation that paused itself is one row, though the bell knows it too', () => {
  const stopped = attention({
    id: 'automation-stopped:Paused',
    kind: 'automation-stopped',
    title: 'Paused',
    source: { jobName: 'Paused' },
  } as Partial<AttentionItem>);
  const titles = (jobs: SchedulerJob[]) =>
    collectNeeds({
      lanes: lanes(),
      jobs,
      attention: [stopped],
      projectNames: names,
    }).map(({ title }) => title);
  expect(
    titles([
      job('Paused', {
        enabled: false,
        pausedItself: { failures: 5, at: new Date(NOW).toISOString() },
      }),
    ]),
  ).toEqual(['Paused paused itself']);
  // Until the automations have been read, the bell's word stands for it.
  expect(titles([])).toEqual(['Paused']);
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
