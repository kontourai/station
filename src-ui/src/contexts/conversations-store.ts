import type { StationConnection } from '../connections/station-connection';

function conversationMessagesKey(
  agentSlug: string,
  conversationId: string,
  connection?: StationConnection,
): string {
  return connection
    ? JSON.stringify([
        'messages',
        connection.runtimeKey,
        agentSlug,
        conversationId,
      ])
    : `messages:${agentSlug}:${conversationId}`;
}

import {
  deleteConversation as deleteConversationRequest,
  fetchConversationMessages,
} from '@kontourai/station-sdk';
import { log } from '@/utils/logger';
import { chatDraftsStore } from './chat-drafts-store';
import type {
  ConversationData,
  ConversationStatus,
  MessageData,
} from './conversation-types';

type ConversationsMap = Record<string, ConversationData[]>;
type MessagesMap = Record<string, MessageData[]>;
type StatusMap = Record<string, ConversationStatus>;

// Open chats and mounted transcript readers are retained independently.
const INACTIVE_TRANSCRIPT_LIMIT = 20;
// As with the event-window cache, serialized length approximates payload size.
// Stop counting as soon as a history no longer fits, including its tool results.
const INACTIVE_TRANSCRIPT_CHARACTERS = 4 * 1024 * 1024;

function transcriptSize(messages: readonly MessageData[]) {
  let size = messages.length ? 1 : 2;
  for (const message of messages) {
    size += JSON.stringify(message).length + 1;
    if (size > INACTIVE_TRANSCRIPT_CHARACTERS) break;
  }
  return size;
}

class ConversationsStore {
  private conversations: ConversationsMap = {};
  private messages: MessagesMap = {};
  private statuses: StatusMap = {};
  private listeners = new Set<() => void>();
  private fetching = new Map<
    string,
    { promise: Promise<boolean>; version: object }
  >();
  private nextFetchSequence = 0;
  private fetchScopes = new Map<
    string,
    { pending: number; publishedSequence: number }
  >();
  private snapshot = {
    conversations: this.conversations,
    messages: this.messages,
    statuses: this.statuses,
  };

  private recentMessages = new Map<string, number | undefined>();
  private readers = new Map<string, number>();
  private isActiveConversation: (key: string) => boolean = () => false;

  setActiveConversationReader(reader: (key: string) => boolean) {
    this.isActiveConversation = reader;
  }

  retainMessages(
    agentSlug: string,
    conversationId: string,
    connection?: StationConnection,
  ): () => void {
    const key = conversationMessagesKey(agentSlug, conversationId, connection);
    this.readers.set(key, (this.readers.get(key) ?? 0) + 1);
    if (this.recentMessages.has(key))
      this.touchMessages(key, this.recentMessages.get(key));
    return () => {
      const remaining = (this.readers.get(key) ?? 1) - 1;
      if (remaining) this.readers.set(key, remaining);
      else this.readers.delete(key);
      if (this.pruneMessages()) this.notify();
    };
  }

  private touchMessages(key: string, size?: number) {
    this.recentMessages.delete(key);
    this.recentMessages.set(key, size);
  }

  private pruneMessages(): boolean {
    let remaining = INACTIVE_TRANSCRIPT_CHARACTERS;
    let slots = INACTIVE_TRANSCRIPT_LIMIT;
    let changed = false;
    for (const [key, cachedSize] of [...this.recentMessages].reverse()) {
      if (this.readers.has(key) || this.isActiveConversation(key)) continue;
      // Measure a published transcript only when it first becomes inactive.
      const size = cachedSize ?? transcriptSize(this.messages[key]!);
      if (size <= remaining && slots > 0) {
        this.recentMessages.set(key, size);
        remaining -= size;
        slots--;
        continue;
      }
      this.recentMessages.delete(key);
      delete this.messages[key];
      changed = true;
    }
    return changed;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  private notify = () => {
    this.snapshot = {
      conversations: this.conversations,
      messages: this.messages,
      statuses: this.statuses,
    };
    this.listeners.forEach((listener) => listener());
  };

  setStatus(
    agentSlug: string,
    conversationId: string,
    status: ConversationStatus,
  ) {
    const key = `${agentSlug}:${conversationId}`;
    this.statuses[key] = status;
    this.notify();
  }

  /**
   * archive#1312: returns whether the fetch actually succeeded —
   * `false` on error, never a thrown rejection (the error is still logged
   * and swallowed, same as before, for callers that only read the store's
   * snapshot afterward). `useOpenConversation` (archive#1297's rehydrate
   * path) is the one caller that now checks this: a fetch failure there
   * must not silently leave a live, permanently empty chat tab with no
   * error — it needs to know to undo the tab and report failure so the
   * row-open policy reveals Activity instead. Every other caller
   * (`useMessages`, `useActiveChatSessionMessaging`,
   * `rehydrateChatSession`) already ignores the resolved value and reads
   * `getSnapshot.messages` directly, so this is additive, not breaking.
   */
  async fetchMessages(
    _apiBase: string,
    agentSlug: string,
    conversationId: string,
    queryClient?: any,
    isCurrent?: () => boolean,
    connection?: StationConnection,
  ): Promise<boolean> {
    if (
      connection &&
      (connection.routeKind !== 'host' || !connection.isCurrent())
    )
      return false;
    const key = conversationMessagesKey(agentSlug, conversationId, connection);
    const inFlight = this.fetching.get(key);
    if (inFlight && !isCurrent) {
      return inFlight.promise;
    }

    const version = {};
    const sequence = ++this.nextFetchSequence;
    const scope = this.fetchScopes.get(key) ?? {
      pending: 0,
      publishedSequence: 0,
    };
    scope.pending += 1;
    this.fetchScopes.set(key, scope);
    const promise = (async (): Promise<boolean> => {
      try {
        let toolMappings: Record<
          string,
          { server?: string; toolName?: string; originalName?: string }
        > = {};
        if (queryClient) {
          const cachedTools = queryClient.getQueryData([
            'agentTools',
            agentSlug,
          ]);
          if (cachedTools) {
            toolMappings = cachedTools.reduce((acc: any, tool: any) => {
              acc[tool.name] = {
                server: tool.server,
                toolName: tool.toolName,
                originalName: tool.originalName,
              };
              return acc;
            }, {});
          }
        }

        const messages = await fetchConversationMessages(
          agentSlug,
          conversationId,
          toolMappings,
          connection,
        );
        if (
          this.fetchScopes.get(key) !== scope ||
          isCurrent?.() === false ||
          (connection && !connection.isCurrent())
        )
          return false;
        // A successful older read must not replace a newer published transcript.
        if (sequence > scope.publishedSequence) {
          scope.publishedSequence = sequence;
          this.messages[key] = messages;
          this.touchMessages(key);
          this.pruneMessages();
          this.notify();
        }
        return true;
      } catch (error) {
        log.api(`Failed to fetch messages for ${conversationId}:`, error);
        return false;
      } finally {
        scope.pending -= 1;
        if (scope.pending === 0 && this.fetchScopes.get(key) === scope)
          this.fetchScopes.delete(key);
        if (this.fetching.get(key)?.version === version)
          this.fetching.delete(key);
      }
    })();

    if (!isCurrent) this.fetching.set(key, { promise, version });
    return promise;
  }

  forgetConversation(
    agentSlug: string,
    conversationId: string,
    connection?: StationConnection,
  ) {
    const key = conversationMessagesKey(agentSlug, conversationId, connection);
    this.fetchScopes.delete(key);
    this.fetching.delete(key);
    delete this.messages[key];
    this.recentMessages.delete(key);
    delete this.statuses[`${agentSlug}:${conversationId}`];
    this.notify();
  }

  async refreshMessages(
    apiBase: string,
    agentSlug: string,
    conversationId: string,
    queryClient?: any,
    connection?: StationConnection,
  ): Promise<boolean> {
    const key = conversationMessagesKey(agentSlug, conversationId, connection);
    this.fetching.delete(key);
    return this.fetchMessages(
      apiBase,
      agentSlug,
      conversationId,
      queryClient,
      undefined,
      connection,
    );
  }

  async deleteConversation(
    _apiBase: string,
    agentSlug: string,
    conversationId: string,
  ) {
    try {
      await deleteConversationRequest(agentSlug, conversationId);
      chatDraftsStore.clearChat(conversationId);
      this.conversations[agentSlug] = (
        this.conversations[agentSlug] || []
      ).filter((conversation) => conversation.id !== conversationId);
      delete this.messages[`messages:${agentSlug}:${conversationId}`];
      this.recentMessages.delete(`messages:${agentSlug}:${conversationId}`);
      delete this.statuses[`${agentSlug}:${conversationId}`];
      this.notify();
    } catch (error) {
      log.api(`Failed to delete conversation ${conversationId}:`, error);
      throw error;
    }
  }
}

export const conversationsStore = new ConversationsStore();
