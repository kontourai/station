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
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../../views/home/work-facts';
import { type WorkStatusRung, workStatus } from '../../views/home/work-status';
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
  title: string;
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
    | { attention: AttentionItem };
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
        ? 'Needs approval'
        : kind === 'answer'
          ? 'Needs an answer'
          : (status.detail ?? 'Waits for you');
  return {
    key: item.stableId,
    kind,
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
  approval: 'Needs approval',
  needs_input: 'Needs an answer',
  'follow-up-due': 'Follow-up due',
};

const KIND_OF_ATTENTION: Partial<Record<AttentionItem['kind'], NeedKind>> = {
  needs_input: 'answer',
  'session-failed': 'failed',
  'follow-up-due': 'waiting',
};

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
): Need[] {
  return items.flatMap((item): Need[] => {
    const thread = threadOf(item);
    if (
      !isNeedsYouAttentionItem(item) ||
      (thread && said.has(thread)) ||
      (item.kind === 'device-pairing' && item.viewerCanDecide === false)
    )
      return [];
    const cutOff = item.kind === 'needs_input' && item.interrupted;
    const kind = cutOff
      ? 'failed'
      : (KIND_OF_ATTENTION[item.kind] ?? 'approval');
    const place = item.projectSlug && projectNames.get(item.projectSlug);
    const what = cutOff
      ? 'Cut off before it finished'
      : item.kind === 'session-failed'
        ? explainSessionFailure(item).cause
        : (ATTENTION_WORDS[item.kind] ?? 'Waiting for you');
    return [
      {
        key: `attention:${item.id}`,
        kind,
        title: item.title,
        place: place || what,
        ...(place ? { what } : {}),
        at: epoch(item.updatedAt),
        action: cutOff ? 'Continue' : ACTIONS[kind],
        target: { attention: item },
      },
    ];
  });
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
  const said = new Set(
    [...lanes.needsYou, ...lanes.snoozed].flatMap((item) =>
      [item.orchestrationThreadId, item.chatSessionId, item.id].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  );
  return [
    ...lanes.needsYou.map((item) => workNeed(item, now, workFacts)),
    ...attentionNeeds(attention, said, projectNames),
    ...automationNeeds(jobs, now),
  ].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}
