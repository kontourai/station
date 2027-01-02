/**
 * Station's conversation memory storage, as file-based NDJSON.
 * Implements `ConversationMemoryStorage` (`domain/conversation-memory-storage.ts`).
 */

import type { UIMessage } from 'ai';
import type {
  ChatsOfNumber,
  Conversation,
  ConversationMemoryStorage,
  ConversationQueryOptions,
  CreateConversationInput,
  GetMessagesOptions,
  WorkflowStateEntry,
  WorkingMemoryScope,
} from '../../domain/conversation-memory-storage.js';
import { createLogger } from '../../utils/logger.js';
import {
  applyConversationQueryOptions,
  createMemoryConversationStore,
} from './memory-adapter-conversations.js';
import {
  addStoredMessage,
  addStoredMessages,
  clearStoredMessages,
  deleteStoredMessages,
  readStoredMessages,
  removeLastStoredMessage,
} from './memory-adapter-messages.js';
import { isOnePlainPart, MemoryAdapterPaths } from './memory-adapter-paths.js';
import {
  deleteWorkingMemoryState as deleteWorkingMemoryStateFile,
  getSuspendedWorkflowStateEntries as getSuspendedWorkflowStateEntriesFromFiles,
  getWorkflowStateEntry as getWorkflowStateEntryFromFile,
  getWorkingMemoryState as getWorkingMemoryStateFile,
  setWorkflowStateEntry as setWorkflowStateEntryFile,
  setWorkingMemoryState as setWorkingMemoryStateFile,
  updateWorkflowStateEntry as updateWorkflowStateEntryFile,
} from './memory-adapter-state.js';

const logger = createLogger({ name: 'memory-adapter' });

export interface FileMemoryAdapterOptions {
  projectHomeDir: string;
  usageAggregator?: any;
}

/** File-based conversation memory storage for the agent engines. */
export class FileMemoryAdapter implements ConversationMemoryStorage {
  private usageAggregator?: any;
  private paths: MemoryAdapterPaths;
  private conversations;

  constructor(options: FileMemoryAdapterOptions) {
    this.paths = new MemoryAdapterPaths(options.projectHomeDir);
    this.usageAggregator = options.usageAggregator;
    this.conversations = createMemoryConversationStore({
      paths: this.paths,
      logger,
    });
  }

  // ===========================================================================
  // Message Operations
  // ===========================================================================

  async addMessage(
    message: UIMessage,
    userId: string,
    conversationId: string,
    context?: any,
  ): Promise<void> {
    await addStoredMessage({
      paths: this.paths,
      resolveResourceId: (nextConversationId, nextUserId) =>
        this.conversations.resolveResourceId(nextConversationId, nextUserId),
      touchConversation: (id) => this.conversations.touchConversation(id),
      usageAggregator: this.usageAggregator,
      message,
      userId,
      conversationId,
      context,
    });
  }

  async addMessages(
    messages: UIMessage[],
    userId: string,
    conversationId: string,
  ): Promise<void> {
    await addStoredMessages({
      paths: this.paths,
      resolveResourceId: (nextConversationId, nextUserId) =>
        this.conversations.resolveResourceId(nextConversationId, nextUserId),
      touchConversation: (id) => this.conversations.touchConversation(id),
      messages,
      userId,
      conversationId,
    });
  }

  /** Apply delayed usage metadata after an assistant message is replaced. */
  async applyEnrichmentUsage(
    userId: string,
    conversationId: string,
    message: UIMessage,
    previousModelId = '',
  ): Promise<void> {
    if (!this.usageAggregator?.applyEnrichmentUsage) return;

    if (message.role !== 'assistant') return;

    await this.usageAggregator.applyEnrichmentUsage(
      message,
      await this.conversations.resolveResourceId(conversationId, userId),
      conversationId,
      previousModelId,
    );
  }

  async getMessages(
    userId: string,
    conversationId: string,
    options?: GetMessagesOptions,
    _context?: any,
  ): Promise<any[]> {
    return readStoredMessages({
      paths: this.paths,
      resolveResourceId: (nextConversationId, nextUserId) =>
        this.conversations.resolveResourceId(nextConversationId, nextUserId),
      findConversationLocation: (id) =>
        this.conversations.loadConversationFromDisk(id).then((conversation) =>
          conversation
            ? {
                path: this.paths.getConversationPath(
                  conversation.resourceId,
                  conversation.id,
                ),
                resourceId: conversation.resourceId,
              }
            : null,
        ),
      userId,
      conversationId,
      options,
    });
  }

  async clearMessages(userId: string, conversationId?: string): Promise<void> {
    await clearStoredMessages({
      paths: this.paths,
      resolveResourceId: (nextConversationId, nextUserId) =>
        this.conversations.resolveResourceId(nextConversationId, nextUserId),
      getConversationsByUserId: (id) => this.getConversationsByUserId(id),
      userId,
      conversationId,
    });
  }

  async removeLastMessage(
    userId: string,
    conversationId: string,
  ): Promise<void> {
    await removeLastStoredMessage({
      paths: this.paths,
      resolveResourceId: (nextConversationId, nextUserId) =>
        this.conversations.resolveResourceId(nextConversationId, nextUserId),
      userId,
      conversationId,
    });
  }

  async deleteMessages(
    messageIds: string[],
    userId: string,
    conversationId: string,
  ): Promise<void> {
    await deleteStoredMessages({
      paths: this.paths,
      resolveResourceId: (nextConversationId, nextUserId) =>
        this.conversations.resolveResourceId(nextConversationId, nextUserId),
      touchConversation: (nextConversationId) =>
        this.conversations.touchConversation(nextConversationId),
      messageIds,
      userId,
      conversationId,
    });
  }

  // ===========================================================================
  // Conversation Operations
  // ===========================================================================

  async createConversation(
    input: CreateConversationInput,
  ): Promise<Conversation> {
    const now = new Date().toISOString();
    const conversation: Conversation = {
      id: input.id,
      resourceId: input.resourceId,
      userId: input.userId,
      title: input.title,
      metadata: input.metadata ?? {},
      createdAt: now,
      updatedAt: now,
    };

    await this.conversations.createConversation(conversation, input.mayGoOn);
    return conversation;
  }

  /** What goes by a chat's number, under any Agent. */
  chatsOfNumber(id: string): Promise<ChatsOfNumber> {
    return this.conversations.chatsOfNumber(id);
  }

  async getConversation(id: string): Promise<Conversation | null> {
    const conversation = await this.conversations.loadConversationFromDisk(id);
    return conversation ? { ...conversation } : null;
  }

  async getConversations(resourceId: string): Promise<Conversation[]> {
    const conversations =
      await this.conversations.listAgentConversations(resourceId);
    return applyConversationQueryOptions(conversations);
  }

  async getConversationsByUserId(
    userId: string,
    options?: Omit<ConversationQueryOptions, 'userId'>,
  ): Promise<Conversation[]> {
    const conversations = await this.conversations.loadAllConversations();
    return applyConversationQueryOptions(conversations, { ...options, userId });
  }

  /**
   * The candidate set for a query, before `applyConversationQueryOptions`
   * filters, orders and pages it.
   *
   * A query scoped to one `resourceId` reads that agent's directory only.
   * Every write in this adapter publishes a conversation under
   * `agents/<its resourceId>/memory/conversations` and an update can never
   * change `resourceId`, so the directory already holds every conversation
   * the `resourceId` filter would keep. Reading every agent's directory to
   * then discard all but one made each per-agent list request cost a parse
   * of every conversation in the home.
   *
   * A `resourceId` that is not one plain directory name keeps the full scan,
   * so a caller-supplied value never becomes a path outside the agents
   * directory.
   */
  private async loadConversationsForQuery(
    options: ConversationQueryOptions,
  ): Promise<Conversation[]> {
    const resourceId = options.resourceId;
    return resourceId && isOnePlainPart(resourceId)
      ? this.conversations.listAgentConversations(resourceId)
      : this.conversations.loadAllConversations();
  }

  async queryConversations(
    options: ConversationQueryOptions,
  ): Promise<Conversation[]> {
    const conversations = await this.loadConversationsForQuery(options);
    return applyConversationQueryOptions(conversations, options);
  }

  async countConversations(options: ConversationQueryOptions): Promise<number> {
    const conversations = await this.loadConversationsForQuery(options);
    return applyConversationQueryOptions(conversations, {
      ...options,
      limit: undefined,
      offset: undefined,
    }).length;
  }

  /**
   * Accepts either the pre-#1566 object form (a static partial patch) or an
   * updater function `(current) => partial | null`. Both forms now run their
   * ENTIRE read-compute-write through `this.conversations.updateConversation`
   * — the same serialized per-conversation queue `persistConversation` uses
   * — closing the TOCTOU a separate outer `getConversation` read used to
   * leave open (archive#1566 review HIGH): a concurrent write queued in
   * between could be silently overwritten by this one computing from a
   * stale snapshot. The object form is wrapped in an updater that ignores
   * `current` and returns the same static patch every time — it never
   * skips (`null`) — so its write behavior versus the old implementation is
   * unchanged; only the object form's OWN merge base is now guaranteed
   * fresh-at-write-time rather than fresh-at-call-time.
   */
  async updateConversation(
    id: string,
    updates:
      | Partial<Omit<Conversation, 'id' | 'createdAt' | 'updatedAt'>>
      | ((
          current: Conversation,
        ) => Partial<
          Omit<Conversation, 'id' | 'createdAt' | 'updatedAt'>
        > | null),
  ): Promise<Conversation> {
    const updater = typeof updates === 'function' ? updates : () => updates;
    return this.conversations.updateConversation(id, updater);
  }

  deleteOwnedConversation(
    id: string,
    canDelete: (current: Conversation) => boolean,
  ): Promise<boolean> {
    return this.conversations.deleteOwnedConversation(id, canDelete);
  }

  /**
   * Deletes everything the store holds of a chat, wherever it is: with its
   * Agent, in the folder a removed plugin's Agent left behind, and among the
   * chats that were put aside (`SET_ASIDE_AGENT_CHATS_DIR`). The one call a
   * person's "delete this chat" needs here.
   */
  async deleteConversation(id: string): Promise<void> {
    const conversation = await this.getConversation(id);
    await this.conversations.deleteConversationAssets(
      conversation?.resourceId,
      id,
    );
  }

  // ===========================================================================
  // Working Memory
  // ===========================================================================

  async getWorkingMemory(params: {
    conversationId?: string;
    userId?: string;
    scope: WorkingMemoryScope;
  }): Promise<string | null> {
    return getWorkingMemoryStateFile({
      paths: this.paths,
      resolveResourceId: (conversationId, userId) =>
        this.conversations.resolveResourceId(conversationId, userId),
      conversationId: params.conversationId,
      userId: params.userId,
      scope: params.scope,
    });
  }

  async setWorkingMemory(params: {
    conversationId?: string;
    userId?: string;
    content: string;
    scope: WorkingMemoryScope;
  }): Promise<void> {
    await setWorkingMemoryStateFile({
      paths: this.paths,
      resolveResourceId: (conversationId, userId) =>
        this.conversations.resolveResourceId(conversationId, userId),
      conversationId: params.conversationId,
      userId: params.userId,
      content: params.content,
      scope: params.scope,
    });
  }

  async deleteWorkingMemory(params: {
    conversationId?: string;
    userId?: string;
    scope: WorkingMemoryScope;
  }): Promise<void> {
    await deleteWorkingMemoryStateFile({
      paths: this.paths,
      resolveResourceId: (conversationId, userId) =>
        this.conversations.resolveResourceId(conversationId, userId),
      conversationId: params.conversationId,
      userId: params.userId,
      scope: params.scope,
    });
  }

  // ===========================================================================
  // Workflow State
  // ===========================================================================

  async getWorkflowState(
    executionId: string,
  ): Promise<WorkflowStateEntry | null> {
    return getWorkflowStateEntryFromFile(this.paths, executionId);
  }

  async queryWorkflowRuns(_query: any): Promise<WorkflowStateEntry[]> {
    return [];
  }

  async setWorkflowState(
    executionId: string,
    state: WorkflowStateEntry,
  ): Promise<void> {
    await setWorkflowStateEntryFile(this.paths, executionId, state);
  }

  async updateWorkflowState(
    executionId: string,
    updates: Partial<WorkflowStateEntry>,
  ): Promise<void> {
    await updateWorkflowStateEntryFile(this.paths, executionId, updates);
  }

  async getSuspendedWorkflowStates(
    workflowId: string,
  ): Promise<WorkflowStateEntry[]> {
    return getSuspendedWorkflowStateEntriesFromFiles(this.paths, workflowId);
  }
}
