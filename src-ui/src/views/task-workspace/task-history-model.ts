import type {
  TaskHistory,
  TaskHistoryActor,
  TaskHistoryEntry,
  TaskHistoryPerson,
  TaskHistoryText,
  TaskStatus,
} from '@kontourai/station-contracts/task-graph';
import {
  type TaskBoardLane,
  type TaskBoardShelf,
  taskBoardGroupLabel,
  taskBoardPlacement,
} from '@kontourai/station-contracts/task-lane';
import { formatDuration } from '../../utils/relativeTime';

export type AgentNames = ReadonlyMap<string, string>;

export interface HistoryWho {
  name: string;
  look: 'person' | 'agent' | 'station';
  /** Whose initials the mark has, when that is not `name`. */
  initialsOf?: string;
  /** The person looking at it. */
  you?: true;
}

const personName = (person: TaskHistoryPerson): string =>
  person.you
    ? 'You'
    : (person.name ??
      (person.owner
        ? "This Station's owner"
        : person.former
          ? 'A former member'
          : 'Somebody'));

const agentName = (
  agent: { id?: string; name?: string },
  agents: AgentNames,
): string =>
  (agent.id && agents.get(agent.id)) || agent.name || agent.id || 'An agent';

export function historyWho(
  by: TaskHistoryActor,
  agents: AgentNames,
): HistoryWho {
  switch (by.kind) {
    case 'person':
      return {
        name: personName(by),
        look: 'person',
        ...(by.you ? { you: true as const } : {}),
        ...(by.you && by.name ? { initialsOf: by.name } : {}),
      };
    case 'agent':
      return { name: agentName(by, agents), look: 'agent' };
    case 'automation':
      return { name: by.name ?? 'An automation', look: 'station' };
    case 'station':
      return { name: 'Station', look: 'station' };
    default:
      return { name: 'Somebody', look: 'person' };
  }
}

export type HistoryMark =
  | 'made'
  | 'text'
  | 'state'
  | 'review'
  | 'back'
  | 'done'
  | 'pull-request'
  | 'link'
  | 'clock'
  | 'agent';

/** What a word in a line opens. */
export type HistoryTarget =
  | NonNullable<TaskHistoryText['opens']>
  | {
      kind: 'pull_request';
      host: string;
      repository: { owner: string; name: string };
      ref: string;
    };
export type HistoryWord = string | { text: string; opens: HistoryTarget };

export interface HistoryLine {
  id: string;
  at: string;
  who: HistoryWho;
  /** What they did, after their name: "renamed it". */
  did: string;
  /** The same, with what can be opened from it. */
  words: readonly HistoryWord[];
  mark: HistoryMark;
  /** Handed over to this agent; drawn as a picture, said in words. */
  to?: HistoryWho;
  /** A quiet second line. */
  note?: string;
  texts: TaskHistoryEntry['texts'];
  removable: boolean;
}

const STATION_REASONS: Record<string, string> = {
  failed_start: 'The start did not work',
  expired_start: 'The start took too long',
  pull_request_watch: 'Its checks kept failing',
  pull_requests_merged: 'All its pull requests are merged',
  factory_run: 'The run moved on',
};

const group = (status: TaskStatus) => {
  const placement = taskBoardPlacement(status);
  return placement.kind === 'lane' ? placement.lane : placement.shelf;
};
const groupLabel = (status: TaskStatus) => taskBoardGroupLabel(group(status));

/** Long texts, shown as what changed in them. */
const SHOWN_TEXTS = new Set(['title', 'description', 'plan']);
/** "github.com/harbor/plan#482", which a GitLab group can make longer. */
function pullRequest(reference: string | undefined): HistoryWord {
  const [, host, owner, name, ref] =
    reference?.match(/^([^/]+)\/(.+)\/([^/#]+)#(.+)$/) ?? [];
  return host && owner && name && ref
    ? {
        text: `pull request #${ref}`,
        opens: { kind: 'pull_request', host, repository: { owner, name }, ref },
      }
    : 'a pull request';
}

function movedTo(status: TaskStatus, back: boolean): string {
  if (back) return `put it back to ${groupLabel(status)}`;
  if (status === 'review') return 'asked for a review';
  if (status === 'done') return 'finished it';
  if (status === 'canceled') return 'canceled it';
  return `moved it to ${groupLabel(status)}`;
}

/** What one save did, in the order a person would say it. */
export function historyLine(
  entry: TaskHistoryEntry,
  agents: AgentNames,
  canRemoveTexts: boolean,
): HistoryLine {
  const who = historyWho(entry.by, agents);
  const line = {
    id: entry.id,
    at: entry.at,
    who,
    texts: entry.texts.filter(
      ({ field, before, after }) =>
        SHOWN_TEXTS.has(field) && (before ?? after) !== undefined,
    ),
  };
  if (entry.kind === 'restored')
    return {
      ...line,
      ...spoken(['found an older copy of this Task']),
      note: 'A backup was restored. What was changed after it is gone.',
      mark: 'back',
      removable: false,
    };
  if (entry.kind === 'gap')
    return {
      ...line,
      ...spoken(['found an older copy of this history']),
      note: 'Earlier changes were not recorded.',
      mark: 'back',
      removable: false,
    };

  const said: HistoryWord[][] = [];
  let mark: HistoryMark | undefined;
  const say = (words: string | HistoryWord[], as: HistoryMark) => {
    said.push(typeof words === 'string' ? [words] : words);
    mark ??= as;
  };
  const text = (field: string) =>
    entry.texts.find((change) => change.field === field);
  const made = text('created') !== undefined;
  const status = entry.status;
  const back =
    !!status?.before &&
    entry.by.kind === 'station' &&
    (entry.by.reason === 'failed_start' || entry.by.reason === 'expired_start');
  const handedOver =
    status &&
    group(status.after) === 'in_progress' &&
    entry.agent &&
    entry.by.kind !== 'agent' &&
    entry.by.kind !== 'station'
      ? { name: agentName(entry.agent, agents), look: 'agent' as const }
      : undefined;

  if (made)
    say('made this Task', entry.by.kind === 'automation' ? 'clock' : 'made');
  else {
    if (text('title')) say('renamed it', 'text');
    if (text('description')) say('changed the description', 'text');
    const plan = text('plan');
    if (plan)
      say(
        plan.before === ''
          ? 'wrote the plan'
          : plan.before !== undefined && plan.before === plan.after
            ? 'changed the plan and put it back'
            : 'changed the plan',
        'text',
      );
    if (status && !handedOver)
      say(
        movedTo(status.after, back),
        back
          ? 'back'
          : group(status.after) === 'done'
            ? 'done'
            : status.after === 'review'
              ? 'review'
              : 'state',
      );
    const priority = text('priority');
    if (priority?.after) say(`set the priority to ${priority.after}`, 'state');
    if (text('agent') && !handedOver)
      say(
        entry.agent
          ? `chose ${agentName(entry.agent, agents)} for it`
          : 'took its agent off',
        'agent',
      );
    for (const change of entry.texts) {
      const added = change.after !== undefined || change.link === 'added';
      if (change.field === 'kept_pull_request')
        say(
          [
            added ? 'linked ' : 'unlinked ',
            pullRequest(change.after ?? change.before),
          ],
          'pull-request',
        );
      else if (change.field === 'chat')
        say(
          [
            added ? 'linked ' : 'unlinked ',
            change.opens?.kind === 'chat'
              ? {
                  text: change.opens.title
                    ? `the chat “${change.opens.title}”`
                    : 'a chat',
                  opens: change.opens,
                }
              : 'a chat',
          ],
          'link',
        );
      else if (change.field === 'parent')
        say(
          change.opens?.kind === 'task'
            ? [
                added ? 'made it part of ' : 'took it out of ',
                { text: `“${change.opens.title}”`, opens: change.opens },
              ]
            : added
              ? 'made it part of another Task'
              : 'took it out of its Task',
          'link',
        );
      else if (change.field === 'work_item')
        say(added ? 'linked an issue' : 'unlinked its issue', 'link');
      else if (change.field === 'close_on_merge')
        say(
          added
            ? 'let it finish when its pull requests are merged'
            : 'stopped it from finishing when its pull requests are merged',
          'pull-request',
        );
      else if (change.field === 'pull_request_watch')
        say('changed how its pull requests are watched', 'pull-request');
      else if (change.field === 'overview_reopened')
        say('brought it back to the Overview', 'state');
      else if (change.field === 'moving_away')
        say('began to move it to another Station', 'state');
      else if (change.field === 'moved_here')
        say('moved it here from another Station', 'made');
    }
  }
  const notes = [
    tooLongToKeep(text('plan'))
      ? 'The plan was too long to keep the old text'
      : undefined,
    entry.unconfirmed
      ? 'Not confirmed: Station stopped while saving'
      : undefined,
    handedOver ? 'Handed over, work started' : undefined,
    entry.by.kind === 'station' && entry.by.reason
      ? STATION_REASONS[entry.by.reason]
      : undefined,
    entry.by.kind === 'agent' && entry.by.for
      ? `for ${entry.by.for.you ? 'you' : personName(entry.by.for)}`
      : undefined,
    entry.by.kind === 'agent' && entry.by.unverified
      ? 'Station could not confirm which chat this came from'
      : undefined,
    entry.by.kind === 'automation' && entry.by.setUpBy
      ? entry.by.setUpBy.you
        ? 'Your automation'
        : `${personName(entry.by.setUpBy)}’s automation`
      : undefined,
    entry.textsRemovedBy
      ? `Text removed by ${lowerYou(historyWho(entry.textsRemovedBy, agents).name)}`
      : undefined,
  ].filter((note) => note !== undefined);
  // The first text of a new Task is nothing anybody replaced. A later change
  // shows it, and there it can be removed.
  const texts = made ? [] : line.texts;
  return {
    ...line,
    texts,
    ...spoken(
      said.length ? listed(said) : handedOver ? [] : ['changed this Task'],
    ),
    mark: mark ?? 'state',
    ...(handedOver ? { to: handedOver } : {}),
    ...(notes.length ? { note: notes.join(' · ') } : {}),
    removable:
      canRemoveTexts &&
      texts.some(
        (change) =>
          !change.removed &&
          (change.before !== undefined || change.after !== undefined),
      ),
  };
}

/** Neither text, though it was neither removed nor kept from this reader. */
const tooLongToKeep = (plan: TaskHistoryText | undefined) =>
  plan !== undefined &&
  !plan.removed &&
  !plan.link &&
  plan.before === undefined &&
  plan.after === undefined;

const lowerYou = (name: string) => (name === 'You' ? 'you' : name);

const spoken = (words: readonly HistoryWord[]) => ({
  words,
  did: words
    .map((word) => (typeof word === 'string' ? word : word.text))
    .join(''),
});

/** "renamed it, linked a chat and asked for a review" */
const listed = (said: readonly HistoryWord[][]): HistoryWord[] =>
  said.flatMap((words, index) => [
    ...(index === 0 ? [] : [index === said.length - 1 ? ' and ' : ', ']),
    ...words,
  ]);

export interface HistoryStage {
  key: TaskBoardLane | TaskBoardShelf;
  label: string;
  look: 'past' | 'now' | 'ahead';
  /** "1h 22m", "since 2:20 PM". Absent when it is not known. */
  time?: string;
  /** Who has it there. Nobody has a Task that only waits. */
  has?: HistoryWho;
}

const LANES: readonly TaskBoardLane[] = [
  'todo',
  'in_progress',
  'in_review',
  'done',
];
const DAY = 86_400_000;

function lasted(ms: number): string {
  if (ms < DAY) return formatDuration(ms, 'compact');
  const days = Math.round(ms / DAY);
  return days === 1 ? '1 day' : `${days} days`;
}

/**
 * Where the Task was and for how long. A state it came back to is one part,
 * with its times added up. The four lanes always stand there; Backlog, Blocked
 * and Canceled only when the Task was in them.
 */
export function historyStages(
  history: Pick<TaskHistory, 'states'>,
  status: TaskStatus,
  agents: AgentNames,
  now: number,
): HistoryStage[] {
  const current = group(status);
  const spent = new Map<string, number>();
  const seen = new Set<string>([current]);
  const holder = new Map<string, HistoryWho>();
  let since: number | undefined;
  let handedOverBy: HistoryWho | undefined;
  for (const [index, state] of history.states.entries()) {
    if (!state.status) continue;
    const at = Date.parse(state.at);
    const key = group(state.status.after);
    if (state.status.before) seen.add(group(state.status.before));
    seen.add(key);
    const next = history.states
      .slice(index + 1)
      .find((later) => later.status && group(later.status.after) !== key);
    const before = index > 0 ? history.states[index - 1]?.status : undefined;
    const stays = before && group(before.after) === key;
    if (next) {
      if (!stays)
        spent.set(
          key,
          (spent.get(key) ?? 0) + Math.max(0, Date.parse(next.at) - at),
        );
    } else if (key === current && !stays) since = at;
    if (key === 'in_progress') {
      // Whoever handed it over this time. An automation or an agent that began
      // by itself is nobody the result could come back to.
      handedOverBy =
        state.by.kind === 'person' ? historyWho(state.by, agents) : undefined;
      const has = state.agent
        ? { name: agentName(state.agent, agents), look: 'agent' as const }
        : handedOverBy;
      if (has) holder.set(key, has);
      else holder.delete(key);
    }
    if (key === 'in_review') {
      if (handedOverBy) holder.set(key, handedOverBy);
      else holder.delete(key);
    }
  }
  const shelves = (['blocked', 'backlog', 'canceled'] as const).filter((key) =>
    seen.has(key),
  );
  const order: HistoryStage['key'][] = [
    ...shelves.filter((key) => key === 'backlog'),
    ...LANES.slice(0, 2),
    ...shelves.filter((key) => key === 'blocked'),
    ...LANES.slice(2),
    ...shelves.filter((key) => key === 'canceled'),
  ];
  return order.map((key) => {
    const earlier = spent.get(key);
    const time =
      key !== current
        ? earlier === undefined
          ? undefined
          : lasted(earlier)
        : since === undefined
          ? undefined
          : [
              earlier ? `${lasted(earlier)} and` : '',
              now - since < DAY
                ? `since ${clock(since)}`
                : `since ${day(since)}`,
            ]
              .filter(Boolean)
              .join(' ');
    const has = holder.get(key);
    return {
      key,
      label: taskBoardGroupLabel(key),
      look: key === current ? 'now' : seen.has(key) ? 'past' : 'ahead',
      ...(time ? { time } : {}),
      ...(has && seen.has(key) ? { has } : {}),
    };
  });
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (at: number) =>
  new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
