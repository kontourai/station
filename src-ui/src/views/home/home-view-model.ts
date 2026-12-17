import {
  type EngineId,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import { clientOriginSender } from '@kontourai/station-contracts/client-origin';
import { isLowContentPrompt } from '@kontourai/station-contracts/conversation-title';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { unanswerableRequestNotice } from '@kontourai/station-contracts/orchestration';
import {
  isFirstSendFailure,
  SESSION_STATUS_WORDS,
} from '@kontourai/station-contracts/session-attention';
import {
  deriveTaskLane,
  type TaskLaneDerivation,
} from '@kontourai/station-contracts/task-lane';
import type {
  OrchestrationSessionSummary,
  SessionControlMode,
  TaskListRecord,
} from '@kontourai/station-sdk';
import {
  chatBelongsToStation,
  conversationStateKey,
} from '../../connections/station-state';
import {
  activeChatHasWork,
  type ChatUIState,
} from '../../contexts/active-chats-state';
import type { AgentSummary } from '../../types';
import { incomingSenderChipLabel } from '../../utils/agent-sender-labels';
import { serverWorkLive } from '../../utils/conversation-activity';
import type { HomeLifecycleLabel } from '../../utils/lifecycle-priority';
import {
  LIFECYCLE_PRIORITY,
  moreImportantLifecycle,
} from '../../utils/lifecycle-priority';
import { modelIdentityLabel } from '../../utils/modelCapabilities';
import {
  activeTurnProgress,
  orchestrationLifecycleLabel,
} from '../../utils/session-state';
import {
  sessionCwdLabel,
  sessionProjectLabel,
  sessionRecency,
  sessionTitle,
} from '../../utils/sessionDisplay';
import { chatWaitsOnUser } from '../../utils/waiting-approvals';
import { currentExecution } from '../project-page/task-run-session';
import {
  isPeerDelegationRecord,
  remoteWorkItemId,
} from './work-item-open-policy';

export interface HomeWorkItem {
  /**
   * Who sent the latest recorded input when another agent Session or a
   * Station flow sent it (`incomingSenderChipLabel`), e.g. "From Codex".
   * Absent when a person sent it or no sender was recorded.
   */
  receivedAgentMessage?: string;
  nextWakeUpAt?: string;
  id: string;
  /** Durable conversation identity when this row represents one. */
  conversationId?: string;
  kind: 'task' | 'chat' | 'orchestration' | 'remote-session';
  kindLabel:
    | 'Durable Task'
    | `Task · ${string}`
    | 'Direct chat'
    | 'Session'
    | 'Remote session'
    | 'Conversation';
  title: string;
  projectLabel: string;
  agentLabel: string;
  modelLabel: string;
  /** Conversation's reported model, preserved for reopen rather than display only. */
  model?: string;
  /** Present only when this row is represented by the canonical conversation inventory. */
  conversationUpdatedAt?: string;
  /** Epoch ms of the inventory version the current user last viewed. */
  acknowledgedAt?: number;
  /**
   * #3075: the server's answer to "has this conversation changed since you
   * last read it?", from the inventory's `readState`. Absent when the server
   * reports no read state; never derived on the client.
   */
  unread?: boolean;
  /** The inventory version `unread` was computed for (epoch ms). */
  readVersion?: number;
  /**
   * #3075 review: the server keeps read state for this person but could not
   * read it. Unknown: neither `unread` nor read.
   */
  readStateUnavailable?: true;
  /**
   * Epoch ms the work entered its current terminal state, from the server's
   * `lifecycleChangedAt` (#4266). Absent for live work and for hosts that do
   * not report it; `finishedAtOf` then falls back to `updatedAt`.
   */
  terminalAt?: number;
  /**
   * The engines the conversation actually ran on, in the order they first
   * ran (`ConversationListItem.executionProviders`). The row draws one mark
   * per engine; `provider` remains the current execution's engine.
   */
  executionProviders?: readonly EngineId[];
  /** The folder's name (or "Chat workspace"), display-only, for orchestration rows. */
  cwdLabel?: string;
  /**
   * archive#4054: copied verbatim from the server's watchdog projection.
   * Home intentionally does not compare `lastEventAt` with the current time:
   * the watchdog's progress vocabulary is narrower than canonical activity.
   */
  turnProgress?: OrchestrationSessionSummary['turnProgress'];
  updatedAt: number;
  lifecycleLabel: HomeLifecycleLabel;
  /** Reason for a Running label; background work never grants turn controls. */
  activeReason?: 'turn' | 'background';
  /**
   * archive#1783: the observation behind an `'Unanswerable'` lifecycle
   * label — which arm fired, which process observed it, and when. Set only
   * for an observed negative; a bare label with no basis is the
   * label-vs-derivation defect ADR 0012's negative arm carries `observedBy`/
   * `observedAt` to prevent.
   */
  unanswerableNotice?: string;
  /**
   * The compact explanation behind a Failed or Stopped label. Chat refusals
   * retain their existing server-authored sentence; orchestration sessions
   * carry only the server-derived terminal attribution detail. Raw
   * `blockedReason` remains excluded because it can contain adapter output.
   */
  failureNotice?: string;
  chatSessionId?: string;
  orchestrationThreadId?: string;
  /**
   * Execution lineage folded into this one conversation-owned row. The inbox
   * never renders each member as another chat; detail/open surfaces retain
   * these exact server session ids for provenance.
   */
  orchestrationThreadIds?: readonly string[];
  taskSessionId?: string;
  /**
   * The agent this row is bound to, when one is named.
   *
   * archive#1297 introduced it for `'orchestration'` items
   * (`session.assignedAgentSlug`), so a row-open policy could rehydrate the
   * session into the chat overlay (`useOpenConversation`/`openConversation`)
   * instead of revealing Activity purely because no in-memory chat
   * tab happens to exist for it yet. Its docblock then said "never set on a
   * `'chat'` item", which described that need, not a hazard: a chat item
   * always carries `chatSessionId`, and `resolveWorkItemOpenAction` returns
   * `'focus'` on that field before it ever reads this one.
   *
   * A chat item now sets it too, because Home's rows draw an agent icon and
   * the SLUG is the only fact that resolves one — `agentLabel` is a display
   * string that may be an engine name, a bare slug or `'Agent not
   * reported'`. Carrying the slug is not a second derivation of the label;
   * it is the fact the label was derived from. The open policy is unaffected
   * in both directions, and `work-item-open-policy.test.ts` pins that a chat
   * item carrying an `agentSlug` still resolves to `'focus'`.
   */
  agentSlug?: string;
  /**
   * The engine the execution behind `agentSlug` recorded running on — the
   * session's or chat's own `provider`, never derived from a label. Paired
   * with `agentSlug`: a merged row takes it from the same side its slug came
   * from, and carries none when the sides disagree.
   *
   * #3355: read only by `inboxRowIconAgent`, to draw an engine-bound agent's
   * mark when the catalog resolves the agent but could not report its engine.
   */
  provider?: EngineId;
  /**
   * The project slug backing this row, distinct from `projectLabel` (a
   * display string that also covers the no-project fallback and
   * `sessionProjectLabel`'s ambiguity caveats).
   *
   * archive#1297 threaded it from an `'orchestration'` item into
   * `openConversation` so a rehydrated session keeps its project context. A
   * `'chat'` item now carries its own (`chat.projectSlug`) for the same
   * reason `agentSlug` does: Home's activity chart can only offer a project
   * destination for a row whose items agree on a real slug, and a display
   * label cannot be turned back into one.
   */
  projectSlug?: string;
  /**
   * archive#1297: an `'orchestration'` item's `session.controlMode`. A
   * `'read-only-attached'` session is followed from an external source
   * Station does not own the runtime for — it cannot be rehydrated into the
   * chat overlay, so the row-open policy reveals Activity for it
   * even when `agentSlug` is present.
   */
  controlMode?: SessionControlMode;
  /**
   * Set only to `'peer'`, from the session's own `delegation.environmentKind`:
   * the row is this Station's lifecycle record of a delegated task running
   * on a PAIRED Station. The row-open policy reveals it in Activity rather
   * than rehydrating a chat on the peer's conversation id. Distinct from
   * `environmentId` below, which names the SSH environment a remote-session
   * row was read from.
   */
  delegationEnvironmentKind?: 'peer';
  /**
   * archive#1097: set only on a `'remote-session'` item — the connected
   * SSH environment it was read from. Never set on a local item, and a
   * remote item never sets `chatSessionId`/`taskSessionId`/
   * `orchestrationThreadId` either — see `buildRemoteSessionItems`'s
   * docblock for why that keeps remote items structurally unable to alias
   * with a local item under `home-lane-model.ts`'s `withStableIds`.
   */
  environmentId?: string;
  environmentLabel?: string;
}

/**
 * Settled for lane purposes — deliberately NOT including `'Unanswerable'`
 * (archive#1783). The settled/"Just finished" lane asserts the work FINISHED,
 * and an unanswerable session did not; it stopped being reachable. So it
 * stays in the live lanes (under Idle, see `workStatus`), with its basis on
 * the row.
 *
 * archive#3227 A6: `partitionHomeWorkItems` is the ONE live/finished
 * classifier for every surface — desktop Home lanes, the Sessions lanes
 * (`sessions-lane-model.ts`), the project live-work badge, and the chat dock
 * inbox / mobile activity groups (`mobile-activity-groups.ts`).
 *
 * Lives here, not in `home-lane-model.ts` (which re-exports it), because the
 * item builders below stamp `terminalAt` only on terminal work.
 */
export function isTerminalLifecycle(
  label: HomeWorkItem['lifecycleLabel'],
): boolean {
  return label === 'Completed' || label === 'Failed' || label === 'Stopped';
}

export function chatTaskSessionId(task: HomeWorkItem): string {
  return task.chatSessionId ?? task.id;
}

function timestamp(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function latestChatTimestamp(chat: ChatUIState): number {
  // archive#1795: seeded with the chat's own creation time, not a literal
  // 0. A chat with no messages yet (neither array populated) used to bottom
  // out the reduce at 0, sorting it dead last and rendering as epoch-age
  // ("20668d") in "Earlier" — see the `ChatUIState.createdAt` doc comment
  // for why that stamp is a stable creation floor rather than a live
  // `Date.now` read here (which would re-inflate recency on every
  // render, the archive#1311 bug). `createdAt` is optional only for
  // pre-archive#1795 persisted/test fixtures that never carried it; those already
  // have real message timestamps once they have any messages at all, so
  // falling back to 0 there changes nothing.
  const latestMessageTimestamp = [
    ...(chat.messages ?? []),
    ...(chat.ephemeralMessages ?? []),
  ].reduce(
    (latest, message) => Math.max(latest, timestamp(message.timestamp)),
    chat.createdAt ?? 0,
  );
  // archive#1295: an in-flight streaming turn is the most recent activity a
  // chat can have, but `streamingMessage` carries no timestamp of its own
  // (it is replaced wholesale by each delta, not appended to `messages`
  // until finalize) — without this, a chat streaming right now could still
  // sort behind one that merely finished a while ago.
  if (chat.streamingMessage) {
    return Math.max(latestMessageTimestamp, Date.now());
  }
  return latestMessageTimestamp;
}

/**
 * The agent a row is attributed to.
 *
 * When nothing resolves — no cached name, no assigned slug, i.e. exactly the
 * attached/external population — this falls back to the ENGINE's product name
 * from `engineDisplayLabel`, the one place Station turns a provider id
 * into engine vocabulary.
 *
 * archive#3227 A4: this used to reach a PRIVATE second provider table that
 * disagreed with that one on four ids — `muse` read "Muse" against the
 * canonical "Muse Code", and `station-agent`/`bedrock`/`ollama` each read
 * after their own id ("Station Agent", "Bedrock", "Ollama") where the
 * canonical table names all three "Station", because Bedrock and Ollama are
 * Model connections Station's own engine executes through. A Home row
 * therefore said "Bedrock" beside a Station engine icon (`sessionIconAgent`
 * already read the canonical table) while the sessions list said "Station".
 * A fifth disagreement was not in the audit and is the worst of them: the
 * private table Title-Cased any unrecognised id into an invented product name
 * ("unknown-plugin" -> "Unknown Plugin"), where the canonical table returns
 * `null` precisely so callers show the identifier they actually observed
 * rather than dress an unknown adapter up as some engine it might not be.
 * This now matches `sessionIconAgent`'s fallback exactly.
 */
function safeAgentLabel({
  slug,
  name,
  provider,
}: {
  slug?: string;
  name?: string;
  provider?: string;
}): string {
  if (name?.trim()) return name;
  if (slug) {
    const engineId = parseEngineId(slug);
    return (engineId && engineDisplayLabel(engineId)) ?? slug;
  }
  if (!provider) return 'Agent not reported';
  const engineId = parseEngineId(provider);
  return (engineId && engineDisplayLabel(engineId)) ?? provider;
}

/**
 * archive#1097: one connected SSH environment's remote orchestration
 * sessions, as returned by the server's `/api/environments/ssh/sessions`
 * aggregation endpoint (`useRemoteSessionsQuery`, `@kontourai/station-sdk`).
 */
export interface RemoteHomeEnvironmentSessions {
  environmentId: string;
  environmentName: string;
  sessions: OrchestrationSessionSummary[];
}

/**
 * Turns a model id into what a person reads. Supplied by a caller that holds
 * the model catalog (Home does, via `useModelPickerCatalogQuery`); the default
 * has no catalog and therefore prettifies the id rather than inventing a name
 * what it must never do is hand back the bare internal id, which is the
 * defect archive#3391 records.
 */
export type ResolveModelLabel = (modelId: string | null | undefined) => string;

export const defaultResolveModelLabel: ResolveModelLabel = (modelId) =>
  modelIdentityLabel(modelId);

/**
 * A chat that stored no project name falls back to its slug, which is an id,
 * not a name. Where the project list is at hand, a row reads the project's
 * name, the way the compact dock row looks it up. A slug the list does not
 * know stays as it is: that row has nothing better to say.
 *
 * The list is this Station's. A slug on work from another Station (a remote
 * session, or a task delegated to a paired Station) names that Station's
 * project, which may share a slug with a different local one: those rows keep
 * the label they came with, never a local project's name.
 */
export function withProjectNames(
  items: HomeWorkItem[],
  projectNames: ReadonlyMap<string, string>,
): HomeWorkItem[] {
  if (projectNames.size === 0) return items;
  let changed = false;
  const named = items.map((item) => {
    if (item.environmentId || item.delegationEnvironmentKind) return item;
    const name = item.projectSlug
      ? projectNames.get(item.projectSlug)
      : undefined;
    if (!name || item.projectLabel !== item.projectSlug) return item;
    changed = true;
    return { ...item, projectLabel: name };
  });
  return changed ? named : items;
}

export function buildHomeWorkItems({
  chats,
  sessions,
  tasks = [],
  retainTaskChildren = false,
  agents,
  remoteEnvironments = [],
  chatItems: suppliedChatItems,
  currentSessionIdByConversation = new Map<string, string>(),
  resolveModelLabel = defaultResolveModelLabel,
}: {
  chats: Record<string, ChatUIState>;
  sessions: OrchestrationSessionSummary[];
  tasks?: TaskListRecord[];
  retainTaskChildren?: boolean;
  agents: AgentSummary[];
  /**
   * archive#1097: optional remote-session read augmentation, never a
   * precondition — omitting it (or passing `[]`, its default) returns
   * exactly the local-only result `mergeHomeWorkItems` always produced
   * (the local-first invariant). Callers fetch this independently of
   * `sessions`/`tasks` (see `HomeView.tsx`) so a slow/unreachable remote
   * environment can never delay or gate the local list.
   */
  remoteEnvironments?: RemoteHomeEnvironmentSessions[];
  chatItems?: HomeWorkItem[];
  resolveModelLabel?: ResolveModelLabel;
  currentSessionIdByConversation?: ReadonlyMap<string, string>;
}): HomeWorkItem[] {
  // Sessions carry the server's turn fold; the chat store only carries a
  // coarse process status, so chat items borrow the fold for any session they
  // correlate with (see buildActiveChatTaskItems).
  const chatItems =
    suppliedChatItems ??
    buildActiveChatTaskItems({ chats, agents, sessions, resolveModelLabel });
  const sessionsById = new Map(
    sessions.map((session) => [session.threadId, session]),
  );
  const taskItems = tasks.map((task) =>
    buildDurableTaskItem(task, sessionsById),
  );
  const orchestrationItems = buildOrchestrationItems(
    sessions,
    agents,
    resolveModelLabel,
  );
  const localItems = mergeHomeWorkItems(
    taskItems,
    chatItems,
    orchestrationItems,
    tasks,
    currentSessionIdByConversation,
    retainTaskChildren,
  );
  if (remoteEnvironments.length === 0) return localItems;
  // Remote items never participate in `mergeHomeWorkItems`'s chat/task/
  // session correlation — they have no local chat or durable Task to
  // correlate with — so they are appended and the combined list is
  // re-sorted by the same recency comparator `mergeHomeWorkItems` already
  // used (a stable, deterministic total order, so this changes nothing
  // about the local-only ordering above).
  const remoteItems = buildRemoteSessionItems(
    remoteEnvironments,
    agents,
    resolveModelLabel,
  );
  return [...localItems, ...remoteItems].sort(compareTaskRecency);
}

function buildSessionWorkItem(
  session: OrchestrationSessionSummary,
  agents: AgentSummary[],
  id: string,
  resolveModelLabel: ResolveModelLabel,
  /** Set only for a remote session — see `HomeWorkItem.environmentId`'s docblock. */
  provenance?: { environmentId: string; environmentLabel: string },
): HomeWorkItem {
  const resolvedAgentLabel = safeAgentLabel({
    slug: session.assignedAgentSlug,
    name: agents.find((agent) => agent.slug === session.assignedAgentSlug)
      ?.name,
    provider: session.provider,
  });
  const cwdLabel = sessionCwdLabel(session);
  const lifecycleLabel = orchestrationLifecycleLabel(session);
  // archive#1783: the serving Station's own observation, read off the
  // summary's required decoration (ADR 0012) and never recomputed here.
  //
  // BOUND TO THE LABEL, both directions. The first version computed this
  // unconditionally, so every normally-finished detached session rendered
  // `✓ Done` with "Unanswerable by the serving Station (the session cannot
  // resume)" underneath it — the review's blocking finding, and the exact
  // shape the field's own docstring warns about. The notice exists to say
  // WHY the row reads `'Unanswerable'`; where it does not, there is nothing
  // to explain. `home-view-model.test.ts` pins the iff in both directions.
  const unanswerableNotice =
    lifecycleLabel === 'Unanswerable'
      ? unanswerableRequestNotice(session.answerability, {
          provider: session.provider,
        })
      : null;
  // `terminalAttribution.detail` is already a bounded first-line projection
  // from the server. Home does not read `blockedReason` or infer a cause from
  // lifecycle/transport state, because either can be raw or misleading.
  const failureNotice =
    lifecycleLabel === 'Failed' || lifecycleLabel === 'Stopped'
      ? session.terminalAttribution?.detail
      : undefined;
  const item: HomeWorkItem = {
    id,
    kind: provenance ? 'remote-session' : 'orchestration',
    kindLabel: provenance
      ? 'Remote session'
      : session.controlMode === 'read-only-attached'
        ? 'Conversation'
        : 'Session',
    // archive#3227 A2: `sessionTitle` is the one name a session is listed
    // under, and its contract is that no branch may return a raw thread id.
    // Home carried a private copy with a different taskId regex that
    // Title-Cased the result ("Delegated Review" against the canonical
    // "Worker task · delegated review") and fell back to `${agentLabel} task`
    // so one attached Claude session read "Claude Code task" on Home and
    // "Claude Code session" one click away in the list.
    title: sessionTitle(session),
    // archive#3227 A3: `session.projectSlug || 'No project'` DROPPED
    // `delegation.projectSlug` entirely and, worse, rendered the literal
    // "No project" for an AMBIGUOUS session — a claim
    // `packages/contracts/src/orchestration.ts` explicitly forbids, because
    // "no project" and "too many projects" are different facts.
    // `sessionProjectLabel` is the helper every other project-naming surface
    // already reads. `null` (nothing known at all) is the only case that
    // still folds to Home's own copy, which is a display fallback for an
    // absent value rather than a second derivation of it.
    projectLabel: sessionProjectLabel(session) ?? 'No project',
    agentLabel: session.modelRoute
      ? `${resolvedAgentLabel} · via ${session.modelRoute.label}`
      : resolvedAgentLabel,
    // `model` is only the adapter's direct session field. A restored
    // orchestration row can instead carry its durable resolved identity in
    // `effectiveModel`; prefer it so a completed chat does not lose its
    // selected model merely because the local tab was discarded on reload.
    modelLabel: resolveModelLabel(
      session.reportedModel ?? session.effectiveModel ?? session.model,
    ),
    model: session.reportedModel ?? session.effectiveModel ?? session.model,
    turnProgress: activeTurnProgress(session),
    nextWakeUpAt: session.nextWakeUpAt,
    // #2312 review: a Draft's own clocks move without anyone touching it — a
    // stop (idle reaper, shutdown) rewrites `updatedAt`, engine housekeeping
    // bumps `lastEventAt` — and would keep an abandoned Draft out of the
    // 24h "older drafts" fold forever. Nothing user-visible has happened to a
    // Draft since it was created, so its recency is its creation.
    updatedAt:
      lifecycleLabel === 'Draft'
        ? Date.parse(session.createdAt) || sessionRecency(session)
        : sessionRecency(session),
    lifecycleLabel,
    // Deliberately NOT set for a remote item: `orchestrationThreadId` here
    // is the same raw `session.threadId` a LOCAL orchestration item also
    // uses as an identity key (see `home-lane-model.ts`'s
    // `identityKeysFor`). A remote Station's threadId is a UUID from a
    // disjoint keyspace, but structurally guaranteeing "can never collide"
    // means never emitting that raw value as an identity key from a
    // remote item at all — only the already-namespaced `id`
    // (`remote:<environmentId>:<threadId>`, see `buildRemoteSessionItems`)
    // is exposed. A remote item's `agentSlug`/`projectSlug`/`controlMode`
    // are similarly inert — the row-open policy never reaches its
    // rehydrate branch without `orchestrationThreadId` — but are still
    // carried for a local item so it can be rehydrated (archive#1297).
    agentSlug: session.assignedAgentSlug,
    projectSlug: session.projectSlug,
    controlMode: session.controlMode,
  };
  if (session.conversationId) item.conversationId = session.conversationId;
  const sender = clientOriginSender(session.turnOrigin?.latest);
  if (sender) item.receivedAgentMessage = incomingSenderChipLabel(sender);
  if (cwdLabel) item.cwdLabel = cwdLabel;
  if (isTerminalLifecycle(lifecycleLabel)) {
    const terminalAt = Date.parse(session.lifecycleChangedAt ?? '');
    if (Number.isFinite(terminalAt)) item.terminalAt = terminalAt;
  }
  // The basis behind an `'Unanswerable'` chip. Carried on the item rather
  // than recomputed at render so the row and the label come from one read
  // of one decoration.
  if (unanswerableNotice) item.unanswerableNotice = unanswerableNotice;
  if (failureNotice) item.failureNotice = failureNotice;
  if (lifecycleLabel === 'Running')
    item.activeReason = session.conversationActivity?.openTurn
      ? 'turn'
      : session.conversationActivity?.runningChildWork
        ? 'background'
        : 'turn';
  const provider = parseEngineId(session.provider);
  if (provider) item.provider = provider;
  if (isPeerDelegationRecord(session)) item.delegationEnvironmentKind = 'peer';
  if (provenance) {
    item.environmentId = provenance.environmentId;
    item.environmentLabel = provenance.environmentLabel;
  } else item.orchestrationThreadId = session.threadId;
  return item;
}

/**
 * The one adapter from an orchestration session to a lane-partitionable work
 * item. Exported for the Sessions list (archive#3027 lanes), which groups the
 * SAME sessions by state through `home-lane-model.ts`'s
 * `partitionHomeWorkItems` — a second classifier over the same sessions is
 * exactly how two surfaces come to disagree about whether a session is still
 * running. Home's own lane wiring is unchanged; this is a visibility change,
 * not a behaviour one.
 */
export function buildOrchestrationItems(
  sessions: OrchestrationSessionSummary[],
  agents: AgentSummary[],
  resolveModelLabel: ResolveModelLabel = defaultResolveModelLabel,
): HomeWorkItem[] {
  return sessions.map((session) =>
    buildSessionWorkItem(session, agents, session.threadId, resolveModelLabel),
  );
}

function buildRemoteSessionItems(
  remoteEnvironments: readonly RemoteHomeEnvironmentSessions[],
  agents: AgentSummary[],
  resolveModelLabel: ResolveModelLabel,
): HomeWorkItem[] {
  return remoteEnvironments.flatMap(
    ({ environmentId, environmentName, sessions }) =>
      sessions.map((session) =>
        buildSessionWorkItem(
          session,
          agents,
          remoteWorkItemId(environmentId, session.threadId),
          resolveModelLabel,
          { environmentId, environmentLabel: environmentName },
        ),
      ),
  );
}

function mergeHomeWorkItems(
  taskItems: HomeWorkItem[],
  chatItems: HomeWorkItem[],
  orchestrationItems: HomeWorkItem[],
  tasks: TaskListRecord[],
  currentSessionIdByConversation: ReadonlyMap<string, string>,
  retainTaskChildren: boolean,
): HomeWorkItem[] {
  const taskIdBySessionId = new Map(
    tasks
      .filter((task) => task.sessionId)
      .map((task) => [task.sessionId!, task.id]),
  );

  const combined = new Map<string, HomeWorkItem>();
  for (const item of taskItems) {
    combined.set(`task:${item.id}`, item);
  }
  // Resolve execution lineage before merging local tab recency. Opening a tab
  // stamps local activity newer than every persisted Session; merging that
  // timestamp into a predecessor first would make it defeat its own child.
  for (const item of [...orchestrationItems, ...chatItems]) {
    if (
      !retainTaskChildren &&
      isPersistedTaskCorrelation(item, taskIdBySessionId)
    ) {
      continue;
    }
    const key = localConversationIdentity(item);
    const existing = combined.get(key);
    if (!existing) {
      combined.set(
        key,
        item.conversationId && item.kind !== 'remote-session'
          ? { ...item, id: key }
          : item,
      );
      continue;
    }
    const chat = latestChatItem(existing, item);
    const orchestration = latestOrchestrationItem(
      existing,
      item,
      currentSessionIdByConversation.get(
        existing.conversationId ?? item.conversationId ?? '',
      ),
    );
    // archive#1297 note: a merged row is based on `chat` (spread
    // below) and does not need the orchestration variant's `controlMode` —
    // a merged row always keeps `chatSessionId` (chat items always carry
    // it), so `resolveWorkItemOpenAction` (`work-item-open-policy.ts`) takes
    // the `'focus'` branch immediately and never reaches the fields that
    // only matter for the `'rehydrate'` branch.
    //
    // `agentSlug`/`projectSlug` were dropped here for that same reason, and
    // that stopped being harmless once Home started DISPLAYING them: the row
    // draws the agent's icon and the activity chart offers the project. The
    // missing agent slug may fall back to the orchestration record, but two
    // populated, different slugs are conflicting identity claims. The row
    // must carry no agent slug in that case: an icon cannot honestly name an
    // executor Station cannot derive. This remains inert for the open policy.
    const newest = item.updatedAt > existing.updatedAt ? item : existing;
    // A local error/actionable queue is still a current user-visible fact,
    // even if the server execution has not caught up. Otherwise the newest
    // execution owns this conversation's status: predecessor sessions must
    // not keep a completed/failed chip after a later handoff child runs.
    const serverOrNewestLabel =
      chat && isLocalActionableLifecycle(chat)
        ? moreImportantLifecycle(
            chat.lifecycleLabel,
            orchestration?.lifecycleLabel ?? newest.lifecycleLabel,
          )
        : (orchestration?.lifecycleLabel ?? newest.lifecycleLabel);
    // #2310 review H1: the server says Draft (nothing was ever sent) but this
    // device's chat does not agree. `chatLifecycleLabel` reads a correlated
    // Draft as 'Draft' ONLY while the chat holds no transcript message, so any
    // other chat label here is first-hand evidence that a turn was sent, and
    // the server's Draft is a summary fetched before it. The chat's own label
    // is the honest answer until the server re-reads.
    const mergedLifecycleLabel =
      serverOrNewestLabel === 'Draft' && chat && chat.lifecycleLabel !== 'Draft'
        ? chat.lifecycleLabel
        : serverOrNewestLabel;
    // archive#3724: the notice's iff contract must survive the
    // merge. The spread carried the CHAT side's notice regardless of which
    // side's label won — an errored chat under a winning 'Needs attention'
    // kept failure prose beneath a non-Failed chip. Recompute against the
    // winner: present iff the merged label is Failed or Stopped, from
    // whichever side recorded one.
    const mergedFailureNotice =
      mergedLifecycleLabel === 'Failed' || mergedLifecycleLabel === 'Stopped'
        ? (chat?.failureNotice ?? orchestration?.failureNotice)
        : undefined;
    const lineage = mergedExecutionLineage(existing, item);
    const display = orchestration ?? chat ?? newest;
    // A continuation whose start failed reported no project, agent or model
    // (they arrive with `session.started`). Its STATUS is still the
    // conversation's latest fact, but blank identity is only absence: keep
    // what the earlier execution of this same conversation reported rather
    // than rendering "No project · Model not reported".
    const earlier = [existing, item].find(
      (candidate) =>
        candidate !== orchestration &&
        (candidate.kind === 'orchestration' ||
          Boolean(candidate.orchestrationThreadId)),
    );
    const identity =
      orchestration && !orchestration.model && !orchestration.projectSlug
        ? earlier
        : undefined;
    // The side that supplies the winning slug supplies the label. A side's
    // "No project" is a display fallback for an absent value and must never
    // outrank the other side's real project: the dock read "No project" for
    // a chat bound to Project B whose session reported no slug. Only when no
    // side knows a slug does the orchestration label stand, and that may
    // legitimately be a delegated or ambiguous name (`sessionProjectLabel`)
    // rather than the fallback.
    const projectSource = [orchestration, identity, chat].find(
      (candidate) => candidate?.projectSlug,
    );
    combined.set(key, {
      ...display,
      id: key,
      // A chat's title is the durable conversation projection. The current
      // execution can supply Agent/model/status without replacing it with a
      // child-session fallback such as "Claude Code session" after handoff.
      // #4266: unless it is low-content ("Continue"); then the server's
      // title for the execution, which skips such prompts, names it.
      title:
        chat?.title &&
        chat.title !== 'New chat' &&
        !isLowContentPrompt(chat.title)
          ? chat.title
          : display.title,
      ...(existing.conversationId || item.conversationId
        ? { conversationId: existing.conversationId ?? item.conversationId }
        : {}),
      kind: chat ? 'chat' : display.kind,
      kindLabel: chat ? 'Direct chat' : display.kindLabel,
      ...(chat ? { chatSessionId: chat.chatSessionId } : {}),
      updatedAt: Math.max(existing.updatedAt, item.updatedAt),
      lifecycleLabel: mergedLifecycleLabel,
      nextWakeUpAt: orchestration?.nextWakeUpAt,
      activeReason:
        mergedLifecycleLabel === 'Running'
          ? (orchestration?.activeReason ?? chat?.activeReason)
          : undefined,
      failureNotice: mergedFailureNotice,
      orchestrationThreadId: orchestration?.orchestrationThreadId,
      ...(lineage.length > 0 ? { orchestrationThreadIds: lineage } : {}),
      // A handoff's newest server execution is the only authoritative answer
      // to "who/model/status is this conversation on now?". The local chat
      // copy remains for focus/open continuity, not as a competing executor.
      ...(lineage.length > 1
        ? lineageAgentIdentity([orchestration, identity, chat])
        : singleExecutionAgentIdentity(chat, orchestration)),
      agentLabel:
        lineage.length > 1
          ? (orchestration?.agentLabel ??
            chat?.agentLabel ??
            display.agentLabel)
          : display.agentLabel,
      model: orchestration?.model ?? identity?.model ?? chat?.model,
      modelLabel:
        (identity?.model ? identity.modelLabel : undefined) ??
        orchestration?.modelLabel ??
        chat?.modelLabel ??
        display.modelLabel,
      projectSlug: projectSource?.projectSlug,
      projectLabel:
        projectSource?.projectLabel ??
        orchestration?.projectLabel ??
        chat?.projectLabel ??
        display.projectLabel,
      turnProgress: orchestration?.turnProgress,
    });
  }
  return [...combined.values()].sort(compareTaskRecency);
}

/** Local conversations fold by their server-issued identity, never by an
 * execution Session id. Remote rows retain their existing namespace. */
function localConversationIdentity(item: HomeWorkItem): string {
  if (item.kind === 'remote-session') return `remote:${item.id}`;
  if (
    item.kind === 'chat' &&
    (item.id.startsWith('["station-chat",') ||
      item.id.startsWith('["retained-chat",'))
  )
    return item.id;
  return item.conversationId ?? item.id;
}

function latestChatItem(
  left: HomeWorkItem,
  right: HomeWorkItem,
): HomeWorkItem | undefined {
  const chats = [left, right].filter((item) => item.kind === 'chat');
  return chats.reduce<HomeWorkItem | undefined>(
    (latest, item) =>
      !latest || item.updatedAt > latest.updatedAt ? item : latest,
    undefined,
  );
}

type MergeItem = HomeWorkItem & { currentSessionId?: string };

function latestOrchestrationItem(
  left: MergeItem,
  right: MergeItem,
  currentSessionId?: string,
): MergeItem | undefined {
  const sessions = [left, right].filter(
    (item) => item.kind === 'orchestration' || item.orchestrationThreadId,
  );
  return sessions.reduce<MergeItem | undefined>((latest, item) => {
    if (!latest || item.updatedAt > latest.updatedAt) return item;
    if (item.updatedAt < latest.updatedAt) return latest;
    const itemIsCurrent = item.orchestrationThreadId === currentSessionId;
    const latestIsCurrent = latest.orchestrationThreadId === currentSessionId;
    if (itemIsCurrent !== latestIsCurrent) return itemIsCurrent ? item : latest;
    if (
      LIFECYCLE_PRIORITY[item.lifecycleLabel] !==
      LIFECYCLE_PRIORITY[latest.lifecycleLabel]
    ) {
      return LIFECYCLE_PRIORITY[item.lifecycleLabel] >
        LIFECYCLE_PRIORITY[latest.lifecycleLabel]
        ? item
        : latest;
    }
    return (item.orchestrationThreadId ?? item.id) <
      (latest.orchestrationThreadId ?? latest.id)
      ? item
      : latest;
  }, undefined);
}

function mergedExecutionLineage(
  left: HomeWorkItem,
  right: HomeWorkItem,
): string[] {
  return [
    ...new Set(
      [
        ...(left.orchestrationThreadIds ?? []),
        left.orchestrationThreadId,
        ...(right.orchestrationThreadIds ?? []),
        right.orchestrationThreadId,
      ].filter((id): id is string => Boolean(id)),
    ),
  ];
}

function isLocalActionableLifecycle(item: HomeWorkItem): boolean {
  return [
    'Failed',
    'Needs attention',
    // A local send precedes the server's first state event. Preserve that
    // current optimistic turn instead of letting a prior Ready projection
    // hide it.
    'Running',
  ].includes(item.lifecycleLabel);
}

/**
 * The merged row's agent slug and the provider that goes with it. Both keys
 * are always present so neither the spread `display` side's slug nor its
 * provider can survive a merge that decided otherwise.
 *
 * A lineage takes both from the one side that supplied the slug (newest
 * server execution first).
 */
function lineageAgentIdentity(sides: ReadonlyArray<HomeWorkItem | undefined>): {
  agentSlug: string | undefined;
  provider: EngineId | undefined;
} {
  const source = sides.find((side) => side?.agentSlug != null);
  return { agentSlug: source?.agentSlug, provider: source?.provider };
}

/**
 * A single execution keeps `mergeSingleExecutionAgentSlug`'s verdict and
 * takes the provider from the side(s) that named that slug — none when they
 * disagree, since a mark cannot honestly name an engine Station cannot
 * derive.
 */
function singleExecutionAgentIdentity(
  chat: HomeWorkItem | undefined,
  orchestration: HomeWorkItem | undefined,
): { agentSlug: string | undefined; provider: EngineId | undefined } {
  const agentSlug = mergeSingleExecutionAgentSlug(chat, orchestration);
  if (!agentSlug) return { agentSlug, provider: undefined };
  const providers = new Set(
    [orchestration, chat]
      .filter((side) => side?.agentSlug === agentSlug)
      .flatMap((side) => (side?.provider ? [side.provider] : [])),
  );
  return {
    agentSlug,
    provider: providers.size === 1 ? [...providers][0] : undefined,
  };
}

function mergeSingleExecutionAgentSlug(
  chat: HomeWorkItem | undefined,
  orchestration: HomeWorkItem | undefined,
): string | undefined {
  if (!chat) return orchestration?.agentSlug;
  if (!orchestration) return chat.agentSlug;
  if (!chat.agentSlug) return orchestration.agentSlug;
  if (!orchestration.agentSlug) return chat.agentSlug;
  return chat.agentSlug === orchestration.agentSlug
    ? chat.agentSlug
    : undefined;
}

function isPersistedTaskCorrelation(
  item: HomeWorkItem,
  taskIdBySessionId: Map<string, string>,
): boolean {
  if (item.kind === 'chat') {
    return (
      taskIdBySessionId.has(item.id) ||
      taskIdBySessionId.has(chatTaskSessionId(item))
    );
  }
  return (
    item.kind === 'orchestration' &&
    taskIdBySessionId.has(item.orchestrationThreadId ?? item.id)
  );
}

/**
 * #4003: a live Task with an open Task-memory question. Its word is the
 * question's, whatever its status says, because the answer is what a person
 * can act on; the status returns once the question is answered.
 */
export const TASK_AWAITS_ANSWER_LABEL =
  `Task · ${SESSION_STATUS_WORDS.answer}` as const;

/**
 * The board's words for a Task that is blocked (`deriveTaskLane`: a run that
 * is blocked, a watched pull request out of fix attempts, or a person's
 * mark), which the status ladder gives the lock. `work-status.test.ts` pins
 * them to the board's derivation.
 */
export const TASK_BLOCKED_LABELS: ReadonlySet<string> = new Set([
  `Task · ${SESSION_STATUS_WORDS.blocked}`,
  'Task · Fix attempts used',
  'Task · Marked blocked',
]);

/**
 * A durable Task, filed and worded by the Tasks board's own derivation
 * (#5057), so one Task reads the same on Home and on the board. Home reads no
 * pull request facts, so only the run and the Task decide the rung; a run the
 * session list does not hold is unread, exactly as on the board.
 */
function buildDurableTaskItem(
  task: TaskListRecord,
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
): HomeWorkItem {
  const sessionId = task.sessionId?.trim();
  const derivation = deriveTaskLane({
    task,
    session: sessionId ? currentExecution(sessionsById, sessionId) : undefined,
    pullRequests: undefined,
  });
  return {
    id: task.id,
    kind: 'task',
    kindLabel: `Task · ${derivation.word}`,
    title: task.title,
    projectLabel: task.projectId || 'Project unavailable',
    projectSlug: task.projectId || undefined,
    agentLabel: task.agentId || 'Task',
    modelLabel: 'Model unavailable',
    updatedAt: timestamp(task.updatedAt),
    lifecycleLabel: taskLifecycleLabel(derivation),
    taskSessionId: task.sessionId,
  };
}

/** Home's lifecycle for the board's placement of a Task. */
function taskLifecycleLabel(
  derivation: TaskLaneDerivation,
): HomeWorkItem['lifecycleLabel'] {
  const { placement } = derivation;
  if (placement.kind === 'shelf') {
    if (placement.shelf === 'done') return 'Completed';
    if (placement.shelf === 'canceled') return 'Stopped';
    return 'Ready';
  }
  if (derivation.rung === 'failed') return 'Failed';
  if (placement.lane === 'needs_you') return 'Needs attention';
  if (placement.lane === 'running') return 'Running';
  return 'Ready';
}

/**
 * Recency comparator used to seed *initial* ordering. Exported for
 * `home-lane-model.ts`, which uses it only to order items that are new to
 * the active lane among themselves — the lane's stable order otherwise never
 * re-sorts by recency (archive#1099).
 */
export function compareTaskRecency(
  left: HomeWorkItem,
  right: HomeWorkItem,
): number {
  return (
    right.updatedAt - left.updatedAt ||
    left.kind.localeCompare(right.kind) ||
    left.id.localeCompare(right.id)
  );
}

/**
 * `chat.orchestrationStatus` is written straight from `session.state-changed`,
 * whose `to` is the provider's coarse *process* status — 'running' there means
 * the runtime is attached, not that a turn is in flight (the same conflation
 * archive#1074 fixed on the orchestration-item side). Left ungated it re-introduces a
 * stale "Running" here, and `moreImportantLifecycle` prefers the higher
 * priority when the two items merge, so the chat copy would silently override
 * the orchestration copy's correct "Ready".
 *
 * `chat.status === 'sending'` stays an independent trigger on purpose: it is
 * set by the local send and cleared by the turn finalizer (archive#1005), so it
 * covers the window between the user pressing send and the server's first
 * turn event, which the fold cannot yet know about.
 */
/**
 * The reason behind a chat row's `'Failed'` chip, from the SAME state the
 * label reads (archive#3688). Preference order is specificity: a recorded
 * drain refusal (`queuedMessageFailure.message`, already user-shaped and
 * persisted) over the raw send error, which is better than nothing but may
 * name internals — it is shown as the basis for the chip, not as new copy.
 */
function chatFailureNotice(chat: ChatUIState): string | null {
  return chat.queuedMessageFailure?.message?.trim() || null;
}

/**
 * #765 A2: the per-correlation-key fold of the server session summaries.
 * `hasActiveTurn` keeps its archive#1075 meaning; `failed` carries the
 * server's own `lifecycleState === 'failed'` fold so a turn the server
 * already recorded as failed cannot keep rendering "Active" off local
 * composer state alone. `updatedAt` picks the NEWEST execution child when a
 * durable conversation spans several sessions — the conversation-keyed entry
 * must describe the current child, not the long-completed root session that
 * happens to share the conversation's id.
 */
interface ChatSessionCorrelation {
  hasActiveTurn: boolean;
  hasActiveWork?: boolean;
  failed: boolean;
  /** #2310: the server's lineage-aware Draft fold for this conversation. */
  draft: boolean;
  updatedAt: string;
}

/** The server's conversation record for this chat, read as work liveness. */
function chatServerWorkLive(
  chat: ChatUIState,
  sessionId: string,
): boolean | undefined {
  const activity = chat.conversationActivity;
  const childWorkOnOtherExecution =
    activity?.runningChildWork !== undefined &&
    chat.conversationId !== activity.conversationId &&
    activity.currentThreadId !== sessionId &&
    activity.openTurn === undefined;
  return childWorkOnOtherExecution ? false : serverWorkLive(chat);
}

/**
 * Whether the server reports this conversation's current execution as doing
 * work: the chat's own copy of the conversation record, or the correlated
 * session summary (keyed to the conversation's newest execution). A
 * correlated failure is the server saying the current execution failed, so it
 * never counts as live here.
 */
function serverReportsLiveWork(
  chat: ChatUIState,
  sessionId: string,
  correlated: ChatSessionCorrelation | undefined,
): boolean {
  if (correlated?.failed) return false;
  return (
    chatServerWorkLive(chat, sessionId) === true ||
    correlated?.hasActiveTurn === true ||
    correlated?.hasActiveWork === true
  );
}

/**
 * This chat's outbox messages whose delivery nothing can confirm yet:
 * Station may have started them (`may-have-started`, never sent again on its
 * own), or a send got no answer and waits for Station's delivery lookup
 * (`invoking` with `awaitingLookup`; the lookup sends it once more, with the
 * same key, only if Station answers that it never received it). Neither
 * waits on the person, and neither is a send waiting on the connection
 * (#5398).
 */
export function unconfirmedOutboundTurns(
  chat: ChatUIState,
): { clientTurnId: string; createdAt: number }[] {
  return (chat.outboundQueuedTurns ?? [])
    .filter(
      (turn) =>
        turn.status === 'may-have-started' ||
        (turn.status === 'invoking' && turn.awaitingLookup),
    )
    .map(({ clientTurnId, createdAt }) => ({ clientTurnId, createdAt }));
}

/**
 * Whether a chat's `queued` status is a send that waits on the connection.
 * The outbox projection also marks a chat queued while it lists only
 * unconfirmed or accepted messages; those wait on nothing here, so the
 * conversation keeps its own status and the row carries the unconfirmed
 * delivery as a flag (`WorkFacts.unconfirmedDelivery`) instead (#5398).
 */
export function chatQueuedToSend(chat: ChatUIState): boolean {
  if (chat.status !== 'queued') return false;
  const turns = chat.outboundQueuedTurns ?? [];
  if (turns.length === 0) return true;
  const unconfirmed = new Set(
    unconfirmedOutboundTurns(chat).map((turn) => turn.clientTurnId),
  );
  return turns.some(
    (turn) => turn.status !== 'accepted' && !unconfirmed.has(turn.clientTurnId),
  );
}

function chatLifecycleLabel(
  chat: ChatUIState,
  sessionId: string,
  correlated: ChatSessionCorrelation | undefined,
): HomeWorkItem['lifecycleLabel'] {
  if (chat.status === 'error' || chat.orchestrationStatus === 'failed') {
    // An earlier local failure (a send that failed while the server was
    // restarting, an errored turn on a session a drain replaced) must not
    // outlive the conversation's current execution. When the server's record
    // of that execution says work is live (an open turn, or background work
    // still running) and does not itself say failed, the conversation is
    // Running — the same answer the server's own label gives.
    if (serverReportsLiveWork(chat, sessionId, correlated)) return 'Running';
    return 'Failed';
  }
  if (
    // A request the user already answered still waits on the engine, not on
    // them: the same derivation the chat's status pill reads.
    chatWaitsOnUser(chat) ||
    // archive#1224 (offline): a queued (offline) turn needs an
    // actionable label — it won't resolve on its own without the connection
    // coming back. An unconfirmed delivery is not one (#5398).
    chatQueuedToSend(chat)
  )
    return 'Needs attention';
  // #2309: the conversation's server record, when there is one, is THE
  // running answer — the same record every device reads. A local `status:
  // 'sending'` counts only inside this composer's unacknowledged send.
  const serverLive = chatServerWorkLive(chat, sessionId);
  if (serverLive === true) return 'Running';
  if (serverLive === undefined && chat.status === 'sending') return 'Running';
  // #765 A2: the server recorded this conversation's current session as
  // failed and no newer local activity (send/approval above) supersedes it.
  // Before this branch a chat whose client store missed the `runtime.error`
  // (dropped SSE, other device, reload) stayed on the local-state fallbacks
  // below and read "Active" while the server said failed.
  if (correlated?.failed) return 'Failed';
  // #2310: the server says nothing was ever sent, and this chat holds no
  // transcript message to contradict it. A chat WITH one has sent a turn the
  // cached summary predates (#2338), so it falls through to its own
  // idle/running reading instead — and `mergeHomeWorkItems` lets that win.
  if (correlated?.draft && (chat.messages?.length ?? 0) === 0) return 'Draft';
  if (serverLive === false) return 'Recent';
  if (chat.orchestrationStatus !== 'running') return 'Recent';
  // No correlated session means no better signal than the chat store itself —
  // notably chats on non-orchestration send paths, which never have one.
  if (!correlated) return 'Running';
  return correlated.hasActiveWork || correlated.hasActiveTurn
    ? 'Running'
    : 'Recent';
}

export function buildActiveChatTaskItems({
  chats,
  agents,
  sessions = [],
  resolveModelLabel = defaultResolveModelLabel,
  onlyWork = false,
}: {
  chats: Record<string, ChatUIState>;
  agents: AgentSummary[];
  /**
   * #1582 B9: drop chats nothing has been put into (`activeChatHasWork`).
   *
   * OFF by default, and the default is the load-bearing half: an inbox lists
   * the chats OPEN IN THIS TAB, and a chat the user is looking at has to be in
   * it whether or not it has been typed into yet. Filtering here unconditionally
   * made a just-created chat vanish from the dock's own list — caught by
   * `tests/cross-runtime-chat-switching.spec.ts`, not by any unit test.
   *
   * Home's "Continue" card is the surface that means WORK, so
   * it is the one that opts in (`useOpenWorkChats`).
   */
  onlyWork?: boolean;
  /**
   * Optional: when a chat correlates with an orchestration session, that
   * session's `hasActiveTurn` fold decides whether the chat is "Running".
   * Callers without session data (the project sidebar) keep the previous
   * chat-only behaviour.
   */
  sessions?: OrchestrationSessionSummary[];
  resolveModelLabel?: ResolveModelLabel;
}): HomeWorkItem[] {
  const turnByThread = new Map<string, ChatSessionCorrelation>();
  const turnByConversation = new Map<string, ChatSessionCorrelation>();
  const sessionByThread = new Map(
    sessions.map((session) => [session.threadId, session]),
  );
  for (const session of sessions) {
    const entry: ChatSessionCorrelation = {
      // #2309: the conversation's record answers for every lineage child;
      // this row's own fold is the older-server path. The entry is keyed
      // below by both this row's thread and its conversation, so the record
      // is read per thread (its open turn is on THIS thread) for the first
      // and per conversation for the second. Keep those maps separate: the
      // root execution's thread id is also the conversation id.
      hasActiveTurn: session.conversationActivity
        ? session.conversationActivity.openTurn?.threadId === session.threadId
        : session.hasActiveTurn === true,
      hasActiveWork:
        session.conversationActivity?.currentThreadId === session.threadId &&
        session.conversationActivity.runningChildWork !== undefined,
      failed:
        session.lifecycleState === 'failed' || isFirstSendFailure(session),
      draft: session.draft === true,
      updatedAt: session.updatedAt,
    };
    turnByThread.set(session.threadId, entry);
    // #765 A2: a durable conversation's chats correlate by conversationId,
    // but the summary whose threadId EQUALS the conversation id is the root
    // execution session — long stopped once continuation children exist.
    // Key the conversation to its newest child so the chip reflects the
    // session actually running (or actually failed) now.
    const conversationId =
      session.conversationId ??
      session.conversationActivity?.conversationId ??
      session.threadId;
    if (conversationId) {
      const current = turnByConversation.get(conversationId);
      if (
        !current ||
        session.conversationActivity?.currentThreadId === session.threadId ||
        (session.conversationActivity?.currentThreadId === undefined &&
          session.updatedAt.localeCompare(current.updatedAt) >= 0)
      ) {
        turnByConversation.set(
          conversationId,
          session.conversationActivity
            ? {
                ...entry,
                hasActiveTurn:
                  session.conversationActivity.openTurn !== undefined,
                hasActiveWork:
                  session.conversationActivity.runningChildWork !== undefined,
              }
            : entry,
        );
      }
    }
  }
  const items = Object.entries(chats)
    .filter(([, chat]) => !onlyWork || activeChatHasWork(chat))
    .map<MergeItem>(([id, chat]) => {
      const host = chatBelongsToStation(chat);
      const currentExecution = host
        ? sessionByThread.get(
            chat.currentSessionId ?? chat.conversationId ?? id,
          )
        : undefined;
      const agentLabel = safeAgentLabel({
        slug: chat.agentSlug,
        name:
          chat.agentName ||
          (host
            ? agents.find((agent) => agent.slug === chat.agentSlug)?.name
            : undefined),
      });
      const observedModel =
        currentExecution?.reportedModel ??
        currentExecution?.model ??
        currentExecution?.appliedModel;
      const model = observedModel ?? chat.orchestrationModel ?? chat.model;
      // A present conversation id is authoritative. A thread-only chat must
      // keep its own execution fold, even when its id equals the root's
      // conversation id (archive#1075).
      const correlated = !host
        ? undefined
        : chat.conversationId
          ? turnByConversation.get(chat.conversationId)
          : turnByThread.get(id);
      const lifecycleLabel = chatLifecycleLabel(chat, id, correlated);
      return {
        id:
          host || chat.stationBinding
            ? conversationStateKey(
                chat.stationBinding,
                chat.conversationId || id,
              )
            : JSON.stringify(['retained-chat', id]),
        ...(chat.conversationId ? { conversationId: chat.conversationId } : {}),
        kind: 'chat' as const,
        kindLabel: 'Direct chat' as const,
        // Match the dock session-title convention (useDerivedSessions):
        // untitled chats read "<Agent> Chat", not the bare agent name.
        // Title is not persisted across reloads, so before that fallback a
        // chat takes its correlated session's name — the server's
        // `displayTitle`, through `sessionTitle`, the one name Activity and
        // Home list that session under. Only when the session HAS one:
        // `sessionTitle`'s own fallbacks ("Station session") say less than
        // "<Agent> Chat".
        title:
          (chat.title !== 'New chat' ? chat.title?.trim() : undefined) ||
          (currentExecution?.displayTitle?.trim()
            ? sessionTitle(currentExecution)
            : undefined) ||
          (chat.title === 'New chat' ? 'New chat' : `${agentLabel} Chat`),
        projectLabel: chat.projectName || chat.projectSlug || 'No project',
        agentLabel,
        modelLabel: resolveModelLabel(model),
        // archive#3391: the id itself, not only its label — the label is a
        // derivation of this, and a consumer that needs the model (reopen)
        // must not have to parse a display string back into one.
        model,
        updatedAt: latestChatTimestamp(chat),
        lifecycleLabel,
        ...(lifecycleLabel === 'Running'
          ? {
              activeReason:
                chat.conversationActivity?.runningChildWork &&
                !chat.conversationActivity.openTurn
                  ? ('background' as const)
                  : !chat.conversationActivity &&
                      correlated?.hasActiveWork &&
                      !correlated.hasActiveTurn
                    ? ('background' as const)
                    : ('turn' as const),
            }
          : {}),
        // Bound to the label in both directions, like unanswerableNotice: a
        // notice may exist only under a 'Failed' chip, and a 'Failed' chip
        // shows its reason whenever one was recorded.
        ...(lifecycleLabel === 'Failed' && chatFailureNotice(chat)
          ? { failureNotice: chatFailureNotice(chat) as string }
          : {}),
        chatSessionId: id,
        ...(chat.currentSessionId
          ? { currentSessionId: chat.currentSessionId }
          : {}),
        // Identity facts, not display ones — see the field docblocks. Both
        // are inert for the open policy (`chatSessionId` above short-circuits
        // it) and are read by Home's row icon and its activity chart.
        ...(chat.agentSlug ? { agentSlug: chat.agentSlug } : {}),
        ...(parseEngineId(chat.provider)
          ? { provider: parseEngineId(chat.provider) }
          : {}),
        ...(chat.projectSlug ? { projectSlug: chat.projectSlug } : {}),
      };
    });
  // #5398: two chats can hold one conversation (a reopen mints a new chat
  // key), and the fold below keeps only one of them. A message waiting to be
  // sent, or not sent, in ANY of them is owed to the person, so the kept row
  // reads Needs attention even when the newer chat holds nothing.
  const queuedToSend = new Set(
    Object.entries(chats)
      .filter(([, chat]) => chatQueuedToSend(chat))
      .map(([id]) => id),
  );
  const conversationsQueued = new Set(
    items
      .filter(
        (item) => item.chatSessionId && queuedToSend.has(item.chatSessionId),
      )
      .map((item) => item.id),
  );
  // The row must open the chat that holds what it is about: of the chats
  // with a message owed (waiting, not sent, held) or unconfirmed, the newest.
  // Every reader of the row's chat (open, current, close, read state) takes
  // `chatSessionId`, so pointing it there is the one place to decide it.
  const holderByConversation = new Map<string, MergeItem>();
  for (const item of items) {
    const chat = item.chatSessionId ? chats[item.chatSessionId] : undefined;
    if (
      !chat ||
      (!chatQueuedToSend(chat) && unconfirmedOutboundTurns(chat).length === 0)
    )
      continue;
    const holder = holderByConversation.get(item.id);
    if (!holder || item.updatedAt > holder.updatedAt)
      holderByConversation.set(item.id, item);
  }
  // A handoff replaces the execution Session while retaining one durable
  // Conversation. Every consumer of this adapter must therefore see the
  // newest child identity, never an arbitrary predecessor map entry.
  return [
    ...items
      .reduce((current, item) => {
        const key = item.id;
        const prior = current.get(key);
        const itemIsCurrentChild = item.currentSessionId === item.chatSessionId;
        const priorIsCurrentChild =
          prior?.currentSessionId === prior?.chatSessionId;
        if (
          !prior ||
          item.updatedAt > prior.updatedAt ||
          (item.updatedAt === prior.updatedAt &&
            (itemIsCurrentChild !== priorIsCurrentChild
              ? itemIsCurrentChild
              : LIFECYCLE_PRIORITY[item.lifecycleLabel] >
                  LIFECYCLE_PRIORITY[prior.lifecycleLabel] ||
                (LIFECYCLE_PRIORITY[item.lifecycleLabel] ===
                  LIFECYCLE_PRIORITY[prior.lifecycleLabel] &&
                  (item.chatSessionId ?? item.id) <
                    (prior.chatSessionId ?? prior.id))))
        ) {
          current.set(key, item);
        }
        return current;
      }, new Map<string, MergeItem>())
      .values(),
  ]
    .map(({ currentSessionId: _currentSessionId, ...kept }) => {
      const holder = holderByConversation.get(kept.id)?.chatSessionId;
      const item =
        holder && holder !== kept.chatSessionId
          ? { ...kept, chatSessionId: holder }
          : kept;
      if (
        !conversationsQueued.has(item.id) ||
        item.lifecycleLabel === 'Needs attention'
      )
        return item;
      // Both are bound to the label they came with (Running, Failed).
      const {
        activeReason: _activeReason,
        failureNotice: _failureNotice,
        ...rest
      } = item;
      return { ...rest, lifecycleLabel: 'Needs attention' as const };
    })
    .sort(compareTaskRecency);
}
