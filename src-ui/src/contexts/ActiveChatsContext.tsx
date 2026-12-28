import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { chatBelongsToStation } from '../connections/station-state';
import { usePruneActiveChats } from '../hooks/usePruneActiveChats';
import type { FullAccessRefusalNotice } from '../utils/approvalMode';
import { isShallowEqual } from '../utils/isShallowEqual';
import type { EphemeralEnd } from './active-chats-state';
import {
  type ActiveChatMetadata,
  type ActiveChatsMap,
  activeChatsStore,
  type ChatUIState,
} from './active-chats-store';
import { conversationsStore } from './ConversationsContext';
import { chatDraftsStore } from './chat-drafts-store';

type ActiveChatsContextType = {
  initChat: (sessionId: string, metadata?: ActiveChatMetadata) => void;
  updateChat: (sessionId: string, updates: Partial<ChatUIState>) => void;
  removeChat: (sessionId: string) => void;
  clearInput: (sessionId: string) => void;
  addEphemeralMessage: (
    sessionId: string,
    message: {
      role: 'user' | 'assistant' | 'system';
      content: string;
      endsWhen: EphemeralEnd;
      attachments?: any[];
      action?: {
        label: string;
        handler: () => void;
        /** Ask first with the shared unconfirmed-message discard. */
        confirm?: 'unconfirmed-discard';
      };
      fullAccessRefusal?: FullAccessRefusalNotice;
      sendFailure?: boolean;
      deliveryNotice?: import('../utils/messageDeliveryState').ConversationDeliveryNotice;
      queuedRetry?: boolean;
    },
  ) => void;
  clearEphemeralMessages: (sessionId: string) => void;
  assignConversationId: (sessionId: string, conversationId: string) => void;
  removeQueuedMessage: (sessionId: string, index: number) => void;
  editQueuedMessage: (
    sessionId: string,
    index: number,
    newContent: string,
  ) => void;
  clearQueue: (sessionId: string) => void;
  reorderQueuedMessage: (
    sessionId: string,
    fromIndex: number,
    toIndex: number,
  ) => void;
  addToInputHistory: (sessionId: string, input: string) => void;
  setDraft: (sessionId: string, text: string) => void;
  getDraft: (sessionId: string) => string;
  clearDraft: (sessionId: string) => void;
  navigateHistoryUp: (sessionId: string) => void;
  navigateHistoryDown: (sessionId: string) => void;
  getAllChats: () => ActiveChatsMap;
};

const ActiveChatsContext = createContext<ActiveChatsContextType | undefined>(
  undefined,
);

activeChatsStore.setBackendMessagesResolver((agentSlug, conversationId) => {
  const snapshot = conversationsStore.getSnapshot();
  const messagesKey = `messages:${agentSlug}:${conversationId}`;
  return snapshot.messages[messagesKey] || [];
});

export function ActiveChatsProvider({ children }: { children: ReactNode }) {
  usePruneActiveChats();

  const initChat = useCallback(
    (sessionId: string, metadata?: ActiveChatMetadata) => {
      activeChatsStore.initChat(sessionId, metadata);
    },
    [],
  );

  const updateChat = useCallback(
    (sessionId: string, updates: Partial<ChatUIState>) => {
      activeChatsStore.updateChat(sessionId, updates);
    },
    [],
  );

  const removeChat = useCallback((sessionId: string) => {
    activeChatsStore.removeChat(sessionId);
  }, []);

  const clearInput = useCallback((sessionId: string) => {
    activeChatsStore.clearInput(sessionId);
  }, []);

  const addEphemeralMessage = useCallback(
    (
      sessionId: string,
      message: {
        role: 'user' | 'assistant' | 'system';
        content: string;
        endsWhen: EphemeralEnd;
        attachments?: any[];
        action?: {
          label: string;
          handler: () => void;
          /** Ask first with the shared unconfirmed-message discard. */
          confirm?: 'unconfirmed-discard';
        };
        sendFailure?: boolean;
        deliveryNotice?: import('../utils/messageDeliveryState').ConversationDeliveryNotice;
        queuedRetry?: boolean;
      },
    ) => {
      activeChatsStore.addEphemeralMessage(sessionId, message);
    },
    [],
  );

  const clearEphemeralMessages = useCallback((sessionId: string) => {
    activeChatsStore.clearEphemeralMessages(sessionId);
  }, []);

  const assignConversationId = useCallback(
    (sessionId: string, conversationId: string) => {
      activeChatsStore.assignConversationId(sessionId, conversationId);
    },
    [],
  );

  const removeQueuedMessage = useCallback(
    (sessionId: string, index: number) => {
      activeChatsStore.removeQueuedMessage(sessionId, index);
    },
    [],
  );

  const editQueuedMessage = useCallback(
    (sessionId: string, index: number, newContent: string) => {
      activeChatsStore.editQueuedMessage(sessionId, index, newContent);
    },
    [],
  );

  const clearQueue = useCallback((sessionId: string) => {
    activeChatsStore.clearQueue(sessionId);
  }, []);

  const reorderQueuedMessage = useCallback(
    (sessionId: string, fromIndex: number, toIndex: number) => {
      activeChatsStore.reorderQueuedMessage(sessionId, fromIndex, toIndex);
    },
    [],
  );

  const addToInputHistory = useCallback((sessionId: string, input: string) => {
    activeChatsStore.addToInputHistory(sessionId, input);
  }, []);

  const setDraft = useCallback((sessionId: string, text: string) => {
    const chat = activeChatsStore.getSnapshot()[sessionId];
    chatDraftsStore.set(
      sessionId,
      text,
      chat && chatBelongsToStation(chat) ? chat.conversationId : undefined,
    );
  }, []);
  const getDraft = useCallback(
    (sessionId: string) => chatDraftsStore.get(sessionId),
    [],
  );
  const clearDraft = useCallback(
    (sessionId: string) => chatDraftsStore.clear(sessionId),
    [],
  );

  const navigateHistoryUp = useCallback((sessionId: string) => {
    activeChatsStore.navigateHistoryUp(sessionId);
  }, []);

  const navigateHistoryDown = useCallback((sessionId: string) => {
    activeChatsStore.navigateHistoryDown(sessionId);
  }, []);

  const getAllChats = useCallback(() => activeChatsStore.getSnapshot(), []);

  // archive#3796: one memoised value per provider — a fresh object literal
  // here republishes the context to every consumer on any render of this
  // provider, whatever the render was actually about.
  const value = useMemo(
    () => ({
      initChat,
      updateChat,
      removeChat,
      clearInput,
      addEphemeralMessage,
      clearEphemeralMessages,
      assignConversationId,
      removeQueuedMessage,
      editQueuedMessage,
      clearQueue,
      reorderQueuedMessage,
      addToInputHistory,
      setDraft,
      getDraft,
      clearDraft,
      navigateHistoryUp,
      navigateHistoryDown,
      getAllChats,
    }),
    [
      initChat,
      updateChat,
      removeChat,
      clearInput,
      addEphemeralMessage,
      clearEphemeralMessages,
      assignConversationId,
      removeQueuedMessage,
      editQueuedMessage,
      clearQueue,
      reorderQueuedMessage,
      addToInputHistory,
      setDraft,
      getDraft,
      clearDraft,
      navigateHistoryUp,
      navigateHistoryDown,
      getAllChats,
    ],
  );

  return (
    <ActiveChatsContext.Provider value={value}>
      {children}
    </ActiveChatsContext.Provider>
  );
}

export function useActiveChatState(sessionId: string): ChatUIState | null {
  const context = useContext(ActiveChatsContext);
  if (!context) {
    throw new Error(
      'useActiveChatState must be used within ActiveChatsProvider',
    );
  }

  const getSnapshot = useCallback(
    () => activeChatsStore.getSnapshot()[sessionId] ?? null,
    [sessionId],
  );
  return useSyncExternalStore(
    activeChatsStore.subscribe,
    getSnapshot,
    getSnapshot,
  );
}

/**
 * Selector-granular read of a single chat session.
 *
 * useActiveChatState (above) returns the *entire* ChatUIState and re-renders
 * on any field change — including every composer keystroke, which writes
 * `{ input }` via updateChat. active-chats-store.updateChat replaces the
 * session's whole object on every call (mergeChatUpdates spreads
 * `{...current, ...updates}`), but fields the update didn't touch keep their
 * prior reference. That means a selector comparing only the fields a
 * consumer actually reads can reliably skip re-notifying it when an
 * unrelated field (like `input`) changes — this is what stops composer
 * keystrokes from re-rendering the transcript.
 *
 * `isEqual` defaults to a shallow (one-level) comparison, which is enough
 * for selectors that return a flat object of primitives/array references.
 */
export function useActiveChatSelector<T>(
  sessionId: string,
  selector: (state: ChatUIState | null) => T,
  isEqual: (a: T, b: T) => boolean = isShallowEqual,
): T {
  const context = useContext(ActiveChatsContext);
  if (!context) {
    throw new Error(
      'useActiveChatSelector must be used within ActiveChatsProvider',
    );
  }

  // Always read the latest selector/isEqual via refs rather than as
  // useSyncExternalStore dependencies — this mirrors React's own
  // use-sync-external-store-with-selector shim and lets callers pass
  // inline selector functions without needing to memoize them themselves.
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const isEqualRef = useRef(isEqual);
  isEqualRef.current = isEqual;

  const cacheRef = useRef<{
    raw: ChatUIState | null;
    selector: (state: ChatUIState | null) => T;
    selected: T;
  } | null>(null);

  const getSnapshot = useCallback((): T => {
    const raw = activeChatsStore.getSnapshot()[sessionId] || null;
    const select = selectorRef.current;
    const cached = cacheRef.current;
    // Keyed on the selector identity as well as the snapshot: ACPChatPanel's
    // selector closes over `agentSlug` (a `useCallback` dependency), so a
    // panel that swaps agents with no store write must re-select rather than
    // keep a transcript built for the previous one.
    if (cached && cached.raw === raw && cached.selector === select) {
      return cached.selected;
    }
    const nextSelected = select(raw);
    if (cached && isEqualRef.current(cached.selected, nextSelected)) {
      // Selected slice is equal by value — keep the old reference so
      // useSyncExternalStore (and any memoized consumer downstream) sees
      // no change.
      cacheRef.current = { raw, selector: select, selected: cached.selected };
      return cached.selected;
    }
    cacheRef.current = { raw, selector: select, selected: nextSelected };
    return nextSelected;
  }, [sessionId]);

  return useSyncExternalStore(
    activeChatsStore.subscribe,
    getSnapshot,
    getSnapshot,
  );
}

export function useActiveChatActions(
  optional: true,
): ActiveChatsContextType | undefined;
export function useActiveChatActions(): ActiveChatsContextType;
export function useActiveChatActions(optional = false) {
  const context = useContext(ActiveChatsContext);
  if (!context && !optional) {
    throw new Error(
      'useActiveChatActions must be used within ActiveChatsProvider',
    );
  }
  return context;
}

function readActiveChatOrder(): string {
  return JSON.stringify(Object.keys(activeChatsStore.getSnapshot()));
}

export function useActiveChatIds(): readonly string[] {
  const signature = useSyncExternalStore(
    activeChatsStore.subscribe,
    readActiveChatOrder,
    readActiveChatOrder,
  );
  return useMemo<string[]>(() => JSON.parse(signature), [signature]);
}

export type { ChatUIState };
export { activeChatsStore };
