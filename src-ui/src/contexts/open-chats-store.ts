import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { useMemo, useSyncExternalStore } from 'react';
import type { AgentSummary } from '../types';
import type { HomeWorkItem } from '../views/home/home-view-model';
import {
  buildActiveChatTaskItems,
  type ResolveModelLabel,
} from '../views/home/home-view-model';
import type { ChatUIState } from './active-chats-state';
import { activeChatsStore } from './active-chats-store';

export interface ChatFocusTarget {
  sessionId?: string;
  conversationId?: string;
  agentSlug?: string;
  projectSlug?: string;
  projectName?: string;
  model?: string;
  conversationUpdatedAt?: string;
  /** Stable runtime transcript message id to reveal after opening. */
  messageId?: string;
  threadId?: string;
  /**
   * Remote message-search targets are never eligible for local transcript
   * focus. Their source identity selects the explicit remote-aware route.
   */
  sourceInstanceId?: string;
  sourceInstanceName?: string;
}

export interface OpenChatsNavigation {
  /** Canonical Conversation resolution/hydration, without inventing an Agent. */
  openConversation?: (
    conversationId: string,
    isCurrent?: () => boolean,
    options?: { revealDock?: boolean },
  ) => Promise<boolean>;
  focus: (target: ChatFocusTarget) => void | Promise<void>;
  focusRemote?: (
    target: Required<
      Pick<ChatFocusTarget, 'sourceInstanceId' | 'sourceInstanceName'>
    > &
      ChatFocusTarget,
  ) => void | Promise<void>;
}

class OpenChatsStore {
  private navigation: OpenChatsNavigation | null = null;
  private pending: ChatFocusTarget | null = null;
  private navigationWaiter:
    | ((navigation: OpenChatsNavigation | null) => void)
    | null = null;

  subscribe = activeChatsStore.subscribe;
  getSnapshot = activeChatsStore.getSnapshot;

  select(
    agents: AgentSummary[],
    sessions: OrchestrationSessionSummary[] = [],
  ): HomeWorkItem[] {
    return buildActiveChatTaskItems({
      chats: this.getSnapshot(),
      agents,
      sessions,
    });
  }

  focus(target: ChatFocusTarget) {
    if (target.sourceInstanceId && target.sourceInstanceName) {
      // A remote ID may collide with a local conversation ID. Never queue it
      // for the local navigator; a missing remote handler is intentionally a
      // no-op rather than a silently wrong local open.
      void this.navigation?.focusRemote?.(
        target as Required<
          Pick<ChatFocusTarget, 'sourceInstanceId' | 'sourceInstanceName'>
        > &
          ChatFocusTarget,
      );
      return;
    }
    if (!this.navigation) {
      this.pending = target;
      return;
    }
    void this.navigation.focus(target);
  }

  async openConversation(
    conversationId: string,
    isCurrent?: () => boolean,
    options: { signal?: AbortSignal; revealDock?: boolean } = {},
  ): Promise<boolean> {
    const { signal } = options;
    let navigation = this.navigation;
    if (!navigation && signal && !signal.aborted) {
      navigation = await new Promise<OpenChatsNavigation | null>((resolve) => {
        const timeout = setTimeout(() => settle(null), 10_000);
        this.navigationWaiter?.(null);
        const settle = (value: OpenChatsNavigation | null) => {
          clearTimeout(timeout);
          signal.removeEventListener('abort', abort);
          if (this.navigationWaiter === settle) this.navigationWaiter = null;
          resolve(value);
        };
        const abort = () => settle(null);
        this.navigationWaiter = settle;
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    const current = () => !signal?.aborted && isCurrent?.() !== false;
    if (!current()) return false;
    return (
      (await navigation?.openConversation?.(
        conversationId,
        signal ? current : isCurrent,
        options.revealDock === undefined
          ? undefined
          : { revealDock: options.revealDock },
      )) ?? false
    );
  }

  registerNavigation(navigation: OpenChatsNavigation) {
    this.navigation = navigation;
    this.navigationWaiter?.(navigation);
    const pending = this.pending;
    this.pending = null;
    if (pending && this.hasTarget(pending)) void navigation.focus(pending);
    return () => {
      if (this.navigation === navigation) this.navigation = null;
    };
  }

  private hasTarget(target: ChatFocusTarget): boolean {
    const targetId =
      target.sessionId ?? target.conversationId ?? target.threadId;
    return Boolean(
      targetId &&
        Object.entries(this.getSnapshot()).some(
          ([sessionId, chat]) =>
            sessionId === targetId || chat.conversationId === targetId,
        ),
    );
  }
}

export const openChatsStore = new OpenChatsStore();

/**
 * The identity of an open chat and nothing else — what a navigation surface
 * needs to offer a row and open it.
 */
export interface OpenChatIdentity {
  sessionId: string;
  conversationId?: string;
  /** What a list renders. Derived here so every consumer names a chat alike. */
  label: string;
  agentSlug?: string;
  projectSlug?: string;
}

const EMPTY_IDENTITIES: readonly OpenChatIdentity[] = Object.freeze([]);
let identitiesCache: readonly OpenChatIdentity[] = EMPTY_IDENTITIES;
let identitiesSignature: string | null = null;

/**
 * Identity-only projection of the open-chat map, returning the SAME array
 * reference until an id, label, agent or project actually changes.
 *
 * The reference stability is the point, not a nicety. `activeChatsStore`
 * notifies on every store mutation, and streaming updates it once per token
 * (`streamHandlers.ts`). A consumer subscribed to the raw snapshot therefore
 * gets a new object per token and rebuilds whatever it derived — for the
 * command palette that was its entire command index, reranked and regrouped,
 * on every token of every streaming chat, including while the palette was
 * closed and about to return `null`. Message text is not part of a chat's
 * identity, so this projection does not change when it arrives.
 */
export function openChatIdentitiesSnapshot(): readonly OpenChatIdentity[] {
  const chats = openChatsStore.getSnapshot();
  const next: OpenChatIdentity[] = [];
  let signature = '';
  for (const [sessionId, chat] of Object.entries(chats)) {
    const label = chat.title || chat.agentSlug || 'Untitled chat';
    next.push({
      sessionId,
      ...(chat.conversationId ? { conversationId: chat.conversationId } : {}),
      label,
      ...(chat.agentSlug ? { agentSlug: chat.agentSlug } : {}),
      ...(chat.projectSlug ? { projectSlug: chat.projectSlug } : {}),
    });
    // \u0000/\u0001 cannot appear in these values, so the join is unambiguous
    // — two different chat lists cannot produce one signature.
    signature += `${sessionId}\u0000${chat.conversationId ?? ''}\u0000${label}\u0000${chat.agentSlug ?? ''}\u0000${chat.projectSlug ?? ''}\u0001`;
  }
  if (signature === identitiesSignature) return identitiesCache;
  identitiesSignature = signature;
  identitiesCache = Object.freeze(next);
  return identitiesCache;
}

/**
 * #1582 B9: the chats that are WORK — what Home's Continue card and Recent
 * work may name. A chat created and never typed into produced a Continue card
 * naming "New chat" that a reload erased; the store never writes such a chat,
 * so it was never work.
 *
 * Deliberately a second hook rather than a filter inside `useOpenChats`: the
 * dock inbox and the sidebar's mini-inbox list the chats OPEN IN THIS TAB, and
 * a chat the user is looking at belongs in both whatever its contents. Two
 * questions, two selectors, one shared predicate.
 */
export function useOpenWorkChats(
  agents: AgentSummary[],
  sessions: OrchestrationSessionSummary[] = [],
  resolveModelLabel?: ResolveModelLabel,
): HomeWorkItem[] {
  const chats = useOpenChatStatus();
  return useMemo(
    () =>
      buildActiveChatTaskItems({
        chats,
        agents,
        sessions,
        onlyWork: true,
        ...(resolveModelLabel ? { resolveModelLabel } : {}),
      }),
    [agents, chats, sessions, resolveModelLabel],
  );
}

/**
 * What the inbox derivation (`useInboxWorkItems`) reads from the open
 * chats, from ONE store subscription: the chat items, and which execution
 * each conversation is on now (the tie-breaker `mergeHomeWorkItems` takes,
 * from the same chat records the dock's derived sessions carried it on).
 */
export function useOpenChatInbox(
  agents: AgentSummary[],
  sessions: OrchestrationSessionSummary[] = [],
  resolveModelLabel?: ResolveModelLabel,
): {
  items: HomeWorkItem[];
  currentSessionIdByConversation: ReadonlyMap<string, string>;
} {
  const chats = useOpenChatStatus();
  return useMemo(
    () => ({
      items: buildActiveChatTaskItems({
        chats,
        agents,
        sessions,
        ...(resolveModelLabel ? { resolveModelLabel } : {}),
      }),
      currentSessionIdByConversation: new Map(
        Object.values(chats).flatMap((chat) =>
          chat.conversationId && chat.currentSessionId
            ? [[chat.conversationId, chat.currentSessionId] as const]
            : [],
        ),
      ),
    }),
    [agents, chats, sessions, resolveModelLabel],
  );
}

export function useOpenChats(
  agents: AgentSummary[],
  sessions: OrchestrationSessionSummary[] = [],
  /**
   * archive#3391: supplied by a caller that holds the model catalog, so the
   * rows it renders name a model the same way the New Chat surfaces do.
   * Omitted by callers with no catalog (the store's own `select`), which then
   * take `buildActiveChatTaskItems`'s catalog-free default.
   */
  resolveModelLabel?: ResolveModelLabel,
): HomeWorkItem[] {
  const chats = useOpenChatStatus();
  return useMemo(
    () =>
      buildActiveChatTaskItems({
        chats,
        agents,
        sessions,
        ...(resolveModelLabel ? { resolveModelLabel } : {}),
      }),
    [agents, chats, sessions, resolveModelLabel],
  );
}

type OpenChats = ReturnType<typeof activeChatsStore.getSnapshot>;

/**
 * What a streamed token or a composer keystroke rewrites. Status readers ask
 * only whether a chat is streaming, never what it has said so far.
 */
const STREAMED_OR_TYPED = new Set<keyof ChatUIState>([
  'streamingMessage',
  'planArtifact',
  'activityHint',
  'isProcessingStep',
  'input',
  'inputHistory',
  'historyIndex',
  'savedInput',
]);

function sameChatStatus(a: ChatUIState, b: ChatUIState): boolean {
  if (a === b) return true;
  if (Boolean(a.streamingMessage) !== Boolean(b.streamingMessage)) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys as Set<keyof ChatUIState>) {
    if (STREAMED_OR_TYPED.has(key)) continue;
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

let statusRaw: OpenChats | null = null;
let statusValue: OpenChats | null = null;

/**
 * The open-chat map as its status readers see it: the same reference until
 * a chat is added, removed, reordered, starts or stops streaming, or changes
 * any field other than streamed text and the composer draft.
 *
 * Streaming writes the store once per token, so the dock inbox, Home's work
 * rows and their status facts, all subscribed to the raw map, rebuilt every
 * open chat's row and re-rendered their hosts 20 to 50 times a second while
 * a reply streamed. The rows read only streaming presence, so the rebuild
 * produced the same rows each time.
 */
export function openChatStatusSnapshot(): OpenChats {
  const raw = activeChatsStore.getSnapshot();
  if (raw === statusRaw && statusValue) return statusValue;
  statusRaw = raw;
  const previous = statusValue;
  if (previous) {
    const keys = Object.keys(raw);
    const priorKeys = Object.keys(previous);
    if (
      keys.length === priorKeys.length &&
      keys.every(
        (key, index) =>
          key === priorKeys[index] && sameChatStatus(previous[key]!, raw[key]!),
      )
    )
      return previous;
  }
  statusValue = raw;
  return raw;
}

/** Re-renders when a chat's status changes, not per streamed token. */
export function useOpenChatStatus(): OpenChats {
  return useSyncExternalStore(
    activeChatsStore.subscribe,
    openChatStatusSnapshot,
    openChatStatusSnapshot,
  );
}
