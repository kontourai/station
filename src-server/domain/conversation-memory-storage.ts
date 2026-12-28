/**
 * Station's conversation memory storage contract (#6644).
 *
 * The agent engine reads and writes conversation history, working memory and
 * workflow state through this interface. `FileMemoryAdapter`
 * (`adapters/file/memory-adapter.ts`) implements it. The shapes started as a
 * copy of VoltAgent's `StorageAdapter` and its types, and they stay
 * structurally compatible with VoltAgent while it remains an engine:
 * `runtime/frameworks/voltagent-storage.ts` asserts that at compile time at
 * the one place Station hands storage to VoltAgent.
 *
 * Not to be confused with `IStorageAdapter` (`domain/storage-adapter.ts`),
 * which stores projects, layouts and Station's own conversation records.
 */

import type { UIMessage } from 'ai';

/** A stored conversation, owned by one agent (`resourceId`) and one user. */
export type Conversation = {
  id: string;
  resourceId: string;
  userId: string;
  title: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

/** What goes by a chat's number, in the folders of all Agents together. */
export interface ChatsOfNumber {
  /** Whose records there are; '' where a record names nobody. */
  readonly owners: readonly string[];
  /** A record that can't be made out, or messages no record belongs to. */
  readonly damaged: boolean;
  /** The records that are missing or can't be made out, from the home folder. */
  readonly files: readonly string[];
  /** Records that are there but can't be opened, so nobody knows whose. */
  readonly unopened?: readonly string[];
  /** An Agent's folder can't be looked into: there may be more. */
  readonly closed?: true;
}

export type CreateConversationInput = {
  id: string;
  resourceId: string;
  userId: string;
  title: string;
  metadata: Record<string, unknown>;
  /** Whether what is left of a chat, or was put aside, goes on in this one. */
  mayGoOn?: (left: ChatsOfNumber) => boolean;
};

/** Filters, order and page for a conversation listing. */
export type ConversationQueryOptions = {
  userId?: string;
  /**
   * Any of these owners, in place of `userId`; an empty list matches
   * nothing. Sent with `userId`, so a store that reads only `userId` still
   * returns no one else's.
   */
  userIds?: readonly string[];
  resourceId?: string;
  limit?: number;
  offset?: number;
  orderBy?: 'created_at' | 'updated_at' | 'title';
  orderDirection?: 'ASC' | 'DESC';
};

/** Filters for a message read. */
export type GetMessagesOptions = {
  limit?: number;
  before?: Date;
  after?: Date;
  roles?: string[];
};

/** Whether working memory belongs to one conversation or to the user. */
export type WorkingMemoryScope = 'conversation' | 'user';

/**
 * The engine's per-operation context, passed through to storage. Its shape
 * belongs to the engine, so storage implementations narrow it themselves.
 */
export type MemoryOperationContext = unknown;

export type WorkflowUsageInfo = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
};

/** The state needed to suspend and resume one workflow execution. */
export interface WorkflowStateEntry {
  /** Unique execution ID */
  id: string;
  /** Workflow definition ID */
  workflowId: string;
  /** Workflow name for reference */
  workflowName: string;
  status: 'running' | 'suspended' | 'completed' | 'cancelled' | 'error';
  /** Original input to the workflow */
  input?: unknown;
  /** Execution context */
  context?: Array<[string | symbol, unknown]>;
  /** Shared workflow state at the time of persistence */
  workflowState?: Record<string, unknown>;
  /** Suspension metadata including checkpoint data */
  suspension?: {
    suspendedAt: Date;
    reason?: string;
    stepIndex: number;
    lastEventSequence?: number;
    checkpoint?: {
      stepExecutionState?: any;
      completedStepsData?: any[];
      workflowState?: Record<string, unknown>;
      stepData?: Record<
        string,
        {
          input: unknown;
          output?: unknown;
          status:
            | 'running'
            | 'success'
            | 'error'
            | 'suspended'
            | 'cancelled'
            | 'skipped';
          error?: unknown;
        }
      >;
      usage?: WorkflowUsageInfo;
    };
    suspendData?: any;
  };
  /** Stream events collected during execution */
  events?: Array<{
    id: string;
    type: string;
    name?: string;
    from?: string;
    startTime: string;
    endTime?: string;
    status?: string;
    input?: any;
    output?: any;
    metadata?: Record<string, unknown>;
    context?: Record<string, unknown>;
  }>;
  /** Final output of the workflow execution */
  output?: unknown;
  cancellation?: {
    cancelledAt: Date;
    reason?: string;
  };
  userId?: string;
  conversationId?: string;
  /** Source execution ID if this run is a replay */
  replayedFromExecutionId?: string;
  /** Source step ID used when this run was replayed */
  replayFromStepId?: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkflowRunQuery {
  workflowId?: string;
  status?: WorkflowStateEntry['status'];
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
  userId?: string;
  metadata?: Record<string, unknown>;
}

/** Working-memory address: a conversation or a user, at the given scope. */
export type WorkingMemoryAddress = {
  conversationId?: string;
  userId?: string;
  scope: WorkingMemoryScope;
};

/** Persistence for conversations, their messages, working memory and workflow state. */
export interface ConversationMemoryStorage {
  addMessage(
    message: UIMessage,
    userId: string,
    conversationId: string,
    context?: MemoryOperationContext,
  ): Promise<void>;
  addMessages(
    messages: UIMessage[],
    userId: string,
    conversationId: string,
    context?: MemoryOperationContext,
  ): Promise<void>;
  getMessages(
    userId: string,
    conversationId: string,
    options?: GetMessagesOptions,
    context?: MemoryOperationContext,
  ): Promise<UIMessage[]>;
  clearMessages(
    userId: string,
    conversationId?: string,
    context?: MemoryOperationContext,
  ): Promise<void>;
  /**
   * Delete specific messages by ID for a conversation. Implementations should
   * delete atomically when they can.
   */
  deleteMessages(
    messageIds: string[],
    userId: string,
    conversationId: string,
    context?: MemoryOperationContext,
  ): Promise<void>;

  createConversation(input: CreateConversationInput): Promise<Conversation>;
  getConversation(id: string): Promise<Conversation | null>;
  getConversations(resourceId: string): Promise<Conversation[]>;
  getConversationsByUserId(
    userId: string,
    options?: Omit<ConversationQueryOptions, 'userId'>,
  ): Promise<Conversation[]>;
  queryConversations(
    options: ConversationQueryOptions,
  ): Promise<Conversation[]>;
  /** Count conversations matching query filters (limit/offset ignored). */
  countConversations(options: ConversationQueryOptions): Promise<number>;
  updateConversation(
    id: string,
    updates: Partial<Omit<Conversation, 'id' | 'createdAt' | 'updatedAt'>>,
  ): Promise<Conversation>;
  deleteConversation(id: string): Promise<void>;

  getWorkingMemory(params: WorkingMemoryAddress): Promise<string | null>;
  setWorkingMemory(
    params: WorkingMemoryAddress & { content: string },
  ): Promise<void>;
  deleteWorkingMemory(params: WorkingMemoryAddress): Promise<void>;

  getWorkflowState(executionId: string): Promise<WorkflowStateEntry | null>;
  queryWorkflowRuns(query: WorkflowRunQuery): Promise<WorkflowStateEntry[]>;
  setWorkflowState(
    executionId: string,
    state: WorkflowStateEntry,
  ): Promise<void>;
  updateWorkflowState(
    executionId: string,
    updates: Partial<WorkflowStateEntry>,
  ): Promise<void>;
  getSuspendedWorkflowStates(workflowId: string): Promise<WorkflowStateEntry[]>;
}
