// archive#1301 — "Background tasks" Running/Finished projection folded
// client-side from events already streaming (design plan on issue #1301).
// Same module-scope external-store shape as `active-chats-store`
// (subscribe/getSnapshot/notify), split into pure fold functions (this file)
// so the fold logic is unit-testable without a React tree.
//
// Card lifecycle (exact events — see the #1301 plan §2/§3):
// - Tool/Shell card (kind 'tool', chat's own threadId): opened by
//   `tool.started`, detail refreshed by `tool.progress`, closed by
//   `tool.completed`. Safety net: `turn.completed`/`turn.aborted`/
//   `session.exited` on that thread closes any still-open tool cards as
//   Stopped (a tool that never got its own `tool.completed`).
// - Agent/Delegate card (kind 'agent', delegate threadId bound via
//   `metadata.taskId === threadId` + `metadata.parentTaskId`): opened by the
//   bind event (`session.started`/`session.configured`) or the delegate's own
//   `turn.started` (title from the prompt's first line), closed by
//   `turn.completed` (Completed), `turn.aborted` (Stopped),
//   `session.exited`/`runtime.error` (Stopped/Failed).
// - Provider background subagent card (Claude Code backgrounded Task): NOT
//   folded here — merged at selector level from the existing
//   `ChatUIState.backgroundTasks` registry (`selectChatBackgroundTasks`),
//   deduped by `toolCallId` (a provider task suppresses the raw tool card it
//   was spawned from).
import {
  type ChildWorkDisplayStatus,
  type ChildWorkItem,
  type ChildWorkRegistryState,
  childWorkCutOff,
  childWorkDisplayStatus,
} from '@kontourai/station-contracts/child-work';
import {
  isOlderHostSequence,
  type OrchestrationDelegationContext,
  sameTurnIdentity,
  summaryActiveIdentity,
  summaryTerminalIdentity,
  type TurnIdentity,
} from '@kontourai/station-contracts/orchestration';
import { runtimeEventContentText } from '@kontourai/station-contracts/runtime-event-content';
import {
  isDeferredRetriableTurnError,
  isProviderTriggeredTurn,
} from '@kontourai/station-contracts/runtime-events';
import type { ChatStationBindingV1 } from '../connections/station-connection';
import {
  type StationStateSource,
  stationPartitionKey,
  stationStateKey,
} from '../connections/station-state';
import { eventStreamPosition } from '../hooks/orchestration/streamPosition';
import type {
  OrchestrationEvent,
  OrchestrationSnapshotPayload,
} from '../hooks/orchestration/types';
import { modelIdentityLabel } from '../utils/modelCapabilities';
import { parseEpochMs } from '../utils/parseEpochMs';
import type { ChatBackgroundTask } from './active-chats-state';
import { childWorkGlobalStore } from './child-work-global-store';

type BackgroundTaskKind = 'tool' | 'agent';
type BackgroundTaskSource = 'tool-event' | 'delegate-session' | 'provider-task';
export type BackgroundTaskState =
  | 'running'
  | 'completed'
  | 'stopped'
  /**
   * station#1558: the session ended with this call still open, so no result
   * can ever arrive. Distinct from `stopped` (which names a stop someone
   * asked for — a turn abort, a session exit, the orphan safety net below)
   * and from `failed`: Station observed no failure, only the absence of any
   * outcome.
   */
  | 'unresolved'
  /**
   * #2459: a stop was requested and the engine never confirmed it. Not
   * `stopped` — that would claim the stop took effect.
   */
  | 'stopped-unconfirmed'
  /**
   * The engine process a child ran in ended while it ran. Not `stopped`
   * (nobody asked for it) and not `unresolved` (the end was observed).
   */
  | 'interrupted'
  | 'failed';

export interface BackgroundTaskEntry {
  /** toolCallId | delegate threadId | provider taskId — already globally unique. */
  id: string;
  kind: BackgroundTaskKind;
  source: BackgroundTaskSource;
  chatThreadId: string;
  title: string;
  delegationTitle?: string;
  detail?: string;
  /** A tool card's tool, kept even when a description names the card. */
  toolName?: string;
  /**
   * A tool card's arguments as one bounded display line (the command, path,
   * URL or query it ran with), so the expanded row says what ran.
   */
  toolInput?: string;
  latestTool?: string;
  /**
   * When the card's work started, on this client's clock basis. #2459:
   * absent for a provider subagent whose spawning tool call this client never
   * saw — no start was reported, and "now" is not one.
   */
  startedAt?: number;
  endedAt?: number;
  /**
   * When the host recorded this card's terminal fact (epoch ms), and only
   * then: never a fallback clock. `endedAt` may stand in for a time the host
   * did not give (the session's last event, this browser's clock) so a card
   * can be shown and pruned; ordering one terminal fact against another reads
   * this field alone.
   */
  terminalAt?: number;
  /**
   * The turn (and invocation) a delegate card is waiting on: the latest the
   * host started on it. Only a terminal event for this turn and invocation
   * settles or relabels the card; one for another turn (a delayed completion
   * of an earlier turn) does not. Absent until a turn start was seen, and for
   * hosts that stamp no identity.
   */
  turnId?: string;
  invocationId?: string;
  /**
   * The host's own order for the fact this card last took (a turn start, or
   * the terminal event that settled it): the event store's global sequence,
   * from the SSE frame id or the summary's `activeTurnSequence` /
   * `lastTurnTerminalSequence`. When both a fact and the card have one, a
   * lower sequence never changes the card. Absent where the host sent none.
   */
  sequence?: number;
  /**
   * The stream epoch `sequence` was recorded in. Global sequences compare only
   * within one epoch (a replacement event store restarts them), so a sequence
   * from another epoch counts as absent.
   */
  sequenceEpoch?: string;
  state: BackgroundTaskState;
  /**
   * Only on a `completed` delegate: its latest reply stopped at the engine's
   * output limit (`ChildWorkItem.cutOff`). The card reads "Cut off".
   */
  cutOff?: true;
  /** Transcript link for an agent/delegate card. */
  delegateThreadId?: string;
  /**
   * station#1877: the execution-session thread a provider task belongs to,
   * which a task-scoped stop must address. Absent on delegate and tool cards,
   * whose controls key off `delegateThreadId` and the chat thread instead.
   */
  sessionThreadId?: string;
  /** A task-scoped stop seam that the UI may safely expose. */
  stop?: {
    kind: 'delegate-interrupt' | 'turn-interrupt' | 'provider-task-stop';
  };
}

export interface BackgroundTasksState {
  entries: Record<string, BackgroundTaskEntry>;
  /**
   * The stream epoch this partition is reading, as the event stream last named
   * it. Host sequences recorded on cards belong to it.
   */
  streamEpoch?: string;
  /** delegate threadId (taskId) -> parent chat threadId. */
  delegateParents: Record<string, string>;
  /** Some raw tool cards were dropped; counts describe only retained rows. */
  limitedToolChats?: Record<string, true>;
  /** Present after chat lifecycle tracking begins; retains only open aliases. */
  openChatThreads?: Record<string, true>;
  /** Source-scoped reporter to chat association for engine subagents. */
  providerReporters?: Record<string, string>;
}

/** Finished list is bounded per chat, drop-oldest (by end time), per the plan §3. */
export const FINISHED_LIMIT_PER_CHAT = 50;
const RUNNING_TOOL_LIMIT_PER_CHAT = 100;
const CLOSED_CHAT_ROW_LIMIT = 150;
const CLOSED_CHAT_RECOVERY_LIMIT = 50;

export function createEmptyBackgroundTasksState(): BackgroundTasksState {
  return { entries: {}, delegateParents: {} };
}

function parseTime(iso: string | undefined, fallback: number): number {
  return parseEpochMs(iso) ?? fallback;
}

function metaString(
  metadata: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = metadata?.[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function firstLine(text: string | undefined, limit = 80): string | undefined {
  if (!text) return undefined;
  const line = text.split('\n')[0]?.trim();
  if (!line) return undefined;
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

const CHILD_WORK_CARD_STATE: Record<
  ChildWorkDisplayStatus,
  BackgroundTaskState
> = {
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  cancelled: 'stopped',
  // #2459: a stop nobody confirmed is not a stop that happened.
  'stopped-unconfirmed': 'stopped-unconfirmed',
  unresolved: 'unresolved',
  interrupted: 'interrupted',
};

/**
 * #2456: the ONE renderer from provider-neutral child work to a card. Every
 * delegate card and every provider-subagent card is built here; the per-
 * producer branches keep each card's members exactly what the pre-contract
 * builders produced, which `background-tasks-child-work-parity.test.ts` pins
 * member for member.
 *
 * `placement` carries what a child-work item does not know about the card:
 * which chat shows it, the card's start time on this client's clock basis,
 * and a title the caller already resolved.
 */
export function backgroundTaskEntryFromChildWork(
  item: ChildWorkItem,
  placement: {
    chatThreadId: string;
    startedAt: number | undefined;
    title?: string;
  },
): BackgroundTaskEntry {
  const state = CHILD_WORK_CARD_STATE[childWorkDisplayStatus(item)];
  if (item.producer === 'station-delegate') {
    return {
      id: item.childId,
      kind: 'agent',
      source: 'delegate-session',
      chatThreadId: placement.chatThreadId,
      delegateThreadId: item.childId,
      ...(item.controls?.stop ? { stop: { kind: item.controls.stop } } : {}),
      title: placement.title ?? item.title ?? 'Delegated task',
      startedAt: placement.startedAt,
      state,
      ...(childWorkCutOff(item) ? { cutOff: true as const } : {}),
    };
  }
  return {
    id: item.childId,
    kind: 'agent',
    source: 'provider-task',
    chatThreadId: placement.chatThreadId,
    title: placement.title || item.title || item.kindLabel || 'Background task',
    // #2457: the child's live status line when it reports one, else its kind.
    // #3163: else its own reported model (Codex children carry no kind).
    detail:
      item.progress ??
      item.kindLabel ??
      (item.model?.id ? modelIdentityLabel(item.model.id) : undefined),
    ...(item.latestTool ? { latestTool: item.latestTool } : {}),
    ...(placement.startedAt !== undefined
      ? { startedAt: placement.startedAt }
      : {}),
    state,
    ...(item.reporterThreadId
      ? { sessionThreadId: item.reporterThreadId }
      : {}),
    ...(item.controls?.stop && item.reporterThreadId
      ? {
          // station#1877: task-scoped, so stopping one subagent leaves its
          // siblings and the turn running. Deliberately NOT 'turn-interrupt'
          // as a fallback — that ends every other subagent too. Offered only
          // when the reporting session is known, since without it there is
          // nothing to address and a dead button is worse than none.
          stop: { kind: item.controls.stop },
        }
      : {}),
  };
}

/** A delegate this client is binding from its own events, as child work. */
function delegateChildWork(
  delegateThreadId: string,
  parentTaskId: string,
): ChildWorkItem {
  return {
    producer: 'station-delegate',
    reporterThreadId: delegateThreadId,
    childId: delegateThreadId,
    status: 'running',
    parent: { taskId: parentTaskId },
    controls: { stop: 'delegate-interrupt' },
  };
}

/**
 * A pre-contract CLIENT-TRANSLATED provider task (`ChatUIState.backgroundTasks`)
 * back as child work, for the one renderer. Absent `sessionThreadId` leaves
 * no stop control, exactly as before.
 */
function providerTaskChildWork(task: ChatBackgroundTask): ChildWorkItem {
  return {
    producer: 'engine-subagent',
    reporterThreadId: task.sessionThreadId ?? '',
    childId: task.taskId,
    status: 'running',
    ...(task.description ? { title: task.description } : {}),
    ...(task.subagentType ? { kindLabel: task.subagentType } : {}),
    ...(task.model ? { model: task.model } : {}),
    ...(task.progress ? { progress: task.progress } : {}),
    ...(task.latestTool ? { latestTool: task.latestTool } : {}),
    // #2459: a stop only for a child that carried the seam itself, and only
    // with a session to address it to. A session thread alone is not a seam:
    // deriving one from it offered a Codex child a Stop wired to nothing.
    ...(task.sessionThreadId && task.stop === 'provider-task-stop'
      ? { controls: { stop: 'provider-task-stop' as const } }
      : {}),
  };
}

/** A card's end for ordering: its end, else its start, else the oldest. */
function settledAt(entry: BackgroundTaskEntry): number {
  return entry.endedAt ?? entry.startedAt ?? 0;
}

/** Bounds a chat's finished list, dropping the oldest-ended entries first. */
function pruneFinished(
  state: BackgroundTasksState,
  entries: Record<string, BackgroundTaskEntry>,
  chatThreadId: string,
): BackgroundTasksState {
  const retired = Object.values(entries).filter(
    (entry) =>
      entry.chatThreadId === chatThreadId &&
      entry.state !== 'running' &&
      entry.state !== 'unresolved' &&
      state.openChatThreads !== undefined &&
      !state.openChatThreads[chatThreadId],
  );
  if (retired.length) {
    entries = { ...entries };
    const delegateParents = { ...state.delegateParents };
    for (const entry of retired) {
      delete entries[entry.id];
      delete delegateParents[entry.id];
    }
    state = { ...state, delegateParents };
  }
  const finishedIds = Object.values(entries)
    .filter((entry) => entry.chatThreadId === chatThreadId)
    .filter((entry) => entry.state !== 'running')
    .sort((a, b) => settledAt(a) - settledAt(b))
    .map((entry) => entry.id);
  const excess = finishedIds.length - FINISHED_LIMIT_PER_CHAT;
  if (excess <= 0) return { ...state, entries };
  const next = { ...entries };
  for (let i = 0; i < excess; i++) delete next[finishedIds[i]];
  return pruneUnrepresentedBindings({ ...state, entries: next });
}

/** Inactive legacy rows have no card to participate in finished-card pruning. */
function pruneUnrepresentedBindings(
  state: BackgroundTasksState,
): BackgroundTasksState {
  const byParent = new Map<string, string[]>();
  for (const [threadId, parent] of Object.entries(state.delegateParents)) {
    if (state.entries[threadId]) continue;
    const ids = byParent.get(parent) ?? [];
    ids.push(threadId);
    byParent.set(parent, ids);
  }
  let delegateParents = state.delegateParents;
  for (const ids of byParent.values()) {
    const excess = ids.length - FINISHED_LIMIT_PER_CHAT;
    if (excess <= 0) continue;
    if (delegateParents === state.delegateParents)
      delegateParents = { ...delegateParents };
    for (const id of ids.slice(0, excess)) delete delegateParents[id];
  }
  return delegateParents === state.delegateParents
    ? state
    : { ...state, delegateParents };
}

const TOOL_INPUT_LIMIT = 240;
const TOOL_INPUT_KEYS = [
  'command',
  'cmd',
  'file_path',
  'path',
  'url',
  'query',
  'pattern',
  'prompt',
] as const;

/**
 * The argument a reader recognizes the call by, else the arguments as JSON,
 * as a single display line of at most TOOL_INPUT_LIMIT characters. A display
 * summary, never a value anything executes or parses back.
 */
function toolInputSummary(
  args: Record<string, unknown> | undefined,
): string | undefined {
  if (!args) return undefined;
  const named = TOOL_INPUT_KEYS.map((key) => args[key]).find(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  let text = named;
  if (text === undefined) {
    const { description: _description, ...rest } = args;
    if (Object.keys(rest).length === 0) return undefined;
    try {
      text = JSON.stringify(rest);
    } catch {
      return undefined;
    }
  }
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return undefined;
  return line.length > TOOL_INPUT_LIMIT
    ? `${line.slice(0, TOOL_INPUT_LIMIT - 1)}…`
    : line;
}

function foldToolStarted(
  state: BackgroundTasksState,
  event: Extract<OrchestrationEvent, { method: 'tool.started' }>,
): BackgroundTasksState {
  const args =
    event.arguments && typeof event.arguments === 'object'
      ? (event.arguments as Record<string, unknown>)
      : undefined;
  const description =
    typeof args?.description === 'string' ? args.description : undefined;
  const toolInput = toolInputSummary(args);
  const entry: BackgroundTaskEntry = {
    id: event.toolCallId,
    kind: 'tool',
    source: 'tool-event',
    chatThreadId: event.threadId,
    title: description || event.toolName,
    toolName: event.toolName,
    ...(toolInput ? { toolInput } : {}),
    startedAt: parseTime(event.createdAt, Date.now()),
    state: 'running',
  };
  return boundRunningTools(
    state,
    { ...state.entries, [entry.id]: entry },
    event.threadId,
  );
}

function boundRunningTools(
  state: BackgroundTasksState,
  entries: Record<string, BackgroundTaskEntry>,
  chatThreadId: string,
): BackgroundTasksState {
  const running = Object.values(entries)
    .filter(
      (item) =>
        item.chatThreadId === chatThreadId &&
        item.kind === 'tool' &&
        item.state === 'running',
    )
    .sort((left, right) => (left.startedAt ?? 0) - (right.startedAt ?? 0));
  const excess = running.length - RUNNING_TOOL_LIMIT_PER_CHAT;
  if (excess <= 0) return { ...state, entries };
  for (const item of running.slice(0, excess)) delete entries[item.id];
  return {
    ...state,
    entries,
    limitedToolChats: { ...state.limitedToolChats, [chatThreadId]: true },
  };
}

function foldToolProgress(
  state: BackgroundTasksState,
  event: Extract<OrchestrationEvent, { method: 'tool.progress' }>,
): BackgroundTasksState {
  const existing = state.entries[event.toolCallId];
  if (
    existing?.chatThreadId !== event.threadId ||
    (existing.state !== 'running' && existing.state !== 'unresolved')
  )
    return state;
  if (existing.state === 'running' && existing.detail === event.message)
    return state;
  return boundRunningTools(
    state,
    {
      ...state.entries,
      [existing.id]: {
        ...existing,
        state: 'running',
        endedAt: undefined,
        detail: event.message,
      },
    },
    event.threadId,
  );
}

function foldToolCompleted(
  state: BackgroundTasksState,
  event: Pick<
    Extract<OrchestrationEvent, { method: 'tool.completed' }>,
    'toolCallId' | 'status' | 'createdAt'
  >,
): BackgroundTasksState {
  const existing = state.entries[event.toolCallId];
  // An `unresolved` card is the one settled state that is not final: the
  // engine can still report the real result after the session-end settle
  // (station#1569), and the transcript folds honour that correction, so the
  // card must too. Every other settled state stays put.
  const correctable =
    existing?.state === 'unresolved' && event.status !== 'unresolved';
  if (existing?.state !== 'running' && !correctable) return state;
  const nextState: BackgroundTaskState =
    event.status === 'success'
      ? 'completed'
      : event.status === 'cancelled'
        ? 'stopped'
        : event.status === 'unresolved'
          ? 'unresolved'
          : 'failed';
  const endedAt = parseTime(event.createdAt, Date.now());
  const entries = {
    ...state.entries,
    [existing.id]: { ...existing, state: nextState, endedAt },
  };
  return pruneFinished(state, entries, existing.chatThreadId);
}

function clearLimitedToolChat(
  state: BackgroundTasksState,
  threadId: string,
): BackgroundTasksState {
  if (!state.limitedToolChats?.[threadId]) return state;
  const limitedToolChats = { ...state.limitedToolChats };
  delete limitedToolChats[threadId];
  return { ...state, limitedToolChats };
}

/** Turn-terminal safety net: closes any still-open TOOL cards on `threadId` as Stopped. */
function closeOrphanedToolCards(
  state: BackgroundTasksState,
  threadId: string,
  atIso: string | undefined,
): BackgroundTasksState {
  const orphans = Object.values(state.entries).filter(
    (entry) =>
      entry.kind === 'tool' &&
      entry.chatThreadId === threadId &&
      entry.state === 'running',
  );
  if (orphans.length === 0) return state;
  const endedAt = parseTime(atIso, Date.now());
  const entries = { ...state.entries };
  for (const orphan of orphans) {
    entries[orphan.id] = { ...orphan, state: 'stopped', endedAt };
  }
  return pruneFinished(state, entries, threadId);
}

/**
 * Bind seam: `session.started`/`session.configured` carrying
 * `metadata.taskId === threadId` (this IS the delegate's own thread) and
 * `metadata.parentTaskId` (the calling chat, auto-stamped server-side for the
 * built-in assistant path — `mcp-manager.ts`). Opens the agent card at bind
 * time; `foldDelegateTurnStarted` refines the title once the prompt is known.
 */
function foldSessionLifecycle(
  state: BackgroundTasksState,
  event: Extract<
    OrchestrationEvent,
    { method: 'session.started' | 'session.configured' }
  >,
): BackgroundTasksState {
  const metadata =
    event.metadata && typeof event.metadata === 'object'
      ? (event.metadata as Record<string, unknown>)
      : undefined;
  const taskId = metaString(metadata, 'taskId');
  const parentTaskId = metaString(metadata, 'parentTaskId');
  if (!taskId || taskId !== event.threadId || !parentTaskId) return state;

  const alreadyBound = state.delegateParents[taskId] === parentTaskId;
  const existing = state.entries[taskId];
  if (alreadyBound && existing) return state;

  const delegateParents = alreadyBound
    ? state.delegateParents
    : { ...state.delegateParents, [taskId]: parentTaskId };

  if (existing) {
    return { ...state, delegateParents };
  }

  const entry = backgroundTaskEntryFromChildWork(
    delegateChildWork(taskId, parentTaskId),
    {
      chatThreadId: parentTaskId,
      startedAt: parseTime(event.createdAt, Date.now()),
      title: metaString(event.metadata, 'delegationTitle'),
    },
  );
  return {
    ...state,
    delegateParents,
    entries: {
      ...state.entries,
      [taskId]: {
        ...entry,
        ...(metaString(metadata, 'delegationTitle')
          ? { delegationTitle: metaString(metadata, 'delegationTitle') }
          : {}),
      },
    },
  };
}

function foldDelegateTurnStarted(
  state: BackgroundTasksState,
  event: Extract<OrchestrationEvent, { method: 'turn.started' }>,
): BackgroundTasksState {
  const existing = state.entries[event.threadId];
  const parentTaskId = state.delegateParents[event.threadId];
  const isKnownDelegate =
    Boolean(parentTaskId) || existing?.source === 'delegate-session';
  if (!isKnownDelegate) return state;

  const title =
    existing?.delegationTitle ??
    firstLine(runtimeEventContentText(event.prompt)?.text) ??
    existing?.title ??
    'Delegated task';
  const identity = nextCardTurnIdentity(existing, event);
  const sequence = eventStreamPosition(event);
  if (existing) {
    // A start the host ordered before what the card already took is older.
    if (isOlderHostSequence(sequence, recordedSequence(existing, state)))
      return state;
    if (
      existing.state === 'running' &&
      existing.title === title &&
      existing.turnId === identity.turnId &&
      existing.invocationId === identity.invocationId &&
      recordedSequence(existing, state) === sequence
    )
      return state;
    const reopened = existing.state !== 'running';
    return {
      ...state,
      entries: {
        ...state.entries,
        [existing.id]: {
          // A new turn is under way: the earlier reply's cut-off does not
          // describe it.
          ...(reopened ? withCutOff(existing, false) : existing),
          title,
          ...identity,
          ...sequenceFields(state, sequence),
          ...(reopened
            ? {
                state: 'running' as const,
                startedAt: parseTime(event.createdAt, Date.now()),
                endedAt: undefined,
                terminalAt: undefined,
                stop: { kind: 'delegate-interrupt' as const },
              }
            : {}),
        },
      },
    };
  }

  // Bind event was missed this connection (e.g. a fresh reconnect) but the
  // snapshot already recorded the parent binding — open the card now.
  const entry = backgroundTaskEntryFromChildWork(
    delegateChildWork(event.threadId, parentTaskId!),
    {
      chatThreadId: parentTaskId!,
      startedAt: parseTime(event.createdAt, Date.now()),
      title,
    },
  );
  return {
    ...state,
    entries: {
      ...state.entries,
      [entry.id]: {
        ...entry,
        ...identity,
        ...sequenceFields(state, sequence),
      },
    },
  };
}

/**
 * The turn identity a card waits on after `turn.started`, by the same rule the
 * host's lifecycle uses: a start that names a turn and an invocation sets
 * both; one with no invocation (a steer) keeps the invocation it steers
 * unless the engine opened the turn on its own.
 */
function nextCardTurnIdentity(
  existing: BackgroundTaskEntry | undefined,
  event: Extract<OrchestrationEvent, { method: 'turn.started' }>,
): { turnId: string | undefined; invocationId: string | undefined } {
  if (event.invocationId && event.turnId)
    return { turnId: event.turnId, invocationId: event.invocationId };
  if (existing?.invocationId && !isProviderTriggeredTurn(event))
    return { turnId: existing.turnId, invocationId: existing.invocationId };
  return { turnId: event.turnId, invocationId: undefined };
}

/** The host sequence a card recorded, if it was recorded in the epoch being read. */
function recordedSequence(
  card: BackgroundTaskEntry,
  state: BackgroundTasksState,
): number | undefined {
  return card.sequenceEpoch === state.streamEpoch ? card.sequence : undefined;
}

/** A host sequence as card fields, stamped with the epoch being read. */
function sequenceFields(
  state: BackgroundTasksState,
  sequence: number | undefined,
): { sequence: number | undefined; sequenceEpoch: string | undefined } {
  return sequence === undefined
    ? { sequence: undefined, sequenceEpoch: undefined }
    : { sequence, sequenceEpoch: state.streamEpoch };
}

/**
 * Whether a live terminal event is for the turn and invocation the card waits
 * on. Identity, not time, decides: a delayed completion of an earlier turn
 * never settles or relabels the card. A card with no recorded identity, and
 * an event that names none (a process exit), take the compatible answer.
 */
function isCardsTerminalEvent(
  card: BackgroundTaskEntry,
  event: { turnId?: string; invocationId?: string; recoveryTerminal?: unknown },
): boolean {
  if (
    card.turnId !== undefined &&
    event.turnId !== undefined &&
    event.turnId !== card.turnId
  )
    return false;
  if (
    card.invocationId !== undefined &&
    event.turnId !== undefined &&
    event.invocationId !== card.invocationId &&
    !event.recoveryTerminal
  )
    return false;
  return true;
}

/** `entry` with its cut-off fact set or cleared: a card never keeps an earlier reply's. */
function withCutOff(
  entry: BackgroundTaskEntry,
  cutOff: boolean,
): BackgroundTaskEntry {
  const { cutOff: _earlier, ...rest } = entry;
  return cutOff ? { ...rest, cutOff: true } : rest;
}

function closeDelegate(
  state: BackgroundTasksState,
  threadId: string,
  atIso: string | undefined,
  outcome: BackgroundTaskState,
  cutOff = false,
  identity?: {
    turnId?: string;
    invocationId?: string;
    recoveryTerminal?: unknown;
  },
  sequence?: number,
): BackgroundTasksState {
  const existing = state.entries[threadId];
  const parent = state.delegateParents[threadId];
  if (
    !existing &&
    parent &&
    state.openChatThreads !== undefined &&
    !state.openChatThreads[parent]
  ) {
    const delegateParents = { ...state.delegateParents };
    delete delegateParents[threadId];
    return { ...state, delegateParents };
  }
  if (
    existing?.source !== 'delegate-session' ||
    (existing.state !== 'running' && existing.state !== 'unresolved')
  ) {
    return state;
  }
  if (identity && !isCardsTerminalEvent(existing, identity)) return state;
  if (isOlderHostSequence(sequence, recordedSequence(existing, state)))
    return state;
  const endedAt = parseTime(atIso, Date.now());
  const terminalAt = parseEpochMs(atIso);
  const entries = {
    ...state.entries,
    [threadId]: {
      ...withCutOff(existing, cutOff && outcome === 'completed'),
      state: outcome,
      endedAt,
      terminalAt,
      ...sequenceFields(state, sequence),
    },
  };
  return pruneFinished(state, entries, existing.chatThreadId);
}

/**
 * Live-ingest fold — the seam called from `eventHandlers.ts` BEFORE the
 * `if (!chat) return` guard so delegate-thread events (never opened as a
 * chat) still reach this registry. Cheap method-switch; `content.*-delta`
 * (the highest-frequency events in the stream) exits before any other work,
 * and every branch returns the identical `state` reference on a no-op so the
 * store's `commit` can skip notifying subscribers — no render churn from
 * folding events a chat's UI doesn't otherwise care about.
 */
export function ingestBackgroundTaskEvent(
  state: BackgroundTasksState,
  event: OrchestrationEvent,
): BackgroundTasksState {
  switch (event.method) {
    case 'content.text-delta':
    case 'content.reasoning-delta':
      return state;
    case 'tool.started':
      return foldToolStarted(state, event);
    case 'tool.progress':
      return foldToolProgress(state, event);
    case 'tool.completed':
      return foldToolCompleted(state, event);
    case 'session.started':
    case 'session.configured':
      return foldSessionLifecycle(state, event);
    case 'turn.started':
      return foldDelegateTurnStarted(state, event);
    // Tool safety net (all three) + delegate close, per the plan's exact
    // status mapping — merged into one branch (rather than one per method)
    // to keep this switch's minified footprint down; DELEGATE_TERMINAL_OUTCOME
    // carries the one difference between them.
    case 'turn.completed':
    case 'turn.aborted':
    case 'session.exited': {
      const next = closeOrphanedToolCards(
        clearLimitedToolChat(state, event.threadId),
        event.threadId,
        event.createdAt,
      );
      return closeDelegate(
        next,
        event.threadId,
        event.createdAt,
        // OpenCode and Muse end an interrupted turn as `turn.completed` with
        // `finishReason: 'cancelled'`, which the server records as canceled:
        // the card reads stopped, as its summary will confirm.
        event.method === 'turn.completed' && event.finishReason === 'cancelled'
          ? 'stopped'
          : DELEGATE_TERMINAL_OUTCOME[event.method],
        // The terminal event itself says the reply stopped at the output
        // limit; the session summary that follows only confirms it.
        event.method === 'turn.completed' &&
          event.finishReason === 'max-tokens',
        // Only the turn and invocation the card waits on settles it; a
        // process exit names none.
        event.method === 'session.exited' ? undefined : event,
        eventStreamPosition(event),
      );
    }
    case 'runtime.error':
      // An error the engine says it will retry is not the turn's end.
      if (isDeferredRetriableTurnError(event)) return state;
      return closeDelegate(
        state,
        event.threadId,
        event.createdAt,
        'failed',
        false,
        event,
        eventStreamPosition(event),
      );
    default:
      return state;
  }
}

const DELEGATE_TERMINAL_OUTCOME: Record<
  'turn.completed' | 'turn.aborted' | 'session.exited',
  BackgroundTaskState
> = {
  'turn.completed': 'completed',
  'turn.aborted': 'stopped',
  'session.exited': 'stopped',
};

function snapshotSessionDelegateThreadId(session: {
  threadId: string;
  delegation?: OrchestrationDelegationContext;
}): string {
  return session.delegation?.taskId ?? session.threadId;
}

/**
 * #2456: a snapshot row's delegate as child work. A current server sends
 * `childWork.asChild` (`projectDelegateChildWork`); an older one sends only
 * `delegation`, read exactly as this reconcile always read it — any
 * `hasActiveTurn` other than an explicit `false` counts as live, and the
 * interrupt is offered unconditionally.
 */
function snapshotDelegateChildWork(
  session: OrchestrationSnapshotPayload['sessions'][number],
): ChildWorkItem | undefined {
  const asChild = session.childWork?.asChild;
  if (asChild?.producer === 'station-delegate') {
    // A host from before the nested flag reports a cut-off reply only as the
    // summary's own `lastTurnCutOff`; its `asChild` carries none. That summary
    // fact is the effective one, so an older host's completed delegate is read
    // the same as a current host's.
    return asChild.status === 'completed' &&
      asChild.cutOff !== true &&
      session.lastTurnCutOff === 'max-tokens'
      ? { ...asChild, cutOff: true }
      : asChild;
  }
  const delegation = session.delegation;
  if (!delegation) return undefined;
  return {
    producer: 'station-delegate',
    reporterThreadId: session.threadId,
    childId: session.threadId,
    status: session.hasActiveTurn !== false ? 'running' : 'unresolved',
    ...(delegation.parentTaskId
      ? { parent: { taskId: delegation.parentTaskId } }
      : {}),
    ...(delegation.targetId ? { kindLabel: delegation.targetId } : {}),
    controls: { stop: 'delegate-interrupt' },
  };
}

/** The running turn a summary names, as card fields (cleared when it names none). */
function activeIdentityFields(
  session: Parameters<typeof summaryActiveIdentity>[0],
): { turnId?: string; invocationId?: string } {
  const active = summaryActiveIdentity(session);
  return active
    ? { turnId: active.turnId, invocationId: active.invocationId }
    : { turnId: undefined, invocationId: undefined };
}

/** A card state a delegate's snapshot or summary can leave it in for good. */
const TERMINAL_CARD_STATES: ReadonlySet<BackgroundTaskState> = new Set([
  'completed',
  'failed',
  'stopped',
]);

/**
 * The one rule for a delegate card and an authoritative terminal fact from a
 * snapshot or summary (completed with its effective cut-off flag, stopped,
 * failed). Every snapshot settle and correction goes through it. `identity` is
 * the turn (and invocation) of the host's terminal fact, when the summary
 * carries one (`summaryTerminalIdentity`).
 *
 * - A card still running (or unresolved, against a child that says more)
 *   takes the child's terminal outcome, as it always did.
 * - With identity on both sides, identity orders, never a timestamp (a host
 *   clock can step backward). The same turn is the host's own account of it:
 *   it confirms or corrects the card, so a same-turn whole reply clears a
 *   cut-off. A different turn is a later one and replaces status, end and flag.
 * - With the host's sequence on both sides, a process-level error that names
 *   no turn is ordered by that sequence too: a higher one replaces the card
 *   whatever its timestamp, and the same one is the same fact again.
 * - Without identity or sequence on either side (an older host, a card that never saw a
 *   turn), time is the fallback. A card already in a terminal state takes a
 *   dated definitive fact whose end is strictly newer than its recorded end
 *   (a failed lifecycle can reopen on the same session); an older fact is
 *   rejected, status and flag both; an equal one confirms the card and may
 *   add a cut-off, never clear one, since its flag is not tied to the fact;
 *   an undated one only corrects a completed card's flag.
 *
 * Returns the card to store, or undefined when nothing changes.
 */
function reconcileDelegateTerminal(
  existing: BackgroundTaskEntry,
  child: ChildWorkItem,
  fallbackEndedAt: number,
  identity: TurnIdentity | undefined,
  sequence: number | undefined,
  state0: BackgroundTasksState,
): BackgroundTaskEntry | undefined {
  const cutOff = childWorkCutOff(child);
  const state = CHILD_WORK_CARD_STATE[childWorkDisplayStatus(child)];
  const dated = parseEpochMs(child.endedAt);
  // The host's own order comes first: a fact ordered before what the card
  // already took is a summary of an earlier moment, and never changes it.
  const recordedSeq = recordedSequence(existing, state0);
  if (isOlderHostSequence(sequence, recordedSeq)) return undefined;
  const ordered = sequence !== undefined && recordedSeq !== undefined;
  // A card that accepts the host's fact knows the turn that ended and where
  // the host ordered it.
  const known = (card: BackgroundTaskEntry): BackgroundTaskEntry => ({
    ...card,
    ...(identity
      ? { turnId: identity.turnId, invocationId: identity.invocationId }
      : {}),
    ...(sequence !== undefined
      ? { sequence, sequenceEpoch: state0.streamEpoch }
      : {}),
  });
  if (
    existing.state === 'running' ||
    (existing.state === 'unresolved' && child.status !== 'unresolved')
  ) {
    // station#2530 review 2 round 2: `child.status` is already the honest
    // fact for BOTH server vintages (`snapshotDelegateChildWork` synthesizes
    // 'unresolved' for an older server's bare `delegation` row exactly as
    // `projectDelegateChildWork` does for a current server's own demotion).
    // Neither means a stop was requested; 'stopped' is a claim nothing
    // derived. Map through `CHILD_WORK_CARD_STATE` unconditionally so a
    // genuine richer terminal status still comes through.
    return known({
      ...withCutOff(existing, cutOff),
      state,
      endedAt: dated ?? fallbackEndedAt,
      terminalAt: dated,
    });
  }
  if (!TERMINAL_CARD_STATES.has(existing.state)) return undefined;
  const definitive =
    child.status === 'completed' ||
    child.status === 'cancelled' ||
    child.status === 'failed';
  if (!definitive) return undefined;
  if (ordered || (identity && existing.turnId !== undefined)) {
    // With the host's order the fact is later (or the same fact again); with
    // identity alone, a different turn is taken to be later. A process-level
    // error names no turn: only its own sequence says it is the same fact.
    const sameTurn = identity
      ? existing.turnId !== undefined &&
        sameTurnIdentity(
          { turnId: existing.turnId, invocationId: existing.invocationId },
          identity,
        )
      : sequence === recordedSeq;
    const replaced: BackgroundTaskEntry = known({
      ...withCutOff(existing, cutOff),
      state,
      endedAt: dated ?? existing.endedAt,
      terminalAt: dated ?? existing.terminalAt,
    });
    if (
      sameTurn &&
      replaced.state === existing.state &&
      (replaced.cutOff === true) === (existing.cutOff === true)
    )
      // The same fact again: it only moves the card's recorded host order.
      return sequence !== undefined && sequence !== recordedSeq
        ? replaced
        : undefined;
    return replaced;
  }
  const flagCorrection = (): BackgroundTaskEntry | undefined =>
    existing.state === 'completed' &&
    child.status === 'completed' &&
    (existing.cutOff === true) !== cutOff
      ? known(withCutOff(existing, cutOff))
      : undefined;
  if (dated === undefined) return flagCorrection();
  // Only a time the host recorded orders terminal facts. A card with none
  // (settled by an undated fact at a fallback time) has no end to be newer
  // than, so any dated fact applies.
  const recorded = existing.terminalAt;
  if (recorded === undefined || dated > recorded)
    return known({
      ...withCutOff(existing, cutOff),
      state,
      endedAt: dated,
      terminalAt: dated,
    });
  // At the same time the card is confirmed. The incoming flag can only be
  // relied on to add a cut-off, never to remove a confirmed one: a summary's
  // flag that is not tied to this terminal fact says nothing about it.
  if (dated === recorded && cutOff) return flagCorrection();
  return undefined;
}

/**
 * Snapshot reconciliation — seeds/reconciles delegate bindings and terminal
 * states from the connect-time (or reconnect-fallback) `orchestration:snapshot`
 * frame. Per the plan's risk note: a snapshot's `hasActiveTurn === false`
 * demotes a delegate this client still shows as running (server restarted, or
 * this client missed the terminal event) rather than leaving a phantom
 * "running" card forever.
 */
export function reconcileBackgroundTasksSnapshot(
  state: BackgroundTasksState,
  payload: OrchestrationSnapshotPayload,
): BackgroundTasksState {
  let next = state;
  for (const session of payload.sessions) {
    const child = snapshotDelegateChildWork(session);
    const parentTaskId = child?.parent?.taskId;
    if (!child || !parentTaskId) continue;
    const taskId = snapshotSessionDelegateThreadId(session);
    // A summary of an earlier moment never touches what the card took since:
    // checked before any cleanup or binding change, so a stale terminal fact
    // cannot delete a running card or its binding after its chat closed.
    const held = next.entries[session.threadId];
    if (
      held &&
      isOlderHostSequence(
        child.status === 'running'
          ? session.activeTurnSequence
          : session.lastTurnTerminalSequence,
        recordedSequence(held, next),
      )
    )
      continue;
    if (
      next.openChatThreads !== undefined &&
      !next.openChatThreads[parentTaskId] &&
      child.status !== 'running' &&
      child.status !== 'unresolved'
    ) {
      const entries = { ...next.entries };
      const delegateParents = { ...next.delegateParents };
      delete entries[session.threadId];
      delete delegateParents[taskId];
      next = { ...next, entries, delegateParents };
      continue;
    }

    const existing = next.entries[session.threadId];
    const isActive = child.status === 'running';

    if (next.delegateParents[taskId] !== parentTaskId) {
      next = {
        ...next,
        delegateParents: { ...next.delegateParents, [taskId]: parentTaskId },
      };
    }

    if (!existing) {
      // A current server's asChild carries the terminal fact and exact end.
      // An older delegation-only row cannot backfill a finished card, but
      // its live binding is needed if a later turn arrives without a new bind.
      if (!isActive && !session.childWork?.asChild) continue;
      const entry = backgroundTaskEntryFromChildWork(child, {
        chatThreadId: parentTaskId,
        startedAt: parseTime(child.startedAt ?? session.createdAt, Date.now()),
        // Keep the durable delegation title stable across reconnects.
        title:
          session.delegation?.title ??
          session.displayTitle ??
          (child.kindLabel
            ? `Delegated task — ${child.kindLabel}`
            : 'Delegated task'),
      });
      if (session.delegation?.title)
        entry.delegationTitle = session.delegation.title;
      const identity = isActive
        ? summaryActiveIdentity(session)
        : summaryTerminalIdentity(session);
      const sequence = isActive
        ? session.activeTurnSequence
        : session.lastTurnTerminalSequence;
      // A process-level error names no turn but still carries its sequence.
      const identified = {
        ...entry,
        ...(identity && {
          turnId: identity.turnId,
          invocationId: identity.invocationId,
        }),
        ...(sequence !== undefined && {
          sequence,
          sequenceEpoch: next.streamEpoch,
        }),
      };
      const settled =
        !isActive && child.endedAt
          ? {
              ...identified,
              endedAt: parseTime(child.endedAt, Date.now()),
              terminalAt: parseEpochMs(child.endedAt),
            }
          : identified;
      next = pruneFinished(
        next,
        { ...next.entries, [entry.id]: settled },
        parentTaskId,
      );
      continue;
    }

    if (isActive && existing.state !== 'running') {
      next = {
        ...next,
        entries: {
          ...next.entries,
          [existing.id]: {
            ...withCutOff(existing, false),
            state: 'running',
            endedAt: undefined,
            terminalAt: undefined,
            // The host's running turn, not the turn the card last finished:
            // that one's completion is not what this card waits on now.
            ...activeIdentityFields(session),
            ...sequenceFields(next, session.activeTurnSequence),
            ...(child.startedAt
              ? {
                  startedAt: parseTime(
                    child.startedAt,
                    existing.startedAt ?? Date.now(),
                  ),
                }
              : {}),
            stop: child.controls?.stop
              ? { kind: child.controls.stop }
              : undefined,
          },
        },
      };
      continue;
    }

    if (isActive && existing.state === 'running') {
      // A card that already runs learns which turn the host says is running.
      const active = summaryActiveIdentity(session);
      const sameIdentity =
        active !== undefined &&
        active.turnId === existing.turnId &&
        active.invocationId === existing.invocationId;
      const known = recordedSequence(existing, next);
      const advances =
        session.activeTurnSequence !== undefined &&
        (known === undefined || session.activeTurnSequence > known);
      if (active && (!sameIdentity || advances))
        next = {
          ...next,
          entries: {
            ...next.entries,
            [existing.id]: {
              ...existing,
              ...activeIdentityFields(session),
              // The same turn named again with no sequence keeps what the
              // card recorded; a different turn's sequence is not its own.
              ...(sameIdentity && session.activeTurnSequence === undefined
                ? {}
                : sequenceFields(next, session.activeTurnSequence)),
            },
          },
        };
      continue;
    }

    if (!isActive) {
      const settled = reconcileDelegateTerminal(
        existing,
        child,
        parseTime(session.lastEventAt, Date.now()),
        summaryTerminalIdentity(session),
        session.lastTurnTerminalSequence,
        next,
      );
      if (settled)
        next = pruneFinished(
          next,
          { ...next.entries, [existing.id]: settled },
          existing.chatThreadId,
        );
    }
  }
  for (const session of payload.sessions) {
    const activity = session.conversationActivity;
    const lastTool = activity?.lastTool;
    if (!lastTool) continue;
    const entry = next.entries[lastTool.callId];
    if (
      entry?.kind !== 'tool' ||
      entry.chatThreadId !== session.threadId ||
      entry.startedAt === undefined ||
      !(entry.startedAt <= Date.parse(lastTool.completedAt)) ||
      activity.runningTools?.some((tool) => tool.callId === lastTool.callId)
    )
      continue;
    next = foldToolCompleted(next, {
      toolCallId: lastTool.callId,
      status: lastTool.outcome,
      createdAt: lastTool.completedAt,
    });
  }
  // A snapshot is authoritative for liveness.  Do not leave raw tools or
  // delegates visible merely because their terminal SSE event was missed.
  const sessionsByThread = new Map(
    payload.sessions.map((session) => [session.threadId, session]),
  );
  const stale = Object.values(next.entries).filter((entry) => {
    if (entry.state !== 'running') return false;
    if (entry.kind === 'agent')
      return !sessionsByThread.has(entry.delegateThreadId ?? entry.id);
    const parent = sessionsByThread.get(entry.chatThreadId);
    if (!parent) return true;
    if (parent.hasActiveTurn !== false) return false;
    // A tool still running after its turn ended is background work (a
    // backgrounded command, or a subagent's own call). The snapshot lists no
    // tools, so while the conversation still reports running child work it
    // cannot refute the live record: settling here read "no result" until the
    // call's next progress revived it, on every reconnect.
    return !(parent.conversationActivity?.runningChildWork?.count ?? 0);
  });
  if (stale.length) {
    const entries = { ...next.entries };
    for (const entry of stale)
      entries[entry.id] = {
        ...entry,
        state: 'unresolved',
        endedAt: Date.now(),
      };
    next = { ...next, entries };
    for (const chatThreadId of new Set(
      stale.map((entry) => entry.chatThreadId),
    ))
      next = pruneFinished(next, next.entries, chatThreadId);
  }
  for (const threadId of Object.keys(next.limitedToolChats ?? {})) {
    const session = sessionsByThread.get(threadId);
    if (!session || session.hasActiveTurn === false)
      next = clearLimitedToolChat(next, threadId);
  }
  return pruneUnrepresentedBindings(next);
}

export interface ChatBackgroundTasksView {
  running: BackgroundTaskEntry[];
  finished: BackgroundTaskEntry[];
  toolHistoryLimited?: true;
}

/**
 * Provider tasks are selected only from the Station that reported them.
 * `chatThreads` are the chat's thread ids, as its tool and delegate cards
 * are selected by.
 */
export function selectStationProviderItems(
  registry: ChildWorkRegistryState,
  chatThreads: ReadonlySet<string>,
  reportedThreadId?: string,
): ChildWorkItem[] {
  return Object.values(registry.items).filter(
    (item) =>
      item.producer === 'engine-subagent' &&
      item.status === 'running' &&
      (chatThreads.has(item.reporterThreadId) ||
        item.reporterThreadId === reportedThreadId),
  );
}
export function stationProviderTasks(
  items: readonly ChildWorkItem[],
): ChatBackgroundTask[] {
  return items.map((item) => ({
    taskId: item.childId,
    toolCallId: item.parent?.toolCallId,
    description: item.title,
    subagentType: item.kindLabel,
    ...(item.model ? { model: item.model } : {}),
    backgrounded: item.backgrounded === true,
    spawnDepth: item.depth,
    sessionThreadId: item.reporterThreadId,
    ...(item.controls?.stop === 'provider-task-stop'
      ? { stop: 'provider-task-stop' as const }
      : {}),
    ...(item.progress ? { progress: item.progress } : {}),
    ...(item.latestTool ? { latestTool: item.latestTool } : {}),
  }));
}

/** A chat's running engine child as the card the Running list shows. */
export function providerTaskEntry(
  state: BackgroundTasksState,
  chatThreadId: string,
  task: ChatBackgroundTask,
): BackgroundTaskEntry {
  const matchedTool = task.toolCallId
    ? state.entries[task.toolCallId]
    : undefined;
  return backgroundTaskEntryFromChildWork(providerTaskChildWork(task), {
    chatThreadId,
    // #2459: no spawning tool card, no start. `Date.now()` here was an
    // invented start that reset on every recompute.
    startedAt: matchedTool?.startedAt,
  });
}

/**
 * The one read the UI consumes: this chat's Running/Finished entries, with
 * provider background subagents (`ChatUIState.backgroundTasks`, tracked
 * separately per archive#1301 §1.4) merged in at selector level. Dedup rule
 * per the plan: a provider task sharing a `toolCallId` with a raw tool card
 * suppresses that tool card — the provider task's richer representation
 * (description, subagent type) wins for as long as the provider still lists
 * it as active.
 *
 * A card keeps the thread its event named (an execution session for a tool,
 * the parent conversation for a delegate), which need not be the chat's store
 * key (#5780): `chatThreads` lists every id that names this chat.
 */
export function selectChatBackgroundTasks(
  state: BackgroundTasksState,
  chatThreadId: string,
  providerTasks: ChatBackgroundTask[] | undefined,
  chatThreads: ReadonlySet<string> = new Set([chatThreadId]),
): ChatBackgroundTasksView {
  const forChat = Object.values(state.entries).filter((entry) =>
    chatThreads.has(entry.chatThreadId),
  );
  const suppressedToolCallIds = new Set(
    (providerTasks ?? [])
      .map((task) => task.toolCallId)
      .filter((id): id is string => Boolean(id)),
  );
  const visible = forChat.filter(
    (entry) => !(entry.kind === 'tool' && suppressedToolCallIds.has(entry.id)),
  );

  const providerEntries = (providerTasks ?? []).map((task) =>
    providerTaskEntry(state, chatThreadId, task),
  );

  // An unknown start sorts last rather than posing as "now".
  const running = [
    ...visible.filter((entry) => entry.state === 'running'),
    ...providerEntries,
  ].sort(
    (a, b) =>
      (a.startedAt ?? Number.POSITIVE_INFINITY) -
      (b.startedAt ?? Number.POSITIVE_INFINITY),
  );

  const finished = visible
    .filter((entry) => entry.state !== 'running')
    .sort((a, b) => settledAt(b) - settledAt(a));

  return {
    running,
    finished,
    ...(toolHistoryLimited(state, chatThreads)
      ? { toolHistoryLimited: true as const }
      : {}),
  };
}

/** Whether any of a chat's threads dropped raw tool rows. */
export function toolHistoryLimited(
  state: BackgroundTasksState,
  chatThreads: ReadonlySet<string>,
): boolean {
  return Object.keys(state.limitedToolChats ?? {}).some((threadId) =>
    chatThreads.has(threadId),
  );
}

/** Closed chats retain a bounded recovery cache, not an unbounded second inventory. */
function pruneClosedChatHistory(
  state: BackgroundTasksState,
): BackgroundTasksState {
  if (state.openChatThreads === undefined) return state;
  const closed = (chat: string) => !state.openChatThreads?.[chat];
  const expiredRows = Object.values(state.entries)
    .filter((entry) => closed(entry.chatThreadId))
    .sort((left, right) => settledAt(left) - settledAt(right))
    .slice(0, -CLOSED_CHAT_ROW_LIMIT);
  let entries = state.entries;
  if (expiredRows.length) {
    entries = { ...entries };
    for (const row of expiredRows) delete entries[row.id];
  }
  const expiredBindings = Object.entries(state.delegateParents)
    .filter(([id, parent]) => closed(parent) && !entries[id])
    .slice(0, -CLOSED_CHAT_RECOVERY_LIMIT);
  let delegateParents = state.delegateParents;
  if (expiredBindings.length) {
    delegateParents = { ...delegateParents };
    for (const [id] of expiredBindings) delete delegateParents[id];
  }
  const expiredLimits = Object.keys(state.limitedToolChats ?? {})
    .filter(closed)
    .slice(0, -CLOSED_CHAT_RECOVERY_LIMIT);
  let limitedToolChats = state.limitedToolChats;
  if (expiredLimits.length) {
    limitedToolChats = { ...limitedToolChats };
    for (const chat of expiredLimits) delete limitedToolChats[chat];
  }
  return entries === state.entries &&
    delegateParents === state.delegateParents &&
    limitedToolChats === state.limitedToolChats
    ? state
    : { ...state, entries, delegateParents, limitedToolChats };
}

// Constructed in unit tests via dynamic import; the app uses the singleton below.
const EMPTY_BACKGROUND_TASKS_STATE = createEmptyBackgroundTasksState();

export class BackgroundTasksStore {
  private partitions = new Map<string, BackgroundTasksState>();
  private listeners = new Set<() => void>();
  private retainedPartitions = new Map<string, number>();
  private openChatThreads = new Map<string, Record<string, true>>();
  private partitionOwners = new Map<string, string>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = (source?: StationStateSource): BackgroundTasksState =>
    this.partitions.get(stationPartitionKey(source)) ??
    EMPTY_BACKGROUND_TASKS_STATE;
  private stateFor(apiBase: string): BackgroundTasksState {
    const open = this.openChatThreads.get(
      this.partitionOwners.get(apiBase) ?? 'host',
    );
    return (
      this.partitions.get(apiBase) ??
      (open === undefined
        ? EMPTY_BACKGROUND_TASKS_STATE
        : {
            ...EMPTY_BACKGROUND_TASKS_STATE,
            openChatThreads: open,
          })
    );
  }
  retainPartition(source: StationStateSource): () => void {
    const apiBase = stationPartitionKey(source);
    this.retainedPartitions.set(
      apiBase,
      (this.retainedPartitions.get(apiBase) ?? 0) + 1,
    );
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = this.retainedPartitions.get(apiBase) ?? 0;
      if (count <= 1) this.retainedPartitions.delete(apiBase);
      else this.retainedPartitions.set(apiBase, count - 1);
    };
  }
  private hasUnsettledProvider(apiBase: string, reporter?: string): boolean {
    return Object.values(
      childWorkGlobalStore.getPartition(apiBase).registry.items,
    ).some(
      (item) =>
        (!reporter || item.reporterThreadId === reporter) &&
        (item.status === 'running' ||
          (this.retainedPartitions.has(apiBase) &&
            (item.status === 'unresolved' ||
              item.status === 'stopped-unconfirmed'))),
    );
  }
  private commit(apiBase: string, next: BackgroundTasksState) {
    if (next === this.partitions.get(apiBase)) return;
    this.partitions.delete(apiBase);
    this.partitions.set(apiBase, pruneClosedChatHistory(next));
    const inactive = [...this.partitions].filter(
      ([key, state]) =>
        key !== '' &&
        !this.retainedPartitions.has(key) &&
        !this.hasUnsettledProvider(key) &&
        !Object.values(state.entries).some(
          (entry) => entry.state === 'running',
        ),
    );
    for (const [key] of inactive.slice(0, Math.max(0, inactive.length - 4))) {
      this.partitions.delete(key);
      this.partitionOwners.delete(key);
    }
    this.listeners.forEach((listener) => listener());
  }
  ingest(event: OrchestrationEvent, source?: StationStateSource) {
    if (typeof source === 'object' && !source.isCurrent()) return;
    const apiBase = stationPartitionKey(source);
    this.partitionOwners.set(
      apiBase,
      stationStateKey(typeof source === 'object' ? source.binding : undefined),
    );
    const previous = this.stateFor(apiBase);
    const next = ingestBackgroundTaskEvent(previous, event);
    if (next !== previous) this.commit(apiBase, next);
  }
  /**
   * The event stream names the epoch it is reading. A change means a
   * replacement event store: its global sequences restart, so what cards
   * recorded in the old epoch no longer orders anything (and counts as
   * absent). The first epoch seen only labels the sequences recorded since.
   */
  setStreamEpoch(source: StationStateSource, epoch: string | undefined) {
    if (typeof source === 'object' && !source.isCurrent()) return;
    const apiBase = stationPartitionKey(source);
    // The owner first, as `reconcileSnapshot` does: a new partition starts
    // from this owner's open chats, not the host's.
    this.partitionOwners.set(
      apiBase,
      stationStateKey(typeof source === 'object' ? source.binding : undefined),
    );
    const previous = this.stateFor(apiBase);
    if (previous.streamEpoch === epoch) return;
    const entries = Object.fromEntries(
      Object.entries(previous.entries).map(([id, card]) => {
        const { sequence: _s, sequenceEpoch: _e, ...rest } = card;
        return [id, rest];
      }),
    );
    this.commit(apiBase, { ...previous, entries, streamEpoch: epoch });
  }
  reconcileSnapshot(
    payload: OrchestrationSnapshotPayload,
    source?: StationStateSource,
  ) {
    if (typeof source === 'object' && !source.isCurrent()) return;
    const apiBase = stationPartitionKey(source);
    this.partitionOwners.set(
      apiBase,
      stationStateKey(typeof source === 'object' ? source.binding : undefined),
    );
    const previous = this.stateFor(apiBase);
    const next = reconcileBackgroundTasksSnapshot(previous, payload);
    if (next !== previous) this.commit(apiBase, next);
  }
  bindProviderReporter(
    source: StationStateSource,
    reporterThreadId: string,
    chatThreadId: string,
  ) {
    if (typeof source === 'object' && !source.isCurrent()) return;
    const apiBase = stationPartitionKey(source);
    this.partitionOwners.set(
      apiBase,
      stationStateKey(typeof source === 'object' ? source.binding : undefined),
    );
    const previous = this.stateFor(apiBase);
    let aliases = previous.providerReporters ?? {};
    if (aliases[reporterThreadId] !== chatThreadId)
      aliases = { ...aliases, [reporterThreadId]: chatThreadId };
    const needed = this.neededProviderReporters(apiBase);
    const inactiveByChat = new Map<string, string[]>();
    for (const [reporter, chat] of Object.entries(aliases)) {
      if (needed.has(reporter)) continue;
      const inactive = inactiveByChat.get(chat) ?? [];
      inactive.push(reporter);
      inactiveByChat.set(chat, inactive);
    }
    for (const inactive of inactiveByChat.values()) {
      for (const reporter of inactive.slice(
        0,
        Math.max(0, inactive.length - CLOSED_CHAT_RECOVERY_LIMIT),
      )) {
        if (aliases === previous.providerReporters) aliases = { ...aliases };
        delete aliases[reporter];
      }
    }
    if (aliases === previous.providerReporters) return;
    this.commit(apiBase, { ...previous, providerReporters: aliases });
  }
  private neededProviderReporters(apiBase: string): Set<string> {
    return new Set(
      Object.values(childWorkGlobalStore.getPartition(apiBase).registry.items)
        .filter(
          (item) =>
            item.status === 'running' ||
            item.status === 'unresolved' ||
            item.status === 'stopped-unconfirmed',
        )
        .map((item) => item.reporterThreadId),
    );
  }
  reconcileProviderReporters(
    source: StationStateSource,
    threadIds: ReadonlySet<string>,
  ) {
    if (typeof source === 'object' && !source.isCurrent()) return;
    const apiBase = stationPartitionKey(source);
    this.partitionOwners.set(
      apiBase,
      stationStateKey(typeof source === 'object' ? source.binding : undefined),
    );
    const previous = this.stateFor(apiBase);
    if (!previous.providerReporters) return;
    const needed = this.neededProviderReporters(apiBase);
    const entries = Object.entries(previous.providerReporters).filter(
      ([threadId]) => threadIds.has(threadId) || needed.has(threadId),
    );
    if (entries.length === Object.keys(previous.providerReporters).length)
      return;
    this.commit(apiBase, {
      ...previous,
      providerReporters: Object.fromEntries(entries),
    });
  }
  /** Preserve live routing; completed history belongs only to open chats. */
  forgetChat(chatThreadId: string, binding?: ChatStationBindingV1) {
    const owner = stationStateKey(binding);
    const open = { ...this.openChatThreads.get(owner) };
    delete open[chatThreadId];
    this.openChatThreads.set(owner, open);
    for (const apiBase of [...this.partitions.keys()]) {
      if ((this.partitionOwners.get(apiBase) ?? 'host') !== owner) continue;
      const state = this.partitions.get(apiBase);
      if (!state) continue;
      const openChatThreads = { ...state.openChatThreads };
      delete openChatThreads[chatThreadId];
      const entries = { ...state.entries };
      const delegateParents = { ...state.delegateParents };
      for (const entry of Object.values(entries)) {
        if (
          entry.chatThreadId === chatThreadId &&
          entry.state !== 'running' &&
          entry.state !== 'unresolved'
        )
          delete entries[entry.id];
      }
      for (const [id, parent] of Object.entries(delegateParents)) {
        if (parent === chatThreadId && !entries[id]) delete delegateParents[id];
      }
      const providerReporters = Object.fromEntries(
        Object.entries(state.providerReporters ?? {}).filter(
          ([reporter, parent]) =>
            parent !== chatThreadId ||
            this.hasUnsettledProvider(apiBase, reporter),
        ),
      );
      this.commit(apiBase, {
        ...state,
        openChatThreads,
        entries,
        delegateParents,
        providerReporters,
      });
    }
  }
  retainChat(chatThreadId: string, binding?: ChatStationBindingV1) {
    const owner = stationStateKey(binding);
    const open = this.openChatThreads.get(owner);
    if (open?.[chatThreadId]) return;
    this.openChatThreads.set(owner, { ...open, [chatThreadId]: true });
    for (const apiBase of [...this.partitions.keys()]) {
      if ((this.partitionOwners.get(apiBase) ?? 'host') !== owner) continue;
      const state = this.partitions.get(apiBase);
      if (!state) continue;
      this.commit(apiBase, {
        ...state,
        openChatThreads: { ...state.openChatThreads, [chatThreadId]: true },
      });
    }
  }
  /** Test-only: clears all tracked entries/bindings between test cases. */
  reset() {
    this.partitions.clear();
    this.retainedPartitions.clear();
    this.openChatThreads.clear();
    this.partitionOwners.clear();
  }
}

export const backgroundTasksStore = new BackgroundTasksStore();
