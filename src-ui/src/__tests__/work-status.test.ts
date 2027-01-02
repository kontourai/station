import {
  deriveTaskLane,
  taskStateLine,
} from '@kontourai/station-contracts/task-lane';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
  TaskRecord,
} from '@kontourai/station-sdk';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  FOLD_FIRST_EVENT_AT,
  FOLD_FIXTURES,
  FOLD_SESSION_CREATED_AT,
} from '../../../tests/helpers/session-summary-fold-fixtures';
import {
  type ChatUIState,
  createDefaultChatState,
} from '../contexts/active-chats-state';
import { formatDuration } from '../utils/relativeTime';
import { loadToolNameWords } from '../utils/tool-name-words';
import { partitionHomeWorkItems } from '../views/home/home-lane-model';
import { loadHomeTaskStatus } from '../views/home/home-task-status-loader';
import {
  buildHomeWorkItems,
  buildOrchestrationItems,
  type HomeWorkItem,
} from '../views/home/home-view-model';
import { buildWorkFacts, type WorkFacts } from '../views/home/work-facts';
import { type WorkLane, workStatus } from '../views/home/work-status';
import { currentExecution } from '../views/project-page/task-run-session';
import { sessionWorkStatus } from '../views/sessions/sessions-lane-model';

/**
 * #3042: one status line per row, chosen by one ladder, and the lane read
 * off the same call.
 *
 * THE SESSION FIXTURES ARE THE SERVER'S OWN FOLD. `FOLD_FIXTURES`
 * (`tests/helpers/session-summary-fold-fixtures.ts`) pairs literal event
 * sequences with the literal summary fields the server produces for them,
 * and `src-server/services/orchestration/__tests__/
 * session-summary-fold-fixtures.test.ts` runs every sequence through the
 * real event store, activity projection and `buildOrchestrationSessionSummary`
 * and requires exact equality. A fold change fails there; nothing here is a
 * hand-written guess at a summary. (This file cannot run the fold itself:
 * `typecheck:ui` does not resolve the server module graph.)
 */

const NOW = Date.parse('2026-09-30T10:01:15.000Z');
// Every sequence's first event, `turn.started`: 1m 12s before NOW.
const TURN_STARTED = FOLD_FIRST_EVENT_AT;

const SILENCE = {
  lastProgressEventAt: '2026-09-30T09:55:15.000Z',
  progressSilence: {
    detectedAt: '2026-09-30T10:00:15.000Z',
    windowMs: 300_000,
    silentSinceEventAt: '2026-09-30T09:55:15.000Z',
    provider: 'claude',
  },
} satisfies OrchestrationSessionSummary['turnProgress'];

/** A folded fixture as the summary the client receives: the fields the fold
 *  test pins, plus the row-identity fields no status code reads. */
function folded(
  name: keyof typeof FOLD_FIXTURES,
  over: Partial<OrchestrationSessionSummary> = {},
): OrchestrationSessionSummary {
  return {
    provider: 'claude',
    threadId: 'T',
    status: 'running',
    createdAt: FOLD_SESSION_CREATED_AT,
    updatedAt: '2026-09-30T10:00:02.000Z',
    controlMode: 'station-owned',
    answerability: { answerable: true },
    isLoaded: true,
    isPersisted: true,
    eventCount: FOLD_FIXTURES[name].events.length,
    ...FOLD_FIXTURES[name].summary,
    ...over,
  };
}

const RUNNING_TOOL = folded('runningTool');
const APPROVAL_IN_OPEN_TURN = folded('approvalInOpenTurn');
const QUESTION_IN_OPEN_TURN = folded('questionInOpenTurn');
const INTERRUPTED = folded('interrupted');
const BLOCKED = folded('blocked');
const TURN_COMPLETED = folded('turnCompleted');
const TURN_CUT_OFF = folded('turnCutOff');
const FAILED = folded('failed');

function rowFor(summary: OrchestrationSessionSummary): {
  item: HomeWorkItem;
  facts: WorkFacts | undefined;
} {
  const items = buildOrchestrationItems([summary], []);
  return {
    item: items[0],
    facts: buildWorkFacts({ items, sessions: [summary] }).get(items[0].id),
  };
}

function statusOf(summary: OrchestrationSessionSummary) {
  const { item, facts } = rowFor(summary);
  const { line, lane, rung } = workStatus(item, NOW, facts);
  return { line, lane, rung };
}

// Durable Tasks are worded by a derivation Home loads once Tasks arrive
// (`home-task-status-loader.test.tsx` covers that wait); these tests read
// the loaded wording.
beforeAll(async () => {
  await loadHomeTaskStatus();
});

it('keeps an armed check-back in Working after its turn settles, without hiding running work or attention', () => {
  const nextWakeUpAt = '2026-09-30T10:10:00.000Z';
  const waiting = rowFor({ ...TURN_COMPLETED, nextWakeUpAt });
  expect(workStatus(waiting.item, NOW, waiting.facts)).toMatchObject({
    word: 'Waiting',
    lane: 'running',
    rung: 'scheduled',
  });
  expect(statusOf({ ...RUNNING_TOOL, nextWakeUpAt })).toEqual(
    statusOf(RUNNING_TOOL),
  );
  expect(statusOf({ ...APPROVAL_IN_OPEN_TURN, nextWakeUpAt })).toEqual(
    statusOf(APPROVAL_IN_OPEN_TURN),
  );
  expect(statusOf(TURN_COMPLETED).lane).not.toBe('running');
});

describe('the status ladder, from real server summaries', () => {
  it('a turn cut off at the output limit reads Cut off, not Done, and still finished', () => {
    expect(statusOf(TURN_CUT_OFF)).toEqual({
      rung: 'cutOff',
      lane: 'finished',
      line: 'Cut off',
    });
    expect(statusOf(TURN_COMPLETED).line).toBe('Idle');
  });

  it('a read, cut-off result of a resumable delegation returns to open work, as Done does', () => {
    const row = rowFor(TURN_CUT_OFF);
    const read = { ...row.item, unread: false };
    const facts = { ...row.facts, resumableDelegationResult: true as const };
    expect(workStatus(read, NOW, facts)).toMatchObject({
      rung: 'cutOff',
      lane: 'idle',
      word: 'Cut off',
    });
    expect(workStatus({ ...read, unread: true }, NOW, facts).lane).toBe(
      'finished',
    );
  });

  it('a running row with a pending approval reads as needs-approval, never as running', () => {
    // The turn really is still open on this summary; the shared attention
    // fold files it as awaiting anyway, and the row follows.
    expect(APPROVAL_IN_OPEN_TURN.hasActiveTurn).toBe(true);
    expect(statusOf(APPROVAL_IN_OPEN_TURN)).toEqual({
      rung: 'approval',
      lane: 'needsYou',
      line: 'Needs approval',
    });
  });

  it('a running row with an open question reads as needs-answer', () => {
    expect(statusOf(QUESTION_IN_OPEN_TURN)).toEqual({
      rung: 'answer',
      lane: 'needsYou',
      line: 'Question',
    });
  });

  it('an approval whose turn was interrupted reads Interrupted, not Needs approval (#3071)', () => {
    // Recovery aborts the dead turn, and that abort settles the request the
    // turn had opened, so the fold no longer re-stamps the session
    // review_pending: nobody can answer an approval a dead process asked.
    const summary = folded('approvalSettledByInterruption');
    expect(summary).toMatchObject({
      lifecycleState: 'needs_input',
      transitionReason: 'runtime_exit',
      pendingReview: false,
      hasActiveTurn: false,
    });
    expect(statusOf(summary)).toMatchObject({
      lane: 'needsYou',
      line: 'Interrupted',
    });
  });

  it('a running turn names its current tool and how long the turn has run', () => {
    expect(statusOf(RUNNING_TOOL)).toEqual({
      rung: 'running',
      lane: 'running',
      line: 'Working · Bash · 1m 12s',
    });
  });

  it('names an engine built-in or another server’s running tool in words', async () => {
    // The phrase tables load after first paint.
    await loadToolNameWords();
    const running = (name: string) => {
      const activity = RUNNING_TOOL.conversationActivity!;
      return statusOf({
        ...RUNNING_TOOL,
        conversationActivity: {
          ...activity,
          runningTools: activity.runningTools!.map((tool) => ({
            ...tool,
            name,
          })),
        },
      }).line;
    };
    expect(running('TodoWrite')).toBe('Working · Updating the plan · 1m 12s');
    expect(running('mcp__github__create_issue')).toBe(
      'Working · Creating issue · 1m 12s',
    );
  });

  it('counts reported child work ahead of the tool line', () => {
    const summary = folded('runningWithChildren');
    expect(summary.conversationActivity?.runningChildWork).toMatchObject({
      count: 3,
      producers: ['engine-subagent'],
    });
    expect(statusOf(summary)).toEqual({
      rung: 'childWork',
      lane: 'running',
      line: '3 sub-agents · 1m 12s',
    });
  });

  it('a run the watchdog marks silent is its own cautionary rung, still in Running', () => {
    // The marker is the real watchdog's: nothing arrived for its 180s window.
    const summary = folded('silentRun');
    expect(summary.turnProgress?.progressSilence).toMatchObject({
      windowMs: 180_000,
      silentSinceEventAt: '2026-09-30T10:00:05.000Z',
    });
    // Read at an instant the marker exists: it was written at 10:03:05,
    // after 180s of nothing since the last progress event at 10:00:05.
    expect(summary.turnProgress?.progressSilence?.detectedAt).toBe(
      '2026-09-30T10:03:05.000Z',
    );
    const sixMinutesSilent = Date.parse('2026-09-30T10:06:05.000Z');
    const silent = rowFor(summary);
    const status = workStatus(silent.item, sixMinutesSilent, silent.facts);
    expect(status).toMatchObject({
      rung: 'quiet',
      lane: 'running',
      tone: 'caution',
      // One number: how long it has been quiet (6m), not the turn's age
      // beside a second count baked into the word.
      line: 'Quiet · 6m 0s',
    });
    // Never drawn as the healthy run it sits beside.
    const healthy = rowFor(RUNNING_TOOL);
    expect(workStatus(healthy.item, NOW, healthy.facts)).toMatchObject({
      rung: 'running',
      tone: 'active',
    });
  });

  it('a turn that ended while its sub-agents kept running reads as running, not Done', () => {
    // Ordinary turns end `idle` (#2540). The session is not finished while
    // the engine still reports children under it.
    const summary = folded('idleWithChildren');
    expect(summary).toMatchObject({
      lifecycleState: 'idle',
      hasActiveTurn: false,
      conversationActivity: { runningChildWork: { count: 2 } },
    });
    expect(statusOf(summary)).toEqual({
      rung: 'childWork',
      lane: 'running',
      line: '2 sub-agents',
    });
    // The Activity list reads the SAME ladder call for the same summary.
    expect(sessionWorkStatus(summary, [], NOW).word).toBe('2 sub-agents');
    // Without the children the same ending is simply done.
    expect(statusOf(TURN_COMPLETED).line).toBe('Idle');
    expect(sessionWorkStatus(TURN_COMPLETED, [], NOW).word).toBe('Idle');
  });

  it('a session nothing was sent to is a Draft', () => {
    const summary = folded('draft');
    expect(summary.draft).toBe(true);
    expect(statusOf(summary)).toEqual({
      rung: 'draft',
      lane: 'drafts',
      line: 'Draft',
    });
  });

  it('an interrupted turn waits on you and says so', () => {
    expect(statusOf(INTERRUPTED)).toEqual({
      rung: 'interrupted',
      lane: 'needsYou',
      line: 'Interrupted',
    });
  });

  it('a blocked session says Blocked and never prints its raw reason', () => {
    const status = statusOf(BLOCKED);
    expect(status).toEqual({
      rung: 'blocked',
      lane: 'needsYou',
      line: 'Blocked',
    });
    expect(status.line).not.toContain('raw adapter text');
  });

  it('a request nothing here can answer is idle and Read only, its basis off the row, even mid-turn', () => {
    const summary = folded('detachedApproval');
    expect(summary.answerability).toMatchObject({
      answerable: false,
      observedBy: 'station-a',
    });
    const { item, facts } = rowFor(summary);
    const status = workStatus(item, NOW, facts);
    expect(status.rung).toBe('unanswerable');
    expect(status.lane).toBe('idle');
    expect(status.line).toBe('Read only');
    expect(status.reason).toBe(item.unanswerableNotice);
    expect(item.unanswerableNotice).toMatch(/observed by station-a/);
    // No kind is recorded for a request nothing here can answer.
    expect(facts?.attention).toBeUndefined();
  });

  it('a failed session carries the reason the server attributed', () => {
    expect(FAILED.terminalAttribution?.detail).toBeTruthy();
    expect(statusOf(FAILED)).toEqual({
      rung: 'failed',
      lane: 'finished',
      line: `Failed · ${FAILED.terminalAttribution?.detail}`,
    });
  });

  it('a finished turn is Done', () => {
    expect(statusOf(TURN_COMPLETED)).toEqual({
      rung: 'done',
      lane: 'finished',
      line: 'Idle',
    });
  });

  it('a stuck earlier execution child does not borrow the current child’s turn', () => {
    // This summary's own fold says a turn is open (it never got a terminal),
    // but the conversation's open turn is on ANOTHER thread. The row is
    // Running by its own fold; it must not show that other turn's tool or
    // clock as its own.
    expect(
      statusOf({
        ...RUNNING_TOOL,
        threadId: 'earlier-child',
        conversationActivity: RUNNING_TOOL.conversationActivity,
      }),
    ).toEqual({ rung: 'running', lane: 'running', line: 'Working' });
  });

  it('a stuck earlier execution child does not borrow the current child’s sub-agents', () => {
    // The conversation's record says three children are running under the
    // CURRENT thread ('T'). An earlier child whose own fold still says a
    // turn is open carries the same record; the count is not its own.
    const current = folded('runningWithChildren');
    expect(current.conversationActivity).toMatchObject({
      currentThreadId: 'T',
      runningChildWork: { count: 3 },
    });
    expect(statusOf(current).line).toBe('3 sub-agents · 1m 12s');
    expect(statusOf({ ...current, threadId: 'earlier-child' })).toEqual({
      rung: 'running',
      lane: 'running',
      line: 'Working',
    });
  });

  it('a remote row reads its own environment’s session, by the id it carries', () => {
    const items = buildHomeWorkItems({
      chats: {},
      sessions: [],
      agents: [],
      remoteEnvironments: [
        {
          environmentId: 'env-1',
          environmentName: 'home-media',
          sessions: [APPROVAL_IN_OPEN_TURN],
        },
      ],
    });
    expect(items[0].id).toBe('remote:env-1:T');
    const facts = buildWorkFacts({
      items,
      // A LOCAL session with the same thread id must not answer for it.
      sessions: [RUNNING_TOOL],
      remoteEnvironments: [
        { environmentId: 'env-1', sessions: [APPROVAL_IN_OPEN_TURN] },
      ],
    });
    expect(workStatus(items[0], NOW, facts.get(items[0].id)).line).toBe(
      'Needs approval',
    );
  });
});

/**
 * The literal table (#3042 acceptance): each state, written out as the item
 * and the facts beside it, pinned to its line, its lane, and the bucket the
 * partition files it in. Every column is a literal; nothing in the expected
 * values is derived from the ladder.
 */
function item(over: Partial<HomeWorkItem>): HomeWorkItem {
  return {
    id: 'a',
    kind: 'orchestration',
    kindLabel: 'Session',
    title: 'Row',
    projectLabel: 'station',
    agentLabel: 'Claude Code',
    modelLabel: 'Opus',
    updatedAt: NOW - 25 * 60_000,
    lifecycleLabel: 'Ready',
    ...over,
  };
}

const ACTIVITY = { turnStartedAt: TURN_STARTED, toolName: 'Bash' };
const OPENED = {
  conversationUpdatedAt: '2026-09-30T09:36:15.000Z',
  acknowledgedAt: Date.parse('2026-09-30T09:36:15.000Z'),
};

const TABLE: ReadonlyArray<
  [
    name: string,
    row: Partial<HomeWorkItem>,
    facts: WorkFacts | undefined,
    line: string,
    lane: WorkLane,
    bucket: string,
  ]
> = [
  [
    'needs approval',
    { lifecycleLabel: 'Needs attention' },
    { attention: 'approval' },
    'Needs approval',
    'needsYou',
    'needsYou',
  ],
  [
    'needs answer',
    { lifecycleLabel: 'Needs attention' },
    { attention: 'answer' },
    'Question',
    'needsYou',
    'needsYou',
  ],
  [
    'waiting on you',
    { lifecycleLabel: 'Needs attention' },
    { attention: 'waiting' },
    'Needs you',
    'needsYou',
    'needsYou',
  ],
  [
    'needs attention with no recorded kind',
    { lifecycleLabel: 'Needs attention' },
    undefined,
    'Needs you',
    'needsYou',
    'needsYou',
  ],
  [
    'queued while offline',
    { lifecycleLabel: 'Needs attention' },
    { attention: 'queued' },
    'Queued to send',
    'needsYou',
    'needsYou',
  ],
  [
    'blocked',
    { lifecycleLabel: 'Needs attention' },
    { attention: 'blocked' },
    'Blocked',
    'needsYou',
    'needsYou',
  ],
  [
    'interrupted',
    { lifecycleLabel: 'Needs attention' },
    { attention: 'interrupted' },
    'Interrupted',
    'needsYou',
    'needsYou',
  ],
  [
    'failed with a reason',
    {
      lifecycleLabel: 'Failed',
      failureNotice: 'rate limit exceeded',
      terminalAt: NOW - 60_000,
    },
    undefined,
    'Failed · rate limit exceeded',
    'finished',
    'recentlyFinished',
  ],
  [
    'failed with none',
    { lifecycleLabel: 'Failed', terminalAt: NOW - 60_000 },
    undefined,
    'Failed',
    'finished',
    'recentlyFinished',
  ],
  [
    'stopped',
    { lifecycleLabel: 'Stopped', terminalAt: NOW - 60_000 },
    undefined,
    'Canceled',
    'finished',
    'recentlyFinished',
  ],
  [
    'elsewhere (nothing here can answer): the basis is the reason, not the line',
    { lifecycleLabel: 'Unanswerable', unanswerableNotice: 'Observed by a.' },
    undefined,
    'Read only',
    'idle',
    'idle',
  ],
  [
    'sub-agents running',
    { lifecycleLabel: 'Running' },
    { activity: { ...ACTIVITY, childWorkCount: 2 } },
    '2 sub-agents · 1m 12s',
    'running',
    'running',
  ],
  [
    'sub-agents still running after their turn ended',
    { lifecycleLabel: 'Running', activeReason: 'background' },
    { activity: { childWorkCount: 2 } },
    '2 sub-agents',
    'running',
    'running',
  ],
  [
    'running a tool',
    { lifecycleLabel: 'Running', activeReason: 'turn' },
    { activity: ACTIVITY },
    'Working · Bash · 1m 12s',
    'running',
    'running',
  ],
  [
    'running, but the watchdog reports no progress',
    { lifecycleLabel: 'Running', activeReason: 'turn', turnProgress: SILENCE },
    { activity: ACTIVITY },
    'Quiet · Bash · 6m 0s',
    'running',
    'running',
  ],
  [
    'running with no facts',
    { lifecycleLabel: 'Running', activeReason: 'turn' },
    undefined,
    'Working',
    'running',
    'running',
  ],
  [
    'background work with no count',
    { lifecycleLabel: 'Running', activeReason: 'background' },
    undefined,
    'Working',
    'running',
    'running',
  ],
  [
    'idle: the row corner carries the time, the line says only Idle',
    { lifecycleLabel: 'Ready' },
    undefined,
    'Idle',
    'idle',
    'idle',
  ],
  [
    'idle with no recorded time',
    { lifecycleLabel: 'Current', updatedAt: 0 },
    undefined,
    'Idle',
    'idle',
    'idle',
  ],
  [
    'draft',
    { lifecycleLabel: 'Draft' },
    undefined,
    'Draft',
    'drafts',
    'drafts',
  ],
  [
    'done and opened',
    { lifecycleLabel: 'Completed', ...OPENED },
    undefined,
    'Idle',
    'finished',
    'settled',
  ],
  [
    'done after the last view: Just finished, with no extra claim on the row',
    {
      lifecycleLabel: 'Completed',
      conversationUpdatedAt: '2026-09-30T09:36:15.000Z',
      acknowledgedAt: NOW - 30 * 60_000,
    },
    undefined,
    'Idle',
    'finished',
    'recentlyFinished',
  ],
  [
    'read-only attached: the engine does not prove the originating app',
    { lifecycleLabel: 'Running', controlMode: 'read-only-attached' },
    undefined,
    'Read only',
    'external',
    'external',
  ],
];

function bucketOf(row: HomeWorkItem): string {
  const partition = partitionHomeWorkItems({
    items: [row],
    now: NOW,
    snoozedUntil: new Map(),
  });
  return Object.entries(partition)
    .filter(([, rows]) => Array.isArray(rows) && rows.includes(row))
    .map(([name]) => name)
    .join(',');
}

describe('the status ladder, state by state', () => {
  it.each(TABLE)('%s', (_name, over, facts, line, lane, bucket) => {
    const row = item(over);
    const status = workStatus(row, NOW, facts);
    expect(status.line).toBe(line);
    expect(status.lane).toBe(lane);
    expect(bucketOf(row)).toBe(bucket);
  });

  it('facts only choose words: no fact moves an item to another lane', () => {
    // The partition files items with no facts in hand, so a fact that could
    // change the lane would let a row and its heading disagree. Every fact,
    // against every label.
    const everyFact: WorkFacts[] = [
      { attention: 'approval' },
      { attention: 'interrupted' },
      { activity: { ...ACTIVITY, childWorkCount: 3 } },
      { attention: 'approval', activity: ACTIVITY },
    ];
    for (const lifecycleLabel of [
      'Needs attention',
      'Failed',
      'Stopped',
      'Running',
      'Current',
      'Ready',
      'Recent',
      'Draft',
      'Unanswerable',
      'Completed',
    ] as const) {
      const row = item({ lifecycleLabel });
      const bare = workStatus(row, NOW).lane;
      for (const facts of everyFact) {
        expect(workStatus(row, NOW, facts).lane).toBe(bare);
      }
    }
    // And a fact its label does not explain changes nothing at all.
    expect(
      workStatus(item({ lifecycleLabel: 'Ready' }), NOW, {
        attention: 'approval',
        activity: ACTIVITY,
      }).line,
    ).toBe('Idle');
  });

  it('a stopped reason and an attached app are reasons, never on the line', () => {
    expect(
      workStatus(
        item({
          lifecycleLabel: 'Stopped',
          failureNotice: 'Stopped by request.',
        }),
        NOW,
      ),
    ).toMatchObject({ line: 'Canceled', reason: 'Stopped by request.' });
    expect(
      workStatus(
        item({ lifecycleLabel: 'Running', controlMode: 'read-only-attached' }),
        NOW,
      ),
    ).toMatchObject({
      line: 'Read only',
      reason: 'Claude Code · Replies unavailable here',
    });
  });

  it('formats a duration in the coarse vocabulary: 12s, then 4m, then 1h 4m', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(42_900)).toBe('42s');
    expect(formatDuration(59_999)).toBe('59s');
    expect(formatDuration(60_000)).toBe('1m 0s');
    expect(formatDuration(72_000)).toBe('1m 12s');
    expect(formatDuration(250_000)).toBe('4m 10s');
    expect(formatDuration(3_599_999)).toBe('59m 59s');
    expect(formatDuration(3_600_000)).toBe('1h');
    expect(formatDuration(3_840_000)).toBe('1h 4m');
    expect(formatDuration(-5)).toBe('0s');
    expect(formatDuration(Number.NaN)).toBe('0s');
  });
});

describe('status facts for chat, task and merged rows', () => {
  const build = (
    chatOver: Record<string, unknown> | null,
    sessions: OrchestrationSessionSummary[] = [],
    tasks: TaskListRecord[] = [],
  ) => {
    const chats: Record<string, ChatUIState> = chatOver
      ? {
          c1: {
            ...createDefaultChatState(),
            title: 'Chat',
            createdAt: NOW - 60_000,
            ...chatOver,
          },
        }
      : {};
    const items = buildHomeWorkItems({ chats, sessions, tasks, agents: [] });
    const facts = buildWorkFacts({ items, chats, sessions, tasks });
    return {
      item: items[0],
      facts: facts.get(items[0].id),
      line: workStatus(items[0], NOW, facts.get(items[0].id)).line,
    };
  };
  const asConversation = (summary: OrchestrationSessionSummary) => ({
    ...summary,
    threadId: 'conv',
    conversationId: 'conv',
    conversationActivity: summary.conversationActivity && {
      ...summary.conversationActivity,
      conversationId: 'conv',
      currentThreadId: 'conv',
    },
  });

  it('a chat holding a pending approval reads as needs-approval', () => {
    expect(build({ pendingApprovals: ['r1'], status: 'sending' }).line).toBe(
      'Needs approval',
    );
  });

  it('an approval the user already answered does not read as needs-approval', () => {
    // Open on the server until `request.resolved`, but it waits on the engine.
    expect(
      build({
        pendingApprovals: ['r1'],
        answeredApprovals: ['r1'],
        status: 'queued',
      }).line,
    ).toBe('Queued to send');
  });

  it('an uncertain message is a flag beside the status, not queued to send (#5398)', () => {
    const built = build({
      status: 'queued',
      outboundQueuedTurns: [
        {
          clientTurnId: 'uncertain',
          content: 'continue',
          createdAt: NOW,
          status: 'may-have-started',
        },
      ],
    });
    expect(built.line).toBe('Idle');
    expect(built.facts?.unconfirmedDelivery).toEqual([
      { chatSessionId: 'c1', clientTurnId: 'uncertain', createdAt: NOW },
    ]);
  });

  it('a send queued while offline reads as queued', () => {
    expect(build({ status: 'queued' }).line).toBe('Queued to send');
  });

  it.each([
    ['todo', 'Task · To do', 'idle', 'idle'],
    ['ready', 'Task · To do', 'idle', 'idle'],
    ['triage', 'Task · To do', 'idle', 'idle'],
    // Who is at work is not known here, so the status stands alone.
    ['in_progress', 'Task · In progress', 'idle', 'idle'],
    ['review', 'Task · Marked for review', 'needsYou', 'waiting'],
    ['verification', 'Task · Marked for review', 'needsYou', 'waiting'],
    ['blocked', 'Task · Marked blocked', 'needsYou', 'blocked'],
    ['done', 'Task · Done', 'finished', 'done'],
    ['canceled', 'Task · Canceled', 'finished', 'stopped'],
  ] as const)(
    'an unassigned %s Task shows Task state without a session lifecycle',
    (status, line, lane, rung) => {
      const task: TaskRecord = {
        id: 'task-1',
        projectId: 'project-alpha',
        title: 'Plan the release',
        status,
        priority: 'normal',
        description: '',
        createdBy: 'user',
        createdAt: '2026-09-30T09:00:00.000Z',
        updatedAt: '2026-09-30T10:00:00.000Z',
      };
      const row = build(null, [], [task]);
      expect(row.item).toMatchObject({
        kind: 'task',
        title: 'Plan the release',
        agentLabel: 'Task',
        taskSessionId: undefined,
      });
      // The fact Home shows to tell Tasks named alike apart.
      expect(row.facts?.taskCreatedAt).toBe(task.createdAt);
      expect(task.createdAt).toBeTruthy();
      expect(workStatus(row.item, NOW, row.facts)).toMatchObject({
        line,
        lane,
        rung,
      });
      // Home partitions without facts; both consumers must name the same state.
      expect(workStatus(row.item, NOW)).toMatchObject({ line, lane, rung });
    },
  );

  it('only a confirmed room request makes an In progress Task with no lead read as started', () => {
    const task: TaskListRecord = {
      id: 'room-task',
      projectId: 'project-alpha',
      title: 'Review the checklist',
      status: 'in_progress',
      priority: 'normal',
      description: '',
      createdBy: 'user',
      createdAt: '2026-09-30T09:00:00.000Z',
      updatedAt: '2026-09-30T10:00:00.000Z',
      workChatConversationIds: ['chat'],
    };
    const row = build(null, [], [{ ...task, hasDispatchedRoomRequest: true }]);
    expect(row.item.taskSessionId).toBeUndefined();
    expect(workStatus(row.item, NOW, row.facts)).toMatchObject({
      line: 'Task · In progress',
      lane: 'idle',
      rung: 'idle',
    });
    expect(workStatus(row.item, NOW).line).toBe('Task · In progress');
  });

  it.each([
    ['in_progress', 1, 'Task · Question', 'needsYou', 'answer'],
    ['todo', 2, 'Task · Question', 'needsYou', 'answer'],
    // The answer is what a person can act on, ahead of the lock.
    ['blocked', 1, 'Task · Question', 'needsYou', 'answer'],
    ['in_progress', 0, 'Task · In progress', 'idle', 'idle'],
    // A finished Task's leftover question asks nobody.
    ['done', 3, 'Task · Done', 'finished', 'done'],
    ['canceled', 1, 'Task · Canceled', 'finished', 'stopped'],
  ] as const)(
    '#4003: a %s Task with %d open Task-memory questions reads %s',
    (status, openQuestionCount, line, lane, rung) => {
      const task: TaskListRecord = {
        id: 'task-1',
        projectId: 'project-alpha',
        title: 'Plan the release',
        status,
        priority: 'normal',
        description: '',
        createdBy: 'user',
        createdAt: '2026-09-30T09:00:00.000Z',
        updatedAt: '2026-09-30T10:00:00.000Z',
        // The Tasks list sends the count only when there is one.
        ...(openQuestionCount ? { openQuestionCount } : {}),
      };
      const row = build(null, [], [task]);
      expect(workStatus(row.item, NOW, row.facts)).toMatchObject({
        line,
        lane,
        rung,
      });
      expect(row.facts?.attention).toBe(
        rung === 'answer' ? 'answer' : undefined,
      );
      // Home partitions without facts; both consumers name the same state.
      expect(workStatus(row.item, NOW)).toMatchObject({ line, lane, rung });
      // And Home's lane model files it in that lane.
      if (lane === 'needsYou' || lane === 'idle') {
        const lanes = partitionHomeWorkItems({
          items: [row.item],
          now: NOW,
          snoozedUntil: new Map(),
          workFacts: new Map(row.facts ? [[row.item.id, row.facts]] : []),
        });
        expect(lanes[lane].map((item) => item.id)).toEqual(['task-1']);
      }
    },
  );

  // #5057: Home used to file a Task by its stored status while the Tasks
  // board derived it from the run; one Task read differently on each.
  describe('Home and the Tasks board agree on a Task', () => {
    const run = (
      overrides: Partial<OrchestrationSessionSummary>,
    ): OrchestrationSessionSummary => ({
      threadId: 'run-a',
      provider: 'claude',
      status: 'ready',
      controlMode: 'station-owned',
      answerability: { answerable: true },
      isLoaded: true,
      isPersisted: true,
      eventCount: 4,
      createdAt: '2026-09-30T09:00:00.000Z',
      updatedAt: '2026-09-30T10:00:00.000Z',
      ...overrides,
    });
    const taskWith = (
      status: TaskRecord['status'],
      sessionId?: string,
    ): TaskListRecord => ({
      id: 'task-1',
      projectId: 'project-alpha',
      title: 'Plan the release',
      status,
      priority: 'normal',
      description: '',
      createdBy: 'user',
      createdAt: '2026-09-30T09:00:00.000Z',
      updatedAt: '2026-09-30T10:00:00.000Z',
      ...(sessionId ? { sessionId } : {}),
    });

    it.each([
      [false, "Task · Repair didn't start"],
      [true, 'Task · Repair stopped'],
    ] as const)('a repair with ran=%s reads %s as blocked', (ran, line) => {
      const task = taskWith('blocked');
      const row = build(
        null,
        [],
        [
          {
            ...task,
            repairStop: { ran, reason: 'other', at: task.updatedAt },
          },
        ],
      );
      const expected = { line, lane: 'needsYou', rung: 'blocked' };
      expect(workStatus(row.item, NOW, row.facts)).toMatchObject(expected);
      expect(workStatus(row.item, NOW)).toMatchObject(expected);
    });

    it.each([
      // A stored "in progress" whose run failed: the board says Failed.
      [
        'in_progress',
        [run({ lifecycleState: 'failed', status: 'error' })],
        'run-a',
        'Task · Failed',
        'needsYou',
        'failed',
      ],
      // A stored "in progress" whose run finished is not Running.
      [
        'in_progress',
        [run({ lifecycleState: 'completed' })],
        'run-a',
        'Task · Agent finished',
        'idle',
        'idle',
      ],
      // A stored "to do" whose run is in flight is Running, not backlog.
      [
        'todo',
        [run({ lifecycleState: 'running', hasActiveTurn: true })],
        'run-a',
        'Task · Claude Code is working',
        'running',
        'running',
      ],
      // The conversation moved on to a later execution: that run decides.
      [
        'in_progress',
        [
          run({ lifecycleState: 'failed', currentSessionId: 'run-b' }),
          run({
            threadId: 'run-b',
            lifecycleState: 'running',
            hasActiveTurn: true,
          }),
        ],
        'run-a',
        'Task · Claude Code is working',
        'running',
        'running',
      ],
      // A run the list does not hold is unread, never Running.
      [
        'in_progress',
        [],
        'run-missing',
        'Task · Run status unavailable',
        'idle',
        'idle',
      ],
      // A run that is blocked wears the lock, as a marked Task does.
      [
        'todo',
        [run({ lifecycleState: 'blocked' })],
        'run-a',
        'Task · Claude Code is blocked',
        'needsYou',
        'blocked',
      ],
      // A stored "blocked" Task whose run asks for an answer asks for it.
      [
        'blocked',
        [run({ lifecycleState: 'needs_input' })],
        'run-a',
        'Task · Claude Code needs your answer',
        'needsYou',
        'answer',
      ],
    ] as const)(
      'a %s Task with its run reads as the board does',
      (status, sessions, sessionId, line, lane, rung) => {
        const task = taskWith(status, sessionId);
        const sessionsById = new Map(
          sessions.map((session) => [session.threadId, session]),
        );
        // The board's own derivation, exactly as `useTaskBoardModel` reads it.
        const board = deriveTaskLane({
          task,
          session: currentExecution(sessionsById, sessionId),
          pullRequests: undefined,
        });
        expect(line).toBe(
          `Task · ${taskStateLine(status, board, 'Claude Code')}`,
        );
        const items = buildHomeWorkItems({
          chats: {},
          sessions: [...sessions],
          tasks: [task],
          agents: [],
        });
        const item = items.find((candidate) => candidate.kind === 'task');
        if (!item) throw new Error('Home dropped the Task');
        const facts = buildWorkFacts({
          items,
          chats: {},
          sessions: [...sessions],
          tasks: [task],
        }).get(item.id);
        expect(workStatus(item, NOW)).toMatchObject({ line, lane, rung });
        expect(workStatus(item, NOW, facts)).toMatchObject({
          line,
          lane,
          rung,
        });
      },
    );

    it('a Task out of fix attempts wears the lock under the board’s word', () => {
      const task: TaskListRecord = {
        ...taskWith('blocked'),
        pullRequestWatchHold: {
          checks: ['build'],
          pullRequest: 'kontourai/alpha#42',
          at: '2026-09-30T10:00:00.000Z',
        },
      };
      const board = deriveTaskLane({
        task,
        session: undefined,
        pullRequests: undefined,
      });
      const [item] = buildHomeWorkItems({
        chats: {},
        sessions: [],
        tasks: [task],
        agents: [],
      });
      expect(workStatus(item!, NOW)).toMatchObject({
        line: `Task · ${board.word}`,
        lane: 'needsYou',
        rung: 'blocked',
      });
    });
  });

  it('a merged chat+session row reads the more urgent kind, only under the label that won', () => {
    // The chat only knows "waiting"; the session knows it is an approval.
    expect(
      build(
        { conversationId: 'conv', orchestrationStatus: 'awaiting-approval' },
        [asConversation(APPROVAL_IN_OPEN_TURN)],
      ),
    ).toMatchObject({ line: 'Needs approval' });
    // The chat holds the approval first-hand; the session summary is stale.
    expect(
      build({ conversationId: 'conv', pendingApprovals: ['r1'] }, [
        asConversation(TURN_COMPLETED),
      ]),
    ).toMatchObject({ line: 'Needs approval' });
    // Nothing is owed: no kind is recorded under a label that is not
    // Needs attention.
    const settled = build({ conversationId: 'conv' }, [
      asConversation(TURN_COMPLETED),
    ]);
    expect(settled.item.lifecycleLabel).not.toBe('Needs attention');
    expect(settled.facts?.attention).toBeUndefined();
    expect(settled.facts?.activity).toBeUndefined();
  });
});

describe('blocking forms from server summaries across work surfaces', () => {
  it.each([false, true])(
    'says Question and retains request precedence with chat=%s',
    (withChat) => {
      // Shaped like the real writer: forms stay a pending review on the server.
      const summary = folded('approvalInOpenTurn', {
        pendingReview: true,
        openRequestIds: ['form'],
        blockingOpenRequestIds: ['form'],
        openRequestKinds: { form: 'input' },
      });
      const chats: Record<string, ChatUIState> = withChat
        ? {
            c1: {
              ...createDefaultChatState(),
              conversationId: summary.threadId,
              orchestrationStatus: 'awaiting-approval' as const,
              pendingApprovals: ['form'],
              pendingRequestKinds: { form: 'input' as const },
            },
          }
        : {};
      const items = buildHomeWorkItems({
        chats,
        sessions: [summary],
        tasks: [],
        agents: [],
      });
      const facts = buildWorkFacts({ items, chats, sessions: [summary] });
      expect(items).toHaveLength(1);
      expect(workStatus(items[0], NOW, facts.get(items[0].id)).word).toBe(
        'Question',
      );
      expect(sessionWorkStatus(summary, [], NOW)).toMatchObject({
        rung: 'answer',
        word: 'Question',
      });
      const mixed = {
        ...summary,
        blockingOpenRequestIds: ['form', 'permission'],
        openRequestKinds: {
          form: 'input' as const,
          permission: 'approval' as const,
        },
      };
      expect(sessionWorkStatus(mixed, [], NOW)).toMatchObject({
        rung: 'approval',
        word: 'Needs approval',
      });
      const mixedFacts = buildWorkFacts({ items, chats, sessions: [mixed] });
      expect(workStatus(items[0], NOW, mixedFacts.get(items[0].id)).word).toBe(
        'Needs approval',
      );
      expect(
        sessionWorkStatus({ ...summary, openRequestKinds: {} }, [], NOW),
      ).toMatchObject({ rung: 'approval', word: 'Needs approval' });
      expect(
        sessionWorkStatus(
          {
            ...summary,
            lifecycleState: 'needs_input',
            pendingReview: false,
            transitionReason: undefined,
            openRequestKinds: {},
            blockingOpenRequestIds: [],
          },
          [],
          NOW,
        ),
      ).toMatchObject({ rung: 'waiting', word: 'Needs you' });
    },
  );
});

it('an interrupted chat stays under Needs you when it is opened, and rests once the bell lists it no more', () => {
  const session: OrchestrationSessionSummary = {
    ...FOLD_FIXTURES.interrupted.summary,
    threadId: 'cut-off',
    provider: 'claude',
    controlMode: 'station-owned',
    createdAt: FOLD_SESSION_CREATED_AT,
    updatedAt: '2026-09-30T10:01:00.000Z',
    isLoaded: false,
    isPersisted: true,
    eventCount: 3,
    answerability: { answerable: true },
    hasActiveTurn: false,
    conversationActivity: undefined,
    status: 'closed',
    lifecycleState: 'needs_input',
    lifecycleChangedAt: '2026-09-30T10:01:00.000Z',
    transitionReason: 'runtime_exit',
    transitionSource: 'system_recovery',
    interruptedWork: 'waiting',
  };
  const [item] = buildOrchestrationItems([session], []);
  const facts = buildWorkFacts({ items: [item!], sessions: [session] }).get(
    item!.id,
  );
  const at = Date.parse(session.lifecycleChangedAt!);
  const status = (openRequests?: number) =>
    workStatus({ ...item!, acknowledgedAt: at + 1 }, NOW, {
      ...facts,
      ...(openRequests === undefined ? {} : { openRequests }),
    });
  const waits = {
    lane: 'needsYou',
    word: 'Interrupted',
    reason: 'Station restarted before you answered.',
  };
  expect(status()).toMatchObject(waits);
  expect(status(1)).toMatchObject(waits);
  expect(status(0)).toMatchObject({
    lane: 'finished',
    tone: 'neutral',
    word: 'Interrupted',
  });
});

it('work on another Station that doesn’t answer is last known, without a clock that goes on', () => {
  const elsewhere = (statusUnavailable?: true) => {
    const { item, facts } = rowFor(
      folded('runningTool', {
        delegation: {
          taskId: 'task:1',
          environmentKind: 'peer',
          environmentId: 'workshop',
          environmentName: 'Workshop',
          targetKind: 'agent',
          targetId: 'codex',
          ...(statusUnavailable ? { statusUnavailable } : {}),
        },
      }),
    );
    return workStatus(item, NOW, facts);
  };
  const known = elsewhere();
  const silent = elsewhere(true);
  expect(known.word).not.toContain('Last known');
  expect(silent.word).toBe(`Last known: ${known.word}`);
  expect(silent.tone).toBe('neutral');
  expect(silent.since).toBeUndefined();
  expect(silent.lane).toBe(known.lane);
});
