import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { describe, expect, test } from 'vitest';
import type { HomeLaneItem } from '../../../views/home/home-lane-model';
import type { WorkFactsById } from '../../../views/home/work-facts';
import { collectNeeds } from '../needs-model';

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
