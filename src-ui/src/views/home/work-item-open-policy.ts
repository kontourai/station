import type { OrchestrationDelegationContext } from '@kontourai/station-contracts/orchestration';
import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { remoteSessionReaderStore } from '../../contexts/remote-session-reader-store';
import type { HomeWorkItem } from './home-view-model';

/**
 * archive#1297: what clicking/selecting a `HomeWorkItem` should do, decided
 * once from the item's own shape rather than three divergent per-surface
 * branches (`ChatDockInboxPanel` branched on `chatSessionId`,
 * `MobileTaskSwitcher` on `kind === 'chat'`, `HomeView.continueWork` on kind
 * with a third destination — none of them a product rule, just an accident
 * of which field happened to be populated).
 *
 * - `'focus'` — the item is already a live, in-memory chat tab
 *   (`chatSessionId` only exists for rows built from the active-chats
 *   store); switch to it.
 * - `'rehydrate'` — no live tab, but the item names a session Station can
 *   reopen (`orchestrationThreadId` + `agentSlug`, and the session is not
 *   `'read-only-attached'`): reopen it into the chat overlay via
 *   `useOpenConversation`/`openConversation`.
 * - `'navigate'` — a session Station cannot rehydrate (no `agentSlug` on
 *   the item, or `controlMode === 'read-only-attached'`): fall back to the
 *   Activity page, same as today.
 * - `'none'` — nothing actionable on this item (e.g. a bare Durable Task
 *   row with no correlated session/chat) — callers that give Task rows
 *   their own destination (see `HomeView.continueWork`) branch on `kind`
 *   before reaching this policy at all.
 */
type WorkItemOpenAction =
  | { kind: 'focus'; chatSessionId: string }
  | {
      kind: 'rehydrate';
      conversationId: string;
      agentSlug: string;
      projectSlug?: string;
      projectName?: string;
      model?: string;
      /** Authoritative inventory timestamp used to anchor untimestamped
       * persisted messages during a cold-cache reopen. */
      conversationUpdatedAt?: string;
      /** Fallback navigation target if the rehydrate attempt fails (e.g. the
       *  agent was deleted after the session was created). */
      threadId: string;
    }
  | { kind: 'navigate'; threadId: string }
  /** A session on a connected SSH environment's Station: read-only history. */
  | {
      kind: 'remote';
      environmentId: string;
      environmentLabel: string;
      threadId: string;
      title: string;
    }
  | { kind: 'none' };

/**
 * Resolve a `HomeWorkItem` to the single open action every dock-owned
 * surface should agree on. Pure and side-effect-free — see `openWorkItem`
 * for the executor used by surfaces with direct callback access, and
 * `HomeView.continueWork` for a surface that instead dispatches
 * the shared open-chat focus action (it lives outside the ChatDock subtree that owns
 * `openConversation`).
 */
export function resolveWorkItemOpenAction(
  item: HomeWorkItem,
): WorkItemOpenAction {
  if (item.chatSessionId) {
    return { kind: 'focus', chatSessionId: item.chatSessionId };
  }
  const remoteThreadId = remoteWorkItemThreadId(item);
  if (remoteThreadId && item.environmentId) {
    return {
      kind: 'remote',
      environmentId: item.environmentId,
      environmentLabel: item.environmentLabel ?? 'another computer',
      threadId: remoteThreadId,
      title: item.title,
    };
  }
  if (!item.orchestrationThreadId) {
    return { kind: 'none' };
  }
  return resolveConversationOpenAction({
    threadId: item.orchestrationThreadId,
    agentSlug: item.agentSlug,
    controlMode: item.controlMode,
    projectSlug: item.projectSlug,
    // archive#1312 (cosmetic): a project-less session must not carry
    // a display name at all, or the fallback renders as a bogus project
    // badge in `ChatDockTabBar`. Mirrors `useChatDockActiveChatSync`'s
    // `conversation.projectSlug ?? undefined` (it doesn't even have a
    // project display name to consider).
    //
    // archive#3227 A3: this read `item.projectSlug ? item.projectLabel : …`
    // back when `projectLabel` was exactly `projectSlug` whenever the slug
    // existed. `projectLabel` is now the canonical `sessionProjectLabel`,
    // which for a session carrying BOTH a delegated and a local slug returns
    // the delegated one plus its caveat ("station (unverified name match)")
    // a sentence, correct on a row pill, wrong inside a tab badge. Reading
    // the raw slug the guard already tested is byte-identical to the old
    // behaviour and cannot pick up a caveat.
    projectName: item.projectSlug,
    delegationEnvironmentKind: item.delegationEnvironmentKind,
    model: item.model,
    conversationId: item.conversationId,
    conversationUpdatedAt: item.conversationUpdatedAt,
  });
}

/**
 * A delegated task placed on a PAIRED Station. This Station keeps a lifecycle
 * record of it, but the transcript, the agent and the conversation live on the
 * peer — the record's agent slug and conversation id are the peer's own.
 */
export function isPeerDelegationRecord(
  session: Pick<OrchestrationSessionSummary, 'delegation'>,
): boolean {
  return session.delegation?.environmentKind === 'peer';
}

/**
 * A session named directly rather than by a `HomeWorkItem` — the shape the
 * project page's Live work section (archive#3202) has, because it renders
 * `OrchestrationSessionSummary`s straight out of the Sessions lane model
 * rather than Home's merged work list.
 */
interface ConversationOpenSubject {
  threadId: string;
  /**
   * The session's `delegation.environmentKind`. `'peer'` marks this
   * Station's lifecycle record of a task running on a PAIRED Station: its
   * agent slug and conversation id are the peer's, so rehydrating would open
   * a local chat on a conversation that lives elsewhere. Such a record is
   * revealed in Activity, the same rule `isPeerDelegationRecord` applies to
   * the detail's Open in chat.
   */
  delegationEnvironmentKind?: OrchestrationDelegationContext['environmentKind'];
  /**
   * Durable conversation identity when a continuation or handoff child
   * differs from its thread. Required (though possibly undefined) so a caller
   * cannot silently drop it: the fallback below would then open the child
   * Session id as if it were a Conversation.
   */
  conversationId: string | undefined;
  agentSlug?: string;
  controlMode?: string;
  projectSlug?: string;
  projectName?: string;
  model?: string;
  conversationUpdatedAt?: string;
}

/**
 * The rehydrate-vs-navigate half of the policy, for a caller that already
 * knows it is holding an orchestration session and not a live chat tab.
 *
 * Split out rather than copied (archive#3202). `resolveWorkItemOpenAction`
 * above now delegates to it, so "can Station reopen this, or must it hand you
 * to Activity?" is decided in exactly one place — the whole point of
 * archive#1297, which existed because three surfaces had each branched their
 * own way.
 */
export function resolveConversationOpenAction(
  subject: ConversationOpenSubject,
): WorkItemOpenAction {
  const canRehydrate =
    Boolean(subject.agentSlug) &&
    subject.controlMode !== 'read-only-attached' &&
    subject.delegationEnvironmentKind !== 'peer';
  if (!canRehydrate) {
    return { kind: 'navigate', threadId: subject.threadId };
  }
  return {
    kind: 'rehydrate',
    conversationId: subject.conversationId ?? subject.threadId,
    agentSlug: subject.agentSlug!,
    projectSlug: subject.projectSlug,
    projectName: subject.projectName,
    model: subject.model,
    ...(subject.conversationUpdatedAt
      ? { conversationUpdatedAt: subject.conversationUpdatedAt }
      : {}),
    threadId: subject.threadId,
  };
}

/**
 * archive#1297: the shared open-chat focus action's payload
 * (dispatched by `HomeView.continueWork` and `ProjectSidebar`, both outside
 * the `ChatDock` subtree that owns `openConversation`/`focusSession`).
 * `ChatDock`'s listener used to read only `sessionId` and silently drop the
 * event when that id wasn't a live tab — the same "rehydrate vs navigate"
 * accident as the inbox, just one hop further away. The optional fields
 * mirror the `'rehydrate'`/`'navigate'` branches of `WorkItemOpenAction` so
 * the listener can fall through instead of no-oping.
 */
interface FocusChatEventDetail {
  sessionId?: string;
  conversationId?: string;
  agentSlug?: string;
  projectSlug?: string;
  projectName?: string;
  model?: string;
  conversationUpdatedAt?: string;
  threadId?: string;
}

/** Build the shared focus-action detail for a resolved action, or
 *  `null` for `'none'` (nothing to request). */
export function focusChatEventDetailForAction(
  action: WorkItemOpenAction,
): FocusChatEventDetail | null {
  switch (action.kind) {
    case 'focus':
      return { sessionId: action.chatSessionId };
    case 'rehydrate':
      return {
        conversationId: action.conversationId,
        agentSlug: action.agentSlug,
        projectSlug: action.projectSlug,
        projectName: action.projectName,
        model: action.model,
        ...(action.conversationUpdatedAt
          ? { conversationUpdatedAt: action.conversationUpdatedAt }
          : {}),
        threadId: action.threadId,
      };
    case 'navigate':
      return { threadId: action.threadId };
    // A remote session has no local chat to focus; its reader opens instead.
    case 'remote':
    case 'none':
      return null;
  }
}

export type ConversationOpenResult =
  | boolean
  | undefined
  | 'unavailable'
  | 'cancelled';

export interface WorkItemOpenHandlers {
  onFocusChat: (chatSessionId: string) => void;
  /** Explicit unavailable/cancelled results never fall back. Legacy false
   * retains the missing-agent fallback once the catalog is known. */
  onOpenConversation: (
    conversationId: string,
    agentSlug: string,
    projectSlug?: string,
    projectName?: string,
    model?: string,
    conversationUpdatedAt?: string,
    acceptedModel?: string,
    activation?: {
      signal?: AbortSignal;
      isCurrent?: () => boolean;
      beforeFocus?: () => boolean;
      conversationTitle?: string;
    },
  ) => Promise<ConversationOpenResult> | ConversationOpenResult;
  onOpenSession: (threadId: string) => void;
  /** An unanswered catalog must not turn a legacy false into navigation
   * (archive#3687). Omitted preserves the archive#801 fallback. Callers that
   * distinguish a failed read from a missing agent report unavailable. */
  agentsLoaded?: boolean;
}

/**
 * What actually happened to a click, so the caller can be honest about it —
 * acknowledge and stay quiet on a real open, explain a degraded catalog, and
 * say why a row has no open action instead of a silent dead click (the four
 * seams of archive#3687's report that live at this layer).
 */
type WorkItemOpenOutcome =
  /** Focused, opened, or navigated — the row did what a click promises. */
  | 'opened'
  /** The row's agent no longer exists; Activity was revealed (archive#801). */
  | 'fallback'
  /** The agent catalog has not answered yet — nothing was navigated. */
  | 'catalog-pending'
  | 'unavailable'
  | 'cancelled'
  /** The row deliberately has no open action (durable task, remote session). */
  | 'none';

/**
 * Execute the resolved action for a surface with direct callback access
 * (`ChatDockInboxPanel`, `MobileInboxPanel` — both rendered inside
 * `ChatDock`, which owns `openConversation`). Awaits the rehydrate attempt
 * so a stale/deleted agent still reveals Activity instead of a
 * silent no-op (archive#801's rule, extended to this seam).
 */
export async function openWorkItem(
  item: HomeWorkItem,
  handlers: WorkItemOpenHandlers,
): Promise<WorkItemOpenOutcome> {
  const action = resolveWorkItemOpenAction(item);
  switch (action.kind) {
    case 'focus':
      handlers.onFocusChat(action.chatSessionId);
      return 'opened';
    case 'rehydrate': {
      const opened = action.conversationUpdatedAt
        ? await handlers.onOpenConversation(
            action.conversationId,
            action.agentSlug,
            action.projectSlug,
            action.projectName,
            action.model,
            action.conversationUpdatedAt,
          )
        : await handlers.onOpenConversation(
            action.conversationId,
            action.agentSlug,
            action.projectSlug,
            action.projectName,
            action.model,
          );
      if (opened === 'unavailable' || opened === 'cancelled') return opened;
      if (opened === false) {
        // archive#3687 seam 1: `false` from an unanswered catalog is not
        // "this agent was deleted" — it is "nothing is known yet". Bouncing
        // the user to Activity on that reading turned every inbox click
        // into a teleport while a query was merely pending.
        if (handlers.agentsLoaded === false) {
          return 'catalog-pending';
        }
        handlers.onOpenSession(action.threadId);
        return 'fallback';
      }
      return 'opened';
    }
    case 'navigate':
      handlers.onOpenSession(action.threadId);
      return 'opened';
    case 'remote':
      openRemoteSessionReader(action);
      return 'opened';
    case 'none':
      return 'none';
  }
}

/**
 * The user-presentable reason a click opened nothing. Every branch states
 * only what the outcome derivation established — a remote session genuinely
 * lives elsewhere, a durable task row has no transcript to open, and a
 * pending catalog is a wait, not a failure.
 */
export function workItemOpenFailureMessage(
  item: HomeWorkItem,
  outcome: Exclude<WorkItemOpenOutcome, 'opened' | 'fallback' | 'cancelled'>,
): string {
  if (outcome === 'unavailable')
    return 'Could not open this conversation. Try again.';
  if (outcome === 'catalog-pending') {
    return 'Still loading your agents — try this item again in a moment.';
  }
  if (item.kind === 'remote-session') {
    const where = item.environmentLabel
      ? `on ${item.environmentLabel}`
      : 'on another Station';
    return `This session lives ${where}. Open it there to continue.`;
  }
  return 'This item has nothing to open from the inbox.';
}

/** Open the read-only reader for a remote action (`RemoteSessionReaderHost`). */
export function openRemoteSessionReader(
  action: Extract<WorkItemOpenAction, { kind: 'remote' }>,
): void {
  remoteSessionReaderStore.open({
    environmentId: action.environmentId,
    environmentLabel: action.environmentLabel,
    threadId: action.threadId,
    title: action.title,
  });
}

/**
 * archive#1097: every remote item's `id` is namespaced
 * (`remote:<environmentId>:<threadId>`) — distinct from every local id
 * shape (`task:*` durable Tasks aside, a local chat/session id is a bare
 * conversationId/threadId, never `remote:`-prefixed) — so a remote item can
 * never alias a local item's stable identity in
 * `home-lane-model.ts`'s `withStableIds`, and therefore can never inherit
 * or disturb a local row's position in the active lane ( ordering
 * invariant, extended to this new source).
 */
export function remoteWorkItemId(
  environmentId: string,
  threadId: string,
): string {
  return `remote:${environmentId}:${threadId}`;
}

/**
 * The remote Station's thread id inside a remote item's id, parsed against
 * the item's own `environmentId` (thread ids contain colons, so the prefix
 * is matched exactly rather than split). Kept out of `HomeWorkItem` as its
 * own field: a new field widens the Home role projection
 * (`home-role-projection.ts`) and so every existing grant.
 */
export function remoteWorkItemThreadId(
  item: Pick<HomeWorkItem, 'id' | 'kind' | 'environmentId'>,
): string | undefined {
  if (item.kind !== 'remote-session' || !item.environmentId) return undefined;
  const prefix = `remote:${item.environmentId}:`;
  if (!item.id.startsWith(prefix)) return undefined;
  const threadId = item.id.slice(prefix.length);
  return threadId.length > 0 ? threadId : undefined;
}
