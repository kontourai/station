import {
  type AttentionItem,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import {
  automationNeedsPerson,
  type SchedulerJob,
} from '@kontourai/station-contracts/scheduler';
import { explainSessionFailure } from '../../utils/attention';
import { messageTime } from '../../utils/relativeTime';
import { sessionFailureFacts } from '../../utils/sessionFailureFacts';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import {
  foldWaitingTasks,
  type HomeLaneItem,
} from '../../views/home/home-lane-model';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../../views/home/work-facts';
import {
  attentionWord,
  type WorkStatusRung,
  workStatus,
} from '../../views/home/work-status';
import { jobLabel } from '../scheduler/jobName';

/** What one waiting thing asks for, which decides its mark and its button. */
export type NeedKind =
  | 'approval'
  | 'answer'
  | 'waiting'
  | 'failed'
  | 'blocked'
  | 'review';

export interface Need {
  key: string;
  kind: NeedKind;
  /** Interrupted, not broken: it can go on from where it was. */
  interrupted?: boolean;
  title: string;
  /** After the title, never cut: how many things this row stands for. */
  count?: string;
  /** Its Project, or what kind of thing it is. */
  place: string;
  /** The agent that waits; a phone leaves it out so the reason fits. */
  by?: string;
  /** What it waits for. */
  what?: string;
  /** Since when, epoch ms. */
  at?: number;
  action: string;
  target:
    | { work: HomeLaneItem }
    | { automation: string }
    | { attention: AttentionItem }
    /** Several things in one row, which the row unfolds. */
    | { group: readonly Need[] };
}

const ACTIONS: Record<NeedKind, string> = {
  approval: 'Review',
  answer: 'Answer',
  failed: 'See why',
  waiting: 'Open',
  blocked: 'Open',
  review: 'Review',
};
const KIND_OF_RUNG: Partial<Record<WorkStatusRung, NeedKind>> = {
  approval: 'approval',
  answer: 'answer',
  blocked: 'blocked',
  failed: 'failed',
  interrupted: 'failed',
};
/** An agent is stopped until the first three are dealt with. */
const ORDER: NeedKind[] = [
  'approval',
  'answer',
  'waiting',
  'failed',
  'blocked',
  'review',
];

const epoch = (at: string | undefined) => {
  const value = Date.parse(at ?? '');
  return Number.isNaN(value) ? undefined : value;
};

/** Whose work this is: its Project, else the Station or folder it runs in. */
export const workPlace = (item: HomeLaneItem) =>
  [item.projectLabel, item.environmentLabel].filter(Boolean).join(' · ');

function workNeed(
  item: HomeLaneItem,
  now: number,
  workFacts: WorkFactsById | undefined,
): Need {
  const facts = workFacts?.get(item.id);
  const status = workStatus(item, now, facts);
  const kind =
    KIND_OF_RUNG[status.rung] ?? (item.kind === 'task' ? 'review' : 'waiting');
  const what =
    item.kind === 'task'
      ? status.word.replace(/^Task · /, '')
      : kind === 'approval'
        ? attentionWord('approval')
        : kind === 'answer'
          ? 'Needs an answer'
          : kind === 'failed'
            ? [status.word, status.detail].filter(Boolean).join(' · ')
            : (status.detail ?? 'Waits for you');
  return {
    key: item.stableId,
    kind,
    interrupted: status.rung === 'interrupted',
    title: item.title,
    place: workPlace(item),
    by: item.kind === 'task' ? 'Task' : item.agentLabel,
    what,
    at: status.since ?? item.updatedAt,
    action: ACTIONS[kind],
    target: { work: item },
  };
}

/**
 * Automations that stopped working. One is listed while Station keeps it
 * paused after failures, or while it is on and its latest run failed. It
 * leaves when a run works, or a person turns it off or, once paused, on again.
 */
export function automationNeeds(
  jobs: readonly SchedulerJob[],
  now: number,
): Need[] {
  return jobs.flatMap((job): Need[] => {
    if (!automationNeedsPerson(job)) return [];
    const failures = job.consecutiveFailures ?? 0;
    const paused = job.pausedItself;
    const at = epoch(paused?.at ?? job.lastRun);
    const times = paused?.failures ?? failures;
    return [
      {
        key: `automation:${job.provider}:${job.name}`,
        kind: 'failed',
        title: paused
          ? `${jobLabel(job)} paused itself`
          : times > 1
            ? `${jobLabel(job)} failed ${times} times in a row`
            : `${jobLabel(job)} failed`,
        place: 'Automation',
        what: paused
          ? `${times} runs in a row failed`
          : at
            ? `Last tried ${messageTime(at, now)}`
            : undefined,
        at,
        action: ACTIONS.failed,
        target: { automation: job.name },
      },
    ];
  });
}

const ATTENTION_WORDS: Partial<Record<AttentionItem['kind'], string>> = {
  'device-pairing': 'A device asks for access',
  'tool-request': 'An agent asks for a tool',
  'proposed-change': 'A proposed change',
  'plugin-lifecycle-proposal': 'An agent asks to change an app',
  'gate-review': 'A review waits for you',
  'gate-exception': 'A check waits for your decision',
  review_pending: 'A review waits for you',
  approval: attentionWord('approval'),
  needs_input: 'Needs an answer',
  'follow-up-due': 'Follow-up due',
};

const KIND_OF_ATTENTION: Partial<Record<AttentionItem['kind'], NeedKind>> = {
  needs_input: 'answer',
  'session-failed': 'failed',
  'follow-up-due': 'waiting',
  notice: 'waiting',
};
/** An entry's kind; a Task says itself what it waits for. */
const attentionNeedKind = (item: AttentionItem): NeedKind =>
  item.kind === 'needs_input' && item.interrupted
    ? 'failed'
    : item.kind === 'task-waiting'
      ? item.waitsFor
      : (KIND_OF_ATTENTION[item.kind] ?? 'approval');

const threadOf = (item: AttentionItem) =>
  item.sessionId ??
  ('threadId' in item.source ? item.source.threadId : undefined);

/**
 * What the bell counts that no chat or Task on the page already says: pairing
 * requests, tool and app requests, reviews, chats that failed. Which kinds
 * count is the contract's one rule (`isNeedsYouAttentionItem`), never a second
 * one here. Something the person snoozed or
 * that is listed as work is not said a second time.
 */
export function attentionNeeds(
  items: readonly AttentionItem[],
  said: ReadonlySet<string>,
  projectNames: ReadonlyMap<string, string>,
  now: number,
): Need[] {
  return items.flatMap((item): Need[] => {
    const thread = threadOf(item);
    if (
      !isNeedsYouAttentionItem(item) ||
      (thread && said.has(thread)) ||
      (item.kind === 'task-waiting' && said.has(item.source.taskId)) ||
      (item.kind === 'device-pairing' && item.viewerCanDecide === false)
    )
      return [];
    const cutOff = item.kind === 'needs_input' && item.interrupted;
    const kind = attentionNeedKind(item);
    const place = item.projectSlug && projectNames.get(item.projectSlug);
    const what = cutOff
      ? 'Interrupted when Station restarted'
      : item.kind === 'session-failed'
        ? // When a limit resets and how often it failed come before the cause.
          [
            ...(item.earlierFailureCount ? [] : [WORK_STATUS_WORDS.failed]),
            ...sessionFailureFacts(item, now),
            explainSessionFailure(item).cause,
          ].join(' · ')
        : item.kind === 'task-waiting'
          ? item.state
          : item.kind === 'notice' && item.body
            ? item.body
            : (ATTENTION_WORDS[item.kind] ?? 'Waiting for you');
    return [
      {
        key: `attention:${item.id}`,
        kind,
        interrupted: Boolean(cutOff),
        title: item.title,
        place: place || what,
        ...(item.kind === 'task-waiting' ? { by: 'Task' } : {}),
        ...(place ? { what } : {}),
        at: epoch(item.updatedAt),
        action: cutOff ? 'Continue' : ACTIONS[kind],
        target: { attention: item },
      },
    ];
  });
}

const idsOf = (item: HomeLaneItem) =>
  [
    item.orchestrationThreadId,
    item.chatSessionId,
    item.taskSessionId,
    item.id,
  ].filter((id): id is string => Boolean(id));

/**
 * Whether the person has already looked at the chat whose run broke, so its
 * Task no longer waits for them either. The Station then lists the Task itself
 * if it is also blocked or up for review.
 */
function failureOpened(
  item: HomeLaneItem,
  now: number,
  workFacts: WorkFactsById | undefined,
  attention: readonly AttentionItem[],
): boolean {
  if (item.kind !== 'task') return false;
  const { rung } = workStatus(item, now, workFacts?.get(item.id));
  if (rung !== 'failed' && rung !== 'interrupted') return false;
  const ids = new Set(idsOf(item));
  const about = attention.filter((entry) => ids.has(threadOf(entry) ?? ''));
  return (
    about.length > 0 &&
    about.every((entry) => entry.acknowledgedAt || entry.earlier)
  );
}

/** Everything that waits for the person, what stops someone first. */
export function collectNeeds({
  lanes,
  workFacts,
  jobs = [],
  attention = [],
  projectNames,
}: {
  lanes: Pick<HomeWorkLanes, 'needsYou' | 'snoozed' | 'now'>;
  workFacts?: WorkFactsById;
  jobs?: readonly SchedulerJob[];
  attention?: readonly AttentionItem[];
  projectNames: ReadonlyMap<string, string>;
}): Need[] {
  const { now } = lanes;
  const work = lanes.needsYou.filter(
    (item) => !failureOpened(item, now, workFacts, attention),
  );
  const said = new Set([...work, ...lanes.snoozed].flatMap(idsOf));
  return [
    ...work.map((item) => workNeed(item, now, workFacts)),
    ...attentionNeeds(attention, said, projectNames, now),
    ...automationNeeds(jobs, now),
  ].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/**
 * Several Tasks nobody could tell apart (one rule names every Task it starts
 * alike) as one row, which still stands for each of them. Unfolded, a Task
 * leads with when it was created, the fact that differs.
 */
function taskGroup(
  key: string,
  members: readonly Need[],
  createdAt: (need: Need) => number,
  now: number,
): Need {
  return {
    ...members[0],
    key,
    count: `${members.length} Tasks`,
    by: undefined,
    at: Math.max(...members.map(({ at }) => at ?? 0)) || undefined,
    action: 'Show',
    target: {
      group: [...members]
        .sort((a, b) => createdAt(b) - createdAt(a))
        .map((member) => {
          const at = createdAt(member);
          return at > 0
            ? { ...member, title: `Created ${messageTime(at, now)}` }
            : member;
        }),
    },
  };
}

function foldNeeds(
  needs: readonly Need[],
  keyOf: (need: Need) => string,
  createdAt: (need: Need) => number,
  now: number,
): Need[] {
  const rows = new Map<string, Need[]>();
  for (const need of needs) {
    const key = keyOf(need);
    rows.set(key, [...(rows.get(key) ?? []), need]);
  }
  return [...rows].map(([key, members]) =>
    members.length === 1 ? members[0] : taskGroup(key, members, createdAt, now),
  );
}

/** Home's rows: each Task alike is folded at the place of the first. */
export function needRows({
  needs,
  lanes,
  workFacts,
}: {
  needs: readonly Need[];
  lanes: Pick<HomeWorkLanes, 'childrenById' | 'now'>;
  workFacts?: WorkFactsById;
}): Need[] {
  const work = needs.flatMap(({ target }) =>
    'work' in target ? [target.work] : [],
  );
  const foldOf = new Map(
    foldWaitingTasks(work, lanes.childrenById, lanes.now).flatMap((fold) =>
      fold.items.map((item) => [item.id, fold.key] as const),
    ),
  );
  return foldNeeds(
    needs,
    ({ key, target }) =>
      'work' in target ? `work:${foldOf.get(target.work.id)}` : key,
    ({ target }) =>
      'work' in target
        ? (epoch(workFacts?.get(target.work.id)?.taskCreatedAt) ?? 0)
        : 0,
    lanes.now,
  );
}

/**
 * What makes two waiting Tasks one row in the Inbox and the bell: the same
 * name, Project and state. Anything else is a row of its own.
 */
export function waitingRowKey(item: AttentionItem): string {
  return item.kind === 'task-waiting'
    ? `tasks:${JSON.stringify([item.title, item.projectSlug, item.state])}`
    : `attention:${item.id}`;
}

/** The Inbox's rows for waiting Tasks, folded as Home folds them. */
export const taskNeedRows = (needs: readonly Need[], now: number): Need[] =>
  foldNeeds(
    needs,
    ({ key, target }) =>
      'attention' in target ? waitingRowKey(target.attention) : key,
    ({ target }) =>
      'attention' in target ? (epoch(target.attention.createdAt) ?? 0) : 0,
    now,
  );
