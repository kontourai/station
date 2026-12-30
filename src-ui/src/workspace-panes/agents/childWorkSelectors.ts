import {
  type ChildWorkItem,
  type ChildWorkRegistryState,
  childWorkKey,
  childWorkKindOf,
} from '@kontourai/station-contracts/child-work';
import { ENGINE_CAPABILITY_MATRICES } from '@kontourai/station-contracts/engine-capability-matrix';
import type { BackgroundTaskEntry } from '../../contexts/background-tasks-store';

import { parseEpochMs } from '../../utils/parseEpochMs';

/**
 * #2459: the Agents pane's read of child work — Station delegates from the
 * session read model (`childWork.asChild`) and engine subagents from the
 * window's global registry — shaped for one row component, for the open chat.
 *
 * Pure: every lookup the pane owns (sessions, chat resolution, the tool card
 * a legacy subagent was spawned from) is passed in, so the rules below are
 * testable without a store. The rules are all about NOT inventing: a time
 * nobody reported renders absent, a parent edge nobody reported is not drawn,
 * and a control renders only from a wired seam.
 */

/** Where a child came from, as the facts on hand say — never guessed. */
export type ChildWorkProvenance =
  /** Run under (or delegated from) a known session. */
  | { kind: 'conversation'; threadId: string; title?: string }
  /** Delegated from a parent task this Station has no session for. */
  | { kind: 'task'; taskId: string }
  /** A root delegate whose own turn was started from the CLI. */
  | { kind: 'cli' }
  /** A root delegate with no parent and no reported CLI origin. */
  | { kind: 'none' };

type ChildWorkStopControl = 'delegate-interrupt' | 'provider-task-stop';

export interface ChildWorkRowModel {
  key: string;
  item: ChildWorkItem;
  title: string;
  provider?: string;
  /** Epoch ms, only when reported (or taken from the spawning tool card). */
  startedAtMs?: number;
  endedAtMs?: number;
  stop?: ChildWorkStopControl;
  /**
   * #2486: the engine's matrix says `stop` also ends the reporting session's
   * own active turn (no softer path exists) — a control offered this way
   * must say so. The chat list withholds this action and explains why.
   * Only set with a wired engine and a child that reports a stop.
   */
  stopEndsParentTurn?: boolean;
  provenance: ChildWorkProvenance;
  /** Indentation: reported nesting only. */
  level: number;
  attention?: string;
  card?: BackgroundTaskEntry;
  remote?: { kind: 'peer' | 'ssh'; name?: string };
  peerReceipt?: boolean;
}

interface ChildWorkListView {
  running: ChildWorkRowModel[];
  finished: ChildWorkRowModel[];
}

/** The session read model's fields these selectors read. */
export interface ChildWorkSessionSource {
  threadId: string;
  provider?: string;
  conversationId?: string;
  displayTitle?: string;
  delegation?: {
    environmentKind?: 'current' | 'peer' | 'ssh';
    environmentName?: string;
    environmentId?: string;
  };
  turnOrigin?: { latest: { reported: { surface: string } } };
  childWork?: { asChild?: ChildWorkItem };
}

export interface ChildWorkSelectorInput {
  sessions: readonly ChildWorkSessionSource[];
  entries?: readonly BackgroundTaskEntry[];
  attentionOf?: (
    threadId: string,
    card?: BackgroundTaskEntry,
  ) => string | undefined;
  /** The registry for this Station. */
  engine: ChildWorkRegistryState;
  /** childWorkKey → when this window observed the settle (ordering only). */
  settledObservedAt?: Readonly<Record<string, number>>;
  /** A session thread → the open chat it belongs to, when one does. */
  chatKeyFor: (threadId: string) => string | undefined;
  /** The open chat's facts, for a reporter with no session row. */
  chatFacts?: (chatKey: string) => {
    provider?: string;
    title?: string;
    /** The project's display name, as the open chat records it. */
    project?: string;
    /** The id navigation opens this chat by (its conversation, else its key). */
    durableId?: string;
  };
  /**
   * A reporting session → the chat the background-tasks store bound it to
   * (`providerReporters`). The binding outlives the chat while its children
   * run, so a closed chat's subagents still group with its tool cards.
   */
  reporterChatOf?: (threadId: string) => string | undefined;
  /**
   * A delegate thread → the thread its bind event named as parent (the
   * background-tasks store's `delegateParents`), for per-chat nesting.
   */
  delegateParentOf?: (threadId: string) => string | undefined;
  /** A tool call's start (ms), for a legacy subagent with no `startedAt`. */
  toolCallStartedAt?: (toolCallId: string) => number | undefined;
}

/** An engine can name the sub-agent that spawned another one. Child ids
 * only identify a row inside the reporting session, even on one Station. */
export function engineParents(items: readonly ChildWorkItem[]) {
  const agents = new Map(
    items
      .filter(
        (item) =>
          item.producer === 'engine-subagent' &&
          childWorkKindOf(item) === 'agent',
      )
      .map((item) => [childWorkKey(item), item]),
  );
  const parents = new Map<ChildWorkItem, ChildWorkItem>();
  for (const item of agents.values()) {
    const childId = item.parent?.taskId;
    if (!childId) continue;
    const owner = agents.get(childWorkKey({ ...item, childId }));
    if (!owner) continue;
    let cursor: ChildWorkItem | undefined = owner;
    while (cursor && cursor !== item) cursor = parents.get(cursor);
    if (!cursor) parents.set(item, owner);
  }
  return parents;
}

function sessionIndex(sessions: readonly ChildWorkSessionSource[]) {
  return new Map(sessions.map((session) => [session.threadId, session]));
}

/** What chat membership reads: session rows and the open-chat lookup. */
type ChatMembershipInput = Pick<
  ChildWorkSelectorInput,
  'sessions' | 'chatKeyFor'
>;

/**
 * The chat a session belongs to: its own id, else its durable conversation's
 * (a conversation's older execution child still resolves to its chat).
 */
function resolveChat(
  threadId: string,
  input: ChatMembershipInput,
  sessions: Map<string, ChildWorkSessionSource>,
): string | undefined {
  const direct = input.chatKeyFor(threadId);
  if (direct) return direct;
  const conversationId = sessions.get(threadId)?.conversationId;
  return conversationId ? input.chatKeyFor(conversationId) : undefined;
}

/** The engine a session runs on, from its row or its open chat. */
function providerIn(
  threadId: string,
  input: ChildWorkSelectorInput,
  sessions: Map<string, ChildWorkSessionSource>,
): string | undefined {
  const fromRow = sessions.get(threadId)?.provider;
  if (fromRow) return fromRow;
  const chatKey = resolveChat(threadId, input, sessions);
  return chatKey ? input.chatFacts?.(chatKey).provider : undefined;
}

function engineMatrix(provider: string | undefined) {
  return provider && Object.hasOwn(ENGINE_CAPABILITY_MATRICES, provider)
    ? ENGINE_CAPABILITY_MATRICES[provider]
    : undefined;
}

/** Whether the engine's matrix says it reports nothing about subagents. */
function engineReportsNoSubagents(provider: string | undefined): boolean {
  return engineMatrix(provider)?.subagentObservability.state === 'none';
}

/** The matrix's reason when only some of this engine's connections report. */
function engineReportsPerConnection(
  provider: string | undefined,
): string | undefined {
  const cell = engineMatrix(provider)?.subagentObservability;
  return cell?.state === 'declared'
    ? cell.perConnection?.unobservedReason
    : undefined;
}

// Only a running child with its own direct stop can be linked. In
// particular a missing child capability says nothing about the parent.
export function controlsFor(
  item: ChildWorkItem,
  provider: string | undefined,
): Pick<ChildWorkRowModel, 'stop' | 'stopEndsParentTurn'> {
  if (item.status !== 'running') return {};
  if (item.producer === 'station-delegate')
    return item.controls?.stop === 'delegate-interrupt'
      ? { stop: 'delegate-interrupt' }
      : {};
  if (item.controls?.stop !== 'provider-task-stop') return {};
  const cell = engineMatrix(provider)?.subagentControl;
  if (cell?.state !== 'wired') return {};
  const stop = cell.stop;
  if (
    stop.state !== 'available' ||
    stop.invocation !== 'client-request' ||
    stop.scope !== 'per-task'
  )
    return {};
  return stop.endsParentTurn
    ? { stopEndsParentTurn: true }
    : { stop: 'provider-task-stop' };
}

/** A delegate's or subagent's provenance, from facts on hand only. */
export function provenanceFor(
  item: ChildWorkItem,
  input: ChildWorkSelectorInput,
): ChildWorkProvenance {
  return provenanceIn(item, input, sessionIndex(input.sessions));
}

function provenanceIn(
  item: ChildWorkItem,
  input: ChildWorkSelectorInput,
  sessions: Map<string, ChildWorkSessionSource>,
): ChildWorkProvenance {
  const conversation = (threadId: string): ChildWorkProvenance => {
    const row = sessions.get(threadId);
    const chatKey = resolveChat(threadId, input, sessions);
    const title =
      row?.displayTitle ??
      (chatKey ? input.chatFacts?.(chatKey).title : undefined);
    return { kind: 'conversation', threadId, ...(title ? { title } : {}) };
  };
  if (item.producer === 'engine-subagent')
    return conversation(item.reporterThreadId);
  const parentTaskId = item.parent?.taskId;
  if (parentTaskId) {
    if (
      sessions.has(parentTaskId) ||
      resolveChat(parentTaskId, input, sessions)
    )
      return conversation(parentTaskId);
    return { kind: 'task', taskId: parentTaskId };
  }
  const surface = sessions.get(item.reporterThreadId)?.turnOrigin?.latest
    .reported.surface;
  return surface === 'cli' ? { kind: 'cli' } : { kind: 'none' };
}

function titleFor(
  item: ChildWorkItem,
  sessions: Map<string, ChildWorkSessionSource>,
): string {
  if (item.title) return item.title;
  if (item.producer === 'station-delegate') {
    const displayTitle = sessions.get(item.childId)?.displayTitle;
    if (displayTitle) return displayTitle;
    return item.kindLabel
      ? `Delegated task — ${item.kindLabel}`
      : 'Delegated task';
  }
  return item.kindLabel ?? 'Subagent';
}

/**
 * The open chat a session thread names, or undefined — declining when more
 * than one chat would match rather than picking the first. The store's own
 * lookup takes the first chat whose current session or conversation id
 * matches; two open chats can carry one conversation id (an outbound-queue
 * projection creates a chat under its queue group's key with the
 * conversation id it recorded), and the first-match rule would then put one
 * chat's children and notices in the other.
 */
export function uniqueChatKey(
  chats: Readonly<
    Record<string, { currentSessionId?: string; conversationId?: string }>
  >,
  threadId: string,
): string | undefined {
  if (chats[threadId]) return threadId;
  const one = (matches: string[]) =>
    matches.length === 1 ? matches[0] : undefined;
  const byCurrent = Object.keys(chats).filter(
    (key) => chats[key]?.currentSessionId === threadId,
  );
  if (byCurrent.length > 0) return one(byCurrent);
  return one(
    Object.keys(chats).filter((key) => chats[key]?.conversationId === threadId),
  );
}

/**
 * The ONE rule for "this session thread belongs to this chat", shared by the
 * chat's child list and its subagent notice so the two cannot disagree: the
 * key itself (a thread with no chat still reads its own work, as
 * `useChatStoreKey` falls through), the chat the thread resolves to, or —
 * for a conversation's continuation session — the chat its durable
 * conversation resolves to.
 */
export function threadInChat(
  input: ChatMembershipInput,
  chatKey: string,
): (threadId: string | undefined) => boolean {
  const sessions = sessionIndex(input.sessions);
  return (threadId) =>
    threadId !== undefined &&
    (threadId === chatKey ||
      resolveChat(threadId, input, sessions) === chatKey);
}

/** A live delegate may be newer than the last inventory, including its end. */
function delegateFromCard(
  entry: BackgroundTaskEntry,
  reported?: ChildWorkItem,
): ChildWorkItem {
  const id = entry.delegateThreadId ?? entry.id;
  const status =
    entry.state === 'stopped'
      ? 'cancelled'
      : entry.state === 'interrupted'
        ? 'unresolved'
        : entry.state;
  return {
    ...reported,
    producer: 'station-delegate',
    childId: id,
    reporterThreadId: id,
    parent: {
      ...reported?.parent,
      taskId: reported?.parent?.taskId ?? entry.chatThreadId,
    },
    title: entry.title,
    status,
    endedBy: entry.state === 'interrupted' ? 'engine-exit' : undefined,
    cutOff: entry.cutOff,
    controls:
      entry.stop?.kind === 'delegate-interrupt'
        ? { stop: 'delegate-interrupt' }
        : undefined,
  };
}

// A peer can supply its API address as a fallback name. Keep that
// address and internal identifiers out of labels, tooltips and readers.
function remoteRun(
  session?: ChildWorkSessionSource,
): ChildWorkRowModel['remote'] {
  const location = session?.delegation;
  if (!location) return;
  const kind = location.environmentKind;
  if (kind !== 'peer' && kind !== 'ssh') return;
  const name = location.environmentName?.trim();
  return name &&
    name !== location.environmentId?.trim() &&
    !name.includes('://') &&
    !name.startsWith('//')
    ? { kind, name }
    : { kind };
}

/** Follow only recorded edges down from this chat. A session may also be
 * open independently. In that case its own row is never its own child. */
export function selectChatChildWork(
  input: ChildWorkSelectorInput,
  chatKey: string,
  includeJobs = false,
): ChildWorkListView {
  const inChat = threadInChat(input, chatKey);
  const sessions = sessionIndex(input.sessions);
  const delegates = new Map<string, ChildWorkItem>();
  const cards = new Map<string, BackgroundTaskEntry>();
  for (const session of input.sessions) {
    const child = session.childWork?.asChild;
    if (child?.producer === 'station-delegate')
      delegates.set(child.childId, child);
  }
  for (const entry of input.entries ?? []) {
    if (entry.source !== 'delegate-session') continue;
    const id = entry.delegateThreadId ?? entry.id;
    cards.set(id, entry);
    delegates.set(id, delegateFromCard(entry, delegates.get(id)));
  }
  const children = new Map<ChildWorkItem, ChildWorkItem[]>();
  const native = Object.values(input.engine.items);
  const parents = engineParents(native);
  const roots: ChildWorkItem[] = [];
  for (const item of [...delegates.values(), ...native]) {
    if (!includeJobs && childWorkKindOf(item) !== 'agent') continue;
    const delegated = item.producer === 'station-delegate';
    if (delegated && inChat(item.childId)) continue;
    let parent = delegated
      ? (item.parent?.taskId ?? input.delegateParentOf?.(item.childId))
      : item.reporterThreadId;
    // A bind can outlive its pruned card. Keep descendants under the
    // nearest reported ancestor, dropping orphaned cycles.
    const seen = new Set<string>();
    while (
      parent &&
      !inChat(parent) &&
      !delegates.has(parent) &&
      !seen.has(parent)
    ) {
      seen.add(parent);
      parent =
        input.delegateParentOf?.(parent) ?? input.reporterChatOf?.(parent);
    }
    if (!parent) continue;
    const owner =
      parents.get(item) ?? (inChat(parent) ? undefined : delegates.get(parent));
    if (owner) {
      const siblings = children.get(owner) ?? [];
      siblings.push(item);
      children.set(owner, siblings);
    } else if (inChat(parent)) roots.push(item);
  }
  const visited = new Set<string>();
  function family(item: ChildWorkItem, level: number): AgentFamily | undefined {
    const key = childWorkKey(item);
    if (visited.has(key)) return;
    visited.add(key);
    const delegated = item.producer === 'station-delegate';
    const card = delegated ? cards.get(item.childId) : undefined;
    const ownerId = delegated ? item.childId : item.reporterThreadId;
    const remote = remoteRun(sessions.get(ownerId));
    // A legacy card may predate the session read. Never use its interrupt
    // for a dispatch receipt, even while the destination is unknown.
    const peerReceipt =
      delegated &&
      (remote?.kind === 'peer' || ownerId.startsWith('peer-delegation:'));
    const provider = peerReceipt
      ? undefined
      : providerIn(item.reporterThreadId, input, sessions);
    const startedAtMs =
      card?.startedAt ??
      parseEpochMs(item.startedAt) ??
      (item.parent?.toolCallId
        ? input.toolCallStartedAt?.(item.parent.toolCallId)
        : undefined);
    const endedAtMs = card?.endedAt ?? parseEpochMs(item.endedAt);
    const attention = delegated
      ? input.attentionOf?.(item.childId, card)
      : undefined;
    const row: ChildWorkRowModel = {
      key,
      item,
      title: peerReceipt
        ? item.title || sessions.get(ownerId)?.displayTitle || 'Delegated task'
        : titleFor(item, sessions),
      ...(remote && { remote }),
      ...(peerReceipt && { peerReceipt: true }),
      provider,
      startedAtMs,
      endedAtMs,
      attention,
      card,
      ...(!peerReceipt && controlsFor(item, provider)),
      provenance: provenanceIn(item, input, sessions),
      level:
        level +
        (delegated || parents.has(item)
          ? 0
          : Math.max(0, (item.depth ?? 1) - 1)),
    };
    const nested = ordered(children.get(item) ?? [], row.level + 1);
    const rank = Math.min(
      attention ? 0 : item.status === 'running' ? 1 : 2,
      ...nested.map((f) => f.rank),
    );
    const time =
      rank === 2
        ? Math.max(
            endedAtMs ?? input.settledObservedAt?.[key] ?? startedAtMs ?? 0,
            ...nested.map((f) => f.time),
          )
        : Math.max(
            startedAtMs ?? 0,
            ...nested.filter((f) => f.rank < 2).map((f) => f.time),
          );
    return { rank, time, rows: [row, ...nested.flatMap((f) => f.rows)] };
  }
  function ordered(items: ChildWorkItem[], level: number): AgentFamily[] {
    return items
      .map((item) => family(item, level))
      .filter((f): f is AgentFamily => !!f)
      .sort((a, b) => a.rank - b.rank || b.time - a.time);
  }
  const families = ordered(roots, 0);
  return {
    running: families.filter((f) => f.rank < 2).flatMap((f) => f.rows),
    finished: families.filter((f) => f.rank === 2).flatMap((f) => f.rows),
  };
}

interface AgentFamily {
  rank: number;
  time: number;
  rows: ChildWorkRowModel[];
}

interface ChildWorkEmptyState {
  label: string;
  description?: string;
}

/** What a chat's server said about its reporters' children. */
type ChildWorkReporterObservability =
  | { kind: 'reported' }
  | { kind: 'not-reported'; reason: string };

/**
 * Whether to tell the reader this chat's subagents cannot appear, and in
 * whose words. The server's own view outranks the matrix: a reporter the
 * server says reports children is never called silent, and a server refusal
 * is shown with the server's reason rather than a sentence that might
 * contradict it ("does not report" when the truth is "Station does not map
 * them yet"). The matrix speaks only when the server has said nothing.
 */
export function subagentNoticeFor(options: {
  provider: string | undefined;
  observed: readonly ChildWorkReporterObservability[];
}): ChildWorkEmptyState | undefined {
  if (options.observed.some((entry) => entry.kind === 'reported'))
    return undefined;
  const refusal = options.observed.find(
    (entry): entry is { kind: 'not-reported'; reason: string } =>
      entry.kind === 'not-reported',
  );
  if (refusal)
    return {
      label: 'Subagents are not shown for this engine',
      description: refusal.reason,
    };
  if (engineReportsNoSubagents(options.provider))
    return {
      label: 'This engine does not report subagents',
      description: 'Delegated chats still appear here.',
    };
  // Only some connections of this engine report (ACP): with nothing from
  // the server yet, "No subagents running" would be a claim nothing made.
  const unobserved = engineReportsPerConnection(options.provider);
  if (unobserved)
    return {
      label: 'Subagents are not shown for this engine',
      description: unobserved,
    };
  return undefined;
}

/**
 * Two empties that must not read alike: an engine whose subagents cannot
 * appear is not an engine reporting that none are running.
 */
export function emptyStateFor(options: {
  hasChat: boolean;
  subagentNotice?: ChildWorkEmptyState;
}): ChildWorkEmptyState {
  if (!options.hasChat)
    return {
      label: 'Nothing here yet',
      description: 'Open a chat to see the work it set running.',
    };
  return options.subagentNotice ?? { label: 'No agents yet' };
}
