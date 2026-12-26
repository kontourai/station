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
            ? `Tried ${messageTime(at, now)}`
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
  'automation-stopped': 'An automation paused itself',
  needs_input: 'Needs an answer',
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
    const kind =
      item.kind === 'needs_input'
        ? 'answer'
        : item.kind === 'session-failed'
          ? 'failed'
          : 'approval';
    const place = item.projectSlug && projectNames.get(item.projectSlug);
    const what =
      item.kind === 'session-failed'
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
        action: ACTIONS[kind],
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
  const stopped = automationNeeds(jobs, now);
  // The bell knows an automation that paused itself, too: it is one thing.
  const named = new Set(
    stopped.flatMap(({ target }) =>
      'automation' in target ? [target.automation] : [],
    ),
  );
  return [
    ...lanes.needsYou.map((item) => workNeed(item, now, workFacts)),
    ...attentionNeeds(
      attention.filter(
        (item) =>
          item.kind !== 'automation-stopped' || !named.has(item.source.jobName),
      ),
      said,
      projectNames,
    ),
    ...stopped,
  ].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/**
 * The rows of the list: Tasks nobody could tell apart (one rule names every
 * Task it starts alike) are one row at the place of the first, which still
 * stands for each of them. Unfolded, a Task leads with when it was created,
 * the fact that differs.
 */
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
  const rows = new Map<string, Need[]>();
  for (const need of needs) {
    const key =
      'work' in need.target
        ? `work:${foldOf.get(need.target.work.id)}`
        : need.key;
    rows.set(key, [...(rows.get(key) ?? []), need]);
  }
  const createdAt = ({ target }: Need) =>
    'work' in target
      ? (epoch(workFacts?.get(target.work.id)?.taskCreatedAt) ?? 0)
      : 0;
  return [...rows].map(([key, members]) => {
    const [first] = members;
    if (members.length === 1) return first;
    return {
      ...first,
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
              ? { ...member, title: `Created ${messageTime(at, lanes.now)}` }
              : member;
          }),
      },
    };
  });
}
