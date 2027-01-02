import {
  type AttentionItem,
  automationsNeedingPerson,
  isNeedsYouAttentionItem,
  isRequestOf,
  needsYouKey,
  type SessionFailedAttentionItem,
} from '@kontourai/station-contracts/attention';
import {
  automationNeedsPerson,
  type SchedulerJob,
} from '@kontourai/station-contracts/scheduler';
import { SESSION_STATUS_WORDS } from '@kontourai/station-contracts/session-attention';
import { explainSessionFailure, signInNeededName } from '../../utils/attention';
import { messageTime } from '../../utils/relativeTime';
import { sessionFailureFacts } from '../../utils/sessionFailureFacts';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../../views/home/work-facts';
import { workRequestIds } from '../../views/home/work-needs-you';
import {
  attentionWord,
  type WorkStatusRung,
  workStatus,
} from '../../views/home/work-status';
import { unsentChat, unsentOnlyHere } from '../notifications/unsent-here';
import type { UnsentMessage } from '../notifications/unsent-messages';
import { jobLabel } from '../scheduler/jobName';

/** What one waiting thing asks for, which decides its mark and its button. */
export type NeedKind = 'sign-in' | 'approval' | 'answer' | 'waiting' | 'failed';

export interface Need {
  key: string;
  kind: NeedKind;
  /** Interrupted, not broken: it can go on from where it was. */
  interrupted?: boolean;
  title: string;
  /** Its Project, or what kind of thing it is. */
  place: string;
  /** The agent that waits; a phone leaves it out so the reason fits. */
  by?: string;
  /** What it waits for. */
  what?: string;
  /** Several things in one chat, all named in `what`. */
  several?: boolean;
  /** How many chats it stands for, when it is not one. */
  chats?: number;
  /** Since when, epoch ms. */
  at?: number;
  action: string;
  /** An engine that must be signed in again: the button does it right here. */
  engine?: { id: string; name: string };
  /** What the bell says of it, which is also what a snooze puts off. */
  attention?: AttentionItem;
  /** The chat with a message that was not sent, as `showUnsent` names it. */
  unsentIn?: string;
  target:
    | { work: HomeLaneItem }
    | { attention: AttentionItem }
    | { automation: string }
    /** A chat no list here has, by its id. */
    | { chat: string }
    /** Several things in one row, which the Inbox unfolds. */
    | { inbox: true };
}

const ACTIONS: Record<NeedKind, string> = {
  'sign-in': 'Sign in',
  approval: 'Review',
  answer: 'Answer',
  failed: 'See why',
  waiting: 'Open',
};
const KIND_OF_RUNG: Partial<Record<WorkStatusRung, NeedKind>> = {
  approval: 'approval',
  answer: 'answer',
  failed: 'failed',
  interrupted: 'failed',
};
/**
 * No agent of an engine works until it is signed in again, and one agent is
 * stopped until the next three are dealt with.
 */
const ORDER: NeedKind[] = [
  'sign-in',
  'approval',
  'answer',
  'waiting',
  'failed',
];

const epoch = (at: string | undefined) => {
  const value = Date.parse(at ?? '');
  return Number.isNaN(value) ? undefined : value;
};

/** Whose work this is: its Project, else the Station or folder it runs in. */
export const workPlace = (item: HomeLaneItem) =>
  [item.projectLabel, item.environmentLabel].filter(Boolean).join(' · ');

/** A chat that waits, as the lists of chats know it. */
function workNeed(
  item: HomeLaneItem,
  now: number,
  workFacts: WorkFactsById | undefined,
): Need {
  const status = workStatus(item, now, workFacts?.get(item.id));
  const kind = KIND_OF_RUNG[status.rung] ?? 'waiting';
  return {
    key: item.stableId,
    kind,
    interrupted: status.rung === 'interrupted',
    title: item.title,
    place: workPlace(item),
    by: item.agentLabel,
    what:
      kind === 'approval'
        ? attentionWord('approval')
        : kind === 'answer'
          ? attentionWord('answer')
          : (status.detail ??
            status.reason?.replace(/\.$/, '') ??
            'Waits for you'),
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
  'gate-exception': 'Needs a decision',
  review_pending: 'A review waits for you',
  approval: attentionWord('approval'),
  'automation-stopped': 'Paused itself after failures',
  needs_input: attentionWord('answer'),
  'task-question': attentionWord('answer'),
  'follow-up-due': 'Follow-up due',
  'message-delivery': WORK_STATUS_WORDS.notSent,
  // Their titles say what is wrong, so this says what to do.
  'automations-held': 'Take over what you want to keep',
  'access-tokens-waiting': 'Keep or revoke under People',
  'login-owner': 'A Tailscale sign-in used here',
  'device-owner': 'Connected with a code',
};

const KIND_OF_ATTENTION: Partial<Record<AttentionItem['kind'], NeedKind>> = {
  needs_input: 'answer',
  'task-question': 'answer',
  'automation-stopped': 'failed',
  'session-failed': 'failed',
  'follow-up-due': 'waiting',
  'automations-held': 'waiting',
  'access-tokens-waiting': 'waiting',
  'login-owner': 'answer',
  'device-owner': 'answer',
  'message-delivery': 'failed',
  notice: 'waiting',
};

/** The request to sign an engine in again; it stands for every chat it stopped. */
const isSignInNeeded = (
  item: AttentionItem,
): item is SessionFailedAttentionItem & { engine: string } =>
  item.kind === 'session-failed' &&
  item.signInNeeded === true &&
  item.engine !== undefined;

/** The chats that stand under a request to sign their engine in again. */
export const signInChats = (
  attention: readonly AttentionItem[] | undefined,
): ReadonlySet<string> =>
  new Set(
    (attention ?? [])
      .filter(isSignInNeeded)
      .flatMap((item) => [
        item.source.threadId,
        ...(item.earlierFailureThreadIds ?? []),
      ]),
  );

function attentionNeed(
  item: AttentionItem,
  projectNames: ReadonlyMap<string, string>,
  now: number,
): Need {
  if (isSignInNeeded(item)) {
    const name = signInNeededName(item);
    return {
      key: `attention:${item.id}`,
      kind: 'sign-in',
      title: `${name} needs a sign-in`,
      place: "Agents on it can't work",
      at: epoch(item.updatedAt),
      action: ACTIONS['sign-in'],
      engine: { id: item.engine, name },
      attention: item,
      target: { attention: item },
    };
  }
  const cutOff = item.kind === 'needs_input' && item.interrupted;
  const kind = cutOff
    ? 'failed'
    : item.asksQuestion
      ? 'answer'
      : (KIND_OF_ATTENTION[item.kind] ?? 'approval');
  const place = item.projectSlug && projectNames.get(item.projectSlug);
  const what = cutOff
    ? // One line: the entry's own sentence, without its full stop.
      (item.body?.replace(/\.$/, '') ?? SESSION_STATUS_WORDS.interrupted)
    : item.kind === 'session-failed'
      ? // When a limit resets and how often it failed come before the cause.
        [
          ...(item.earlierFailureCount ? [] : [WORK_STATUS_WORDS.failed]),
          ...sessionFailureFacts(item, now),
          explainSessionFailure(item).cause,
        ].join(' · ')
      : item.kind === 'notice' && item.body
        ? item.body
        : (ATTENTION_WORDS[item.asksQuestion ? 'needs_input' : item.kind] ??
          'Waiting for you');
  return {
    key: `attention:${item.id}`,
    kind,
    interrupted: Boolean(cutOff),
    title: item.title,
    place: place || (cutOff ? '' : what),
    ...(place || cutOff ? { what } : {}),
    at: epoch(item.updatedAt),
    action: cutOff
      ? 'Continue'
      : item.kind === 'message-delivery'
        ? 'Open chat'
        : ACTIONS[kind],
    ...(item.kind === 'message-delivery'
      ? { unsentIn: item.conversationId }
      : {}),
    attention: item,
    target: { attention: item },
  };
}

/** Entries as rows by themselves, for a list that has no chats of its own. */
export function attentionNeeds(
  items: readonly AttentionItem[],
  projectNames: ReadonlyMap<string, string>,
  now: number,
): Need[] {
  return items
    .filter(isNeedsYouAttentionItem)
    .map((item) => attentionNeed(item, projectNames, now));
}

/** The chats one restart cut off: one row, which counts each of them. */
export function restartNeed(
  items: readonly AttentionItem[],
): Pick<Need, 'kind' | 'interrupted' | 'title' | 'place' | 'at' | 'chats'> {
  return {
    chats: items.length,
    kind: 'failed',
    interrupted: true,
    title: `${items.length} chats were interrupted`,
    place: 'Nothing you wrote is lost',
    at: epoch(items[0]?.updatedAt),
  };
}

/** The number over these rows, which is the bell's. */
export const needsCount = (needs: readonly Need[]): number =>
  needs.reduce((sum, { chats = 1 }) => sum + chats, 0);

const SEVERAL: Partial<Record<NeedKind, string>> = {
  answer: 'questions',
  approval: 'approvals',
};

/** A message this device could not send: its chat, where that can be done. */
function unsentNeed(
  message: UnsentMessage,
  projectNames: ReadonlyMap<string, string>,
): Need {
  const place = message.projectSlug && projectNames.get(message.projectSlug);
  return {
    key: `unsent:${message.id}`,
    kind: 'failed',
    title: message.text,
    place: place || message.why,
    ...(place ? { what: message.why } : {}),
    at: message.at,
    action: 'Open chat',
    unsentIn: unsentChat(message),
    target: { chat: unsentChat(message) },
  };
}

/** The things one chat needs the person for, as its one row. */
function together(needs: readonly Need[]): Need {
  const [first] = needs;
  if (needs.length === 1) return first;
  const words = needs.map((need) => need.what ?? need.place);
  const reasons = needs.flatMap(({ kind }, index) => {
    const word = words[index];
    if (words.indexOf(word) < index) return [];
    // "Not sent" says nothing beside why it was not.
    if (words.some((other) => other?.startsWith(`${word} · `))) return [];
    const same = words.filter((one) => one === word).length;
    return same > 1 && SEVERAL[kind] ? `${same} ${SEVERAL[kind]}` : word;
  });
  const [urgent] = [...needs].sort(
    (a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind),
  );
  // A request for a tool is titled with what it asks, never with its chat.
  const asked = needs.filter(({ target }) => !('chat' in target));
  const named =
    asked.find(({ kind }) => kind !== 'approval') ?? asked[0] ?? first;
  const place = needs.find(({ what }) => what !== undefined)?.place;
  return {
    ...urgent,
    interrupted: needs.every(({ interrupted }) => interrupted),
    title: named.title,
    place: place ?? '',
    what: reasons.join(' · '),
    several: true,
    at: needs.reduce<number | undefined>(
      (since, { at }) => (at && since ? Math.min(at, since) : (at ?? since)),
      undefined,
    ),
    action: needs.every(({ action }) => action === first.action)
      ? first.action
      : 'Open',
    // Each is answered, and put off, on its own.
    attention: undefined,
    unsentIn: needs.find(({ unsentIn }) => unsentIn)?.unsentIn,
  };
}

/**
 * What asks something of this person: the bell's own items, one row for each
 * chat and for each thing that belongs to none, so Home, the bell and the
 * numbers beside the Projects say one number (`needsCount`). A chat the page
 * knows lends its row the name and the menu it has in every list.
 *
 * A Task that waits is its Project's, not a question to one person, and work
 * on another Station is that Station's (`waitsElsewhere`). Until the bell has
 * answered, the chats that wait stand for it. What this device could not send
 * belongs to its chat, wherever that is listed.
 */
export function collectNeeds({
  lanes,
  workFacts,
  attention,
  jobs = [],
  unsent = [],
  projectNames,
}: {
  lanes: Pick<HomeWorkLanes, 'needsYou' | 'snoozed' | 'now'> &
    Partial<
      Pick<HomeWorkLanes, 'running' | 'idle' | 'recentlyFinished' | 'settled'>
    >;
  workFacts?: WorkFactsById;
  attention?: readonly AttentionItem[];
  /** The automations this person may see. */
  jobs?: readonly SchedulerJob[];
  /** The messages this device could not send. */
  unsent?: readonly UnsentMessage[];
  projectNames: ReadonlyMap<string, string>;
}): Need[] {
  const { now } = lanes;
  const work = [...lanes.needsYou, ...lanes.snoozed].filter(
    (item) => !item.environmentId,
  );
  const asks = (attention ?? []).filter(isNeedsYouAttentionItem);
  const chats = new Map<
    string,
    { items: AttentionItem[]; messages: UnsentMessage[] }
  >();
  const chatOf = (key: string) => {
    const chat = chats.get(key) ?? { items: [], messages: [] };
    chats.set(key, chat);
    return chat;
  };
  const requestsById = new Map<string, AttentionItem[]>();
  for (const item of asks) {
    chatOf(needsYouKey(item)).items.push(item);
    const ids =
      item.kind === 'task-question'
        ? [item.source?.taskId]
        : [item.conversationId, item.sessionId];
    for (const id of ids) {
      if (!id) continue;
      const requests = requestsById.get(id) ?? [];
      requests.push(item);
      requestsById.set(id, requests);
    }
  }
  for (const message of unsentOnlyHere(unsent, attention))
    chatOf(unsentChat(message)).messages.push(message);
  // A chat a restart cut off that needs more than that has its own row.
  const restarts = new Map<string, AttentionItem[]>();
  for (const { items, messages } of chats.values())
    if (items[0]?.restart && items.length === 1 && !messages.length)
      restarts.set(items[0].restart, [
        ...(restarts.get(items[0].restart) ?? []),
        items[0],
      ]);
  const cutOff = [...restarts].filter(([, items]) => items.length > 1);
  const inRestart = new Set(cutOff.flatMap(([, items]) => items));
  const chatsFirst = (list: readonly HomeLaneItem[]) => [
    ...list.filter(({ kind }) => kind !== 'task'),
    ...list.filter(({ kind }) => kind === 'task'),
  ];
  // The first eligible row wins across all requests and aliases in a group.
  const owners = new Map<string, HomeLaneItem>();
  for (const row of requestsById.size ? chatsFirst(work) : []) {
    const ids = workRequestIds(row, workFacts?.get(row.id));
    for (const id of ids) {
      for (const item of requestsById.get(id) ?? []) {
        if ((item.kind === 'task-question') !== (row.kind === 'task')) continue;
        const key = needsYouKey(item);
        if (!owners.has(key) && isRequestOf(item, ids)) owners.set(key, row);
      }
    }
    if (owners.size === chats.size) break;
  }
  const messageRows = unsent.length
    ? chatsFirst(
        [
          ...work,
          ...(lanes.running ?? []),
          ...(lanes.idle ?? []),
          ...(lanes.recentlyFinished ?? []),
          ...(lanes.settled ?? []),
        ].filter((item) => !item.environmentId),
      )
    : [];
  const groups = [...chats]
    .filter(([, { items }]) => !items[0] || !inRestart.has(items[0]))
    .map(([key, { items, messages }]) => ({
      items,
      messages,
      owner:
        owners.get(key) ??
        (messages.length
          ? messageRows.find((one) =>
              workRequestIds(one, workFacts?.get(one.id)).includes(key),
            )
          : undefined),
    }));
  const counts = new Map<HomeLaneItem, number>();
  for (const { owner } of groups)
    if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1);
  const rows = groups.map(({ items, messages, owner }) => {
    const need = together([
      ...items.map((item) => attentionNeed(item, projectNames, now)),
      ...messages.map((message) => unsentNeed(message, projectNames)),
    ]);
    // What the bell counts as two chats stays two rows, each in its own words.
    const chat = owner && counts.get(owner) === 1 ? owner : undefined;
    return chat
      ? {
          ...need,
          key: chat.stableId,
          title: chat.title,
          place: workPlace(chat),
          by: chat.agentLabel,
          what: need.what ?? need.place,
          target: { work: chat },
        }
      : need;
  });
  const waiting = attention
    ? []
    : lanes.needsYou.filter(
        (item) =>
          !item.environmentId && item.kind !== 'task' && !counts.has(item),
      );
  return [
    ...waiting.map((item) => workNeed(item, now, workFacts)),
    ...rows,
    ...cutOff.map(([restart, items]) => ({
      ...restartNeed(items),
      key: `restart:${restart}`,
      action: 'Open',
      target: { inbox: true as const },
    })),
    ...automationNeeds(automationsNeedingPerson(jobs, attention ?? []), now),
  ].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/** The chats that wait on other Stations, by Station. */
export function waitsElsewhere(
  needsYou: readonly HomeLaneItem[],
): { id: string; name: string; chats: HomeLaneItem[] }[] {
  const stations = new Map<
    string,
    { id: string; name: string; chats: HomeLaneItem[] }
  >();
  for (const item of needsYou) {
    if (!item.environmentId) continue;
    const station = stations.get(item.environmentId) ?? {
      id: item.environmentId,
      name: item.environmentLabel ?? 'another Station',
      chats: [],
    };
    station.chats.push(item);
    stations.set(item.environmentId, station);
  }
  return [...stations.values()];
}
