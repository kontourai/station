import {
  type AttentionItem,
  attentionProjectCounts,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import { describe, expect, test } from 'vitest';
import type { HomeLaneItem } from '../../../views/home/home-lane-model';
import { collectNeeds, signInChats, waitsElsewhere } from '../needs-model';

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

const asks = (thread: string, extra: Partial<AttentionItem> = {}) =>
  attention({
    id: `needs_input:${thread}`,
    kind: 'needs_input',
    title: `Asked in ${thread}`,
    sessionId: thread,
    source: { threadId: thread },
    ...extra,
  } as Partial<AttentionItem>);

describe('what needs the person', () => {
  test("is the bell's number, whatever else waits on the page", () => {
    const items = [
      attention({}),
      asks('question', { projectSlug: 'web' }),
      asks('permission', { id: 'approval:1', kind: 'approval' } as never),
      attention({
        id: 'automation-stopped:Paused',
        kind: 'automation-stopped',
        title: 'Morning triage',
        source: { jobName: 'triage' },
      } as Partial<AttentionItem>),
      // Not asked of anybody, or dealt with.
      attention({ id: 'f', kind: 'session-failed' } as Partial<AttentionItem>),
      asks('seen', { acknowledgedAt: 'x' } as Partial<AttentionItem>),
      asks('later', { snoozedUntil: 'x' } as Partial<AttentionItem>),
    ];
    const needs = collectNeeds({
      lanes: lanes([
        waiting('question'),
        waiting('permission'),
        waiting('blocked', { kind: 'task', kindLabel: 'Task · Blocked' }),
        waiting('there', { environmentId: 'e1', environmentLabel: 'Studio' }),
      ]),
      attention: items,
      projectNames: names,
    });
    expect(needs).toHaveLength(items.filter(isNeedsYouAttentionItem).length);
    // What stops an agent comes first; a decision is only opened from here.
    expect(needs.map(({ title, action }) => [title, action])).toEqual([
      ['Kitchen iPad asks to connect', 'Review'],
      ['permission', 'Review'],
      ['question', 'Answer'],
      ['Morning triage', 'See why'],
    ]);
    expect(
      needs.filter(({ target }) => 'work' in target).map(({ place }) => place),
    ).toEqual(['Web', 'Web']);
    // Beside the Projects stands the same number, less what has no Project.
    expect([...attentionProjectCounts(items).values()]).toEqual([1]);
  });

  test('says what is asked, and the chat as every list names it', () => {
    const [need] = collectNeeds({
      lanes: lanes([waiting('question')]),
      attention: [asks('question')],
      projectNames: names,
    });
    expect(need).toMatchObject({
      key: 'question',
      title: 'question',
      place: 'Web',
      by: 'Claude Code',
      what: 'Needs an answer',
    });
  });

  test('a stopped Flow run is one row that opens the run', () => {
    const openHref = '/projects/web/flow-console?run=run.1';
    const [need] = collectNeeds({
      lanes: lanes([]),
      attention: [
        attention({
          id: 'gate-exception:web:run.1:verify',
          kind: 'gate-exception',
          title: 'Release stopped at “Verify”',
          openHref,
          projectSlug: 'web',
          source: { runId: 'run.1', gateId: 'verify', projectSlug: 'web' },
        } as Partial<AttentionItem>),
      ],
      projectNames: names,
    });
    expect(need).toMatchObject({
      title: 'Release stopped at “Verify”',
      place: 'Web',
      what: 'Needs a decision',
      action: 'Review',
      target: { attention: { openHref } },
    });
  });

  test('two requests of one chat are two rows, each with its own words', () => {
    const titles = collectNeeds({
      lanes: lanes([waiting('chat')]),
      attention: [
        asks('chat', { id: 'a', title: 'Delete the branch?' }),
        asks('chat', { id: 'b', title: 'Which region?' }),
      ],
      projectNames: names,
    }).map(({ title }) => title);
    expect(titles).toEqual(['Delete the branch?', 'Which region?']);
  });

  test('an ended sign-in is the engine’s, not the chat’s it stopped last, and comes first', () => {
    const stopped = attention({
      id: 'session-failed:chat',
      kind: 'session-failed',
      title: 'Fix the login redirect',
      projectSlug: 'web',
      engine: 'codex',
      signInNeeded: true,
      source: { threadId: 'chat' },
      earlierFailureThreadIds: ['before'],
    } as Partial<AttentionItem>);
    const needs = collectNeeds({
      lanes: lanes([waiting('chat')]),
      attention: [asks('other'), stopped],
      projectNames: names,
    });
    expect(needs).toHaveLength(2);
    expect(needs[0]).toMatchObject({
      kind: 'sign-in',
      title: 'Codex needs a sign-in',
      place: "Agents on it can't work",
      action: 'Sign in',
      engine: { id: 'codex', name: 'Codex' },
      target: { attention: stopped },
    });
    expect([...signInChats([stopped, asks('other')])]).toEqual([
      'chat',
      'before',
    ]);
  });

  test('a question left on a Task stands at the Task, its run’s request at the chat', () => {
    const lane = lanes([
      waiting('task', {
        kind: 'task',
        title: 'Move the shop',
        taskSessionId: 'run',
      }),
      waiting('run', { title: 'Moving the shop' }),
    ]);
    const needs = collectNeeds({
      lanes: lane,
      attention: [
        attention({
          id: 'task-question:tier',
          kind: 'task-question',
          title: 'Which tier?',
          sessionId: 'run',
          source: { taskId: 'task', key: 'tier', version: 1 },
        } as Partial<AttentionItem>),
        asks('run'),
      ],
      projectNames: names,
    });
    expect(needs.map(({ title, action }) => [title, action])).toEqual([
      ['Move the shop', 'Answer'],
      ['Moving the shop', 'Answer'],
    ]);
    expect(
      needs.map(({ target }) => 'work' in target && target.work.id),
    ).toEqual(['task', 'run']);
  });

  test('until the bell has answered, the chats that wait stand for it', () => {
    const needs = collectNeeds({
      lanes: lanes([
        waiting('question'),
        waiting('blocked', { kind: 'task', kindLabel: 'Task · Blocked' }),
      ]),
      projectNames: names,
    });
    expect(needs.map(({ title }) => title)).toEqual(['question']);
  });
});

test('chats that wait on another Station are counted there, by its name', () => {
  const studio = { environmentId: 'e1', environmentLabel: 'Studio Mac' };
  expect(
    waitsElsewhere([
      waiting('here'),
      waiting('a', studio),
      waiting('b', studio),
      waiting('c', { environmentId: 'e2', environmentLabel: 'Build box' }),
    ]).map(({ name, chats }) => [name, chats.length]),
  ).toEqual([
    ['Studio Mac', 2],
    ['Build box', 1],
  ]);
});
