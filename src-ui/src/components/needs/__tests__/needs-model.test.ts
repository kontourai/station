import {
  type AttentionItem,
  attentionProjectCounts,
  isNeedsYouAttentionItem,
  needsYou,
} from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { describe, expect, test } from 'vitest';
import type { HomeLaneItem } from '../../../views/home/home-lane-model';
import type { UnsentMessage } from '../../notifications/unsent-messages';
import {
  attentionNeeds,
  collectNeeds,
  needsCount,
  signInChats,
  waitsElsewhere,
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
  test('a question that arrived as an approval is answered, not reviewed', () => {
    const [need] = collectNeeds({
      lanes: lanes([]),
      attention: [
        attention({ asksQuestion: true, title: 'Which meeting point?' }),
      ],
      projectNames: names,
    });
    expect(need).toMatchObject({
      kind: 'answer',
      title: 'Which meeting point?',
      action: 'Answer',
    });
  });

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
      attention({
        id: 'session-failed:broken',
        kind: 'session-failed',
        title: 'Export the invoices',
        source: { threadId: 'broken' },
      } as Partial<AttentionItem>),
      // Dealt with.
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
      ['Export the invoices', 'See why'],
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
      what: 'Question',
    });
  });

  test('a group opens the first matching chat even when its last question names it', () => {
    const first = waiting('first', { orchestrationThreadIds: ['prior'] });
    const later = waiting('later', {
      conversationId: 'chat',
      orchestrationThreadIds: ['prior'],
    });
    const needs = collectNeeds({
      lanes: lanes([first, later]),
      attention: [
        asks('later', { conversationId: 'chat' }),
        asks('prior', { conversationId: 'chat' }),
      ],
      projectNames: names,
    });
    expect(needs.map(({ target }) => target)).toEqual([{ work: first }]);
  });

  test('separate requests that share one row keep their own targets', () => {
    const items = [asks('first'), asks('prior')];
    const needs = collectNeeds({
      lanes: lanes([waiting('first', { orchestrationThreadIds: ['prior'] })]),
      attention: items,
      projectNames: names,
    });
    expect(needs.map(({ target }) => target)).toEqual([
      { attention: items[0] },
      { attention: items[1] },
    ]);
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

  test('however many things are open in a chat, it is one row that names them all', () => {
    const items = [
      asks('chat', { id: 'a', title: 'Which region?' }),
      asks('chat', {
        id: 'b',
        kind: 'approval',
        title: 'Run git push',
      } as never),
      asks('twice', { id: 'c', title: 'Delete the branch?' }),
      asks('twice', { id: 'd', title: 'Which name?' }),
      asks('unknown', { id: 'e', kind: 'approval', title: 'Run rm' } as never),
      asks('unknown', { id: 'f', title: 'Tidy the notes' }),
    ];
    const needs = collectNeeds({
      lanes: lanes([waiting('chat'), waiting('twice')]),
      attention: items,
      projectNames: names,
    });
    expect(needsCount(needs)).toBe(needsYou({ items }).requests);
    expect(
      needs.map(({ title, what, action, several, attention }) => [
        title,
        what,
        action,
        several,
        attention,
      ]),
    ).toEqual([
      ['chat', 'Question · Needs approval', 'Open', true, undefined],
      ['Tidy the notes', 'Needs approval · Question', 'Open', true, undefined],
      ['twice', '2 questions', 'Answer', true, undefined],
    ]);
  });

  test('an ended sign-in is the engine’s, not the chat’s it stopped last, and comes first', () => {
    const stopped = attention({
      id: 'session-failed:chat',
      kind: 'session-failed',
      sessionId: 'chat',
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

  test('a Task question missing its source stays visible without claiming a chat', () => {
    const question = attention({
      kind: 'task-question',
      sessionId: 'run',
      source: undefined,
    });
    const [need] = collectNeeds({
      lanes: lanes(),
      attention: [question],
      projectNames: names,
    });
    expect(need.target).toEqual({ attention: question });
    const counts = needsYou({ items: [question] });
    expect(counts.requests).toBe(1);
    expect(counts.requestsOf(['run'])).toBe(0);
  });

  test('a question left on a Task stands at the Task, unless its chat asks as well', () => {
    const question = attention({
      id: 'task-question:tier',
      kind: 'task-question',
      title: 'Which tier?',
      sessionId: 'run',
      source: { taskId: 'task', key: 'tier', version: 1 },
    } as Partial<AttentionItem>);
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
      attention: [question, asks('run')],
      projectNames: names,
    });
    // One chat works on it, so the two are one thing, at the chat.
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({
      title: 'Moving the shop',
      what: '2 questions',
      target: { work: { id: 'run' } },
    });
    const [alone] = collectNeeds({
      lanes: lane,
      attention: [question],
      projectNames: names,
    });
    expect(alone).toMatchObject({
      title: 'Move the shop',
      target: { work: { id: 'task' } },
    });
  });

  test('an automation counts while it fails or paused itself, not when a person turned it off', () => {
    const titles = collectNeeds({
      lanes: lanes(),
      attention: [
        attention({
          id: 'automation-stopped:Halted',
          kind: 'automation-stopped',
          title: 'Halted needs you',
          source: { jobName: 'Halted' },
          // Put off, it is not back as a failed one.
          snoozedUntil: 'x',
        } as Partial<AttentionItem>),
      ],
      jobs: [
        job('Halted', { consecutiveFailures: 3 }),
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

  test('a cut-off chat says what happened to it in the words of its entry', () => {
    const [need] = collectNeeds({
      lanes: lanes([]),
      attention: [
        asks('one', {
          interrupted: { conversationId: 'one' },
          body: 'Station restarted before you answered.',
        } as Partial<AttentionItem>),
      ],
      projectNames: names,
    });
    expect(need?.what ?? need?.place).toBe(
      'Station restarted before you answered',
    );
  });

  test('chats one restart cut off are one row, which counts each of them', () => {
    const cut = (id: string, restart: string) =>
      asks(id, {
        restart,
        interrupted: { conversationId: id },
      } as Partial<AttentionItem>);
    const items = [
      cut('one', 'first'),
      cut('two', 'first'),
      cut('alone', 'second'),
      // This one also asks something, so it stands by itself.
      cut('more', 'first'),
      asks('more', { id: 'approval:more', kind: 'approval' } as never),
    ];
    const needs = collectNeeds({
      lanes: lanes(['one', 'two', 'alone', 'more'].map((id) => waiting(id))),
      attention: items,
      projectNames: names,
    });
    expect(needsYou({ items }).requests).toBe(4);
    expect(needsCount(needs)).toBe(4);
    expect(needs.map(({ title, action }) => [title, action])).toEqual([
      ['more', 'Open'],
      ['alone', 'Continue'],
      ['2 chats were interrupted', 'Open'],
    ]);
  });

  test('a message this device could not send belongs to its chat, wherever that is listed', () => {
    const message = (
      sessionId: string,
      extra: Partial<UnsentMessage> = {},
    ) => ({
      id: `m:${sessionId}`,
      sessionId,
      text: 'Forty rolls please',
      why: 'Not sent · only on this device',
      at: minutes(3),
      ...extra,
    });
    const unsent = [
      message('quiet'),
      message('quiet', { id: 'second' }),
      message('unknown', { projectSlug: 'web' }),
      message('nowhere'),
    ];
    const rows = (attention?: AttentionItem[]) =>
      collectNeeds({
        lanes: { ...lanes([waiting('asks')]), idle: [work('quiet')] },
        attention,
        unsent,
        projectNames: names,
      }).map(({ title, place, what, action, target }) => [
        title,
        place,
        what,
        action,
        'work' in target ? target.work.id : target,
      ]);
    const why = 'Not sent · only on this device';
    const theirs = [
      ['quiet', 'Web', why, 'Open chat', 'quiet'],
      ['Forty rolls please', 'Web', why, 'Open chat', { chat: 'unknown' }],
      ['Forty rolls please', why, undefined, 'Open chat', { chat: 'nowhere' }],
    ];
    expect(rows([])).toEqual(theirs);
    // Also while the bell has not answered, beside the chats that wait.
    expect(rows().slice(1)).toEqual(theirs);
    expect(rows()[0]?.[0]).toBe('asks');

    // Its row knows which chat holds the message, whatever else it stands for.
    const held = (attention: AttentionItem[], messages: typeof unsent) =>
      collectNeeds({
        lanes: { ...lanes([waiting('asks')]), idle: [work('quiet')] },
        attention,
        unsent: messages,
        projectNames: names,
      }).map(({ title, unsentIn }) => [title, unsentIn]);
    expect(
      held(
        [asks('asks')],
        [message('asks'), message('later', { conversationId: 'quiet' })],
      ),
    ).toEqual([
      ['asks', 'asks'],
      ['quiet', 'quiet'],
    ]);
    expect(held([asks('asks')], [])).toEqual([['asks', undefined]]);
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
      names,
      NOW,
    ),
  ).toMatchObject([
    { place: 'Web', what: 'It waits for you.', action: 'Open' },
    { place: 'Waiting for you', action: 'Open' },
  ]);
});

test('what is wrong is said once, in the title, and the line under it says what to do', () => {
  const rows = attentionNeeds(
    [
      attention({ kind: 'automations-held', title: "2 automations won't run" }),
      attention({
        kind: 'access-tokens-waiting',
        title: 'An access token stopped working',
      }),
      attention({ kind: 'login-owner', title: 'Is sam@example.com you?' }),
    ],
    names,
    NOW,
  );
  expect(rows.map(({ place, action }) => [place, action])).toEqual([
    ['Take over what you want to keep', 'Open'],
    ['Keep or revoke under People', 'Open'],
    ['A Tailscale sign-in used here', 'Answer'],
  ]);
});
