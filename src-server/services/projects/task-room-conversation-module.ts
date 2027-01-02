import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type { TaskRoomAttachment } from '@kontourai/station-contracts/project-task-room';
import {
  type CanonicalRuntimeEvent,
  isDeferredRetriableTurnError,
} from '@kontourai/station-contracts/runtime-events';
import {
  type TaskRecord,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
import type {
  TaskRoomContextSnapshot,
  TaskRoomWorkRecord,
} from '@kontourai/station-contracts/task-room-work';
import {
  INTERNAL_SESSION_READ_SCOPE,
  type SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';
import {
  type ProjectTaskRoomRuntime,
  TaskRoomAnswerUnavailableError,
} from '../orchestration/project-task-room-runtime.js';
import type { TaskConversation } from './conversation-for-agent.js';
import { ReceiverExecutionRefusal } from './project-contribution-service.js';
import type { ChangeAuthor } from './task-change-author.js';
import type { AuthoredTaskGraph } from './task-graph-service.js';
import type {
  TaskRoomInvocationAdmission,
  TaskRoomWorkModule,
  TaskRoomWorkScope,
} from './task-room-work-module.js';

interface Dependencies {
  graph: Pick<AuthoredTaskGraph, 'by'>;
  authorOf(request: Request): ChangeAuthor;
  readAgentLabel?(agentId: string): Promise<string | undefined>;
  work: TaskRoomWorkModule;
  room(): ProjectTaskRoomRuntime | undefined;
  authorize(
    taskId: string,
    request: Request,
    principal: PrincipalRef,
  ): Promise<TaskRoomWorkScope | undefined>;
  sessions: Pick<
    OrchestrationService,
    | 'readSession'
    | 'sessionQueries'
    | 'currentConversationSessionId'
    | 'readByOthers'
  >;
  /** Whether anybody besides the Station's owner may read this Task now. */
  readByOthers?(taskId: string): boolean;
  readBinding(
    sessionId: string,
  ): { taskId: string; projectId: string } | undefined | null;
  authorityForOwner(ownerId: string): SessionReadAuthority;
}

/** Room conversation effects compose TaskGraph, the request journal, and canonical Sessions. */
export class TaskRoomConversationModule {
  private readonly publications = new Map<
    string,
    { again: boolean; done: Promise<void> }
  >();
  private readonly publicationHolds = new Map<
    string,
    {
      count: number;
      ready: Promise<void>;
      finish(): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  holdPublication(taskId: string): () => void {
    let held = this.publicationHolds.get(taskId);
    if (!held) {
      let finish!: () => void;
      const ready = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const timer = setTimeout(() => {
        if (this.publicationHolds.get(taskId) === held) {
          this.publicationHolds.delete(taskId);
          finish();
        }
      }, 30_000);
      timer.unref?.();
      held = { count: 0, ready, finish, timer };
      this.publicationHolds.set(taskId, held);
    }
    held.count += 1;
    const lease = held;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      lease.count -= 1;
      if (lease.count === 0) {
        clearTimeout(lease.timer);
        if (this.publicationHolds.get(taskId) === lease)
          this.publicationHolds.delete(taskId);
        lease.finish();
      }
    };
  }

  constructor(private readonly deps: Dependencies) {}

  async waitForPublication(taskId: string): Promise<void> {
    await this.publications.get(taskId)?.done;
  }

  reconcile(taskId: string): Promise<void> {
    const held = this.publicationHolds.get(taskId);
    if (held) return held.ready.then(() => this.reconcile(taskId));
    const current = this.publications.get(taskId);
    if (current) {
      current.again = true;
      return current.done;
    }
    const pending = { again: true, done: Promise.resolve() };
    pending.done = Promise.resolve().then(async () => {
      try {
        while (pending.again) {
          pending.again = false;
          await this.deps.room()?.reconcileAgentLifecycles([taskId]);
        }
      } finally {
        if (this.publications.get(taskId) === pending)
          this.publications.delete(taskId);
      }
    });
    this.publications.set(taskId, pending);
    return pending.done;
  }

  async observe(event: CanonicalRuntimeEvent): Promise<void> {
    const terminalError =
      event.method === 'runtime.error' &&
      event.turnId &&
      !isDeferredRetriableTurnError(event);
    if (
      !['turn.completed', 'turn.aborted'].includes(event.method) &&
      !terminalError
    )
      return;
    const binding = this.deps.readBinding(event.threadId);
    if (binding) await this.reconcile(binding.taskId);
  }

  /**
   * An agent was just started for the Task, with every check that takes. So
   * the Task moves off "To do" here and by itself: it is at work whether or
   * not the shared history can be reached now. Answers the Task it moved.
   */
  async started(
    task: { taskId: string; taskCreatedAt: string; agentId: string },
    request: Request,
  ): Promise<TaskRecord | undefined> {
    const started = await this.deps.graph
      .by(this.deps.authorOf(request))
      .startTaskRoomWork(task.taskId, task.taskCreatedAt, task.agentId);
    return started.changed ? started.task : undefined;
  }

  async recorded(
    record: TaskRoomWorkRecord,
    request: Request,
    principal: PrincipalRef,
    moved?: TaskRecord,
  ): Promise<void> {
    // A start whose outcome is unclear may be at work as well.
    const [late] = await Promise.allSettled([
      moved ?? this.started(record, request),
    ]);
    await this.shareRequest(
      record,
      request,
      principal,
      late.status === 'fulfilled' ? late.value : undefined,
    );
    if (late.status === 'rejected') throw late.reason;
  }

  /** The request, and the move it caused, in the Task's shared history. */
  private async shareRequest(
    record: TaskRoomWorkRecord,
    request: Request,
    principal: PrincipalRef,
    started: TaskRecord | undefined,
  ): Promise<void> {
    await this.waitForPublication(record.taskId);
    const scope = await this.deps.authorize(record.taskId, request, principal);
    const room = this.deps.room();
    if (!scope || scope.taskCreatedAt !== record.taskCreatedAt || !room) return;
    await room.message({
      taskId: record.taskId,
      request,
      proposalId: `room-request:${record.operationId}:${record.requesterId}`,
      occurredAt: record.createdAt,
      expectedTaskCreatedAt: record.taskCreatedAt,
      ...(record.attachments?.length
        ? { attachments: record.attachments }
        : {}),
      text: `**@${(await this.deps.readAgentLabel?.(record.agentId)) ?? record.agentId}** ${record.prompt}`,
    });
    if (started)
      await room.message({
        taskId: record.taskId,
        request,
        expectedTaskCreatedAt: record.taskCreatedAt,
        proposalId: `room-status:${record.taskId}:${started.updatedAt}`,
        occurredAt: started.updatedAt,
        correlationId: 'room-status',
        text: `Status → ${taskStatusLabel(started.status)}`,
      });
  }

  async reply(
    input: {
      taskId: string;
      sessionId: string;
      taskCreatedAt: string;
      operationId: string;
      message: string;
      attachments?: TaskRoomAttachment[];
    },
    request: Request,
    principal: PrincipalRef,
  ): Promise<boolean> {
    await this.waitForPublication(input.taskId);
    const authorize = () =>
      this.deps.authorize(input.taskId, request, principal);
    const scope = await authorize();
    const room = this.deps.room();
    if (!scope || scope.taskCreatedAt !== input.taskCreatedAt || !room)
      return false;
    const binding = this.deps.readBinding(input.sessionId);
    if (
      !binding ||
      binding.taskId !== input.taskId ||
      binding.projectId !== scope.roomProjectId
    )
      return false;
    const list = await this.deps.work.list(input.taskId, authorize);
    if (
      list.kind !== 'available' ||
      !list.records.some(
        (record) =>
          record.sessionId === input.sessionId &&
          record.taskCreatedAt === input.taskCreatedAt,
      )
    )
      return false;
    const result = await room.message({
      taskId: input.taskId,
      request,
      proposalId: `room-thread:${input.operationId}`,
      text: input.message,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      expectedTaskCreatedAt: input.taskCreatedAt,
      correlationId: `room-thread:${input.sessionId}`,
    });
    // The number is this reply's own, and its text was compared before the
    // turn. A line that stands there already differs only in the time this
    // repeat was stamped with: it is the one.
    return (
      result.kind === 'committed' ||
      result.kind === 'duplicate' ||
      (result.kind === 'rejected' && result.reason === 'idempotency-conflict')
    );
  }

  async conversation(
    taskId: string,
    request: Request,
    principal: PrincipalRef,
  ): Promise<TaskConversation | undefined> {
    // The personal transcript must never be copied into shared inference.
    if (this.deps.readByOthers?.(taskId) !== false) return;
    const scope = await this.deps.authorize(taskId, request, principal);
    if (!scope) return;
    const written = await this.deps.room()?.writtenMessages({
      taskId,
      request,
      projectId: scope.roomProjectId,
      taskCreatedAt: scope.taskCreatedAt,
    });
    if (!written) return;
    const requests = await this.deps.work.list(taskId, () =>
      this.deps.authorize(taskId, request, principal),
    );
    if (
      requests.kind !== 'available' ||
      this.deps.readByOthers?.(taskId) !== false
    )
      return;
    const questions = new Map(
      requests.records.map((record) => [
        `room-request:${record.operationId}:${record.requesterId}`,
        record.sessionId,
      ]),
    );
    return {
      ...written,
      messages: written.messages.map(({ sessionId, ...message }) => {
        const threadId = sessionId ?? questions.get(message.id);
        return { ...message, ...(threadId ? { threadId } : {}) };
      }),
    };
  }

  async admission(
    input: {
      taskId: string;
      taskCreatedAt: string;
      sessionId: string;
      operationId: string;
      context?: TaskRoomContextSnapshot;
    },
    request: Request,
    principal: PrincipalRef,
  ): Promise<TaskRoomInvocationAdmission | undefined> {
    await this.waitForPublication(input.taskId);
    const admitted = await this.deps.authorize(
      input.taskId,
      request,
      principal,
    );
    if (!admitted || admitted.taskCreatedAt !== input.taskCreatedAt)
      return undefined;
    // It began while only its owner could read, so it still holds what is
    // private to them. Now others read here: a new question starts afresh.
    const heldForOwnerAlone = () =>
      this.deps.readByOthers?.(input.taskId) === true &&
      !this.deps.sessions.readByOthers(input.sessionId);
    if (heldForOwnerAlone()) return undefined;
    let includesHistory = false;
    const recheck = async () => {
      const current = await this.deps.authorize(
        input.taskId,
        request,
        principal,
      );
      const requests = await this.deps.work.list(input.taskId, () =>
        this.deps.authorize(input.taskId, request, principal),
      );
      if (
        requests.kind !== 'available' ||
        !requests.records.some(
          (record) =>
            record.sessionId === input.sessionId &&
            record.taskCreatedAt === input.taskCreatedAt,
        )
      )
        throw new ReceiverExecutionRefusal(
          'receiver_execution_authority_changed',
          'This agent Session no longer belongs to this Task request.',
        );
      const binding = this.deps.readBinding(input.sessionId);
      if (
        !current ||
        heldForOwnerAlone() ||
        (includesHistory &&
          (this.deps.readByOthers?.(input.taskId) !== false ||
            this.deps.sessions.readByOthers(input.sessionId))) ||
        current.taskCreatedAt !== admitted.taskCreatedAt ||
        current.projectId !== admitted.projectId ||
        current.roomProjectId !== admitted.roomProjectId ||
        current.projectSlug !== admitted.projectSlug ||
        current.requesterId !== admitted.requesterId ||
        !binding ||
        binding.projectId !== admitted.roomProjectId ||
        binding.taskId !== input.taskId ||
        this.deps.sessions.currentConversationSessionId(input.sessionId) !==
          input.sessionId
      )
        throw new ReceiverExecutionRefusal(
          'receiver_execution_authority_changed',
          'Task authority or agent Session changed before reply invocation.',
        );
      const session = await this.deps.sessions.readSession(
        input.sessionId,
        this.deps.authorityForOwner(principal.id),
      );
      if (!session)
        throw new ReceiverExecutionRefusal(
          'receiver_execution_authority_changed',
          'Agent Session access changed before reply invocation.',
        );
    };
    const releasePublication = this.holdPublication(input.taskId);
    let receipt: Awaited<ReturnType<TaskRoomWorkModule['admitReply']>>;
    try {
      await this.waitForPublication(input.taskId);
      await recheck();
      const conversation =
        input.context && !this.deps.sessions.readByOthers(input.sessionId)
          ? await this.conversation(input.taskId, request, principal)
          : undefined;
      receipt = await this.deps.work.admitReply({
        ...input,
        scope: admitted,
        ...(conversation ? { conversation } : {}),
      });
      includesHistory = receipt.includesHistory;
      await recheck();
    } catch (error) {
      releasePublication();
      throw error;
    }
    return {
      releasePublication,
      expectedSessionId: input.sessionId,
      clientTurnId: receipt.clientTurnId,
      appendix: receipt.appendix,
      includesPlan: receipt.includesPlan,
      ...(input.context
        ? {
            delivered: () =>
              this.deps.work.replyDelivered(
                input.taskId,
                input.sessionId,
                receipt.clientTurnId,
              ),
          }
        : {}),
      roomBinding: { projectId: admitted.roomProjectId, taskId: input.taskId },
      recheck,
    };
  }

  async answers({
    sessionId,
    ownerOperatorId,
    alreadyPublished,
  }: {
    sessionId: string;
    ownerOperatorId: string;
    alreadyPublished?(turnId: string): Promise<boolean>;
  }) {
    const detail = await this.deps.sessions.readSession(
      sessionId,
      INTERNAL_SESSION_READ_SCOPE,
    );
    if (!detail) return [];
    const starts = detail.events.filter(
      (event) => event.method === 'turn.started',
    );
    const taskId = this.deps.readBinding(sessionId)?.taskId;
    const admittedReplies = new Set(
      taskId ? await this.deps.work.readReplyAdmissions(taskId, sessionId) : [],
    );
    const roomTurns = new Set(
      starts
        .filter(
          (event, index) =>
            index === 0 ||
            (event.clientTurnId !== undefined &&
              admittedReplies.has(event.clientTurnId)),
        )
        .map((event) => event.turnId),
    );
    const completions = detail.events.filter(
      (event) =>
        event.method === 'turn.completed' &&
        event.turnId &&
        roomTurns.has(event.turnId) &&
        event.finishReason !== 'cancelled',
    );
    const answers = [];
    for (const event of completions) {
      const answer = await this.deps.sessions.sessionQueries.readAssistantTurn(
        { type: 'assistant-turn', threadId: sessionId, turnId: event.turnId! },
        this.deps.authorityForOwner(ownerOperatorId),
      );
      if (answer.status === 'unavailable') {
        // An unreadable earlier turn must not block later replies if the room
        // already has its exact publication receipt.
        if (await alreadyPublished?.(event.turnId!)) continue;
        throw new TaskRoomAnswerUnavailableError(sessionId, event.turnId!);
      }
      if (answer.status !== 'found') continue;
      const text = answer.message.parts
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('\n');
      if (text.trim())
        answers.push({
          turnId: answer.turnId,
          text,
          occurredAt: event.createdAt,
        });
    }
    return answers;
  }
}
