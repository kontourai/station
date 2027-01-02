import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import { ownedWorkUnknownReasons } from '@kontourai/station-contracts/session-attention';
import { taskAwaitsAnswer } from '@kontourai/station-contracts/task-memory';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { pairedStationName } from '../../components/StationRunLabel';
import type { ChatStationBindingV1 } from '../../connections/station-connection';
import {
  chatBelongsToStation,
  conversationStateKey,
} from '../../connections/station-state';
import type { ChatUIState } from '../../contexts/active-chats-state';
import { serverWorkLive } from '../../utils/conversation-activity';
import {
  orchestrationLifecycleLabel,
  sessionAttentionKind,
} from '../../utils/session-state';
import { toolNameWordsIfLoaded } from '../../utils/tool-name-words';
import { requestAttentionKind } from '../../utils/waiting-approvals';
import { groupDelegatedSessionRuns } from '../sessions/run-groups';
import {
  chatQueuedToSend,
  type HomeWorkItem,
  unconfirmedOutboundTurns,
} from './home-view-model';

/**
 * THE FACTS BEHIND A ROW'S STATUS WORDS (#3042), derived BESIDE the work
 * item rather than carried on it.
 *
 * `HomeWorkItem` is the workspace-home projection surface: adding a field to
 * it widens the Home role's projection record and drops every granted Home
 * back to the built-in until it is re-consented. These facts are therefore a
 * parallel record keyed by item id, the same shape as the hover card's
 * `gitLocation`: a host that holds the session and chat records derives them
 * with `buildWorkFacts` and hands them to the row.
 *
 * Status facts refine the item's own ladder. Recorded parent links affect
 * presentation only: a run sits in its most urgent member's lane, while
 * each member retains its own status and controls.
 */

/**
 * WHAT a `Needs attention` item is waiting on. Each kind is a fact the
 * server or the chat store already records; none is inferred from copy.
 *
 * - `approval`: an open approval, permission or confirmation request (the
 *   session's `review_pending` fold or `pendingReview` flag; a chat's
 *   `pendingApprovals`).
 * - `answer`: an open `input` request (`needs_input` reached through
 *   `input_requested`).
 * - `interrupted`: the turn was cut short by a restart and recovery parked
 *   the session on `needs_input` (`transitionReason: 'runtime_exit'`).
 * - `blocked`: the session's `blocked` state, or a durable Task's.
 * - `queued`: a send queued on this device while offline.
 * - `waiting`: owed something, kind not recorded.
 *
 * A message whose delivery nothing can confirm is not one of these: nothing
 * is owed and nothing waits to send, so it is a flag beside the status
 * (`WorkFacts.unconfirmedDelivery`), never a status of its own (#5398).
 */
export type WorkAttentionKind =
  | 'approval'
  | 'answer'
  | 'interrupted'
  | 'blocked'
  | 'queued'
  | 'waiting';

/**
 * What the server's `ConversationTurnActivity` says is in flight. Copied,
 * never re-derived: the open turn's start, the most recently started tool
 * still running inside it, and the reported running child count.
 */
export interface WorkActivity {
  turnStartedAt?: string;
  toolName?: string;
  childWorkCount?: number;
}

export interface WorkFacts {
  /**
   * When a durable Task was created (`TaskRecord.createdAt`). The one fact a
   * list row can show that differs between Tasks named alike.
   */
  taskCreatedAt?: string;
  /**
   * The Session a durable Task runs in now, once its conversation has moved on
   * from the first one the Task names (`currentExecution`).
   */
  taskRunSessionId?: string;
  taskOpenQuestionCount?: number;
  taskQuestionsUnavailable?: true;
  taskAttention?:
    | { kind: 'question'; createdAt: string; waits?: readonly string[] }
    | { kind: 'review' | 'verification' | 'blocked'; createdAt: string }
    | {
        kind: 'failed-checks';
        version: string;
        pullRequest: string;
        checks: string[];
      };
  pullRequests?: ConversationListItem['pullRequests'];
  /** A search row leads with the PR that matched the current query. */
  matchedPullRequest?: NonNullable<
    ConversationListItem['pullRequests']
  >[number];
  observedWorkspace?: ConversationListItem['observedWorkspace'];
  chatBinding?: ChatStationBindingV1;
  /** Host-only detail reads and controls must not borrow a bound receiver ID. */
  hostDetails?: boolean;
  /** A completed local delegation with an idle Session available for follow-up. */
  resumableDelegationResult?: true;
  /** Recorded run root, resolved against this presentation's row identities. */
  runRootId?: string;
  station?: { id: string; label: string };
  /** The channel or Task the chat was asked in, until the person writes in it. */
  askedIn?: OrchestrationSessionSummary['askedIn'];
  /** That Station didn't answer the last looks: the state is the last known. */
  stationSilent?: true;
  attention?: WorkAttentionKind;
  attentionStartedAt?: number;
  /** What cut the work off, where `attention` is `interrupted`. */
  interruptedWork?: OrchestrationSessionSummary['interruptedWork'];
  /**
   * How many requests of this row stand open in the bell. Absent while the
   * bell has not answered, and for a chat on another Station: then the row's
   * own state says whether it needs the person.
   */
  openRequests?: number;
  /** How many messages the person wrote here were not sent. One request. */
  notSent?: number;
  activity?: WorkActivity;
  /**
   * #5398: messages this device sent in this conversation whose delivery
   * nothing can confirm (`unconfirmedOutboundTurns`), oldest first, with the
   * chat that holds each. A device-local fact read from this device's outbox,
   * beside the conversation's synced status: it never moves the row to
   * another lane and never settles or reopens the conversation. The row shows
   * it as the flag "Last message may not have arrived" with Check.
   */
  unconfirmedDelivery?: readonly {
    chatSessionId: string;
    clientTurnId: string;
    createdAt: number;
  }[];
  ownedWorkState?: NonNullable<
    OrchestrationSessionSummary['ownedWork']
  >['state'];
  ownedWorkInFlight?: boolean;
  ownedStopReasons?: readonly string[];
  /**
   * The conversation's open or latest turn is one the engine opened on its
   * own (a reply to background work), not a send: the open turn's trigger
   * while it runs, the summary's `latestTurnTrigger` after. A fact beside the
   * item, not an item field, so the Home role projection is unchanged.
   */
  engineOpenedTurn?: true;
  /** An automation started this conversation (the inventory's `automation`). */
  startedByAutomation?: true;
  /**
   * The Session's latest turn completed at the engine's output limit
   * (`lastTurnCutOff`), so its reply is incomplete. Set only beside a
   * Completed label; the ladder then words the row Cut off, not Done.
   */
  cutOff?: true;
}

export function taskSessionDeliveryTurns(
  chatSessionId: string,
  chat: ChatUIState,
) {
  return unconfirmedOutboundTurns(chat).map((turn) => ({
    chatSessionId,
    ...turn,
  }));
}

export type WorkFactsById = ReadonlyMap<string, WorkFacts>;

/**
 * Most urgent first. An item reads ONE kind; this order decides which
 * survives when a chat and its session each recorded a different one.
 */
const WORK_ATTENTION_ORDER: readonly WorkAttentionKind[] = [
  'approval',
  'answer',
  'waiting',
  'queued',
  'blocked',
  'interrupted',
];

function moreUrgentAttention(
  left: WorkAttentionKind | undefined,
  right: WorkAttentionKind | undefined,
): WorkAttentionKind | undefined {
  if (!left || !right) return left ?? right;
  return WORK_ATTENTION_ORDER.indexOf(right) <
    WORK_ATTENTION_ORDER.indexOf(left)
    ? right
    : left;
}

type TurnActivity = NonNullable<
  OrchestrationSessionSummary['conversationActivity']
>;

/**
 * `threadId` names the execution the row stands for. The conversation's
 * record is shared by every child's summary, so the open turn's start and
 * tool are reported only when that turn is on THIS thread, and the running
 * child count only when this thread is the one the server would continue
 * (the gate `orchestrationLifecycleLabel` applies before it says Running).
 * A stuck earlier child must not borrow the current child's turn or its
 * sub-agents.
 */
function workActivityFrom(
  activity: TurnActivity | undefined,
  threadId: string | undefined,
): WorkActivity | undefined {
  if (!activity) return undefined;
  const openTurn =
    activity.openTurn &&
    (threadId === undefined || activity.openTurn.threadId === threadId)
      ? activity.openTurn
      : undefined;
  // In words ("Updating the plan", "Creating issue"), as the transcript's
  // running row reads, never the engine's raw name.
  const runningName = openTurn
    ? activity.runningTools?.at(-1)?.name
    : undefined;
  const toolName = runningName
    ? toolNameWordsIfLoaded(runningName, 'running').text
    : undefined;
  const childWorkCount =
    threadId === undefined || activity.currentThreadId === threadId
      ? activity.runningChildWork?.count
      : undefined;
  if (!openTurn && !childWorkCount) return undefined;
  return {
    ...(openTurn ? { turnStartedAt: openTurn.startedAt } : {}),
    ...(toolName ? { toolName } : {}),
    ...(childWorkCount ? { childWorkCount } : {}),
  };
}

/**
 * What a chat is waiting on, from the same three facts `chatLifecycleLabel`
 * reads for `Needs attention`, most specific first; `undefined` when the
 * chat holds none of them. `orchestrationStatus: 'awaiting-approval'` is the
 * coarse process status both an approval and a question map to, so alone it
 * says only "waiting".
 */
function chatAttentionKind(chat: ChatUIState): WorkAttentionKind | undefined {
  // Requests still waiting on the user, not every one open on the server: an
  // answered one waits on the engine (utils/waiting-approvals).
  const requestKind = requestAttentionKind(chat);
  if (requestKind) return requestKind;
  if (chatQueuedToSend(chat)) return 'queued';
  if (chat.orchestrationStatus === 'awaiting-approval') return 'waiting';
  return undefined;
}

interface WorkFactSources {
  items: readonly HomeWorkItem[];
  inventoryById?: ReadonlyMap<string, ConversationListItem>;
  chats?: Readonly<Record<string, ChatUIState>>;
  sessions?: readonly OrchestrationSessionSummary[];
  tasks?: readonly TaskListRecord[];
  /** Same shape `buildHomeWorkItems` takes; keyed back by the item's id. */
  remoteEnvironments?: readonly {
    environmentId: string;
    sessions: readonly OrchestrationSessionSummary[];
  }[];
}

/**
 * Derives each item's facts from the records the item was built from: its
 * session by `orchestrationThreadId` (or, for a remote row, by the same
 * namespaced id the item carries), its chat by `chatSessionId`, its durable
 * Task by id. An item with no record here gets no entry, and its row says
 * only what its label says.
 */
export function buildWorkFacts({
  items,
  inventoryById,
  chats = {},
  sessions = [],
  tasks = [],
  remoteEnvironments = [],
}: WorkFactSources): Map<string, WorkFacts> {
  const sessionByThread = new Map(
    sessions.map((session) => [session.threadId, session]),
  );
  const remoteSessionById = new Map<string, OrchestrationSessionSummary>(
    remoteEnvironments.flatMap(({ environmentId, sessions: remote }) =>
      remote.map(
        (session) =>
          [`remote:${environmentId}:${session.threadId}`, session] as const,
      ),
    ),
  );
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  // #5398: every chat on this device that holds an unconfirmed message, by
  // the row identity `buildActiveChatTaskItems` gives it. Two chats can hold
  // one conversation (a reopen mints a new chat key); the merged row shows
  // only one of them, so the flag is read from all of them.
  const unconfirmedByRow = new Map<
    string,
    { chatSessionId: string; clientTurnId: string; createdAt: number }[]
  >();
  // A send waiting, or not sent, in any of those chats is the row's owed
  // "Queued to send", like its Needs attention label (`buildActiveChatTaskItems`).
  const queuedRows = new Set<string>();
  for (const [chatSessionId, chat] of Object.entries(chats)) {
    const turns = taskSessionDeliveryTurns(chatSessionId, chat);
    const queued = chatQueuedToSend(chat);
    if (turns.length === 0 && !queued) continue;
    const rowIds = new Set([
      chatSessionId,
      conversationStateKey(
        chat.stationBinding,
        chat.conversationId || chatSessionId,
      ),
    ]);
    for (const rowId of rowIds) {
      if (queued) queuedRows.add(rowId);
      if (turns.length === 0) continue;
      const held = unconfirmedByRow.get(rowId) ?? [];
      held.push(...turns);
      unconfirmedByRow.set(rowId, held);
    }
  }
  const facts = new Map<string, WorkFacts>();
  for (const item of items) {
    const session =
      item.kind === 'remote-session'
        ? remoteSessionById.get(item.id)
        : item.orchestrationThreadId
          ? sessionByThread.get(item.orchestrationThreadId)
          : undefined;
    const chat = item.chatSessionId ? chats[item.chatSessionId] : undefined;
    const entry: WorkFacts = {
      chatBinding: chat?.stationBinding,
      hostDetails:
        item.kind !== 'remote-session' &&
        item.delegationEnvironmentKind !== 'peer' &&
        session?.delegation?.environmentKind !== 'peer' &&
        (!chat || chatBelongsToStation(chat)),
    };
    if (
      entry.hostDetails &&
      item.lifecycleLabel === 'Completed' &&
      session?.delegation?.taskId &&
      (session.delegation.environmentKind === undefined ||
        session.delegation.environmentKind === 'current') &&
      session.controlMode !== 'read-only-attached' &&
      session.lifecycleState === 'idle' &&
      session.answerability.answerable
    ) {
      entry.resumableDelegationResult = true;
    }
    if (chat?.stationBinding && chat.stationBinding.affinity.kind !== 'host')
      entry.station = {
        id: chat.stationBinding.environmentId,
        label: chat.stationBinding.stationName,
      };
    if (
      session?.delegation?.environmentKind === 'peer' &&
      session.delegation.environmentId
    ) {
      entry.station = {
        id: session.delegation.environmentId,
        label: pairedStationName(session.delegation.environmentName),
      };
      if (session.delegation.statusUnavailable) entry.stationSilent = true;
    }
    if (
      session &&
      (session.conversationActivity?.openTurn
        ? session.conversationActivity.openTurn.trigger === 'provider'
        : session.latestTurnTrigger === 'provider')
    )
      entry.engineOpenedTurn = true;
    if (session?.askedIn) entry.askedIn = session.askedIn;
    if (unconfirmedByRow.size > 0 && item.kind !== 'remote-session') {
      const unconfirmed = [
        ...new Map(
          [
            ...(unconfirmedByRow.get(item.id) ?? []),
            ...(item.chatSessionId
              ? (unconfirmedByRow.get(item.chatSessionId) ?? [])
              : []),
          ].map((turn) => [turn.clientTurnId, turn] as const),
        ).values(),
      ].sort((left, right) => left.createdAt - right.createdAt);
      if (unconfirmed.length > 0) entry.unconfirmedDelivery = unconfirmed;
    }
    if (item.lifecycleLabel === 'Completed' && session?.lastTurnCutOff)
      entry.cutOff = true;
    const task = item.kind === 'task' ? taskById.get(item.id) : undefined;
    if (task?.createdAt) entry.taskCreatedAt = task.createdAt;
    const taskRun = sessionByThread
      .get(task?.sessionId?.trim() ?? '')
      ?.currentSessionId?.trim();
    if (taskRun && taskRun !== task?.sessionId?.trim())
      entry.taskRunSessionId = taskRun;
    if (task?.openQuestionCountUnavailable)
      entry.taskQuestionsUnavailable = true;
    if (item.lifecycleLabel === 'Needs attention') {
      if (task && taskAwaitsAnswer(task)) {
        entry.taskOpenQuestionCount = task.openQuestionCount;
        entry.taskAttention = {
          kind: 'question',
          createdAt: task.createdAt,
          waits: task.openAutomationWaitIds,
        };
      } else if (task?.status === 'blocked' && task.pullRequestWatchHold) {
        const { pullRequest, checks, at } = task.pullRequestWatchHold;
        entry.taskAttention = {
          kind: 'failed-checks',
          version: JSON.stringify([task.createdAt, pullRequest, at, checks]),
          pullRequest,
          checks,
        };
      } else if (
        task?.status === 'review' ||
        task?.status === 'verification' ||
        task?.status === 'blocked'
      ) {
        entry.taskAttention = { kind: task.status, createdAt: task.createdAt };
      }
      if (
        session?.lifecycleState === 'needs_input' &&
        session.lifecycleChangedAt
      ) {
        const start = Date.parse(session.lifecycleChangedAt);
        if (Number.isFinite(start)) entry.attentionStartedAt = start;
      }
      const attention = moreUrgentAttention(
        moreUrgentAttention(
          session && orchestrationLifecycleLabel(session) === 'Needs attention'
            ? sessionAttentionKind(session, chat?.answeredApprovals)
            : undefined,
          chat ? chatAttentionKind(chat) : undefined,
        ),
        moreUrgentAttention(
          moreUrgentAttention(
            entry.taskOpenQuestionCount ? 'answer' : undefined,
            task?.status === 'blocked' ? 'blocked' : undefined,
          ),
          item.kind !== 'remote-session' &&
            (queuedRows.has(item.id) ||
              (item.chatSessionId !== undefined &&
                queuedRows.has(item.chatSessionId)))
            ? 'queued'
            : undefined,
        ),
      );
      if (attention) entry.attention = attention;
      if (attention === 'interrupted' && session?.interruptedWork)
        entry.interruptedWork = session.interruptedWork;
    }
    if (item.lifecycleLabel === 'Running') {
      if (session?.ownedWork) {
        entry.ownedWorkState = session.ownedWork.state;
        entry.ownedWorkInFlight =
          session.hasActiveTurn === true ||
          session.ownedWork.runningChildCount > 0 ||
          session.ownedWork.pendingStops.some(
            ({ custody }) => custody !== 'unknown',
          );
        entry.ownedStopReasons = ownedWorkUnknownReasons(session.ownedWork);
      }
      const activity =
        workActivityFrom(session?.conversationActivity, session?.threadId) ??
        // The chat's own copy of the server record; a turn a Stop receipt
        // already settled is not reported as still open.
        (chat && serverWorkLive(chat) === true
          ? workActivityFrom(
              chat.conversationActivity?.openTurn?.turnId ===
                chat.stopSettledTurnId
                ? { ...chat.conversationActivity!, openTurn: undefined }
                : chat.conversationActivity,
              undefined,
            )
          : undefined);
      if (activity) entry.activity = activity;
    }
    if (entry.hostDetails !== false && !item.environmentId) {
      const conversation = inventoryById?.get(item.id);
      if (conversation?.pullRequests?.length)
        entry.pullRequests = conversation.pullRequests;
      if (conversation?.observedWorkspace)
        entry.observedWorkspace = conversation.observedWorkspace;
      if (conversation?.automation) entry.startedByAutomation = true;
    }
    facts.set(item.id, entry);
  }
  if (sessions.some((session) => session.delegation?.parentTaskId)) {
    const itemByThread = new Map<string, HomeWorkItem>();
    for (const item of items) {
      if (item.kind === 'remote-session') continue;
      for (const threadId of item.orchestrationThreadIds ??
        (item.orchestrationThreadId ? [item.orchestrationThreadId] : [])) {
        itemByThread.set(threadId, item);
      }
    }
    for (const presentation of groupDelegatedSessionRuns(sessions)) {
      if (presentation.kind !== 'run') continue;
      const root = itemByThread.get(presentation.run.parent.threadId);
      if (!root) continue;
      for (const member of presentation.run.members.slice(1)) {
        const child = itemByThread.get(member.threadId);
        if (!child || child.id === root.id) continue;
        facts.set(child.id, { ...facts.get(child.id), runRootId: root.id });
      }
    }
  }
  const taskItems = items.filter((item) => item.kind === 'task');
  if (taskItems.length === 0) return facts;
  // Index row positions: repeated links from one Task count once, but two
  // candidate rows are ambiguous even if they have the same Task id.
  const ownerByIdentity = new Map<string, number | null>();
  for (const [index, task] of taskItems.entries()) {
    for (const id of [
      task.taskSessionId,
      ...(taskById.get(task.id)?.workChatConversationIds ?? []),
    ]) {
      if (id !== undefined)
        ownerByIdentity.set(id, mergeOwner(ownerByIdentity.get(id), index));
    }
  }
  for (const item of items) {
    if (item.kind === 'task' || item.kind === 'remote-session') continue;
    let owner: number | null | undefined;
    for (const id of [
      item.id,
      item.chatSessionId,
      item.conversationId,
      item.orchestrationThreadId,
      ...(item.orchestrationThreadIds ?? []),
    ]) {
      if (id === undefined) continue;
      const candidate = ownerByIdentity.get(id);
      if (candidate === undefined) continue;
      owner = mergeOwner(owner, candidate);
      if (owner === null) break;
    }
    if (owner === undefined) continue;
    if (owner !== null)
      facts.set(item.id, {
        ...facts.get(item.id),
        runRootId: taskItems[owner].id,
      });
    else {
      const entry = { ...facts.get(item.id) };
      delete entry.runRootId;
      facts.set(item.id, entry);
    }
  }
  return facts;
}

/** No match preserves a delegated root. Conflicting claims clear it. */
function mergeOwner(
  current: number | null | undefined,
  candidate: number | null,
) {
  return current === undefined || current === candidate ? candidate : null;
}
